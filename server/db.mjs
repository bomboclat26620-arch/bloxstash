// Database for the online hub: Postgres (Supabase Free) when DATABASE_URL is set, otherwise a local SQLite file
// (node:sqlite) so the whole system can be tested on this PC. One SQL dialect: Postgres-style $1..$n parameters,
// TEXT/INTEGER columns, ON CONFLICT and RETURNING (both engines support them).
import fs from 'node:fs';
import path from 'node:path';

export async function openDb({ url = process.env.DATABASE_URL, file, max = 4 } = {}) {
  if (url) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: url, max, idleTimeoutMillis: 10000, ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false } });
    pool.on('error', (e) => console.error('database connection dropped:', e.code || e.message)); // an idle connection closing must not crash the server
    const q = async (sql, params = []) => (await pool.query(sql, params)).rows;
    return { kind: 'postgres', q, one: async (s, p) => (await q(s, p))[0] || null, exec: (s) => pool.query(s), close: () => pool.end() };
  }
  const { DatabaseSync } = await import('node:sqlite');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  const conv = (sql) => sql.replace(/\$(\d+)/g, '?$1');
  const q = async (sql, params = []) => {
    const st = db.prepare(conv(sql));
    return /^\s*(select|with)|returning/i.test(sql) ? st.all(...params) : (st.run(...params), []);
  };
  return { kind: 'sqlite', q, one: async (s, p) => (await q(s, p))[0] || null, exec: async (s) => db.exec(s), close: () => db.close() };
}

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL,
  role TEXT NOT NULL, disabled INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, last_login TEXT);
CREATE TABLE IF NOT EXISTS sessions (id_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, ip TEXT, ua TEXT);
CREATE TABLE IF NOT EXISTS invites (token_hash TEXT PRIMARY KEY, email TEXT, role TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT, used_by TEXT, revoked_at TEXT);
CREATE TABLE IF NOT EXISTS resets (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_by TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT);
CREATE TABLE IF NOT EXISTS audit (id TEXT PRIMARY KEY, at TEXT NOT NULL, user_id TEXT, action TEXT NOT NULL, detail TEXT, ip TEXT);
CREATE TABLE IF NOT EXISTS user_keys (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, provider TEXT NOT NULL, secret TEXT NOT NULL, last4 TEXT, model TEXT,
  shared INTEGER NOT NULL DEFAULT 0, status TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (user_id, provider));
CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, visibility TEXT NOT NULL DEFAULT 'private',
  data TEXT NOT NULL, status TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, owner_id TEXT NOT NULL, kind TEXT NOT NULL,
  state TEXT NOT NULL, progress TEXT, error TEXT, lease_until TEXT, attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files (project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, name TEXT NOT NULL, path TEXT NOT NULL, size INTEGER, version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, PRIMARY KEY (project_id, name, version));
CREATE INDEX IF NOT EXISTS jobs_state ON jobs(state, created_at);
CREATE INDEX IF NOT EXISTS projects_owner ON projects(owner_id);
CREATE TABLE IF NOT EXISTS backups (id TEXT PRIMARY KEY, at TEXT NOT NULL, by_user TEXT, path TEXT NOT NULL, size INTEGER, rows INTEGER, reason TEXT);
`;
export async function migrate(db) {
  for (const stmt of SCHEMA.split(';').map((s) => s.trim()).filter(Boolean)) await db.q(stmt);
}
export const SCHEMA_VERSION = 2;
/** additive column changes; the hub backs the database up before calling this when the schema version rises */
export async function migrateAdded(db) {
  for (const [table, col] of ADDED) await db.q(`ALTER TABLE ${table} ADD COLUMN ${col}`).catch((e) => { if (!/duplicate|exists/i.test(e.message)) throw e; });
  await db.q('INSERT INTO meta(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=excluded.v', ['schema_version', JSON.stringify(SCHEMA_VERSION)]);
}
// additive only, so an older release still runs on a newer database (rollback-safe)
export const ADDED = [['users', 'google_sub TEXT']];

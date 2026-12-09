// Owner Control (online hub): real numbers from the database, health checks, database backups to the private storage
// bucket, and the version check against the GitHub repository's release tags (vX.Y.Z) and CHANGELOG.md.
// Every route here is reached only after auth.isOwner(user) (role owner + the configured verified OWNER_EMAIL).
import crypto from 'node:crypto';
import pkg from '../package.json' with { type: 'json' };

const now = () => new Date().toISOString();
const semver = (t) => { const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(t)); return m ? m.slice(1).map(Number) : null; };
const cmp = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };
// tables in a backup (sessions are left out: they are short-lived sign-in tokens)
export const BACKUP_TABLES = ['meta', 'users', 'invites', 'audit', 'user_keys', 'projects', 'jobs', 'files', 'backups'];

export function currentVersion() {
  return { version: `v${pkg.version}`, commit: process.env.VERCEL_GIT_COMMIT_SHA || null, branch: process.env.VERCEL_GIT_COMMIT_REF || null,
    environment: process.env.VERCEL_ENV || 'local', deploymentUrl: process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null };
}
const repoName = () => process.env.GITHUB_REPO || (process.env.VERCEL_GIT_REPO_OWNER && process.env.VERCEL_GIT_REPO_SLUG ? `${process.env.VERCEL_GIT_REPO_OWNER}/${process.env.VERCEL_GIT_REPO_SLUG}` : 'bomboclat26620-arch/bloxstash');

/** release notes for one version from CHANGELOG.md ("## v1.1.0 - 2026-12-10" sections) */
export function notesFor(changelog, version) {
  const parts = String(changelog || '').split(/^## /m).slice(1);
  const hit = parts.find((p) => p.startsWith(version + ' ') || p.startsWith(version + '\n'));
  if (!hit) return null;
  const [head, ...body] = hit.split('\n');
  return { title: head.trim(), date: (head.match(/\d{4}-\d{2}-\d{2}/) || [null])[0], notes: body.join('\n').trim() };
}

export function makeOwner({ db, auth, store, agentInfo }) {
  async function overview() {
    const one = async (sql, p = []) => Number(Object.values((await db.one(sql, p)) || { n: 0 })[0] || 0);
    const week = new Date(Date.now() - 7 * 86400000).toISOString();
    const t0 = Date.now(); await db.one('SELECT 1 AS x'); const dbMs = Date.now() - t0;
    let storage = { ok: true, ms: null, error: null };
    try { storage.ms = await store.ping(); } catch (e) { storage = { ok: false, ms: null, error: e.message.slice(0, 160) }; }
    const jobs = {}; for (const r of await db.q('SELECT state, COUNT(*) AS n FROM jobs GROUP BY state')) jobs[r.state] = Number(r.n);
    const providers = {};
    for (const k of await db.q('SELECT provider, status, shared FROM user_keys')) {
      const p = providers[k.provider] ||= { keys: 0, connected: 0, failed: 0, untested: 0, shared: 0 };
      const st = k.status ? JSON.parse(k.status).state : null;
      p.keys++; p[st === 'connected' ? 'connected' : st === 'failed' ? 'failed' : 'untested']++; if (Number(k.shared)) p.shared++;
    }
    const failedJobs = await db.q("SELECT j.id, j.kind, j.error, j.updated_at, p.data FROM jobs j JOIN projects p ON p.id=j.project_id WHERE j.state='failed' ORDER BY j.updated_at DESC LIMIT 5");
    return {
      users: { total: await one('SELECT COUNT(*) AS n FROM users'), active7d: await one('SELECT COUNT(*) AS n FROM users WHERE last_login >= $1', [week]), disabled: await one('SELECT COUNT(*) AS n FROM users WHERE disabled=1'),
        byRole: Object.fromEntries((await db.q('SELECT role, COUNT(*) AS n FROM users GROUP BY role')).map((r) => [r.role, Number(r.n)])) },
      projects: { total: await one('SELECT COUNT(*) AS n FROM projects'), shared: await one("SELECT COUNT(*) AS n FROM projects WHERE visibility='shared'") },
      videos: await one("SELECT COUNT(DISTINCT project_id) AS n FROM files WHERE name='captioned.mp4'"),
      storageBytes: await one('SELECT COALESCE(SUM(size),0) AS n FROM files'),
      jobs: { total: Object.values(jobs).reduce((a, b) => a + b, 0), ...jobs },
      failedJobs: failedJobs.map((j) => ({ id: j.id, kind: j.kind, error: j.error, at: j.updated_at, title: JSON.parse(j.data).title })),
      health: { database: { ok: true, kind: db.kind, ms: dbMs }, storage: { ...storage, kind: store.kind }, worker: await agentInfo(), auth: { google: !!auth.googleOn, ownerEmailSet: !!auth.ownerEmail } },
      providers,
      version: currentVersion(),
      backups: await db.q('SELECT id, at, size, rows, reason FROM backups ORDER BY at DESC LIMIT 5'),
    };
  }

  async function backup(by, reason = 'manual') {
    const tables = {}; let rows = 0;
    for (const t of BACKUP_TABLES) { tables[t] = await db.q(`SELECT * FROM ${t}`); rows += tables[t].length; }
    const at = now(), id = crypto.randomUUID();
    const data = Buffer.from(JSON.stringify({ app: 'bloxstash', kind: 'database-backup', version: currentVersion(), at, reason, tables }));
    const path = `_backups/${at.replace(/[:.]/g, '-')}-${reason.replace(/\W+/g, '-')}.json`;
    await store.put(path, data);
    await db.q('INSERT INTO backups(id,at,by_user,path,size,rows,reason) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, at, by?.id || null, path, data.length, rows, reason.slice(0, 60)]);
    await auth.log(by?.id, 'backup.create', `${reason}: ${rows} rows, ${data.length} bytes`);
    return { id, at, path, size: data.length, rows };
  }
  async function backups() {
    const list = await db.q('SELECT b.id, b.at, b.path, b.size, b.rows, b.reason, u.name AS by_name FROM backups b LEFT JOIN users u ON u.id=b.by_user ORDER BY b.at DESC LIMIT 50');
    return Promise.all(list.map(async (b) => ({ ...b, download: await store.downloadUrl(b.path, `bloxstash-backup-${b.at.slice(0, 19).replace(/[:T]/g, '-')}.json`, 600) })));
  }

  /** compares this deployment with the newest vX.Y.Z tag on GitHub; notes come from that tag's CHANGELOG.md */
  async function checkUpdates() {
    const repo = repoName(), cur = currentVersion();
    const gh = (u) => fetch(u, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'bloxstash-owner-control' } });
    const r = await gh(`https://api.github.com/repos/${repo}/tags?per_page=100`);
    if (!r.ok) throw Object.assign(new Error(`GitHub answered ${r.status} for ${repo}${r.status === 404 ? ' (private repositories need a GitHub token, phase 4)' : r.status === 403 ? ' (rate limit; try again in a few minutes)' : ''}.`), { code: 502 });
    const tags = (await r.json()).map((t) => ({ name: t.name, sha: t.commit.sha, v: semver(t.name) })).filter((t) => t.v).sort((a, b) => cmp(b.v, a.v));
    const latest = tags[0] || null;
    let notes = null;
    if (latest) { const c = await fetch(`https://raw.githubusercontent.com/${repo}/${latest.name}/CHANGELOG.md`); if (c.ok) notes = notesFor(await c.text(), latest.name); }
    const cv = semver(cur.version);
    return { repo, current: cur, latest: latest && { version: latest.name, commit: latest.sha, ...notes }, versions: tags.map((t) => ({ version: t.name, commit: t.sha, current: !!cv && cmp(t.v, cv) === 0 })),
      updateAvailable: !!(latest && cv && cmp(latest.v, cv) > 0), checkedAt: now() };
  }
  return { overview, backup, backups, checkUpdates };
}

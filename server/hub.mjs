// BloxStash online hub. Runs as a Vercel serverless function (api/hub.mjs -> handler below; Vercel Hobby, free, no
// card) and as a plain Node server on this PC for testing (node server/hub.mjs).
// Light work only: accounts and members, per-person encrypted AI keys, projects with story versions, AI story writing
// (same prompt and skill files as the PC: roblox-in-this-town + roblox-reels), the render queue, and signed storage
// links. The 3D rendering (roblox-reels: Remotion + three.js + FFmpeg + Kokoro + Whisper, captions skill, QA) runs on
// the owner's PC: its render agent (local-worker/agent.js) polls /agent/* with AGENT_TOKEN, renders, uploads.
// Env (Vercel > Project > Settings > Environment Variables; see docs/vercel-setup.md): DATABASE_URL, SUPABASE_URL,
// SUPABASE_SERVICE_ROLE_KEY. The other three secrets are derived from the Supabase secret key with HMAC (never stored,
// never sent to the browser except the agent token, to the owner only); APP_ENCRYPTION_KEY, AGENT_TOKEN and
// OWNER_SETUP_CODE env vars still override them. On this PC without env it uses local test values in video-engine/hub/.
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, migrate, migrateAdded, SCHEMA_VERSION, SCHEMA as SCHEMA_TEXT } from './db.mjs';
import { makeAuth, atLeast } from './auth.mjs';
import { makeStorage } from './storage.mjs';
import { makeGoogle } from './google.mjs';
import { makeOwner, currentVersion } from './owner.mjs';
import { skillPack, brief } from '../local-worker/story-writer.js';
import { instructionPack } from '../local-worker/skill-pack.js';
import { GET_KEY, DATA_APIS, testInstagram, testTikTok } from '../local-worker/data-apis.js';
const DATA_TEST = !process.env.VERCEL && process.env.BX_DATA_TEST_BASE ? process.env.BX_DATA_TEST_BASE : null; // test-only stand-ins
import { chatFull, testProvider, listModels, TEXT_PROVIDERS, causeOf } from '../local-worker/ai-providers.js';
import { makeRadar, RADAR_SCHEMA, CATEGORIES } from './radar.mjs';
import { radarBrief } from '../local-worker/radar-brief.js';
import { makeWorkspace, WORKSPACE_SCHEMA, PLATFORMS } from './workspace.mjs';
import { makeGatewayHub } from './gateway-hub.mjs';
import { makeRouterHub, ROUTER_SCHEMA } from './ai-router-hub.mjs';
import { makeMusicHub, PART_LIMIT } from './music-hub.mjs';
import { makePackagesHub, PACKAGES_SCHEMA, INLINE_LIMIT } from './packages-hub.mjs';
import { DURATION, clampTarget } from '../local-worker/duration.js';
import { cleanEdits } from '../local-worker/editor.js';
import { makeSocial, SOCIAL_SCHEMA, YT_SCOPES, MODES, PLATFORM_STATUS, cleanRules } from './social.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERCEL = !!process.env.VERCEL;
// serverless = each request runs and then the function is frozen: work is finished inside the request (no background
// runs, no in-memory state between requests). BX_SERVERLESS=1 tests that mode on this PC.
const SERVERLESS = VERCEL || process.env.BX_SERVERLESS === '1';
const PORT = Number(process.env.PORT || 8095);
const HOST = process.env.HOST || '127.0.0.1';
const ORIGIN = (process.env.PUBLIC_ORIGIN || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '') || `http://127.0.0.1:${PORT}`).replace(/\/$/, '');
const SECURE = VERCEL || ORIGIN.startsWith('https://');
const LOCAL = VERCEL ? path.join(os.tmpdir(), 'bloxstash-hub') : path.join(ROOT, 'video-engine', 'hub');
const UI = path.join(ROOT, 'online');
fs.mkdirSync(LOCAL, { recursive: true });
const NEEDED = ['DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
export const MISSING = VERCEL ? NEEDED.filter((k) => !process.env[k]) : [];
// local test secrets in video-engine/hub/; online they are derived from the Supabase secret key (same value on every
// serverless instance, nothing to copy around). Changing that key changes them: saved AI keys must then be re-entered.
const derived = (name) => crypto.createHmac('sha256', process.env.SUPABASE_SERVICE_ROLE_KEY).update(`bloxstash:${name}`).digest('base64url').slice(0, name === 'owner-setup-code' ? 16 : 40);
const localSecret = (name) => { if (process.env.SUPABASE_SERVICE_ROLE_KEY) return derived(name); const f = path.join(LOCAL, `.${name}`); if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(24).toString('base64url'), { mode: 0o600 }); return fs.readFileSync(f, 'utf8').trim(); };
const ENC_KEY = crypto.createHash('sha256').update(process.env.APP_ENCRYPTION_KEY || localSecret('encryption-key')).digest();
const AGENT_TOKEN = process.env.AGENT_TOKEN || localSecret('agent-token');
const SETUP_CODE = process.env.OWNER_SETUP_CODE || localSecret('owner-setup-code');

let radar, ws;
// tests only (never on Vercel): an OpenAI-compatible stand-in for the AI provider
const AI_TEST_BASE = !process.env.VERCEL && process.env.BX_AI_TEST_BASE ? process.env.BX_AI_TEST_BASE : undefined;
let gwHub, router, packages, music;
const AI_NAMES = { ...Object.fromEntries(Object.entries(TEXT_PROVIDERS).map(([k, v]) => [k, v.name])), gateway: 'Third-Party Gateway' };
let db, auth, store, google, owner, social, storageProblem = null, migrationProblem = null, schemaHash = null, schemaFresh = false;
// the owner: OWNER_EMAIL (verified by Google) and OWNER_DISPLAY_NAME, server settings only (never in the code: the repo is public)
const OWNER_EMAIL = String(process.env.OWNER_EMAIL || '').trim().toLowerCase(), OWNER_NAME = String(process.env.OWNER_DISPLAY_NAME || '').trim();
// Start-up runs on the first request and is retried on the next one if it failed (e.g. a wrong DATABASE_URL), so a
// failure is answered with its cause instead of crashing the function. Secrets are removed from the message.
const redact = (m) => { let t = String(m || ''); for (const k of ['DATABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'APP_ENCRYPTION_KEY', 'AGENT_TOKEN', 'OWNER_SETUP_CODE']) if (process.env[k]) t = t.split(process.env[k]).join(`<${k}>`); return t.replace(/postgres(ql)?:\/\/[^\s'"]+/gi, '<DATABASE_URL>').replace(/sb_secret_[\w-]+/g, '<secret>').slice(0, 400); };
function bootHelp(e) {
  const m = `${e.code || ''} ${e.message || ''}`;
  const step = e.bootStep || 'start';
  let hint = 'Check the 3 settings in Vercel > Settings > Environment Variables, then Redeploy.';
  if (step === 'database') {
    if (/ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|getaddrinfo/i.test(m)) hint = 'DATABASE_URL: the database host cannot be reached. Use the Supabase "Transaction pooler" string (host ...pooler.supabase.com, port 6543), not the "Direct connection" one.';
    else if (/password authentication|28P01/i.test(m)) hint = 'DATABASE_URL: wrong database password. Replace [YOUR-PASSWORD] (including the brackets) with the password you chose for the Supabase project.';
    else if (/Tenant or user not found|XX000/i.test(m)) hint = 'DATABASE_URL: the user name or host does not match your project. Copy the Transaction pooler string again from Supabase > Connect.';
    else if (/invalid|URL|Invalid/i.test(m)) hint = 'DATABASE_URL is not a valid connection string. It must start with postgresql:// (and a password with @ # / ? must be typed URL-encoded, or changed in Supabase to letters and digits).';
  }
  return { step, cause: redact(m.trim()), hint };
}
let booting = null, bootFailure = null;
export function ready() {
  if (MISSING.length) return Promise.resolve(false);
  booting ||= boot().then(() => { bootFailure = null; return true; }, (e) => { bootFailure = bootHelp(e); console.error('BloxStash start-up failed:', bootFailure); booting = null; return false; });
  return booting;
}
async function boot() {
  const stage = async (name, fn) => { try { return await fn(); } catch (e) { e.bootStep = name; throw e; } };
  await stage('database', async () => {
    db = await openDb({ file: path.join(LOCAL, 'hub.db'), max: SERVERLESS ? 3 : 4 });
    const all = [SCHEMA_TEXT, RADAR_SCHEMA, WORKSPACE_SCHEMA, SOCIAL_SCHEMA, ROUTER_SCHEMA, PACKAGES_SCHEMA].join(';');
    schemaHash = crypto.createHash('sha256').update(all).digest('hex').slice(0, 16);
    let same = false; try { same = (await db.one("SELECT v FROM meta WHERE k='schema_hash'"))?.v === JSON.stringify(schemaHash); } catch { /* new database */ }
    if (!same) await migrate(db);
    schemaFresh = same;
  });
  // test-only Google endpoints (never on Vercel)
  const testUrls = !VERCEL && process.env.BX_GOOGLE_TEST_BASE ? { auth: `${process.env.BX_GOOGLE_TEST_BASE}/auth`, token: `${process.env.BX_GOOGLE_TEST_BASE}/token`, revoke: `${process.env.BX_GOOGLE_TEST_BASE}/revoke` } : null;
  google = makeGoogle({ origin: ORIGIN, secret: AGENT_TOKEN + ':google', testUrls });
  auth = makeAuth(db, { setupCode: SETUP_CODE, ownerEmail: OWNER_EMAIL, ownerName: OWNER_NAME, googleOn: google.enabled });
  store = makeStorage({ localDir: path.join(LOCAL, 'storage'), publicOrigin: ORIGIN, secret: AGENT_TOKEN });
  storageProblem = null;
  await store.init().catch((e) => { storageProblem = redact(e.message); console.error('storage init:', storageProblem); });
  owner = makeOwner({ db, auth, store, agentInfo });
  if (!schemaFresh) for (const stmt of RADAR_SCHEMA.split(';').map((x) => x.trim()).filter(Boolean)) await db.q(stmt); // new tables only
  radar = makeRadar({ db, keyFor, chatFor });
  if (!schemaFresh) for (const stmt of WORKSPACE_SCHEMA.split(';').map((x) => x.trim()).filter(Boolean)) await db.q(stmt);
  ws = makeWorkspace({ db, libSnapshot, metaGet });
  // test-only: one local stand-in gateway origin (never on Vercel)
  gwHub = makeGatewayHub({ db, enc, dec, may: (u) => router.mayGateway(u), testOrigin: !VERCEL && process.env.BX_GATEWAY_TEST_ORIGIN ? process.env.BX_GATEWAY_TEST_ORIGIN : null });
  if (!schemaFresh) for (const stmt of ROUTER_SCHEMA.split(';').map((x) => x.trim()).filter(Boolean)) await db.q(stmt);
  router = makeRouterHub({ db, metaGet, metaSet, prefsGet, prefsSet, keyFor, names: AI_NAMES, gwHub, isOwner: (u) => auth.isOwner(u), callProvider });
  if (!schemaFresh) for (const stmt of PACKAGES_SCHEMA.split(';').map((x) => x.trim()).filter(Boolean)) await db.q(stmt);
  music = makeMusicHub({ db, store, metaGet, metaSet, prefsGet, prefsSet });
  packages = makePackagesHub({ db, store, enc, dec, getProject: getP, agentInfo, pcSkills: async () => (await metaGet('pcSkills', null))?.skills || [], testBase: !VERCEL && process.env.BX_GITHUB_TEST_BASE ? process.env.BX_GITHUB_TEST_BASE : null, downloadMs: !VERCEL && Number(process.env.BX_GITHUB_TIMEOUT_MS) || 50000 });
  if (!schemaFresh) for (const stmt of SOCIAL_SCHEMA.split(';').map((x) => x.trim()).filter(Boolean)) await db.q(stmt);
  // test-only YouTube endpoints (never on Vercel)
  social = makeSocial({ db, enc, dec, store, google, chatFor, prefsGet, testBase: !VERCEL && process.env.BX_YT_TEST_BASE ? process.env.BX_YT_TEST_BASE : null });
  // schema changes are additive (an older release still runs) and the data is backed up first
  await stage('database', async () => {
    const cur = Number(JSON.parse((await db.one("SELECT v FROM meta WHERE k='schema_version'"))?.v || '1'));
    if (cur < SCHEMA_VERSION) {
      // no backup, no change: the site keeps running on the current schema and says why
      let backedUp = true;
      if (Number((await db.one('SELECT COUNT(*) AS n FROM users')).n) > 0) await owner.backup(null, `before-schema-${SCHEMA_VERSION}`).catch((e) => { backedUp = false; migrationProblem = `Database update to schema ${SCHEMA_VERSION} is waiting: the backup before it could not be saved (${redact(e.message)}).`; console.error(migrationProblem); });
      if (backedUp) { await migrateAdded(db); migrationProblem = null; }
    }
  });
  if (!schemaFresh) await metaSet('schema_hash', schemaHash); // after every table exists
  await stage('database', async () => { if (!(await auth.hasOwner())) console.log(VERCEL ? `BloxStash owner setup code: ${SETUP_CODE}` : process.env.OWNER_SETUP_CODE ? 'No owner yet: open the site and use OWNER_SETUP_CODE.' : `No owner yet. Local test setup code: ${SETUP_CODE}`); });
}

const now = () => new Date().toISOString();
const err = (code, message) => Object.assign(new Error(message), { code });
const enc = (t) => { const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv); const d = Buffer.concat([c.update(String(t), 'utf8'), c.final()]); return [iv, c.getAuthTag(), d].map((b) => b.toString('base64')).join('.'); };
const dec = (s) => { const [iv, tag, d] = String(s).split('.').map((x) => Buffer.from(x, 'base64')); const c = crypto.createDecipheriv('aes-256-gcm', ENC_KEY, iv); c.setAuthTag(tag); return Buffer.concat([c.update(d), c.final()]).toString('utf8'); };
const metaGet = async (k, d = null) => { const r = await db.one('SELECT v FROM meta WHERE k=$1', [k]); return r ? JSON.parse(r.v) : d; };
const metaSet = (k, v) => db.q('INSERT INTO meta(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=excluded.v', [k, JSON.stringify(v)]);

// ------------------------------------------------------------------ http helpers
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self' https://*.supabase.co; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  ...(SECURE ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}) };
const send = (res, code, v) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SEC }); res.end(JSON.stringify(v)); };
async function body(req, limit = 3e5) {
  if (VERCEL && req.body !== undefined) { const v = req.body; const t = Buffer.isBuffer(v) ? v.toString('utf8') : typeof v === 'string' ? v : JSON.stringify(v ?? {}); if (t.length > limit) throw err(413, 'Too large.'); return t ? JSON.parse(t) : {}; }
  let n = 0; const c = []; for await (const x of req) { n += x.length; if (n > limit) throw err(413, 'Too large.'); c.push(x); } return c.length ? JSON.parse(Buffer.concat(c).toString('utf8')) : {}; }
const cookies = (req) => Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((x) => x[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
const cookieList = (res, c) => { const cur = res.getHeader ? res.getHeader('Set-Cookie') : null; res.setHeader('Set-Cookie', [...(Array.isArray(cur) ? cur : cur ? [cur] : []), c]); };
const setCookie = (res, t, age = 30 * 86400) => cookieList(res, `bx_s=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${SECURE ? '; Secure' : ''}`);
const ipOf = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
const csrfOk = (req) => ['GET', 'HEAD'].includes(req.method) || (req.headers['x-bloxstash'] === '1' && (!req.headers.origin || req.headers.origin === ORIGIN || (SERVERLESS && req.headers.origin === `https://${req.headers.host}`)));
const hits = new Map();
const rateOk = (req, max = 300) => { const k = ipOf(req), t = Math.floor(Date.now() / 60000), h = hits.get(k); if (!h || h.t !== t) { hits.set(k, { t, n: 1 }); return true; } return ++h.n <= max; };

// ------------------------------------------------------------------ projects
const MAX_ACTIVE = 2; // fair use of the one render PC
const loadP = async (id) => { const r = await db.one('SELECT * FROM projects WHERE id=$1', [id]); if (!r) throw err(404, 'Project not found.'); return { ...r, data: JSON.parse(r.data) }; };
const canRead = (u, p) => p.owner_id === u.id || p.visibility === 'shared';
const canWrite = (u, p, del = false) => u.role !== 'viewer' && (p.owner_id === u.id || (p.visibility === 'shared' && atLeast(u.role, del ? 'admin' : 'editor')));
async function getP(u, id, write = false) { const p = await loadP(id); if (!canRead(u, p)) throw err(404, 'Project not found.'); if (write && !canWrite(u, p)) throw err(403, 'This project is read-only for you.'); return p; }
async function saveP(p, rev = null) {
  const r = await db.q('UPDATE projects SET data=$1, status=$2, visibility=$3, rev=rev+1, updated_at=$4 WHERE id=$5' + (rev != null ? ' AND rev=$6' : '') + ' RETURNING rev', [JSON.stringify(p.data), p.status, p.visibility, now(), p.id, ...(rev != null ? [rev] : [])]);
  if (!r.length) throw err(409, 'This project was changed elsewhere (another window or member). Reload to see the newest version; your text is kept in the editor.');
  p.rev = r[0].rev; return p;
}
async function view(u, p) {
  const files = await db.q('SELECT name, path, size, version, created_at FROM files WHERE project_id=$1 ORDER BY version DESC, name', [p.id]);
  const job = await db.one('SELECT id, kind, state, progress, error, updated_at FROM jobs WHERE project_id=$1 ORDER BY created_at DESC LIMIT 1', [p.id]);
  const links = {};
  for (const f of files) { const key = `${f.name}@${f.version}`; if (!links[f.name]) links[f.name] = { ...f, key, url: await store.downloadUrl(f.path, null, 3600), download: await store.downloadUrl(f.path, `${(p.data.title || 'video').replace(/[^\w\- ]/g, '').trim() || 'video'}-${f.name}`, 3600) }; }
  if (p.data.writer?.state === 'running' && Date.now() - Date.parse(p.data.writer.startedAt || 0) > 3 * 60000) p.data.writer = { ...p.data.writer, state: 'interrupted' };
  return { musicChoice: await music.choice(p), musicForced: await music.ownerForces(p.owner_id), id: p.id, ownerId: p.owner_id, mine: p.owner_id === u.id, visibility: p.visibility, status: p.status, rev: p.rev, createdAt: p.created_at, updatedAt: p.updated_at, ...p.data, files: links, job: job ? { ...job, progress: job.progress ? JSON.parse(job.progress) : null } : null, canWrite: canWrite(u, p) };
}
const STR = (v, n) => String(v ?? '').slice(0, n);
async function libSnapshot() { return metaGet('library', { characters: [], worlds: [] }); }

// ------------------------------------------------------------------ AI keys (per person, encrypted; owner can share)
async function keyFor(u, provider) {
  const own = await db.one('SELECT * FROM user_keys WHERE user_id=$1 AND provider=$2', [u.id, provider]);
  if (own) return { key: dec(own.secret), model: own.model, mine: true };
  const shared = await db.one("SELECT k.* FROM user_keys k JOIN users u ON u.id=k.user_id WHERE k.provider=$1 AND k.shared=1 AND u.role='owner'", [provider]);
  return shared ? { key: dec(shared.secret), model: shared.model, mine: false } : null;
}
async function keysView(u) {
  const own = await db.q('SELECT provider, last4, model, shared, status, updated_at FROM user_keys WHERE user_id=$1', [u.id]);
  const shared = await db.q("SELECT k.provider, k.model FROM user_keys k JOIN users u ON u.id=k.user_id WHERE k.shared=1 AND u.role='owner' AND k.user_id<>$1", [u.id]);
  const out = {};
  for (const k of own) out[k.provider] = { saved: true, last4: k.last4, model: k.model, shared: !!Number(k.shared), status: k.status ? JSON.parse(k.status) : null };
  for (const k of shared) if (!out[k.provider]) out[k.provider] = { saved: true, sharedByOwner: true, model: k.model };
  delete out.gateway; // the gateway has its own, permission-checked route
  delete out['github-repo']; // the repository token belongs to the package installer (not the GitHub Models key)
  return out;
}

// ------------------------------------------------------------------ story writer (async run per project)
const runs = new Map();
// ---- skills selected for a project (at least one); the default is the three production skills
export const DEFAULT_SKILLS = ['roblox-reels', 'roblox-in-this-town', 'captions'];
const skillSelection = (list) => { const l = (Array.isArray(list) ? list : []).map((x) => STR(x, 60)).filter((x) => /^[\w.-]+$/.test(x)); return l.length ? [...new Set(l)].slice(0, 20) : DEFAULT_SKILLS; };
async function knownSkills(u = null, projectId = null) { const s = await ws.skills(); const mine = u ? Object.keys(await packages.skillsFor(u, projectId)) : []; return [...new Set([...mine, ...s.server.filter((k) => k.available).map((k) => k.name), ...(s.pc || []).filter((k) => k.enabled !== false && k.valid !== false).map((k) => k.name)])]; }
async function prefsGet(u) { const r = await db.one('SELECT prefs FROM user_prefs WHERE user_id=$1', [u.id]); return r ? JSON.parse(r.prefs) : {}; }
async function prefsSet(u, patch) { const cur = await prefsGet(u), next = { ...cur, ...patch }; await db.q('INSERT INTO user_prefs(user_id,prefs) VALUES($1,$2) ON CONFLICT (user_id) DO UPDATE SET prefs=excluded.prefs', [u.id, JSON.stringify(next)]); return next; }

// ---- every AI request on the website goes through the provider router (server/ai-router-hub.mjs)
// A server that runs on the owner's PC (FreeLLMAPI, Ollama, LM Studio) cannot be reached from the website: the request is
// handed to the render PC, which calls it on 127.0.0.1 and sends the answer back. Only the owner's own key, or a key the
// owner shared, goes there (a member's own local server is on the member's computer, which the website cannot reach).
const relayWait = (ms) => new Promise((r) => setTimeout(r, ms));
async function relayAI(u, id, k, payload, waitMs = 52000) {
  const name = AI_NAMES[id] || id;
  if (k.mine && !auth.isOwner(u)) throw Object.assign(new Error(`${name} on the website runs through the owner's render PC. Ask the owner to share their ${name} key (Connect AI > Share with members), or use ${name} in the PC app on your own computer.`), { kind: 'not_configured' });
  if (!(await agentInfo()).online) throw Object.assign(new Error(`${name} runs on the render PC, and the render PC is offline. Start it (it starts by itself when the PC signs in), then try again.`), { kind: 'unreachable' });
  const rid = crypto.randomUUID();
  await db.q('INSERT INTO ai_relay(id,user_id,provider,request,state,result,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$7)', [rid, u.id, id, enc(JSON.stringify({ ...payload, signal: undefined, key: k.key, model: k.model || null })), 'queued', null, now()]);
  const t0 = Date.now();
  try {
    let r = null;
    while (Date.now() - t0 < waitMs) {
      if (payload.signal?.aborted) throw Object.assign(new Error('The request was cancelled.'), { kind: 'cancelled' });
      await relayWait(800);
      r = await db.one('SELECT state, result FROM ai_relay WHERE id=$1', [rid]);
      if (r?.state === 'done') { const x = JSON.parse(dec(r.result)); if (x.ok) return x; throw Object.assign(new Error(x.message || `${name} failed on the render PC.`), { kind: x.kind || 'provider_error' }); }
    }
    // never picked up: safe to try another provider; picked up: it may have been sent, so it is not repeated
    throw r?.state === 'running' ? Object.assign(new Error(`${name} on the render PC did not answer within ${Math.round(waitMs / 1000)} s.`), { kind: 'timeout' })
      : Object.assign(new Error(`The render PC did not pick up the ${name} request within ${Math.round(waitMs / 1000)} s (it may be busy or asleep).`), { kind: 'unreachable' });
  } finally { await db.q('DELETE FROM ai_relay WHERE id=$1', [rid]).catch(() => {}); }
}
async function callProvider(u, id, { system, user, signal, maxTokens }) {
  if (id === 'gateway') return gwHub.chat(u, { system, user, signal, maxTokens });
  if (TEXT_PROVIDERS[id]?.local) { const k = await keyFor(u, id); if (!k) throw Object.assign(new Error(`${AI_NAMES[id]} has no saved key here.`), { kind: 'not_configured' }); const r = await relayAI(u, id, k, { system, user, maxTokens: maxTokens || 16000, json: true, signal }); return { text: r.text, model: r.model, usage: r.usage }; }
  const k = await keyFor(u, id);
  const r = await chatFull(id, { base: AI_TEST_BASE, system, user, key: k.key, model: k.model || undefined, signal, ...(maxTokens ? { maxTokens } : {}) });
  return { text: r.text, model: r.model, usage: r.usage };
}
const label = (r) => `${AI_NAMES[r.provider]}, model ${r.model}${r.switched ? ` (switched from ${AI_NAMES[r.requested] || r.requested}: ${r.attempts.at(-1)?.kind || 'unavailable'})` : ''}`;
async function chatFor(u, { system, user }) {
  try { const r = await router.generate(u, { system, user, task: 'text' }); return { text: r.text, route: label(r) }; }
  catch (e) { if (Number.isInteger(e.code)) throw e; throw err(e.kind === 'not_configured' ? 409 : 502, `AI: ${e.message}`.slice(0, 300)); }
}
const OTHER_PROVIDERS = { elevenlabs: { name: 'ElevenLabs', model: null, note: 'Voice (text to speech)' }, youtube: { name: 'YouTube Data API', model: null, note: 'Radar search (free key, 10,000 units a day)' }, ...Object.fromEntries(Object.entries(DATA_APIS).map(([k, v]) => [k, { name: v.name, model: null, note: v.note, social: true, fields: v.fields || null }])) };
async function testYouTube(key) {
  const t = Date.now();
  const r = await fetch(`${!VERCEL && process.env.BX_RADAR_TEST_API ? process.env.BX_RADAR_TEST_API : 'https://www.googleapis.com/youtube/v3'}/videoCategories?part=snippet&regionCode=US`, { headers: { 'X-goog-api-key': key }, signal: AbortSignal.timeout(15000) }).catch((e) => ({ ok: false, status: 0, json: async () => ({ error: { message: e.cause?.code || e.name } }) }));
  const b = await r.json().catch(() => ({}));
  if (!r.ok) { const m = String(b?.error?.message || r.status).replace(/AIza[\w-]{20,}/g, '[key]').slice(0, 200); return { state: 'failed', kind: r.status === 400 ? 'auth' : r.status === 403 ? 'forbidden' : r.status ? 'provider_error' : 'unreachable', detail: `HTTP ${r.status}: ${m}` }; }
  return { state: 'connected', detail: `YouTube Data API reachable (${(b.items || []).length} categories)`, ms: Date.now() - t };
}

async function startWriter(u, p, action, via) {
  if (p.data.writer?.state === 'running' && runs.has(p.id)) throw err(409, 'The story writer is already running for this project.');
  await router.assertAllowed(u, via);
  const prefs = await router.prefsOf(u);
  const wanted = via && via !== 'auto' ? via : prefs.primary || 'auto';
  const runId = crypto.randomUUID();
  p.data.writer = { state: 'running', action, route: wanted, runId, startedAt: now() };
  await saveP(p);
  const ac = new AbortController();
  runs.set(p.id, { runId, ac });
  const lib = await libSnapshot();
  const selected = skillSelection(p.data.skills);
  // every selected skill must be readable here; a skill installed only on the render PC is never silently skipped
  const installed = await packages.skillsFor(u, p.id);
  const extra = Object.fromEntries(selected.filter((n) => installed[n]).map((n) => [n, installed[n].files]));
  const notHere = selected.filter((n) => !extra[n] && !fs.existsSync(path.join(ROOT, '.claude', 'skills', n, 'SKILL.md')));
  let pack = notHere.length ? null : instructionPack(selected, action === 'fit' ? 'fit' : 'story', 'openai', extra);
  const stop = notHere.length ? `Selected skill${notHere.length > 1 ? 's' : ''} ${notHere.join(', ')} ${notHere.length > 1 ? 'are' : 'is'} installed on the render PC only, so the website cannot read ${notHere.length > 1 ? 'their' : 'its'} instructions to write the story. Write this story in the PC app's Video Maker, or remove ${notHere.length > 1 ? 'them' : 'it'} from Production Skills. Your project is unchanged.`
    : !pack.skills.length ? `None of the selected skills (${selected.join(', ')}) gives story-writing instructions (${pack.skipped.map((x) => `${x.name}: ${x.why}`).join('; ')}). Add a story skill such as roblox-in-this-town.` : null;
  if (stop) { p.data.writer = { state: 'failed', action, at: now(), finishedAt: now(), diagnostic: { kind: 'skills_missing', cause: 'A selected production skill cannot be used here', details: stop, possibleCauses: [], actions: ['Open Production Skills'] } }; runs.delete(p.id); return saveP(p); }
  const systemFor = (id) => { pack = instructionPack(selected, action === 'fit' ? 'fit' : 'story', id, extra); return `You are the story writer of the BloxStash video engine (three.js in Remotion, not Roblox Studio). Follow these installed skill files exactly where they apply to the STORY and SCRIPT; ignore anything about Roblox Studio, MCP, Luau or rendering.\n\n${pack.text}\n\nReply with JSON only.`; };
  const work = (async () => {
    let result;
    try {
      const reply = await router.generate(u, { system: systemFor, user: brief({ ...p.data, castIds: p.data.castIds || [] }, action, lib), task: action, projectId: p.id, requested: via, signal: ac.signal });
      const text = reply.text;
      let json = null; try { json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch { /* checked */ }
      const script = String(json?.script || '').split('\n').map((x) => x.trim()).filter(Boolean).join('\n');
      if (script.split('\n').length < 8 || script.split(/\s+/).length < 120) throw Object.assign(new Error('The answer was not a usable script.'), { kind: 'invalid_response' });
      result = { ok: true, script, json, label: label(reply), model: reply.model, provider: reply.provider, switched: reply.switched, requested: reply.requested };
    } catch (e) { result = { ok: false, kind: e.kind || 'invalid_response', message: e.message, alternatives: e.alternatives || [], requested: e.requested || null, attempts: (e.attempts || []).map((a) => ({ name: AI_NAMES[a.provider], kind: a.kind, skipped: !!a.skipped })) }; }
    if (!SERVERLESS && runs.get(p.id)?.runId !== runId) return; // cancelled or superseded: never write
    runs.delete(p.id);
    const fresh = await loadP(p.id);
    if (fresh.data.writer?.runId !== runId || fresh.data.writer?.state !== 'running') return; // cancelled (saved state) or superseded
    if (result.ok) {
      if (fresh.data.script) fresh.data.scriptVersions = [...(fresh.data.scriptVersions || []), { n: (fresh.data.scriptVersions || []).length + 1, at: now(), script: fresh.data.script, source: `before ${action}` }].slice(-30);
      Object.assign(fresh.data, { script: result.script, skillsUsed: { selected, installed: Object.keys(extra).map((n) => ({ name: n, version: installed[n].version, packageId: installed[n].packageId })), used: pack.skills, files: pack.files, detail: pack.detail, skipped: pack.skipped, conflicts: pack.conflicts, at: now() }, storyMeta: { provider: `${result.label}, with skill files`, model: result.model, planted: result.json.planted_details, hook: result.json.hook_check, files: pack.files }, writer: { state: 'done', action, route: result.provider, switched: result.switched, requested: result.requested, finishedAt: now(), words: result.script.split(/\s+/).length } });
      if (['story_approved'].includes(fresh.status)) fresh.status = 'draft';
    } else fresh.data.writer = { state: 'failed', action, route: result.requested || wanted, finishedAt: now(), alternatives: result.alternatives, attempts: result.attempts, diagnostic: { kind: result.kind, cause: causeOf(result.kind) === 'Unknown error' ? 'The request could not be completed.' : causeOf(result.kind), details: result.message, possibleCauses: [], actions: ['Retry', 'Open Connect AI'] } };
    await saveP(fresh).catch(() => {});
  })();
  if (SERVERLESS) await work; // a serverless function is frozen after it answers: finish the story inside the request
}

// ------------------------------------------------------------------ queue
async function queueJob(u, p, kind) {
  const active = await db.one("SELECT COUNT(*) AS n FROM jobs WHERE owner_id=$1 AND state IN ('queued','running')", [p.owner_id]);
  if (Number(active.n) >= MAX_ACTIVE) throw err(429, `At most ${MAX_ACTIVE} videos per person can wait or render at once. Nothing was lost; try again when one finishes.`);
  const dup = await db.one("SELECT id FROM jobs WHERE project_id=$1 AND state IN ('queued','running')", [p.id]);
  if (dup) throw err(409, 'This project is already in the render queue.');
  const id = crypto.randomUUID();
  await db.q('INSERT INTO jobs(id,project_id,owner_id,kind,state,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, p.id, p.owner_id, kind, 'queued', now(), now()]);
  return id;
}
async function agentInfo() { const a = await metaGet('agent', null); return { online: !!a && Date.now() - Date.parse(a.seen) < 120000, lastSeen: a?.seen || null, pcName: a?.name || null }; }

// ------------------------------------------------------------------ routes
async function authRoutes(req, res, url, u) {
  const p = url.pathname, m = req.method, ip = ipOf(req), ua = req.headers['user-agent'];
  const need = (role) => { if (!u) throw err(401, 'Sign in first.'); if (!atLeast(u.role, role)) throw err(403, 'Your role does not allow this.'); };
  let x;
  if (p === '/auth/status') {
    const has = await auth.hasOwner(), ownerByGoogle = !!(OWNER_EMAIL && google.enabled);
    const setupNeeded = !has && !ownerByGoogle;
    if (setupNeeded && VERCEL) console.log(`BloxStash owner setup code: ${SETUP_CODE}`);
    return send(res, 200, { setupNeeded, signedIn: !!u, setupHint: VERCEL ? 'vercel' : 'local', google: google.enabled, ownerByGoogle, ownerPending: !has && ownerByGoogle });
  }
  if (p === '/auth/google/start' && m === 'GET') {
    try { const g = google.start({ invite: url.searchParams.get('invite') }); cookieList(res, `bx_g=${g.cookie}; HttpOnly; SameSite=Lax; Path=/auth/google; Max-Age=600${SECURE ? '; Secure' : ''}`); res.writeHead(302, { Location: g.location, 'Cache-Control': 'no-store' }); return res.end(); }
    catch (e) { res.writeHead(302, { Location: `/#/signin-error/${encodeURIComponent(e.message)}` }); return res.end(); }
  }
  if (p === '/auth/google/callback' && m === 'GET') {
    cookieList(res, `bx_g=; HttpOnly; SameSite=Lax; Path=/auth/google; Max-Age=0${SECURE ? '; Secure' : ''}`);
    let purpose = null;
    try {
      const who = await google.callback(url, cookies(req).bx_g); purpose = who.purpose;
      if (who.purpose === 'youtube') {
        if (!u || u.id !== who.uid) throw err(403, 'Sign in to BloxStash in this browser first, then connect YouTube again.');
        const acc = await social.connectYouTube(u.id, who); await auth.log(u.id, 'youtube.connected', acc.name, ip);
        res.writeHead(302, { Location: '/#/autopost/connected', 'Cache-Control': 'no-store' }); return res.end();
      }
      setCookie(res, await auth.googleSignIn(who, ip, ua)); res.writeHead(302, { Location: '/#/home', 'Cache-Control': 'no-store' }); return res.end();
    }
    catch (e) {
      if (!Number.isInteger(e.code)) console.error('google callback:', e);
      const msg = Number.isInteger(e.code) ? e.message : purpose ? 'Connecting YouTube failed on the server.' : 'Google sign-in failed on the server.';
      res.writeHead(302, { Location: purpose || (u && /youtube|channel|permission/i.test(msg)) ? `/#/autopost/error/${encodeURIComponent(msg)}` : `/#/signin-error/${encodeURIComponent(msg)}` }); return res.end();
    }
  }
  // connect a YouTube channel (the member's own Google account; separate from signing in)
  if (p === '/auth/youtube/start' && m === 'GET') {
    if (!u) { res.writeHead(302, { Location: '/' }); return res.end(); }
    try {
      const scopes = [YT_SCOPES.upload, YT_SCOPES.read, YT_SCOPES.analytics, ...(url.searchParams.get('revenue') === '1' ? [YT_SCOPES.money] : [])];
      const g = google.start({ purpose: 'youtube', uid: u.id, scopes });
      cookieList(res, `bx_g=${g.cookie}; HttpOnly; SameSite=Lax; Path=/auth/google; Max-Age=600${SECURE ? '; Secure' : ''}`); res.writeHead(302, { Location: g.location, 'Cache-Control': 'no-store' }); return res.end();
    } catch (e) { res.writeHead(302, { Location: `/#/autopost/error/${encodeURIComponent(e.message)}` }); return res.end(); }
  }
  if (p === '/auth/setup' && m === 'POST') { const b = await body(req); await auth.setupOwner(b, ip); setCookie(res, await auth.login(b, ip, ua)); return send(res, 200, { ok: true }); }
  if (p === '/auth/login' && m === 'POST') { setCookie(res, await auth.login(await body(req), ip, ua)); return send(res, 200, { ok: true }); }
  if (p === '/auth/logout' && m === 'POST') { await auth.logout(cookies(req).bx_s); setCookie(res, '', 0); return send(res, 200, { ok: true }); }
  if ((x = p.match(/^\/auth\/invite\/([\w-]{20,80})$/))) { if (m === 'GET') return send(res, 200, await auth.inviteInfo(x[1])); if (m === 'POST') { setCookie(res, await auth.acceptInvite(x[1], await body(req), ip, ua)); return send(res, 200, { ok: true }); } }
  if ((x = p.match(/^\/auth\/reset\/([\w-]{20,80})$/)) && m === 'POST') { await auth.useReset(x[1], (await body(req)).password, ip); return send(res, 200, { ok: true }); }
  if (p === '/auth/members' && m === 'GET') { need('admin'); return send(res, 200, { members: await auth.members(), invites: await auth.listInvites() }); }
  if (p === '/auth/invites' && m === 'POST') { need('admin'); return send(res, 200, { link: `${ORIGIN}/#/invite/${await auth.createInvite(u, await body(req))}` }); }
  if ((x = p.match(/^\/auth\/invites\/([a-f0-9]{12})$/)) && m === 'DELETE') { need('admin'); await auth.revokeInvite(u, x[1]); return send(res, 200, { ok: true }); }
  if ((x = p.match(/^\/auth\/members\/([\w-]{36})$/)) && m === 'PATCH') { need('admin'); const b = await body(req); if (b.role) await auth.setRole(u, x[1], b.role); if ('disabled' in b) await auth.setDisabled(u, x[1], !!b.disabled); return send(res, 200, { ok: true }); }
  if ((x = p.match(/^\/auth\/members\/([\w-]{36})\/reset$/)) && m === 'POST') { need('admin'); return send(res, 200, { link: `${ORIGIN}/#/reset/${await auth.createReset(u, x[1])}` }); }
  if (p === '/auth/agent-setup') { if (!u || u.role !== 'owner') throw err(403, 'Only the owner can see the render PC token.'); return send(res, 200, { hubUrl: ORIGIN, agentToken: AGENT_TOKEN }); }
  if (p === '/auth/audit') { need('admin'); return send(res, 200, { audit: await auth.auditLog() }); }
  return send(res, 404, { error: 'no such action' });
}

// ---- Owner Control: only the verified owner (checked here on every request, never in the browser)
async function ownerRoutes(req, res, p, m, u) {
  if (!auth.isOwner(u)) { await auth.log(u.id, 'owner.denied', p); return send(res, 403, { error: 'Owner Control is only for the owner.' }); }
  if (p === '/api/owner/overview' && m === 'GET') return send(res, 200, { ...(await owner.overview()), problems: [storageProblem && `Storage: ${storageProblem}`, migrationProblem].filter(Boolean) });
  if (p === '/api/owner/backups' && m === 'GET') return send(res, 200, { backups: await owner.backups() });
  if (p === '/api/owner/backups' && m === 'POST') return send(res, 200, await owner.backup(u, 'manual'));
  if (p === '/api/owner/updates' && m === 'GET') return send(res, 200, await owner.checkUpdates());
  if (p === '/api/owner/audit' && m === 'GET') return send(res, 200, { audit: await auth.auditLog() });
  return send(res, 404, { error: 'no such owner action' });
}

async function apiRoutes(req, res, url, u) {
  const p = url.pathname, m = req.method;
  const editor = () => { if (!atLeast(u.role, 'editor')) throw err(403, 'Viewers cannot change anything.'); };
  let x;
  if (p.startsWith('/api/owner/')) return ownerRoutes(req, res, p, m, u);
  if (p === '/api/me') { const [prefs, agent] = await Promise.all([prefsGet(u), agentInfo()]); return send(res, 200, { prefs, user: u, isOwner: auth.isOwner(u), version: currentVersion().version, agent, duration: DURATION, maxActive: MAX_ACTIVE, storage: store.kind }); }
  if (p === '/api/library') { const l = await libSnapshot(), vis = (x) => !x.ownerId || x.ownerId === u.id || x.shared; return send(res, 200, { characters: l.characters.filter(vis).map((c) => ({ id: c.id, name: c.name, role: c.role, personality: c.personality, shirt: c.look?.shirt })), worlds: l.worlds.filter(vis).map((w) => ({ id: w.id, name: w.name, locations: w.locations })) }); }
  if (p === '/api/projects' && m === 'GET') { const rows = await db.q("SELECT * FROM projects WHERE owner_id=$1 OR visibility='shared' ORDER BY updated_at DESC LIMIT 200", [u.id]); return send(res, 200, await Promise.all(rows.map((r) => view(u, { ...r, data: JSON.parse(r.data) })))); }
  if (p === '/api/projects' && m === 'POST') {
    editor(); const b = await body(req); const lib = await libSnapshot();
    const id = `p-${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
    const prefs = await prefsGet(u);
    const data = { music: b.music === 'yes' || b.music === 'no' ? b.music : null, skills: skillSelection(prefs.defaultSkills), title: STR(b.title, 120) || 'Untitled story', premise: STR(b.premise, 4000), format: b.format === 'world' ? 'In This World' : 'In This Town', tone: STR(b.tone, 40) || 'Rule world with a twist', ending: STR(b.ending, 160), language: 'English',
      castIds: (Array.isArray(b.castIds) ? b.castIds : []).filter((c) => lib.characters.some((x) => x.id === c)).slice(0, 6), worldId: lib.worlds.some((w) => w.id === b.worldId) ? b.worldId : lib.worlds[0]?.id || null, targetSeconds: clampTarget(b.targetSeconds), script: STR(b.script, 8000), scriptVersions: [], ownerName: u.name };
    await db.q('INSERT INTO projects(id,owner_id,visibility,data,status,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, u.id, b.visibility === 'shared' ? 'shared' : 'private', JSON.stringify(data), 'draft', now(), now()]);
    return send(res, 200, await view(u, await loadP(id)));
  }
  if ((x = p.match(/^\/api\/projects\/([\w-]+)\/editor$/)) && m === 'GET') {
    const pr = await getP(u, x[1]), e = await metaGet(`editor:${pr.id}`, null);
    return send(res, 200, { available: !!e, editor: e, saved: { edits: pr.data.edits || {}, captions: pr.data.captions || null, voice: pr.data.voice || null, audio: pr.data.audio || null, music: pr.data.music ?? null, script: pr.data.script || '' }, status: pr.status, pcOnline: (await agentInfo()).online });
  }
  if ((x = p.match(/^\/api\/projects\/([\w-]+)$/))) {
    if (m === 'GET') return send(res, 200, await view(u, await getP(u, x[1])));
    if (m === 'PUT') {
      editor(); const b = await body(req); const pr = await getP(u, x[1], true);
      if ('music' in b) { if (!['yes', 'no'].includes(b.music)) throw err(400, 'Background music is Yes or No.'); pr.data.music = b.music; }
      if ('skills' in b) {
        if (!Array.isArray(b.skills) || !b.skills.length) throw err(400, 'Select at least one skill.');
        const known = await knownSkills(u, pr.id); const bad = b.skills.filter((x) => !known.includes(x));
        if (bad.length) throw err(400, `Unknown skill: ${bad.join(', ')}`);
        pr.data.skills = skillSelection(b.skills);
      }
      for (const k of ['title', 'premise', 'tone', 'ending']) if (k in b) pr.data[k] = STR(b[k], k === 'premise' ? 4000 : 160);
      if ('targetSeconds' in b) pr.data.targetSeconds = clampTarget(b.targetSeconds);
      if ('edits' in b) pr.data.edits = cleanEdits(b.edits, 120);
      if (b.captions && typeof b.captions === 'object') pr.data.captions = { maxWords: Math.max(1, Math.min(3, Number(b.captions.maxWords) || 3)), case: b.captions.case === 'lower' ? 'lower' : 'upper', y: Math.max(0.5, Math.min(0.8, Number(b.captions.y) || 0.715)), size: Math.max(0.02, Math.min(0.05, Number(b.captions.size) || 0.032)), maxWidth: Math.max(0.4, Math.min(0.68, Number(b.captions.maxWidth) || 0.64)), keys: STR(b.captions.keys, 200).toUpperCase() };
      if (b.voice && typeof b.voice === 'object') pr.data.voice = { engine: 'kokoro', voice: /^[a-z]{2}_[a-z]+$/.test(String(b.voice.voice)) ? String(b.voice.voice) : 'am_puck', speed: Math.max(0.8, Math.min(1.6, Number(b.voice.speed) || 1.3)) };
      if (b.audio && typeof b.audio === 'object') { const n = (v, d, lo, hi) => { const q = Number(v); return Number.isFinite(q) ? Math.max(lo, Math.min(hi, q)) : d; }; pr.data.audio = { voiceGain: n(b.audio.voiceGain, 1, 0, 2), musicGain: n(b.audio.musicGain, 0.55, 0, 1.5), sfxGain: n(b.audio.sfxGain, 0.5, 0, 1.5), fade: n(b.audio.fade, 1.3, 0, 5), musicFile: '' }; }
      if (Array.isArray(b.castIds)) pr.data.castIds = b.castIds.slice(0, 6).map((c) => STR(c, 60));
      if (b.worldId) pr.data.worldId = STR(b.worldId, 60);
      if (b.visibility && pr.owner_id === u.id) pr.visibility = b.visibility === 'shared' ? 'shared' : 'private';
      if ('script' in b) {
        const s = STR(b.script, 8000).split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
        if (s !== pr.data.script) {
          if (pr.data.script && pr.data.scriptSource !== 'edit') pr.data.scriptVersions = [...(pr.data.scriptVersions || []), { n: (pr.data.scriptVersions || []).length + 1, at: now(), script: pr.data.script, source: 'before your edits' }].slice(-30);
          pr.data.script = s; pr.data.scriptSource = 'edit';
          if (pr.status === 'story_approved') pr.status = 'draft';
        }
      }
      return send(res, 200, await view(u, await saveP(pr, b.rev ?? null)));
    }
    if (m === 'DELETE') {
      const pr = await loadP(x[1]); if (!canRead(u, pr)) throw err(404, 'Project not found.'); if (!(pr.owner_id === u.id || atLeast(u.role, 'admin'))) throw err(403, 'Only the creator or an admin can delete this project.');
      const files = await db.q('SELECT path FROM files WHERE project_id=$1', [pr.id]);
      await store.remove(files.map((f) => f.path)).catch(() => {});
      await db.q('DELETE FROM projects WHERE id=$1', [pr.id]);
      return send(res, 200, { deleted: pr.id });
    }
  }
  if ((x = p.match(/^\/api\/projects\/([\w-]+)\/(write|cancel-write|approve-story|approve-stills|cancel-render|save-version|duplicate|retry)$/)) && m === 'POST') {
    editor(); const b = await body(req); const pr = await getP(u, x[1], true); const a = x[2];
    if (a === 'write') { await startWriter(u, pr, ['generate', 'rewrite', 'hook', 'fit', 'dialogue'].includes(b.action) ? b.action : 'generate', b.via); return send(res, 200, await view(u, await loadP(pr.id))); }
    if (a === 'cancel-write') { runs.get(pr.id)?.ac.abort(); runs.delete(pr.id); /* serverless: the saved "cancelled" state stops the run from writing */ if (pr.data.writer?.state === 'running') { pr.data.writer = { ...pr.data.writer, state: 'cancelled', finishedAt: now() }; await saveP(pr); } return send(res, 200, await view(u, pr)); }
    if (a === 'save-version') { if (!pr.data.script) throw err(409, 'No script yet.'); pr.data.scriptVersions = [...(pr.data.scriptVersions || []), { n: (pr.data.scriptVersions || []).length + 1, at: now(), script: pr.data.script, source: 'saved by you' }].slice(-30); return send(res, 200, await view(u, await saveP(pr))); }
    if (a === 'approve-story') {
      const words = (pr.data.script || '').split(/\s+/).filter(Boolean).length;
      if (words < 120) throw err(409, 'Write or generate the script first (it needs about 180-215 words for 50-60 seconds).');
      if (!pr.data.castIds?.length) throw err(409, 'Pick at least the main character first.');
      await music.requireChoice(pr);
      pr.status = 'queued_preview'; await saveP(pr); await queueJob(u, pr, 'preview');
      return send(res, 200, await view(u, pr));
    }
    if (a === 'approve-stills') { if (pr.status !== 'stills_ready') throw err(409, 'There are no preview stills waiting for approval.'); await music.requireChoice(pr); pr.status = 'queued_final'; await saveP(pr); await queueJob(u, pr, 'final'); return send(res, 200, await view(u, pr)); }
    if (a === 'duplicate') {
      // a new private draft with the same story, settings and skills (no videos, no render history)
      const id2 = `p-${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
      const d = JSON.parse(JSON.stringify(pr.data)); Object.assign(d, { title: STR(`${pr.data.title} copy`, 120), writer: null, lastError: null, video: null, qa: null, durationCheck: null, ownerName: u.name });
      await db.q('INSERT INTO projects(id,owner_id,visibility,data,status,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7)', [id2, u.id, 'private', JSON.stringify(d), 'draft', now(), now()]);
      return send(res, 200, await view(u, await loadP(id2)));
    }
    if (a === 'retry') {
      // the stage that failed runs again (preview or final), with the same story and settings
      if (pr.status !== 'failed') throw err(409, 'Nothing failed: there is no stage to retry.');
      const last = await db.one('SELECT kind FROM jobs WHERE project_id=$1 ORDER BY created_at DESC LIMIT 1', [pr.id]);
      if (!last) throw err(409, 'The failure was before rendering (story stage): fix the story and approve it again.');
      await music.requireChoice(pr);
      await queueJob(u, pr, last.kind); // first: a full queue (429) leaves the project as it was
      pr.status = last.kind === 'final' ? 'queued_final' : 'queued_preview'; pr.data.lastError = null; await saveP(pr);
      return send(res, 200, await view(u, pr));
    }
    if (a === 'cancel-render') { await db.q("UPDATE jobs SET state='cancelled', updated_at=$1 WHERE project_id=$2 AND state IN ('queued','running')", [now(), pr.id]); pr.status = 'cancelled'; await saveP(pr); return send(res, 200, await view(u, pr)); }
  }
  if ((x = p.match(/^\/api\/projects\/([\w-]+)\/versions\/(\d+)\/restore$/)) && m === 'POST') {
    editor(); const pr = await getP(u, x[1], true); const v = (pr.data.scriptVersions || [])[Number(x[2])]; if (!v) throw err(404, 'No such version.');
    if (pr.data.script && pr.data.script !== v.script) pr.data.scriptVersions = [...pr.data.scriptVersions, { n: pr.data.scriptVersions.length + 1, at: now(), script: pr.data.script, source: 'before restoring' }].slice(-30);
    pr.data.script = v.script; pr.data.scriptSource = 'restore'; if (pr.status === 'story_approved') pr.status = 'draft';
    return send(res, 200, await view(u, await saveP(pr)));
  }
  // ---- Characters and Worlds (edits are applied by the render PC to the library the renderer uses)
  if (p === '/api/workspace/library' && m === 'GET') return send(res, 200, await ws.library(u));
  if (p === '/api/characters' && m === 'POST') return send(res, 200, await ws.saveCharacter(u, await body(req)));
  if (p === '/api/worlds/duplicate' && m === 'POST') return send(res, 200, await ws.duplicateWorld(u, await body(req)));
  if ((x = p.match(/^\/api\/library-changes\/([\w-]{36})$/)) && m === 'DELETE') { await ws.dismiss(u, x[1]); return send(res, 200, { ok: true }); }
  if (p === '/api/skills' && m === 'GET') {
    const pid = url.searchParams.get('project'); if (pid) await getP(u, pid);
    const mine = await packages.skillsFor(u, pid);
    return send(res, 200, { ...(await ws.skills()), installed: Object.values(mine).map((k) => ({ name: k.name, title: k.name, description: k.description, version: k.version, destination: k.destination, packageId: k.packageId, available: true })), selectable: await knownSkills(u, pid), defaults: DEFAULT_SKILLS, mine: skillSelection((await prefsGet(u)).defaultSkills) });
  }
  // ---- imported skills and plugins (server/packages-hub.mjs checks who may do what)
  if (p === '/api/packages' && m === 'GET') return send(res, 200, await packages.list(u));
  if (p === '/api/packages/refs' && m === 'POST') { editor(); return send(res, 200, await packages.refs(u, (await body(req)).url)); }
  if (p === '/api/packages/inspect' && m === 'POST') { editor(); return send(res, 200, await packages.inspect(u, (await body(req, INLINE_LIMIT * 1.5)).source)); }
  // ---- uploads in parts, and the background song (server/music-hub.mjs)
  if ((x = p.match(/^\/api\/uploads\/(package|music)$/)) && m === 'POST') { editor(); return send(res, 200, await music.part(u, x[1], await body(req, PART_LIMIT * 1.5))); }
  if (p === '/api/music' && m === 'GET') return send(res, 200, await music.view(u));
  if (p === '/api/music' && m === 'PUT') { editor(); const r = await music.save(u, await body(req)); await auth.log(u.id, 'music.upload', r.song?.name || '', ipOf(req)); return send(res, 200, r); }
  if (p === '/api/music' && m === 'DELETE') { editor(); return send(res, 200, await music.remove(u)); }
  if (p === '/api/music/all' && m === 'PUT') { editor(); return send(res, 200, await music.setAll(u, !!(await body(req)).on)); }
  if (p === '/api/packages/install' && m === 'POST') { editor(); const b = await body(req, INLINE_LIMIT * 1.5); const r = await packages.install(u, b); for (const k of r.results.filter((v) => v.ok)) await auth.log(u.id, 'package.install', `${k.name} -> ${b.destination}`, ipOf(req)); return send(res, 200, r); }
  if (p === '/api/packages/github-token' && m === 'PUT') return send(res, 200, await packages.saveToken(u, (await body(req)).token));
  if (p === '/api/packages/github-token' && m === 'DELETE') return send(res, 200, await packages.removeToken(u));
  if ((x = p.match(/^\/api\/packages\/([\w-]{36})$/))) {
    if (m === 'GET') return send(res, 200, await packages.details(u, x[1]));
    if (m === 'DELETE') { const r = await packages.uninstall(u, x[1]); await auth.log(u.id, 'package.uninstall', x[1], ipOf(req)); return send(res, 200, r); }
  }
  if ((x = p.match(/^\/api\/packages\/([\w-]{36})\/(enable|disable|reinstall|check|update|rollback)$/)) && m === 'POST') {
    const [, id, op] = x;
    const r = op === 'enable' || op === 'disable' ? await packages.setEnabled(u, id, op === 'enable') : await packages[op](u, id);
    await auth.log(u.id, `package.${op}`, id, ipOf(req));
    return send(res, 200, r);
  }
  if (p === '/api/prefs' && m === 'GET') return send(res, 200, await prefsGet(u));
  if (p === '/api/prefs' && m === 'PUT') {
    const b = await body(req), patch = {};
    if ('theme' in b) patch.theme = b.theme === 'light' ? 'light' : 'dark';
    if ('textProvider' in b) await router.savePrefs(u, { primary: b.textProvider });
    if ('zone' in b) { try { new Intl.DateTimeFormat('en', { timeZone: STR(b.zone, 60) }); patch.zone = STR(b.zone, 60); } catch { throw err(400, 'Unknown time zone.'); } }
    if ('defaultSkills' in b) { if (!Array.isArray(b.defaultSkills) || !b.defaultSkills.length) throw err(400, 'Select at least one skill.'); const known = await knownSkills(u); patch.defaultSkills = skillSelection(b.defaultSkills.filter((x) => known.includes(x))); if (!patch.defaultSkills.length) throw err(400, 'Select at least one installed skill.'); }
    return send(res, 200, await prefsSet(u, patch));
  }
  // ---- Schedule (a posting plan per member, in their time zone; posting itself arrives with Auto Post)
  if (p === '/api/schedule' && m === 'GET') {
    const items = await ws.listSchedule(u, STR(url.searchParams.get('from') || '0000', 30), STR(url.searchParams.get('to') || '9999', 30));
    const posts = await social.postsFor(items.map((i) => i.id));
    const acc = social.accountView(await social.account(u.id));
    return send(res, 200, { items: items.map((i) => ({ ...i, post: posts[i.id] })), platforms: PLATFORMS, youtube: acc, platformStatus: PLATFORM_STATUS, agent: await agentInfo() });
  }
  if (p === '/api/schedule' && m === 'POST') {
    editor(); const b = await body(req);
    if (b.state !== 'cancelled' && await social.duplicate(u.id, STR(b.projectId, 60), STR(b.platform, 20))) throw err(409, 'This video is already on your calendar for that platform.');
    const it = await ws.saveSchedule(u, b); await social.ensurePost(u.id, it.id); return send(res, 200, it); }
  if ((x = p.match(/^\/api\/schedule\/([\w-]{36})$/))) {
    if (m === 'PUT') {
      const b = await body(req);
      const cur = await db.one('SELECT * FROM schedule WHERE id=$1 AND user_id=$2', [x[1], u.id]);
      const onlyState = cur && Object.keys(b).every((k) => k === 'state');
      if (!onlyState || b.state === 'cancelled') await social.guardEdit(u, x[1]);
      const it = await ws.saveSchedule(u, b, x[1]);
      if ('state' in b && cur && b.state !== cur.state) await social.cancelled(u, x[1], it.state);
      return send(res, 200, it);
    }
    if (m === 'DELETE') { await social.guardEdit(u, x[1]); await db.q('DELETE FROM posts WHERE schedule_id=$1 AND user_id=$2', [x[1], u.id]); await ws.deleteSchedule(u, x[1]); return send(res, 200, { ok: true }); }
  }
  if ((x = p.match(/^\/api\/schedule\/([\w-]{36})\/(publishing|publish-now|draft)$/)) && m === 'POST') {
    editor(); const b = await body(req);
    if (x[2] === 'publishing') return send(res, 200, await social.setPublish(u, x[1], { allow: !!b.allow, visibility: b.visibility, qaOverride: !!b.qaOverride }));
    if (x[2] === 'publish-now') return send(res, 200, await social.publishNow(u, x[1], { visibility: b.visibility, qaOverride: !!b.qaOverride }));
    return send(res, 200, await social.toDraft(u, x[1]));
  }
  // ---- Auto Post: connected accounts, approval mode and rules, waiting videos, history
  if (p === '/api/autopost' && m === 'GET') {
    const prefs = await prefsGet(u);
    return send(res, 200, { youtube: social.accountView(await social.account(u.id)), googleReady: google.enabled, platformStatus: PLATFORM_STATUS, modes: MODES, rules: cleanRules(prefs.autopost || {}), rpm: prefs.rpm || null,
      offers: await social.offers(u.id), history: await social.historyList(u.id, 100), notices: await social.notices(u.id), platforms: PLATFORMS, agent: await agentInfo() });
  }
  if (p === '/api/autopost/rules' && m === 'PUT') {
    editor(); const b = await body(req), cur = cleanRules((await prefsGet(u)).autopost || {});
    const next = cleanRules(b, cur);
    if (next.mode !== cur.mode && next.mode !== 'A' && b.confirm !== true) throw err(400, 'Turning on Auto Allow needs your confirmation.');
    if (!next.platforms.length) throw err(400, 'Pick at least one platform.');
    await prefsSet(u, { autopost: next });
    if (next.mode !== cur.mode) await db.q('INSERT INTO approval_history(id,user_id,mode,action,by_user,note,at) VALUES($1,$2,$3,$4,$5,$6,$7)', [crypto.randomUUID(), u.id, next.mode, 'mode-changed', u.id, `${MODES[cur.mode]} -> ${MODES[next.mode]}`, now()]);
    return send(res, 200, next);
  }
  if ((x = p.match(/^\/api\/autopost\/offers\/([\w-]{36})$/)) && m === 'POST') { editor(); return send(res, 200, await social.decideOffer(u, x[1], await body(req))); }
  if (p === '/api/autopost/youtube/test' && m === 'POST') return send(res, 200, await social.testConnection(u.id));
  if (p === '/api/autopost/youtube' && m === 'DELETE') { const r = await social.disconnect(u.id); await auth.log(u.id, 'youtube.disconnected', null, ipOf(req)); return send(res, 200, r); }
  // per-platform post text for a project (AI draft, the member's edits are kept)
  if ((x = p.match(/^\/api\/projects\/([\w-]+)\/post-meta\/(youtube|tiktok|instagram)(\/write)?$/))) {
    const pr = await getP(u, x[1], m !== 'GET');
    const cur = pr.data.postMeta?.[x[2]] || null;
    if (m === 'GET') return send(res, 200, { meta: cur || social.defaultMeta(pr), saved: !!cur });
    editor();
    if (x[3] && m === 'POST') { pr.data.postMeta = { ...(pr.data.postMeta || {}), [x[2]]: await social.writeMeta(u, pr, x[2]) }; await saveP(pr); return send(res, 200, { meta: pr.data.postMeta[x[2]], saved: true }); }
    if (!x[3] && m === 'PUT') { pr.data.postMeta = { ...(pr.data.postMeta || {}), [x[2]]: social.cleanMeta(await body(req), cur) }; await saveP(pr); return send(res, 200, { meta: pr.data.postMeta[x[2]], saved: true }); }
  }
  // ---- Analytics (real API numbers only) and revenue
  if (p === '/api/analytics' && m === 'GET') { const q = Object.fromEntries(url.searchParams); return send(res, 200, { ...(await social.overview(u.id, { period: STR(q.period || '28d', 10), from: q.from, to: q.to, refresh: q.refresh === '1' })), subscribers: await social.subscriberHistory(u.id), manual: await social.manualList(u.id), rpm: (await prefsGet(u)).rpm || null }); }
  if ((x = p.match(/^\/api\/analytics\/video\/([\w-]{6,20})$/)) && m === 'GET') { const q = Object.fromEntries(url.searchParams); return send(res, 200, await social.videoDetail(u.id, x[1], { period: STR(q.period || '28d', 10), from: q.from, to: q.to })); }
  if (p === '/api/revenue/manual' && m === 'POST') return send(res, 200, { manual: await social.manualAdd(u.id, await body(req)) });
  if ((x = p.match(/^\/api\/revenue\/manual\/([\w-]{36})$/)) && m === 'DELETE') { await social.manualDelete(u.id, x[1]); return send(res, 200, { manual: await social.manualList(u.id) }); }
  if (p === '/api/revenue/rpm' && m === 'PUT') {
    const b = await body(req);
    if (b.youtube === null || b.youtube === '') return send(res, 200, await prefsSet(u, { rpm: null }));
    const v = Number(b.youtube), c = STR(b.currency || 'USD', 3).toUpperCase();
    if (!Number.isFinite(v) || v < 0 || v > 1000 || !/^[A-Z]{3}$/.test(c)) throw err(400, 'RPM is a number (money per 1,000 views) with a 3-letter currency.');
    return send(res, 200, await prefsSet(u, { rpm: { youtube: v, currency: c } }));
  }
  // ---- Radar (each member's saved references and analyses are private)
  if (p === '/api/radar/categories') return send(res, 200, { categories: Object.fromEntries(Object.entries(CATEGORIES).map(([k, v]) => [k, v.label])) });
  if (p === '/api/radar/search' && m === 'GET') return send(res, 200, await radar.search(u, Object.fromEntries(url.searchParams)));
  if (p === '/api/radar/saved' && m === 'GET') return send(res, 200, { items: await radar.saved(u) });
  // Creator Watchlist: public YouTube channels; new uploads are checked when the list is opened (at most every 6 h)
  if (p === '/api/radar/creators' && m === 'GET') { let checkError = null; await radar.check(u).catch((e) => { checkError = e.message; }); return send(res, 200, { creators: await radar.creators(u), checkError }); }
  if (p === '/api/radar/creators' && m === 'POST') return send(res, 200, { creators: await radar.follow(u, (await body(req)).url) });
  if (p === '/api/radar/creators/check' && m === 'POST') { const r = await radar.check(u, null, true); return send(res, 200, { ...r, creators: await radar.creators(u) }); }
  if ((x = p.match(/^\/api\/radar\/creators\/(UC[\w-]{22})$/)) && m === 'DELETE') { await radar.unfollow(u, x[1]); return send(res, 200, { creators: await radar.creators(u) }); }
  if ((x = p.match(/^\/api\/radar\/creators\/(UC[\w-]{22})\/videos$/)) && m === 'GET') return send(res, 200, await radar.creatorVideos(u, x[1], url.searchParams.get('sort')));
  if ((x = p.match(/^\/api\/radar\/([A-Za-z0-9_-]{11})\/(save|analyze|create)$/))) {
    if (x[2] === 'save' && m === 'POST') return send(res, 200, await radar.save(u, x[1], await body(req)));
    if (x[2] === 'save' && m === 'DELETE') { await radar.unsave(u, x[1]); return send(res, 200, { ok: true }); }
    if (x[2] === 'analyze' && m === 'POST') return send(res, 200, await radar.analyzeVideo(u, x[1]));
    if (x[2] === 'create' && m === 'POST') {
      editor();
      let r = await radar.row(u, x[1]); if (!r) throw err(404, 'Search for the video first.');
      if (!r.analysis) r = await radar.analyzeVideo(u, x[1]);
      const lib = await libSnapshot(), b = await body(req), bf = radarBrief(r, lib);
      const a = r.analysis, id = `p-${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
      const castIds = (Array.isArray(b.castIds) && b.castIds.length ? b.castIds : bf.castIds.value).filter((c) => lib.characters.some((y) => y.id === c)).slice(0, 6);
      const data = { skills: skillSelection((await prefsGet(u)).defaultSkills), title: STR(a.original_title || bf.title.value, 120), premise: STR(`${a.original_idea || bf.premise.value}`, 4000), format: r.category === 'world' ? 'In This World' : 'In This Town', tone: bf.tone.value, language: 'English',
        castIds, worldId: lib.worlds.some((w) => w.id === b.worldId) ? b.worldId : bf.worldId.value || lib.worlds[0]?.id || null, targetSeconds: clampTarget(b.targetSeconds || 55), script: '', scriptVersions: [], ownerName: u.name,
        radarRef: { id: r.id, title: r.title, channel: r.channel, url: r.url }, brief: { genre: bf.genre, hook: { value: a.hook || bf.hook.value }, structure: { value: a.structure || bf.structure.value } } };
      await db.q('INSERT INTO projects(id,owner_id,visibility,data,status,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, u.id, 'private', JSON.stringify(data), 'draft', now(), now()]);
      await startWriter(u, await loadP(id), 'generate').catch(() => {}); // a writer failure is saved on the project; the project stays
      return send(res, 200, await view(u, await loadP(id)));
    }
  }
  // ---- Home (real numbers for this member)
  if (p === '/api/home' && m === 'GET') {
    const t0 = Date.now(); await db.one('SELECT 1 AS x'); const dbMs = Date.now() - t0;
    const [rows, keys, lib, creatorNew, savedN, upcoming, notices] = await Promise.all([db.q("SELECT * FROM projects WHERE owner_id=$1 OR visibility='shared' ORDER BY updated_at DESC LIMIT 200", [u.id]), keysView(u), libSnapshot(), radar.newCount(u).catch(() => 0), db.one('SELECT COUNT(*) AS n FROM radar_saved WHERE user_id=$1', [u.id]), ws.upcoming(u), social.notices(u.id)]);
    const mine = rows.filter((r) => r.owner_id === u.id);
    const list = await Promise.all(rows.slice(0, 8).map((r) => view(u, { ...r, data: JSON.parse(r.data) })));
    const done = await db.q("SELECT p.id, p.data, f.created_at FROM files f JOIN projects p ON p.id=f.project_id WHERE f.name='captioned.mp4' AND (p.owner_id=$1 OR p.visibility='shared') ORDER BY f.created_at DESC LIMIT 6", [u.id]);
    let skills = { ok: false, files: 0 }; try { skills = { ok: true, files: skillPack().files.length }; } catch { /* reported */ }
    const recentVideos = [];
    for (const d of done) { if (recentVideos.some((v) => v.id === d.id)) continue; const pv = list.find((x) => x.id === d.id) || await view(u, await loadP(d.id)); recentVideos.push({ id: pv.id, title: pv.title, thumb: (pv.files['thumbnail.png'] || pv.files['sheet.jpg'])?.url || null, duration: pv.video?.duration || pv.durationCheck?.seconds || null, at: d.created_at, status: pv.status }); }
    return send(res, 200, {
      user: { name: u.name, role: u.role }, date: now(),
      stats: { projects: mine.length, shared: rows.length - mine.length, videos: recentVideos.length ? (await db.one("SELECT COUNT(DISTINCT f.project_id) AS n FROM files f JOIN projects p ON p.id=f.project_id WHERE f.name='captioned.mp4' AND p.owner_id=$1", [u.id])).n * 1 : 0,
        rendering: mine.filter((r) => ['queued_preview', 'rendering_preview', 'queued_final', 'rendering'].includes(r.status)).length, stories: mine.filter((r) => JSON.parse(r.data).script).length,
        characters: lib.characters.length, worlds: lib.worlds.length, creatorNew, radarSaved: Number(savedN.n),
        providers: Object.values(keys).filter((k) => k.status?.state === 'connected' || k.sharedByOwner).length },
      upcoming, notices, recentVideos, recentProjects: list.map((pv) => ({ id: pv.id, title: pv.title, status: pv.status, updatedAt: pv.updatedAt, owner: pv.mine ? 'You' : pv.ownerName || 'a member' })),
      system: { database: { ok: true, ms: dbMs }, storage: { ok: !storageProblem, problem: storageProblem }, renderPc: await agentInfo(), skills,
        ai: Object.entries(keys).filter(([k]) => TEXT_PROVIDERS[k]).map(([k, v]) => ({ id: k, name: TEXT_PROVIDERS[k].name, state: v.sharedByOwner ? 'shared by owner' : v.status?.state || 'saved, not tested' })) },
    });
  }
  // Connect AI (per person)
  // ---- third-party inference gateway (settings are per member; the owner may share one; secrets never return)
  if (p === '/api/gateway' && m === 'GET') return send(res, 200, await gwHub.view(u));
  if (p === '/api/gateway' && m === 'PUT') return send(res, 200, await gwHub.save(u, await body(req)));
  if (p === '/api/gateway/key' && m === 'DELETE') return send(res, 200, await gwHub.deleteKey(u));
  if (p === '/api/gateway/test' && m === 'POST') { return send(res, 200, await gwHub.test(u, STR((await body(req)).model, 120))); }
  if (p === '/api/gateway/models' && m === 'GET') { try { return send(res, 200, { models: await gwHub.models(u) }); } catch (e) { throw err(Number.isInteger(e.code) ? e.code : 502, e.message); } }
  // ---- provider switching: each member's own settings; workspace rules and gateway permissions are the owner's
  if (p === '/api/router' && m === 'GET') return send(res, 200, await router.view(u));
  if (p === '/api/router' && m === 'PUT') return send(res, 200, await router.savePrefs(u, await body(req)));
  if (p === '/api/router/management' && m === 'GET') return send(res, 200, await router.management(u));
  if (p === '/api/router/management' && m === 'PUT') { const b = await body(req); const r = await router.saveManagement(u, b); await auth.log(u.id, 'ai.workspace-settings', Object.keys(b).join(','), ipOf(req)); return send(res, 200, r); }
  if (p === '/api/keys' && m === 'GET') return send(res, 200, { keys: await keysView(u), providers: { ...Object.fromEntries(Object.entries(TEXT_PROVIDERS).filter(([k]) => k !== 'gateway').map(([k, v]) => [k, { name: v.name, model: v.model, text: true, ...(v.local ? { note: k === 'freellmapi' ? 'Runs on your render PC: install FreeLLMAPI there (http://localhost:3001), copy the unified key (starts with freellmapi-) from its Keys page and paste it here. The website sends requests through your render PC. Model "auto" lets FreeLLMAPI pick.' : 'Runs on your render PC: the website sends requests through it. Any text works as the key.' } : {}) }])), ...OTHER_PROVIDERS }, getKey: GET_KEY, canShare: u.role === 'owner' });
  if ((x = p.match(/^\/api\/keys\/(openai|groq|deepseek|openrouter|mistral|cerebras|together|fireworks|xai|perplexity|nvidia|github|ollama|lmstudio|freellmapi|customai|gemini|anthropic|elevenlabs|youtube|instagram|tiktok)$/))) {
    if (u.role === 'viewer') throw err(403, 'Viewers cannot add AI keys.');
    if (m === 'PUT') {
      const b = await body(req); const cur = await db.one('SELECT * FROM user_keys WHERE user_id=$1 AND provider=$2', [u.id, x[1]]);
      if (!b.key && !cur) throw err(400, 'Type a key first.');
      if ('shared' in b && u.role !== 'owner') throw err(403, 'Only the owner can share a key.');
      const secret = b.key ? enc(STR(b.key, 600).trim()) : cur.secret, last4 = b.key ? STR(b.key, 600).trim().slice(-4) : cur.last4;
      await db.q('INSERT INTO user_keys(user_id,provider,secret,last4,model,shared,status,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (user_id,provider) DO UPDATE SET secret=excluded.secret, last4=excluded.last4, model=excluded.model, shared=excluded.shared, status=excluded.status, updated_at=excluded.updated_at',
        [u.id, x[1], secret, last4, STR(b.model, 80) || cur?.model || null, 'shared' in b ? (b.shared ? 1 : 0) : Number(cur?.shared || 0), b.key ? null : cur?.status || null, now()]);
      await router.clearHealth(u, x[1]);
      return send(res, 200, { keys: await keysView(u) });
    }
    if (m === 'DELETE') { await db.q('DELETE FROM user_keys WHERE user_id=$1 AND provider=$2', [u.id, x[1]]); return send(res, 200, { keys: await keysView(u) }); }
  }
  if ((x = p.match(/^\/api\/keys\/(openai|groq|deepseek|openrouter|mistral|cerebras|together|fireworks|xai|perplexity|nvidia|github|ollama|lmstudio|freellmapi|customai|gemini|anthropic)\/models$/)) && m === 'GET') {
    const k = await keyFor(u, x[1]); if (!k) throw err(400, 'No key saved for this provider.');
    try { return send(res, 200, { models: (await listModels(x[1], null, k.key)).filter((mm) => mm.chat !== false).slice(0, 200) }); } catch (e) { throw err(502, e.message); }
  }
  if ((x = p.match(/^\/api\/keys\/(openai|groq|deepseek|openrouter|mistral|cerebras|together|fireworks|xai|perplexity|nvidia|github|ollama|lmstudio|freellmapi|customai|gemini|anthropic|elevenlabs|youtube|instagram|tiktok)\/test$/)) && m === 'POST') {
    const k = await keyFor(u, x[1]); if (!k) throw err(400, 'No key saved for this provider.');
    // a server on your own computer, or an address the website has no field for, cannot be reached from here
    if (TEXT_PROVIDERS[x[1]]?.custom) return send(res, 200, { state: 'failed', kind: 'unreachable', detail: `${TEXT_PROVIDERS[x[1]].name} cannot be tested from the website: it needs its own address. Set it up and test it in the PC app (Connect AI).` });
    if (TEXT_PROVIDERS[x[1]]?.local) {
      const t1 = Date.now();
      let r; try { const a = await relayAI(u, x[1], k, { system: 'Reply with the single word OK.', user: 'OK', maxTokens: 200, json: false, test: true }, 45000); r = { state: 'connected', detail: `Key valid; ${a.model || 'the model'} answered through your render PC (${a.base || 'local server'})`, ms: Date.now() - t1 }; }
      catch (e) { r = { state: 'failed', kind: e.kind || 'provider_error', detail: e.message }; }
      if (k.mine) await db.q('UPDATE user_keys SET status=$1 WHERE user_id=$2 AND provider=$3', [JSON.stringify({ ...r, at: now() }), u.id, x[1]]);
      if (r.state === 'connected') await router.clearHealth(u, x[1]);
      return send(res, 200, r);
    }
    const t0 = Date.now();
    const social = async (fn) => { try { return { state: 'connected', ...(await fn()) }; } catch (e) { return { state: 'failed', kind: e.kind || 'provider_error', detail: e.message }; } };
    const r = x[1] === 'instagram' ? await social(() => testInstagram(k.key, DATA_TEST ? DATA_TEST + '/ig' : undefined)) : x[1] === 'tiktok' ? await social(() => testTikTok(k.key, DATA_TEST ? DATA_TEST + '/tt' : undefined)) : x[1] === 'youtube' ? await testYouTube(k.key) : { ...(await testProvider(x[1], k.model || undefined, null, k.key, AI_TEST_BASE && TEXT_PROVIDERS[x[1]] && !['openai', 'groq'].includes(x[1]) ? AI_TEST_BASE : null)), ms: Date.now() - t0 };
    if (k.mine) await db.q('UPDATE user_keys SET status=$1 WHERE user_id=$2 AND provider=$3', [JSON.stringify({ ...r, at: now() }), u.id, x[1]]);
    if (r.state === 'connected') await router.clearHealth(u, x[1]);
    return send(res, 200, r);
  }
  return send(res, 404, { error: 'no such action' });
}

// ---- render agent (owner's PC). Bearer AGENT_TOKEN, compared in constant time.
async function agentRoutes(req, res, url) {
  const tok = String(req.headers.authorization || '').replace(/^Bearer /, '');
  if (tok.length !== AGENT_TOKEN.length || !crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(AGENT_TOKEN))) return send(res, 401, { error: 'bad agent token' });
  const p = url.pathname; const b = req.method === 'POST' ? await body(req, 4e6) : {};
  await metaSet('agent', { seen: now(), name: STR(b.agent || (await metaGet('agent', {}))?.name, 60) });
  // a restarted agent takes back its unfinished jobs at once (it reattaches to renders still running on the PC)
  if (p === '/agent/hello' && b.restarted) await db.q("UPDATE jobs SET state='queued', attempts=attempts+1, updated_at=$1 WHERE state='running'", [now()]);
  if (p === '/agent/hello' && Array.isArray(b.skills)) await metaSet('pcSkills', { at: now(), skills: b.skills.slice(0, 100).map((k) => ({ name: STR(k.name, 60), title: STR(k.title, 80), description: STR(k.description, 400), version: STR(k.version, 40) || null, commit: STR(k.commit, 40) || null, enabled: !!k.enabled, mandatory: !!k.mandatory, valid: k.valid !== false, problems: (k.problems || []).slice(0, 5).map((x) => STR(x, 200)), files: Number(k.files) || 0, repo: STR(k.repo, 120) || null, url: STR(k.url, 200) || null, installedAt: STR(k.installedAt, 40) || null })) });
  if (p === '/agent/editor') { const id = STR(b.projectId, 60); if (!id || !(await db.one('SELECT id FROM projects WHERE id=$1', [id])) || !b.editor || typeof b.editor !== 'object') return send(res, 404, { error: 'no such project' }); await metaSet(`editor:${id}`, { ...b.editor, receivedAt: now() }); return send(res, 200, { ok: true }); }
  if (p === '/agent/ai-next') {
    const r = (await db.q("UPDATE ai_relay SET state='running', updated_at=$1 WHERE id = (SELECT id FROM ai_relay WHERE state='queued' ORDER BY created_at LIMIT 1) RETURNING *", [now()]))[0];
    return send(res, 200, r ? { id: r.id, provider: r.provider, ...JSON.parse(dec(r.request)) } : { id: null });
  }
  if (p === '/agent/ai-result') { await db.q("UPDATE ai_relay SET state='done', result=$1, updated_at=$2 WHERE id=$3 AND state='running'", [enc(JSON.stringify({ ok: !!b.ok, text: STR(b.text, 200000), model: STR(b.model, 120), base: STR(b.base, 120), usage: b.usage && typeof b.usage === 'object' ? { input: Number(b.usage.input) || null, output: Number(b.usage.output) || null } : null, kind: STR(b.kind, 40), message: STR(b.message, 400) })), now(), STR(b.id, 60)]); return send(res, 200, { ok: true }); }
  if (p === '/agent/tick') return send(res, 200, await social.tick());
  if (p === '/agent/library-changes') return send(res, 200, { changes: await ws.agentPending() });
  if (p === '/agent/hello' && b.music) await music.fromPc(b.music);
  if (p === '/agent/packages') return send(res, 200, await packages.agentNext());
  if (p === '/agent/package-result') return send(res, 200, await packages.agentResult(b));
  if (p === '/agent/library-result') { await ws.agentResult(STR(b.id, 60), !!b.ok, b.error); return send(res, 200, { ok: true }); }
  if (p === '/agent/hello') { if (b.library) await metaSet('library', { characters: (b.library.characters || []).slice(0, 200), worlds: (b.library.worlds || []).slice(0, 50), at: now() }); return send(res, 200, { ok: true }); }
  if (p === '/agent/claim') {
    // leases: a job whose agent vanished goes back to the queue (at most 3 attempts), so nothing is lost or run twice
    await db.q("UPDATE jobs SET state='queued', attempts=attempts+1, updated_at=$1 WHERE state='running' AND lease_until < $1 AND attempts < 3", [now()]);
    await db.q("UPDATE jobs SET state='failed', error='The render PC stopped 3 times during this job.', updated_at=$1 WHERE state='running' AND lease_until < $1", [now()]);
    const j = (await db.q("UPDATE jobs SET state='running', lease_until=$1, updated_at=$2 WHERE id = (SELECT id FROM jobs WHERE state='queued' ORDER BY created_at LIMIT 1) RETURNING *", [new Date(Date.now() + 20 * 60000).toISOString(), now()]))[0];
    const aiWaiting = Number((await db.one("SELECT COUNT(*) AS n FROM ai_relay WHERE state='queued'"))?.n || 0);
    if (!j) return send(res, 200, { job: null, aiWaiting });
    const pr = await loadP(j.project_id);
    pr.status = j.kind === 'preview' ? 'rendering_preview' : 'rendering'; await saveP(pr);
    const onPc = new Set(((await metaGet('pcSkills', null))?.skills || []).map((k) => k.name));
    const webOnly = new Set((await db.q("SELECT meta FROM packages WHERE destination <> 'pc'")).flatMap((r) => JSON.parse(r.meta).skills || []));
    const skills = (pr.data.skills || []).filter((n) => onPc.has(n) || !webOnly.has(n));
    return send(res, 200, { job: { id: j.id, kind: j.kind, projectId: pr.id, attempts: j.attempts }, project: { id: pr.id, ...pr.data, skills: skills.length ? skills : DEFAULT_SKILLS }, music: await music.forJob(pr), library: await libSnapshot() });
  }
  const j = b.jobId ? await db.one('SELECT * FROM jobs WHERE id=$1', [STR(b.jobId, 60)]) : null;
  if (!j) return send(res, 404, { error: 'no such job' });
  if (p === '/agent/progress') { const aiWaiting = Number((await db.one("SELECT COUNT(*) AS n FROM ai_relay WHERE state='queued'"))?.n || 0); if (j.state !== 'running') return send(res, 200, { cancelled: j.state === 'cancelled', state: j.state, aiWaiting }); await db.q('UPDATE jobs SET progress=$1, lease_until=$2, updated_at=$3 WHERE id=$4', [JSON.stringify(b.progress || {}), new Date(Date.now() + 20 * 60000).toISOString(), now(), j.id]); return send(res, 200, { cancelled: false, aiWaiting }); }
  if (p === '/agent/upload-url') { const name = STR(b.name, 60).replace(/[^\w.\-]/g, ''); return send(res, 200, await store.uploadUrl(`${j.project_id}/${j.id}/${name}`)); }
  if (p === '/agent/done' || p === '/agent/fail') {
    const pr = await loadP(j.project_id);
    if (p === '/agent/done') {
      const v = (await db.one('SELECT COALESCE(MAX(version),0) AS v FROM files WHERE project_id=$1', [pr.id])).v + (j.kind === 'final' ? 1 : 0) || 1;
      for (const f of b.files || []) await db.q('INSERT INTO files(project_id,name,path,size,version,created_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (project_id,name,version) DO UPDATE SET path=excluded.path, size=excluded.size', [pr.id, STR(f.name, 60), `${pr.id}/${j.id}/${STR(f.name, 60)}`, Number(f.size) || 0, v, now()]);
      await db.q("UPDATE jobs SET state='done', progress=$1, updated_at=$2 WHERE id=$3", [JSON.stringify({ done: true }), now(), j.id]);
      Object.assign(pr.data, { durationCheck: b.durationCheck || pr.data.durationCheck, qa: b.qa || pr.data.qa, video: j.kind === 'final' ? b.video : pr.data.video, lastError: null });
      pr.status = j.kind === 'preview' ? 'stills_ready' : 'done';
      if (j.kind === 'final') { await saveP(pr); await social.videoReady(pr, v, j.id).catch((e) => console.error('auto post:', e.message)); return send(res, 200, { ok: true }); }
    } else {
      await db.q("UPDATE jobs SET state='failed', error=$1, updated_at=$2 WHERE id=$3", [STR(b.error, 800), now(), j.id]);
      Object.assign(pr.data, { lastError: { at: now(), stage: STR(b.stage, 40), message: STR(b.error, 800) }, durationCheck: b.durationCheck || pr.data.durationCheck });
      pr.status = 'failed';
    }
    await saveP(pr);
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: 'no such agent action' });
}

// ------------------------------------------------------------------ static online studio
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
function serveUI(req, res, url) {
  let rel = decodeURIComponent(url.pathname); if (rel === '/') rel = '/index.html';
  const f = path.resolve(UI, '.' + rel);
  const file = f.startsWith(UI + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile() ? f : path.join(UI, 'index.html');
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SEC });
  fs.createReadStream(file).pipe(res);
}

/** one request (Vercel calls this through api/hub.mjs; the local server below calls it too) */
export async function handler(req, res) {
  const url = new URL(req.url, ORIGIN);
  const fwd = url.searchParams.get('__p'); // vercel.json rewrites /api/*, /auth/*, /agent/*, /healthz to the function with the original path here
  if (fwd && /^\/(api|auth|agent|healthz)/.test(fwd)) { url.pathname = fwd; url.searchParams.delete('__p'); }
  if (MISSING.length) return send(res, 503, { ok: false, error: `Server settings missing in Vercel > Settings > Environment Variables: ${MISSING.join(', ')}. Add them, then Redeploy.` });
  if (!(await ready())) return send(res, 503, { ok: false, error: `Server start-up failed at: ${bootFailure?.step}. ${bootFailure?.hint}`, cause: bootFailure?.cause });
  try {
    if (url.pathname === '/healthz') { const t0 = Date.now(); await db.one('SELECT 1 AS x'); const dbMs = Date.now() - t0; return send(res, 200, { dbMs, serverRegion: process.env.VERCEL_REGION || 'local', dbRegion: (String(process.env.DATABASE_URL || '').match(/aws-\d+-([a-z]+-[a-z]+-\d)\./) || [])[1] || null, ok: !storageProblem && !migrationProblem, problems: [storageProblem && `Storage: ${storageProblem}`, migrationProblem].filter(Boolean), version: currentVersion().version, commit: currentVersion().commit, host: VERCEL ? 'vercel' : 'local', db: db.kind, storage: store.kind, agent: await agentInfo() }); }
    if (url.pathname.startsWith('/_store/') && store.serve) return store.serve(req, res, url);
    if (url.pathname.startsWith('/agent/')) return await agentRoutes(req, res, url);
    if (url.pathname === '/api/cron/tick') {
      // Vercel Cron sends CRON_SECRET when it is set; without it the call only runs work members already allowed
      if (process.env.CRON_SECRET && req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) return send(res, 401, { error: 'bad cron secret' });
      const last = await metaGet('cronTick', null); if (last && Date.now() - Date.parse(last) < 5 * 60000) return send(res, 200, { ok: true, skipped: 'ran less than 5 minutes ago' });
      await metaSet('cronTick', now()); return send(res, 200, { ok: true, ...(await social.tick()) });
    }
    const isApi = url.pathname.startsWith('/api/'), isAuth = url.pathname.startsWith('/auth/');
    if ((isApi || isAuth) && !csrfOk(req)) return send(res, 403, { error: 'Cross-site request refused.' });
    if ((isApi || isAuth) && !rateOk(req)) return send(res, 429, { error: 'Too many requests; slow down.' });
    const u = await auth.userFromToken(cookies(req).bx_s);
    if (isAuth) return await authRoutes(req, res, url, u);
    if (isApi) { if (!u) return send(res, 401, { error: 'Sign in first.' }); return await apiRoutes(req, res, url, u); }
    return serveUI(req, res, url);
  } catch (e) {
    if (!res.headersSent) send(res, Number.isInteger(e.code) ? e.code : 500, { error: Number.isInteger(e.code) ? e.message : 'Server error' });
    if (!Number.isInteger(e.code)) console.error(e);
  }
}

// local server (this PC): node server/hub.mjs
if (!VERCEL && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  (async () => {
    if (!(await ready())) { console.error('Start-up failed:', bootFailure); process.exit(1); }
    http.createServer(handler).listen(PORT, HOST, () => console.log(`BloxStash hub on ${HOST}:${PORT} (${ORIGIN}); database ${db.kind}, storage ${store.kind}${SERVERLESS ? ' (serverless mode)' : ''}`));
    // a writer that was running when the server restarted can never finish: say so (the script is unchanged)
    for (const r of await db.q("SELECT id, data FROM projects")) { const d = JSON.parse(r.data); if (d.writer?.state === 'running') { d.writer = { ...d.writer, state: 'interrupted', finishedAt: now() }; await db.q('UPDATE projects SET data=$1 WHERE id=$2', [JSON.stringify(d), r.id]); } }
  })();
}

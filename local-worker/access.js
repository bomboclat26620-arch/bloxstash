// Per-user access for the online (cloud) BloxStash. The cloud front server (server/cloud.mjs) is the only caller
// that holds the worker token; it adds X-BloxStash-User for the signed-in user. Locally (no header) nothing changes.
// Rules:
//   private project  -> only its creator
//   shared project   -> every member can read; editor and above can change it; only creator/admin/owner delete it
//   project made before cloud mode (no ownerId) -> the owner role only
//   viewers never change anything; global settings and skills are admin/owner only
import { getProject, httpErr } from './projects.js';

export const CLOUD = process.env.BLOXSTASH_CLOUD === '1';
const RANK = { viewer: 1, editor: 2, admin: 3, owner: 4 };
export const atLeast = (u, role) => (RANK[u?.role] || 0) >= RANK[role];

export function userOf(req) {
  const h = req.headers['x-bloxstash-user'];
  if (!h) return null;
  try { const u = JSON.parse(Buffer.from(String(h), 'base64').toString('utf8')); return u?.id && RANK[u.role] ? u : null; } catch { return null; }
}
export function canRead(u, p) {
  if (!u) return true;
  if (!p.ownerId) return u.role === 'owner';
  return p.ownerId === u.id || p.visibility === 'shared';
}
export function canWrite(u, p, { del = false } = {}) {
  if (!u) return true;
  if (u.role === 'viewer') return false;
  if (!p.ownerId) return u.role === 'owner';
  if (p.ownerId === u.id) return true;
  if (p.visibility !== 'shared') return false;
  return del ? atLeast(u, 'admin') : atLeast(u, 'editor');
}
const projectFromDownload = (id) => String(id).split('--')[0];

/** throws 403/404 before a route runs; returns a list filter when the route returns a list */
export function guard(u, method, pathname, getJobProject) {
  if (!u) return null;
  const write = !['GET', 'HEAD'].includes(method);
  const deny = (msg = 'You do not have access to this.') => { throw httpErr(403, msg); };
  const need = (role) => { if (!atLeast(u, role)) deny('Your role does not allow this.'); };
  let m;
  if (pathname.startsWith('/api/auto-post')) deny('Auto Post is not available in the online version yet (it would expose the owner’s social accounts). Download the video and post it yourself.');
  if (/\/open-folder$/.test(pathname)) deny('Opening folders only works on the computer that runs the worker.');
  if (write && /^\/api\/(skills\/|engine\/settings$|engine\/style$|downloads\/settings$)/.test(pathname)) need('admin');
  if (write && /^\/api\/(video-projects|engine\/produce)$/.test(pathname)) need('editor');
  if ((m = pathname.match(/^\/api\/video-projects\/([\w-]+)/))) {
    const p = getProject(m[1]);
    if (!canRead(u, p)) throw httpErr(404, 'project not found');
    const isDup = /\/duplicate$/.test(pathname);
    if (write && !isDup && !canWrite(u, p, { del: method === 'DELETE' })) deny('This project is read-only for you.');
    if (isDup) need('editor');
  }
  if ((m = pathname.match(/^\/api\/downloads\/([\w-]+--[\w-]+)/))) {
    const p = getProject(projectFromDownload(m[1]));
    if (!canRead(u, p)) throw httpErr(404, 'not in the download library');
    if (write && !canWrite(u, p, { del: true })) deny('Only the creator or an admin can delete this video.');
  }
  if ((m = pathname.match(/^\/api\/video-jobs\/([\w-]+)/))) {
    const p = getProject(getJobProject(m[1]));
    if (!canRead(u, p)) throw httpErr(404, 'job not found');
    if (write && !canWrite(u, p)) deny('This job belongs to a project that is read-only for you.');
  }
  if (method === 'GET' && pathname === '/api/video-projects') return (list) => list.filter((p) => canRead(u, p));
  if (method === 'GET' && pathname === '/api/downloads') return (list) => list.filter((d) => { try { return canRead(u, getProject(d.projectId)); } catch { return false; } });
  return null;
}

/** library seen by a user: workspace defaults (no ownerId) + their own + items others marked shared */
export const visibleLib = (u, items) => (!u ? items : items.filter((x) => !x.ownerId || x.ownerId === u.id || x.shared));
/** merge a user's saved library into the full one: they can only change their own items (admins also defaults) */
export function mergeLib(u, current, submitted) {
  if (!u) return submitted;
  if (u.role === 'viewer') throw httpErr(403, 'Viewers cannot change characters or worlds.');
  const mine = (x) => x.ownerId === u.id || (!x.ownerId && atLeast(u, 'admin'));
  const byId = new Map(current.map((x) => [x.id, x]));
  const out = current.filter((x) => !mine(x) || submitted.some((s) => s.id === x.id)); // deleting: only own items
  for (const s of submitted) {
    const old = byId.get(s.id);
    if (old && !mine(old)) continue;                 // someone else's item: ignored, never overwritten
    const item = { ...s, ownerId: old ? old.ownerId : u.id };
    const i = out.findIndex((x) => x.id === s.id);
    if (i >= 0) out[i] = item; else out.push(item);
  }
  return out;
}

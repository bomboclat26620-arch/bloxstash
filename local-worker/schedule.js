// Schedule: the content calendar's own entries (planned posts / reminders) stored by the worker in
// video-engine/schedule.json. Each entry keeps the exact UTC instant ("at") plus the IANA time zone it was entered in,
// so a 19:00 Asia/Jakarta post never moves to another day. Auto Post posts are NOT copied here: the calendar reads
// them live from Auto Post (they publish for real; these entries only plan and track).
import crypto from 'node:crypto';
import path from 'node:path';
import { ENGINE, readJSON, writeJSON, httpErr, now, str, getProject, listProjects } from './projects.js';
import { listDownloads } from './downloads.js';
import { thumbForProject } from './home.js';

const FILE = path.join(ENGINE, 'schedule.json');
export const PLATFORMS = { tiktok: 'TikTok', youtube: 'YouTube Shorts', instagram: 'Instagram Reels', facebook: 'Facebook Reels', other: 'Other' };
export const STATUSES = ['draft', 'scheduled', 'posted', 'failed', 'cancelled'];
const load = () => readJSON(FILE, { version: 1, settings: { timeZone: 'Asia/Jakarta' }, entries: [] });
const save = (d) => writeJSON(FILE, d);

export function validTz(tz) { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0); return true; } catch { return false; } }
/** wall-clock "YYYY-MM-DDTHH:mm" in an IANA zone -> UTC ISO (exact, DST-safe: two passes over the zone offset) */
export function zonedToUtc(local, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(local || ''));
  if (!m) throw httpErr(400, 'Date and time must look like 2026-12-24T19:00.');
  if (!validTz(tz)) throw httpErr(400, `Unknown time zone ${tz}`);
  const [, y, mo, d, h, mi] = m.map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate() || h > 23 || mi > 59) throw httpErr(400, `There is no such date or time: ${local}`);
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let t = want;
  for (let i = 0; i < 3; i++) t = want - offsetMs(t, tz);
  return new Date(t).toISOString();
}
function offsetMs(t, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - (t - (t % 1000));
}
export const utcToZoned = (iso, tz) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
};

// ------------------------------------------------------------------ videos that can be scheduled (real BlockViral videos)
export function schedulable() {
  const out = [];
  let dl = [];
  try { dl = listDownloads(listProjects); } catch { dl = []; }
  for (const d of dl) {
    if (d.status && d.status !== 'completed') continue;
    out.push({ ref: `download:${d.id}`, kind: 'video', title: d.title, projectId: d.projectId, version: d.version ?? null, seconds: d.duration ?? null, thumb: `/api/downloads/${d.id}/file/thumbnail?inline=1`, qa: d.qa?.passed ?? null, createdAt: d.createdAt });
  }
  for (const p of listProjects()) {
    if (out.some((x) => x.projectId === p.id)) continue;
    out.push({ ref: `project:${p.id}`, kind: 'project', title: p.title, projectId: p.id, version: null, seconds: p.targetSeconds, thumb: projectThumb(p), qa: null, createdAt: p.createdAt });
  }
  return out;
}
export function projectThumb(p) { try { return thumbForProject(getProject(p.id), { extract: false }).url; } catch { return null; } }
function resolveRef(ref) {
  const [kind, id] = String(ref || '').split(':');
  const hit = schedulable().find((x) => x.ref === ref);
  if (hit) return hit;
  if (kind === 'project') { const p = getProject(id); return { ref, kind: 'project', title: p.title, projectId: p.id, thumb: projectThumb(p) }; }
  throw httpErr(404, 'That video or project no longer exists.');
}

// ------------------------------------------------------------------ entries
// thumbnail of the entry's real video: the Download Center thumbnail of a final video, else the project's own preview
const thumbOfRef = (ref) => { const [k, id] = String(ref || '').split(':'); if (k === 'download') return `/api/downloads/${id}/file/thumbnail?inline=1`; if (k === 'project') { try { return projectThumb(getProject(id)); } catch { return null; } } return null; };
const clean = (e) => ({ ...e, thumb: thumbOfRef(e.ref) });
export function listEntries() { const d = load(); return { settings: d.settings, entries: d.entries.map(clean), platforms: PLATFORMS, statuses: STATUSES }; }
export function saveSettings(b = {}) { const d = load(); if (b.timeZone) { if (!validTz(b.timeZone)) throw httpErr(400, 'Unknown time zone'); d.settings.timeZone = b.timeZone; } save(d); return d.settings; }

export function createEntry(b = {}) {
  const d = load();
  const v = resolveRef(b.ref);
  const tz = b.timeZone || d.settings.timeZone;
  const at = zonedToUtc(b.local, tz);
  const platform = PLATFORMS[b.platform] ? b.platform : 'tiktok';
  const status = STATUSES.includes(b.status) ? b.status : 'scheduled';
  // the same video on the same platform at the same minute is one entry (double click / repeat submit)
  const dup = d.entries.find((e) => e.ref === v.ref && e.platform === platform && e.at === at && e.status !== 'cancelled');
  if (dup) return { entry: dup, duplicate: true };
  const e = { id: crypto.randomUUID(), ref: v.ref, kind: v.kind, projectId: v.projectId, title: str(b.title, 140) || v.title, caption: str(b.caption, 2200), platform, at, local: utcToZoned(at, tz), timeZone: tz, status, createdAt: now(), updatedAt: now(), history: [{ at: now(), what: `created (${status})` }] };
  d.entries.push(e); save(d);
  return { entry: e, duplicate: false };
}
export function updateEntry(id, b = {}) {
  const d = load();
  const e = d.entries.find((x) => x.id === id);
  if (!e) throw httpErr(404, 'Scheduled item not found');
  const tz = b.timeZone || e.timeZone;
  if (b.local || b.timeZone) { const at = zonedToUtc(b.local || utcToZoned(e.at, tz), tz); if (at !== e.at) e.history.push({ at: now(), what: `rescheduled from ${e.at} to ${at}` }); e.at = at; e.timeZone = tz; e.local = utcToZoned(at, tz); }
  if (b.platform && PLATFORMS[b.platform]) e.platform = b.platform;
  if ('caption' in b) e.caption = str(b.caption, 2200);
  if ('title' in b) e.title = str(b.title, 140) || e.title;
  if (b.status && STATUSES.includes(b.status) && b.status !== e.status) { e.history.push({ at: now(), what: `${e.status} -> ${b.status}` }); e.status = b.status; }
  e.updatedAt = now();
  save(d);
  return e;
}
export function deleteEntry(id) { const d = load(); const n = d.entries.length; d.entries = d.entries.filter((x) => x.id !== id); if (d.entries.length === n) throw httpErr(404, 'Scheduled item not found'); save(d); return { deleted: id }; }

/** one-time import of the old browser-only reminders ({title, date, time} in Asia/Jakarta) */
export function importLegacy(list = []) {
  const d = load(), done = [];
  for (const x of Array.isArray(list) ? list.slice(0, 500) : []) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(x?.date || '') || !/^\d{2}:\d{2}$/.test(x?.time || '')) continue;
    if (d.entries.some((e) => e.legacyId === x.id)) continue;
    const at = zonedToUtc(`${x.date}T${x.time}`, 'Asia/Jakarta');
    d.entries.push({ id: crypto.randomUUID(), legacyId: str(x.id, 60), ref: null, kind: 'legacy', projectId: null, title: str(x.title, 140) || 'Untitled video', caption: '', platform: 'other', at, local: `${x.date}T${x.time}`, timeZone: 'Asia/Jakarta', status: 'scheduled', createdAt: now(), updatedAt: now(), history: [{ at: now(), what: 'imported from the old browser-only schedule' }] });
    done.push(x.id);
  }
  save(d);
  return { imported: done.length };
}

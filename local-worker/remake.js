// Remake: sources (videos the user imports, plus their own rendered BlockViral videos), a cached best-frame analysis
// (py/remake_frames.py: real frames only), a persistent thumbnail choice (a manual choice is never replaced by a
// re-analysis) and "Create remake project" (a Video Maker project produced by the Roblox Reels engine; the source is
// inspiration, never re-uploaded or copied into the new video).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { ENGINE, ROOT, projectDir, listProjects, getProject, readJSON, writeJSON, httpErr, now, str } from './projects.js';
import { PY } from './pipeline.js';

const DIR = path.join(ENGINE, 'remake');
const SCRIPT = path.join(ROOT, 'local-worker', 'py', 'remake_frames.py');
fs.mkdirSync(DIR, { recursive: true });
const EXT = { 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm', 'video/x-matroska': '.mkv' };
const MAX = 800 * 1024 * 1024;
const SID = /^(up-[a-f0-9]{16}|bv-[a-z0-9-]{3,60}-v\d{1,4})$/;

function run(cmd, args, timeout = 900000) {
  return new Promise((resolve, reject) => {
    const c = spawn(cmd, args, { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    let out = '', err = '';
    const t = setTimeout(() => { c.kill(); reject(new Error(`${path.basename(cmd)} timed out`)); }, timeout);
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
    c.on('error', (e) => { clearTimeout(t); reject(new Error(`${path.basename(cmd)} could not start: ${e.message}`)); });
    c.on('close', (code) => { clearTimeout(t); code === 0 ? resolve(out) : reject(new Error((err || out).trim().slice(-300) || `exit ${code}`)); });
  });
}
const py = async (args) => JSON.parse((await run(PY, ['-I', SCRIPT, ...args])).trim().split(/\r?\n/).pop());

// ------------------------------------------------------------------ sources
const dirOf = (sid) => { if (!SID.test(sid)) throw httpErr(400, 'bad source id'); const d = path.join(DIR, sid); if (!d.startsWith(DIR + path.sep)) throw httpErr(400, 'bad source id'); return d; };
const metaOf = (sid) => readJSON(path.join(dirOf(sid), 'source.json'), null);
function videoFile(sid) {
  if (sid.startsWith('bv-')) {
    const m = /^bv-(.+)-v(\d+)$/.exec(sid); const p = getProject(m[1]);
    const f = path.join(projectDir(p.id), 'out', 'final', `v${m[2]}`, 'clean.mp4');
    if (!fs.existsSync(f)) throw httpErr(404, 'That rendered video is missing.');
    return f;
  }
  const meta = metaOf(sid); if (!meta) throw httpErr(404, 'source not found');
  return path.join(dirOf(sid), 'source' + meta.ext);
}
export function sources() {
  const ups = fs.readdirSync(DIR).filter((d) => d.startsWith('up-')).map((d) => ({ ...metaOf(d), state: stateOf(d) })).filter((x) => x.id);
  const bv = [];
  for (const p of listProjects()) for (const v of (p.versions || [])) {
    if (!fs.existsSync(path.join(projectDir(p.id), 'out', 'final', `v${v.v}`, 'clean.mp4'))) continue;
    const id = `bv-${p.id}-v${v.v}`;
    bv.push({ id, kind: 'blockviral', title: `${p.title} (v${v.v})`, seconds: v.seconds, projectId: p.id, version: v.v, createdAt: v.at, state: stateOf(id) });
  }
  return { imported: ups.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))), library: bv.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))) };
}
function stateOf(sid) {
  const d = path.join(DIR, sid);
  const a = readJSON(path.join(d, 'analysis.json'), null), sel = readJSON(path.join(d, 'selection.json'), null), pr = readJSON(path.join(d, 'remake.json'), null);
  return { analyzed: !!a, candidates: a?.candidates?.length || 0, selected: sel ? { t: sel.t, manual: sel.manual, confirmed: !!sel.confirmed } : null, project: pr?.projectId || null, thumb: sel ? `/api/remake/${sid}/file/selected.jpg?t=${Date.parse(sel.at) || 0}` : null };
}
/** streams an upload to disk (size-limited), then validates it with ffprobe; a file that is not a video is deleted */
export async function importVideo(req) {
  const type = String(req.headers['content-type'] || '').split(';')[0];
  const ext = EXT[type];
  if (!ext) throw httpErr(415, 'Upload an MP4, MOV, WEBM or MKV video file.');
  const name = str(decodeURIComponent(String(req.headers['x-file-name'] || 'video')), 120).replace(/[^\w .()-]+/g, '_');
  const sid = 'up-' + crypto.randomBytes(8).toString('hex');
  const d = dirOf(sid); fs.mkdirSync(d, { recursive: true });
  const f = path.join(d, 'source' + ext);
  let n = 0;
  try {
    await new Promise((resolve, reject) => {
      const w = fs.createWriteStream(f);
      req.on('data', (c) => { n += c.length; if (n > MAX) { req.destroy(); w.destroy(); reject(httpErr(413, 'Video larger than 800 MB.')); } });
      req.pipe(w); w.on('finish', resolve); w.on('error', reject); req.on('error', reject);
    });
    const probe = JSON.parse(await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,codec_name:format=duration', '-of', 'json', f], 60000));
    const s = probe.streams?.[0], seconds = Number(probe.format?.duration);
    if (!s?.width || !Number.isFinite(seconds) || seconds < 1) throw httpErr(415, 'That file has no readable video stream.');
    if (seconds > 30 * 60) throw httpErr(413, 'Videos up to 30 minutes can be analyzed.');
    const meta = { id: sid, kind: 'imported', title: name.replace(/\.[^.]+$/, ''), file: name, ext, bytes: n, width: s.width, height: s.height, codec: s.codec_name, seconds: +seconds.toFixed(3), createdAt: now() };
    writeJSON(path.join(d, 'source.json'), meta);
    return meta;
  } catch (e) { fs.rmSync(d, { recursive: true, force: true }); throw e.code ? e : httpErr(415, 'Not a readable video file (FFmpeg could not open it). Nothing was kept.'); }
}
export function removeSource(sid) { if (!sid.startsWith('up-')) throw httpErr(400, 'Only imported videos can be removed here.'); fs.rmSync(dirOf(sid), { recursive: true, force: true }); return { removed: sid }; }

// ------------------------------------------------------------------ analysis + thumbnail choice
const busy = new Map();
export async function analyze(sid, { force = false, another = false } = {}) {
  const d = dirOf(sid); fs.mkdirSync(d, { recursive: true });
  const prev = readJSON(path.join(d, 'analysis.json'), null);
  const vf = videoFile(sid), st = fs.statSync(vf);
  const stamp = `${st.size}-${Math.round(st.mtimeMs)}`;
  if (prev && prev.stamp === stamp && !force && !another) return detail(sid); // cached: same file, analyzed before
  if (busy.has(sid)) { await busy.get(sid); return detail(sid); }
  const seed = another ? (prev?.seed || 0) + 1 : 0;
  const job = (async () => {
    for (const f of fs.readdirSync(d)) if (/^cand-\d+\.jpg$/.test(f)) fs.rmSync(path.join(d, f));
    await py(['analyze', vf, d, '48', String(seed)]);
    const a = readJSON(path.join(d, 'analysis.json'), null);
    a.stamp = stamp; a.at = now(); writeJSON(path.join(d, 'analysis.json'), a);
    const sel = readJSON(path.join(d, 'selection.json'), null);
    // the automatic pick takes the best candidate unless the user chose a frame themselves
    if (a.candidates[0] && (!sel || !sel.manual || another)) await choose(sid, a.candidates[0].t, false, another ? 'another automatic selection' : 'best frame (automatic)');
  })();
  busy.set(sid, job);
  try { await job; } finally { busy.delete(sid); }
  return detail(sid);
}
export async function choose(sid, t, manual = true, why = 'chosen by you') {
  const d = dirOf(sid), vf = videoFile(sid);
  const a = readJSON(path.join(d, 'analysis.json'), null);
  const dur = a?.video?.seconds ?? Infinity, sec = Number(t);
  if (!Number.isFinite(sec) || sec < 0 || sec > dur) throw httpErr(400, `Pick a time between 0 and ${dur} s.`);
  await py(['grab', vf, sec.toFixed(3), path.join(d, 'selected.jpg')]);
  const sel = { t: +sec.toFixed(3), manual, why, at: now(), confirmed: false };
  writeJSON(path.join(d, 'selection.json'), sel);
  return detail(sid);
}
export async function hook(sid, { force = false } = {}) {
  const d = dirOf(sid), f = path.join(d, 'hook.json');
  if (fs.existsSync(f) && !force) return readJSON(f, null);
  await py(['hook', videoFile(sid), f]);
  return readJSON(f, null);
}
export function confirm(sid) { const d = dirOf(sid); const sel = readJSON(path.join(d, 'selection.json'), null); if (!sel) throw httpErr(409, 'Pick a thumbnail first.'); sel.confirmed = true; sel.confirmedAt = now(); writeJSON(path.join(d, 'selection.json'), sel); return detail(sid); }
export function detail(sid) {
  const d = dirOf(sid);
  const src = sid.startsWith('bv-') ? sources().library.find((x) => x.id === sid) : metaOf(sid);
  if (!src) throw httpErr(404, 'source not found');
  const a = readJSON(path.join(d, 'analysis.json'), null), sel = readJSON(path.join(d, 'selection.json'), null);
  return { source: src, video: `/api/remake/${sid}/video`, analysis: a ? { ...a, frames: undefined, framesCount: a.frames?.length, candidates: a.candidates.map((c) => ({ ...c, url: `/api/remake/${sid}/file/${c.file}` })), rejectedList: (a.frames || []).filter((f) => f.rejected.length).map((f) => ({ t: f.t, why: f.rejected })) } : null, selection: sel ? { ...sel, url: `/api/remake/${sid}/file/selected.jpg?t=${Date.parse(sel.at) || 0}` } : null, remake: readJSON(path.join(d, 'remake.json'), null), hook: readJSON(path.join(d, 'hook.json'), null), settings: readJSON(path.join(d, 'settings.json'), {}) };
}
export function saveSettings(sid, b = {}) { const d = dirOf(sid); fs.mkdirSync(d, { recursive: true }); const s = { prompt: str(b.prompt, 1500), tone: str(b.tone, 40), keep: str(b.keep, 400), change: str(b.change, 400), targetSeconds: Number(b.targetSeconds) || 55 }; writeJSON(path.join(d, 'settings.json'), s); return s; }
export function filePath(sid, name) {
  if (!/^(cand-\d+\.jpg|selected\.jpg)$/.test(name)) throw httpErr(403, 'file not allowed');
  const f = path.join(dirOf(sid), name); if (!fs.existsSync(f)) throw httpErr(404, 'not found'); return f;
}
export const sourceVideo = (sid) => videoFile(sid);
export function linkProject(sid, projectId) {
  const d = dirOf(sid);
  writeJSON(path.join(d, 'remake.json'), { projectId, at: now() });
  const sel = path.join(d, 'selected.jpg');
  if (fs.existsSync(sel)) fs.copyFileSync(sel, path.join(projectDir(projectId), 'story', 'remake-thumb.jpg'));
}

// Automatic best-moment thumbnail (roblox-reels production step after the final MP4 passes QA).
// Candidates come from the rendered clean MP4 (no burned captions), one or two per shot of the real shot plan, and are
// scored with the story data the planner wrote (shot purpose, subject, the subject's expression at that frame, twist
// flash/kick, stickers) plus pixel checks of the decoded frame (black/white/flat, sharpness, contrast, subject in the
// centre, colour). The chosen frame is extracted at full resolution from the same video: no other image is ever used.
// Score weights (initial, tune with THUMB_WEIGHTS): story 25, character 20, composition 20, clarity 15, emotion 10,
// environment 10 = 100.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { projectDir, getProject, readJSON, writeJSON, now, httpErr } from './projects.js';
import { fileURLToPath } from 'node:url';
import { PY } from './pipeline.js';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'py', 'thumbs.py');
export const WEIGHTS = { story: 25, character: 20, composition: 20, clarity: 15, emotion: 10, environment: 10 };
const STRONG = new Set(['shocked', 'scared', 'angry', 'furious', 'awe', 'crying', 'panic', 'surprised', 'evil', 'laugh']);
const MID = new Set(['smug', 'suspicious', 'worried', 'nervous', 'proud', 'wink', 'determined', 'sad', 'confused']);
const LABEL = { mcu: 'close-up', medium: 'medium shot', vmed: 'medium shot', two: 'two-shot', ots: 'over-the-shoulder', wide: 'wide shot', vwide: 'wide shot', establish: 'establishing shot', drone: 'drone shot', low: 'low-angle shot' };

const vdirOf = (pid, v) => path.join(projectDir(pid), 'out', 'final', `v${v}`);
const tdirOf = (pid, v) => path.join(vdirOf(pid, v), 'thumbs');
export const metaFile = (pid, v) => path.join(tdirOf(pid, v), 'thumbnail.json');

// async (never blocks the worker's HTTP server or its health checks while a video is scanned)
function run(cmd, args, timeout = 600000) {
  return new Promise((resolve, reject) => {
    const c = spawn(cmd, args, { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    let out = '', err = '';
    const t = setTimeout(() => { c.kill(); reject(new Error(`${path.basename(cmd)} timed out`)); }, timeout);
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
    c.on('error', (e) => { clearTimeout(t); reject(new Error(`${path.basename(cmd)} could not start: ${e.message}`)); });
    c.on('close', (code) => { clearTimeout(t); code === 0 ? resolve(out) : reject(new Error((err || out).trim().slice(-400) || `exit ${code}`)); });
  });
}
async function py(args, timeout) {
  try { const out = await run(PY, ['-I', SCRIPT, ...args], timeout); return JSON.parse(out.trim().split(/\r?\n/).pop()); }
  catch (e) { throw new Error(`thumbnail ${args[0]} failed: ${e.message}`); }
}

function planOf(pid) {
  const plan = readJSON(path.join(projectDir(pid), 'src', 'bx', 'plan.json'), null);
  if (!plan?.shots?.length) throw new Error('no shot plan (src/bx/plan.json) for this project: the thumbnail needs the scene data');
  return plan;
}
const shotType = (s) => String(s.name || '').split('-').slice(1).join('-') || 'shot';
function exprAt(plan, id, f) {
  const b = (plan.beats || []).filter((x) => x.id === id && x.from <= f && f < x.to);
  return b.length ? b[b.length - 1].expr || 'neutral' : 'neutral';
}
// How many characters the camera sees at frame f: project each character's head (cast beats + extras) through the
// shot's camera (position p, look-at l, vertical fov, 9:16) and count those inside the frame and in front of the lens.
function camera(plan, s, f) {
  const k = [...(s.keys || [])].reverse().find((x) => x.f <= f) || s.keys?.[0];
  if (!k) return null;
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm = (a) => { const n = Math.hypot(...a) || 1; return a.map((x) => x / n); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const fwd = norm(sub(k.l, k.p)), right = norm(cross(fwd, [0, 1, 0])), up = cross(right, fwd);
  const ty = Math.tan(((k.fov || 50) * Math.PI) / 360), tx = ty * (plan.width / plan.height);
  // world point -> screen (0..1, 0 = left/top), or null when behind the lens
  return (pt) => { const d = sub(pt, k.p), zc = dot(d, fwd); if (zc < 0.3) return null; return { x: 0.5 + dot(d, right) / zc / tx / 2, y: 0.5 - dot(d, up) / zc / ty / 2, z: zc }; };
}
/** Where the shot's subject's head is on screen at frame f (from the plan's camera and the subject's position). */
function subjectScreen(plan, s, f) {
  const cam = camera(plan, s, f); if (!cam) return null;
  const b = (plan.beats || []).filter((x) => x.id === s.subject && x.from <= f && f < x.to && x.at).pop();
  if (!b) return null;
  const head = cam([b.at[0], 4.8, b.at[1]]), top = cam([b.at[0], 5.75, b.at[1]]), chin = cam([b.at[0], 3.85, b.at[1]]);
  return head && top && chin && head.x > -0.1 && head.x < 1.1 && head.y > -0.1 && head.y < 1.1 ? { x: +head.x.toFixed(3), y: +head.y.toFixed(3), top: +top.y.toFixed(3), bottom: +chin.y.toFixed(3) } : null;
}
function visibleCount(plan, s, f) {
  const k = [...(s.keys || [])].reverse().find((x) => x.f <= f) || s.keys?.[0];
  if (!k) return 0;
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm = (a) => { const n = Math.hypot(...a) || 1; return a.map((x) => x / n); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const fwd = norm(sub(k.l, k.p)), right = norm(cross(fwd, [0, 1, 0])), up = cross(right, fwd);
  const ty = Math.tan(((k.fov || 50) * Math.PI) / 360), tx = ty * (plan.width / plan.height);
  const pts = [];
  for (const b of plan.beats || []) if (b.at && b.from <= f && f < b.to && !String(b.id).startsWith('role-')) pts.push(b.at);
  for (const e of plan.extras || []) if (e.at) pts.push(e.at);
  let n = 0;
  for (const [x, z] of pts) {
    const d = sub([x, 4.6, z], k.p), zc = dot(d, fwd);
    if (zc < 0.5 || zc > 45) continue;
    if (Math.abs(dot(d, right) / zc) <= tx * 1.02 && Math.abs(dot(d, up) / zc) <= ty * 1.02) n++;
  }
  return n;
}
function shotAt(plan, f) { let s = null; for (const x of plan.shots) if (x.a <= f) s = x; return s; }
const titleWords = (t) => String(t || '').toLowerCase().match(/[a-z']{4,}/g) || [];

/** Frames worth decoding: inside every shot, away from its cuts (no half transitions). */
function candidateFrames(plan) {
  const out = [];
  const total = plan.totalFrames;
  plan.shots.forEach((s, i) => {
    const b = (plan.shots[i + 1]?.a ?? total), len = b - s.a;
    if (len < 12) return; // too short to be a clean still
    for (const k of len >= 40 ? [0.38, 0.72] : [0.55]) out.push({ f: Math.min(b - 5, Math.max(s.a + 5, Math.round(s.a + len * k))), shot: i });
  });
  for (const k of plan.kicks || []) { const f = k + 6; const i = plan.shots.indexOf(shotAt(plan, f)); if (i >= 0) out.push({ f, shot: i }); }
  const seen = new Set();
  return out.filter((c) => c.f > 0 && c.f < total - 2 && !seen.has(c.f) && seen.add(c.f));
}

function score(plan, project, c, m, med) {
  const s = plan.shots[c.shot], type = shotType(s), why = String(s.why || '').toLowerCase();
  const hero = (plan.cast || []).find((x) => x.role === 'hero')?.id;
  const subj = s.subject, who = (plan.cast || []).find((x) => x.id === subj)?.name || (String(subj).startsWith('role-') ? `the ${subj.slice(5)}` : subj);
  const expr = exprAt(plan, subj, c.f);
  const near = (arr, d) => (arr || []).some((k) => Math.abs(k - c.f) <= d);
  const reasons = [];
  // story relevance
  let story = /twist/.test(why) ? 23 : /exception/.test(why) ? 23 : /hook/.test(why) ? 20 : /last line/.test(why) ? 16 : /list beat|rule/.test(why) ? 14 : /together|dialogue/.test(why) ? 12 : /town and its people/.test(why) ? 12 : /own place/.test(why) ? 10 : 8;
  const tw = titleWords(project.title), sw = titleWords(s.words);
  if (tw.some((w) => sw.includes(w))) { story += 3; reasons.push('words match the title'); }
  story = Math.min(WEIGHTS.story, story);
  // character visibility and expression
  const vis = { mcu: 12, low: 11, medium: 10, vmed: 10, two: 10, ots: 7, wide: 5, vwide: 3, establish: 2, drone: 2 }[type] ?? 5;
  const people = visibleCount(plan, s, c.f);
  if (people >= 3) reasons.push(`${people} characters in view`);
  const character = Math.min(WEIGHTS.character, vis + (subj === hero ? 5 : 2) + (STRONG.has(expr) ? 3 : MID.has(expr) ? 2 : 0) - (people === 0 ? 4 : 0));
  // composition: detail in the centre (a subject there) and a shot type that frames people
  const cd = Math.max(0, Math.min(1, (m.centerDetail - 0.85) / 0.6));
  const composition = Math.min(WEIGHTS.composition, Math.round(cd * 12 + ({ mcu: 8, low: 8, two: 8, medium: 7, vmed: 6, ots: 6, wide: 5 }[type] ?? 3)));
  // clarity
  const clarity = Math.min(WEIGHTS.clarity, Math.round(Math.min(1, m.sharp / (med.sharp * 1.15)) * 9 + Math.max(0, Math.min(1, (m.std - 25) / 40)) * 6));
  // emotional / dramatic impact
  let emotion = STRONG.has(expr) ? 7 : MID.has(expr) ? 5 : /smile|happy/.test(expr) ? 3 : 0;
  if (near(plan.kicks, 24) || near([plan.flash].flat().filter(Number.isFinite), 24)) { emotion += 3; reasons.push('twist moment'); }
  if ((plan.stickers || []).some((k) => c.f >= k.at && c.f < k.at + k.dur)) emotion += 2;
  emotion = Math.min(WEIGHTS.emotion, emotion);
  // environment
  // environment: the town and the people of the story behind the subject (a group reads as "everyone except me")
  const environment = Math.min(WEIGHTS.environment, Math.round(Math.min(1, m.colorful / 60) * 3 + Math.min(1, m.topDetail / 1.1) * 2 + Math.min(4, people * 0.8) + ({ wide: 1, vwide: 1, establish: 1, drone: 1 }[type] ?? 0)));
  // rejections (never chosen)
  const reject = [];
  if (m.mean < 22) reject.push('black / too dark');
  if (m.mean > 235) reject.push('white screen');
  if (m.std < 14) reject.push('flat frame (blank or glitch)');
  if (m.sharp < med.sharp * 0.3) reject.push('motion blur');
  if (near([plan.flash].flat().filter(Number.isFinite), 5)) reject.push('inside the flash transition');
  if (m.centerDetail < 0.6 && !['establish', 'drone', 'vwide'].includes(type)) reject.push('empty centre (no subject)');
  const total = story + character + composition + clarity + emotion + environment;
  return {
    frame: c.f, time: +(c.f / plan.fps).toFixed(3), shotIndex: c.shot, shotId: s.name, shotType: type, subject: subj, subjectName: who, expression: expr, words: s.words || '',
    description: `${LABEL[type] || type} of ${who}${expr !== 'neutral' ? ` (${expr})` : ''}: "${s.words || ''}" (${s.why || 'shot'})`,
    people, head: subjectScreen(plan, s, c.f), score: total, parts: { story, character, composition, clarity, emotion, environment }, reasons, rejected: reject, metrics: m,
  };
}

function suggestText(project) {
  // short, from the story's own title (never invented claims); the user can change or remove it
  const w = String(project.title || '').replace(/[^\w' ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  return w.slice(0, 4).join(' ').toUpperCase();
}

async function writeCandidateImages(video, tdir, list) {
  const sel = list.map((c) => `eq(n\\,${c.frame})`).join('+');
  for (const f of fs.readdirSync(tdir).filter((x) => /^cand-f?\d+\.jpg$/.test(x))) fs.rmSync(path.join(tdir, f));
  try { await run('ffmpeg', ['-v', 'error', '-y', '-i', video, '-vf', `select='${sel}',scale=540:960`, '-fps_mode', 'passthrough', '-q:v', '3', path.join(tdir, 'cand-%03d.jpg')]); }
  catch (e) { throw new Error('candidate images failed: ' + e.message); }
  // ffmpeg writes them in frame order
  [...list].sort((a, b) => a.frame - b.frame).forEach((c, i) => { const from = path.join(tdir, `cand-${String(i + 1).padStart(3, '0')}.jpg`), to = path.join(tdir, `cand-f${c.frame}.jpg`); if (fs.existsSync(from)) fs.renameSync(from, to); c.image = `cand-f${c.frame}.jpg`; });
}

/** Analyse the whole video and (unless the user chose a frame by hand) select and build the thumbnail. */
export async function analyze(pid, v, { force = false, log = () => {} } = {}) {
  const project = getProject(pid), plan = planOf(pid);
  const vdir = vdirOf(pid, v), tdir = tdirOf(pid, v);
  const video = path.join(vdir, 'clean.mp4');
  if (!fs.existsSync(video)) throw new Error(`v${v} has no clean.mp4 to take the thumbnail from`);
  fs.mkdirSync(tdir, { recursive: true });
  const cands = candidateFrames(plan);
  const tmp = path.join(tdir, 'frames.json');
  fs.writeFileSync(tmp, JSON.stringify(cands.map((c) => c.f)));
  const t0 = Date.now();
  const scan = await py(['scan', video, String(plan.fps), tmp]);
  fs.rmSync(tmp);
  log(`thumbnail: decoded ${scan.decoded}/${scan.asked} candidate frames across ${plan.shots.length} shots in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const ms = Object.values(scan.frames);
  if (!ms.length) throw new Error('no frames could be decoded from the video');
  const sorted = ms.map((m) => m.sharp).sort((a, b) => a - b);
  const med = { sharp: sorted[Math.floor(sorted.length / 2)] || 1 };
  const scored = cands.filter((c) => scan.frames[c.f]).map((c) => score(plan, project, c, scan.frames[c.f], med));
  const valid = scored.filter((c) => !c.rejected.length).sort((a, b) => b.score - a.score);
  if (!valid.length) throw new Error(`all ${scored.length} candidate frames were rejected (${[...new Set(scored.flatMap((c) => c.rejected))].join(', ')})`);
  // top candidates: best per shot, so the list is not eight frames of the same shot
  const top = []; const used = new Set();
  for (const c of valid) { if (used.has(c.shotIndex)) continue; used.add(c.shotIndex); top.push(c); if (top.length === 8) break; }
  await writeCandidateImages(video, tdir, top);
  const old = readJSON(metaFile(pid, v), null);
  const meta = {
    projectId: pid, version: Number(v), source: `out/final/v${v}/clean.mp4`, fps: plan.fps, totalFrames: plan.totalFrames, analyzedAt: now(),
    weights: WEIGHTS, scanned: scored.length, rejected: scored.filter((c) => c.rejected.length).map((c) => ({ frame: c.frame, why: c.rejected })),
    candidates: top, suggestedText: suggestText(project),
    selected: old?.manual && !force ? old.selected : null, manual: !!(old?.manual && !force),
    text: old?.text ?? { enabled: false, value: suggestText(project), position: 'auto' }, framing: old?.framing || { zoom: 1 }, history: old?.history || [],
  };
  writeJSON(metaFile(pid, v), meta);
  if (!meta.selected) return select(pid, v, { frame: top[0].frame, manual: false, log });
  log(`thumbnail: kept the frame you chose by hand (frame ${meta.selected.frame}); candidates refreshed`);
  return meta;
}

/** Use one exact frame of the video (a candidate or any frame from the frame selector). */
export async function select(pid, v, { frame, manual = true, log = () => {} }) {
  const plan = planOf(pid), tdir = tdirOf(pid, v);
  const meta = readJSON(metaFile(pid, v), null);
  if (!meta) throw httpErr(409, 'analyse the video first');
  const f = Math.round(Number(frame));
  if (!Number.isFinite(f) || f < 0 || f >= plan.totalFrames) throw httpErr(400, `frame must be 0-${plan.totalFrames - 1}`);
  const cand = meta.candidates.find((c) => c.frame === f);
  let pick = cand;
  if (!pick) { // a frame chosen by hand: describe it from the plan (score it the same way for information)
    const s = shotAt(plan, f); const i = plan.shots.indexOf(s);
    const tmp = path.join(tdir, 'one.json'); fs.writeFileSync(tmp, JSON.stringify([f]));
    let scan; try { scan = await py(['scan', path.join(vdirOf(pid, v), 'clean.mp4'), String(plan.fps), tmp]); } finally { fs.rmSync(tmp, { force: true }); }
    const med = { sharp: [...meta.candidates.map((c) => c.metrics.sharp)].sort((a, b) => a - b)[Math.floor(meta.candidates.length / 2)] || 1 };
    pick = score(plan, getProject(pid), { f, shot: i }, scan.frames[f], med);
  }
  await py(['grab', path.join(vdirOf(pid, v), 'clean.mp4'), String(plan.fps), String(f), path.join(tdir, 'best.png')]);
  meta.selected = { ...pick, selectedAt: now() };
  meta.manual = manual;
  meta.history = [...(meta.history || []), { frame: f, manual, at: now() }].slice(-20);
  writeJSON(metaFile(pid, v), meta);
  log(`thumbnail: ${manual ? 'you chose' : 'selected'} frame ${f} (${pick.time} s, ${pick.shotId}, score ${pick.score}/100)${pick.rejected?.length ? ' - note: ' + pick.rejected.join(', ') : ''}`);
  return build(pid, v);
}

/** Text, crop and zoom; then the formats, JPG and the shared thumbnail.png every page uses. */
export async function build(pid, v, changes = {}) {
  const tdir = tdirOf(pid, v), meta = readJSON(metaFile(pid, v), null);
  if (!meta?.selected) throw httpErr(409, 'no thumbnail frame selected yet');
  if (changes.text) {
    const value = String(changes.text.value ?? meta.text.value).replace(/\s+/g, ' ').trim().slice(0, 40);
    meta.text = { enabled: !!(changes.text.enabled ?? meta.text.enabled) && !!value, value, position: ['top', 'bottom', 'auto'].includes(changes.text.position) ? changes.text.position : meta.text.position };
  }
  if (changes.framing) {
    const z = Math.max(1, Math.min(2.5, Number(changes.framing.zoom) || 1));
    const fr = { zoom: z };
    for (const k of ['cx', 'cy']) if (changes.framing[k] != null && Number.isFinite(Number(changes.framing[k]))) fr[k] = Math.max(0, Math.min(1, Number(changes.framing[k])));
    meta.framing = fr;
  }
  const head = meta.selected.head;
  const opts = { zoom: meta.framing.zoom, ...(head ? { hx: head.x, hy: head.y, htop: head.top, hbot: head.bottom } : {}), ...(meta.framing.cx != null ? { cx: meta.framing.cx } : {}), ...(meta.framing.cy != null ? { cy: meta.framing.cy } : {}), text: meta.text.enabled ? meta.text.value : '', ...(meta.text.position !== 'auto' ? { textPos: meta.text.position } : {}) };
  const of = path.join(tdir, 'opts.json');
  fs.writeFileSync(of, JSON.stringify(opts));
  for (const f of fs.readdirSync(tdir).filter((x) => /-text\.(png|jpg)$/.test(x))) fs.rmSync(path.join(tdir, f));
  const r = await py(['compose', path.join(tdir, 'best.png'), tdir, of]);
  fs.rmSync(of, { force: true });
  meta.outputs = r.made; meta.subject = r.subject; meta.builtAt = now();
  // the one shared thumbnail (Download, My Videos, Auto Post, YouTube upload): with text only when text is on
  const finalSrc = path.join(tdir, meta.text.enabled ? 'vertical-text.png' : 'vertical.png');
  fs.copyFileSync(finalSrc, path.join(vdirOf(pid, v), 'thumbnail.png'));
  meta.thumbnail = { file: `out/final/v${v}/thumbnail.png`, from: path.basename(finalSrc), format: 'PNG 1080x1920' };
  writeJSON(metaFile(pid, v), meta);
  return meta;
}

export function getMeta(pid, v) { const m = readJSON(metaFile(pid, v), null); if (!m) throw httpErr(404, 'no thumbnail yet for this version'); return m; }

// files the editor may load (allowlist: no path from the browser reaches the disk)
export function thumbFile(pid, v, name) {
  if (!/^(best\.(png|jpg)|best-text\.(png|jpg)|(vertical|square|landscape)(-text)?\.png|cand-f\d+\.jpg|thumbnail\.json)$/.test(name)) throw httpErr(404, 'no such thumbnail file');
  const f = path.join(tdirOf(pid, v), name);
  if (!fs.existsSync(f)) throw httpErr(404, 'not made yet');
  return f;
}

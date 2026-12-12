// Video editor data: what the website's editor shows (scenes, camera, animation, voice, dialogue, sound effects, captions,
// music) and the edits it sends back. Everything shown is read from the files the render really used (plan.json,
// word times, captions.json, the music record); nothing is invented. Edits are applied to the plan after planning,
// so they take effect on the next render and never touch the story, the voice or the world.
import fs from 'node:fs';
import path from 'node:path';
import { readJSON, now } from './projects.js';

export const CAMERAS = ['mcu', 'medium', 'low', 'wide', 'drone', 'establish', 'two'];
export const CAMERA_LABEL = { mcu: 'Close-up', medium: 'Medium', low: 'Low angle', wide: 'Wide', drone: 'Drone (high)', establish: 'Establishing', two: 'Two-shot', ots: 'Over the shoulder', vwide: 'Place, wide', vmed: 'Place, medium', vlow: 'Place, low', callback: 'Callback' };
export const POSES = ['idle', 'wave', 'point', 'armsUp', 'shrug', 'facepalm', 'cross', 'cheer', 'think', 'walk', 'run', 'jump', 'sit'];
export const EXPRS = ['neutral', 'smile', 'smug', 'grin', 'suspicious', 'proud', 'shocked', 'awe', 'nervous', 'bored', 'wink', 'worried'];
const STICKER_COLORS = /^#[0-9a-fA-F]{6}$/;
const num = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : null; };
const txt = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);

/** the edits a member may send: shots keyed by phrase number, stickers, kicks, flash, quiet. Anything else is dropped. */
export function cleanEdits(b, seconds = 60) {
  const out = {};
  if (b?.shots && typeof b.shots === 'object') {
    out.shots = {};
    for (const [k, v] of Object.entries(b.shots).slice(0, 200)) {
      if (!/^\d{1,3}$/.test(k) || !v || typeof v !== 'object') continue;
      const e = {};
      if (CAMERAS.includes(v.camera)) e.camera = v.camera;
      if (POSES.includes(v.pose)) e.pose = v.pose;
      if (EXPRS.includes(v.expr)) e.expr = v.expr;
      if (Object.keys(e).length) out.shots[k] = e;
    }
  }
  if (Array.isArray(b?.stickers)) out.stickers = b.stickers.slice(0, 40).map((s) => ({ text: txt(s?.text, 12), at: num(s?.at, 0, seconds), dur: num(s?.dur, 0.3, 4) ?? 0.8, color: STICKER_COLORS.test(s?.color) ? s.color : '#ffffff' })).filter((s) => s.text && s.at != null);
  if (Array.isArray(b?.kicks)) out.kicks = b.kicks.slice(0, 20).map((x) => num(x, 0, seconds)).filter((x) => x != null);
  if ('flash' in (b || {})) out.flash = b.flash == null || b.flash === '' ? null : num(b.flash, 0, seconds);
  if ('quiet' in (b || {})) out.quiet = Array.isArray(b.quiet) && b.quiet.length === 2 && num(b.quiet[0], 0, seconds) != null && num(b.quiet[1], 0, seconds) != null ? [num(b.quiet[0], 0, seconds), num(b.quiet[1], 0, seconds)].sort((a, c) => a - c) : null;
  return out;
}

// camera presets for a subject standing at S (the same framings the planner uses)
function camera(kind, S, H, P) {
  const [x, z] = S;
  switch (kind) {
    case 'mcu': return { p: [x + 0.6, 5.6, z + 7.5], l: [x, 4.8, z], fov: 50 };
    case 'low': return { p: [x + 0.4, 2.4, z + 6.6], l: [x, 5.3, z], fov: 52 };
    case 'wide': return { p: [x + 2, 10.5, z + 20], l: [x, 3.6, z - 1], fov: 52 };
    case 'drone': return { p: [x - 5, 24, z + 22], l: [x, 2.5, z - 2], fov: 55 };
    case 'establish': return { p: [x - 3, 13, z + 27], l: [x, 4, z - 2], fov: 50 };
    case 'two': { const cx = (H[0] + P[0]) / 2, cz = (H[1] + P[1]) / 2; return { p: [cx + 0.4, 6.8, cz + 13], l: [cx, 4.3, cz], fov: 52 }; }
    default: return { p: [x + 1.2, 6.4, z + 11], l: [x, 4.3, z], fov: 50 };
  }
}
const drift = (k, kind) => { const d = { wide: [-1.2, -0.6, -2.5], establish: [1.5, -1.5, -4], drone: [3, -2, -3] }[kind] || [0, 0, 0]; return { p: [k.p[0] + d[0], k.p[1] + d[1], k.p[2] + d[2]], l: k.l, fov: k.fov }; };
const phraseNo = (s) => { const m = /^(\d+)-/.exec(s.name || ''); return m ? m[1] : null; };

/** returns a new plan with the edits applied; `applied` lists what really changed (shown back in the editor) */
export function applyEdits(plan, edits) {
  const applied = [];
  if (!edits || !Object.keys(edits).length) return { plan, applied };
  const out = JSON.parse(JSON.stringify(plan));
  const fps = out.fps, F = (s) => Math.max(0, Math.min(out.totalFrames - 1, Math.round(s * fps)));
  const hero = out.cast.find((c) => c.role === 'hero') || out.cast[0], friend = out.cast.find((c) => c.role === 'friend') || hero;
  const H = hero?.home || [0, 0], P = friend?.home || H;
  out.shots.forEach((s, i) => {
    const n = phraseNo(s), e = n && edits.shots?.[n];
    if (!e) return;
    const end = out.shots[i + 1] ? out.shots[i + 1].a : out.totalFrames;
    if (e.camera && !/^\d+-(ots|vwide|vmed|vlow|callback)$/.test(s.name)) {
      const at = [s.keys[0].l[0], s.keys[0].l[2]];
      const k0 = camera(e.camera, at, H, P), keys = [{ f: s.a, ...k0 }];
      if (['wide', 'establish', 'drone'].includes(e.camera)) keys.push({ f: Math.max(s.a + 1, end), ...drift(k0, e.camera) });
      s.keys = keys; s.name = `${n}-${e.camera}`; s.why = `your edit: ${CAMERA_LABEL[e.camera]}`; s.creep = ['mcu', 'low'].includes(e.camera) ? 0.003 : 0.0015;
      applied.push(`shot ${n}: camera ${CAMERA_LABEL[e.camera]}`);
    }
    for (const b of out.beats) {
      if (b.id !== s.subject || b.from !== s.a) continue;
      if (e.pose) { b.pose = e.pose; if (!['walk', 'run'].includes(e.pose)) delete b.walkTo; applied.push(`shot ${n}: animation ${e.pose}`); }
      if (e.expr) { b.expr = e.expr; applied.push(`shot ${n}: face ${e.expr}`); }
    }
  });
  if (edits.stickers) { out.stickers = edits.stickers.map((s) => ({ text: s.text, color: s.color, size: 1.1, at: F(s.at), dur: Math.round(s.dur * fps) })); applied.push(`${edits.stickers.length} stickers`); }
  if (edits.kicks) { out.kicks = edits.kicks.map(F); applied.push(`${edits.kicks.length} impact sounds`); }
  if ('flash' in edits) { out.flash = edits.flash == null ? null : F(edits.flash); applied.push(edits.flash == null ? 'reveal flash removed' : 'reveal flash moved'); }
  if ('quiet' in edits) { out.quiet = edits.quiet ? [F(edits.quiet[0]), F(edits.quiet[1])] : null; applied.push(edits.quiet ? 'quiet moment set' : 'quiet moment removed'); }
  return { plan: out, applied };
}

const kindOf = (s) => (s.name || '').replace(/^\d+-/, '');
/** the editor's data for one project, from the files of its latest render (null when there is no plan yet) */
export function buildEditorData(p, dir) {
  const plan = readJSON(path.join(dir, 'src', 'bx', 'plan.json'), null);
  if (!plan) return null;
  const fps = plan.fps, sec = (f) => +(f / fps).toFixed(2);
  const words = readJSON(path.join(dir, 'story', 'voice', 'words.json'), []);
  const lines = (p.script || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const lineTimes = lines.map((text, n) => { const w = words.filter((x) => x.line === n); return { n, text, start: w.length ? +w[0].s.toFixed(2) : null, end: w.length ? +w[w.length - 1].e.toFixed(2) : null }; });
  const name = (id) => plan.cast.find((c) => c.id === id)?.name || (plan.objects || []).find((o) => o.id === id)?.label || id || '';
  const scenes = plan.shots.map((s, i) => {
    const end = plan.shots[i + 1] ? plan.shots[i + 1].a : plan.totalFrames, no = phraseNo(s), kind = kindOf(s);
    const beat = plan.beats.find((b) => b.id === s.subject && b.from === s.a) || plan.beats.find((b) => b.id === s.subject && b.from <= s.a && b.to > s.a) || null;
    const k = s.keys[0], d = Math.hypot(k.p[0] - k.l[0], k.p[1] - k.l[1], k.p[2] - k.l[2]);
    return { n: no ? Number(no) : null, name: s.name, kind, camera: CAMERA_LABEL[kind] || kind, fov: k.fov, distance: +d.toFixed(1), move: s.keys.length > 1 ? 'slow push/drift' : s.creep ? 'slow creep in' : 'locked', subject: name(s.subject), start: sec(s.a), end: sec(end), words: s.words || '', why: s.why || '',
      pose: beat?.pose || 'idle', expr: beat?.expr || 'neutral', speaking: !!(beat?.talk && beat.talk.length), editable: !!no && !/^\d+-(ots|vwide|vmed|vlow|callback)$/.test(s.name) };
  });
  const sfx = [
    ...plan.stickers.map((s) => ({ type: 'pop', at: sec(s.at), label: `pop "${s.text}"` })),
    ...plan.kicks.map((f) => ({ type: 'thump', at: sec(f), label: 'thump impact' })),
    ...(plan.flash != null ? [{ type: 'impact', at: sec(plan.flash), label: 'reveal impact + flash' }] : []),
  ].sort((a, b) => a.at - b.at);
  const cap = readJSON(path.join(dir, 'out', 'captions', 'captions.json'), []);
  const music = readJSON(path.join(dir, 'audio', 'music-used.json'), null);
  const animation = plan.beats.filter((b) => b.pose && b.pose !== 'idle').map((b) => ({ who: name(b.id), pose: b.pose, start: sec(b.from), end: sec(b.to) }));
  return {
    version: 1, builtAt: now(), title: plan.title, seconds: sec(plan.totalFrames), fps, shots: scenes.length,
    world: { name: plan.world?.name || '', layout: plan.world?.layout || '' }, cast: plan.cast.map((c) => ({ id: c.id, name: c.name, role: c.role })),
    lines: lineTimes, scenes, animation, sfx, stickers: plan.stickers.map((s) => ({ text: s.text, at: sec(s.at), dur: +(s.dur / fps).toFixed(2), color: s.color })),
    kicks: plan.kicks.map(sec), flash: plan.flash != null ? sec(plan.flash) : null, quiet: plan.quiet ? plan.quiet.map(sec) : null,
    captions: { settings: p.captions || null, items: (Array.isArray(cap) ? cap : []).slice(0, 500).map((c) => ({ text: c.text, in: c.in, out: c.out })) },
    voice: { ...(p.voice || {}), seconds: lineTimes.length ? lineTimes.at(-1).end : null },
    music: music ? { enabled: !!music.enabled, title: music.title || music.file || null, start: music.start ?? null, end: music.end ?? null, usedSeconds: music.usedSeconds ?? null, volume: p.music?.volume ?? null } : { enabled: !!p.music?.enabled },
    audio: p.audio ? { voiceGain: p.audio.voiceGain, musicGain: p.audio.musicGain, sfxGain: p.audio.sfxGain, fade: p.audio.fade } : null,
    edits: p.edits || {}, options: { cameras: CAMERAS.map((c) => [c, CAMERA_LABEL[c]]), poses: POSES, exprs: EXPRS },
  };
}

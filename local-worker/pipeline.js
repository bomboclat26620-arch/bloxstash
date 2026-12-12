// Production pipeline (the roblox-reels build.sh chain, as Node steps that also run on Windows):
// voice -> word times -> plan -> stills -> sound -> frames -> encode -> captions -> QA -> final.
// Every step runs a fixed program with an argument array (never a shell string built from input).
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ROOT, ENGINE, TEMPLATE, projectDir, getProject, saveProject, library, saveLibrary, scriptLines, now, newId, readJSON, writeJSON, httpErr } from './projects.js';
import { planVideo } from './planner.js';
import { resolveWorld } from './environment-plan.js';
import { checkCast, ensureBackgrounds } from './characters.js';
import { registerVersion } from './downloads.js';
import { analyze as analyzeThumbnail } from './thumbnail.js';
import { musicProfile, musicFilePath, cleanMusic } from './music.js';
import { cleanStyle, savedStyle, characterStyle } from './style.js';
import { getSecret } from './secrets.js';
import { requireSkills, verifyRequiredSkills, updateRecord, markLoaded, markUsed } from './production.js';
import { projectSkills } from './skill-select.js';
const wantsCaptions = (p) => projectSkills(p).includes('captions'); // captions are burned in only when the captions skill is selected
import { DURATION, framesFor, checkSeconds, fitAdvice, clampTarget, DurationError } from './duration.js';

// GPU path on this PC (ANGLE); a server without a GPU renders with SwiftShader (software WebGL), set by RENDER_GL
const DEFAULT_GL = process.env.RENDER_GL || (process.platform === 'win32' ? 'angle' : 'swangle');
export { PY } from './python.js'; // one engine Python for every step (see python.js)
import { PY, requirePython } from './python.js';
import { applyEdits } from './editor.js';
const SKILL = path.join(ROOT, '.claude', 'skills', 'roblox-reels', 'scripts');
const PYDIR = path.join(ROOT, 'local-worker', 'py');
const REMOTION = path.join(ENGINE, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
const FONT = ['C:/Windows/Fonts/arialbd.ttf', 'C:/Windows/Fonts/seguibl.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf'].find((f) => fs.existsSync(f)) || '';
export const STEPS = ['voice', 'words', 'plan', 'stills', 'sound', 'frames', 'encode', 'captions', 'qa'];
const PREVIEW = ['voice', 'words', 'plan', 'stills'];
const FINAL = ['sound', 'frames', 'encode', 'captions', 'qa'];
// Output sizes. comp = the composition size the 3D scene is rendered at (the camera adapts to its aspect);
// encodeScale = an exact ffmpeg downscale at encode time (720x1280 is rendered at 1080x1920, then scaled).
export const PRESETS = {
  '1080x1920': { w: 1080, h: 1920, scale: 1, comp: [1080, 1920], label: '1080 × 1920 · 9:16 (default)' },
  '1440x2560': { w: 1440, h: 2560, scale: 1.3333, comp: [1080, 1920], label: '1440 × 2560 · 9:16 (repository default)' },
  '720x1280': { w: 720, h: 1280, scale: 1, comp: [1080, 1920], encodeScale: true, label: '720 × 1280 · 9:16' },
  '1920x1080': { w: 1920, h: 1080, scale: 1, comp: [1920, 1080], label: '1920 × 1080 · 16:9' },
  '1080x1080': { w: 1080, h: 1080, scale: 1, comp: [1080, 1080], label: '1080 × 1080 · 1:1' },
};

const jobs = new Map(); // id -> job (also written to <project>/logs/jobs.json)
let running = null;     // only one job renders at a time (one CPU/GPU)
const queue = [];

function persist(job) {
  const f = path.join(projectDir(job.projectId), 'logs', 'jobs.json');
  const all = readJSON(f, []).filter((j) => j.id !== job.id);
  const { child, ...rest } = job;
  all.unshift(rest);
  writeJSON(f, all.slice(0, 50));
}
function log(job, line) {
  fs.appendFileSync(path.join(projectDir(job.projectId), 'logs', `${job.id}.log`), `${now()} ${line}\n`);
}
const stage = (p, key, state, extra = {}) => { p.stages = p.stages || {}; p.stages[key] = { state, at: now(), ...extra }; };

export function getJob(id) {
  if (jobs.has(id)) { const { child, ...j } = jobs.get(id); return j; }
  for (const d of fs.readdirSync(path.join(ENGINE, 'projects'))) {
    const j = readJSON(path.join(ENGINE, 'projects', d, 'logs', 'jobs.json'), []).find((x) => x.id === id);
    if (j) return j;
  }
  throw httpErr(404, 'job not found');
}
export function jobLog(id) {
  const j = getJob(id);
  try { return fs.readFileSync(path.join(projectDir(j.projectId), 'logs', `${id}.log`), 'utf8').split('\n').slice(-400).join('\n'); } catch { return ''; }
}

/** opts.oneClick: "Generate Full Video" (fullvideo.js) — the user asked for the finished video in one click, so the
 *  still-preview approval is not required (the manual Generate preview / Render final path keeps that gate). */
export function createJob(projectId, what, opts = {}) {
  const p = getProject(projectId);
  const steps = what === 'preview' ? PREVIEW : what === 'final' ? FINAL : what === 'all' ? STEPS : Array.isArray(what) ? what.filter((s) => STEPS.includes(s)) : null;
  if (!steps?.length) throw httpErr(400, 'unknown job type');
  requireSkills(p); // the renderer (roblox-reels) and every skill this project selected must be usable; never another engine
  if (p.stages?.script_approved?.state !== 'done') throw httpErr(409, 'Approve the story first: nothing is produced before story approval.');
  if (!opts.oneClick && steps.some((s) => FINAL.includes(s)) && p.stages?.stills_approved?.state !== 'done') throw httpErr(409, 'Approve the still previews first: the full render starts only after the visual direction is approved.');
  if ([...jobs.values()].some((j) => j.projectId === projectId && ['queued', 'running'].includes(j.state))) throw httpErr(409, 'This project already has a job running.');
  const job = { id: newId(), projectId, steps, state: 'queued', step: null, progress: { done: 0, total: steps.length }, createdAt: now(), errors: [], frames: null };
  jobs.set(job.id, job);
  persist(job);
  log(job, `queued: ${steps.join(' -> ')}`);
  queue.push(job.id);
  pump();
  return getJob(job.id);
}

function pump() {
  if (running || !queue.length) return;
  const id = queue.shift();
  const job = jobs.get(id);
  if (!job || job.state !== 'queued') return pump();
  running = id;
  run(job).finally(() => { running = null; pump(); });
}

export function control(id, action) {
  // a failed or paused job from before a worker restart is read back from its project's jobs.json, so Resume / Retry
  // Failed Stage continue it from the step that failed instead of starting the stage over
  if (!jobs.has(id) && action === 'resume') { let saved = null; try { saved = getJob(id); } catch { /* reported below */ } if (saved && ['failed', 'paused', 'interrupted'].includes(saved.state)) jobs.set(id, saved); }
  const job = jobs.get(id);
  if (!job) throw httpErr(404, 'job not running in this worker session');
  if (action === 'cancel' || action === 'pause') {
    job.stopRequested = action;
    if (job.state === 'queued') { job.state = action === 'cancel' ? 'cancelled' : 'paused'; persist(job); }
    if (job.child) { try { job.child.kill(); } catch { /* gone */ } }
    log(job, `${action} requested`);
  } else if (action === 'resume') {
    if (!['paused', 'failed', 'interrupted'].includes(job.state)) throw httpErr(409, `cannot resume a ${job.state} job`);
    job.state = 'queued'; job.stopRequested = null; job.errors = [];
    queue.push(job.id); persist(job); log(job, 'resumed'); pump();
  }
  return getJob(id);
}

function exec(job, cmd, args, { cwd, onLine } = {}) {
  return new Promise((resolve, reject) => {
    log(job, `$ ${path.basename(cmd)} ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`);
    const script = args.find((a) => /\.(py|mjs|js)$/.test(a)) || args[0] || '';
    (job.scripts ||= []).push({ step: job.step, program: path.basename(cmd), script: path.relative(ROOT, path.resolve(cwd || ROOT, script)).split(path.sep).join('/'), at: now() });
    const child = spawn(cmd, args, { cwd, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } });
    job.child = child;
    let out = '';
    let err = '';
    const take = (d, isErr) => {
      const s = String(d);
      if (isErr) err = (err + s).slice(-20000); else out = (out + s).slice(-200000);
      for (const line of s.split(/\r?\n|\r/)) { if (line.trim()) { onLine?.(line); if (!/^\s*Rendered \d+\/\d+/.test(line)) fs.appendFileSync(path.join(projectDir(job.projectId), 'logs', `${job.id}.log`), line.slice(0, 500) + '\n'); } }
    };
    child.stdout.on('data', (d) => take(d, false));
    child.stderr.on('data', (d) => take(d, true));
    child.on('error', (e) => reject(new Error(`${path.basename(cmd)} could not start: ${e.message}`)));
    child.on('close', (code) => {
      job.child = null;
      if (job.stopRequested) return reject(Object.assign(new Error(job.stopRequested), { stopped: job.stopRequested }));
      if (code === 0) resolve({ out, err });
      else reject(new Error(`${path.basename(cmd)} exited with ${code}: ${(err || out).trim().split('\n').slice(-6).join(' | ').slice(-600)}`));
    });
  });
}
const ffprobeDuration = (f) => Number(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f], { encoding: 'utf8' }).stdout.trim()) || 0;
const frameFiles = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []).map((n) => { const m = n.match(/^element-(\d+)\.jpeg$/); return m ? Number(m[1]) : null; }).filter((x) => x !== null).sort((a, b) => a - b);

/** copies the template's renderer code (src/bx/*.ts, *.tsx) into a project, so every plan, still and frame render uses
 *  the current shared renderer: no project can render with an older copy that still drew black outlines */
export function syncEngine(dir) {
  for (const f of fs.readdirSync(path.join(TEMPLATE, 'src', 'bx'))) if (/\.(ts|tsx)$/.test(f)) fs.copyFileSync(path.join(TEMPLATE, 'src', 'bx', f), path.join(dir, 'src', 'bx', f));
}
async function run(job) {
  job.state = 'running'; job.startedAt = job.startedAt || now(); job.progress.done = 0; persist(job);
  const dir = projectDir(job.projectId);
  const verify = verifyRequiredSkills(getProject(job.projectId)); // the project's selection as it is when the job starts
  updateRecord(job.projectId, (r) => { markLoaded(r, verify); r.template = 'video-engine/templates/bloxstash-town'; r.jobs = [...(r.jobs || []).filter((j) => j.id !== job.id), { id: job.id, steps: job.steps, state: 'running', at: now() }].slice(-20); });
  job.scripts = [];
  try {
    await requirePython(); // runs the interpreter for real; a missing base Python is reinstalled once, or the job stops with the reason
    if (!verify.ok) throw new Error(`a selected skill or the renderer is not usable: ${verify.skills.filter((x) => !x.ok).map((x) => `${x.name} (${x.problems.join(', ')})`).join('; ')}. Repair it on the Skills page.`);
    for (const s of job.steps) {
      const p = getProject(job.projectId);
      if (p.stages?.[s]?.state === 'done' && p.stages[s].job === job.id) { job.progress.done++; continue; } // resumed job: skip finished steps
      job.step = s; persist(job); log(job, `== ${s}`);
      if (s === 'stills' || s === 'frames') syncEngine(dir); // renders always use the shared (no-outline) renderer
      stage(p, s, 'running', { job: job.id }); saveProject(p);
      const extra = await STEP_FN[s](job, p, dir);
      recordStep(job, s, extra || {}, p);
      const fresh = getProject(job.projectId);
      stage(fresh, s, 'done', { job: job.id, ...(extra || {}) });
      saveProject(fresh);
      job.progress.done++; persist(job);
    }
    job.state = 'done'; job.step = null; job.finishedAt = now();
    log(job, 'job done');
  } catch (e) {
    const p = getProject(job.projectId);
    if (e.stopped) {
      job.state = e.stopped === 'cancel' ? 'cancelled' : 'paused';
      if (job.step) stage(p, job.step, job.state, { job: job.id });
    } else {
      job.state = 'failed'; job.errors.push({ step: job.step, at: now(), message: e.message });
      if (job.step) stage(p, job.step, 'failed', { job: job.id, error: e.message });
      log(job, `FAILED at ${job.step}: ${e.message}`);
    }
    saveProject(p);
  }
  updateRecord(job.projectId, (r) => {
    r.scriptsExecuted = [...(r.scriptsExecuted || []), ...job.scripts].slice(-200);
    r.jobs = (r.jobs || []).map((j) => (j.id === job.id ? { ...j, state: job.state, finishedAt: now(), errors: job.errors } : j));
    if (job.errors.length) r.errors = [...(r.errors || []), ...job.errors.map((e) => ({ job: job.id, ...e }))].slice(-30);
  });
  persist(job);
}

// What each finished step actually applied from which skill (filled only after the step succeeded).
function recordStep(job, s, extra, p) {
  const RR = 'roblox-reels', TOWN = 'roblox-in-this-town', CAP = 'captions';
  updateRecord(job.projectId, (r) => {
    const ran = (job.scripts || []).filter((x) => x.step === s).map((x) => x.script);
    if (s === 'voice') markUsed(r, RR, { what: 'voice', how: p.voice.engine === 'elevenlabs' ? 'ElevenLabs (configured), trimmed like build.sh' : 'Kokoro via local-worker/py/tts_project.py (project version of roblox-reels scripts/tts.py)', evidence: `${extra.seconds} s narration, pace ${extra.speed}`, scripts: ran });
    if (s === 'words') markUsed(r, RR, { what: 'word timing', how: 'faster-whisper aligned to the script (project version of scripts/words.py)', evidence: `${Math.round((extra.match || 0) * 100)} % of words matched`, scripts: ran });
    if (s === 'plan') {
      markUsed(r, RR, { what: 'shot plan', how: 'one shot per 2-5 word phrase, no shot over 2 s except the opener, holds creep, flip-kick, faces toward camera, FOV 50 at 7-8 units (SKILL.md rules, references/direction.md)', evidence: `${extra.shots} shots, mean ${extra.meanShotSeconds} s, ${extra.totalFrames} frames` });
      markUsed(r, TOWN, { what: 'directing rules', how: 'places revisited with their own people, film-set trick for props in the camera line (troubleshooting.md), dialogue over the shoulder, readable hero in the first second (camera_and_shots.md, characters_and_faces.md)', evidence: `${(extra.archived || []).length} camera-line objects moved/archived` });
      r.durationSeconds = extra.seconds; r.fps = 30;
    }
    if (s === 'stills') markUsed(r, RR, { what: 'stills and contact sheet', how: 'stills.mjs from the template + sheet (scripts/sheet.sh as py/sheet.py)', evidence: `${extra.stills} stills`, scripts: ran });
    if (s === 'sound') markUsed(r, RR, { what: 'sound mix', how: 'synth SFX + ducked music, -14 LUFS (scripts/mix.py as py/mix_project.py)', evidence: extra.music ? 'user music' : 'no music file', scripts: ran });
    if (s === 'frames') { markUsed(r, RR, { what: '3D render', how: `remotion render --sequence --gl=${extra.gl} (three.js scene, template bloxstash-town)`, evidence: `${extra.frames} frames, ${extra.preset}` }); r.renderCommand = `remotion render src/index.ts BxStory out/frames --sequence --image-format=jpeg --gl=${extra.gl} --props=out/frames/.render-props.json`; }
    if (s === 'encode') markUsed(r, RR, { what: 'encode', how: 'ffmpeg x264 crf 16 + AAC (build.sh fallback path)', evidence: extra.clean });
    if (s === 'captions' && extra.skipped) r.warnings = [...(r.warnings || []).filter((w) => !w.startsWith('captions skipped')), 'captions skipped: the captions skill is not selected'].slice(-30);
    else if (s === 'captions') markUsed(r, CAP, { what: 'captions', how: `.claude/skills/roblox-reels/scripts/captions.py with the captions skill look: centre of capitals at ${p.captions.y * 100} % height, ${p.captions.size * 100} % size, max ${p.captions.maxWords} words, max width ${p.captions.maxWidth}; Shorts safe-zone check; green + ProRes alpha clips`, evidence: `${extra.count || '?'} captions; ${extra.reach || ''}`, scripts: ran });
    if (s === 'qa') { markUsed(r, RR, { what: 'quality check', how: '.claude/skills/roblox-reels/scripts/short_qa.py + length/caption checks', evidence: extra.passed ? 'passed' : 'failed', scripts: ran }); r.qa = { passed: !!extra.passed, warnings: extra.warnings, version: extra.version }; r.exported = extra.download ? { downloadId: extra.download, folder: `video-engine/projects/${job.projectId}/out/final/v${extra.version}` } : null; }
  });
}

// ------------------------------------------------------------------ steps
const STEP_FN = {
  async voice(job, p, dir) {
    if (!fs.existsSync(PY)) throw new Error('Python 3.12 environment missing (video-engine/.venv). Run the setup.');
    fs.writeFileSync(path.join(dir, 'story', 'script.txt'), scriptLines(p).join('\n') + '\n');
    const vdir = path.join(dir, 'story', 'voice');
    if (fs.existsSync(path.join(vdir, 'voice.wav'))) fs.renameSync(vdir, path.join(dir, 'story', `voice.v${Date.now()}`)); // keep earlier voices
    fs.mkdirSync(vdir, { recursive: true });
    const lines = scriptLines(p);
    const twist = lines.findIndex((l, i) => i >= Math.floor(lines.length * 0.6) && /\b(never|actually|truth|turns out|was never|realized|all along)\b/i.test(l));
    const speak = async (speed) => {
    if (p.voice.engine === 'elevenlabs') {
      // online: the project owner's own ElevenLabs key (or the owner-shared one), never the server's key for everyone
      const key = process.env.BLOXSTASH_CLOUD === '1' ? getSecret('elevenlabs', p.ownerId || null) : envKey('ELEVENLABS_API_KEY');
      if (!key) throw new Error('ElevenLabs is not configured on the server (ELEVENLABS_API_KEY in .env.local). No other voice was substituted.');
      const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(p.voice.voice)}`, { method: 'POST', headers: { 'xi-api-key': key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' }, body: JSON.stringify({ text: lines.join('\n'), model_id: 'eleven_multilingual_v2' }) });
      if (!res.ok) throw new Error(`ElevenLabs ${res.status}: ${(await res.text()).slice(0, 300)}`);
      fs.writeFileSync(path.join(vdir, 'voice.mp3'), Buffer.from(await res.arrayBuffer()));
      await exec(job, 'ffmpeg', ['-y', '-v', 'error', '-i', path.join(vdir, 'voice.mp3'), path.join(vdir, 'voice.wav')]);
    } else {
      await exec(job, PY, [path.join(PYDIR, 'tts_project.py'), p.voice.voice || 'am_puck', String(speed), path.join(vdir, 'voice.wav'), '--long-gaps', twist > 0 ? String(twist - 1) : '', '--script', path.join(dir, 'story', 'script.txt')], { cwd: dir });
    }
    // same trim as build.sh: shorten long silences, 48 kHz
    await exec(job, 'ffmpeg', ['-y', '-v', 'error', '-i', path.join(vdir, 'voice.wav'), '-af', 'silenceremove=stop_periods=-1:stop_duration=0.28:stop_threshold=-45dB:stop_silence=0.22', '-ar', '48000', path.join(vdir, 'voice_t.wav')]);
    return ffprobeDuration(path.join(vdir, 'voice_t.wav'));
    };
    // Global length rule (50-60 s): measure the real narration, never estimate from words.
    const words = lines.join(' ').split(/\s+/).length;
    const target = clampTarget(p.targetSeconds);
    let speed = Number(p.voice.speed) || 1.3;
    let seconds = await speak(speed);
    let video = framesFor(seconds) / DURATION.fps;
    log(job, `measured narration ${seconds.toFixed(2)} s -> video ${video.toFixed(2)} s (rule ${DURATION.min}-${DURATION.max} s, target ${target} s)`);
    // A small miss is corrected with a natural Kokoro pace (1.15-1.42, at most 6 % from the chosen pace), aiming just
    // inside the range; never by padding silence. Measured on this engine: length ~ pace^-3 (pauses are trimmed too),
    // so the step is the cube root of the needed ratio.
    const base = speed;
    for (let tries = 0; tries < 2 && !checkSeconds(video).ok && p.voice.engine !== 'elevenlabs'; tries++) {
      const want = video < DURATION.min ? DURATION.min + 1.5 : DURATION.max - 1.5;
      const next = +(speed * Math.pow(seconds / Math.max(1, want - DURATION.tail), 1 / 3)).toFixed(3);
      if (next < 1.15 || next > 1.42 || Math.abs(next / base - 1) > 0.06) { log(job, `length correction needs pace ${next} (outside the natural range): the story itself must change`); break; }
      log(job, `length correction: voice pace ${speed} -> ${next}`);
      speed = next; seconds = await speak(speed); video = framesFor(seconds) / DURATION.fps;
      log(job, `re-measured narration ${seconds.toFixed(2)} s -> video ${video.toFixed(2)} s`);
    }
    const fresh = getProject(job.projectId);
    const advice = fitAdvice({ videoSeconds: video, words, target });
    fresh.durationCheck = { at: now(), state: checkSeconds(video).ok ? 'pass' : 'fail', seconds: +video.toFixed(2), voiceSeconds: +seconds.toFixed(2), target, words, speed, ...advice };
    saveProject(fresh);
    if (!checkSeconds(video).ok) {
      throw new DurationError(`Story length ${video.toFixed(1)} s is outside the ${DURATION.min}-${DURATION.max} s rule (narration measured, not estimated). ${advice.direction === 'expand' ? `Expand the story by about ${advice.wordsDelta} words` : `Shorten the story by about ${-advice.wordsDelta} words`} (about ${advice.wordsTarget} words at ${advice.wps} words/s), then approve it and generate again. Use "Fit length" to have your AI provider rewrite it.`, fresh.durationCheck);
    }
    return { seconds: +seconds.toFixed(2), video: +video.toFixed(2), target, engine: p.voice.engine, voice: p.voice.voice, speed, words, wps: +(words / seconds).toFixed(2) };
  },
  async words(job, p, dir) {
    const lib = library();
    const names = p.castIds.map((id) => lib.characters.find((c) => c.id === id)?.name).filter(Boolean);
    const w = lib.worlds.find((x) => x.id === p.worldId);
    const prompt = [...names, ...(w?.locations || [])].join(', ') + '.';
    const r = await exec(job, PY, [path.join(PYDIR, 'words_project.py'), '--prompt', prompt], { cwd: dir });
    const res = JSON.parse(r.out.trim().split('\n').pop());
    if (res.match < 0.8) throw new Error(`Only ${Math.round(res.match * 100)} % of the script's words were recognised in the voice: regenerate the voice or edit the script.`);
    return { words: res.words, match: res.match };
  },
  async plan(job, p, dir) {
    const lib = library();
    const words = readJSON(path.join(dir, 'story', 'voice', 'words.json'), null);
    const seconds = ffprobeDuration(path.join(dir, 'story', 'voice', 'voice_t.wav'));
    const cast = p.castIds.map((id) => lib.characters.find((c) => c.id === id)).filter(Boolean);
    const problems = checkCast(p.castIds, lib);
    if (problems.length) throw new Error(`Cast not allowed: ${problems.join('; ')}.`);
    // background people: saved once in the library with their own IDs and looks, reused by every later video
    const bg = ensureBackgrounds(lib, 12);
    if (bg.changed) saveLibrary({ ...lib, characters: lib.characters });
    const { world, environmentPlan } = resolveWorld(p, lib, p.script);
    if (environmentPlan) writeJSON(path.join(dir, 'story', 'environment-plan.json'), environmentPlan);
    const pre = PRESETS[p.output.preset];
    syncEngine(dir); // keep the project's engine code in step with the template (per-video data lives only in plan.json)
    if (!checkSeconds(framesFor(seconds) / DURATION.fps).ok) throw new Error(`Narration gives ${(framesFor(seconds) / DURATION.fps).toFixed(2)} s, outside ${DURATION.min}-${DURATION.max} s: regenerate the voice.`);
    const planned = planVideo({ title: p.title, lines: scriptLines(p), words, cast, world, backgrounds: bg.list, fps: p.output.fps, width: 1080, height: 1920, voiceSeconds: seconds, library: lib.characters, style: cleanStyle(p.style || savedStyle()), charStyle: characterStyle() });
    const { plan, applied } = applyEdits(planned.plan, p.edits), report = planned.report;
    if (applied.length) { report.edits = applied; log(job, `your edits applied: ${applied.join('; ')}`); }
    log(job, `style: ${JSON.stringify(plan.style)}`);
    writeJSON(path.join(dir, 'src', 'bx', 'plan.json'), plan);
    log(job, `plan: ${report.shots} shots, mean ${report.meanShotSeconds}s, ${report.totalFrames} frames (${pre.w}x${pre.h} output)`);
    return report;
  },
  async stills(job, p, dir) {
    const plan = readJSON(path.join(dir, 'src', 'bx', 'plan.json'), null);
    const picks = new Set([0, 12]);
    plan.shots.forEach((s, i) => { const b = i + 1 < plan.shots.length ? plan.shots[i + 1].a : plan.totalFrames; picks.add(Math.min(plan.totalFrames - 1, s.a + Math.min(10, Math.floor((b - s.a) / 2)))); });
    picks.add(plan.totalFrames - 1);
    // cover the WHOLE video: every shot when it fits, otherwise an even sample (the old cap kept only the first 40)
    const all = [...picks].sort((a, b) => a - b);
    const MAX = 64;
    const frames = all.length <= MAX ? all : Array.from({ length: MAX }, (_, i) => all[Math.round((i * (all.length - 1)) / (MAX - 1))]);
    const sdir = path.join(dir, 'out', 'stills');
    fs.rmSync(sdir, { recursive: true, force: true }); fs.mkdirSync(sdir, { recursive: true });
    await exec(job, process.execPath, ['stills.mjs', 'out/stills/s_', frames.join(','), '0.5', p.output.gl || DEFAULT_GL], { cwd: dir, onLine: (l) => { const m = l.match(/stills (\d+)\/(\d+)/); if (m) { job.frames = { done: +m[1], total: +m[2], kind: 'stills' }; } } });
    await exec(job, PY, [path.join(PYDIR, 'sheet.py'), path.join(dir, 'out', 'stills', 'sheet.jpg'), path.join(sdir, 's_*.jpg')]);
    const fresh = getProject(job.projectId);
    if (fresh.stages?.stills_approved?.state === 'done') { fresh.stages.stills_approved = { state: 'pending', at: now(), note: 'new stills need approval' }; saveProject(fresh); }
    return { stills: frames.length, sheet: 'out/stills/sheet.jpg' };
  },
  async sound(job, p, dir) {
    const plan = readJSON(path.join(dir, 'src', 'bx', 'plan.json'), null);
    const videoSec = plan.totalFrames / plan.fps;
    const mu = p.music ? cleanMusic(p.music, p.music) : null; // projects made before the music choice: legacy file only
    const used = mu ? mu.enabled : !!p.audio.musicFile;
    const args = [path.join(PYDIR, 'mix_project.py'), '--voice-gain', String(p.audio.voiceGain), '--music-gain', String(mu ? mu.volume : p.audio.musicGain), '--sfx-gain', String(p.audio.sfxGain), '--fade', String(mu ? mu.fadeOut : p.audio.fade), '--fade-in', String(mu ? mu.fadeIn : 0), '--short', mu ? mu.short : 'loop'];
    let info = null;
    fs.rmSync(path.join(dir, 'audio', 'music.wav'), { force: true });
    if (mu?.enabled) {
      const prof = musicProfile(), src = musicFilePath();
      if (!src) throw new Error('Background music is set to YES, but no authorized audio file is uploaded for the Reference Track. Upload it in Video Maker > Audio, or choose NO. Nothing else is substituted.');
      // from the chosen start; never longer than the video (the mixer cuts at the exact last sample)
      await exec(job, 'ffmpeg', ['-y', '-v', 'error', '-ss', String(mu.start), '-i', src, '-t', (videoSec + 1).toFixed(3), '-ac', '2', '-ar', '48000', path.join(dir, 'audio', 'music.wav')]);
      const avail = Math.max(0, (prof.duration || 0) - mu.start);
      if (avail < videoSec - 0.02 && mu.short === 'ask') throw new Error(`The song is shorter than this video: ${avail.toFixed(2)} s from the chosen start, the video is ${videoSec.toFixed(2)} s. Choose in Video Maker > Audio: loop the song, leave the rest without music, or pick an earlier start. The video length is never changed to fit the song.`);
      args.push('--music', path.join(dir, 'audio', 'music.wav'));
      info = { enabled: true, title: prof.title, artist: prof.artist || null, source: prof.source, license: prof.license || null, file: prof.file, trackSeconds: prof.duration, start: mu.start, end: +Math.min(mu.start + videoSec, prof.duration || 0).toFixed(3), usedSeconds: +Math.min(videoSec, avail).toFixed(3), videoSeconds: +videoSec.toFixed(3), volume: mu.volume, fadeIn: mu.fadeIn, fadeOut: mu.fadeOut, short: avail < videoSec ? mu.short : 'not needed', ducking: '-7 dB bed, -13 dB under the voice', at: now() };
    } else if (!mu && p.audio.musicFile) {
      const m = path.join(dir, 'audio', path.basename(p.audio.musicFile));
      if (!fs.existsSync(m)) throw new Error('The music file is missing from the project audio folder.');
      await exec(job, 'ffmpeg', ['-y', '-v', 'error', '-i', m, '-ac', '2', '-ar', '48000', path.join(dir, 'audio', 'music.wav')]);
      args.push('--music', path.join(dir, 'audio', 'music.wav'));
      info = { enabled: true, legacy: true, file: p.audio.musicFile, short: 'loop', at: now() };
    }
    await exec(job, PY, args, { cwd: dir });
    const master = (i, o) => exec(job, 'ffmpeg', ['-y', '-v', 'error', '-i', path.join(dir, 'audio', i), '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11', '-ar', '48000', path.join(dir, 'audio', o)]); // loudness + true-peak limit
    await master('mix_raw.wav', 'mix.wav');
    if (used) await master('mix_nomusic_raw.wav', 'mix_nomusic.wav'); else fs.rmSync(path.join(dir, 'audio', 'mix_nomusic.wav'), { force: true });
    writeJSON(path.join(dir, 'audio', 'music-used.json'), info || { enabled: false, at: now() });
    return { mix: 'audio/mix.wav', music: info ? `${info.title || info.file} (${info.short})` : null };
  },
  async frames(job, p, dir) {
    const plan = readJSON(path.join(dir, 'src', 'bx', 'plan.json'), null);
    const pre = PRESETS[p.output.preset];
    const fdir = path.join(dir, 'out', 'frames');
    const marker = path.join(fdir, '.render.json');
    const prev = readJSON(marker, null);
    const planStamp = fs.statSync(path.join(dir, 'src', 'bx', 'plan.json')).mtimeMs;
    // frames are reused only for the same plan, preset AND renderer code (a renderer fix never keeps stale frames)
    const codeStamp = crypto.createHash('sha1').update(fs.readdirSync(path.join(dir, 'src', 'bx')).filter((f) => /\.(ts|tsx)$/.test(f)).sort().map((f) => fs.readFileSync(path.join(dir, 'src', 'bx', f))).join('\n')).digest('hex');
    if (!prev || prev.preset !== p.output.preset || prev.plan !== planStamp || prev.code !== codeStamp) { fs.rmSync(fdir, { recursive: true, force: true }); fs.mkdirSync(fdir, { recursive: true }); }
    writeJSON(marker, { preset: p.output.preset, plan: planStamp, code: codeStamp });
    const have = frameFiles(fdir);
    let start = 0;
    while (have.includes(start)) start++;
    if (start >= plan.totalFrames) return { frames: plan.totalFrames, reused: true };
    const t0 = Date.now();
    const gl = p.output.gl || DEFAULT_GL;
    job.frames = { done: start, total: plan.totalFrames, kind: 'frames' };
    const renderPlan = path.join(dir, 'out', 'frames', '.render-props.json');
    fs.writeFileSync(renderPlan, JSON.stringify({ plan: { ...plan, width: pre.comp[0], height: pre.comp[1] } }));
    await exec(job, process.execPath, [REMOTION, 'render', 'src/index.ts', 'BxStory', 'out/frames', '--sequence', '--image-format=jpeg', '--jpeg-quality=95', `--scale=${pre.scale}`, `--gl=${gl}`, '--concurrency=4', '--timeout=240000', `--props=${renderPlan}`, `--frames=${start}-${plan.totalFrames - 1}`],
      { cwd: dir, onLine: (l) => { const m = l.match(/Rendered (\d+)\/(\d+)/); if (m) job.frames = { done: start + Number(m[1]), total: plan.totalFrames, kind: 'frames' }; } });
    const n = frameFiles(fdir).length;
    if (n < plan.totalFrames) throw new Error(`Only ${n} of ${plan.totalFrames} frames were written.`);
    return { frames: n, seconds: Math.round((Date.now() - t0) / 1000), secPerFrame: +((Date.now() - t0) / 1000 / Math.max(1, plan.totalFrames - start)).toFixed(3), gl, preset: p.output.preset };
  },
  async encode(job, p, dir) {
    const plan = readJSON(path.join(dir, 'src', 'bx', 'plan.json'), null);
    const fdir = path.join(dir, 'out', 'frames');
    const pad = String(Math.max(...frameFiles(fdir))).length;
    const v = (p.versions?.length || 0) + 1;
    const vdir = path.join(dir, 'out', 'final', `v${v}`);
    fs.mkdirSync(vdir, { recursive: true });
    const pre = PRESETS[p.output.preset];
    await exec(job, 'ffmpeg', ['-y', '-v', 'error', '-framerate', String(plan.fps), '-i', path.join(fdir, `element-%0${Math.max(pad, 1)}d.jpeg`), '-i', path.join(dir, 'audio', 'mix.wav'),
      ...(pre.encodeScale ? ['-vf', `scale=${pre.w}:${pre.h}:flags=lanczos`] : []),
      '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'libx264', '-crf', '16', '-preset', 'slow', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '256k', '-t', (plan.totalFrames / plan.fps).toFixed(3), '-movflags', '+faststart', path.join(vdir, 'clean.mp4')]);
    const fresh = getProject(job.projectId);
    fresh.pendingVersion = v; saveProject(fresh);
    return { version: v, clean: `out/final/v${v}/clean.mp4` };
  },
  async captions(job, p, dir) {
    const plan = readJSON(path.join(dir, 'src', 'bx', 'plan.json'), null);
    const v = getProject(job.projectId).pendingVersion;
    const vdir = path.join(dir, 'out', 'final', `v${v}`);
    if (!wantsCaptions(p)) {
      // the captions skill is not selected: no captions are made; the final MP4 is the clean render (same file slot)
      fs.copyFileSync(path.join(vdir, 'clean.mp4'), path.join(vdir, 'captioned.mp4'));
      for (const f of ['captions.json', 'captions_green.mp4', 'captions_alpha.mov']) fs.rmSync(path.join(vdir, f), { force: true });
      log(job, 'captions skipped: the captions skill is not selected for this project (final MP4 has no captions)');
      return { skipped: true, burned: false, captioned: `out/final/v${v}/captioned.mp4` };
    }
    const pre = PRESETS[p.output.preset];
    const cdir = path.join(dir, 'out', 'captions');
    fs.mkdirSync(cdir, { recursive: true });
    const c = p.captions;
    const args = [path.join(PYDIR, 'captions_project.py'), path.join(dir, 'story', 'voice', 'words.json'), cdir, '--w', String(pre.w), '--h', String(pre.h), '--fps', String(plan.fps), '--frames', String(plan.totalFrames),
      '--max-width', String(c.maxWidth), '--max-words', String(c.maxWords), '--y', String(c.y), '--size', String(c.size), '--case', c.case === 'lower' ? 'lower' : 'upper', '--font', FONT];
    if (c.keys) args.push('--keys', c.keys);
    const r = await exec(job, PY, args, { cwd: dir });
    const warnings = r.out.split('\n').filter((l) => l.startsWith('WARNING'));
    if (warnings.length) throw new Error(`${warnings.length} caption(s) outside the Shorts safe zone (${warnings[0].slice(0, 120)}). Lower the caption max width.`);
    await exec(job, 'ffmpeg', ['-y', '-v', 'error', '-i', path.join(vdir, 'clean.mp4'), '-i', path.join(cdir, 'captions_alpha.mov'), '-filter_complex', '[0:v][1:v]overlay=format=auto', '-map', '0:a:0',
      '-c:v', 'libx264', '-crf', '16', '-preset', 'slow', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', path.join(vdir, 'captioned.mp4')]);
    for (const f of ['captions.json', 'captions_green.mp4', 'captions_alpha.mov']) fs.copyFileSync(path.join(cdir, f), path.join(vdir, f));
    const reach = (r.out.match(/reach: .*/) || [''])[0];
    return { captioned: `out/final/v${v}/captioned.mp4`, reach, count: (r.out.match(/wrote .* (\d+) captions/) || [])[1] };
  },
  async qa(job, p, dir) {
    const plan = readJSON(path.join(dir, 'src', 'bx', 'plan.json'), null);
    const v = getProject(job.projectId).pendingVersion;
    const vdir = path.join(dir, 'out', 'final', `v${v}`);
    const qdir = path.join(dir, 'out', 'qa', `v${v}`);
    fs.mkdirSync(qdir, { recursive: true });
    const shots = plan.shots.map((s, i) => ({ id: i + 1, a: s.a, b: i + 1 < plan.shots.length ? plan.shots[i + 1].a : plan.totalFrames }));
    const meta = { shots, ...(plan.flash != null ? { flash: [plan.flash, plan.flash + 4] } : {}) };
    writeJSON(path.join(qdir, 'shots.json'), meta);
    const r = await exec(job, PY, [path.join(SKILL, 'short_qa.py'), path.join(vdir, 'captioned.mp4'), qdir, path.join(qdir, 'shots.json')]);
    const report = r.out;
    const pre = PRESETS[p.output.preset];
    const checks = [];
    const add = (area, name, ok, value, severe = true) => checks.push({ area, name, status: ok ? 'pass' : severe ? 'fail' : 'warn', value });
    const spec = report.match(/SPECS (\d+)x(\d+) ([\d/]+) fps, (\d+) frames, ([\d.]+) s; audio: (.*)/);
    add('output', 'Resolution', spec && +spec[1] === pre.w && +spec[2] === pre.h, spec ? `${spec[1]}x${spec[2]}` : 'unknown');
    add('output', 'FPS', spec && spec[3] === `${plan.fps}/1`, spec?.[3]);
    add('output', 'Duration', spec && Math.abs(+spec[5] - plan.totalFrames / plan.fps) < 0.1, spec ? `${spec[5]} s of ${(plan.totalFrames / plan.fps).toFixed(2)} s` : '');
    add('output', `Length ${DURATION.min}-${DURATION.max} s`, spec && checkSeconds(+spec[5]).ok, spec ? `${spec[5]} s` : 'unknown');
    add('output', 'Frames', spec && Math.abs(+spec[4] - plan.totalFrames) <= 1, spec ? `${spec[4]} of ${plan.totalFrames}` : '');
    add('audio', 'Narration audio present', spec && /aac/.test(spec[6]), spec?.[6]);
    const lufs = Number((report.match(/I:\s+(-?[\d.]+) LUFS/) || [])[1]);
    add('audio', 'Loudness about -14 LUFS', Number.isFinite(lufs) && lufs > -17 && lufs < -11, `${lufs} LUFS`, false);
    const sil = (report.match(/SILENCES (.*)/) || [])[1] || '';
    add('audio', 'No unexpected silence', sil === 'none' || !/silence_duration: ([1-9]\d*\.\d|[2-9]\.)/.test(sil), sil.slice(0, 160), false);
    const fr = report.match(/FRAMES \d+; black \[(.*?)\]; unplanned white \[(.*?)\]; frozen spans >=12f \[(.*?)\]/);
    add('visual', 'Black frames', fr && !fr[1].trim(), fr?.[1] || 'none');
    add('visual', 'Unplanned white frames', fr && !fr[2].trim(), fr?.[2] || 'none');
    add('visual', 'Frozen spans (>= 12 frames)', fr && !fr[3].trim(), fr?.[3] || 'none', false);
    const pops = (report.match(/POPS .*?: \[(.*?)\]/) || [])[1] || '';
    add('visual', 'Flicker / unplanned pops', !pops.trim(), pops || 'none', false);
    // black outlines: the render used the locked no-outline renderer (style + the project's renderer code)
    const kitSrc = (() => { try { return fs.readFileSync(path.join(dir, 'src', 'bx', 'kit.ts'), 'utf8'); } catch { return ''; } })();
    const noOutline = plan.style?.outline === 0 && plan.style?.material === 'polished' && /characterOutlines: false/.test(kitSrc) && /export const ink = \(m: THREE\.Mesh[^)]*\) => m;/.test(kitSrc);
    add('visual', 'No black character outlines', noOutline, noOutline ? 'locked no-outline renderer (outline 0, polished materials)' : `outline ${plan.style?.outline}, material ${plan.style?.material}, renderer ${/characterOutlines: false/.test(kitSrc) ? 'locked' : 'OLD COPY'}`);
    const capt = p.stages?.captions;
    if (wantsCaptions(p)) {
    add('captions', 'Safe zone', !!capt && capt.state !== 'failed', capt?.reach || '');
    const words = readJSON(path.join(dir, 'story', 'voice', 'words.json'), []);
    const caps = readJSON(path.join(vdir, 'captions.json'), []);
    const capWords = caps.flatMap((c) => c.text.split(/\s+/)).map((w) => w.replace(/[^A-Za-z0-9']/g, '').toLowerCase());
    const spoken = words.map((w) => w.w.replace(/[^A-Za-z0-9']/g, '').toLowerCase());
    add('captions', 'Every spoken word captioned once, in order', capWords.join(' ') === spoken.join(' '), `${capWords.length} caption words, ${spoken.length} spoken`);
    add('captions', 'Captions timed to the voice', caps.every((c, i) => !i || c.in >= caps[i - 1].in) && caps.length > 0, `${caps.length} captions`);
    } else add('captions', 'Captions', true, 'not made: the captions skill is not selected for this project', false);
    const fails = checks.filter((c) => c.status === 'fail');
    const qa = { version: v, at: now(), passed: fails.length === 0, checks, report: report.slice(0, 8000), sheets: fs.readdirSync(qdir).filter((f) => f.startsWith('sheet_')).map((f) => `out/qa/v${v}/${f}`) };
    writeJSON(path.join(vdir, 'qa.json'), qa);
    fs.writeFileSync(path.join(vdir, 'qa-report.md'), report);
    const fresh = getProject(job.projectId);
    fresh.versions = [...(fresh.versions || []), { v, at: now(), preset: p.output.preset, passed: qa.passed, captioned: `out/final/v${v}/captioned.mp4`, captionsBurned: wantsCaptions(p), skills: projectSkills(p), clean: `out/final/v${v}/clean.mp4`, seconds: +(plan.totalFrames / plan.fps).toFixed(2) }];
    fresh.status = qa.passed ? 'rendered' : 'qa-failed';
    delete fresh.pendingVersion;
    saveProject(fresh);
    if (!qa.passed) throw new Error(`QA failed: ${fails.map((f) => f.name).join(', ')}. The video is kept as v${v} but not marked complete.`);
    const entry = registerVersion(job.projectId, v); // verifies file, format, resolution, duration, full decode, QA
    if (process.env.BLOXSTASH_CLOUD === '1') { fs.rmSync(path.join(dir, 'out', 'frames'), { recursive: true, force: true }); log(job, 'online: deleted the frame sequence (final MP4, stills and reports are kept)'); }
    log(job, `registered in Download library: ${entry.id} (${entry.width}x${entry.height}, ${entry.duration}s, ${entry.size} bytes)`);
    // music record + the same video without background music (video stream copied, so frames are identical)
    try {
      const mi = readJSON(path.join(dir, 'audio', 'music-used.json'), { enabled: false });
      writeJSON(path.join(vdir, 'music.json'), { ...mi, version: v });
      if (mi.enabled && fs.existsSync(path.join(dir, 'audio', 'mix_nomusic.wav'))) {
        await exec(job, 'ffmpeg', ['-y', '-v', 'error', '-i', path.join(vdir, 'captioned.mp4'), '-i', path.join(dir, 'audio', 'mix_nomusic.wav'), '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k', '-t', (plan.totalFrames / plan.fps).toFixed(3), '-movflags', '+faststart', path.join(vdir, 'nomusic.mp4')]);
        log(job, 'made nomusic.mp4 (same captioned video, narration + effects only)');
      }
    } catch (e) { log(job, `music extras failed (video kept): ${e.message}`); }
    // automatic best-moment thumbnail from this video (a failure is reported separately; the video stays completed)
    let thumb = null;
    try {
      const t = await analyzeThumbnail(job.projectId, v, { log: (l) => log(job, l) });
      thumb = { frame: t.selected.frame, time: t.selected.time, shot: t.selected.shotId, score: t.selected.score };
      updateRecord(job.projectId, (r) => { r.thumbnails = [...(r.thumbnails || []).filter((x) => x.version !== v), { version: v, at: now(), script: 'local-worker/py/thumbs.py (scan, grab, compose) + local-worker/thumbnail.js (story scoring)', source: `out/final/v${v}/clean.mp4`, ...thumb }]; });
    } catch (e) {
      log(job, `THUMBNAIL ERROR (video kept and completed): ${e.message}`);
      const fp = getProject(job.projectId); const ver = (fp.versions || []).find((x) => x.v === v); if (ver) { ver.thumbError = e.message; saveProject(fp); }
    }
    return { version: v, passed: true, thumbnail: thumb, fails: 0, warnings: checks.filter((c) => c.status === 'warn').length, download: entry.id };
  },
};

export function envKey(name) {
  if (process.env[name]) return process.env[name];
  if (name === 'ELEVENLABS_API_KEY') { const k = getSecret('elevenlabs'); if (k) return k; } // saved in Connect AI (encrypted)
  for (const f of ['.env.local', '.env']) {
    try {
      for (const line of fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n')) {
        const [k, ...v] = line.trim().split('=');
        if (k === name && v.join('=')) return v.join('=').trim().replace(/^["']|["']$/g, '');
      }
    } catch { /* no file */ }
  }
  return '';
}

// After a worker restart, jobs that were running are marked interrupted (Resume continues; finished frames are reused).
export function recover() {
  for (const d of fs.readdirSync(path.join(ENGINE, 'projects'))) {
    const f = path.join(ENGINE, 'projects', d, 'logs', 'jobs.json');
    const all = readJSON(f, null);
    if (!all) continue;
    let changed = false;
    for (const j of all) if (['running', 'queued'].includes(j.state)) { j.state = 'interrupted'; changed = true; jobs.set(j.id, j); }
    if (changed) writeJSON(f, all);
  }
}

// Queue numbers for the worker health/status endpoints (read from the live job map and the jobs.json files).
/** true while this project has a queued, running or paused job (it must not be moved away then) */
export const projectBusy = (projectId) => [...jobs.values()].some((j) => j.projectId === projectId && ['queued', 'running', 'paused'].includes(j.state));
export function queueStats() {
  const all = new Map();
  for (const d of fs.readdirSync(path.join(ENGINE, 'projects'))) for (const j of readJSON(path.join(ENGINE, 'projects', d, 'logs', 'jobs.json'), [])) all.set(j.id, j);
  for (const [id, j] of jobs) all.set(id, j);
  const n = { running: 0, queued: 0, failed: 0, interrupted: 0, done: 0, cancelled: 0, paused: 0 };
  for (const j of all.values()) if (j.state in n) n[j.state]++;
  return { ...n, active: running ? { id: running.id, projectId: running.projectId, step: running.step } : null, queueLength: queue.length };
}
// graceful stop: the running render's child process is stopped and the job saved as interrupted (Resume reuses frames)
export function checkpointAll() {
  for (const j of jobs.values()) if (['running', 'queued'].includes(j.state)) {
    try { j.child?.kill(); } catch { /* already gone */ }
    j.state = 'interrupted'; persist(j);
  }
}

// The engine's Python, in one place. Every Python step (voice, word timing, sound mix, stills sheet, captions, QA,
// thumbnails, remake, character-from-image) runs video-engine/.venv's interpreter: PY below.
//
// A venv only works while the Python it was made from (pyvenv.cfg "home") is on this disk. When it is not, Windows
// prints "No Python at '...'" and exits 103 (seen 2026-12-10: the 3.12 install existed only in a sandboxed tool's file
// layer, not on the real disk). So the check RUNS the interpreter instead of trusting that the file exists, and a repair
// reinstalls exactly that version with uv's own installer (uv python install), which brings the venv and its packages
// back without recreating anything. Nothing is deleted; nothing is installed when a working interpreter is present.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ENGINE, ROOT, now } from './projects.js';

export const VENV = path.join(ENGINE, '.venv');
export const PY = process.platform === 'win32' ? path.join(VENV, 'Scripts', 'python.exe') : path.join(VENV, 'bin', 'python');
// what the pipeline imports (pip name for each module)
export const NEEDED = { kokoro: 'kokoro', faster_whisper: 'faster-whisper', soundfile: 'soundfile', numpy: 'numpy', scipy: 'scipy', PIL: 'pillow' };
const LOG = path.join(ENGINE, 'logs', 'python.log');
const log = (line) => { try { fs.mkdirSync(path.dirname(LOG), { recursive: true }); fs.appendFileSync(LOG, `${now()} ${line}\n`); } catch { /* logging never breaks a check */ } };
export const pythonLog = () => { try { return fs.readFileSync(LOG, 'utf8').split('\n').slice(-200).join('\n'); } catch { return ''; } };

/** pyvenv.cfg as an object (home = the base interpreter folder, version_info = its version) */
export function venvConfig() {
  try { return Object.fromEntries(fs.readFileSync(path.join(VENV, 'pyvenv.cfg'), 'utf8').split(/\r?\n/).map((l) => l.split('=').map((x) => x.trim())).filter((x) => x.length === 2 && x[0])); } catch { return null; }
}
const run = (cmd, args, timeout = 60000) => spawnSync(cmd, args, { encoding: 'utf8', timeout, windowsHide: true, shell: false, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } });
export function uvVersion() { const r = run('uv', ['--version'], 15000); return r.status === 0 ? r.stdout.trim() : null; }

let cache = null;
/** runs the interpreter for real: version, 64/32-bit, base, and which pipeline packages import */
export function checkPython(force = false) {
  if (cache && !force && Date.now() - cache.t < 60000) return cache.v;
  const cfg = venvConfig();
  const base = cfg?.home ? path.join(cfg.home, process.platform === 'win32' ? 'python.exe' : 'python') : null;
  const out = { at: now(), executable: PY, venv: fs.existsSync(PY) ? VENV : null, venvVersion: cfg?.version_info || null, base, baseExists: base ? fs.existsSync(base) : false, uv: uvVersion(), ok: false };
  if (!fs.existsSync(PY)) Object.assign(out, { kind: 'venv_missing', problem: 'The engine environment video-engine/.venv does not exist.' });
  else {
    const code = `import sys, platform, json, importlib.util as u
print(json.dumps({"version": sys.version.split()[0], "arch": platform.architecture()[0], "base": sys.base_prefix, "packages": {m: bool(u.find_spec(m)) for m in ${JSON.stringify(Object.keys(NEEDED))}}}))`;
    const r = run(PY, ['-c', code], 60000);
    const text = `${r.stdout || ''}${r.stderr || ''}`.trim();
    if (r.status !== 0) {
      const missing = r.status === 103 || /No Python at/i.test(text);
      Object.assign(out, { kind: missing ? 'base_missing' : 'python_failed', exit: r.status, problem: missing ? `The Python this environment was made from is not on this PC's disk (${cfg?.home || 'unknown'}). Repair reinstalls Python ${cfg?.version_info || '3.12'} with uv.` : `Python exited with ${r.status}: ${text.slice(0, 300)}` });
    } else {
      try { Object.assign(out, JSON.parse(text.split(/\r?\n/).pop())); } catch { out.problem = `unexpected answer: ${text.slice(0, 200)}`; }
      const missingPkgs = Object.entries(out.packages || {}).filter(([, v]) => !v).map(([k]) => k);
      out.missingPackages = missingPkgs;
      out.ok = !out.problem && !missingPkgs.length;
      if (missingPkgs.length) Object.assign(out, { kind: 'packages_missing', problem: `Missing in the engine environment: ${missingPkgs.map((m) => NEEDED[m]).join(', ')}.` });
      out.tts = !!out.packages?.kokoro && !!out.packages?.soundfile; out.whisper = !!out.packages?.faster_whisper;
    }
  }
  log(`check: ${out.ok ? `ok ${out.version} ${out.arch}` : `${out.kind}: ${out.problem}`}`);
  cache = { t: Date.now(), v: out };
  return out;
}

/** long-running command with its output in python.log (never through a shell) */
function runLogged(cmd, args, timeout = 30 * 60000) {
  return new Promise((resolve) => {
    log(`$ ${cmd} ${args.join(' ')}`);
    const c = spawn(cmd, args, { windowsHide: true, shell: false, cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    let tail = '';
    const t = setTimeout(() => c.kill(), timeout);
    const on = (d) => { const s = String(d); tail = (tail + s).slice(-4000); for (const l of s.split(/\r?\n/).filter(Boolean)) log(`  ${l.slice(0, 300)}`); };
    c.stdout.on('data', on); c.stderr.on('data', on);
    c.on('error', (e) => { clearTimeout(t); resolve({ code: -1, tail: e.message }); });
    c.on('close', (code) => { clearTimeout(t); log(`  exit ${code}`); resolve({ code, tail }); });
  });
}

let repairing = null;
/** fixes what checkPython found, and only that: reinstall the venv's base Python, or add missing packages */
export function repairPython() {
  if (repairing) return repairing;
  repairing = (async () => {
    const before = checkPython(true);
    if (before.ok) return { changed: false, status: before, note: 'Python already works: nothing was installed.' };
    const uv = before.uv;
    const steps = [];
    if (before.kind === 'base_missing') {
      if (!uv) return { changed: false, status: before, note: 'uv is not installed, so the missing Python cannot be reinstalled automatically. Install uv (https://docs.astral.sh/uv/) or Python 3.12 from python.org, then press Repair again.' };
      const want = before.venvVersion || '3.12';
      const r = await runLogged('uv', ['python', 'install', want]);
      steps.push(`uv python install ${want}: exit ${r.code}`);
      if (r.code !== 0) return { changed: false, status: checkPython(true), steps, note: `uv could not install Python ${want}: ${r.tail.slice(-300)}` };
    } else if (before.kind === 'venv_missing') {
      if (!uv) return { changed: false, status: before, note: 'uv is not installed: install it, then press Repair again (it creates video-engine/.venv with Python 3.12).' };
      const r = await runLogged('uv', ['venv', '--python', '3.12', VENV]); // Kokoro does not install on Python 3.13
      steps.push(`uv venv --python 3.12: exit ${r.code}`);
      if (r.code !== 0) return { changed: false, status: checkPython(true), steps, note: `uv could not create the environment: ${r.tail.slice(-300)}` };
    }
    let now2 = checkPython(true);
    if (now2.kind === 'packages_missing' || before.kind === 'venv_missing') {
      const r = await installMissing(now2.missingPackages?.length ? now2.missingPackages : Object.keys(NEEDED));
      steps.push(...r.steps);
      now2 = checkPython(true);
    }
    return { changed: true, status: now2, steps, note: now2.ok ? `Python ${now2.version} (${now2.arch}) works again.` : now2.problem };
  })().finally(() => { repairing = null; });
  return repairing;
}
/** installs only the named pipeline packages into the engine environment (never globally) */
export async function installMissing(mods) {
  const pkgs = [...new Set(mods.map((m) => NEEDED[m]).filter(Boolean))];
  if (!pkgs.length) return { steps: ['nothing missing'] };
  const uv = uvVersion();
  const r = uv ? await runLogged('uv', ['pip', 'install', '--python', PY, ...pkgs]) : await runLogged(PY, ['-m', 'pip', 'install', ...pkgs]);
  return { steps: [`${uv ? 'uv pip' : 'pip'} install ${pkgs.join(' ')}: exit ${r.code}`] };
}

/** a short real narration (Kokoro) checked with soundfile: the file must exist and last longer than zero */
export async function testVoice() {
  const st = checkPython(true);
  if (!st.ok) return { ok: false, problem: st.problem, status: st };
  const dir = path.join(ENGINE, 'voice-test', 'story', 'voice');
  fs.mkdirSync(dir, { recursive: true });
  const script = path.join(ENGINE, 'voice-test', 'story', 'script.txt');
  fs.writeFileSync(script, 'In this town, everyone gets one block of land.\nMilo wants a tower, and his sister wants a garden.\n');
  const wav = path.join(dir, 'voice.wav');
  fs.rmSync(wav, { force: true });
  const t0 = Date.now();
  const r = await runLogged(PY, [path.join(ROOT, 'local-worker', 'py', 'tts_project.py'), 'am_puck', '1.3', wav, '--script', script], 10 * 60000);
  if (r.code !== 0 || !fs.existsSync(wav)) return { ok: false, problem: `The voice script failed (exit ${r.code}): ${r.tail.slice(-300)}`, status: st };
  const info = run(PY, ['-c', `import soundfile as sf, json; i = sf.info(r"${wav}"); print(json.dumps({"seconds": i.duration, "rate": i.samplerate, "channels": i.channels}))`]);
  let a = null; try { a = JSON.parse(info.stdout.trim().split(/\r?\n/).pop()); } catch { /* reported below */ }
  if (!a || !(a.seconds > 0)) return { ok: false, problem: `The voice file is not readable audio: ${(info.stderr || info.stdout || '').slice(0, 200)}`, status: st };
  log(`voice test ok: ${a.seconds.toFixed(2)} s`);
  return { ok: true, seconds: +a.seconds.toFixed(2), rate: a.rate, channels: a.channels, voice: 'Kokoro am_puck', bytes: fs.statSync(wav).size, ms: Date.now() - t0, file: path.relative(ROOT, wav).split(path.sep).join('/') };
}

/** called before a job's Python steps: a broken interpreter is repaired once, or the job stops with the reason */
export async function requirePython() {
  let st = checkPython();
  if (st.ok) return st;
  if (st.kind === 'base_missing' || st.kind === 'packages_missing') { log(`job needs Python: repairing (${st.kind})`); st = (await repairPython()).status; }
  if (!st.ok) throw new Error(`Python for the video engine is not working: ${st.problem} Open Video Maker > Engine > Python to repair it.`);
  return st;
}

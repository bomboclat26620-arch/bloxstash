// BloxStash local video worker (127.0.0.1 only). The browser reaches it through the Vite dev server, which adds the
// token from video-engine/.worker-token server-side and forwards only same-origin requests. There is no endpoint that
// runs arbitrary commands: only the actions below, each with validated arguments.
//   node local-worker/server.js        (npm run worker)
import { clampTarget, DURATION } from './duration.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { ROOT, ENGINE, PROJECTS, projectDir, projectFile, library, saveLibrary, getProject, saveProject, listProjects, createProject, duplicateProject, readJSON, writeJSON, str, httpErr, now, scriptLines } from './projects.js';
import { skills, setEnabled, install, checkUpdate } from './skill-manager.js';
import { createJob, getJob, jobLog, control, recover, STEPS, PRESETS, envKey, PY } from './pipeline.js';
import { listDownloads, getDownload, deleteDownload, streamZip, downloadSettings, saveDownloadSettings, registerVersion } from './downloads.js';
import { autoPostRoutes, startScheduler } from './autopost/routes.js';
import { CLOUD, userOf, guard, canRead, canWrite, visibleLib, mergeLib } from './access.js';
import { requireSkills, verifyRequiredSkills, engineSettings, saveEngineSettings, readRecord, updateRecord, markLoaded } from './production.js';
import { startStoryWriter, storyStatus, claudeCli, cancelStoryWriter, writerRoutes, recoverWriters } from './story-writer.js';
import { setSecret, deleteSecret, publicProviders, updateMeta, useEnvReader } from './secrets.js';
import { testProvider, ALL_PROVIDERS, TEXT_PROVIDERS, chat } from './ai-providers.js';
import { PRESETS as STYLE_PRESETS, KNOBS, savedStyle, saveStyle, resetStyle, cleanStyle } from './style.js';

const PORT = Number(process.env.WORKER_PORT || 5200);
const TOKEN_FILE = path.join(ENGINE, '.worker-token');
if (!fs.existsSync(TOKEN_FILE)) fs.writeFileSync(TOKEN_FILE, crypto.randomBytes(32).toString('hex'));
const TOKEN = fs.readFileSync(TOKEN_FILE, 'utf8').trim();

const ver = (cmd, args = ['--version']) => { try { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20000, windowsHide: true }); return r.status === 0 ? (r.stdout || r.stderr).trim().split('\n')[0] : null; } catch { return null; } };
let statusCache = null;
function engineStatus(force) {
  if (statusCache && !force && Date.now() - statusCache.t < 30000) return statusCache.v;
  const py = PY;
  const pkgs = fs.existsSync(py) ? JSON.parse(spawnSync(py, ['-c', 'import importlib.util as u, json; print(json.dumps({m: bool(u.find_spec(m)) for m in ["kokoro","faster_whisper","soundfile","numpy","scipy","PIL"]}))'], { encoding: 'utf8' }).stdout || '{}') : {};
  const nodeV = process.versions.node;
  const mods = ['remotion', '@remotion/three', '@remotion/renderer', '@react-three/fiber', 'three', 'react'].map((m) => ({ m, v: readJSON(path.join(ENGINE, 'node_modules', m, 'package.json'), {}).version || null }));
  const chrome = fs.existsSync(path.join(ENGINE, 'node_modules', '.remotion')) || fs.existsSync(path.join(ENGINE, 'node_modules', '@remotion', 'compositor-win32-x64-msvc'));
  const items = [
    { key: 'node', label: 'Node.js 20+', ok: Number(nodeV.split('.')[0]) >= 20, value: `v${nodeV}` },
    { key: 'npm', label: 'Engine npm packages', ok: mods.every((x) => x.v), value: mods.map((x) => `${x.m} ${x.v || 'missing'}`).join(', ') },
    { key: 'python', label: 'Python 3.10+ (engine venv)', ok: fs.existsSync(py), value: fs.existsSync(py) ? ver(py) : 'video-engine/.venv missing' },
    { key: 'pypkgs', label: 'kokoro, faster-whisper, soundfile, numpy, scipy, pillow', ok: Object.values(pkgs).length === 6 && Object.values(pkgs).every(Boolean), value: Object.entries(pkgs).map(([k, v]) => `${k} ${v ? '✓' : '✕'}`).join(', ') || 'not checked' },
    { key: 'ffmpeg', label: 'FFmpeg', ok: !!ver('ffmpeg', ['-version']), value: (ver('ffmpeg', ['-version']) || 'not found').split(' Copyright')[0] },
    { key: 'gl', label: 'Rendering', ok: true, value: 'GPU via ANGLE (--gl=angle, measured 3.6 min for 1260 frames at 1080x1920 on this PC); software GL --gl=swangle as fallback. Speed depends on CPU, GPU, RAM and resolution.' },
    { key: 'elevenlabs', label: 'ElevenLabs (optional, server key)', ok: !!envKey('ELEVENLABS_API_KEY'), value: envKey('ELEVENLABS_API_KEY') ? 'ELEVENLABS_API_KEY set in .env.local' : 'not configured: local Kokoro voice is used' },
    { key: 'chrome', label: 'Remotion headless Chrome', ok: chrome, value: chrome ? 'downloaded' : 'downloads on first render (~131 MB)' },
  ];
  statusCache = { t: Date.now(), v: { checkedAt: now(), items, presets: PRESETS, steps: STEPS, costs: 'Rendering, Kokoro voice, faster-whisper timing, captions and QA run locally and cost nothing per video. ElevenLabs and AI story writing use your own paid accounts when you choose them.' } };
  return statusCache.v;
}

async function body(req, limit = 3e6) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw httpErr(413, 'body too large'); chunks.push(c); }
  return Buffer.concat(chunks);
}
const json = async (req) => { const b = await body(req); return b.length ? JSON.parse(b.toString('utf8')) : {}; };

const routes = [];
const route = (m, re, fn) => routes.push({ m, re, fn });

route('GET', /^\/api\/engine\/status$/, (req, m, q) => engineStatus(q.get('force') === '1'));
route('GET', /^\/api\/skills$/, () => skills());
route('POST', /^\/api\/skills\/install$/, async (req) => { const b = await json(req); return install(b.names?.length ? b.names : undefined, !!b.update); });
route('POST', /^\/api\/skills\/check-update$/, () => checkUpdate());
route('POST', /^\/api\/skills\/([\w-]+)\/(enable|disable)$/, (req, m) => setEnabled(m[1], m[2] === 'enable'));
route('GET', /^\/api\/skills\/([\w-]+)\/doc$/, (req, m) => {
  const dir = path.join(ROOT, '.claude', 'skills', m[1]);
  if (!['roblox-reels', 'roblox-in-this-town', 'captions'].includes(m[1])) throw httpErr(404, 'unknown skill');
  return { text: fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8') };
});
// one reference file of a mandatory skill (allowlisted names only: no path from the browser reaches the disk)
route('GET', /^\/api\/skills\/(roblox-in-this-town|roblox-reels)\/ref\/([a-z_]+)\.md$/, (req, m) => ({ text: fs.readFileSync(path.join(ROOT, '.claude', 'skills', m[1], 'references', m[2] + '.md'), 'utf8') }));
route('GET', /^\/api\/library$/, (req) => { const l = library(); const u = req.user; return { ...l, characters: visibleLib(u, l.characters), worlds: visibleLib(u, l.worlds) }; });
route('PUT', /^\/api\/library$/, async (req) => {
  const b = await json(req), u = req.user, l = library();
  const out = saveLibrary({ ...(Array.isArray(b.characters) ? { characters: mergeLib(u, l.characters, b.characters) } : {}), ...(Array.isArray(b.worlds) ? { worlds: mergeLib(u, l.worlds, b.worlds) } : {}) });
  return { ...out, characters: visibleLib(u, out.characters), worlds: visibleLib(u, out.worlds) };
});

route('GET', /^\/api\/video-projects$/, () => listProjects());
// One production entry point for every page (Create, Video Maker, Remake, Radar, Feed): the roblox-reels engine.
function newProduction(b, user = null) {
  const verify = requireSkills(); // all three skills usable, or a repair message and no project
  const set = engineSettings();
  const np = createProject({ ...b, preset: b.preset || set.defaultResolution });
  np.style = savedStyle(); // the project keeps the look it was made with (Video Maker can re-apply the saved style)
  if (user) { np.ownerId = user.id; np.ownerName = user.name; np.visibility = b.visibility === 'shared' ? 'shared' : 'private'; }
  np.engine = { name: set.videoEngine, storySkill: set.storySkill, captionSkill: set.captionSkill, renderer: set.renderer, studio: false, settingsAt: now() };
  saveProject(np);
  updateRecord(np.id, (r) => { markLoaded(r, verify); r.entryPoint = str(b.source, 40) || 'video-maker'; r.settings = set; });
  return np;
}
route('POST', /^\/api\/video-projects$/, async (req) => newProduction(await json(req), req.user));
route('POST', /^\/api\/engine\/produce$/, async (req) => {
  const b = await json(req);
  const np = newProduction(b, req.user);
  let writer = null, writerError = null;
  if (b.writeStory) { try { writer = await startStoryWriter(np.id, 'generate', b.via || 'auto', req.user?.id || null); } catch (e) { writerError = e.message; } }
  return { project: getProject(np.id), writer, writerError };
});
route('GET', /^\/api\/engine\/settings$/, async () => ({ settings: engineSettings(), skills: verifyRequiredSkills(), claude: claudeCli() }));
route('PUT', /^\/api\/engine\/settings$/, async (req) => engineSettings() && saveEngineSettings(await json(req)));
route('POST', /^\/api\/video-projects\/([\w-]+)\/write-story$/, async (req, m) => { const b = await json(req); getProject(m[1]); return startStoryWriter(m[1], ['generate', 'rewrite', 'fit', 'hook'].includes(b.action) ? b.action : 'generate', ['auto', 'claude-code', ...Object.keys(TEXT_PROVIDERS)].includes(b.via) ? b.via : 'auto', req.user?.id || null); });
route('GET', /^\/api\/video-projects\/([\w-]+)\/write-story$/, async (req, m) => storyStatus(m[1]) || { state: 'none' });
// cancel = stop the running request only; nothing in the project is removed
route('DELETE', /^\/api\/video-projects\/([\w-]+)\/write-story$/, async (req, m) => cancelStoryWriter(m[1]));
// story versions: every version is kept; restoring saves the current script as a version first
route('POST', /^\/api\/video-projects\/([\w-]+)\/versions$/, async (req, m) => {
  const b = await json(req);
  const p = getProject(m[1]);
  if (!p.script) throw httpErr(409, 'There is no script to save yet.');
  p.scriptVersions = [...(p.scriptVersions || []), { n: (p.scriptVersions || []).length + 1, at: now(), script: p.script, source: str(b.label, 60) || 'saved by you' }].slice(-30);
  return saveProject(p);
});
route('POST', /^\/api\/video-projects\/([\w-]+)\/versions\/(\d+)\/restore$/, async (req, m) => {
  const p = getProject(m[1]);
  const v = (p.scriptVersions || [])[Number(m[2])];
  if (!v) throw httpErr(404, 'That version does not exist.');
  if (p.script && p.script !== v.script) p.scriptVersions = [...p.scriptVersions, { n: p.scriptVersions.length + 1, at: now(), script: p.script, source: 'before restoring an earlier version' }].slice(-30);
  p.script = v.script; p.scriptSource = 'restore';
  if (p.stages?.script_approved?.state === 'done') p.stages.script_approved = { state: 'pending', at: now(), note: 'an earlier version was restored' };
  if (p.durationCheck) p.durationCheck = { ...p.durationCheck, state: 'stale' };
  return saveProject(p);
});
// Connect AI, server side: keys are stored encrypted by the worker and never sent back to the browser
// short JSON generation (Auto Post captions) with the first saved Connect AI text provider; key stays here
route('POST', /^\/api\/ai\/generate$/, async (req) => {
  const b = await json(req);
  const ns = req.user?.id || null;
  const prov = publicProviders(ns).providers;
  const id = Object.keys(TEXT_PROVIDERS).find((x) => prov[x]?.saved && prov[x]?.status?.state === 'connected') || Object.keys(TEXT_PROVIDERS).find((x) => prov[x]?.saved);
  if (!id) throw httpErr(409, 'No Connect AI text provider is saved. Add OpenAI, Groq or Gemini in Connect AI.');
  try {
    const text = await chat(id, { system: str(b.system, 2000) + ' Reply with JSON only.', user: str(b.user, 12000), model: prov[id].model || undefined, timeoutMs: 60000, ns });
    return { provider: TEXT_PROVIDERS[id].name, json: JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) };
  } catch (e) { throw httpErr(502, `${TEXT_PROVIDERS[id].name}: ${e.message}`); }
});
route('GET', /^\/api\/ai\/providers$/, async (req) => ({ ...publicProviders(req.user?.id || null), text: TEXT_PROVIDERS, routes: await writerRoutes(req.user?.id || null), canShare: !req.user || req.user.role === 'owner' }));
route('PUT', /^\/api\/ai\/providers\/([\w-]+)$/, async (req, m) => {
  if (!ALL_PROVIDERS.includes(m[1])) throw httpErr(404, 'unknown provider');
  const b = await json(req);
  const meta = {};
  if (b.model) meta.model = str(b.model, 80);
  if ('base' in b) {
    const u = str(b.base, 200).replace(/\/+$/, '');
    if (u && !(['openai', 'groq'].includes(m[1]) && /^https?:\/\/[^\s]+$/.test(u))) throw httpErr(400, 'Endpoint must be an http(s) URL (OpenAI-compatible providers only).');
    meta.base = u || null;
  }
  const ns = req.user?.id || null;
  if (req.user?.role === 'viewer') throw httpErr(403, 'Viewers cannot add AI keys.');
  if ('shared' in b) { if (req.user && req.user.role !== 'owner') throw httpErr(403, 'Only the owner can share a provider.'); meta.shared = !!b.shared; }
  if (b.key) setSecret(m[1], str(b.key, 400), meta, ns);
  else if (Object.keys(meta).length) updateMeta(m[1], { ...meta, ...(('base' in b || b.model) ? { status: { state: 'untested', at: now() } } : {}) }, ns);
  return publicProviders(ns);
});
route('DELETE', /^\/api\/ai\/providers\/([\w-]+)$/, async (req, m) => { deleteSecret(m[1], req.user?.id || null); return publicProviders(req.user?.id || null); });
route('POST', /^\/api\/ai\/providers\/([\w-]+)\/test$/, async (req, m) => { if (!ALL_PROVIDERS.includes(m[1])) throw httpErr(404, 'unknown provider'); const b = await json(req); return testProvider(m[1], b.model ? str(b.model, 80) : undefined, req.user?.id || null); });
route('GET', /^\/api\/video-projects\/([\w-]+)\/production-record$/, async (req, m) => { getProject(m[1]); return readRecord(m[1]); });
route('GET', /^\/api\/video-projects\/([\w-]+)$/, (req, m) => {
  const p = getProject(m[1]);
  const jobsAll = readJSON(path.join(projectDir(p.id), 'logs', 'jobs.json'), []);
  const live = jobsAll[0] ? (() => { try { return getJob(jobsAll[0].id); } catch { return jobsAll[0]; } })() : null;
  const stills = fs.existsSync(path.join(projectDir(p.id), 'out', 'stills')) ? fs.readdirSync(path.join(projectDir(p.id), 'out', 'stills')).filter((f) => f.endsWith('.jpg')).map((f) => `out/stills/${f}`) : [];
  const hasPlan = fs.existsSync(path.join(projectDir(p.id), 'src', 'bx', 'plan.json'));
  return { ...p, job: live, jobs: jobsAll.slice(0, 10), stills, hasPlan, dir: projectDir(p.id) };
});
route('PUT', /^\/api\/video-projects\/([\w-]+)$/, async (req, m) => {
  const b = await json(req);
  const p = getProject(m[1]); // loaded after the body: a story-writer save made meanwhile is not overwritten
  const lib = library();
  for (const k of ['title', 'premise', 'tone', 'ending', 'language']) if (k in b) p[k] = str(b[k], k === 'premise' ? 4000 : 120);
  if (b.format) p.format = b.format === 'In This World' ? 'In This World' : 'In This Town';
  if (b.visibility && req.user && p.ownerId === req.user.id) p.visibility = b.visibility === 'shared' ? 'shared' : 'private';
  if ('targetSeconds' in b) p.targetSeconds = clampTarget(b.targetSeconds);
  if (Array.isArray(b.castIds)) p.castIds = b.castIds.filter((x) => lib.characters.some((c) => c.id === x)).slice(0, 6);
  if (b.worldId && lib.worlds.some((w) => w.id === b.worldId)) p.worldId = b.worldId;
  if (b.voice) p.voice = { engine: b.voice.engine === 'elevenlabs' ? 'elevenlabs' : 'kokoro', voice: str(b.voice.voice, 80) || 'am_puck', speed: Math.max(0.8, Math.min(1.6, Number(b.voice.speed) || 1.3)) };
  if (b.output) p.output = { ...p.output, preset: PRESETS[b.output.preset] ? b.output.preset : p.output.preset, gl: ['angle', 'swangle'].includes(b.output.gl) ? b.output.gl : p.output.gl };
  if (b.captions) p.captions = { maxWords: Math.max(1, Math.min(3, Number(b.captions.maxWords) || 3)), keys: str(b.captions.keys, 200).toUpperCase(), case: b.captions.case === 'lower' ? 'lower' : 'upper', y: Math.max(0.5, Math.min(0.8, Number(b.captions.y) || 0.715)), size: Math.max(0.02, Math.min(0.05, Number(b.captions.size) || 0.032)), maxWidth: Math.max(0.4, Math.min(0.68, Number(b.captions.maxWidth) || 0.64)) };
  const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
  if (b.audio) p.audio = { voiceGain: num(b.audio.voiceGain, 1, 0, 2), musicGain: num(b.audio.musicGain, 0.55, 0, 1.5), sfxGain: num(b.audio.sfxGain, 0.5, 0, 1.5), fade: num(b.audio.fade, 1.3, 0, 5), musicFile: b.audio.removeMusic ? '' : p.audio.musicFile };
  if ('script' in b) {
    const s = str(b.script, 8000).split('\n').map((x) => x.trim()).filter(Boolean).join('\n');
    // optimistic check: an autosave based on an older script must not silently replace a newer one
    if ('scriptBase' in b && b.scriptBase !== p.script && s !== p.script) throw httpErr(409, 'The script changed on the server since you started editing (new version from the story writer or another window). Your text is kept in the editor; save it as a version or reload.');
    if (s !== p.script) {
      // first edit after a generated/restored script: keep that script as a version; further edits update the working draft
      if (p.script && p.scriptSource !== 'edit') p.scriptVersions = [...(p.scriptVersions || []), { n: (p.scriptVersions || []).length + 1, at: now(), script: p.script, source: p.storyMeta?.provider ? `generated (${p.storyMeta.provider})` : 'previous script' }].slice(-30);
      p.script = s; p.scriptSource = 'edit';
      if (p.durationCheck) p.durationCheck = { ...p.durationCheck, state: 'stale', note: 'script changed: the length is measured again when the voice is generated' };
      if (p.stages?.script_approved?.state === 'done') p.stages.script_approved = { state: 'pending', at: now(), note: 'script changed after approval' };
      if (p.stages?.stills_approved?.state === 'done') p.stages.stills_approved = { state: 'pending', at: now(), note: 'script changed' };
    }
    if (b.storyMeta) p.storyMeta = b.storyMeta;
  }
  return saveProject(p);
});
route('POST', /^\/api\/video-projects\/([\w-]+)\/approve$/, async (req, m) => {
  const p = getProject(m[1]);
  const { what } = await json(req);
  if (what === 'script') {
    const lines = scriptLines(p);
    if (!lines.length) throw httpErr(409, 'There is no script to approve.');
    if (lines.some((l) => /\d/.test(l))) throw httpErr(409, 'Write numbers as words in the narration (digits make the voice slow and captions wrong).');
    p.stages = { ...(p.stages || {}), script_approved: { state: 'done', at: now(), by: 'user' } };
    fs.writeFileSync(path.join(projectDir(p.id), 'story', 'script.txt'), lines.join('\n') + '\n');
  } else if (what === 'stills') {
    if (p.stages?.stills?.state !== 'done') throw httpErr(409, 'Generate the still previews first.');
    p.stages.stills_approved = { state: 'done', at: now(), by: 'user' };
  } else throw httpErr(400, 'unknown approval');
  return saveProject(p);
});
route('POST', /^\/api\/video-projects\/([\w-]+)\/duplicate$/, (req, m) => { const c = duplicateProject(m[1]); if (req.user) { c.ownerId = req.user.id; c.ownerName = req.user.name; c.visibility = 'private'; saveProject(c); } return c; });
route('POST', /^\/api\/video-projects\/([\w-]+)\/music$/, async (req, m) => {
  const p = getProject(m[1]);
  const ext = { 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a' }[req.headers['content-type']];
  if (!ext) throw httpErr(400, 'Upload a WAV, MP3 or M4A file you own or have a license for.');
  fs.writeFileSync(path.join(projectDir(p.id), 'audio', 'user-music' + ext), await body(req, 60e6));
  p.audio.musicFile = 'user-music' + ext;
  return saveProject(p);
});
route('GET', /^\/api\/video-projects\/([\w-]+)\/plan$/, (req, m) => readJSON(path.join(projectDir(m[1]), 'src', 'bx', 'plan.json'), null) || (() => { throw httpErr(404, 'no plan yet'); })());
route('GET', /^\/api\/video-projects\/([\w-]+)\/output$/, (req, m) => {
  const p = getProject(m[1]);
  const latest = (p.versions || []).at(-1) || null;
  const v = latest ? path.join(projectDir(p.id), 'out', 'final', `v${latest.v}`) : null;
  return { versions: p.versions || [], latest, qa: v ? readJSON(path.join(v, 'qa.json'), null) : null, folder: v };
});
route('GET', /^\/api\/video-projects\/([\w-]+)\/files\/(.+)$/, (req, m, q, res) => {
  const f = projectFile(m[1], decodeURIComponent(m[2]));
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) throw httpErr(404, 'not found');
  const type = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.json': 'application/json', '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.log': 'text/plain; charset=utf-8' }[path.extname(f).toLowerCase()] || 'application/octet-stream';
  const size = fs.statSync(f).size;
  const r = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  if (r) {
    const s = Number(r[1]), e = r[2] ? Number(r[2]) : size - 1;
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${s}-${e}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': e - s + 1 });
    fs.createReadStream(f, { start: s, end: e }).pipe(res);
  } else { res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' }); fs.createReadStream(f).pipe(res); }
  return undefined;
});
route('POST', /^\/api\/video-projects\/([\w-]+)\/open-folder$/, (req, m) => { const d = projectDir(m[1]); spawnSync('explorer.exe', [d]); return { opened: d }; });

// ------------------------------------------------------------------ Download Center
route('GET', /^\/api\/downloads$/, () => ({ items: listDownloads(listProjects), settings: downloadSettings(), presets: PRESETS }));
route('GET', /^\/api\/downloads\/settings$/, () => downloadSettings());
route('PUT', /^\/api\/downloads\/settings$/, async (req) => saveDownloadSettings(await json(req)));
route('GET', /^\/api\/downloads\/([\w-]+)$/, (req, m) => getDownload(m[1]));
route('DELETE', /^\/api\/downloads\/([\w-]+)$/, (req, m, q) => deleteDownload(m[1], { deleteFiles: q.get('files') === '1' }));
route('GET', /^\/api\/downloads\/([\w-]+)\/zip$/, async (req, m, q, res) => {
  const e = getDownload(m[1]);
  await streamZip(res, e, (q.get('files') || '').split(',').filter(Boolean));
  return undefined;
});
route('GET', /^\/api\/downloads\/([\w-]+)\/file\/(\w+)$/, (req, m, q, res) => {
  const e = getDownload(m[1]);
  const f = e.files[m[2]];
  if (!f) throw httpErr(404, 'That file does not exist for this video.');
  const abs = path.join(projectDir(e.projectId), f.rel);
  const name = `${e.title.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-')}${e.version > 1 ? '-v' + e.version : ''}-${path.basename(f.zipName)}`;
  const type = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.wav': 'audio/wav', '.png': 'image/png', '.json': 'application/json', '.srt': 'application/x-subrip', '.md': 'text/markdown', '.txt': 'text/plain' }[path.extname(abs)] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': fs.statSync(abs).size, 'Content-Disposition': `${q.get('inline') ? 'inline' : 'attachment'}; filename="${name}"` });
  fs.createReadStream(abs).pipe(res);
  return undefined;
});

route('POST', /^\/api\/video-jobs$/, async (req) => {
  const b = await json(req);
  if (!skills().find((s) => s.name === 'roblox-reels')?.enabled) throw httpErr(409, 'The Roblox Reels skill is disabled.');
  const pid = str(b.projectId, 60), u = req.user;
  if (u) {
    const pj = getProject(pid);
    if (!canRead(u, pj)) throw httpErr(404, 'project not found');
    if (!canWrite(u, pj)) throw httpErr(403, 'This project is read-only for you.');
    // fair use of the one shared render server: at most 2 queued or running jobs per person
    const mine = listProjects().filter((p) => p.ownerId === u.id).map((p) => p.id);
    const active = mine.flatMap((id) => readJSON(path.join(projectDir(id), 'logs', 'jobs.json'), []).filter((j) => ['queued', 'running'].includes(j.state)));
    if (active.length >= 2) throw httpErr(429, 'You already have 2 videos in the queue. Wait until one finishes; nothing was lost.');
  }
  return createJob(pid, b.what);
});
route('GET', /^\/api\/video-jobs\/([\w-]+)$/, (req, m) => getJob(m[1]));
route('POST', /^\/api\/video-jobs\/([\w-]+)\/(pause|resume|cancel)$/, (req, m) => control(m[1], m[2]));
route('GET', /^\/api\/video-jobs\/([\w-]+)\/logs$/, (req, m) => ({ log: jobLog(m[1]) }));

recover();
// online: renders that a restart interrupted continue by themselves (finished steps and frames are reused)
if (CLOUD) for (const p of listProjects()) for (const j of readJSON(path.join(projectDir(p.id), 'logs', 'jobs.json'), [])) if (j.state === 'interrupted') { try { control(j.id, 'resume'); console.log('resumed', j.id); } catch (e) { console.log('resume failed', j.id, e.message); } }
useEnvReader(envKey);
recoverWriters(listProjects);
// Earlier renders that passed QA are verified and registered automatically (no manual import).
for (const p of listProjects()) for (const v of p.versions || []) {
  if (!v.passed) continue;
  try { const have = listDownloads(listProjects).some((x) => x.id === `${p.id}--v${v.v}` && x.status === 'completed'); if (!have) console.log('registered', registerVersion(p.id, v.v).id); }
  catch (e) { console.log(e.message); }
}
// visual preset (global saved settings) and per-project style
route('GET', /^\/api\/engine\/style$/, async () => ({ presets: STYLE_PRESETS, knobs: KNOBS, saved: savedStyle() }));
route('PUT', /^\/api\/engine\/style$/, async (req) => {
  const b = await json(req);
  const saved = b.reset ? resetStyle(b.preset) : saveStyle(b.style);
  let project = null;
  if (b.projectId) { const p = getProject(str(b.projectId, 60)); p.style = { ...saved }; if (p.stages?.stills_approved?.state === 'done') p.stages.stills_approved = { state: 'pending', at: now(), note: 'visual style changed: regenerate and approve the stills' }; project = saveProject(p); }
  return { saved, project: project ? { id: project.id, style: project.style } : null };
});
autoPostRoutes(route, { json, httpErr });
startScheduler();
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const send = (code, v) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(v)); };
  try {
    if (![`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(req.headers.host)) return send(421, { error: 'wrong host' });
    if (url.pathname === '/healthz') return send(200, { ok: true });
    const tok = String(req.headers['x-worker-token'] || '');
    if (tok.length !== TOKEN.length || !crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(TOKEN))) return send(401, { error: 'unauthorized' });
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    req.user = userOf(req); // set only by the cloud front server, which alone holds the worker token
    const filter = guard(req.user, method, url.pathname, (jobId) => getJob(jobId).projectId);
    for (const r of routes) {
      const m = r.m === method && r.re.exec(url.pathname);
      if (m) { let out = await r.fn(req, m, url.searchParams, res); if (filter && Array.isArray(out)) out = filter(out); else if (filter && Array.isArray(out?.items)) out = { ...out, items: filter(out.items) }; /* lists come as arrays or { items } */ if (out !== undefined) send(200, out); return undefined; }
    }
    return send(404, { error: 'no such action' });
  } catch (e) {
    return send(Number.isInteger(e.code) ? e.code : 500, { error: e.message || String(e) });
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(`BloxStash video worker on http://127.0.0.1:${PORT}`));

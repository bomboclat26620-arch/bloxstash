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
import * as pskills from './skill-select.js';
import { createJob, getJob, jobLog, control, recover, STEPS, PRESETS, envKey, PY, queueStats, checkpointAll, projectBusy } from './pipeline.js';
import { listDownloads, getDownload, deleteDownload, streamZip, downloadSettings, saveDownloadSettings, registerVersion } from './downloads.js';
import { autoPostRoutes, startScheduler } from './autopost/routes.js';
import * as thumbs from './thumbnail.js';
import { musicProfile, saveMusicMeta, saveMusicFile, deleteMusicFile, musicFilePath, cleanMusic, MUSIC_DEFAULT, musicRule } from './music.js';
import { CLOUD, userOf, guard, canRead, canWrite, visibleLib, mergeLib } from './access.js';
import { requireSkills, verifyRequiredSkills, engineSettings, saveEngineSettings, readRecord, updateRecord, markLoaded } from './production.js';
import { startStoryWriter, storyStatus, claudeCli, cancelStoryWriter, writerRoutes, recoverWriters } from './story-writer.js';
import { setSecret, deleteSecret, publicProviders, updateMeta, useEnvReader } from './secrets.js';
import { GET_KEY } from './data-apis.js';
import { checkPython, repairPython, installMissing, testVoice, pythonLog } from './python.js';
import { generate as routedGenerate, routerView, saveRouterPrefs, clearHealth } from './ai-router.js';
import { gatewayConfig, saveGateway, testGateway, listGatewayModels, deleteGatewayKey, removeGateway } from './gateway.js';
import { testProvider, ALL_PROVIDERS, TEXT_PROVIDERS, OPENAI_COMPATIBLE, chat, chatFull, listModels, DEFAULT_DAILY_LIMIT } from './ai-providers.js';
import { PRESETS as STYLE_PRESETS, KNOBS, savedStyle, saveStyle, resetStyle, cleanStyle } from './style.js';
import * as radar from './radar.js';
import * as sched from './schedule.js';
import { homeFeed } from './home.js';
import * as remake from './remake.js';
import * as hub from './skill-hub.js';
import * as skillFactory from './skill-factory.js';
import * as chargen from './chargen.js';
import * as fullvideo from './fullvideo.js';
import { cleanEdits, buildEditorData } from './editor.js';
import { radarBrief } from './radar-brief.js';

const PORT = Number(process.env.WORKER_PORT || 5200);
const TOKEN_FILE = path.join(ENGINE, '.worker-token');
if (!fs.existsSync(TOKEN_FILE)) fs.writeFileSync(TOKEN_FILE, crypto.randomBytes(32).toString('hex'));
const TOKEN = fs.readFileSync(TOKEN_FILE, 'utf8').trim();

const ver = (cmd, args = ['--version']) => { try { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20000, windowsHide: true }); return r.status === 0 ? (r.stdout || r.stderr).trim().split('\n')[0] : null; } catch { return null; } };
let statusCache = null;
function engineStatus(force) {
  if (statusCache && !force && Date.now() - statusCache.t < 30000) return statusCache.v;
  const py = PY;
  const pyst = checkPython(); // runs the interpreter (a file that exists is not enough)
  const pkgs = pyst.packages || {};
  const nodeV = process.versions.node;
  const mods = ['remotion', '@remotion/three', '@remotion/renderer', '@react-three/fiber', 'three', 'react'].map((m) => ({ m, v: readJSON(path.join(ENGINE, 'node_modules', m, 'package.json'), {}).version || null }));
  const chrome = fs.existsSync(path.join(ENGINE, 'node_modules', '.remotion')) || fs.existsSync(path.join(ENGINE, 'node_modules', '@remotion', 'compositor-win32-x64-msvc'));
  const items = [
    { key: 'node', label: 'Node.js 20+', ok: Number(nodeV.split('.')[0]) >= 20, value: `v${nodeV}` },
    { key: 'npm', label: 'Engine npm packages', ok: mods.every((x) => x.v), value: mods.map((x) => `${x.m} ${x.v || 'missing'}`).join(', ') },
    { key: 'python', label: 'Python 3.12 (engine venv)', ok: !!pyst.version, value: pyst.version ? `Python ${pyst.version} ${pyst.arch}` : pyst.problem },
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
// Production Skills: every installed skill Video Maker can select, the saved default selection, the three factory defaults
route('GET', /^\/api\/skills\/production$/, () => ({ skills: pskills.selectable(), defaults: pskills.defaults(), factory: pskills.DEFAULT_SKILLS, engine: 'roblox-reels' }));
route('PUT', /^\/api\/skills\/production\/defaults$/,async (req) => ({ defaults: pskills.saveDefaults((await json(req)).skills) }));
/** a selection to save on a project: at least one, every skill installed and usable now; versions are kept with it */
function projectSelection(list) {
  const sel = pskills.cleanSelection(list);
  if (!sel.length) throw httpErr(400, 'Select at least one production skill.');
  const res = pskills.check(sel), bad = res.filter((x) => !x.ok);
  if (bad.length) throw httpErr(409, `Not usable: ${bad.map((x) => `${x.name} (${x.problems.join(', ')})`).join('; ')}`);
  return { skills: sel, versions: Object.fromEntries(res.map((x) => [x.name, x.commit || x.version || (x.skillMdSha ? `SKILL.md ${x.skillMdSha}` : null)])) };
}
// skill hub: any number of skills from GitHub (skill-hub.js)
route('GET', /^\/api\/skills-hub$/, () => hub.list());
// a package installed on the website for the render PC (the agent relays it); only the owner's machine writes skill files
route('POST', /^\/api\/skills-hub\/package$/, async (req) => { if (req.user && req.user.role !== 'owner') throw httpErr(403, 'Only the owner can install on this PC.'); return hub.applyPackage(JSON.parse((await body(req, 1.2e8)).toString('utf8'))); });
// Skills manager: factory copy, staged changes + Save, Reset to Default Skills, GitHub search (skill-factory.js)
route('GET', /^\/api\/skills-hub\/status$/, () => skillFactory.status());
route('POST', /^\/api\/skills-hub\/stage$/, async (req) => skillFactory.stage(await json(req)));
route('DELETE', /^\/api\/skills-hub\/stage(?:\/([\w-]+))?$/, (req, m) => skillFactory.unstage(m[1] || null));
route('POST', /^\/api\/skills-hub\/save$/, async (req) => skillFactory.save({ force: (await json(req)).force === true }));
route('POST', /^\/api\/skills-hub\/reset$/, async (req) => { const b = await json(req); return skillFactory.reset({ confirm: b.confirm === true, force: b.force === true }); });
route('GET', /^\/api\/skills-hub\/github\/search$/, (req, m, q) => skillFactory.searchGitHub(q.get('q'), q.get('page')));
route('GET', /^\/api\/skills-hub\/github\/branches$/, (req, m, q) => skillFactory.branches(q.get('repo')));
route('POST', /^\/api\/skills-hub\/discover$/, async (req) => { const b = await json(req); return hub.discover(b.repo, b.branch); });
route('POST', /^\/api\/skills-hub\/install$/, async (req) => { const b = await json(req); return hub.installFrom(b.repo, b.branch, Array.isArray(b.paths) ? b.paths.slice(0, 200) : [], b.choices || {}); });
route('POST', /^\/api\/skills-hub\/check-updates$/, () => hub.checkUpdates());
route('POST', /^\/api\/skills-hub\/([a-z0-9-]+)\/update$/, (req, m) => hub.updateSkill(m[1]));
route('POST', /^\/api\/skills-hub\/([a-z0-9-]+)\/(disable|enable)$/, (req, m) => hub.setDisabled(m[1], m[2] === 'disable'));
route('POST', /^\/api\/skills-hub\/([a-z0-9-]+)\/uninstall$/, async (req, m) => { const b = await json(req); if (b.confirm !== true) throw httpErr(400, 'Uninstall needs confirmation.'); return hub.uninstall(m[1]); });
route('POST', /^\/api\/skills\/install$/, async (req) => { const b = await json(req); return install(b.names?.length ? b.names : undefined, !!b.update); });
route('POST', /^\/api\/skills\/check-update$/, () => checkUpdate());
route('POST', /^\/api\/skills\/([\w-]+)\/(enable|disable)$/, (req, m) => setEnabled(m[1], m[2] === 'enable'));
route('GET', /^\/api\/skills\/([\w-]+)\/doc$/, (req, m) => {
  const dir = path.join(ROOT, '.claude', 'skills', m[1]);
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(m[1]) || !fs.existsSync(path.join(dir, 'SKILL.md'))) throw httpErr(404, 'unknown skill'); // any installed skill (name pattern only: no path from the browser)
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
  // the production skills come from the page (Video Maker, Create, Remake, Radar, Feed) or the saved default selection
  const pick = projectSelection(Array.isArray(b.skills) && b.skills.length ? b.skills : pskills.defaults());
  const verify = requireSkills({ skills: pick.skills }); // renderer + every selected skill usable, or a repair message and no project
  const set = engineSettings();
  const np = createProject({ ...b, preset: b.preset || set.defaultResolution });
  np.style = savedStyle(); // the project keeps the look it was made with (Video Maker can re-apply the saved style)
  if (user) { np.ownerId = user.id; np.ownerName = user.name; np.visibility = b.visibility === 'shared' ? 'shared' : 'private'; }
  np.skills = pick.skills; np.skillVersions = pick.versions; np.skillsSavedAt = now();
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
// Python of the video engine: real checks, repair with uv, missing packages, a real voice test, the log
const pyAdmin = (req) => { if (req.user && !['owner', 'admin'].includes(req.user.role)) throw httpErr(403, 'Only the owner or an admin can see or change the engine Python.'); };
route('GET', /^\/api\/engine\/python$/, (req) => { pyAdmin(req); return checkPython(); });
route('POST', /^\/api\/engine\/python\/detect$/, (req) => { pyAdmin(req); return checkPython(true); });
route('POST', /^\/api\/engine\/python\/repair$/, async (req) => { pyAdmin(req); return repairPython(); });
route('POST', /^\/api\/engine\/python\/install$/, async (req) => { pyAdmin(req); const st = checkPython(true); if (!st.version) throw httpErr(409, st.problem); const r = await installMissing(st.missingPackages || []); return { ...r, status: checkPython(true) }; });
route('POST', /^\/api\/engine\/python\/test-voice$/, async (req) => { pyAdmin(req); return testVoice(); });
route('GET', /^\/api\/engine\/python\/logs$/, (req) => { pyAdmin(req); return { log: pythonLog() }; });
route('GET', /^\/api\/engine\/settings$/, async () => ({ settings: engineSettings(), skills: verifyRequiredSkills(), claude: claudeCli() }));
route('PUT', /^\/api\/engine\/settings$/, async (req) => engineSettings() && saveEngineSettings(await json(req)));
route('POST', /^\/api\/video-projects\/([\w-]+)\/write-story$/, async (req, m) => { const b = await json(req); getProject(m[1]); if (b.via === 'gateway' && req.user && req.user.role !== 'owner') throw httpErr(403, 'You do not have access to that provider.'); return startStoryWriter(m[1], ['generate', 'rewrite', 'fit', 'hook', 'dialogue', 'scenes'].includes(b.action) ? b.action : 'generate', ['auto', 'claude-code', ...Object.keys(TEXT_PROVIDERS)].includes(b.via) ? b.via : 'auto', req.user?.id || null); });
route('GET', /^\/api\/video-projects\/([\w-]+)\/write-story$/, async (req, m) => storyStatus(m[1]) || { state: 'none' });
// cancel = stop the running request only; nothing in the project is removed
// Delete = move the whole project folder to video-engine/trash (recoverable by moving it back); its Download Center
// entries are removed from the list (the files travel with the folder). Never while a job uses it.
route('DELETE', /^\/api\/video-projects\/([\w-]+)$/, async (req, m) => {
  const p = getProject(m[1]);
  if (projectBusy(p.id) || p.storyWriter?.state === 'running') throw httpErr(409, 'This project is rendering or writing right now. Cancel that first; nothing was deleted.');
  const trash = path.join(ENGINE, 'trash'); fs.mkdirSync(trash, { recursive: true });
  const to = path.join(trash, `${p.id}--${Date.now()}`);
  for (const d of listDownloads(listProjects).filter((x) => x.projectId === p.id)) { try { deleteDownload(d.id, { deleteFiles: false }); } catch { /* not a registered entry */ } }
  fs.renameSync(projectDir(p.id), to);
  return { ok: true, movedTo: path.relative(ROOT, to).split(path.sep).join('/') };
});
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
  try {
    const r = await routedGenerate({ system: str(b.system, 2000) + ' Reply with JSON only.', user: str(b.user, 12000), task: 'text', timeoutMs: 60000, ns: req.user?.id || null });
    return { provider: TEXT_PROVIDERS[r.provider].name, switched: r.switched, json: JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1)) };
  } catch (e) { throw httpErr(e.kind === 'not_configured' ? 409 : 502, e.kind === 'not_configured' ? 'No Connect AI text provider is saved. Add one in Connect AI.' : `AI: ${e.message}`.slice(0, 300)); }
});
// the gateway is the owner's: other accounts cannot see it, set it or send anything through it
const mayGateway = (req) => !req.user || req.user.role === 'owner';
const gwOnly = (req) => { if (!mayGateway(req)) throw httpErr(403, 'You do not have access to this.'); return req.user?.id || null; };
const withoutGateway = (req, o) => (mayGateway(req) ? o : Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'gateway')));
// automatic provider switching: settings, real provider status, recent requests
route('GET', /^\/api\/ai\/router$/, (req) => { const v = routerView(req.user?.id || null); return { ...v, providers: withoutGateway(req, v.providers) }; });
route('PUT', /^\/api\/ai\/router$/, async (req) => {
  const b = await json(req);
  if (req.user?.role === 'viewer') throw httpErr(403, 'Viewers cannot change AI settings.');
  if (!mayGateway(req) && [b.primary, ...(b.order || []), ...(b.free || [])].includes('gateway')) throw httpErr(403, 'You do not have access to that provider.');
  const v = saveRouterPrefs(b, req.user?.id || null);
  return { ...v, providers: withoutGateway(req, v.providers) };
});
const hideGateway = (req, o) => (mayGateway(req) ? o : { ...o, providers: withoutGateway(req, o.providers), text: withoutGateway(req, o.text), routes: o.routes && { ...o.routes, providers: o.routes.providers.filter((x) => x.id !== 'gateway') } });
route('GET', /^\/api\/ai\/providers$/, async (req) => hideGateway(req, { ...publicProviders(req.user?.id || null), text: TEXT_PROVIDERS, getKey: GET_KEY, routes: await writerRoutes(req.user?.id || null), canShare: !req.user || req.user.role === 'owner' }));
route('PUT', /^\/api\/ai\/providers\/([\w-]+)$/, async (req, m) => {
  if (m[1] === 'gateway') gwOnly(req);
  if (!ALL_PROVIDERS.includes(m[1])) throw httpErr(404, 'unknown provider');
  const b = await json(req);
  const meta = {};
  if (b.model) meta.model = str(b.model, 80);
  if ('base' in b) {
    const u = str(b.base, 200).replace(/\/+$/, '');
    if (u && !(OPENAI_COMPATIBLE[m[1]] && /^https?:\/\/[^\s]+$/.test(u))) throw httpErr(400, 'Endpoint must be an http(s) URL (OpenAI-compatible providers only).');
    meta.base = u || null;
  }
  const ns = req.user?.id || null;
  if (req.user?.role === 'viewer') throw httpErr(403, 'Viewers cannot add AI keys.');
  if ('shared' in b) { if (req.user && req.user.role !== 'owner') throw httpErr(403, 'Only the owner can share a provider.'); meta.shared = !!b.shared; }
  if ('dailyLimit' in b) { const n = Math.round(Number(b.dailyLimit)); if (!Number.isFinite(n) || n < 0 || n > 100000) throw httpErr(400, 'Daily limit must be 0 (no limit) to 100000.'); meta.dailyLimit = n; }
  if (b.isDefault === true) { if (!TEXT_PROVIDERS[m[1]]) throw httpErr(400, 'Only a text provider can be the default.'); for (const id of Object.keys(TEXT_PROVIDERS)) if (id !== m[1] && publicProviders(ns).providers[id]?.isDefault) updateMeta(id, { isDefault: false }, ns); meta.isDefault = true; }
  if (b.key) { setSecret(m[1], str(b.key, 400), meta, ns); clearHealth(m[1], ns); }
  else if (Object.keys(meta).length) { if (!publicProviders(ns).providers[m[1]]?.saved) throw httpErr(409, 'Save a key for this provider first.'); updateMeta(m[1], { ...meta, ...(('base' in b || b.model) ? { status: { state: 'untested', at: now() } } : {}) }, ns); }
  return publicProviders(ns);
});
route('DELETE', /^\/api\/ai\/providers\/([\w-]+)$/, async (req, m) => { deleteSecret(m[1], req.user?.id || null); clearHealth(m[1], req.user?.id || null); return publicProviders(req.user?.id || null); });
// Third-party inference gateway: settings (no secret is ever returned), save, delete, the real test, its models
route('GET', /^\/api\/ai\/gateway$/, (req) => gatewayConfig(gwOnly(req)));
route('PUT', /^\/api\/ai\/gateway$/, async (req) => { const ns = gwOnly(req); return saveGateway(await json(req), ns); });
route('DELETE', /^\/api\/ai\/gateway$/, (req) => removeGateway(gwOnly(req)));
route('DELETE', /^\/api\/ai\/gateway\/key$/, (req) => deleteGatewayKey(gwOnly(req)));
route('POST', /^\/api\/ai\/gateway\/test$/, async (req) => { const ns = gwOnly(req); const r = await testGateway(ns, (await json(req)).model || null); if (r.state === 'connected') clearHealth('gateway', ns); return r; });
route('GET', /^\/api\/ai\/gateway\/models$/, async (req) => ({ models: await listGatewayModels(gwOnly(req)) }));
route('POST', /^\/api\/ai\/providers\/([\w-]+)\/test$/, async (req, m) => { if (!ALL_PROVIDERS.includes(m[1])) throw httpErr(404, 'unknown provider'); if (m[1] === 'gateway') gwOnly(req); clearHealth(m[1], req.user?.id || null); const b = await json(req); const t0 = Date.now(); const r = await testProvider(m[1], b.model ? str(b.model, 80) : undefined, req.user?.id || null); return { ...r, ms: Date.now() - t0 }; });
// model discovery from the provider's own API (with the saved key)
route('GET', /^\/api\/ai\/providers\/([\w-]+)\/models$/, async (req, m) => {
  if (!TEXT_PROVIDERS[m[1]]) throw httpErr(404, 'not a text provider');
  if (m[1] === 'gateway') gwOnly(req);
  try { return { provider: m[1], models: await listModels(m[1], req.user?.id || null), at: now() }; }
  catch (e) { throw httpErr(e.status === 401 ? 401 : 502, e.message); }
});
// Test Generation: one real prompt to the provider; the real answer, time, model and tokens come back (never a sample)
route('POST', /^\/api\/ai\/test-generation$/, async (req) => {
  const b = await json(req), ns = req.user?.id || null;
  const id = str(b.provider, 20);
  if (!TEXT_PROVIDERS[id]) throw httpErr(400, 'Choose a text provider.');
  if (id === 'gateway') gwOnly(req);
  const prompt = str(b.prompt, 2000).trim();
  if (!prompt) throw httpErr(400, 'Type a prompt.');
  const model = b.model ? str(b.model, 80) : publicProviders(ns).providers[id]?.model || undefined;
  try {
    const r = await chatFull(id, { system: 'You write short original stories for blocky Roblox-style story videos. Plain text, no markdown.', user: prompt, model, json: false, maxTokens: 700, timeoutMs: 90000, ns });
    return { ok: true, provider: TEXT_PROVIDERS[id].name, model: r.model, ms: r.ms, usage: r.usage, text: r.text };
  } catch (e) { return { ok: false, provider: TEXT_PROVIDERS[id].name, model: model || TEXT_PROVIDERS[id].model, kind: e.kind || 'unknown', status: e.status || null, error: e.message }; }
});
// BloxStash AI status: what the app itself can do right now (Claude Code is an optional developer tool, never required)
route('GET', /^\/api\/ai\/status$/, async (req) => {
  const ns = req.user?.id || null, prov = publicProviders(ns).providers;
  let skills; try { skills = verifyRequiredSkills(); } catch (e) { skills = { ok: false, skills: [], error: e.message }; }
  const eng = engineStatus(false).items, it = (k) => eng.find((x) => x.key === k) || {};
  const text = Object.keys(TEXT_PROVIDERS).filter((id) => id !== 'gateway' || !req.user || req.user.role === 'owner').map((id) => ({ id, name: TEXT_PROVIDERS[id].name, saved: !!prov[id]?.saved, state: prov[id]?.status?.state || (prov[id]?.saved ? 'untested' : 'none'), isDefault: !!prov[id]?.isDefault }));
  const ready = text.filter((x) => x.saved && x.state === 'connected');
  const routes = await writerRoutes(ns);
  return {
    skillPack: { ok: skills.ok, detail: (skills.skills || []).map((x) => `${x.name} ${x.ok ? 'installed' : 'NOT OK'}`).join(', ') || skills.error },
    aiProvider: { ok: ready.length > 0, detail: ready.length ? ready.map((x) => x.name + (x.isDefault ? ' (default)' : '')).join(', ') + ' connected' : text.some((x) => x.saved) ? 'key saved but not tested: press Test Connection' : 'no provider connected yet' },
    storyGenerator: { ok: skills.ok && ready.length > 0, detail: skills.ok && ready.length ? 'skill files of roblox-in-this-town + roblox-reels are given to the connected provider' : 'needs the skill pack and one connected provider' },
    characterGenerator: { ok: true, detail: 'CharacterFactory in the roblox-reels template (local, no AI key needed)' },
    renderer: { ok: !!it('npm').ok && !!it('ffmpeg').ok, detail: 'three.js + React Three Fiber + Remotion + FFmpeg on this PC' },
    captions: { ok: skills.ok && !!it('pypkgs').ok, detail: 'captions skill: faster-whisper word timing + captions.py' },
    worker: { ok: true, detail: `online, pid ${process.pid}` },
    claudeCode: { optional: true, ready: !!routes.cli.ready, detail: routes.cli.ready ? `developer option available (${routes.cli.version})` : 'not used (optional developer tool)' },
    dailyLimitDefault: DEFAULT_DAILY_LIMIT,
  };
});
route('GET', /^\/api\/video-projects\/([\w-]+)\/production-record$/, async (req, m) => { getProject(m[1]); return readRecord(m[1]); });
route('GET', /^\/api\/video-projects\/([\w-]+)$/, (req, m) => {
  const p = getProject(m[1]);
  const jobsAll = readJSON(path.join(projectDir(p.id), 'logs', 'jobs.json'), []);
  const live = jobsAll[0] ? (() => { try { return getJob(jobsAll[0].id); } catch { return jobsAll[0]; } })() : null;
  const stills = fs.existsSync(path.join(projectDir(p.id), 'out', 'stills')) ? fs.readdirSync(path.join(projectDir(p.id), 'out', 'stills')).filter((f) => f.endsWith('.jpg')).map((f) => `out/stills/${f}`) : [];
  const hasPlan = fs.existsSync(path.join(projectDir(p.id), 'src', 'bx', 'plan.json'));
  return { ...p, job: live, jobs: jobsAll.slice(0, 10), stills, hasPlan, dir: projectDir(p.id) };
});
route('GET', /^\/api\/video-projects\/([\w-]+)\/editor$/, (req, m) => buildEditorData(getProject(m[1]), projectDir(m[1])) || (() => { throw httpErr(404, 'no scene plan yet: the preview has not been made'); })());
route('PUT', /^\/api\/video-projects\/([\w-]+)$/, async (req, m) => {
  const b = await json(req);
  const p = getProject(m[1]); // loaded after the body: a story-writer save made meanwhile is not overwritten
  const lib = library();
  if ('skills' in b) { const pick = projectSelection(b.skills); p.skills = pick.skills; p.skillVersions = pick.versions; p.skillsSavedAt = now(); }
  // no manual "ending" any more: the story writer decides the conclusion (an old project's saved ending stays in its file, unused)
  for (const k of ['title', 'premise', 'tone', 'language']) if (k in b) { const v = str(b[k], k === 'premise' ? 4000 : 120); if (v !== p[k] && p.fieldOrigin?.[k]) p.fieldOrigin[k] = 'edited'; p[k] = v; }
  if (b.brief && typeof b.brief === 'object') {
    p.brief = p.brief || {};
    for (const k of ['hook', 'genre', 'keywords', 'direction', 'structure', 'mainIdea', 'inspiration']) {
      const v = b.brief[k];
      if (typeof v !== 'string' || v === p.brief[k]?.value) continue; // only a real text change marks a field as edited
      p.brief[k] = { value: str(v, 1200), origin: 'edited' }; p.fieldOrigin = { ...(p.fieldOrigin || {}), [k]: 'edited' };
    }
  }
  if (b.format) p.format = b.format === 'In This World' ? 'In This World' : 'In This Town';
  if (b.visibility && req.user && p.ownerId === req.user.id) p.visibility = b.visibility === 'shared' ? 'shared' : 'private';
  if ('targetSeconds' in b) p.targetSeconds = clampTarget(b.targetSeconds);
  if (Array.isArray(b.castIds)) p.castIds = b.castIds.filter((x) => lib.characters.some((c) => c.id === x)).slice(0, 6);
  if (b.worldId && lib.worlds.some((w) => w.id === b.worldId)) p.worldId = b.worldId;
  if (b.voice) p.voice = { engine: b.voice.engine === 'elevenlabs' ? 'elevenlabs' : 'kokoro', voice: str(b.voice.voice, 80) || 'am_puck', speed: Math.max(0.8, Math.min(1.6, Number(b.voice.speed) || 1.3)) };
  if (b.output) p.output = { ...p.output, preset: PRESETS[b.output.preset] ? b.output.preset : p.output.preset, gl: ['angle', 'swangle'].includes(b.output.gl) ? b.output.gl : p.output.gl };
  if (b.captions) p.captions = { maxWords: Math.max(1, Math.min(3, Number(b.captions.maxWords) || 3)), keys: str(b.captions.keys, 200).toUpperCase(), case: b.captions.case === 'lower' ? 'lower' : 'upper', y: Math.max(0.5, Math.min(0.8, Number(b.captions.y) || 0.715)), size: Math.max(0.02, Math.min(0.05, Number(b.captions.size) || 0.032)), maxWidth: Math.max(0.4, Math.min(0.68, Number(b.captions.maxWidth) || 0.64)) };
  const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
  if (b.music) p.music = cleanMusic(b.music, p.music || MUSIC_DEFAULT);
  if ('edits' in b) p.edits = cleanEdits(b.edits, 120);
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
// Background music profile (Reference Track): the YouTube link is a reference only; the audio is a file the user uploads
route('GET', /^\/api\/music$/, () => musicProfile());
route('PUT', /^\/api\/music$/, async (req) => saveMusicMeta(await json(req)));
route('POST', /^\/api\/music\/file$/, async (req) => saveMusicFile(await body(req, 80e6), req.headers['content-type'], decodeURIComponent(String(req.headers['x-file-name'] || ''))));
route('DELETE', /^\/api\/music\/file$/, () => deleteMusicFile());
route('GET', /^\/api\/music\/file$/, (req, m, q, res) => {
  const f = musicFilePath(); if (!f) throw httpErr(404, 'no audio file uploaded');
  const type = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.flac': 'audio/flac' }[path.extname(f)] || 'application/octet-stream';
  const size = fs.statSync(f).size, range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (range) { const a = range[1] ? Number(range[1]) : 0, z = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1; res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${a}-${z}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': z - a + 1 }); fs.createReadStream(f, { start: a, end: z }).pipe(res); }
  else { res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' }); fs.createReadStream(f).pipe(res); }
  return undefined;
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
// ------------------------------------------------------------------ Schedule calendar (schedule.js) + Home feed (home.js)
route('GET', /^\/api\/schedule$/, () => sched.listEntries());
route('GET', /^\/api\/schedule\/videos$/, () => ({ items: sched.schedulable() }));
route('PUT', /^\/api\/schedule\/settings$/, async (req) => sched.saveSettings(await json(req)));
route('POST', /^\/api\/schedule$/, async (req) => sched.createEntry(await json(req)));
route('POST', /^\/api\/schedule\/import-legacy$/, async (req) => sched.importLegacy((await json(req)).items));
route('PATCH', /^\/api\/schedule\/([\w-]+)$/, async (req, m) => sched.updateEntry(m[1], await json(req)));
route('DELETE', /^\/api\/schedule\/([\w-]+)$/, (req, m) => sched.deleteEntry(m[1]));
// ------------------------------------------------------------------ Remake (remake.js)
route('GET', /^\/api\/remake\/sources$/, () => remake.sources());
route('POST', /^\/api\/remake\/import$/, (req) => remake.importVideo(req));
route('GET', /^\/api\/remake\/([\w-]+)$/, (req, m) => remake.detail(m[1]));
route('DELETE', /^\/api\/remake\/([\w-]+)$/, (req, m) => remake.removeSource(m[1]));
route('POST', /^\/api\/remake\/([\w-]+)\/analyze$/, async (req, m) => { const b = await json(req); return remake.analyze(m[1], { force: !!b.force, another: !!b.another }); });
route('POST', /^\/api\/remake\/([\w-]+)\/select$/, async (req, m) => { const b = await json(req); return remake.choose(m[1], b.t, true); });
route('POST', /^\/api\/remake\/([\w-]+)\/hook$/, async (req, m) => remake.hook(m[1], { force: !!(await json(req)).force }));
route('POST', /^\/api\/remake\/([\w-]+)\/confirm$/, (req, m) => remake.confirm(m[1]));
route('PUT', /^\/api\/remake\/([\w-]+)\/settings$/, async (req, m) => remake.saveSettings(m[1], await json(req)));
route('GET', /^\/api\/remake\/([\w-]+)\/file\/([\w.-]+)$/, (req, m, q, res) => { const f = remake.filePath(m[1], m[2]); res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': fs.statSync(f).size, 'Cache-Control': 'no-cache' }); fs.createReadStream(f).pipe(res); return undefined; });
route('GET', /^\/api\/remake\/([\w-]+)\/video$/, (req, m, q, res) => {
  const f = remake.sourceVideo(m[1]); const size = fs.statSync(f).size;
  const type = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska' }[path.extname(f)] || 'video/mp4';
  const r = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  if (r) { const s0 = Number(r[1]), e = r[2] ? Number(r[2]) : size - 1; res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${s0}-${e}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': e - s0 + 1 }); fs.createReadStream(f, { start: s0, end: e }).pipe(res); }
  else { res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' }); fs.createReadStream(f).pipe(res); }
  return undefined;
});
const remaking = new Set();
route('POST', /^\/api\/remake\/([\w-]+)\/project$/, async (req, m) => {
  const d = remake.detail(m[1]);
  if (d.remake?.projectId) { try { return { project: getProject(d.remake.projectId), duplicate: true }; } catch { /* project deleted: make a new one */ } }
  if (remaking.has(m[1])) throw httpErr(409, 'This remake project is already being created.');
  remaking.add(m[1]);
  try {
    const b = await json(req);
    const set = remake.saveSettings(m[1], b);
    if (!set.prompt) throw httpErr(400, 'Describe your remake (what changes, what stays) first.');
    const np = newProduction({ title: str(b.title, 120) || `Remake: ${d.source.title}`.slice(0, 120), premise: `${set.prompt}${set.keep ? `
Keep from the source: ${set.keep}` : ''}${set.change ? `
Change: ${set.change}` : ''}
(Original story inspired by a source video: new characters, script and events; nothing is copied.)`, tone: set.tone || undefined, targetSeconds: set.targetSeconds, source: 'remake' }, req.user);
    const p = getProject(np.id);
    p.remakeRef = { sourceId: m[1], title: d.source.title, kind: d.source.kind, thumbAt: d.selection?.t ?? null, thumbManual: !!d.selection?.manual };
    p.fieldOrigin = { title: b.title ? 'edited' : 'inferred', premise: 'edited' };
    saveProject(p);
    remake.linkProject(m[1], p.id);
    let writer = null, writerError = null;
    if (b.writeStory) { try { writer = await startStoryWriter(p.id, 'generate', 'auto', req.user?.id || null); } catch (e) { writerError = e.message; } }
    return { project: getProject(p.id), duplicate: false, writer, writerError };
  } finally { remaking.delete(m[1]); }
});
// ------------------------------------------------------------------ Character from image (chargen.js)
route('POST', /^\/api\/chargen\/analyze$/, async (req, m, q) => chargen.analyzeImage(await body(req, 12e6), { mode: q.get('mode') === 'procedural' ? 'procedural' : 'auto' }));
route('GET', /^\/api\/chargen\/image\/(img-[a-f0-9]{16})$/, (req, m, q, res) => { const f = chargen.imagePath(m[1], q.get('bands') === '1'); res.writeHead(200, { 'Content-Type': f.endsWith('.png') ? 'image/png' : f.endsWith('.webp') ? 'image/webp' : 'image/jpeg', 'Content-Length': fs.statSync(f).size }); fs.createReadStream(f).pipe(res); return undefined; });
route('POST', /^\/api\/chargen\/save$/, async (req) => chargen.saveCharacter(await json(req)));
route('GET', /^\/api\/home\/feed$/, (req, m, q) => homeFeed(Math.max(1, Math.min(48, Number(q.get('limit')) || 12))));
// ------------------------------------------------------------------ Radar (YouTube Data API, user's own key; see radar.js)
const rq = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { throw radar.radarError(e); } };
route('GET', /^\/api\/radar\/status$/, () => ({ configured: !!publicProviders().providers.youtube?.saved, settings: radar.radarSettings(), quota: radar.quota(), method: radar.SCORE_METHOD, sorts: Object.fromEntries(Object.entries(radar.SORTS).map(([k, v]) => [k, v.label])), state: radar.state() }));
route('PUT', /^\/api\/radar\/settings$/, async (req) => radar.saveRadarSettings(await json(req)));
route('GET', /^\/api\/radar\/search$/, rq((req, m, q) => radar.search(Object.fromEntries(q))));
route('GET', /^\/api\/radar\/videos\/([\w-]{11})$/, (req, m) => radar.video(m[1]));
route('POST', /^\/api\/radar\/videos\/([\w-]{11})\/refresh$/, rq((req, m) => radar.refreshVideo(m[1])));
route('GET', /^\/api\/radar\/compare$/, (req, m, q) => ({ items: radar.compare(String(q.get('ids') || '').split(',')) }));
route('GET', /^\/api\/radar\/state$/, () => radar.state());
route('PUT', /^\/api\/radar\/state$/, async (req) => radar.saveState(await json(req)));
route('GET', /^\/api\/radar\/thumb\/([\w-]{11})$/, async (req, m, q, res) => {
  const f = await radar.thumbFile(m[1]);
  res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': fs.statSync(f).size, 'Cache-Control': 'private, max-age=86400' });
  fs.createReadStream(f).pipe(res);
  return undefined;
});
// Send to Video Maker: one new project per video and click (a repeat within 2 minutes returns the same project)
const sending = new Map();
route('POST', /^\/api\/radar\/videos\/([\w-]{11})\/send$/, async (req, m) => {
  const r = radar.video(m[1]);
  const b = await json(req);
  const recent = listProjects().find((p) => p.radarRef?.videoId === r.id && Date.now() - Date.parse(p.createdAt) < 120000);
  if (recent) return { project: getProject(recent.id), duplicate: true, writer: null };
  if (sending.has(r.id)) return { project: getProject(await sending.get(r.id)), duplicate: true, writer: null };
  const work = (async () => {
    const lib = library();
    const brief = radarBrief(r, lib, b);
    const np = newProduction({ title: brief.title.value, premise: brief.premise.value, tone: brief.tone.value, targetSeconds: brief.targetSeconds.value, castIds: brief.castIds.value, worldId: brief.worldId.value, source: 'radar' }, req.user);
    const p = getProject(np.id);
    p.brief = Object.fromEntries(Object.entries(brief).filter(([k]) => !['title', 'premise', 'tone', 'targetSeconds', 'castIds', 'worldId'].includes(k)));
    p.fieldOrigin = Object.fromEntries(Object.entries(brief).map(([k, v]) => [k, v.origin]));
    p.radarRef = { videoId: r.id, platform: r.platform, url: r.url, title: r.title, channel: r.channel, publishedAt: r.publishedAt, durationS: r.durationS, thumb: r.thumb, metrics: Object.fromEntries(Object.entries(r.metrics).map(([k, v]) => [k, v.value])), viralScore: r.score.value, scoreParts: r.score.components, observedAt: r.observed.latest, sentAt: now() };
    saveProject(p);
    try { await radar.thumbFile(r.id); fs.copyFileSync(path.join(ENGINE, 'radar', 'thumbs', `${r.id}.jpg`), path.join(projectDir(p.id), 'story', 'radar-source.jpg')); } catch { /* thumbnail optional */ }
    return p.id;
  })();
  sending.set(r.id, work);
  let id; try { id = await work; } finally { sending.delete(r.id); }
  let writer = null, writerError = null;
  if (b.writeStory !== false) { try { writer = await startStoryWriter(id, 'generate', 'auto', req.user?.id || null); } catch (e) { writerError = e.message; } }
  return { project: getProject(id), duplicate: false, writer, writerError };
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
  // a full render needs the music answer (the website's jobs carry their own, set by the render agent)
  if (b.what === 'final' && !b.website) { const pj = getProject(pid), m = musicRule(pj); if (m) { pj.music = m; saveProject(pj); } }
  return createJob(pid, b.what);
});
route('GET', /^\/api\/video-jobs\/([\w-]+)$/, (req, m) => getJob(m[1]));
route('POST', /^\/api\/video-jobs\/([\w-]+)\/(pause|resume|cancel)$/, (req, m) => control(m[1], m[2]));
route('GET', /^\/api\/video-jobs\/([\w-]+)\/logs$/, (req, m) => ({ log: jobLog(m[1]) }));

// Generate Full Video (fullvideo.js): one click -> story (if missing) -> the existing pipeline steps -> saved video
route('POST', /^\/api\/video-projects\/([\w-]+)\/full$/, async (req, m) => { const b = await json(req); getProject(m[1]); return fullvideo.start(m[1], { via: ['auto', 'claude-code', ...Object.keys(TEXT_PROVIDERS)].includes(b.via) ? b.via : 'auto', retry: !!b.retry, ns: req.user?.id || null }); });
route('GET', /^\/api\/video-projects\/([\w-]+)\/full$/, (req, m) => fullvideo.status(m[1]));
route('POST', /^\/api\/video-projects\/([\w-]+)\/full\/(pause|resume|cancel)$/, (req, m) => fullvideo.act(m[1], m[2]));
route('GET', /^\/api\/video-projects\/([\w-]+)\/full\/logs$/, (req, m) => fullvideo.logs(m[1]));

recover();
// online: renders that a restart interrupted continue by themselves (finished steps and frames are reused)
if (CLOUD) for (const p of listProjects()) for (const j of readJSON(path.join(projectDir(p.id), 'logs', 'jobs.json'), [])) if (j.state === 'interrupted') { try { control(j.id, 'resume'); console.log('resumed', j.id); } catch (e) { console.log('resume failed', j.id, e.message); } }
useEnvReader(envKey);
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
// Thumbnail Maker: best-moment analysis of the real video, candidates, any-frame selection, text, crop and zoom
const TV = '^\\/api\\/video-projects\\/([\\w-]+)\\/versions\\/(\\d+)\\/thumbnail';
const thumbBusy = new Set();
async function thumbJob(key, fn) { if (thumbBusy.has(key)) throw httpErr(409, 'this thumbnail is already being processed'); thumbBusy.add(key); try { return await fn(); } finally { thumbBusy.delete(key); } }
route('GET', new RegExp(TV + '$'), (req, m) => { getProject(m[1]); return thumbs.getMeta(m[1], Number(m[2])); });
route('POST', new RegExp(TV + '\\/analyze$'), async (req, m) => { const b = await json(req); getProject(m[1]); return thumbJob(m[1] + m[2], () => thumbs.analyze(m[1], Number(m[2]), { force: !!b.force })); });
route('POST', new RegExp(TV + '\\/select$'), async (req, m) => { const b = await json(req); getProject(m[1]); return thumbJob(m[1] + m[2], () => thumbs.select(m[1], Number(m[2]), { frame: b.frame, manual: true })); });
route('POST', new RegExp(TV + '\\/edit$'), async (req, m) => { const b = await json(req); getProject(m[1]); return thumbJob(m[1] + m[2], () => thumbs.build(m[1], Number(m[2]), { text: b.text, framing: b.framing })); });
route('GET', new RegExp(TV + '\\/file\\/([\\w.-]+)$'), (req, m, q, res) => {
  getProject(m[1]);
  const f = thumbs.thumbFile(m[1], Number(m[2]), m[3]);
  const type = f.endsWith('.png') ? 'image/png' : f.endsWith('.json') ? 'application/json' : 'image/jpeg';
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': fs.statSync(f).size, 'Cache-Control': 'no-cache', ...(q.get('download') ? { 'Content-Disposition': `attachment; filename="${m[1]}-v${m[2]}-${m[3]}"` } : {}) });
  fs.createReadStream(f).pipe(res);
  return undefined;
});
// videos finished before this feature get their best-moment thumbnail once, in the background, one at a time
setTimeout(async () => {
  for (const p of listProjects()) for (const v of p.versions || []) {
    if (!v.passed || fs.existsSync(thumbs.metaFile(p.id, v.v)) || !fs.existsSync(path.join(projectDir(p.id), 'out', 'final', `v${v.v}`, 'clean.mp4'))) continue;
    try { const t = await thumbJob(p.id + v.v, () => thumbs.analyze(p.id, v.v, { log: console.log })); console.log(`thumbnail ${p.id} v${v.v}: frame ${t.selected.frame} score ${t.selected.score}`); }
    catch (e) { console.log(`thumbnail ${p.id} v${v.v} failed (video kept): ${e.message}`); }
  }
}, 15000);
autoPostRoutes(route, { json, httpErr });
startScheduler();
radar.startMonitor((m) => console.log(m));
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const send = (code, v) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(v)); };
  try {
    if (![`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(req.headers.host)) return send(421, { error: 'wrong host' });
    if (url.pathname === '/healthz') return send(200, { ok: true });
    if (url.pathname === '/health') { const h = health(); return send(h.status === 'offline' ? 503 : 200, h); }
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
// Real health: every value below is measured now (cached engine check at most 30 s old), never a fixed "online".
const STARTED = Date.now(), VERSION = readJSON(path.join(ROOT, 'package.json'), {}).version || '0';
let stopping = false;
function health() {
  const checks = {};
  try { const v = verifyRequiredSkills(); checks.skills = { ok: v.ok, detail: v.skills.map((x) => `${x.name} ${x.ok ? 'ok' : 'NOT OK'}`).join(', ') }; } catch (e) { checks.skills = { ok: false, detail: e.message }; }
  const eng = engineStatus(false).items;
  const it = (k) => eng.find((x) => x.key === k) || { ok: false, value: 'not checked' };
  checks.ffmpeg = { ok: it('ffmpeg').ok, detail: it('ffmpeg').value };
  checks.python = { ok: it('python').ok && it('pypkgs').ok, detail: `${it('python').value}; ${it('pypkgs').value}` };
  checks.renderer = { ok: it('npm').ok, detail: it('npm').value };
  try { const t = path.join(PROJECTS, '.health-write-test'); fs.writeFileSync(t, String(Date.now())); fs.rmSync(t); checks.storage = { ok: true, detail: PROJECTS }; } catch (e) { checks.storage = { ok: false, detail: `project folder not writable: ${e.message}` }; }
  let q = null; try { q = queueStats(); checks.queue = { ok: true, detail: `${q.running} running, ${q.queueLength} waiting` }; } catch (e) { checks.queue = { ok: false, detail: `job files unreadable: ${e.message}` }; }
  const render = checks.skills.ok && checks.ffmpeg.ok && checks.python.ok && checks.renderer.ok && checks.storage.ok && checks.queue.ok;
  return {
    status: stopping ? 'stopping' : render ? 'online' : 'degraded', service: 'bloxstash-worker', version: VERSION,
    timestamp: new Date().toISOString(), uptimeSeconds: Math.round((Date.now() - STARTED) / 1000), pid: process.pid, address: `http://127.0.0.1:${PORT}`,
    capabilities: { videoRendering: render, videoExport: checks.ffmpeg.ok && checks.storage.ok, download: checks.storage.ok, autoPost: true },
    checks, jobs: q,
  };
}
route('GET', /^\/api\/worker\/status$/, () => health());
route('POST', /^\/api\/worker\/shutdown$/, () => { setTimeout(() => shutdown('requested by the app'), 100); return { stopping: true }; });
function shutdown(why) {
  if (stopping) return; stopping = true;
  console.log(`worker stopping (${why}): no new jobs, running render saved as interrupted`);
  try { checkpointAll(); } catch (e) { console.log('checkpoint failed:', e.message); }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (e) => console.log('worker error (kept running):', e.stack || e.message));
process.on('unhandledRejection', (e) => console.log('worker promise error (kept running):', e?.stack || e));
server.on('error', (e) => { if (e.code === 'EADDRINUSE') { console.log(`port ${PORT} is already used: another BloxStash worker is running, so this one exits`); process.exit(3); } throw e; });
// interrupted runs are recovered only by the worker that actually owns the port (a second copy exits above, before this)
server.listen(PORT, '127.0.0.1', () => { console.log(`BloxStash video worker on http://127.0.0.1:${PORT}`); fullvideo.recoverRuns(); recoverWriters(listProjects); });

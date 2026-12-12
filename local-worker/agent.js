// BloxStash render agent: runs on your PC next to the video worker (npm run worker + npm run agent).
// Outbound only (no ports opened): it polls the online hub for queued videos, mirrors each one into a normal local
// Video Maker project, runs the real roblox-reels pipeline through the worker (voice, word timing, shot plan, stills,
// 3D render, captions skill, QA, 50-60 s rule), and uploads the stills sheet or the finished files to storage.
// Config in .env.local:  HUB_URL=https://<your-app>.vercel.app   AGENT_TOKEN=<site > Members > Render PC (owner only)>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { ROOT, ENGINE, projectDir, readJSON, writeJSON } from './projects.js';
import { envKey } from './pipeline.js';
import { serveRelayed } from './ai-relay.js';

const HUB = (envKey('HUB_URL') || 'http://127.0.0.1:8095').replace(/\/$/, '');
const TOKEN = envKey('AGENT_TOKEN') || (fs.existsSync(path.join(ENGINE, 'hub', '.agent-token')) ? fs.readFileSync(path.join(ENGINE, 'hub', '.agent-token'), 'utf8').trim() : '');
const WORKER = Number(process.env.WORKER_PORT || 5200);
const MAP = path.join(ENGINE, 'agent-projects.json'); // hub project id -> local project id
const NAME = os.hostname();
if (!TOKEN) { console.error('AGENT_TOKEN missing: add it to .env.local (copy it from the site: Members > Render PC, owner only).'); process.exit(1); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);

async function hub(p, body = {}) {
  const r = await fetch(HUB + p, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, agent: NAME }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`hub ${p}: ${r.status} ${d.error || ''}`);
  return d;
}
function worker(method, p, body, type = null) {
  const token = fs.readFileSync(path.join(ENGINE, '.worker-token'), 'utf8').trim();
  return new Promise((resolve, reject) => {
    const data = body ? (type ? body : Buffer.from(JSON.stringify(body))) : null;
    const rq = http.request({ host: '127.0.0.1', port: WORKER, path: p, method, headers: { host: `127.0.0.1:${WORKER}`, 'x-worker-token': token, 'content-type': type || 'application/json', ...(data ? { 'content-length': data.length } : {}) } }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch { /* text */ } if (res.statusCode >= 400) reject(new Error((j && j.error) || `worker ${res.statusCode}`)); else resolve(j); });
    });
    rq.on('error', () => reject(new Error('The video worker is not running on this PC (npm run worker).')));
    if (data) rq.write(data);
    rq.end();
  });
}
async function upload(jobId, name, file, type) {
  const { url, method } = await hub('/agent/upload-url', { jobId, name });
  const buf = fs.readFileSync(file);
  if (buf.length > 50 * 1024 * 1024) throw new Error(`upload ${name}: the file is ${(buf.length / 1048576).toFixed(1)} MB and Supabase Free allows 50 MB per file. The video is kept on this PC (Download Center).`);
  const r = await fetch(url, { method, headers: { 'Content-Type': type, 'x-upsert': 'true', 'cache-control': 'max-age=3600' }, body: buf });
  if (!r.ok) throw new Error(`upload ${name}: ${r.status} ${(await r.text()).slice(0, 160)}`);
  return { name, size: buf.length };
}

/** wait for a worker job, keep the hub lease alive, stop if the person cancelled */
async function follow(jobId, localJobId) {
  for (;;) {
    await sleep(8000);
    const j = await worker('GET', `/api/video-jobs/${localJobId}`);
    const r = await hub('/agent/progress', { jobId, progress: { step: j.step, done: j.progress?.done, total: j.progress?.total, frames: j.frames, state: j.state } }).catch(() => ({}));
    if (r.aiWaiting) serveAi();
    if (r.cancelled) { await worker('POST', `/api/video-jobs/${localJobId}/cancel`).catch(() => {}); return { cancelled: true }; }
    if (['done', 'failed', 'cancelled', 'paused', 'interrupted'].includes(j.state)) return j;
  }
}

const MUSIC_SEEN = path.join(ENGINE, 'agent-music.json'); // which website song this PC already has
async function runJob({ job, project, library, music }) {
  const map = readJSON(MAP, {});
  let localId = map[project.id];
  if (!localId || !fs.existsSync(projectDir(localId))) {
    const np = await worker('POST', '/api/video-projects', { title: project.title, premise: project.premise, format: project.format === 'In This World' ? 'world' : 'town', castIds: project.castIds, worldId: project.worldId, targetSeconds: project.targetSeconds, source: 'online', ...(project.skills?.length ? { skills: project.skills } : {}) });
    localId = np.id; map[project.id] = localId; writeJSON(MAP, map);
  }
  log(`${job.kind} for "${project.title}" (local project ${localId})`);
  // background music: the website's yes/no for this video, with its song (the mixer cuts it at the last frame)
  const useMusic = async () => {
    if (!music) return;
    if (music.enabled && music.song) {
      const seen = readJSON(MUSIC_SEEN, {}), have = await worker('GET', '/api/music');
      if (seen.at !== music.song.at || !have.hasAudio) {
        const r = await fetch(music.song.url);
        if (!r.ok) throw new Error(`could not download the song (${r.status})`);
        await worker('POST', '/api/music/file', Buffer.from(await r.arrayBuffer()), music.song.type);
        writeJSON(MUSIC_SEEN, { at: music.song.at, name: music.song.name });
        log(`song "${music.song.name}" downloaded`);
      }
    }
    await worker('PUT', `/api/video-projects/${localId}`, { music: { enabled: music.enabled, short: 'loop' } });
  };
  // crash recovery: if this PC is still rendering (or was interrupted) for this project, follow or resume that job
  const lp = await worker('GET', `/api/video-projects/${localId}`), cur = lp.job;
  const kindSteps = job.kind === 'preview' ? 'stills' : 'qa';
  // Retry Failed Stage: a failed job of the same kind continues from the step that failed (finished steps are kept),
  // but only while the story is unchanged; an edited story starts the stage again with the new text
  const sameStory = String(lp.script || '').trim() === String(project.script || '').trim();
  let adopt = cur && cur.steps?.includes(kindSteps) && (['queued', 'running', 'interrupted', 'paused'].includes(cur.state) || (cur.state === 'failed' && sameStory) || (cur.state === 'done' && job.attempts > 0)) ? cur : null; // a retried job whose render already finished is uploaded, not rendered again
  // a job that cannot be resumed is started fresh instead (the website's job must never hang waiting for it)
  if (adopt && ['interrupted', 'paused', 'failed'].includes(adopt.state)) { try { await worker('POST', `/api/video-jobs/${adopt.id}/resume`); } catch (e) { log(`could not resume local job ${adopt.id} (${e.message}); starting the stage fresh`); adopt = null; } }
  if (adopt) log(`reattaching to local job ${adopt.id} (${adopt.state})`);
  const fail = async (stage, message) => { const p = readJSON(path.join(projectDir(localId), 'project.json'), {}); await hub('/agent/fail', { jobId: job.id, stage, error: message, durationCheck: p.durationCheck }); log('failed:', message); };
  try {
    if (job.kind === 'preview') {
      if (!adopt) await worker('PUT', `/api/video-projects/${localId}`, { title: project.title, premise: project.premise, castIds: project.castIds, worldId: project.worldId, targetSeconds: project.targetSeconds, script: project.script, ...(project.skills?.length ? { skills: project.skills } : {}), edits: project.edits || {}, ...(project.captions ? { captions: project.captions } : {}), ...(project.voice ? { voice: project.voice } : {}), ...(project.audio ? { audio: project.audio } : {}) });
      if (!adopt) await worker('POST', `/api/video-projects/${localId}/approve`, { what: 'script' });
      const lj = adopt || await worker('POST', '/api/video-jobs', { projectId: localId, what: 'preview' });
      const j = await follow(job.id, lj.id);
      if (j.cancelled) return log('cancelled by the user');
      if (j.state !== 'done') return fail(j.step || 'preview', j.errors?.at(-1)?.message || `job ${j.state}`);
      const p = readJSON(path.join(projectDir(localId), 'project.json'), {});
      const files = [await upload(job.id, 'sheet.jpg', path.join(projectDir(localId), 'out', 'stills', 'sheet.jpg'), 'image/jpeg')];
      await hub('/agent/done', { jobId: job.id, files, durationCheck: p.durationCheck });
      await sendEditor(project.id, localId).catch((e) => log(`editor data not sent: ${e.message}`));
      log('stills uploaded; waiting for approval online');
    } else {
      if (!adopt && project.skills?.length) await worker('PUT', `/api/video-projects/${localId}`, { skills: project.skills }); // the website's current selection
      if (!adopt) await worker('POST', `/api/video-projects/${localId}/approve`, { what: 'stills' });
      if (!adopt) await useMusic();
      const lj = adopt || await worker('POST', '/api/video-jobs', { projectId: localId, what: 'final', website: true });
      const j = await follow(job.id, lj.id);
      if (j.cancelled) return log('cancelled by the user');
      if (j.state !== 'done') return fail(j.step || 'render', j.errors?.at(-1)?.message || `job ${j.state}`);
      const p = readJSON(path.join(projectDir(localId), 'project.json'), {});
      const v = p.versions.at(-1);
      const vd = path.join(projectDir(localId), 'out', 'final', `v${v.v}`);
      const want = [['captioned.mp4', 'video/mp4'], ['clean.mp4', 'video/mp4'], ['thumbnail.png', 'image/png'], ['captions.srt', 'application/x-subrip'], ['captions.json', 'application/json'], ['qa.json', 'application/json']];
      const files = [];
      for (const [n, t] of want) if (fs.existsSync(path.join(vd, n))) files.push(await upload(job.id, n, path.join(vd, n), t));
      // the skill usage record of this project, from execution (selected / loaded skills, versions, scripts run)
      const rec = path.join(projectDir(localId), 'out', 'production-record.json');
      if (fs.existsSync(rec)) files.push(await upload(job.id, 'production-record.json', rec, 'application/json'));
      const dl = await worker('GET', `/api/downloads/${localId}--v${v.v}`).catch(() => null);
      const qa = readJSON(path.join(vd, 'qa.json'), {});
      await hub('/agent/done', { jobId: job.id, files, durationCheck: p.durationCheck, qa: { passed: qa.passed, warnings: (qa.checks || []).filter((c) => c.status === 'warn').length }, video: dl ? { duration: dl.duration, width: dl.width, height: dl.height, fps: dl.fps, size: dl.size } : { duration: v.seconds } });
      await sendEditor(project.id, localId).catch((e) => log(`editor data not sent: ${e.message}`));
      log(`video uploaded (${files.length} files)`);
    }
  } catch (e) { await fail(job.kind, e.message).catch(() => {}); }
}

/** the scene, camera, animation, sound and caption data of a project, for the website's editor (only when it changed) */
const EDITOR_SEEN = path.join(ENGINE, 'agent-editor.json');
async function sendEditor(hubId, localId) {
  const e = await worker('GET', `/api/video-projects/${localId}/editor`).catch(() => null);
  if (!e) return false;
  const stamp = JSON.stringify({ ...e, builtAt: 0 }), seen = readJSON(EDITOR_SEEN, {});
  const hash = String(stamp.length) + ':' + [...stamp].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7);
  if (seen[hubId] === hash) return false;
  await hub('/agent/editor', { projectId: hubId, editor: e });
  seen[hubId] = hash; writeJSON(EDITOR_SEEN, seen);
  return true;
}
async function syncEditors() { let n = 0; for (const [hubId, localId] of Object.entries(readJSON(MAP, {}))) if (fs.existsSync(projectDir(localId)) && await sendEditor(hubId, localId).catch(() => false)) n++; return n; }

let servingAi = false;
async function serveAi() { if (servingAi) return; servingAi = true; try { await serveRelayed(hub, log); } catch (e) { log(`relayed AI request: ${e.message}`); } finally { servingAi = false; } }

/** the installed skills on this PC, without local paths (shown on the website's Skills page) */
async function pcSkills() {
  try { const r = await worker('GET', '/api/skills-hub'); return (r.skills || []).map((k) => ({ name: k.name, title: k.title, description: k.description, version: k.version, commit: k.source?.commit || k.commit || null, enabled: k.enabled, mandatory: k.mandatory, valid: k.valid, problems: k.problems, files: k.files, repo: k.source?.repo || null, url: k.source?.url || null, installedAt: k.installedAt || k.source?.installedAt || null })); }
  catch { return null; }
}
/** character / world edits queued on the website -> this PC's library (the one the renderer uses) */
async function applyLibraryChanges() {
  const { changes } = await hub('/agent/library-changes');
  if (!changes?.length) return false;
  for (const c of changes) {
    try {
      const lib = await worker('GET', '/api/library'), key = c.kind === 'world' ? 'worlds' : 'characters';
      const list = lib[key].filter((x) => x.id !== c.item.id).concat([c.item]);
      const out = await worker('PUT', '/api/library', { [key]: list });
      if (!out[key].some((x) => x.id === c.item.id)) throw new Error(`the library did not accept this ${c.kind}`);
      await hub('/agent/library-result', { id: c.id, ok: true }); log(`${c.kind} "${c.item.name}" saved to the library`);
    } catch (e) { await hub('/agent/library-result', { id: c.id, ok: false, error: e.message }).catch(() => {}); log(`${c.kind} "${c.item?.name}" not saved: ${e.message}`); }
  }
  return true;
}

log(`BloxStash render agent on ${NAME}: hub ${HUB}`);
// Auto Post: once a minute the hub runs posts that are due (uploads a member allowed, checks scheduled ones). Separate
// from the render loop, so a long render never delays a post. The hub does the posting itself: the social tokens never
// come to this PC.
let ticking = false;
setInterval(async () => {
  if (ticking) return; ticking = true;
  try { const r = await hub('/agent/tick'); if (r.ran) log(`auto post: ${r.ran} post(s) handled`); } catch (e) { log(`auto post check: ${e.message}`); } finally { ticking = false; }
}, 60000);
/** installs, updates and removals asked for on the website: one at a time, each result reported back */
async function applyPackages() {
  let any = false;
  for (let i = 0; i < 10; i++) {
    const x = await hub('/agent/packages');
    if (!x.op) break;
    let error = null;
    try {
      let bundle = x.bundle;
      if (x.url) { // a large package is fetched from storage
        const r = await fetch(x.url);
        if (!r.ok) throw new Error(`could not download the package (${r.status})`);
        bundle = Buffer.from(await r.arrayBuffer()).toString('base64');
      }
      await worker('POST', '/api/skills-hub/package', { op: x.op, id: x.id, bundle, source: x.source, enabled: x.enabled });
    }
    catch (e) { error = e.message; }
    await hub('/agent/package-result', { id: x.id, op: x.op, ok: !error, error, stamp: x.stamp });
    log(`package "${x.name}" ${x.op}: ${error ? `failed: ${error}` : 'done'}`);
    any = true;
  }
  return any;
}
let lastLib = 0, first = true, lastEd = 0;
for (;;) {
  try {
    if (await applyLibraryChanges()) lastLib = 0; // edits made on the website: apply them here, then sync at once
    if (await applyPackages()) lastLib = 0; // report the new skill list straight away
    if (Date.now() - lastLib > 10 * 60000) { const lib = await worker('GET', '/api/library'); await hub('/agent/hello', { library: lib, skills: await pcSkills(), music: await worker('GET', '/api/music').catch(() => null), restarted: first }); first = false; lastLib = Date.now(); log('library synced'); }
    if (Date.now() - lastEd > 5 * 60000) { lastEd = Date.now(); const n = await syncEditors(); if (n) log(`editor data sent for ${n} project(s)`); }
    const c = await hub('/agent/claim');
    if (c.aiWaiting) await serveAi();
    if (c.job) await runJob(c);
    else await sleep(c.aiWaiting ? 500 : 8000);
  } catch (e) { log(e.message); await sleep(30000); }
}

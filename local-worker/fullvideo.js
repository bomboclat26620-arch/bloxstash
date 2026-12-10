// "Generate Full Video": one click from the current Video Maker settings to a finished, saved video. It is NOT a second
// pipeline: it writes the story with the story writer when there is none, checks cast and world, then runs ONE job of
// the existing roblox-reels steps (voice -> words -> plan -> sound -> frames -> encode -> captions -> qa; the qa step
// registers the video in the Download Center and makes the thumbnail). Still previews are skipped (they exist only
// for manual review). Progress is read from the real job. A failure keeps every finished stage; "Retry" continues
// from the failed step. A video counts as finished only when the QA step registered a real file.
import fs from 'node:fs';
import path from 'node:path';
import { getProject, saveProject, library, projectDir, scriptLines, now, httpErr } from './projects.js';
import { createJob, getJob, control, jobLog } from './pipeline.js';
import { resolveWorld } from './environment-plan.js';
import { startStoryWriter, storyStatus } from './story-writer.js';
import { listDownloads } from './downloads.js';
import { listProjects } from './projects.js';
import { cleanMusic } from './music.js';

export const STAGES = [
  ['story', 'Generating story'], ['characters', 'Preparing characters'], ['world', 'Preparing world'],
  ['voice', 'Generating voice', ['voice']], ['sync', 'Synchronizing audio (word timing)', ['words']],
  ['plan', 'Planning scenes (shots, camera, acting)', ['plan']], ['scenes', 'Generating 3D scenes (sound mix + frame render)', ['sound', 'frames']],
  ['render', 'Rendering video (assembly)', ['encode']], ['captions', 'Creating captions', ['captions']],
  ['qa', 'Quality checking', ['qa']], ['save', 'Saving final video (library + thumbnail)'],
];
const JOB_STEPS = ['voice', 'words', 'plan', 'sound', 'frames', 'encode', 'captions', 'qa'];
const stageOfStep = (s) => STAGES.find(([, , steps]) => steps?.includes(s))?.[0];
const running = new Map(); // projectId -> promise

// ------------------------------------------------------------------ state (stored in project.json as p.fullRun)
function fresh() { return { state: 'running', startedAt: now(), finishedAt: null, jobId: null, failedStep: null, error: null, result: null, repairs: [], stages: STAGES.map(([key, label]) => ({ key, label, state: 'pending', detail: '', startedAt: null, finishedAt: null })) }; }
function update(id, fn) { const p = getProject(id); p.fullRun = p.fullRun || fresh(); fn(p.fullRun, p); saveProject(p); return p.fullRun; }
const setStage = (id, key, state, detail) => update(id, (r) => { const s = r.stages.find((x) => x.key === key); if (!s) return; if (state === 'running' && !s.startedAt) s.startedAt = now(); if (['done', 'failed', 'skipped'].includes(state)) s.finishedAt = now(); s.state = state; if (detail !== undefined) s.detail = String(detail).slice(0, 600); });
const fail = (id, key, msg, extra = {}) => update(id, (r) => { const s = r.stages.find((x) => x.key === key); if (s) { s.state = 'failed'; s.detail = String(msg).slice(0, 600); s.finishedAt = now(); } r.state = 'failed'; r.error = { stage: key, message: String(msg) }; r.finishedAt = now(); Object.assign(r, extra); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// numbers as words (the narration rule): a safe automatic repair for digits in an AI-written or typed script
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
function words(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : '');
  if (n < 1000) return ONES[Math.floor(n / 100)] + ' hundred' + (n % 100 ? ' ' + words(n % 100) : '');
  if (n < 1000000) return words(Math.floor(n / 1000)) + ' thousand' + (n % 1000 ? ' ' + words(n % 1000) : '');
  return words(Math.floor(n / 1000000)) + ' million' + (n % 1000000 ? ' ' + words(n % 1000000) : '');
}
export const spellNumbers = (t) => String(t).replace(/\$(\d[\d,]*)/g, (_, d) => `${words(Number(d.replace(/,/g, '')))} dollars`).replace(/\b\d{1,3}(,\d{3})+\b|\b\d+\b/g, (d) => { const n = Number(d.replace(/,/g, '')); return n < 1e9 ? words(n) : d; });

function approve(id, by) {
  const p = getProject(id);
  const lines = scriptLines(p);
  if (!lines.length) throw new Error('There is no script.');
  if (lines.some((l) => /\d/.test(l))) throw new Error('The script still has digits after the automatic repair.');
  p.stages = { ...(p.stages || {}), script_approved: { state: 'done', at: now(), by } };
  fs.writeFileSync(path.join(projectDir(p.id), 'story', 'script.txt'), lines.join('\n') + '\n');
  saveProject(p);
}
async function waitWriter(id, timeoutMs = 6 * 60000) {
  const t0 = Date.now();
  for (;;) {
    const st = storyStatus(id);
    if (!st || st.state !== 'running') return st;
    if (Date.now() - t0 > timeoutMs) return { state: 'failed', error: 'The story writer did not finish in 6 minutes.' };
    await sleep(1500);
  }
}

// ------------------------------------------------------------------ the run
export function status(id) {
  const p = getProject(id);
  const r = p.fullRun || null;
  if (!r) return { state: 'none', stages: STAGES.map(([key, label]) => ({ key, label, state: 'pending' })) };
  let job = null;
  if (r.jobId) { try { const j = getJob(r.jobId); job = { id: j.id, state: j.state, step: j.step, progress: j.progress, frames: j.frames, errors: j.errors, startedAt: j.startedAt }; } catch { /* job file gone */ } }
  // an estimate only where it is measured: the frame render's own rate since the frame stage started
  let eta = null;
  const sc = r.stages.find((s) => s.key === 'scenes');
  if (job?.frames?.kind === 'frames' && job.frames.done > 30 && sc?.startedAt) {
    const fps = job.frames.done / Math.max(1, (Date.now() - Date.parse(sc.startedAt)) / 1000);
    if (fps > 0) eta = { stage: 'scenes', seconds: Math.round((job.frames.total - job.frames.done) / fps), basis: `measured ${fps.toFixed(2)} frames/s` };
  }
  return { ...r, job, eta, active: running.has(id) };
}

export function start(id, { via = 'auto', retry = false, ns = null } = {}) {
  if (running.has(id)) throw httpErr(409, 'Generate Full Video is already running for this project.');
  const p0 = getProject(id);
  const live = p0.fullRun?.jobId ? (() => { try { return getJob(p0.fullRun.jobId); } catch { return null; } })() : null;
  if (live && ['queued', 'running', 'paused'].includes(live.state)) throw httpErr(409, `This project's video job is ${live.state}. Resume or cancel it first.`);
  const from = retry && p0.fullRun?.failedStep && JOB_STEPS.includes(p0.fullRun.failedStep) ? p0.fullRun.failedStep : null;
  update(id, (r) => {
    if (retry && p0.fullRun) { r.state = 'running'; r.error = null; r.finishedAt = null; for (const s of r.stages) if (s.state === 'failed' || (s.state === 'pending')) { s.state = 'pending'; s.detail = ''; } }
    else Object.assign(r, fresh());
  });
  const work = run(id, { via, from, ns }).catch((e) => fail(id, 'story', e.message)).finally(() => running.delete(id));
  running.set(id, work);
  return status(id);
}

async function run(id, { via, from, ns }) {
  let p = getProject(id);
  // ---- 1 story (only when there is none; an existing script is used as it is)
  if (!from) {
    setStage(id, 'story', 'running', p.script ? 'Using the current script' : 'Writing the story with your AI provider (roblox-in-this-town + roblox-reels rules)');
    if (!scriptLines(p).length) {
      let st;
      try { st = await startStoryWriter(id, 'generate', via, ns); } catch (e) { return fail(id, 'story', `${e.message} Add a key in Connect AI (Groq, Gemini, OpenAI or the Anthropic API) or type the script yourself.`); }
      if (st.state === 'failed') return fail(id, 'story', `${st.error || 'The story writer failed.'} ${st.diagnostic?.kind === 'not_configured' ? 'Connect an AI provider in Connect AI (a free Groq or Gemini key works), or type the script yourself.' : ''}`.trim());
      st = await waitWriter(id);
      if (st?.state !== 'done') return fail(id, 'story', `Story writer: ${st?.error || st?.state || 'no answer'}. Your premise and settings are unchanged; press Retry.`);
    }
    p = getProject(id);
    if (scriptLines(p).some((l) => /\d/.test(l))) { p.script = scriptLines(p).map(spellNumbers).join('\n'); saveProject(p); update(id, (r) => r.repairs.push({ at: now(), what: 'numbers in the script written as words (narration rule)' })); }
    p = getProject(id);
    const lines = scriptLines(p), wc = lines.join(' ').split(/\s+/).filter(Boolean).length;
    if (lines.length < 6 || wc < 80) return fail(id, 'story', `The script is too short to make a 50-60 s video (${lines.length} lines, ${wc} words). Write more, or clear it and press Generate Full Video to have your AI provider write it.`);
    try { approve(id, 'Generate Full Video (one click)'); } catch (e) { return fail(id, 'story', e.message); }
    setStage(id, 'story', 'done', `${lines.length} lines, ${wc} words${p.storyMeta?.provider ? ` · written by ${p.storyMeta.provider}` : ' · your script'}`);

    // ---- 2 characters: the saved looks of the selected cast (the same CharacterFactory renders them)
    setStage(id, 'characters', 'running');
    const lib = library();
    p = getProject(id);
    let cast = p.castIds.map((c) => lib.characters.find((x) => x.id === c)).filter(Boolean);
    if (!cast.length) { const def = lib.characters.slice(0, 2); p.castIds = def.map((c) => c.id); saveProject(p); cast = def; update(id, (r) => r.repairs.push({ at: now(), what: `no cast selected: used ${def.map((c) => c.name).join(' and ')}` })); }
    if (!cast.length) return fail(id, 'characters', 'Your character library is empty. Add a character on the Characters page.');
    const noLook = cast.filter((c) => !c.look || !c.look.skin);
    if (noLook.length) return fail(id, 'characters', `These characters have no saved appearance: ${noLook.map((c) => c.name).join(', ')}. Open them on the Characters page and Save.`);
    setStage(id, 'characters', 'done', `${cast.map((c) => `${c.name} (${c.look.archetype || 'story'}, ${c.look.hairStyle || 'short'} hair)`).join(', ')} · saved looks, no outlines`);

    // ---- 3 world
    setStage(id, 'world', 'running');
    const { world, environmentPlan } = resolveWorld(p, lib, p.script);
    if (!world) return fail(id, 'world', 'There is no world in your library. Create one on the Worlds page.');
    if (environmentPlan) { p.environmentPlan = environmentPlan; saveProject(p); }
    p = getProject(id);
    // music: the project's own choice (default NO); one click never asks, it uses what Video Maker shows
    if (p.music && !p.music.decided) { p.music = cleanMusic({ ...p.music, decided: true }, p.music); saveProject(p); }
    setStage(id, 'world', 'done', `${world.name} · ${(world.locations || []).length} places · lighting ${world.lighting?.time || 'day'} · music ${p.music?.enabled ? 'on' : 'off'}`);
  }

  // ---- 4-11: one job of the existing pipeline steps; on a length miss, one Fit Length repair then retry from voice
  let steps = from ? JOB_STEPS.slice(JOB_STEPS.indexOf(from)) : JOB_STEPS;
  for (let attempt = 0; ; attempt++) {
    let job;
    try { job = createJob(id, steps, { oneClick: true }); } catch (e) { return fail(id, stageOfStep(steps[0]) || 'voice', e.message); }
    update(id, (r) => { r.jobId = job.id; r.failedStep = null; });
    const res = await follow(id, job.id);
    if (res.state === 'done') break;
    if (res.state === 'cancelled') return update(id, (r) => { r.state = 'cancelled'; r.finishedAt = now(); });
    const err = res.errors?.slice(-1)[0] || {};
    const lengthMiss = err.step === 'voice' && /outside the 50-60 s rule/.test(err.message || '');
    if (lengthMiss && attempt < 2) {
      setStage(id, 'voice', 'running', `Length repair ${attempt + 1}: ${err.message.split('(')[0].trim()} -> Fit Length with your AI provider`);
      update(id, (r) => r.repairs.push({ at: now(), what: `voice length outside 50-60 s: Fit Length rewrite #${attempt + 1}` }));
      try {
        const st0 = await startStoryWriter(id, 'fit', via, ns);
        const st = st0.state === 'running' ? await waitWriter(id) : st0;
        if (st?.state !== 'done') return fail(id, 'voice', `${err.message} Automatic Fit Length did not succeed: ${st?.error || st?.state}. Edit the script length and press Retry.`, { failedStep: 'voice' });
        const q = getProject(id); if (scriptLines(q).some((l) => /\d/.test(l))) { q.script = scriptLines(q).map(spellNumbers).join('\n'); saveProject(q); }
        approve(id, 'Generate Full Video (after automatic Fit Length)');
      } catch (e) { return fail(id, 'voice', `${err.message} Automatic repair failed: ${e.message}`, { failedStep: 'voice' }); }
      steps = JOB_STEPS; continue;
    }
    // a caption wider than the Shorts safe zone: narrow the caption width a step and redo only the captions (twice at most)
    const capMiss = err.step === 'captions' && /safe zone/i.test(err.message || '');
    const q0 = getProject(id);
    if (capMiss && attempt < 3 && (q0.captions?.maxWidth ?? 0.64) > 0.53) {
      const from0 = q0.captions.maxWidth ?? 0.64, to0 = +Math.max(0.52, from0 - 0.06).toFixed(2);
      q0.captions = { ...q0.captions, maxWidth: to0 }; saveProject(q0);
      update(id, (r) => r.repairs.push({ at: now(), what: `caption outside the Shorts safe zone: caption width ${from0} -> ${to0}, captions redone` }));
      steps = JOB_STEPS.slice(JOB_STEPS.indexOf('captions')); continue;
    }
    return fail(id, stageOfStep(err.step) || 'voice', err.message || `The job ${res.state}.`, { failedStep: err.step || null });
  }

  // ---- 11 saved: only when the QA step registered a real file in the Download Center
  setStage(id, 'save', 'running');
  const p2 = getProject(id);
  const v = (p2.versions || []).slice(-1)[0];
  const file = v && path.join(projectDir(id), v.captioned || '');
  const entry = v && listDownloads(listProjects).find((d) => d.projectId === id && d.version === v.v);
  const thumb = v && fs.existsSync(path.join(projectDir(id), 'out', 'final', `v${v.v}`, 'thumbs', 'thumbnail.json'));
  if (!v || !fs.existsSync(file) || !entry || entry.status !== 'completed') return fail(id, 'save', `The render finished but no completed video was registered${entry?.error ? `: ${entry.error}` : ''}. See the QA report and logs.`);
  setStage(id, 'save', 'done', `v${v.v} · ${v.seconds} s · ${v.preset} · in My Videos, Home, Download Center, Remake and Schedule${thumb ? ' · thumbnail saved' : ' · thumbnail not made (the video is fine)'}`);
  update(id, (r) => { r.state = 'done'; r.finishedAt = now(); r.result = { version: v.v, seconds: v.seconds, file: v.captioned, downloadId: entry.id, thumbnail: thumb }; });
}

/** mirrors the real job into the stage list until the job ends (or pauses: then it keeps waiting for resume/cancel) */
async function follow(id, jobId) {
  let last = null;
  for (;;) {
    let j; try { j = getJob(jobId); } catch { await sleep(1500); continue; }
    if (j.step && j.step !== last) {
      const key = stageOfStep(j.step);
      update(id, (r) => {
        const order = STAGES.map(([k]) => k);
        for (const s of r.stages) {
          const i = order.indexOf(s.key), ki = order.indexOf(key);
          if (i < ki && ['running', 'pending'].includes(s.state) && i >= 3) { s.state = 'done'; s.finishedAt = s.finishedAt || now(); }
          if (s.key === key && s.state !== 'running') { s.state = 'running'; s.startedAt = s.startedAt || now(); s.detail = ''; }
        }
      });
      last = j.step;
    }
    const keyNow = stageOfStep(j.step || last);
    if (keyNow && j.frames && j.step === 'frames') setStage(id, keyNow, 'running', `frame ${j.frames.done} of ${j.frames.total}`);
    if (j.state === 'paused') update(id, (r) => { r.state = 'paused'; });
    else if (j.state === 'running' || j.state === 'queued') update(id, (r) => { if (r.state === 'paused') r.state = 'running'; });
    if (['done', 'failed', 'cancelled', 'interrupted'].includes(j.state)) {
      if (j.state === 'done') update(id, (r) => { for (const s of r.stages) if (['voice', 'sync', 'plan', 'scenes', 'render', 'captions', 'qa'].includes(s.key) && s.state !== 'done') { s.state = 'done'; s.finishedAt = now(); } });
      return j;
    }
    await sleep(1500);
  }
}

export function act(id, action) {
  const p = getProject(id);
  const jobId = p.fullRun?.jobId;
  if (!jobId) throw httpErr(409, 'No video job has started yet.');
  const j = control(jobId, action);
  if (action === 'cancel') update(id, (r) => { r.state = 'cancelled'; r.finishedAt = now(); });
  return { ...status(id), job: j };
}
export const logs = (id) => { const p = getProject(id); return { log: p.fullRun?.jobId ? jobLog(p.fullRun.jobId) : '' }; };
// a worker restart ends any in-memory run: show it as interrupted (Retry continues from the unfinished step)
export function recoverRuns() {
  for (const p0 of listProjects()) {
    if (p0.fullRun?.state === 'running' || p0.fullRun?.state === 'paused') {
      const p = getProject(p0.id);
      let st = null; try { st = p.fullRun.jobId ? getJob(p.fullRun.jobId) : null; } catch { st = null; }
      if (st && ['queued', 'running'].includes(st.state)) continue;
      const step = st?.step || st?.errors?.slice(-1)[0]?.step || null;
      p.fullRun.state = 'failed'; p.fullRun.failedStep = JOB_STEPS.includes(step) ? step : null;
      for (const s of p.fullRun.stages) if (s.state === 'running') { s.state = 'failed'; s.detail = 'interrupted by a worker restart'; s.finishedAt = now(); }
      p.fullRun.error = { stage: stageOfStep(step) || 'story', message: 'The video worker restarted during Generate Full Video. Finished stages are kept; press Retry to continue.' };
      saveProject(p);
    }
  }
}

// BloxStash Video Maker on the Roblox Reels engine (local worker -> three.js in Remotion -> ffmpeg -> captions -> QA).
// Every status shown here comes from the worker (/api/...). The preview is the real BxStory composition in
// @remotion/player; the final MP4 comes only from the worker's render.
// story writing runs in the worker (Claude Code skills or a Connect AI provider kept server-side), not in the browser

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const opt = (list, cur, label = (x) => x) => list.map((x) => { const v = Array.isArray(x) ? x[0] : x; const l = Array.isArray(x) ? x[1] : label(x); return `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(l)}</option>`; }).join('');
const fmt = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
const KOKORO = [['am_puck', 'Puck (male, lively)'], ['am_michael', 'Michael (male)'], ['am_fenrir', 'Fenrir (male)'], ['af_heart', 'Heart (female)'], ['af_bella', 'Bella (female)'], ['af_nicole', 'Nicole (female)'], ['bm_george', 'George (British male)'], ['bf_emma', 'Emma (British female)']];
const POSES = ['idle', 'wave', 'point', 'armsUp', 'shrug', 'facepalm', 'cross', 'cheer', 'think'];
const EXPRS = ['neutral', 'smile', 'smug', 'grin', 'suspicious', 'proud', 'shocked', 'awe', 'nervous', 'bored', 'wink', 'worried'];

async function api(path, { method = 'GET', body, raw } = {}) {
  const res = await fetch(path, { method, headers: raw ? { 'Content-Type': raw.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(raw.name || ''), 'X-BloxStash': '1' } : { 'Content-Type': 'application/json', 'X-BloxStash': '1' }, body: raw || (body !== undefined ? JSON.stringify(body) : undefined) });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
  return data;
}
const fileUrl = (id, rel) => `/api/video-projects/${encodeURIComponent(id)}/files/${rel.split('/').map(encodeURIComponent).join('/')}`;

let V = null;
export function unmountReels() {
  if (!V) return;
  stashDraft(); flushSave({ keepalive: true }); // leaving the page never drops typing
  window.removeEventListener('beforeunload', V.onUnload);
  clearInterval(V.timer);
  V.preview?.destroy();
  V = null;
}
export function reelsPage() { return '<div id="vmRoot" class="vm"><div class="card">Connecting to the video worker…</div></div>'; }

export async function mountReels(root, ui) {
  unmountReels();
  const wantTab = localStorage.getItem('vm.tab'); localStorage.removeItem('vm.tab');
  V = { root, ui, dirty: {}, save: {}, via: localStorage.getItem('vm.via') || 'auto', tab: (wantTab && wantTab !== 'projects' ? wantTab : null) || (localStorage.getItem('vm.lastTab') !== 'projects' && localStorage.getItem('vm.lastTab')) || 'story', projCollapsed: localStorage.getItem('vm.projCollapsed') === '1', makeOpen: localStorage.getItem('vm.makeOpen') !== '0', projSearch: '', projSort: localStorage.getItem('vm.projSort') || 'edited', skillDraft: {}, projectId: localStorage.getItem('vm.project') || null, p: null, plan: null, words: null, caps: null, lib: null, status: null, sel: null, frame: 0, preview: null, previewKey: '' };
  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('input', onInput);
  V.onUnload = () => { stashDraft(); flushSave({ keepalive: true }); };
  window.addEventListener('beforeunload', V.onUnload);
  await refresh(true);
  V && (V.timer = setInterval(() => {
    const busy = (V?.p?.job && ['queued', 'running'].includes(V.p.job.state)) || V?.p?.storyWriter?.state === 'running' || ['running', 'paused'].includes(V?.full?.state) || V?.full?.active;
    if (busy) refresh(false);
  }, 2500));
}

async function refresh(full) {
  if (!V) return;
  try {
    if (full || !V.lib) [V.lib, V.status, V.projects, V.skills] = await Promise.all([api('/api/library'), api('/api/engine/status'), api('/api/video-projects'), api('/api/skills')]);
    else V.projects = await api('/api/video-projects');
    const keep = (v) => Promise.resolve(v);
    [V.style, V.eng, V.ai, V.pskills, V.music] = await Promise.all([
      full || !V.style ? api('/api/engine/style') : keep(V.style),
      full || !V.eng ? api('/api/engine/settings').catch((e) => { console.warn('engine settings', e); return null; }) : keep(V.eng),
      full || !V.ai || V.aiStale ? api('/api/ai/providers').catch(() => null) : keep(V.ai),
      full || !V.pskills || V.pskillsStale ? api('/api/skills/production').catch(() => V.pskills || null) : keep(V.pskills),
      full || !V.music || V.musicStale ? api('/api/music').catch(() => null) : keep(V.music),
    ]);
    V.aiStale = false; V.pskillsStale = false; V.musicStale = false;
    const prevId = V.p?.id, wasWriting = V.p?.storyWriter?.state === 'running';
    if (V.projectId && !V.projects.some((p) => p.id === V.projectId)) {
      // only a real 404 means it is gone (a save in progress or a worker restart must not switch projects)
      const r = await fetch(`/api/video-projects/${encodeURIComponent(V.projectId)}`, { headers: { 'X-BloxStash': '1' } }).catch(() => null);
      if (r && r.status === 404) V.projectId = null; else if (r?.ok) { const keep = await r.json(); V.projects = [keep, ...V.projects]; }
    }
    if (!V.projectId && V.projects[0]) V.projectId = V.projects[0].id;
    const fullWas = V.full?.state;
    [V.p, V.record, V.full] = V.projectId ? await Promise.all([api(`/api/video-projects/${V.projectId}`), api(`/api/video-projects/${V.projectId}/production-record`).catch(() => null), api(`/api/video-projects/${V.projectId}/full`).catch(() => null)]) : [null, null, null];
    if (fullWas && fullWas !== V.full?.state && V.full?.state === 'done') { V.ui.toast(`Full video ready: v${V.full.result?.version} saved to My Videos and the Download Center`); }
    if (fullWas === 'running' && V.full?.state === 'failed') V.ui.toast(`Generate Full Video stopped at "${V.full.error?.stage}": see the progress panel`);
    if (V.p && V.p.id !== prevId) { V.dirty = {}; restoreLocalDraft(); }
    if (wasWriting && V.p?.storyWriter?.state !== 'running') { V.aiStale = true; const st = V.p?.storyWriter?.state; V.ui.toast(st === 'done' ? 'New story version ready: review it, then approve' : st === 'failed' ? 'Story generation failed: your work is unchanged (details in the Story tab)' : 'Story writer stopped'); }
    if (V.p?.hasPlan) {
      const stamp = V.p.stages?.plan?.at || '';
      if (V.planStamp !== stamp) {
        V.plan = await api(`/api/video-projects/${V.projectId}/plan`);
        V.words = await fetch(fileUrl(V.projectId, 'story/voice/words.json')).then((r) => (r.ok ? r.json() : null)).catch(() => null);
        V.planStamp = stamp;
      }
    } else { V.plan = null; V.words = null; V.planStamp = null; }
    const last = V.p?.versions?.at(-1);
    if (!V) return;
    V.caps = last ? await fetch(fileUrl(V.projectId, `out/final/v${last.v}/captions.json`)).then((r) => (r.ok ? r.json() : null)).catch(() => null) : null;
  } catch (e) {
    if (!V) return; // page left while loading
    V.root.innerHTML = `<div class="card error-card"><h2>Video worker not reachable</h2><p>${esc(e.message)}</p><p>Start it from the project folder:</p><pre>npm run worker</pre></div>`;
    return;
  }
  render();
}

// ------------------------------------------------------------------ render
function render() {
  if (!V) return;
  const keepScroll = V.root.querySelector('.vm-left-body')?.scrollTop || 0;
  const focus = captureFocus();
  const p = V.p;
  const reels = V.skills?.find((s) => s.name === 'roblox-reels');
  V.root.innerHTML = `
  <div class="vm-studio">
    <div class="vm-toolbar card">
      <b class="vm-title">${esc(p?.title || 'No project')}</b>
      ${p ? `<span class="pill">${esc(p.format)}</span><span class="pill">${esc(p.status)}</span>` : ''}
      <div class="vm-transport">
        <button class="btn small" data-a="play" ${V.plan ? '' : 'disabled'}>▶ Play</button>
        <button class="btn small ghost" data-a="pause" ${V.plan ? '' : 'disabled'}>❚❚ Pause</button>
        <button class="btn small ghost" data-a="stop" ${V.plan ? '' : 'disabled'}>■ Stop</button>
        <button class="btn small ghost" data-a="full" ${V.plan ? '' : 'disabled'}>⛶ Fullscreen</button>
        <span class="vm-time" id="vmTime">${V.plan ? `${fmt(0)} / ${fmt(V.plan.totalFrames / V.plan.fps)}` : '—'}</span>
      </div>
      ${p ? genFullButton() : ''}
      <span class="vm-spacer"></span>
      ${reels && !reels.enabled ? '<span class="badge bad">Roblox Reels skill disabled</span>' : ''}
      ${jobBadge(p?.job)}
    </div>
    <div class="vm-body ${V.projCollapsed ? 'proj-collapsed' : ''}">
      <aside class="vm-projects card ${V.projCollapsed ? 'collapsed' : ''}" aria-label="Projects">${projectsHTML()}</aside>
      <aside class="vm-left card">
        <div class="vm-tabs">${[['story', 'Story'], ['characters', 'Characters'], ['worlds', 'Worlds'], ['style', 'Style'], ['scenes', 'Scene List'], ['camera', 'Camera'], ['animation', 'Animation'], ['audio', 'Audio'], ['skills', `Production Skills (${skillSel().length})`], ['captions', 'Captions'], ['export', 'Export'], ['engine', 'Engine']].map(([k, l]) => `<button class="${V.tab === k ? 'on' : ''}" data-a="tab" data-v="${k}">${l}</button>`).join('')}</div>
        <div class="vm-left-body">${leftHTML()}</div>
      </aside>
      <section class="vm-center">
        <div class="vm-preview" id="vmPreview">${V.plan ? '' : previewPlaceholder()}</div>
        ${V.full && V.full.state !== 'none' ? fullHTML(V.full) : ''}
        ${p?.job && p.job.id !== V.full?.jobId ? progressHTML(p.job) : ''}
        ${p ? makeHTML(p) : ''}
      </section>
      <aside class="vm-right card">${rightHTML()}</aside>
    </div>
    <div class="vm-timeline card" id="vmTimeline">${timelineHTML()}</div>
  </div>`;
  const lb = V.root.querySelector('.vm-left-body');
  if (lb) lb.scrollTop = keepScroll;
  reapplyDirty(focus);
  mountPreviewIfNeeded();
}

function jobBadge(j) {
  if (!j) return '';
  const cls = j.state === 'done' ? 'ok' : j.state === 'failed' ? 'bad' : 'warn';
  return `<span class="badge ${cls}">Job ${esc(j.state)}${j.step ? ` · ${esc(j.step)}` : ''}</span>`;
}
function progressHTML(j) {
  const fr = j.frames;
  const k = fr ? fr.done / Math.max(1, fr.total) : j.progress.done / Math.max(1, j.progress.total);
  return `<div class="vm-progress card">
    <div class="row"><b>${esc(j.state === 'running' ? `Working: ${j.step}` : `Last job: ${j.state}`)}</b><span class="fine">step ${Math.min(j.progress.done + (j.state === 'running' ? 1 : 0), j.progress.total)} of ${j.progress.total}: ${j.steps.map(esc).join(' → ')}</span></div>
    ${fr ? `<div class="progress-track"><div style="width:${(k * 100).toFixed(1)}%"></div></div><span class="fine">${fr.kind === 'stills' ? 'Stills' : 'Frames'} ${fr.done} of ${fr.total} (${(k * 100).toFixed(0)} %)</span>` : ''}
    ${j.errors?.length ? `<p class="callout bad">${esc(j.errors.at(-1).message)}</p>` : ''}
    <div class="row wrap">
      <button class="btn tiny ghost" data-a="job" data-v="pause" ${j.state === 'running' ? '' : 'disabled'}>Pause</button>
      <button class="btn tiny ghost" data-a="job" data-v="resume" ${['paused', 'failed', 'interrupted'].includes(j.state) ? '' : 'disabled'}>Resume</button>
      <button class="btn tiny danger" data-a="job" data-v="cancel" ${['running', 'queued'].includes(j.state) ? '' : 'disabled'}>Cancel</button>
      <button class="btn tiny ghost" data-a="logs">View logs</button>
    </div>
  </div>`;
}
// ------------------------------------------------------------------ Generate Full Video (worker: fullvideo.js)
const fullBusy = () => ['running', 'paused'].includes(V?.full?.state) || V?.full?.active;
function genFullButton(wide = false) {
  return `<button class="btn vm-genfull" data-a="genfull" ${fullBusy() ? 'disabled' : ''} ${wide ? 'style="width:100%"' : ''} title="Story (if missing), voice, timing, shots, 3D render, captions, QA and save in one click">${fullBusy() ? 'GENERATING…' : 'GENERATE FULL VIDEO'}</button>`;
}
const ST_ICON = { done: '✓', running: '●', failed: '✕', pending: '○', skipped: '–' };
function fullHTML(r) {
  const cur = r.stages.find((x) => x.state === 'running') || r.stages.find((x) => x.state === 'failed');
  const doneN = r.stages.filter((x) => x.state === 'done').length;
  const j = r.job, fr = j?.frames?.kind === 'frames' && j.step === 'frames' ? j.frames : null;
  const head = r.state === 'done' ? `<b class="ok-t">Finished: v${r.result?.version} (${r.result?.seconds} s) saved</b>` : r.state === 'failed' ? `<b class="bad-t">Stopped at: ${esc(r.stages.find((x) => x.key === r.error?.stage)?.label || r.error?.stage)}</b>` : r.state === 'cancelled' ? '<b>Cancelled</b>' : r.state === 'paused' ? `<b>Paused at: ${esc(cur?.label || '')}</b>` : `<b>${esc(cur?.label || 'Starting…')}</b>`;
  return `<div class="vm-full card">
    <div class="row wrap"><span class="eyebrow">GENERATE FULL VIDEO</span>${head}<span class="fine">${doneN} of ${r.stages.length} stages done${j ? ` · job ${esc(j.state)}${j.step ? ' · step ' + esc(j.step) : ''}` : ''}</span></div>
    ${fr ? `<div class="progress-track"><div style="width:${(100 * fr.done / Math.max(1, fr.total)).toFixed(1)}%"></div></div><p class="fine">3D render: frame ${fr.done} of ${fr.total} (real count from the renderer)${r.eta ? ` · about ${Math.max(1, Math.round(r.eta.seconds / 60))} min left for the frames (${esc(r.eta.basis)})` : ''}</p>` : ''}
    <ol class="vm-full-stages">${r.stages.map((x, i) => `<li class="st-${x.state}"><span>${ST_ICON[x.state] || '○'}</span><b>${i + 1}. ${esc(x.label)}</b>${x.detail ? ` <small>${esc(x.detail)}</small>` : ''}${x.startedAt && x.finishedAt ? ` <small class="fine">${Math.max(1, Math.round((Date.parse(x.finishedAt) - Date.parse(x.startedAt)) / 1000))} s</small>` : ''}</li>`).join('')}</ol>
    ${r.error ? `<div class="callout bad"><b>Error:</b> ${esc(r.error.message)}<br><span class="fine">Finished stages are kept. Retry continues from the failed step${r.failedStep ? ` (${esc(r.failedStep)})` : ''}.</span></div>` : ''}
    ${r.repairs?.length ? `<p class="fine">Automatic repairs: ${r.repairs.map((x) => esc(x.what)).join(' · ')}</p>` : ''}
    <div class="row wrap">
      <button class="btn tiny ghost" data-a="fullctl" data-v="pause" ${j && ['running', 'queued'].includes(j.state) ? '' : 'disabled'} title="Stops after the current step; frames already rendered are kept">Pause</button>
      <button class="btn tiny ghost" data-a="fullctl" data-v="resume" ${j?.state === 'paused' ? '' : 'disabled'}>Resume</button>
      <button class="btn tiny danger" data-a="fullctl" data-v="cancel" ${j && ['running', 'queued', 'paused'].includes(j.state) ? '' : 'disabled'}>Cancel</button>
      <button class="btn tiny ghost" data-a="fulllogs" ${r.jobId ? '' : 'disabled'}>View logs</button>
      ${['failed', 'cancelled'].includes(r.state) ? '<button class="btn tiny" data-a="fullretry">Retry</button>' : ''}
      ${r.state === 'done' ? '<button class="btn tiny" data-a="fullopen">Open in Download Center</button>' : ''}
    </div></div>`;
}
function previewPlaceholder() {
  const sheet = V.p?.stills?.includes('out/stills/sheet.jpg');
  return `<div class="vm-empty"><p>${V.p ? 'No 3D plan yet. Press GENERATE FULL VIDEO to get the finished video in one click, or approve the story and use "Generate preview" to review still previews first.' : 'Create a project to start.'}</p>${sheet ? `<img src="${fileUrl(V.projectId, 'out/stills/sheet.jpg')}?t=${Date.now()}">` : ''}</div>`;
}

function mountPreviewIfNeeded() {
  const el = V.root.querySelector('#vmPreview');
  if (!V.plan && V.preview) { V.preview.destroy(); V.preview = null; V.previewEl = null; V.previewKey = ''; } // no plan (new or other project): no player ticking
  if (!el || !V.plan) return;
  const key = `${V.projectId}|${V.planStamp}`;
  if (V.preview && V.previewKey === key && V.previewEl?.isConnected) return;
  if (V.preview && V.previewEl && !V.previewEl.isConnected && V.previewKey === key) {
    el.replaceWith(V.previewEl); // keep the running player across re-renders
    return;
  }
  V.preview?.destroy();
  V.previewKey = key;
  V.previewEl = el;
  const audio = V.p.stages?.sound?.state === 'done' ? fileUrl(V.projectId, 'audio/mix.wav') : V.p.stages?.voice?.state === 'done' ? fileUrl(V.projectId, 'story/voice/voice_t.wav') : undefined;
  import('../../video-engine/preview/mount.tsx').then(({ mountPreview }) => {
    if (!V || V.previewEl !== el) return;
    V.preview = mountPreview(el, V.plan, audio, (f) => {
      if (!V || !V.plan) return;
      V.frame = f;
      const t = V.root.querySelector('#vmTime');
      if (t) t.textContent = `${fmt(f / V.plan.fps)} / ${fmt(V.plan.totalFrames / V.plan.fps)}`;
      const ph = V.root.querySelector('#vmPlayhead');
      if (ph) ph.style.left = `${(f / V.plan.totalFrames) * 100}%`;
    });
  }).catch((e) => { el.innerHTML = `<div class="vm-empty"><p class="callout bad">Preview failed to load: ${esc(e.message)}</p></div>`; });
}

// ------------------------------------------------------------------ left panel
// ------------------------------------------------------------------ Projects panel (own scroll, collapsible, search)
const ago = (iso) => { if (!iso) return ''; const s = (Date.now() - Date.parse(iso)) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : new Date(iso).toLocaleDateString(); };
function storyState(x) { return x.stages?.script_approved?.state === 'done' ? ['Story approved', 'ok'] : x.storyWriter?.state === 'running' ? ['Writing…', 'warn'] : String(x.script || '').trim() ? ['Story written', 'warn'] : ['No story yet', '']; }
function renderState(x) {
  const last = (x.versions || []).at(-1), j = x.job;
  if (j && ['queued', 'running'].includes(j.state)) return [`Rendering${j.step ? ` · ${j.step}` : ''}`, 'warn'];
  if (j && j.state === 'failed') return ['Render failed', 'bad'];
  if (last) return last.passed ? [`v${last.v} ready`, 'ok'] : [`v${last.v} QA failed`, 'bad'];
  if (x.stages?.stills?.state === 'done') return ['Stills ready', 'warn'];
  return ['Not rendered', ''];
}
function projectThumb(x) {
  const last = (x.versions || []).filter((v) => v.passed).at(-1);
  if (last) return fileUrl(x.id, `out/final/v${last.v}/thumbnail.png`);
  return x.stages?.stills?.state === 'done' ? fileUrl(x.id, 'out/stills/s_0000.jpg') : null;
}
function projectList() {
  const q = V.projSearch.trim().toLowerCase();
  const list = V.projects.filter((x) => !q || `${x.title} ${x.premise || ''} ${x.format}`.toLowerCase().includes(q));
  const by = { edited: (a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)), created: (a, b) => String(b.createdAt).localeCompare(String(a.createdAt)), name: (a, b) => a.title.localeCompare(b.title), status: (a, b) => renderState(a)[0].localeCompare(renderState(b)[0]) };
  return list.sort(by[V.projSort] || by.edited);
}
function projectCards() {
  const list = projectList();
  return list.map((x) => { const th = projectThumb(x), [ss, sc] = storyState(x), [rs, rc] = renderState(x);
    return `<div class="vm-pcard ${x.id === V.projectId ? 'on' : ''}" data-a="pick" data-id="${esc(x.id)}" role="button" tabindex="0" aria-current="${x.id === V.projectId}">
      <div class="vm-pthumb">${th ? `<img src="${th}" alt="" loading="lazy" onerror="this.remove()">` : ''}<span>${esc((x.title || '?').slice(0, 1))}</span></div>
      <div class="vm-pinfo"><b title="${esc(x.title)}">${esc(x.title)}</b><small>${esc(x.format)} · ${esc(ago(x.updatedAt || x.createdAt))}</small>
        <span class="vm-pbadges"><span class="badge ${sc}">${esc(ss)}</span><span class="badge ${rc}">${esc(rs)}</span></span></div>
      <span class="vm-pacts"><button class="icon-btn" data-a="pdup" data-id="${esc(x.id)}" title="Duplicate">⧉</button><button class="icon-btn" data-a="pdel" data-id="${esc(x.id)}" title="Delete">🗑</button></span></div>`; }).join('')
    || `<p class="fine">${V.projects.length ? 'No project matches the search.' : 'No projects yet.'}</p>`;
}
function projectsHTML() {
  if (V.projCollapsed) return `<button class="icon-btn vm-ptoggle" data-a="projtoggle" title="Show the projects list" aria-label="Expand projects">»</button>
    <button class="icon-btn" data-a="newp" title="New video project" aria-label="New project">＋</button>
    <div class="vm-pstrip">${projectList().map((x) => `<button class="vm-pdot ${x.id === V.projectId ? 'on' : ''}" data-a="pick" data-id="${esc(x.id)}" title="${esc(x.title)}">${esc((x.title || '?').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase())}</button>`).join('')}</div>`;
  return `<div class="vm-phead"><b>Projects</b><span class="fine">${V.projects.length}</span><span class="vm-spacer"></span><button class="icon-btn" data-a="projtoggle" title="Collapse the projects list" aria-label="Collapse projects">«</button></div>
    <div class="vm-ptools"><input id="projSearch" type="search" placeholder="Search projects" value="${esc(V.projSearch)}" aria-label="Search projects">
      <select id="projSort" aria-label="Sort projects">${opt([['edited', 'Last edited'], ['created', 'Newest'], ['name', 'Name'], ['status', 'Render status']], V.projSort)}</select>
      <button class="btn small" data-a="newp" style="width:100%">+ New Project</button></div>
    <div class="vm-plist" id="vmPlist">${projectCards()}</div>`;
}

// ------------------------------------------------------------------ Production Skills
const sameSet = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const savedSkills = (p) => (p.skills?.length ? p.skills : V.pskills?.factory || ['roblox-reels', 'roblox-in-this-town', 'captions']);
function skillSel() { const p = V?.p; return p ? V.skillDraft[p.id] || savedSkills(p) : []; }
function skillsHTML(p) {
  if (!V.pskills) return '<p class="fine">Loading the installed skills…</p>';
  const sel = skillSel(), saved = savedSkills(p), all = V.pskills.skills;
  const missing = sel.filter((n) => !all.some((s) => s.name === n && s.compatible));
  const dirty = !sameSet(sel, saved) || !p.skills?.length;
  const row = (s) => { const on = sel.includes(s.name);
    return `<label class="vm-skill ${on ? 'on' : ''} ${s.compatible ? '' : 'off'}"><input type="checkbox" data-sk="${esc(s.name)}" ${on ? 'checked' : ''} ${s.compatible || on ? '' : 'disabled'}>
      <div><b>${esc(s.title || s.name)}</b>${s.default ? ' <span class="badge">default</span>' : ''}${s.engine ? ' <span class="badge ok">renderer</span>' : ''}${on ? ` <span class="badge ok">#${sel.indexOf(s.name) + 1}</span>` : ''}
      <small>${esc(s.role)}</small><small class="fine">${esc(s.description.slice(0, 180))}</small>
      <small class="fine">${s.version ? `version ${esc(s.version)}` : 'no version'}${s.repo ? ` · ${esc(s.repo)}` : ''}${s.license ? ` · ${esc(s.license.kind)}` : ''}</small>
      ${s.notes.length ? `<small class="warnline">${esc(s.notes.join(' · '))}</small>` : ''}</div></label>`; };
  return `<h4>Production Skills ${dirty ? '<span class="badge warn">not saved</span>' : `<span class="badge ok">Saved${p.skillsSavedAt ? ` ${esc(ago(p.skillsSavedAt))}` : ''}</span>`}</h4>
  <p class="fine">Select the skills used to create this video. Selected: <b>${sel.length}</b> · minimum 1 · no maximum. Order = priority when instructions disagree.</p>
  <p class="callout">The renderer is always <b>roblox-reels</b> (three.js + React Three Fiber + Remotion + FFmpeg). Skills decide the instructions: story and scene skills guide the writer, <b>captions</b> burns word-synced captions only when selected. Roblox Studio is never used.</p>
  ${missing.length ? `<p class="callout bad">Not available: <b>${esc(missing.join(', '))}</b>. Production stops before it starts while it is selected (your story is kept). <button class="btn tiny" data-a="sk-rmmissing">Remove missing skill${missing.length > 1 ? 's' : ''}</button> <button class="btn tiny ghost" data-a="sk-retry">Retry</button></p>` : ''}
  ${!p.skills?.length ? '<p class="fine">This project was made before skill selection: it used the three default skills. Press Save Skills to store that on the project.</p>' : ''}
  <div class="vm-skills">${all.map(row).join('')}${missing.filter((n) => !all.some((s) => s.name === n)).map((n) => `<label class="vm-skill on off"><input type="checkbox" data-sk="${esc(n)}" checked><div><b>${esc(n)}</b> <span class="badge bad">not installed</span></div></label>`).join('')}</div>
  <div class="row wrap"><button class="btn small" data-a="sk-save" ${sel.length ? '' : 'disabled'}>Save Skills</button><button class="btn tiny ghost" data-a="sk-all">Select all compatible</button><button class="btn tiny ghost" data-a="sk-clear" title="Keeps the first selected skill">Clear (keep first)</button>
    <button class="btn tiny ghost" data-a="sk-reset">Reset to Default Skills</button><button class="btn tiny ghost" data-a="sk-default" title="New projects start with this selection; this project is not changed by it">Use for new projects</button></div>
  <p class="fine">Default for new projects: ${esc(V.pskills.defaults.join(', '))}. Install more on the <a href="#/skills">Skills</a> page; compatible ones appear here at once.</p>`;
}

// ------------------------------------------------------------------ Make the Video (six real stages)
function stagesOf(p) {
  const st = p.stages || {}, j = p.job, last = (p.versions || []).at(-1), finalSteps = ['sound', 'frames', 'encode', 'captions', 'qa'];
  const jobOn = (steps) => j && ['queued', 'running', 'paused'].includes(j.state) && j.steps?.some((s) => steps.includes(s));
  const jobFail = (steps) => j && j.state === 'failed' && j.steps?.some((s) => steps.includes(s));
  const oneClick = !!last && st.stills?.state !== 'done'; // Generate Full Video: no still preview was made
  const written = String(p.script || '').trim() ? 'done' : p.storyWriter?.state === 'running' ? 'running' : p.storyWriter?.state === 'failed' ? 'failed' : 'todo';
  return [
    ['Story written', written, p.storyWriter?.state === 'failed' ? p.storyWriter.error : ''],
    ['Story approved', st.script_approved?.state === 'done' ? 'done' : 'todo', ''],
    ['Preview stills', st.stills?.state === 'done' ? 'done' : oneClick ? 'skipped' : jobOn(['voice', 'words', 'plan', 'stills']) ? 'running' : jobFail(['voice', 'words', 'plan', 'stills']) ? 'failed' : 'todo', jobFail(['voice', 'words', 'plan', 'stills']) ? j.errors?.at(-1)?.message : ''],
    ['Stills approved', st.stills_approved?.state === 'done' ? 'done' : oneClick ? 'skipped' : 'todo', oneClick ? 'skipped: Generate Full Video makes the video in one click without the still preview' : ''],
    ['3D render, voice, captions and QA', jobOn(finalSteps) ? 'running' : jobFail(finalSteps) ? 'failed' : last ? (last.passed ? 'done' : 'failed') : 'todo', jobFail(finalSteps) ? j.errors?.at(-1)?.message : last && !last.passed ? `v${last.v} failed QA` : ''],
    ['Video ready to download', last?.passed ? 'done' : 'todo', ''],
  ];
}
function makeHTML(p) {
  const stages = stagesOf(p), j = p.job, last = (p.versions || []).filter((v) => v.passed).at(-1);
  const cur = stages.findIndex((s) => !['done', 'skipped'].includes(s[1]));
  const busy = j && ['queued', 'running'].includes(j.state);
  const icon = { done: '✓', running: '…', failed: '✕', todo: '·', skipped: '–' };
  const can = { preview: st(p, 'script_approved') && !busy, approveStills: p.stages?.stills?.state === 'done' && !st(p, 'stills_approved'), final: st(p, 'stills_approved') && !busy };
  return `<div class="vm-make card ${V.makeOpen ? '' : 'closed'}">
    <div class="vm-make-head"><b>Make the Video</b><span class="fine">${cur < 0 ? 'Finished' : `Now: ${esc(stages[cur][0])}`}</span><span class="vm-spacer"></span><button class="icon-btn" data-a="mk-toggle" aria-expanded="${V.makeOpen}" title="${V.makeOpen ? 'Collapse' : 'Expand'}">${V.makeOpen ? '▾' : '▸'}</button></div>
    ${V.makeOpen ? `<ol class="vm-stages">${stages.map(([name, state, err], i) => `<li class="${state} ${i === cur ? 'cur' : ''}"><b>${icon[state]}</b><div><span>${i + 1}. ${esc(name)}</span>${err ? `<small class="err">${esc(String(err).slice(0, 220))}</small>` : ''}</div></li>`).join('')}</ol>
    <p class="fine">Skills: ${esc(skillSel().join(', '))} · renderer roblox-reels${j ? ` · job ${esc(j.state)}${j.step ? ` (${esc(j.step)})` : ''}${j.frames ? `, frame ${j.frames.done}/${j.frames.total}` : ''}` : ''}</p>
    <div class="row wrap">
      ${!st(p, 'script_approved') && String(p.script || '').trim() ? '<button class="btn tiny" data-a="approve-script">Approve Story</button>' : ''}
      <button class="btn tiny" data-a="preview" ${can.preview ? '' : 'disabled'}>Generate Preview</button>
      <button class="btn tiny" data-a="approve-stills" ${can.approveStills ? '' : 'disabled'}>Approve Stills</button>
      <button class="btn tiny" data-a="final" ${can.final ? '' : 'disabled'}>Start 3D Render</button>
      ${j ? `<button class="btn tiny ghost" data-a="job" data-v="pause" ${j.state === 'running' ? '' : 'disabled'}>Pause</button><button class="btn tiny ghost" data-a="job" data-v="resume" ${j.state === 'paused' ? '' : 'disabled'}>Resume</button>
      <button class="btn tiny danger" data-a="job" data-v="cancel" ${['running', 'queued', 'paused'].includes(j.state) ? '' : 'disabled'}>Cancel Render</button>
      ${['failed', 'interrupted'].includes(j.state) ? '<button class="btn tiny" data-a="job" data-v="resume">Retry Failed Stage</button>' : ''}` : ''}
      ${last ? `<a class="btn tiny ghost" href="${fileUrl(p.id, last.captioned)}" target="_blank" rel="noopener">Open Final Video</a><a class="btn tiny" href="${fileUrl(p.id, last.captioned)}" download>Download</a>` : ''}
    </div>` : ''}</div>`;
}
const st = (p, k) => p.stages?.[k]?.state === 'done'; // a stage counts only when the worker recorded it done

function leftHTML() {
  const p = V.p;
  switch (V.tab) {
    case 'skills': return p ? skillsHTML(p) : '<p class="fine">Create or pick a project first.</p>';
    case 'projects': return `
      <button class="btn small" data-a="newp" style="width:100%">+ New video project</button>
      <div class="vm-list">${V.projects.map((x) => `<button class="vm-item ${x.id === V.projectId ? 'on' : ''}" data-a="pick" data-id="${x.id}"><b>${esc(x.title)}</b><small>${esc(x.format)} · ${esc(x.status)} · ${(x.versions || []).length} version(s)</small></button>`).join('') || '<p class="fine">No projects yet.</p>'}</div>
      ${p ? `<div class="row wrap"><button class="btn tiny ghost" data-a="dup">Duplicate</button><button class="btn tiny ghost" data-a="folder">Open folder</button></div>` : ''}`;
    case 'story': return p ? storyHTML(p) : newProjectHTML();
    case 'characters': return charactersHTML();
    case 'worlds': return worldsHTML();
    case 'style': return styleHTML(p);
    case 'scenes': return V.plan ? `<div class="vm-list">${V.plan.shots.map((s, i) => `<button class="vm-item ${V.sel?.type === 'shot' && V.sel.i === i ? 'on' : ''}" data-a="selshot" data-i="${i}"><b>${i + 1}. ${esc(s.name.replace(/^\d+-/, ''))}</b><small>${fmt(s.a / V.plan.fps)} · "${esc(s.words || '')}"</small></button>`).join('')}</div>` : '<p class="fine">The scene list appears after the preview is generated.</p>';
    case 'camera': return V.plan ? `<p class="fine">Shot sizes from the roblox-reels direction notes: medium close-up = field of view 50 at 7-8 units, wides for the town, over-the-shoulder for dialogue, low angle on the twist; every hold creeps in.</p>${countBy(V.plan.shots.map((s) => s.name.replace(/^\d+-/, '')))}` : '<p class="fine">No plan yet.</p>';
    case 'animation': return V.plan ? `<p class="fine">Poses and expressions per beat (selected shot first in the inspector).</p>${countBy(V.plan.beats.map((b) => `${b.id}: ${b.pose || 'idle'} / ${b.expr || 'neutral'}`))}` : '<p class="fine">No plan yet.</p>';
    case 'audio': return p ? audioHTML(p) : '';
    case 'captions': return p ? captionsHTML(p) : '';
    case 'export': return p ? exportHTML(p) : '';
    case 'engine': return engineHTML();
    default: return '';
  }
}
const countBy = (arr) => { const m = {}; arr.forEach((x) => (m[x] = (m[x] || 0) + 1)); return `<ul class="vm-counts">${Object.entries(m).map(([k, n]) => `<li><span>${esc(k)}</span><b>${n}</b></li>`).join('')}</ul>`; };

const NPKEY = 'vm.newProject';
const npDraft = () => { try { return JSON.parse(localStorage.getItem(NPKEY) || '{}') || {}; } catch { return {}; } };
function newProjectHTML() {
  const d = npDraft();
  return `<h4>New video project</h4>${d.title || d.premise ? '<p class="fine">Your unsaved idea was restored. It stays here until you press Create project.</p>' : ''}
  <label class="field"><span>Format</span><select id="np-format"><option value="town">Roblox In This Town</option><option value="world" ${d.format === 'world' ? 'selected' : ''}>Roblox In This World</option></select></label>
  <label class="field"><span>Story name</span><input id="np-title" placeholder="Everyone Is Rich Except Me" value="${esc(d.title || '')}"></label>
  <label class="field"><span>Premise (your idea; it is never replaced)</span><textarea id="np-premise" rows="4" placeholder="In this town, nobody can lie…">${esc(d.premise || '')}</textarea></label>
  <label class="field"><span>World</span><select id="np-world">${opt([['auto', 'Automatic from the story (recommended)'], ...V.lib.worlds.map((w) => [w.id, w.name])], 'auto')}</select></label>
  <label class="field"><span>Main character</span><select id="np-hero">${opt(V.lib.characters.map((c) => [c.id, c.name]), 'milo')}</select></label>
  <label class="field"><span>Supporting character</span><select id="np-friend">${opt([['', '— none —'], ...V.lib.characters.map((c) => [c.id, c.name])], 'nova')}</select></label>
  <div class="field-pair"><label class="field"><span>Length (rule: 50-60 s)</span><select id="np-len">${opt(LENGTHS.map((n) => [n, n + ' seconds']), 55)}</select></label>
  <label class="field"><span>Background music (required)</span><select id="np-music"><option value="">Choose…</option><option value="yes">Yes, use the song</option><option value="no">No music</option></select></label>
  <label class="field"><span>Output</span><select id="np-preset">${opt([['1080x1920', '1080 × 1920'], ['1440x2560', '1440 × 2560 (repo default)']], '1080x1920')}</select></label></div>
  <button class="btn" data-a="create" style="width:100%">Create project</button>`;
}

// Global length rule (enforced by the worker): 50-60 s, default 55 s. Words are only a guide; the voice is measured.
const LENGTHS = [50, 52, 55, 57, 60];
const wordAim = (p) => { const d = p.durationCheck; const wps = d?.wps && d.wps > 2 ? d.wps : 3.6; return { target: Math.round((p.targetSeconds - 0.6) * wps), min: Math.round((50 - 0.6) * wps), max: Math.round((60 - 0.6) * wps) }; };
function lengthHTML(p) {
  const d = p.durationCheck;
  if (!d) return '<p class="fine">Length is checked after the voice is generated: the narration is measured and the video must be 50-60 s.</p>';
  if (d.state === 'stale') return `<p class="fine">Last measured ${d.seconds} s; the script changed, so the length is measured again when the voice is generated (rule 50-60 s).</p>`;
  return d.state === 'pass'
    ? `<p class="callout ok">Length PASS: ${d.seconds} s (narration ${d.voiceSeconds} s at pace ${d.speed}; target ${d.target} s).</p>`
    : `<p class="callout warn">Length FAIL: ${d.seconds} s measured, rule 50-60 s. ${d.wordsDelta > 0 ? `Expand by about ${d.wordsDelta} words` : `Shorten by about ${-d.wordsDelta} words`} (about ${d.wordsTarget} words). Press Fit length, review, approve and generate again.</p>`;
}
// Radar / Remake origin of each auto-filled field: source = real data of the source video, inferred = BlockViral's
// reading of it, default = BlockViral default, edited = changed by you (kept: autofill never overwrites it)
const originTag = (p, k) => { const o = p.fieldOrigin?.[k]; return o ? `<span class="rd-origin" title="${o === 'source' ? 'from the source video' : o === 'inferred' ? 'inferred by BlockViral from the source' : o === 'edited' ? 'changed by you' : 'BlockViral default'}">${esc(o)}</span>` : ''; };
const BRIEF = [['mainIdea', 'Main idea'], ['hook', 'Opening hook'], ['genre', 'Genre'], ['direction', 'Story direction'], ['structure', 'Story structure'], ['keywords', 'Keywords'], ['inspiration', 'Source / inspiration']];
function briefHTML(p) {
  if (!p.brief || !Object.keys(p.brief).length) return '';
  return `<details class="vm-brief" open><summary><b>Story brief</b> <span class="fine">${p.radarRef ? 'filled from Radar' : p.remakeRef ? 'from Remake' : ''}: each field is labeled source / inferred / default / edited</span></summary>
    ${BRIEF.filter(([k]) => p.brief[k]).map(([k, l]) => `<label class="field"><span>${l} ${originTag(p, k)}${p.brief[k].note ? ` <span class="fine">${esc(p.brief[k].note)}</span>` : ''}</span>${(p.brief[k].value || '').length > 70 ? `<textarea data-f="brief.${k}" rows="2">${esc(p.brief[k].value)}</textarea>` : `<input data-f="brief.${k}" value="${esc(p.brief[k].value)}">`}</label>`).join('')}</details>`;
}
function sourceHTML(p) {
  const r = p.radarRef, m = p.remakeRef;
  if (r) return `<div class="callout vm-source"><img src="/api/video-projects/${esc(p.id)}/files/story/radar-source.jpg" alt="" onerror="this.remove()" style="width:120px;border-radius:8px;float:right;margin-left:8px">
    <b>Radar source</b> <span class="rd-origin">source</span><br>${esc(r.title)} · ${esc(r.channel)}<br><span class="fine">${r.publishedAt ? new Date(r.publishedAt).toLocaleDateString() : ''}${r.metrics?.views != null ? ` · ${Number(r.metrics.views).toLocaleString()} views` : ''}${r.viralScore != null ? ` · viral score ${r.viralScore} (BlockViral)` : ''} · observed ${r.observedAt ? new Date(r.observedAt).toLocaleString() : ''}</span><br>
    <a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">Open the original</a> <span class="fine">· Inspiration only: your story, characters and script are original.</span></div>`;
  if (m) return `<div class="callout vm-source"><img src="/api/video-projects/${esc(p.id)}/files/story/remake-thumb.jpg" alt="" onerror="this.remove()" style="width:90px;border-radius:8px;float:right;margin-left:8px"><b>Remake of</b> ${esc(m.title)}<br><span class="fine">Thumbnail: frame at ${m.thumbAt ?? '?'} s (${m.thumbManual ? 'your choice' : 'automatic best frame'}).</span></div>`;
  return '';
}
const fitNote = (p) => { const d = p.durationCheck; const n = d ? d.wordsTarget : wordAim(p).target; return `This script ${d ? `measured ${d.seconds} seconds when voiced (${d.words} words), outside the 50-60 second rule` : 'must fit the 50-60 second rule'}. Rewrite it to about ${n} words. ${d && d.wordsDelta > 0 ? 'Expand naturally: add meaningful story progression, character interactions or dialogue; never repeat lines or add filler.' : 'Tighten it: cut repetitive or unnecessary lines and improve pacing; keep every important story event and never cut a sentence halfway.'} Keep the premise, characters, hook, twist and planted details.`; };

function storyHTML(p) {
  const script = V.dirty.script ?? p.script ?? '';
  const lines = script.split('\n').filter(Boolean);
  const words = script.split(/\s+/).filter(Boolean).length;
  const ok = p.stages?.script_approved?.state === 'done';
  return `<h4>Story ${ok ? '<span class="badge ok">approved</span>' : '<span class="badge warn">not approved</span>'} ${saveBadge()}</h4>
  ${recoveryHTML(p)}
  ${window.BX_CLOUD && p.ownerId ? (p.ownerId === window.BX_USER?.id ? `<label class="field"><span>Who can see this project</span><select data-f="visibility">${opt([['private', 'Only me (private)'], ['shared', 'Everyone in this workspace (shared)']], p.visibility || 'private')}</select></label>` : `<p class="fine">Shared by ${esc(p.ownerName || 'a member')}.</p>`) : ''}
  <label class="field"><span>Format</span><select data-f="format">${opt([['In This Town', 'Roblox In This Town'], ['In This World', 'Roblox In This World']], p.format)}</select></label>
  ${sourceHTML(p)}
  <label class="field"><span>Story name ${originTag(p, 'title')}</span><input data-f="title" value="${esc(p.title)}"></label>
  <label class="field"><span>Premise / your idea ${originTag(p, 'premise')}</span><textarea data-f="premise" rows="3">${esc(p.premise)}</textarea></label>
  ${briefHTML(p)}
  <div class="field-pair"><label class="field"><span>Tone</span><select data-f="tone">${opt(['Rule world with a twist', 'Funny', 'Mysterious', 'Eerie', 'Warm', 'Dramatic'], p.tone)}</select></label>
  <label class="field"><span>Length (50-60 s)</span><select data-f="targetSeconds" data-num="1">${opt(LENGTHS.map((n) => [n, n + ' seconds']), p.targetSeconds)}</select></label></div>
  ${lengthHTML(p)}
  ${genFullButton(true)}
  <p class="fine">One click: writes the story if there is none (with the provider chosen below), then voice, word timing, shot plan, 3D render, captions, quality check and save. No preview approval needed. Your settings are used as they are.</p>
  ${writerHTML(p)}
  <label class="field"><span>Script: one sentence per line, numbers as words, dialogue in quotes (${lines.length} lines · ${words} words · aim ${wordAim(p).min}-${wordAim(p).max} for ${p.targetSeconds} s; the real length is measured from the voice). Saved automatically.</span>
  <textarea id="vmScript" data-script="1" rows="14">${esc(script)}</textarea></label>
  <div class="row wrap"><button class="btn tiny ghost" data-a="savever">Save version</button><button class="btn tiny ghost" data-a="dup">Duplicate draft</button><button class="btn tiny" data-a="approve-script">Approve story</button></div>
  <button class="btn small" data-a="preview" style="width:100%" ${ok ? '' : 'disabled'}>Send to Video Maker → Generate preview</button>
  ${versionsHTML(p)}`;
}

function styleHTML(p) {
  if (!V.style) return '<p class="fine">Loading the style settings…</p>';
  const { presets, knobs, saved } = V.style;
  const pre = presets[saved.preset];
  const cur = p?.style || saved;
  return `<h4>Visual preset</h4>
  <p><b>${esc(pre.name)}</b></p><p class="fine">${esc(pre.description)}</p>
  <p class="fine">Default for ${pre.defaultFor.map(esc).join(' and ')}. Rendered by the 3D engine itself (Three.js meshes, materials, lights, shadows, cameras), not a filter over pictures.</p>
  ${Object.entries(knobs).map(([k, r]) => r.options
    ? `<label class="field"><span>${esc(r.label)}</span><select data-s="${k}">${opt(r.options.map((o) => [o, o]), cur[k])}</select></label>`
    : `<label class="field"><span>${esc(r.label)}: <output>${cur[k]}</output></span><input type="range" data-s="${k}" min="${r.min}" max="${r.max}" step="${r.step}" value="${cur[k]}" oninput="this.previousElementSibling.querySelector('output').textContent=this.value"></label>`).join('')}
  <div class="row wrap"><button class="btn tiny" data-a="savestyle">Save style${p ? ' and apply to this project' : ''}</button><button class="btn tiny ghost" data-a="resetstyle">Reset to preset</button></div>
  <p class="fine">Saved settings are used by every new project. Each project keeps the style it was approved with, so re-rendering it later keeps the same look. Changing a project's style asks for new still previews.</p>`;
}

function charactersHTML() {
  const cast = V.p?.castIds || [];
  return `<p class="fine">Reusable characters: the same look in every video. Tick who is in this project (first ticked = hero).</p>
  <div class="vm-list">${V.lib.characters.map((c) => `<div class="vm-char ${V.sel?.type === 'char' && V.sel.id === c.id ? 'on' : ''}">
    <i style="background:${esc(c.look.shirt)}"></i>
    <button class="vm-link" data-a="selchar" data-id="${c.id}"><b>${esc(c.name)}</b><small>${esc(c.role)} · ${esc(c.personality || '')}</small></button>
    ${V.p ? `<input type="checkbox" data-a="castpick" data-id="${c.id}" ${cast.includes(c.id) ? 'checked' : ''}>` : ''}
  </div>`).join('')}</div>
  <button class="btn tiny ghost" data-a="newchar">+ New character</button>`;
}
function worldsHTML() {
  return `<p class="fine">Reusable worlds keep their look across stories.</p>
  <div class="vm-list">${V.lib.worlds.map((w) => `<button class="vm-item ${V.p?.worldId === w.id ? 'on' : ''}" data-a="pickworld" data-id="${w.id}"><b>${esc(w.name)}</b><small>${esc(w.kind)} · ${w.locations.map(esc).join(', ')}</small></button>`).join('')}</div>
  <button class="btn tiny ghost" data-a="selworld">Edit selected world</button>`;
}
function audioHTML(p) {
  const a = p.audio;
  return `<h4>Voice</h4>
  <label class="field"><span>Engine</span><select data-f="voice.engine">${opt([['kokoro', 'Kokoro (local, free)'], ['elevenlabs', 'ElevenLabs (your account, server key)']], p.voice.engine)}</select></label>
  ${p.voice.engine === 'kokoro' ? `<label class="field"><span>Kokoro voice</span><select data-f="voice.voice">${opt(KOKORO, p.voice.voice)}</select></label>
  <label class="field"><span>Speed (1.3-1.35 lands near the tested 3.5-3.8 words/s)</span><input data-f="voice.speed" type="number" step="0.05" min="0.8" max="1.6" value="${p.voice.speed}"></label>`
    : `<label class="field"><span>ElevenLabs voice id</span><input data-f="voice.voice" value="${esc(p.voice.voice)}"></label>`}
  ${p.stages?.voice?.state === 'done' ? `<audio controls src="${fileUrl(p.id, 'story/voice/voice_t.wav')}" style="width:100%"></audio><p class="fine">${p.stages.voice.seconds}s · ${p.stages.voice.wps} words/s · ${esc(p.stages.voice.engine)} ${esc(p.stages.voice.voice)} · word match ${Math.round((p.stages.words?.match || 0) * 100)} %</p>` : ''}
  <h4>Mix</h4>
  <div class="field-pair"><label class="field"><span>Narration</span><input data-f="audio.voiceGain" type="number" step="0.05" value="${a.voiceGain}"></label><label class="field"><span>Effects</span><input data-f="audio.sfxGain" type="number" step="0.05" value="${a.sfxGain}"></label></div>
  ${musicHTML(p)}
  <p class="fine">Synthesized pops, dings and thumps land on visible events; music ducks under the voice (-7 dB, -13 dB while anyone speaks); master −14 LUFS with a −1.5 dB true-peak limit.</p>`;
}
// BACKGROUND MUSIC: asked for every new video (default NO). The YouTube link is only a reference; the audio is the
// file the user uploads. It always ends exactly where the video ends (the video length never changes for the song).
function musicHTML(p) {
  if (!p.music) return `<h4>Background music</h4><p class="fine">${p.audio.musicFile ? `This older project uses ${esc(p.audio.musicFile)} (looped to the video length) · <button class="tiny" data-a="nomusic">remove</button>` : 'No music.'}</p>`;
  const m = p.music, t = V.music || {};
  const vSec = p.durationCheck?.seconds || (p.versions?.at(-1)?.seconds) || null;
  const avail = t.duration ? Math.max(0, t.duration - (m.start || 0)) : null;
  const short = avail != null && vSec && avail < vSec;
  return `<h4>BACKGROUND MUSIC</h4>
  <div class="vm-music">
    <p><b>SONG:</b> ${esc(t.title || 'Reference Track')}${t.artist ? ` · <b>ARTIST:</b> ${esc(t.artist)}` : ''}<br><b>SOURCE:</b> <a href="${esc(t.source)}" target="_blank" rel="noopener noreferrer">${esc(t.source)}</a> <span class="fine">(reference only: BloxStash never downloads audio from YouTube)</span></p>
    <div class="row wrap"><button class="btn tiny ${m.enabled ? '' : 'ghost'}" data-a="musicyes">YES, USE THIS SONG</button><button class="btn tiny ${!m.enabled ? '' : 'ghost'}" data-a="musicno">NO, DON'T USE MUSIC</button>
      <span class="badge ${m.enabled ? 'ok' : ''}">${m.decided ? (m.enabled ? 'Selected: YES' : 'Selected: NO') : 'Not chosen yet: pick YES or NO before the video can be made'}</span></div>
    ${t.hasAudio ? `<audio controls preload="none" src="/api/music/file?t=${encodeURIComponent(t.uploadedAt || '')}" style="width:100%"></audio>
      <p class="fine">Audio file: ${esc(t.file)} · ${t.duration.toFixed(2)} s · ${esc(t.codec || '')} ${t.sampleRate || ''} Hz · uploaded ${new Date(t.uploadedAt).toLocaleString()} · <button class="tiny" data-a="musicdel">remove file</button></p>`
      : `<p class="callout warn">Audio file required. Upload an authorized version of the selected song.</p>`}
    <label class="field"><span>${t.hasAudio ? 'Replace the audio file' : 'Upload the song'} (MP3, WAV, M4A, OGG or FLAC that you own or have a license for)</span><input type="file" id="vmSong" accept=".mp3,.wav,.m4a,.ogg,.flac,audio/*"></label>
    <div class="field-pair"><label class="field"><span>Song title</span><input id="vmSongTitle" value="${esc(t.title || '')}"></label><label class="field"><span>Artist (if known)</span><input id="vmSongArtist" value="${esc(t.artist || '')}"></label></div>
    <label class="field"><span>License / permission note</span><input id="vmSongLicense" value="${esc(t.license || '')}" placeholder="e.g. purchased license, my own recording"></label>
    <button class="btn tiny ghost" data-a="musicmeta">Save song details</button>
    ${m.enabled ? `<div class="field-pair"><label class="field"><span>Start the song at (s)</span><input data-f="music.start" type="number" step="0.5" min="0" value="${m.start}"></label><label class="field"><span>Music volume (0-1.5)</span><input data-f="music.volume" type="number" step="0.05" min="0" max="1.5" value="${m.volume}"></label></div>
    <div class="field-pair"><label class="field"><span>Fade-in (s)</span><input data-f="music.fadeIn" type="number" step="0.1" min="0" value="${m.fadeIn}"></label><label class="field"><span>Fade-out (s, ends exactly at the last frame)</span><input data-f="music.fadeOut" type="number" step="0.05" min="0.05" value="${m.fadeOut}"></label></div>
    <label class="field"><span>If the song is shorter than the video</span><select data-f="music.short">${opt([['ask', 'Ask me (render stops with the choice)'], ['loop', 'Loop the song seamlessly'], ['silence', 'Leave the rest without music']], m.short)}</select></label>
    ${short ? `<p class="callout warn">From ${m.start} s the song has ${avail.toFixed(2)} s, the video is about ${vSec} s. Choose loop or no music for the rest, or an earlier start.</p>` : ''}` : ''}
    <p class="fine">The music always stops exactly when the video ends: anything after the last frame is cut, and the video is never lengthened to fit the song. The Download Center also offers the same video without music.</p>
  </div>`;
}
function captionsHTML(p) {
  const c = p.captions;
  return `<p class="fine">The captions skill rules: white uppercase, black outline, hard shadow, capitals centred at 71.5 % height, 3.2 % size, Shorts safe zone checked (a warning stops the render).</p>
  <div class="field-pair"><label class="field"><span>Words per caption</span><select data-f="captions.maxWords">${opt([1, 2, 3], c.maxWords)}</select></label><label class="field"><span>Case</span><select data-f="captions.case">${opt([['upper', 'UPPERCASE'], ['lower', 'lowercase (one-word style)']], c.case)}</select></label></div>
  <label class="field"><span>Yellow key words (comma separated)</span><input data-f="captions.keys" value="${esc(c.keys)}" placeholder="RICH,BANK"></label>
  <div class="field-pair"><label class="field"><span>Height (0.715)</span><input data-f="captions.y" type="number" step="0.005" value="${c.y}"></label><label class="field"><span>Size (0.032)</span><input data-f="captions.size" type="number" step="0.001" value="${c.size}"></label></div>
  <label class="field"><span>Max width (0.62-0.64 keeps the safe zone)</span><input data-f="captions.maxWidth" type="number" step="0.01" value="${c.maxWidth}"></label>
  ${V.caps ? `<div class="vm-caps">${V.caps.map((x) => `<span title="${x.in}-${x.out}s">${esc(x.text)}</span>`).join(' ')}</div>` : ''}`;
}
function exportHTML(p) {
  const last = p.versions?.at(-1);
  const stillsOk = p.stages?.stills_approved?.state === 'done';
  return `<h4>Preview approval</h4>
  ${p.stills?.length ? `<a href="${fileUrl(p.id, 'out/stills/sheet.jpg')}" target="_blank"><img class="vm-sheet" src="${fileUrl(p.id, 'out/stills/sheet.jpg')}?t=${encodeURIComponent(p.stages?.stills?.at || '')}"></a>` : '<p class="fine">No stills yet.</p>'}
  <div class="row wrap"><button class="btn tiny" data-a="approve-stills" ${p.stages?.stills?.state === 'done' && !stillsOk ? '' : 'disabled'}>${stillsOk ? 'Stills approved' : 'Approve visual direction'}</button>
  <button class="btn tiny ghost" data-a="tab" data-v="story">Request changes (edit story)</button></div>
  <h4>Render</h4>
  <label class="field"><span>Output</span><select data-f="output.preset">${opt([['1080x1920', '1080 × 1920 · 9:16 · 30 fps (default)'], ['1440x2560', '1440 × 2560 · 9:16 (repository default, slower)'], ['720x1280', '720 × 1280 · 9:16'], ['1920x1080', '1920 × 1080 · 16:9'], ['1080x1080', '1080 × 1080 · 1:1']], p.output.preset)}</select></label>
  <label class="field"><span>Renderer</span><select data-f="output.gl">${opt([['angle', 'GPU (ANGLE)'], ['swangle', 'Software GL (no GPU)']], p.output.gl || 'angle')}</select></label>
  <button class="btn small" data-a="final" style="width:100%" ${stillsOk ? '' : 'disabled title="Approve the stills first"'}>${last ? 'Render a new version' : 'Render final video'}</button>
  ${(p.versions || []).slice().reverse().map((v) => `<div class="vm-version"><b>v${v.v}</b> <span class="badge ${v.passed ? 'ok' : 'bad'}">${v.passed ? 'QA passed' : 'QA failed'}</span> <small>${v.preset} · ${v.seconds}s</small>
    <div class="row wrap"><a class="btn tiny" href="${fileUrl(p.id, v.captioned)}" download>Captioned MP4</a><a class="btn tiny ghost" href="${fileUrl(p.id, v.clean)}" download>Clean MP4</a>
    <a class="btn tiny ghost" href="${fileUrl(p.id, `out/final/v${v.v}/captions_green.mp4`)}" download>Green-screen captions</a><a class="btn tiny ghost" href="${fileUrl(p.id, `out/final/v${v.v}/captions_alpha.mov`)}" download>ProRes 4444 captions</a>
    <a class="btn tiny ghost" href="${fileUrl(p.id, `out/final/v${v.v}/captions.json`)}" target="_blank">captions.json</a><a class="btn tiny ghost" href="${fileUrl(p.id, `out/final/v${v.v}/qa-report.md`)}" target="_blank">QA report</a></div>
    ${v.passed ? `<div class="row wrap"><button class="btn tiny" data-a="library" data-v="${v.v}">Save to My Videos</button><button class="btn tiny ghost" data-a="schedule" data-v="${v.v}">Schedule</button></div>` : '<p class="fine">Not added to the library: QA failed.</p>'}
  </div>`).join('')}
  <p class="fine">Every version that passes QA is added to the <a href="#/download">Download Center</a> automatically. Publishing is separate: use <a href="#/autopost">Auto Post</a>; nothing is posted automatically.</p>`;
}
// ---- story writer controls, recovery panel and versions (2026-12-08 data-loss fix)
const WRITER_STATE = { running: 'Running', done: 'Completed', failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted (worker restarted)' };
function writerHTML(p) {
  const w = p.storyWriter;
  const r = V.ai?.routes;
  const running = w?.state === 'running';
  const textReady = (r?.providers || []).filter((x) => x.saved);
  const canWrite = !!(r?.cli?.ready || textReady.length);
  const dis = (cond) => (canWrite && cond && !running ? '' : 'disabled');
  // only providers this user can actually use are listed; Claude Code appears only when it is ready (developer option)
  const usable = (r?.providers || []).filter((x) => x.saved);
  if (V.via !== 'auto' && !(usable.some((x) => x.id === V.via) || (V.via === 'claude-code' && r?.cli?.ready))) { V.via = 'auto'; localStorage.setItem('vm.via', 'auto'); }
  const routeSel = `<select id="vmVia" title="AI provider for this story">${opt([['auto', `AI provider: ${usable.find((x) => x.isDefault)?.name || usable[0]?.name || 'none connected'} (default)`], ...usable.map((x) => [x.id, `${x.name}${x.status === 'connected' ? '' : ' (not tested)'}`]), ...(r?.cli?.ready ? [['claude-code', 'Claude Code (developer option)']] : [])], V.via || 'auto')}</select>`;
  let state = '';
  if (running) state = `<p class="callout">Writing (${esc(w.route === 'claude-code' ? 'Claude Code, loading the skills' : (w.route || ''))}) since ${new Date(w.startedAt).toLocaleTimeString()}… Your premise, script and settings stay as they are until a valid new version arrives. <button class="btn tiny danger" data-a="cancelwrite">Cancel generation</button></p>${w.partial ? `<details open><summary class="fine">Arriving from the gateway (not saved until complete)</summary><pre class="vm-old">${esc(w.partial)}</pre></details>` : ''}`;
  else if (w?.state === 'failed' || w?.state === 'interrupted') {
    const d = w.diagnostic || { cause: w.error, details: '', possibleCauses: [], actions: [] };
    state = `<div class="callout bad vm-diag"><b>STORY GENERATION FAILED</b>
      <p><b>Cause:</b> ${esc(d.cause || w.error)}</p>${d.details ? `<p><b>Details:</b> ${esc(d.details)}</p>` : ''}
      ${d.possibleCauses?.length ? `<p><b>Possible causes:</b></p><ul>${d.possibleCauses.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}
      <p class="fine">Your prompt, settings, characters, world and current script are unchanged and saved.</p>
      ${w.attempts?.length ? `<p class="fine">Tried: ${w.attempts.map((x) => `${esc(x.name)} (${esc(String(x.kind).replace(/_/g, ' '))}${x.skipped ? ', skipped' : ''})`).join(' → ')}</p>` : ''}
      ${w.alternatives?.length ? `<p><b>AI PROVIDER UNAVAILABLE.</b> Choose another available provider:</p><div class="row wrap">${w.alternatives.map((x) => `<button class="btn tiny" data-a="retrywrite" data-via="${esc(x.id)}">Switch to ${esc(x.name)} (${esc(x.status)}${x.needsOk ? ', may charge' : ''})</button>`).join('')}</div>` : ''}
      <div class="row wrap"><button class="btn tiny" data-a="retrywrite">Retry</button><button class="btn tiny ghost" data-a="openai">Open AI settings</button><button class="btn tiny ghost" data-a="testai">Test Connect AI</button></div></div>`;
  } else if (w?.state === 'cancelled') state = `<p class="callout">Generation cancelled. Nothing was changed. <button class="btn tiny" data-a="retrywrite">Retry</button></p>`;
  else if (w?.state === 'done' && w.scenes) state = `<p class="callout ok">Scene plan made (${w.scenes} scenes, ${esc(p.scenePlanAI?.provider || w.route || '')}). The script was not changed.</p>`;
  else if (w?.state === 'done') state = `${w.switched ? `<p class="callout">Switched provider automatically: ${esc((w.attempts || []).map((x) => `${x.name} ${String(x.kind).replace(/_/g, ' ')}`).join(', '))}.</p>` : ''}${w.note ? `<p class="callout">${esc(w.note)}</p>` : ''}<p class="callout ok">New version written (${esc(p.storyMeta?.provider || w.route || '')}${w.words ? `, ${w.words} words` : ''}). ${w.skillsLoaded?.length ? `Skills: ${esc(w.skillsLoaded.join(', '))}. ` : ''}${w.filesRead?.length ? `Skill files: ${esc(w.filesRead.map((f) => f.split('/').slice(-2).join('/')).join(', '))}.` : ''} Review it, then approve. The previous script is kept under Versions.</p>`;
  return `<div class="vm-writer"><div class="row wrap"><b class="fine">Story writer</b>${routeSel}
    <button class="btn tiny" data-a="skillwrite" data-v="generate" ${dis(true)}>${running ? 'Writing…' : 'Write story'}</button>
    <button class="btn tiny ghost" data-a="skillwrite" data-v="rewrite" ${dis(p.script)}>Rewrite</button>
    <button class="btn tiny ghost" data-a="skillwrite" data-v="hook" ${dis(p.script)}>Improve hook</button>
    <button class="btn tiny ${p.durationCheck?.state === 'fail' ? '' : 'ghost'}" data-a="skillwrite" data-v="fit" ${dis(p.script && p.durationCheck)} title="${p.durationCheck ? 'Rewrite to the measured 50-60 s length' : 'Voice the script first (Generate voice): Fit Length uses the measured voice length'}">Fit length</button>
    <button class="btn tiny ghost" data-a="skillwrite" data-v="dialogue" ${dis(p.script)}>Generate dialogue</button>
    <button class="btn tiny ghost" data-a="skillwrite" data-v="scenes" ${dis(p.script)}>Generate scene plan</button></div>
    ${canWrite ? '' : `<p class="callout bad"><b>Connect an AI provider.</b> Add an OpenAI, Groq, Google Gemini or Anthropic API key in Connect AI and press Test Connection (Claude Code is not needed). You can also write the script yourself below.</p>`}
    ${state}${scenePlanHTML(p)}</div>`;
}
function scenePlanHTML(p) {
  const sp = p.scenePlanAI;
  if (!sp?.scenes?.length) return '';
  return `<details class="vm-sceneplan"><summary>AI scene plan: ${sp.scenes.length} scenes (${esc(sp.provider)}, ${new Date(sp.at).toLocaleString()})${sp.forScript !== p.script ? ' · made for an earlier script' : ''}</summary>
    <table class="rx-table"><tr><th>#</th><th>Lines</th><th>Place</th><th>Characters</th><th>Action</th><th>Emotion</th><th>Camera</th></tr>${sp.scenes.map((x) => `<tr><td>${x.n}</td><td class="fine">${esc(x.lines.join(' / '))}</td><td>${esc(x.place)}</td><td>${esc(x.characters.join(', '))}</td><td>${esc(x.action)}</td><td>${esc(x.emotion)}</td><td>${esc(x.camera)}</td></tr>`).join('')}</table>
    <p class="fine">A plan for reading and directing; the roblox-reels planner still builds the actual shots from the approved script.</p></details>`;
}
function recoveryHTML(p) {
  const w = p.storyWriter;
  const vers = p.scriptVersions || [];
  return `<div class="vm-recovery"><b>Recovery</b>
    <dl class="vm-props"><dt>Project</dt><dd>${esc(p.title)}</dd><dt>Last saved</dt><dd>${p.updatedAt ? new Date(p.updatedAt).toLocaleString() : '—'}</dd>
    <dt>Story version</dt><dd>${vers.length + (p.script ? 1 : 0)} (${vers.length} earlier kept)</dd><dt>Generation</dt><dd>${w ? esc(WRITER_STATE[w.state] || w.state) : 'none yet'}</dd>
    <dt>Previous draft</dt><dd>${vers.length ? 'Available' : 'Not available'}</dd></dl>
    <div class="row wrap">${w?.state === 'running' ? '<button class="btn tiny danger" data-a="cancelwrite">Cancel generation</button>' : ''}${['failed', 'cancelled', 'interrupted'].includes(w?.state) ? '<button class="btn tiny" data-a="retrywrite">Retry</button>' : ''}${vers.length ? `<button class="btn tiny ghost" data-a="restorever" data-i="${vers.length - 1}">Restore previous draft</button>` : ''}${vers.length ? '<button class="btn tiny ghost" data-a="showvers">View versions</button>' : ''}</div></div>`;
}
function versionsHTML(p) {
  const vers = p.scriptVersions || [];
  if (!vers.length) return '';
  return `<details id="vmVers" ${V.showVers ? 'open' : ''}><summary>Versions (${vers.length} earlier + current)</summary>${vers.map((v, i) => ({ v, i })).reverse().map(({ v, i }) => `<div class="vm-ver"><b>v${v.n || i + 1}</b> <small>${v.at ? new Date(v.at).toLocaleString() : ''} · ${esc(v.source || 'earlier script')} · ${v.script.split(/\s+/).filter(Boolean).length} words</small>
    <div class="row wrap"><button class="btn tiny ghost" data-a="restorever" data-i="${i}">Restore</button><button class="btn tiny ghost" data-a="comparever" data-i="${i}">Compare with current</button></div>
    <pre class="vm-old">${esc(v.script)}</pre></div>`).join('')}</details>`;
}
function compareHTML(oldS, curS) {
  const a = oldS.split('\n'), b = curS.split('\n');
  const inB = new Set(b), inA = new Set(a);
  return `<div class="vm-cmp"><div><h4>Version</h4>${a.map((l) => `<p class="${inB.has(l) ? '' : 'del'}">${esc(l)}</p>`).join('')}</div><div><h4>Current</h4>${b.map((l) => `<p class="${inA.has(l) ? '' : 'add'}">${esc(l)}</p>`).join('')}</div></div>`;
}

// ---- autosave: every edit is kept in V.dirty (and in localStorage), saved after a short pause, and re-applied after
// every redraw, so the 2.5 s refresh while a job or the writer runs can never wipe unsaved typing.
const DRAFT_KEY = (id) => `vm.draft.${id}`;
function saveBadge() {
  const s = V.save || {};
  const t = s.state === 'saving' ? 'Saving…' : s.state === 'failed' ? `Save failed: ${s.error}` : Object.keys(V.dirty).length ? 'Unsaved changes' : s.at ? `Saved ${new Date(s.at).toLocaleTimeString()}` : 'Saved';
  return `<span class="badge ${s.state === 'failed' ? 'bad' : Object.keys(V.dirty).length || s.state === 'saving' ? 'warn' : 'ok'}" id="vmSave">${esc(t)}</span>`;
}
function paintSave() { const el = V?.root.querySelector('#vmSave'); if (el) el.outerHTML = saveBadge(); }
function stashDraft() { if (V?.p) { if (Object.keys(V.dirty).length) localStorage.setItem(DRAFT_KEY(V.p.id), JSON.stringify({ at: Date.now(), base: V.p.script, dirty: V.dirty })); else localStorage.removeItem(DRAFT_KEY(V.p.id)); } }
let autoTimer = 0;
function scheduleSave() { clearTimeout(autoTimer); autoTimer = setTimeout(() => flushSave(), 700); }
async function flushSave({ keepalive = false } = {}) {
  clearTimeout(autoTimer);
  // a changed (not yet saved) skill selection is saved together with the project
  const skDraft = V?.p && V.skillDraft[V.p.id];
  if (skDraft?.length && !sameSet(skDraft, savedSkills(V.p))) { try { await saveSkills(skDraft); } catch (e) { V.ui.toast(`Skills not saved: ${e.message}`); } }
  if (!V?.p || !Object.keys(V.dirty).length) return true;
  const id = V.p.id, sent = { ...V.dirty };
  const body = { ...sent };
  if ('script' in sent) body.scriptBase = V.p.script;
  V.save = { state: 'saving' }; paintSave();
  try {
    const res = await fetch(`/api/video-projects/${id}`, { method: 'PUT', keepalive, headers: { 'Content-Type': 'application/json', 'X-BloxStash': '1' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || res.statusText);
    if (!V || V.p?.id !== id) return true;
    V.p = { ...V.p, ...data };
    for (const [k, v] of Object.entries(sent)) if (V.dirty[k] === v) delete V.dirty[k]; // newer typing stays dirty
    V.save = { state: 'saved', at: Date.now() };
    stashDraft(); paintSave();
    return true;
  } catch (e) {
    if (V) { V.save = { state: 'failed', error: e.message }; stashDraft(); paintSave(); }
    return false;
  }
}
function captureFocus() {
  const a = document.activeElement;
  if (!V || !a || !V.root.contains(a)) return null;
  return { f: a.dataset?.f, script: a.dataset?.script, s: a.selectionStart, e: a.selectionEnd, top: a.scrollTop };
}
function reapplyDirty(focus) {
  for (const [k, v] of Object.entries(V.dirty)) {
    const el = k === 'script' ? V.root.querySelector('#vmScript') : V.root.querySelector(`[data-f="${k}"]`);
    if (el && el.value !== v) el.value = v;
  }
  if (focus) {
    const el = focus.script ? V.root.querySelector('#vmScript') : focus.f ? V.root.querySelector(`[data-f="${focus.f}"]`) : null;
    if (el) { el.focus(); try { el.setSelectionRange(focus.s, focus.e); } catch { /* selects */ } el.scrollTop = focus.top || 0; }
  }
}
function restoreLocalDraft() {
  if (!V?.p) return;
  let d = null; try { d = JSON.parse(localStorage.getItem(DRAFT_KEY(V.p.id)) || 'null'); } catch { d = null; }
  if (!d?.dirty) return;
  const real = Object.fromEntries(Object.entries(d.dirty).filter(([k, v]) => (k === 'script' ? V.p.script : V.p[k]) !== v));
  if (!Object.keys(real).length) { localStorage.removeItem(DRAFT_KEY(V.p.id)); return; }
  V.dirty = { ...real, ...V.dirty };
  V.ui.toast('Restored unsaved edits from this browser; saving them now');
  scheduleSave();
}
function recordHTML() {
  const r = V.record;
  if (!V.p) return '';
  if (!r) return '<p class="fine">No production record yet.</p>';
  return `<h4>Production record: ${esc(V.p.title)}</h4>
  <p class="fine">Filled only from what ran. Engine ${esc(r.engine)} · renderer ${esc(r.renderer)} · Roblox Studio used: ${r.robloxStudioUsed ? 'yes' : 'no'} · entry ${esc(r.entryPoint || '—')}${r.durationSeconds ? ` · ${r.durationSeconds} s at ${r.fps} fps` : ''}</p>
  ${r.skills.map((s) => `<div class="vm-skillrec"><b>${esc(s.name)}</b> <span class="badge ${s.loaded ? 'ok' : 'warn'}">${s.loaded ? 'loaded' : 'not loaded'}</span> <span class="badge ${s.used ? 'ok' : 'warn'}">${s.used ? 'used' : 'not used yet'}</span> <small>${esc(s.version || '')} ${esc(s.skillMdSha ? 'SKILL.md ' + s.skillMdSha : '')}</small>
    <ul>${(s.uses || []).map((u) => `<li><b>${esc(u.what)}</b>: ${esc(u.how)}${u.evidence ? ` <i>(${esc(u.evidence)})</i>` : ''}</li>`).join('')}</ul></div>`).join('')}
  ${r.renderCommand ? `<p class="fine">Render: <code>${esc(r.renderCommand)}</code></p>` : ''}
  ${r.qa ? `<p>QA: <span class="badge ${r.qa.passed ? 'ok' : 'bad'}">${r.qa.passed ? 'passed' : 'failed'}</span> v${r.qa.version}</p>` : ''}
  ${r.exported ? `<p class="fine">Exported: ${esc(r.exported.folder)} · Download Center ${esc(r.exported.downloadId)}</p>` : ''}
  <details><summary>${(r.scriptsExecuted || []).length} scripts executed</summary><ul>${(r.scriptsExecuted || []).slice(-60).map((x) => `<li><code>${esc(x.step)}</code> ${esc(x.program)} ${esc(x.script)}</li>`).join('')}</ul></details>
  ${(r.errors || []).length ? `<details><summary>${r.errors.length} error(s)</summary><ul>${r.errors.map((e) => `<li>${esc(e.step || '')}: ${esc(e.message)}</li>`).join('')}</ul></details>` : ''}`;
}
// ---- Python of the video engine (real checks from the worker; owner/admin only when members use the app)
function pythonHTML() {
  const py = V.py;
  if (!py) return '<h4>Python status</h4><p class="fine">Checking Python… <button class="btn tiny ghost" data-a="py" data-v="detect">Detect Python</button></p>';
  if (py.error) return `<h4>Python status</h4><p class="fine">${esc(py.error)}</p>`;
  const row = (l, ok, v) => `<li class="${ok ? 'ok' : 'bad'}"><b>${ok ? '✓' : '✕'}</b><div><strong>${esc(l)}</strong><span>${esc(v)}</span></div></li>`;
  const pk = py.packages || {};
  const r = V.pyResult;
  return `<h4>Python status ${py.ok ? '<span class="badge ok">working</span>' : '<span class="badge bad">needs repair</span>'}</h4>
  <ul class="vm-check">${row('Python installed', !!py.version, py.version ? `Python ${py.version}` : py.problem || 'not working')}
    ${row('Architecture', py.arch === '64bit', py.arch || 'unknown')}
    ${row('Executable', !!py.version, py.executable)}
    ${row('Virtual environment', !!py.venv, py.venv ? `${py.venv} (made from Python ${py.venvVersion || '?'})` : 'video-engine/.venv missing')}
    ${row('Base interpreter on disk', py.baseExists, py.base || 'unknown')}
    ${row('uv', !!py.uv, py.uv || 'not installed (needed only for automatic repair)')}
    ${row('Dependencies', !(py.missingPackages || []).length && !!py.version, Object.entries(pk).map(([k, v]) => `${k} ${v ? '✓' : '✕'}`).join(', ') || 'not checked')}
    ${row('Text-to-speech (Kokoro)', !!py.tts, py.tts ? 'available' : 'not available')}
    ${row('Word timing (faster-whisper)', !!py.whisper, py.whisper ? 'available' : 'not available')}</ul>
  <p class="fine">Checked ${esc(new Date(py.at).toLocaleTimeString())} by running the interpreter.</p>
  <div class="row wrap"><button class="btn tiny ghost" data-a="py" data-v="detect">Detect Python</button><button class="btn tiny" data-a="py" data-v="repair" ${py.ok ? 'disabled title="Python works: nothing to repair"' : ''}>Repair Python</button>
    <button class="btn tiny ghost" data-a="py" data-v="install" ${(py.missingPackages || []).length ? '' : 'disabled'}>Install Missing Dependencies</button><button class="btn tiny ghost" data-a="py" data-v="test-voice" ${py.ok ? '' : 'disabled'}>Test Voice Generation</button><button class="btn tiny ghost" data-a="py" data-v="logs">View Python Logs</button></div>
  ${V.pyBusy ? `<p class="callout">${esc(V.pyBusy)}</p>` : ''}
  ${r ? `<p class="callout ${r.ok === false ? 'bad' : 'ok'}">${esc(r.text)}</p>` : ''}`;
}
function engineHTML() {
  const st = V.status;
  const e = V.eng;
  if (!V.py && !V.pyLoading) { V.pyLoading = true; api('/api/engine/python').then((x) => { V.py = x; }).catch((er) => { V.py = { error: er.message }; }).finally(() => { V.pyLoading = false; if (V?.tab === 'engine') render(); }); }
  return `${pythonHTML()}<ul class="vm-check">${st.items.map((i) => `<li class="${i.ok ? 'ok' : 'bad'}"><b>${i.ok ? '✓' : '✕'}</b><div><strong>${esc(i.label)}</strong><span>${esc(i.value)}</span></div></li>`).join('')}</ul>
  <p class="fine">${esc(st.costs)} Remotion is free for individuals and small teams; companies need a Remotion company license (remotion.dev/license).</p>
  <button class="btn tiny ghost" data-a="recheck">Check again</button>
  ${e ? `<h4>Production settings (saved, used by every entry point)</h4><dl class="vm-props">${[['Video engine', e.settings.videoEngine], ['Story skill', e.settings.storySkill], ['Caption skill', e.settings.captionSkill], ['Roblox Studio', e.settings.robloxStudio], ['Renderer', e.settings.renderer], ['Visual style', e.settings.visualStyle], ['Length', `${e.settings.minSeconds}-${e.settings.maxSeconds} s (default ${e.settings.defaultSeconds})`], ['FPS / aspect', `${e.settings.fps} / ${e.settings.aspect}`], ['Default resolution', e.settings.defaultResolution]].map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
  <h4>Required skills</h4><ul class="vm-check">${e.skills.skills.map((s) => `<li class="${s.ok ? 'ok' : 'bad'}"><b>${s.ok ? '✓' : '✕'}</b><div><strong>${esc(s.name)}</strong><span>${esc(s.path)} · ${s.files} required files${s.version ? ' · ' + esc(s.version) : ''}${s.problems.length ? ' · ' + esc(s.problems.join(', ')) : ''}</span></div></li>`).join('')}</ul>` : ''}
  ${recordHTML()}`;
}

// ------------------------------------------------------------------ inspector (right)
function rightHTML() {
  const s = V.sel;
  if (s?.type === 'shot' && V.plan) {
    const shot = V.plan.shots[s.i];
    const k = shot.keys[0];
    const beats = V.plan.beats.filter((b) => b.from === shot.a);
    return `<h4>Shot ${s.i + 1}</h4><p><b>${esc(shot.name)}</b></p><p class="fine">${esc(shot.why)}</p>
    <dl class="vm-props"><dt>Start</dt><dd>${fmt(shot.a / V.plan.fps)} (frame ${shot.a})</dd><dt>Words</dt><dd>"${esc(shot.words)}"</dd>
    <dt>Camera</dt><dd>${k.p.map((x) => x.toFixed(1)).join(', ')}</dd><dt>Target</dt><dd>${k.l.map((x) => x.toFixed(1)).join(', ')}</dd><dt>FOV</dt><dd>${k.fov}</dd><dt>Keys</dt><dd>${shot.keys.length} (creep ${shot.creep})</dd></dl>
    ${beats.map((b) => `<p class="fine"><b>${esc(b.id)}</b>: ${esc(b.pose || 'idle')}, ${esc(b.expr || 'neutral')}${b.talk?.length ? ', talking' : ''}</p>`).join('')}
    <button class="btn tiny ghost" data-a="seekshot" data-i="${s.i}">Go to shot</button>`;
  }
  if (s?.type === 'char') {
    const c = V.lib.characters.find((x) => x.id === s.id);
    if (!c) return '';
    const L = c.look;
    const col = (k, l) => `<label class="field"><span>${l}</span><input type="color" data-c="look.${k}" value="${esc(L[k] || '#888888')}"></label>`;
    // optional parts: only stored when ticked (an unticked accessory is removed, never saved as grey)
    const optc = (k, l) => `<label class="field"><span><input type="checkbox" data-on="look.${k}" ${L[k] ? 'checked' : ''}> ${l}</span><input type="color" data-c="look.${k}" data-optional="1" value="${esc(L[k] || '#888888')}"></label>`;
    return `<h4>Character</h4>
    <label class="field"><span>Name</span><input data-c="name" value="${esc(c.name)}"></label>
    <div class="field-pair"><label class="field"><span>Role</span><select data-c="role">${opt(['hero', 'friend', 'side'], c.role)}</select></label><label class="field"><span>Hair</span><select data-c="look.hairStyle">${opt(['short', 'pony', 'bob', 'long', 'spiky', 'curly', 'messy', 'bald'], L.hairStyle || 'short')}</select></label></div>
    <div class="field-pair"><label class="field"><span>Build</span><select data-c="look.build">${opt(['classic', 'slim', 'broad'], L.build || 'classic')}</select></label><label class="chk"><input type="checkbox" data-flag="look.glasses" ${L.glasses ? 'checked' : ''}> Glasses</label></div>
    <div class="field-pair">${col('skin', 'Skin')}${col('hair', 'Hair')}</div>
    <div class="field-pair">${col('shirt', 'Shirt')}${col('pants', 'Pants')}</div>
    <div class="field-pair">${optc('jacket', 'Jacket')}${optc('shoes', 'Shoes')}</div>
    <div class="field-pair">${optc('cap', 'Cap')}${optc('headphones', 'Headphones')}</div>
    <div class="field-pair">${optc('backpack', 'Backpack')}${optc('tie', 'Tie')}</div>
    <div class="field-pair">${optc('apron', 'Apron')}${optc('sash', 'Sash')}</div>
    <p class="fine">This look is used unchanged in every video; the renderer never alters a library character.</p>
    <label class="field"><span>Personality</span><input data-c="personality" value="${esc(c.personality || '')}"></label>
    <label class="field"><span>Voice (Kokoro)</span><select data-c="voice">${opt(KOKORO, c.voice)}</select></label>
    <button class="btn tiny" data-a="savechar">Save character</button> <button class="btn tiny danger" data-a="delchar">Delete</button>`;
  }
  if (s?.type === 'world') {
    const w = V.lib.worlds.find((x) => x.id === s.id);
    if (!w) return '';
    return `<h4>World</h4><label class="field"><span>Name</span><input data-w="name" value="${esc(w.name)}"></label>
    <div class="field-pair"><label class="field"><span>Sky top</span><input type="color" data-w="sky0" value="${esc(w.plan.sky[0])}"></label><label class="field"><span>Horizon</span><input type="color" data-w="sky1" value="${esc(w.plan.sky[1])}"></label></div>
    <label class="field"><span>Ground</span><select data-w="ground">${opt(['cobble', 'asphalt', 'grass'], w.plan.ground)}</select></label>
    ${w.plan.buildings.filter((b) => b.sign).map((b, i) => `<label class="field"><span>Sign ${i + 1}</span><input data-sign="${i}" value="${esc(b.sign[0])}"></label>`).join('')}
    <button class="btn tiny" data-a="saveworld">Save world</button>`;
  }
  if (V.p && V.plan) return `<h4>Project</h4><dl class="vm-props"><dt>World</dt><dd>${V.p.worldId === "auto" ? "Automatic from the story" : esc(V.lib.worlds.find((w) => w.id === V.p.worldId)?.name || "")}</dd><dt>Cast</dt><dd>${V.p.castIds.map(esc).join(', ')}</dd><dt>Shots</dt><dd>${V.plan.shots.length} (mean ${V.p.stages?.plan?.meanShotSeconds}s)</dd><dt>Frames</dt><dd>${V.plan.totalFrames} at ${V.plan.fps} fps</dd><dt>Output</dt><dd>${esc(V.p.output.preset)}</dd></dl><p class="fine">Select a shot, a character or a world to edit its properties.</p>`;
  return '<p class="fine">Select a shot, character or world.</p>';
}

// ------------------------------------------------------------------ timeline
function timelineHTML() {
  const pl = V.plan;
  if (!pl) return '<p class="fine">The timeline appears after the preview is generated (scenes, voice, dialogue, animation, camera, sound effects, captions, music).</p>';
  const T = pl.totalFrames, fps = pl.fps;
  const pct = (f) => `${(f / T) * 100}%`;
  const block = (a, b, label, cls, attrs = '') => `<div class="tl-b ${cls}" style="left:${pct(a)};width:${pct(Math.max(1, b - a))}" title="${esc(label)}" ${attrs}>${esc(label)}</div>`;
  const shots = pl.shots.map((s, i) => block(s.a, i + 1 < pl.shots.length ? pl.shots[i + 1].a : T, `${i + 1}`, 'scene', `data-a="selshot" data-i="${i}"`)).join('');
  const voice = (V.words || []).map((w) => block(w.s * fps, w.e * fps, w.w, 'voice')).join('');
  const talk = pl.beats.flatMap((b) => (b.talk || []).map(([a, e]) => block(a, e, `${b.id} talks`, 'talk'))).join('');
  const anim = pl.beats.filter((b) => b.pose && b.pose !== 'idle').map((b) => block(b.from, b.to, `${b.id}: ${b.pose}`, 'anim')).join('');
  const cam = pl.shots.map((s, i) => block(s.a, i + 1 < pl.shots.length ? pl.shots[i + 1].a : T, s.name.replace(/^\d+-/, ''), 'cam')).join('');
  const sfx = [...pl.stickers.map((s) => block(s.at, s.at + 8, s.text, 'sfx')), ...pl.kicks.map((k) => block(k, k + 8, 'impact', 'sfx'))].join('');
  const caps = (V.caps || []).map((c) => block(c.in * fps, c.out * fps, c.text, 'cap')).join('');
  const music = V.p.audio.musicFile ? block(0, T, V.p.audio.musicFile, 'music') : '';
  const rows = [['Scenes', shots], ['Voice', voice], ['Dialogue', talk], ['Animation', anim], ['Camera', cam], ['SFX', sfx], ['Captions', caps || '<span class="fine">after render</span>'], ['Music', music || '<span class="fine">none</span>']];
  return `<div class="tl-grid" data-a="scrub">${rows.map(([n, c]) => `<div class="tl-name">${n}</div><div class="tl-lane">${c}</div>`).join('')}<div class="tl-ph" id="vmPlayhead" style="left:${pct(V.frame)}"></div></div>`;
}

// ------------------------------------------------------------------ events
// Production Skills buttons: the selection is a draft until Save Skills (or the project's next save) stores it
async function saveSkills(list) {
  const p = V.p;
  const r = await api(`/api/video-projects/${p.id}`, { method: 'PUT', body: { skills: list } });
  V.p = { ...V.p, skills: r.skills, skillVersions: r.skillVersions, skillsSavedAt: r.skillsSavedAt };
  delete V.skillDraft[p.id];
  return r;
}
async function skillAction(a, b) {
  const p = V.p, ui = V.ui; if (!p) return;
  const all = V.pskills?.skills || [], ok = all.filter((s) => s.compatible).map((s) => s.name);
  let sel = skillSel().slice();
  try {
    if (a === 'sk-retry') { V.pskillsStale = true; return refresh(true); }
    if (a === 'sk-all') sel = [...sel.filter((n) => ok.includes(n)), ...ok.filter((n) => !sel.includes(n))];
    else if (a === 'sk-clear') sel = sel.slice(0, 1);
    else if (a === 'sk-rmmissing') { sel = sel.filter((n) => ok.includes(n)); if (!sel.length) { ui.toast('Every selected skill is missing: pick at least one installed skill.'); V.skillDraft[p.id] = sel; return render(); } }
    else if (a === 'sk-reset') sel = [...(V.pskills?.factory || ['roblox-reels', 'roblox-in-this-town', 'captions'])];
    else if (a === 'sk-default') { const r = await api('/api/skills/production/defaults', { method: 'PUT', body: { skills: sel } }); V.pskills.defaults = r.defaults; ui.toast(`New projects will start with: ${r.defaults.join(', ')} (this project is unchanged)`); return render(); }
    if (a === 'sk-save' || a === 'sk-reset' || a === 'sk-rmmissing') {
      if (!sel.length) return ui.toast('Select at least one skill.');
      b.disabled = true;
      await saveSkills(sel);
      ui.toast(a === 'sk-reset' ? 'Reset to the default skills and saved (custom skills stay installed)' : `Skills saved for this project: ${sel.join(', ')}`);
      return render();
    }
    V.skillDraft[p.id] = sel; render();
  } catch (err) { if (b) b.disabled = false; ui.toast(err.message); }
}

async function onClick(e) {
  const b = e.target.closest('[data-a]');
  if (!b || !V) return;
  const a = b.dataset.a;
  const { ui } = V;
  const p = V.p;
  const val = (id) => V.root.querySelector('#' + id)?.value ?? '';
  try {
    if (a === 'scrub') {
      const lane = e.target.closest('.tl-lane');
      if (!lane || !V.plan) return;
      const r = lane.getBoundingClientRect();
      V.preview?.seek(((e.clientX - r.left) / r.width) * V.plan.totalFrames);
      if (!e.target.closest('[data-a="selshot"]')) return;
    }
    if (a === 'projtoggle') { V.projCollapsed = !V.projCollapsed; localStorage.setItem('vm.projCollapsed', V.projCollapsed ? '1' : '0'); return render(); }
    if (a === 'mk-toggle') { V.makeOpen = !V.makeOpen; localStorage.setItem('vm.makeOpen', V.makeOpen ? '1' : '0'); return render(); }
    if (a === 'pdup') { e.stopPropagation(); await flushSave(); const np = await api(`/api/video-projects/${b.dataset.id}/duplicate`, { method: 'POST' }); V.projectId = np.id; localStorage.setItem('vm.project', np.id); ui.toast('Project duplicated (story, skills and settings copied)'); return refresh(false); }
    if (a === 'pdel') {
      e.stopPropagation();
      const x = V.projects.find((y) => y.id === b.dataset.id);
      if (!confirm(`Delete "${x?.title}"?\n\nThe project folder (story, versions, videos) is moved to video-engine/trash, where it can be restored by moving it back. Its videos leave the Download Center list.`)) return;
      if (b.dataset.id === V.projectId) await flushSave();
      const r = await api(`/api/video-projects/${b.dataset.id}`, { method: 'DELETE' });
      if (b.dataset.id === V.projectId) { V.projectId = null; localStorage.removeItem('vm.project'); }
      ui.toast(`Deleted: moved to ${r.movedTo}`); return refresh(false);
    }
    if (a && a.startsWith('sk-')) return skillAction(a, b);
    if (a === 'py') {
      const v = b.dataset.v;
      if (v === 'logs') { const l = await api('/api/engine/python/logs'); ui.openModal(`<div class="modal-head"><h2>Python log</h2><button class="icon-btn" onclick="BV.closeModal()">✕</button></div><pre class="vm-log">${esc(l.log || '(empty)')}</pre>`, 'wide'); return; }
      V.pyBusy = { detect: 'Running Python…', repair: 'Repairing: reinstalling the missing Python with uv (can take a minute)…', install: 'Installing the missing packages into video-engine/.venv…', 'test-voice': 'Generating a short real narration with Kokoro…' }[v]; V.pyResult = null; render();
      try {
        const r = await api(`/api/engine/python/${v}`, { method: 'POST' });
        if (v === 'detect') { V.py = r; V.pyResult = { ok: r.ok, text: r.ok ? `Python ${r.version} (${r.arch}) works.` : r.problem }; }
        else if (v === 'test-voice') V.pyResult = r.ok ? { ok: true, text: `Voice generated: ${r.seconds} s, ${r.rate} Hz, ${r.voice}, ${Math.round(r.bytes / 1024)} KB (${r.file}).` } : { ok: false, text: r.problem };
        else { V.py = r.status; V.pyResult = { ok: r.status?.ok, text: `${r.note || ''} ${(r.steps || []).join('; ')}`.trim() }; }
      } catch (er) { V.pyResult = { ok: false, text: er.message }; }
      V.pyBusy = null; V.status = await api('/api/engine/status').catch(() => V.status); return render();
    }
    if (a === 'tab') { V.tab = b.dataset.v; localStorage.setItem('vm.lastTab', V.tab); return render(); }
    if (a === 'genfull' || a === 'fullretry') {
      if (b.disabled) return;
      b.disabled = true;
      await flushSave(); // the run uses exactly what Video Maker shows now
      V.full = await api(`/api/video-projects/${p.id}/full`, { method: 'POST', body: { via: V.via || 'auto', retry: a === 'fullretry' } });
      ui.toast(a === 'fullretry' ? 'Retrying from the failed step' : 'Generate Full Video started');
      return refresh(false);
    }
    if (a === 'fullctl') { V.full = await api(`/api/video-projects/${p.id}/full/${b.dataset.v}`, { method: 'POST' }); ui.toast(`${b.dataset.v} requested`); return refresh(false); }
    if (a === 'fulllogs') { const l = await api(`/api/video-projects/${p.id}/full/logs`); ui.openModal(`<div class="modal-head"><h2>Generate Full Video log</h2><button class="icon-btn" onclick="BV.closeModal()">✕</button></div><pre class="vm-log">${esc(l.log || '(empty)')}</pre>`, 'wide'); return; }
    if (a === 'fullopen') return ui.go('#/download');
    if (a === 'play') return V.preview?.play();
    if (a === 'pause') return V.preview?.pause();
    if (a === 'stop') return V.preview?.stop();
    if (a === 'full') return V.preview?.fullscreen();
    if (['pick', 'newp', 'skillwrite', 'retrywrite', 'cancelwrite', 'preview', 'final', 'approve-script', 'savever', 'restorever', 'dup', 'savescript'].includes(a)) await flushSave(); // save before risky actions
    if (a === 'showvers') { V.showVers = true; render(); V.root.querySelector('#vmVers')?.scrollIntoView({ block: 'start' }); return; }
    if (a === 'openai') return ui.go('#/connect');
    if (a === 'comparever') { const v = p.scriptVersions[Number(b.dataset.i)]; ui.openModal(`<div class="modal-head"><h2>Compare v${v.n || Number(b.dataset.i) + 1} with the current script</h2><button class="icon-btn" onclick="BV.closeModal()">✕</button></div>${compareHTML(v.script, V.dirty.script ?? p.script ?? '')}`, 'wide'); return; }
    if (a === 'pick') { V.projectId = b.dataset.id; localStorage.setItem('vm.project', V.projectId); V.sel = null; V.planStamp = null; return refresh(false); }
    if (a === 'newp') { V.projectId = null; V.p = null; V.plan = null; V.tab = 'story'; return render(); }
    if (a === 'selshot') { V.sel = { type: 'shot', i: Number(b.dataset.i) }; V.preview?.seek(V.plan.shots[V.sel.i].a + 2); return render(); }
    if (a === 'seekshot') return V.preview?.seek(V.plan.shots[Number(b.dataset.i)].a + 2);
    if (a === 'selchar') { V.sel = { type: 'char', id: b.dataset.id }; return render(); }
    if (a === 'selworld') { V.sel = { type: 'world', id: p?.worldId || V.lib.worlds[0].id }; return render(); }
    b.disabled = true;
    if (a === 'create') {
      const castIds = [val('np-hero'), val('np-friend')].filter(Boolean);
      if (!val('np-music') && !V.music?.allVideos) return V.ui.toast('Choose background music: Yes or No');
      const np = await api('/api/video-projects', { method: 'POST', body: { music: val('np-music') || (V.music?.allVideos ? 'yes' : ''), format: val('np-format'), title: val('np-title'), premise: val('np-premise'), worldId: val('np-world'), castIds, targetSeconds: Number(val('np-len')), preset: val('np-preset') } });
      V.projectId = np.id; localStorage.setItem('vm.project', np.id); V.tab = 'story'; localStorage.removeItem(NPKEY); // the idea now lives in the saved project
      ui.toast('Project created: write or generate the script, then approve it');
    } else if (a === 'dup') {
      const np = await api(`/api/video-projects/${p.id}/duplicate`, { method: 'POST' });
      V.projectId = np.id; ui.toast('Project duplicated');
    } else if (a === 'folder') {
      await api(`/api/video-projects/${p.id}/open-folder`, { method: 'POST' });
    } else if (a === 'savescript') {
      ui.toast(Object.keys(V.dirty).length ? 'Could not save yet (see the save status)' : 'Saved');
    } else if (a === 'approve-script') {
      if (Object.keys(V.dirty).length) throw new Error('Your latest edits are not saved yet, so the story was not approved. Check the save status and try again.');
      await api(`/api/video-projects/${p.id}/approve`, { method: 'POST', body: { what: 'script' } });
      ui.toast('Story approved');
    } else if (a === 'skillwrite' || a === 'retrywrite') {
      if (Object.keys(V.dirty).length) throw new Error('Your edits could not be saved, so generation did not start (nothing was lost; they are kept in this browser). Check the save status.');
      const action = a === 'retrywrite' ? (p.storyWriter?.action || 'generate') : b.dataset.v;
      const st = await api(`/api/video-projects/${p.id}/write-story`, { method: 'POST', body: { action, via: b.dataset.via || V.via } });
      ui.toast(st.state === 'running' ? `Story writer started (${st.route === 'claude-code' ? 'Claude Code skills' : st.route})` : 'Story writer could not start: setup required (details in the Story tab)');
    } else if (a === 'cancelwrite') {
      await api(`/api/video-projects/${p.id}/write-story`, { method: 'DELETE' });
      ui.toast('Generation cancelled. Your project is unchanged.');
    } else if (a === 'savever') {
      await api(`/api/video-projects/${p.id}/versions`, { method: 'POST', body: { label: 'saved by you' } });
      ui.toast('Version saved');
    } else if (a === 'restorever') {
      const v = p.scriptVersions[Number(b.dataset.i)];
      if (!confirm(`Restore v${v.n || Number(b.dataset.i) + 1}? The current script is saved as a version first.`)) return;
      await api(`/api/video-projects/${p.id}/versions/${b.dataset.i}/restore`, { method: 'POST' });
      ui.toast('Version restored; the previous script is kept as a version');
    } else if (a === 'testai') {
      const provs = (V.ai?.routes?.providers || []).filter((x) => x.saved);
      if (!provs.length) { ui.toast('No Connect AI text provider key saved yet'); return ui.go('#/connect'); }
      for (const x of provs) { const r = await api(`/api/ai/providers/${x.id}/test`, { method: 'POST', body: {} }); ui.toast(`${x.name}: ${r.state === 'connected' ? 'connected' : r.detail}`); }
      V.aiStale = true;
    } else if (a === 'preview') {
      await api('/api/video-jobs', { method: 'POST', body: { projectId: p.id, what: 'preview' } });
      ui.toast('Generating voice, word timing, shot plan and still previews…');
    } else if (a === 'approve-stills') {
      await api(`/api/video-projects/${p.id}/approve`, { method: 'POST', body: { what: 'stills' } });
      ui.toast('Visual direction approved: you can render the final video');
    } else if (a === 'final') {
      if (p.music && !p.music.decided) { // asked for every new video
        const yes = confirm(`Background music for this video?\n\nOK = YES, use "${V.music?.title || 'Reference Track'}" (cut exactly at the end of the video)\nCancel = NO music`);
        if (yes && !V.music?.hasAudio) { await api(`/api/video-projects/${p.id}`, { method: 'PUT', body: { music: { enabled: true } } }); V.tab = 'audio'; ui.toast('Audio file required. Upload an authorized version of the song in Audio, then start the render again.'); return refresh(false); }
        await api(`/api/video-projects/${p.id}`, { method: 'PUT', body: { music: { enabled: yes } } });
      }
      await api('/api/video-jobs', { method: 'POST', body: { projectId: p.id, what: 'final' } });
      ui.toast('Rendering the final video…');
    } else if (a === 'job') {
      await api(`/api/video-jobs/${p.job.id}/${b.dataset.v}`, { method: 'POST' });
    } else if (a === 'logs') {
      const l = await api(`/api/video-jobs/${p.job.id}/logs`);
      ui.openModal(`<div class="modal-head"><h2>Job log</h2><button class="icon-btn" onclick="BV.closeModal()">✕</button></div><pre class="vm-log">${esc(l.log || '(empty)')}</pre>`, 'wide');
      return;
    } else if (a === 'pickworld') {
      await api(`/api/video-projects/${p.id}`, { method: 'PUT', body: { worldId: b.dataset.id } });
      V.sel = { type: 'world', id: b.dataset.id };
    } else if (a === 'newchar') {
      const id = 'char-' + Date.now().toString(36);
      V.lib.characters.push({ id, name: 'New character', role: 'side', personality: '', voice: 'am_puck', look: { skin: '#e8b48f', shirt: '#4f7f86', pants: '#3d4352', hair: '#3b2a20', hat: '#888888', hairStyle: 'short' } });
      V.lib = await api('/api/library', { method: 'PUT', body: { characters: V.lib.characters } });
      V.sel = { type: 'char', id };
    } else if (a === 'savechar' || a === 'delchar') {
      const c = V.lib.characters.find((x) => x.id === V.sel.id);
      if (a === 'delchar') {
        if (!confirm(`Delete ${c.name} from the library?`)) return;
        V.lib.characters = V.lib.characters.filter((x) => x !== c); V.sel = null;
      } else {
        V.root.querySelectorAll('[data-c]').forEach((el) => {
          const k = el.dataset.c;
          if (!k.startsWith('look.')) { c[k] = el.value; return; }
          const on = el.dataset.optional ? V.root.querySelector(`[data-on="${k}"]`)?.checked : true;
          if (on) c.look[k.slice(5)] = el.value; else delete c.look[k.slice(5)];
        });
        V.root.querySelectorAll('[data-flag]').forEach((el) => { const k = el.dataset.flag.slice(5); if (el.checked) c.look[k] = true; else delete c.look[k]; });
      }
      V.lib = await api('/api/library', { method: 'PUT', body: { characters: V.lib.characters } });
      ui.toast(a === 'delchar' ? 'Character deleted' : 'Character saved (regenerate the preview to see it)');
    } else if (a === 'saveworld') {
      const w = V.lib.worlds.find((x) => x.id === V.sel.id);
      const g = (k) => V.root.querySelector(`[data-w="${k}"]`)?.value;
      w.name = g('name'); w.plan.sky = [g('sky0'), g('sky1')]; w.plan.ground = g('ground');
      const signed = w.plan.buildings.filter((x) => x.sign);
      V.root.querySelectorAll('[data-sign]').forEach((el) => { const bd = signed[Number(el.dataset.sign)]; bd.sign[0] = el.value.toUpperCase().slice(0, 14); });
      w.locations = signed.map((x) => x.sign[0]);
      V.lib = await api('/api/library', { method: 'PUT', body: { worlds: V.lib.worlds } });
      ui.toast('World saved (regenerate the preview to see it)');
    } else if (a === 'savestyle' || a === 'resetstyle') {
      const st = { preset: V.style.saved.preset };
      V.root.querySelectorAll('[data-s]').forEach((el) => { st[el.dataset.s] = el.type === 'range' ? Number(el.value) : el.value; });
      const r = await api('/api/engine/style', { method: 'PUT', body: a === 'resetstyle' ? { reset: true, projectId: p?.id } : { style: st, projectId: p?.id } });
      V.style.saved = r.saved;
      ui.toast(`Style saved for all new projects${r.project ? ' and applied to this one: regenerate the preview to see it' : ''}`);
    } else if (a === 'musicyes' || a === 'musicno') {
      if (a === 'musicyes' && !V.music?.hasAudio) ui.toast('Audio file required. Upload an authorized version of the selected song.');
      await api(`/api/video-projects/${p.id}`, { method: 'PUT', body: { music: { enabled: a === 'musicyes' } } });
    } else if (a === 'musicmeta') {
      V.music = await api('/api/music', { method: 'PUT', body: { title: V.root.querySelector('#vmSongTitle').value, artist: V.root.querySelector('#vmSongArtist').value, license: V.root.querySelector('#vmSongLicense').value } }); ui.toast('Song details saved');
    } else if (a === 'musicdel') {
      if (!confirm('Remove the uploaded song file? Videos already rendered keep their sound.')) return;
      V.music = await api('/api/music/file', { method: 'DELETE' });
    } else if (a === 'nomusic') {
      await api(`/api/video-projects/${p.id}`, { method: 'PUT', body: { audio: { ...p.audio, removeMusic: true } } });
    } else if (a === 'library' || a === 'schedule') {
      const v = p.versions.find((x) => String(x.v) === b.dataset.v);
      const id = ui.addVideo({ title: p.title, serverUrl: fileUrl(p.id, v.captioned), imageUrl: fileUrl(p.id, 'out/stills/s_0000.jpg'), duration: Math.round(v.seconds), caption: p.premise.slice(0, 120), quality: v.preset, shape: 'Portrait 9:16', status: 'Done', projectId: `reels:${p.id}`, reelsVersion: v.v });
      ui.toast('Saved to My Videos');
      if (a === 'schedule') ui.scheduleModal(id);
    } else if (a === 'recheck') {
      V.status = await api('/api/engine/status?force=1');
    }
    await refresh(['create', 'newchar', 'savechar', 'delchar', 'saveworld', 'recheck'].includes(a));
  } catch (err) {
    ui.toast(err.message);
    if (V) await refresh(false);
  } finally {
    if (b.isConnected) b.disabled = false;
  }
}

let saveTimer = 0;
async function onChange(e) {
  const el = e.target;
  if (V && el.id === 'projSort') { V.projSort = el.value; localStorage.setItem('vm.projSort', el.value); return render(); }
  if (!V?.p) return;
  if (el.dataset.sk) {
    const sel = skillSel().filter((n) => n !== el.dataset.sk);
    if (el.checked) sel.push(el.dataset.sk);
    if (!sel.length) { el.checked = true; return V.ui.toast('At least one skill stays selected.'); }
    V.skillDraft[V.p.id] = sel; return render();
  }
  if (el.id === 'vmSong' && el.files?.[0]) {
    try { V.music = await api('/api/music/file', { method: 'POST', raw: el.files[0] }); V.ui.toast(`Song uploaded: ${V.music.duration.toFixed(2)} s`); render(); } catch (err) { V.ui.toast(err.message); }
    return;
  }
  if (el.id === 'vmMusic' && el.files?.[0]) {
    try { await api(`/api/video-projects/${V.p.id}/music`, { method: 'POST', raw: el.files[0] }); V.ui.toast('Music added'); await refresh(false); } catch (err) { V.ui.toast(err.message); }
    return;
  }
  if (el.dataset.a === 'castpick') {
    const ids = new Set(V.p.castIds);
    if (el.checked) ids.add(el.dataset.id); else ids.delete(el.dataset.id);
    await api(`/api/video-projects/${V.p.id}`, { method: 'PUT', body: { castIds: [...ids] } }).catch((err) => V.ui.toast(err.message));
    return refresh(false);
  }
  if (el.id === 'vmVia') { V.via = el.value; localStorage.setItem('vm.via', el.value); return; }
  const f = el.dataset.f;
  const briefField = f?.startsWith('brief.');
  if (!f || (isText(el) && !briefField)) return; // text fields autosave from onInput; brief fields save on change (blur)
  const [k, sub] = f.split('.');
  const value = el.type === 'number' || el.dataset.num ? Number(el.value) : el.value;
  // merge into one pending save: two quick changes must both be saved (the old shared timer dropped the first)
  if (briefField) pendingSel = { ...pendingSel, brief: { ...(pendingSel.brief || {}), [sub]: value } }; // only the edited field: it becomes "edited"
  else pendingSel = sub ? { ...pendingSel, [k]: { ...V.p[k], ...(pendingSel[k] || {}), [sub]: value } } : { ...pendingSel, [k]: value };
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const body = pendingSel; pendingSel = {};
    try { V.p = { ...V.p, ...(await api(`/api/video-projects/${V.p.id}`, { method: 'PUT', body })) }; V.save = { state: 'saved', at: Date.now() }; paintSave(); if (Object.keys(body).some((x) => ['voice', 'output', 'captions', 'music', 'brief'].includes(x))) render(); } catch (err) { pendingSel = { ...body, ...pendingSel }; V.save = { state: 'failed', error: err.message }; paintSave(); V.ui.toast(err.message); }
  }, 250);
}
let pendingSel = {};
const isText = (el) => el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'range', 'color', 'file', 'number'].includes(el.type));
function onInput(e) {
  const el = e.target;
  if (V && /^np-/.test(el.id)) { const v = (id) => V.root.querySelector('#' + id)?.value || ''; localStorage.setItem(NPKEY, JSON.stringify({ format: v('np-format'), title: v('np-title'), premise: v('np-premise'), at: Date.now() })); return; }
  if (V && el.id === 'projSearch') { V.projSearch = el.value; const l = V.root.querySelector('#vmPlist'); if (l) l.innerHTML = projectCards(); return; }
  if (!V?.p) return;
  const k = el.dataset.script ? 'script' : el.dataset.f && !el.dataset.f.includes('.') && isText(el) ? el.dataset.f : null;
  if (!k) return;
  V.dirty[k] = el.value;
  stashDraft(); paintSave(); scheduleSave();
}


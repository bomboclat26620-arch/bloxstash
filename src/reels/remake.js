// Remake: LEFT sources (import a video, your BlockViral videos, remake settings) · CENTER player, timeline with the
// candidate frames, selected thumbnail · RIGHT analysis (spoken hook, frame candidates, why frames were rejected),
// thumbnail actions and "Create remake project". The thumbnail is always a real frame of the source video; a frame
// you choose is kept (re-analysis never replaces it unless you ask for another automatic selection).
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function api(path, { method = 'GET', body, raw, headers } = {}) {
  const res = await fetch(path, { method, headers: raw ? { 'X-BloxStash': '1', ...headers } : { 'Content-Type': 'application/json', 'X-BloxStash': '1' }, body: raw || (body ? JSON.stringify(body) : undefined) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
const fmtT = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
let M = null;
export const remakePage2 = () => '<div id="rmRoot" class="rx"><div class="card">Loading Remake…</div></div>';
export function unmountRemake() { M = null; }

export async function mountRemake(root, ui) {
  M = { root, ui, sid: localStorage.getItem('rm.sel') || null, d: null, busy: '', tab: 'frames' };
  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('dragover', (e) => { const z = e.target.closest('.rm-drop'); if (z) { e.preventDefault(); z.classList.add('over'); } });
  root.addEventListener('dragleave', (e) => e.target.closest('.rm-drop')?.classList.remove('over'));
  root.addEventListener('drop', (e) => { const z = e.target.closest('.rm-drop'); if (!z) return; e.preventDefault(); z.classList.remove('over'); const f = e.dataTransfer.files?.[0]; if (f) upload(f); });
  await loadSources();
  if (M?.sid) await open(M.sid); else draw();
}
async function loadSources() { try { M.src = await api('/api/remake/sources'); } catch (e) { M.src = { imported: [], library: [], error: e.message }; } }
async function open(sid) {
  if (!M) return;
  M.sid = sid; localStorage.setItem('rm.sel', sid);
  try { M.d = await api(`/api/remake/${sid}`); } catch (e) { M.d = null; M.sid = null; localStorage.removeItem('rm.sel'); draw(); return M.ui.toast(e.message); }
  draw();
  if (!M.d.analysis) await analyze({});
}
async function analyze(opts) {
  if (!M?.sid) return;
  M.busy = opts.another ? 'Picking another selection…' : 'Analyzing frames across the whole video…'; draw();
  try { M.d = await api(`/api/remake/${M.sid}/analyze`, { method: 'POST', body: opts }); } catch (e) { M.ui.toast(e.message); }
  if (!M) return;
  M.busy = ''; await loadSources(); draw();
}

function draw() {
  if (!M) return;
  const d = M.d, a = d?.analysis, sel = d?.selection, set = d?.settings || {};
  const item = (x) => `<button class="rm-item ${x.id === M.sid ? 'on' : ''}" data-a="open" data-id="${esc(x.id)}">${x.state?.thumb ? `<img src="${esc(x.state.thumb)}" alt="">` : '<img alt="">'}<span>${esc(x.title)}<small>${x.seconds ? Math.round(x.seconds) + ' s' : ''}${x.state?.analyzed ? ` · ${x.state.candidates} candidates` : ' · not analyzed'}${x.state?.selected?.manual ? ' · your frame' : ''}${x.state?.project ? ' · project made' : ''}</small></span></button>`;
  M.root.innerHTML = `<div class="rm-layout">
  <div class="rm-left">
    <div class="card"><h3>Video</h3>
      <label class="rm-drop" data-a="pick">Drop a video here or click to import<br><span class="fine">MP4, MOV, WEBM or MKV · up to 800 MB / 30 min · only videos you may use</span><input type="file" id="rmFile" accept="video/mp4,video/quicktime,video/webm,video/x-matroska" hidden></label>
      ${M.busy.startsWith('Uploading') ? `<p class="fine">${esc(M.busy)}</p>` : ''}
      <h4>Imported</h4><div class="rm-list">${M.src.imported.map(item).join('') || '<p class="fine">No imported videos yet.</p>'}</div>
      <h4>Your BlockViral videos</h4><div class="rm-list">${M.src.library.map(item).join('') || '<p class="fine">No rendered videos yet.</p>'}</div>
    </div>
    ${d ? `<div class="card"><h3>Remake settings</h3>
      <label class="field"><span>Your remake (what the new story is)</span><textarea data-s="prompt" rows="4" placeholder="Same rule-world idea, but the town is underwater and Nova is the only one who can't swim…">${esc(set.prompt || '')}</textarea></label>
      <label class="field"><span>Keep from the source</span><input data-s="keep" value="${esc(set.keep || '')}" placeholder="the hook pattern, the twist timing"></label>
      <label class="field"><span>Change</span><input data-s="change" value="${esc(set.change || '')}" placeholder="characters, place, ending"></label>
      <div class="field-pair"><label class="field"><span>Tone</span><select data-s="tone">${['Rule world with a twist', 'Funny', 'Mysterious', 'Eerie', 'Warm', 'Dramatic'].map((t) => `<option ${set.tone === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="field"><span>Length</span><select data-s="targetSeconds">${[50, 52, 55, 58, 60].map((n) => `<option value="${n}" ${Number(set.targetSeconds || 55) === n ? 'selected' : ''}>${n} s</option>`).join('')}</select></label></div>
      <p class="fine">Saved automatically. The remake is a new original story made by the Roblox Reels engine; the source video is never copied into it.</p></div>` : ''}
  </div>
  <div class="rm-center card">${d ? `
    <h3>${esc(d.source.title)}</h3>
    <video id="rmVideo" class="rm-video" src="${esc(d.video)}" controls playsinline preload="metadata"></video>
    <div class="rm-timeline" id="rmTl" data-a="seek" title="Click to jump; the white line is the player position">
      ${(a?.candidates || []).map((c, i) => `<i class="tick ${i === 0 ? 'best' : ''}" style="left:${(100 * c.t / a.video.seconds).toFixed(2)}%" title="candidate ${fmtT(c.t)} · score ${c.score}"></i>`).join('')}
      ${sel && a ? `<i class="tick sel" style="left:${(100 * sel.t / a.video.seconds).toFixed(2)}%" title="selected ${fmtT(sel.t)}"></i>` : ''}<i class="head" id="rmHead"></i></div>
    <div class="row wrap"><button class="btn small ghost" data-a="useframe">Use the frame at the player position</button><span class="fine">Pause the video on any moment, then use it as the thumbnail.</span></div>
    <h4>Selected thumbnail ${sel ? `<span class="badge ${sel.manual ? 'ok' : ''}">${sel.manual ? 'your choice' : 'automatic'}</span>${sel.confirmed ? ' <span class="badge ok">confirmed</span>' : ''}` : ''}</h4>
    ${sel ? `<img class="rm-thumb" src="${esc(sel.url)}" alt=""><p class="fine">Frame at ${fmtT(sel.t)} (${esc(sel.why)}). Real frame of the source video.</p>` : `<p class="fine">${M.busy || 'No thumbnail yet.'}</p>`}`
    : '<h3>Pick or import a video</h3><p class="fine">Remake analyzes the whole video, picks its strongest frame as the thumbnail and turns your idea into a new Roblox Reels project.</p>'}
  </div>
  <div class="rm-right">${d ? rightHTML(d) : ''}</div></div>`;
  const v = M.root.querySelector('#rmVideo');
  if (v) { v.ontimeupdate = () => { const h = M?.root.querySelector('#rmHead'); if (h && v.duration) h.style.left = (100 * v.currentTime / v.duration) + '%'; }; if (sel) v.addEventListener('loadedmetadata', () => { v.currentTime = sel.t; }, { once: true }); }
}
function rightHTML(d) {
  const a = d.analysis, sel = d.selection, h = d.hook;
  return `<div class="card"><div class="rm-tabs">${[['frames', 'Thumbnail'], ['hook', 'Hook'], ['why', 'Rejected']].map(([k, l]) => `<button class="chip ${M.tab === k ? 'on' : ''}" data-a="tab" data-v="${k}">${l}</button>`).join('')}</div>
    ${M.busy && !M.busy.startsWith('Uploading') ? `<p class="callout">${esc(M.busy)}</p>` : ''}
    ${M.tab === 'frames' ? (a ? `<p class="fine">${a.framesCount} frames sampled across ${Math.round(a.video.seconds)} s · ${a.sceneCuts.length} scene cuts · ${a.rejected} rejected · best ${a.candidates.length} kept (at least ${Math.max(1.5, a.video.seconds * 0.04).toFixed(1)} s apart). Analyzed ${new Date(a.at).toLocaleString()} (cached).</p>
      <div class="rm-cands">${a.candidates.map((c, i) => `<button class="rm-cand ${sel && Math.abs(sel.t - c.t) < 0.05 ? 'on' : ''}" data-a="cand" data-t="${c.t}"><img src="${esc(c.url)}" alt=""><small>${i === 0 ? '★ best · ' : ''}${fmtT(c.t)} · ${c.score}</small></button>`).join('')}</div>
      <details><summary class="fine">How frames are scored</summary><p class="fine" style="white-space:pre-wrap">${esc(a.method)}</p></details>
      <div class="row wrap"><button class="btn small ghost" data-a="another">Generate another selection</button><button class="btn small ghost" data-a="reanalyze">Re-analyze</button><button class="btn small" data-a="confirm" ${sel && !sel.confirmed ? '' : 'disabled'}>${sel?.confirmed ? 'Confirmed ✓' : 'Confirm thumbnail'}</button></div>` : '<p class="fine">Not analyzed yet.</p>')
    : M.tab === 'hook' ? (h ? `<h4>Detected hook (spoken, first ${h.seconds} s)</h4>${h.text ? `<blockquote>${esc(h.text)}</blockquote><ul class="fine">${h.segments.map((s) => `<li>${s.start.toFixed(1)}-${s.end.toFixed(1)} s: ${esc(s.text)}</li>`).join('')}</ul>` : `<p class="fine">${esc(h.note)}</p>`}
        <p class="fine">Transcribed on this PC with faster-whisper (English model). Use the pattern, not the words, for your original story.</p><button class="btn tiny ghost" data-a="hook" data-force="1">Transcribe again</button>`
      : '<p class="fine">Read the spoken opening of the video (first 15 seconds) to see how it hooks viewers.</p><button class="btn small" data-a="hook">Detect the hook</button>')
    : (a ? `<ul class="fine">${a.rejectedList.map((r) => `<li>${fmtT(r.t)}: ${esc(r.why.join(', '))}</li>`).join('') || '<li>No frame was rejected.</li>'}</ul>` : '')}
  </div>
  <div class="card"><h3>Final actions</h3>
    ${d.remake?.projectId ? `<p>Remake project: <b>${esc(d.remake.projectId)}</b></p><button class="btn small" data-a="openproj" data-id="${esc(d.remake.projectId)}">Open in Video Maker</button>` : `
    <label class="field"><span>Project name</span><input id="rmTitle" value="${esc('Remake: ' + d.source.title).slice(0, 110)}"></label>
    <label class="chk"><input type="checkbox" id="rmWrite" checked> Write the story with my connected AI provider now</label>
    <button class="btn" data-a="project" ${sel ? '' : 'disabled'}>Create remake project</button>
    <p class="fine">Uses the selected thumbnail for the project card, Home and Video Maker. ${sel?.confirmed ? '' : 'Confirm the thumbnail first, or create the project with the current one.'}</p>`}
    ${d.source.kind === 'imported' ? '<button class="btn tiny danger" data-a="remove">Remove this imported video</button>' : ''}</div>`;
}

async function upload(f) {
  if (!M) return;
  if (!/^video\/(mp4|quicktime|webm|x-matroska)$/.test(f.type)) return M.ui.toast('Pick an MP4, MOV, WEBM or MKV video');
  if (f.size > 800 * 1024 * 1024) return M.ui.toast('That video is larger than 800 MB');
  M.busy = `Uploading ${f.name} (${(f.size / 1048576).toFixed(1)} MB)…`; draw();
  try { const meta = await api('/api/remake/import', { method: 'POST', raw: f, headers: { 'Content-Type': f.type, 'X-File-Name': encodeURIComponent(f.name) } }); M.busy = ''; await loadSources(); await open(meta.id); M.ui.toast('Imported: analyzing the frames'); }
  catch (e) { M.busy = ''; draw(); M.ui.toast(e.message); }
}
let saveT = 0;
function onChange(e) {
  if (!M) return;
  if (e.target.id === 'rmFile' && e.target.files?.[0]) return upload(e.target.files[0]);
  if (e.target.dataset.s) {
    clearTimeout(saveT);
    saveT = setTimeout(() => { if (!M?.sid) return; const b = {}; M.root.querySelectorAll('[data-s]').forEach((el) => { b[el.dataset.s] = el.value; }); api(`/api/remake/${M.sid}/settings`, { method: 'PUT', body: b }).then((s) => { if (M?.d) M.d.settings = s; }).catch((err) => M?.ui.toast(err.message)); }, 300);
  }
}
async function onClick(e) {
  if (!M) return;
  const b = e.target.closest('[data-a]'); if (!b) return;
  const a = b.dataset.a;
  try {
    if (a === 'pick') return; // the label opens the file picker; the input's change event uploads
    if (a === 'open') return open(b.dataset.id);
    if (a === 'tab') { M.tab = b.dataset.v; return draw(); }
    if (a === 'seek') { const v = M.root.querySelector('#rmVideo'), r = b.getBoundingClientRect(); if (v?.duration) v.currentTime = ((e.clientX - r.left) / r.width) * v.duration; return; }
    if (a === 'cand') { M.d = await api(`/api/remake/${M.sid}/select`, { method: 'POST', body: { t: Number(b.dataset.t) } }); await loadSources(); return draw(); }
    if (a === 'useframe') { const v = M.root.querySelector('#rmVideo'); if (!v) return; v.pause(); M.d = await api(`/api/remake/${M.sid}/select`, { method: 'POST', body: { t: v.currentTime } }); await loadSources(); M.ui.toast(`Thumbnail set to the frame at ${fmtT(v.currentTime)} (your choice is kept)`); return draw(); }
    if (a === 'another') return analyze({ another: true });
    if (a === 'reanalyze') return analyze({ force: true });
    if (a === 'confirm') { M.d = await api(`/api/remake/${M.sid}/confirm`, { method: 'POST' }); await loadSources(); return draw(); }
    if (a === 'hook') { M.busy = 'Transcribing the opening…'; M.tab = 'hook'; draw(); const h = await api(`/api/remake/${M.sid}/hook`, { method: 'POST', body: { force: !!b.dataset.force } }); M.d = { ...M.d, hook: h }; M.busy = ''; return draw(); }
    if (a === 'project') {
      if (b.disabled) return; b.disabled = true; b.textContent = 'Creating…';
      const body = { title: M.root.querySelector('#rmTitle').value, writeStory: M.root.querySelector('#rmWrite').checked };
      M.root.querySelectorAll('[data-s]').forEach((el) => { body[el.dataset.s] = el.value; });
      const r = await api(`/api/remake/${M.sid}/project`, { method: 'POST', body });
      M.ui.toast(r.duplicate ? 'This remake already has a project: opening it' : r.writer?.state === 'running' ? 'Remake project created; your AI provider is writing the story' : r.writerError ? `Project created; story not started: ${r.writerError}` : 'Remake project created');
      localStorage.setItem('vm.project', r.project.id); return M.ui.go('#/reels');
    }
    if (a === 'openproj') { localStorage.setItem('vm.project', b.dataset.id); return M.ui.go('#/reels'); }
    if (a === 'remove') { if (!confirm('Remove this imported video and its analysis from this PC?')) return; await api(`/api/remake/${M.sid}`, { method: 'DELETE' }); M.sid = null; M.d = null; localStorage.removeItem('rm.sel'); await loadSources(); return draw(); }
  } catch (err) { M.busy = ''; M.ui.toast(err.message); draw(); }
}

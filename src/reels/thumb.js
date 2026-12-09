// Thumbnail Maker: works only on frames of the real rendered video (clean MP4, no burned captions). The worker
// analyses the whole video, scores candidates with the story plan, and builds the PNG/JPG and 9:16, 1:1 and 16:9
// versions. Everything shown here (scores, timestamps, shot descriptions) comes from that analysis.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function api(path, method = 'GET', body) {
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-BloxStash': '1' }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || r.statusText);
  return d;
}
const PARTS = [['story', 'Story', 25], ['character', 'Character', 20], ['composition', 'Composition', 20], ['clarity', 'Clarity', 15], ['emotion', 'Emotion', 10], ['environment', 'Environment', 10]];
let T = null;

/** Open the editor for one finished version. x: a Download Center entry ({ projectId, version, title, fps }). */
export async function openThumbnailMaker(x, ui, onSaved = () => {}) {
  T = { x, ui, onSaved, fmt: 'vertical', base: `/api/video-projects/${x.projectId}/versions/${x.version}/thumbnail` };
  ui.openModal(`<div class="modal-head"><h2>Thumbnail Maker · ${esc(x.title)} v${x.version}</h2><button class="icon-btn" onclick="BV.closeModal()">✕</button></div><div id="thRoot" class="th"><p class="fine">Loading the analysis…</p></div>`, 'wide');
  const root = document.getElementById('thRoot');
  root.addEventListener('click', onClick);
  try { T.meta = await api(T.base); }
  catch (e) {
    root.innerHTML = `<p class="callout warn">${esc(e.message)}</p><button class="btn" data-t="analyze">Analyse this video now</button>`;
    return;
  }
  render();
}

const file = (name, bust = true) => `${T.base}/file/${name}${bust ? `?t=${encodeURIComponent(T.meta?.builtAt || '')}` : ''}`;

function render() {
  const root = document.getElementById('thRoot'); if (!root || !T) return;
  const m = T.meta, s = m.selected, txt = m.text, fr = m.framing || { zoom: 1 };
  const shown = T.fmt === 'master' ? (txt.enabled ? 'best-text.png' : 'best.png') : `${T.fmt}${txt.enabled ? '-text' : ''}.png`;
  root.innerHTML = `
  <div class="th-grid">
    <div class="th-preview">
      <div class="row wrap">${[['vertical', '9:16 · 1080×1920'], ['square', '1:1 · 1080×1080'], ['landscape', '16:9 · 1280×720'], ['master', 'Original frame']].map(([k, l]) => `<button class="btn tiny ${T.fmt === k ? '' : 'ghost'}" data-t="fmt" data-v="${k}">${l}</button>`).join('')}</div>
      <img class="th-main th-${T.fmt}" src="${file(shown)}" alt="Selected thumbnail">
      <p class="fine">Frame ${s.frame} · ${s.time.toFixed(2)} s of the video · ${esc(s.shotId)} · ${m.manual ? '<b>chosen by you</b>' : 'chosen automatically'} · source ${esc(m.source)}</p>
    </div>
    <div class="th-side">
      <h3>Selected moment <span class="th-score">${s.score}/100</span></h3>
      <p>${esc(s.description)}</p>
      <div class="th-bars">${PARTS.map(([k, l, max]) => `<div><span>${l}</span><i style="--w:${(100 * s.parts[k]) / max}%"></i><b>${s.parts[k]}/${max}</b></div>`).join('')}</div>
      ${s.rejected?.length ? `<p class="callout warn">Note on this frame: ${esc(s.rejected.join(', '))}</p>` : ''}
      <p class="fine">${s.people ?? '?'} characters in view${s.reasons?.filter((r) => !/in view/.test(r)).length ? ' · ' + esc(s.reasons.filter((r) => !/in view/.test(r)).join(' · ')) : ''}</p>
      <div class="row wrap">
        <button class="btn tiny" data-t="best">Use Best Thumbnail</button>
        <button class="btn tiny ghost" data-t="analyze">Regenerate Candidates</button>
      </div>
      <h4>Text</h4>
      <p class="fine">Text is ${txt.enabled ? '<b>on</b>' : 'off'}.</p>
      <div class="row wrap"><input id="thText" maxlength="40" value="${esc(txt.value)}" placeholder="${esc(m.suggestedText)}">
        <select id="thPos">${['auto', 'top', 'bottom'].map((p) => `<option value="${p}" ${txt.position === p ? 'selected' : ''}>${p === 'auto' ? 'Position: away from the face' : p}</option>`).join('')}</select></div>
      <p class="fine">Suggested from the story title: ${esc(m.suggestedText)}. The clean version without text is always kept.</p>
      <div class="row wrap"><button class="btn tiny" data-t="text">Apply Text</button><button class="btn tiny ghost" data-t="notext">Remove Text</button></div>
      <h4>Crop and zoom (used for every format)</h4>
      <label class="th-range">Zoom <input type="range" id="thZoom" min="1" max="2.5" step="0.05" value="${fr.zoom}"><b>${Number(fr.zoom).toFixed(2)}×</b></label>
      <label class="th-range">Left / right <input type="range" id="thCx" min="0" max="1" step="0.01" value="${fr.cx ?? m.subject?.[0] ?? 0.5}"></label>
      <label class="th-range">Up / down <input type="range" id="thCy" min="0" max="1" step="0.01" value="${fr.cy ?? m.subject?.[1] ?? 0.5}"></label>
      <div class="row wrap"><button class="btn tiny" data-t="frame">Save Crop</button><button class="btn tiny ghost" data-t="unframe">Reset (follow the character)</button></div>
      <h4>Download</h4>
      <div class="row wrap">
        <a class="btn tiny" href="${file(txt.enabled ? 'vertical-text.png' : 'vertical.png', false)}?download=1" download>Download Thumbnail</a>
        <a class="btn tiny ghost" href="${file('best.jpg', false)}?download=1" download>JPG</a>
        <a class="btn tiny ghost" href="${file('vertical.png', false)}?download=1" download>Clean PNG</a>
        ${txt.enabled ? `<a class="btn tiny ghost" href="${file('best-text.png', false)}?download=1" download>With text</a>` : ''}
        <a class="btn tiny ghost" href="${file('square.png', false)}?download=1" download>1080×1080</a>
        <a class="btn tiny ghost" href="${file('landscape.png', false)}?download=1" download>1280×720</a>
        <a class="btn tiny ghost" href="${file('thumbnail.json', false)}?download=1" download>Metadata</a>
      </div>
      <p class="fine">Every change is saved at once to this video's project and used everywhere (My Videos, Download Center, Auto Post).</p>
    </div>
  </div>
  <h3>Candidates <small class="fine">${m.scanned} frames scanned across the whole video, ${m.rejected.length} rejected; best frame per shot</small></h3>
  <div class="th-cands">${m.candidates.map((c) => `<button class="th-cand ${c.frame === s.frame ? 'on' : ''}" data-t="pick" data-v="${c.frame}">
    <img src="${file(c.image)}" alt="" loading="lazy"><b>${c.score}</b><span>${c.time.toFixed(2)} s · ${esc(c.shotId)}</span><small>${esc(c.description)}</small></button>`).join('')}</div>
  <h3>Choose any moment of the video</h3>
  <div class="th-scrub">
    <video id="thVid" src="/api/downloads/${encodeURIComponent(T.x.id)}/file/clean?inline=1" preload="metadata" muted playsinline></video>
    <div><input type="range" id="thSeek" min="0" max="${m.totalFrames - 1}" step="1" value="${s.frame}"><p class="fine" id="thSeekInfo">Frame ${s.frame} · ${s.time.toFixed(2)} s</p>
    <div class="row wrap"><button class="btn tiny ghost" data-t="step" data-v="-1">◀ 1 frame</button><button class="btn tiny ghost" data-t="step" data-v="1">1 frame ▶</button><button class="btn tiny" data-t="usehere">Use This Frame</button></div>
    <p class="fine">The frame is taken from the clean video at full resolution (no captions burned in).</p></div>
  </div>`;
  const vid = root.querySelector('#thVid'), seek = root.querySelector('#thSeek');
  const show = () => { const f = Number(seek.value); vid.currentTime = (f + 0.5) / m.fps; root.querySelector('#thSeekInfo').textContent = `Frame ${f} · ${(f / m.fps).toFixed(2)} s`; };
  vid.addEventListener('loadedmetadata', show, { once: true });
  seek.addEventListener('input', show);
  root.querySelector('#thZoom').addEventListener('input', (e) => { e.target.nextElementSibling.textContent = `${Number(e.target.value).toFixed(2)}×`; });
}

async function busy(label, fn) {
  const root = document.getElementById('thRoot');
  root.classList.add('th-busy'); root.dataset.label = label;
  try { T.meta = await fn(); render(); T.onSaved(T.meta); }
  catch (e) { T.ui.toast(e.message); }
  finally { root.classList.remove('th-busy'); }
}

async function onClick(e) {
  const b = e.target.closest('[data-t]'); if (!b || !T) return;
  const a = b.dataset.t, v = b.dataset.v, root = document.getElementById('thRoot');
  if (a === 'fmt') { T.fmt = v; return render(); }
  if (a === 'step') { const s = root.querySelector('#thSeek'); s.value = Math.max(0, Math.min(Number(s.max), Number(s.value) + Number(v))); s.dispatchEvent(new Event('input')); return; }
  if (a === 'analyze') return busy('Scanning the whole video…', () => api(`${T.base}/analyze`, 'POST', { force: false }));
  if (a === 'best') return busy('Choosing the best moment…', () => api(`${T.base}/analyze`, 'POST', { force: true }));
  if (a === 'pick') return busy('Extracting that frame…', () => api(`${T.base}/select`, 'POST', { frame: Number(v) }));
  if (a === 'usehere') return busy('Extracting that frame…', () => api(`${T.base}/select`, 'POST', { frame: Number(root.querySelector('#thSeek').value) }));
  if (a === 'text' || a === 'notext') {
    const value = root.querySelector('#thText').value.trim();
    if (a === 'text' && !value) return T.ui.toast('Type the text first (or use Remove Text)');
    return busy('Drawing the text…', () => api(`${T.base}/edit`, 'POST', { text: { enabled: a === 'text', value: value || T.meta.text.value, position: root.querySelector('#thPos').value } }));
  }
  if (a === 'frame') return busy('Cropping…', () => api(`${T.base}/edit`, 'POST', { framing: { zoom: root.querySelector('#thZoom').value, cx: root.querySelector('#thCx').value, cy: root.querySelector('#thCy').value } }));
  if (a === 'unframe') return busy('Cropping…', () => api(`${T.base}/edit`, 'POST', { framing: { zoom: 1 } }));
}

// My Videos: the engine's finished videos with their saved thumbnail (the same thumbnail.png file every page uses)
export async function mountReelVideos(el, ui) {
  if (!el) return;
  let items;
  try { items = (await api('/api/downloads')).items.filter((x) => x.status === 'completed' && !x.missing); }
  catch (e) { el.innerHTML = `<p class="callout warn">Roblox Reels videos could not be loaded: ${esc(e.message)}</p>`; return; }
  if (!items.length) { el.innerHTML = ''; return; }
  const t = Date.now();
  el.innerHTML = `<h3>Roblox Reels videos</h3><div class="video-grid">${items.map((x) => `
    <article class="v-card">
      <div class="v-thumb">${x.files.thumbnail ? `<img src="/api/downloads/${x.id}/file/thumbnail?inline=1&t=${t}" alt="">` : '<span class="fine">no thumbnail</span>'}<span class="badge rising">Done</span></div>
      <div class="v-body"><h4>${esc(x.title)}${x.version > 1 ? ` <small>v${x.version}</small>` : ''}</h4><p>${x.duration}s · ${x.width}×${x.height}</p>
        <div class="row wrap"><button class="btn tiny" data-mv="thumb" data-id="${x.id}">Thumbnail</button><a class="btn tiny ghost" href="/api/downloads/${x.id}/file/captioned" download>Download</a><a class="btn tiny ghost" href="#/download">Download Center</a></div></div>
    </article>`).join('')}</div><h3>Saved previews</h3>`;
  el.onclick = (e) => { const b = e.target.closest('[data-mv="thumb"]'); if (b) openThumbnailMaker(items.find((x) => x.id === b.dataset.id), ui, () => mountReelVideos(el, ui)); };
}

// Download Center: finished Roblox Reels videos, registered automatically by the worker after QA (verified MP4,
// format, resolution, duration, full decode). Downloads go through the browser's own download mechanism.
import { openThumbnailMaker } from './thumb.js';
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function api(path, method = 'GET', body) {
  const res = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-BloxStash': '1' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
const mb = (b) => (b ? `${(b / 1048576).toFixed(1)} MB` : '—');
const dur = (s) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : '—');
const FILE_LABEL = { captioned: 'Final MP4 (captioned)', clean: 'Clean MP4 (no captions)', narration: 'Narration audio (WAV)', mix: 'Final mixed audio (WAV)', noMusic: 'Final MP4 without background music', musicMeta: 'Music metadata (JSON)', captionsJson: 'Captions JSON (timed)', words: 'Word timings JSON', srt: 'SRT subtitles', captionsGreen: 'Green-screen captions (MP4)', captionsAlpha: 'Alpha captions (ProRes 4444)', thumbnail: 'Thumbnail (PNG, selected)', thumbnailJpg: 'Best thumbnail (JPG)', thumbnailClean: 'Clean thumbnail without text (PNG 1080x1920)', thumbnailText: 'Thumbnail with text (PNG 1080x1920)', thumbnailSquare: 'Thumbnail 1080x1080', thumbnailLandscape: 'Thumbnail 1280x720', thumbnailMeta: 'Thumbnail metadata (JSON)', qa: 'Quality report (JSON)', qaText: 'Quality report (text)', project: 'Project metadata (JSON)', script: 'Script (TXT)' };
const ZIP_DEFAULT = ['captioned', 'clean', 'noMusic', 'musicMeta', 'narration', 'mix', 'captionsJson', 'words', 'srt', 'thumbnail', 'thumbnailJpg', 'thumbnailClean', 'thumbnailText', 'thumbnailSquare', 'thumbnailLandscape', 'thumbnailMeta', 'qa', 'project'];
const label = (k, x) => (k === 'captioned' && x?.captionsBurned === false ? 'Final MP4 (no captions: captions skill not selected)' : null) || FILE_LABEL[k] || (/^cand\d+$/.test(k) ? `Thumbnail candidate (frame ${k.slice(4)})` : k);
const zipKeys = (x) => [...ZIP_DEFAULT, ...Object.keys(x.files || {}).filter((k) => /^cand\d+$/.test(k))];

let D = null;
export function unmountDownload() { if (D) clearInterval(D.timer); D = null; }
export function downloadPage() { return '<div id="dlRoot" class="dl"><div class="card">Loading the Download Center…</div></div>'; }

export async function mountDownload(root, ui) {
  unmountDownload();
  D = { root, ui, view: localStorage.getItem('dl.view') || 'grid', filter: 'all', sort: 'newest', q: '', sel: new Set(), group: false, items: [], settings: {} };
  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onInput);
  await load();
  D && (D.timer = setInterval(() => { if (D?.items.some((x) => x.status === 'rendering')) load(); }, 5000));
}

async function load() {
  try {
    const r = await api('/api/downloads');
    if (!D) return;
    D.items = r.items; D.settings = r.settings; D.presets = r.presets; D.loadedAt = Date.now();
  } catch (e) {
    if (!D) return;
    D.root.innerHTML = `<div class="card error-card"><h2>Video worker not reachable</h2><p>${esc(e.message)}</p><pre>npm run worker</pre></div>`;
    return;
  }
  render();
}

function visible() {
  let list = D.items.slice();
  const week = Date.now() - 7 * 86400000;
  if (D.filter === 'completed') list = list.filter((x) => x.status === 'completed');
  if (D.filter === 'rendering') list = list.filter((x) => x.status === 'rendering');
  if (D.filter === 'failed') list = list.filter((x) => x.status === 'failed');
  if (D.filter === 'recent') list = list.filter((x) => Date.parse(x.createdAt) > week);
  if (D.q) list = list.filter((x) => `${x.title} ${x.project} ${x.projectId}`.toLowerCase().includes(D.q));
  const by = { newest: (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt), oldest: (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt), largest: (a, b) => (b.size || 0) - (a.size || 0), longest: (a, b) => (b.duration || 0) - (a.duration || 0), shortest: (a, b) => (a.duration || 1e9) - (b.duration || 1e9) }[D.sort];
  return list.sort(by);
}

function card(x) {
  const done = x.status === 'completed' && !x.missing;
  const sel = D.sel.has(x.id);
  const thumb = x.files?.thumbnail ? `/api/downloads/${x.id}/file/thumbnail?inline=1&t=${D.loadedAt || ''}` : '';
  return `<article class="dl-card ${D.view} ${sel ? 'sel' : ''}">
    <label class="dl-check"><input type="checkbox" data-a="sel" data-id="${x.id}" ${sel ? 'checked' : ''} ${done ? '' : 'disabled'}></label>
    <div class="dl-thumb" ${done ? `data-a="preview" data-id="${x.id}"` : ''}>${thumb ? `<img src="${thumb}" alt="" loading="lazy">` : `<span>${x.status === 'rendering' ? '⏳' : '✕'}</span>`}${done ? '<b class="dl-play">▶</b>' : ''}</div>
    <div class="dl-body">
      <h4>${esc(x.title)}${x.version > 1 ? ` <small>v${x.version}</small>` : ''}</h4>
      <p class="fine">Project: ${esc(x.projectId)} · ${new Date(x.createdAt).toLocaleString()}</p>
      ${done ? `<p class="dl-meta">${dur(x.duration)} · ${x.width}×${x.height} · ${x.fps} fps · ${mb(x.size)} · ${esc(x.format)}</p>
      <p><span class="badge ok">Rendered</span> <span class="badge ok">Length PASS (${x.duration}s${x.target ? `, target ${x.target}s` : ''}, rule 50-60 s)</span> <span class="badge ok">QA passed (${x.qa.checks} checks${x.qa.warnings ? `, ${x.qa.warnings} warnings` : ''})</span>${x.savedTo ? ` <span class="badge">copied to ${esc(x.savedTo)}</span>` : ''}</p>
      <div class="row wrap">
        <a class="btn tiny" href="/api/downloads/${x.id}/file/captioned" download>⬇ MP4</a>
        <button class="btn tiny ghost" data-a="preview" data-id="${x.id}">Preview</button>
        ${x.files.srt ? `<a class="btn tiny ghost" href="/api/downloads/${x.id}/file/srt" download>Captions</a>` : ''}
        ${x.files.narration ? `<a class="btn tiny ghost" href="/api/downloads/${x.id}/file/narration" download>Audio</a>` : ''}
        ${x.files.thumbnail ? `<a class="btn tiny ghost" href="/api/downloads/${x.id}/file/thumbnail" download>Download Thumbnail</a>` : '<span class="badge warn">no thumbnail yet</span>'}
        <button class="btn tiny ghost" data-a="thumb" data-id="${x.id}">Thumbnail Maker</button>
        <button class="btn tiny ghost" data-a="zip" data-id="${x.id}">Download all (ZIP)</button>
        <button class="btn tiny ghost" data-a="files" data-id="${x.id}">Files & metadata</button>
        <button class="btn tiny ghost" data-a="open" data-id="${x.projectId}">Open project</button>
        <button class="btn tiny danger" data-a="del" data-id="${x.id}">Delete</button>
      </div>`
      : x.status === 'rendering' ? `<p><span class="badge warn">Rendering: ${esc(x.step || '')}</span> ${x.frames ? `${x.frames.done}/${x.frames.total} ${x.frames.kind}` : ''}</p><p class="fine">It appears here automatically when rendering and QA finish.</p>`
      : x.lengthFail && !x.missing ? `<p class="dl-meta">${dur(x.duration)} · ${x.width}×${x.height} · ${x.fps} fps · ${mb(x.size)}</p><p><span class="badge bad">Length FAIL</span> ${esc(x.error)}</p><p class="fine">Not completed and not available to Auto Post. The verified file is kept: <a href="/api/downloads/${x.id}/file/captioned" download>download the MP4 anyway</a>.</p><button class="btn tiny ghost" data-a="open" data-id="${x.projectId}">Open project</button> <button class="btn tiny danger" data-a="del" data-id="${x.id}">Delete</button>`
      : x.missing ? '<p><span class="badge bad">File missing on disk</span></p><button class="btn tiny danger" data-a="del" data-id="' + x.id + '">Remove entry</button>'
      : `<p><span class="badge bad">Failed</span> ${esc(x.error || '')}</p><p class="fine">Not downloadable: failed videos are never marked complete.</p><button class="btn tiny ghost" data-a="open" data-id="${x.projectId}">Open project</button>`}
    </div>
  </article>`;
}

function render() {
  if (!D) return;
  const list = visible();
  const counts = { all: D.items.length, completed: D.items.filter((x) => x.status === 'completed').length, rendering: D.items.filter((x) => x.status === 'rendering').length, failed: D.items.filter((x) => x.status === 'failed').length };
  const groups = D.group ? Object.entries(list.reduce((m, x) => ((m[x.projectId] ||= []).push(x), m), {})) : [['', list]];
  D.root.innerHTML = `
  <div class="card dl-top">
    <div><h2>Download Center</h2><p class="fine">Every Roblox Reels video that finishes rendering and passes QA appears here automatically: verified MP4 (H.264 + AAC), captions, audio, thumbnail and reports.</p></div>
    <div class="row wrap">
      ${[['all', 'All'], ['completed', 'Completed'], ['rendering', 'Rendering'], ['failed', 'Failed'], ['recent', 'Recently generated']].map(([k, l]) => `<button class="btn tiny ${D.filter === k ? '' : 'ghost'}" data-a="filter" data-v="${k}">${l}${counts[k] != null ? ` (${counts[k]})` : ''}</button>`).join('')}
      <input id="dlSearch" placeholder="Search title or project" value="${esc(D.q)}">
      <select id="dlSort">${[['newest', 'Newest'], ['oldest', 'Oldest'], ['largest', 'Largest file'], ['longest', 'Longest video'], ['shortest', 'Shortest video']].map(([k, l]) => `<option value="${k}" ${D.sort === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <button class="btn tiny ghost" data-a="view" data-v="${D.view === 'grid' ? 'list' : 'grid'}">${D.view === 'grid' ? '☰ List' : '▦ Grid'}</button>
      <label class="chk"><input type="checkbox" id="dlGroup" ${D.group ? 'checked' : ''}> Group by project</label>
    </div>
    ${D.sel.size ? `<div class="row wrap dl-bulk"><b>${D.sel.size} selected</b><button class="btn tiny" data-a="bulkdl">Download selected MP4s</button><button class="btn tiny ghost" data-a="bulkzip">Download selected as ZIPs</button><button class="btn tiny danger" data-a="bulkdel">Delete selected</button><button class="btn tiny ghost" data-a="clearsel">Clear</button></div>` : ''}
  </div>
  ${groups.map(([g, items]) => `${g ? `<h3 class="dl-group">📁 ${esc(g)} <small>${items.length}</small></h3>` : ''}<div class="dl-list ${D.view}">${items.map(card).join('') || '<p class="fine">No videos match.</p>'}</div>`).join('')}
  <div class="card dl-loc">
    <h4>Download location</h4>
    <p class="fine">Buttons above use your browser's normal download (it saves to the browser's download folder or asks where to save; a web page cannot write to other folders by itself). Optionally, the local worker can also copy each finished video into a folder on this PC:</p>
    <div class="row wrap"><input id="dlDir" style="min-width:340px" placeholder="C:\\Users\\you\\Videos\\BloxStash" value="${esc(D.settings.outputDir || '')}">
    <label class="chk"><input type="checkbox" id="dlCopy" ${D.settings.copyOnRegister ? 'checked' : ''}> Copy every new finished video there</label>
    <button class="btn tiny" data-a="savedir">Save</button></div>
  </div>`;
}

function openZipDialog(x) {
  const keys = Object.keys(x.files);
  D.ui.openModal(`<div class="modal-head"><h2>Download everything as ZIP</h2><button class="icon-btn" onclick="BV.closeModal()">✕</button></div>
    <p class="fine">${esc(x.title)} · files are packed in folders (video/, audio/, captions/, thumbnail/, reports/, project/).</p>
    <div class="dl-zip">${keys.map((k) => `<label class="chk"><input type="checkbox" data-zip="${k}" ${zipKeys(x).includes(k) ? 'checked' : ''}> ${esc(label(k, x))} <span class="fine">${esc(x.files[k].zipName)} · ${mb(x.files[k].size)}</span></label>`).join('')}</div>
    <div class="row"><button class="btn" id="dlZipGo">Download ZIP</button><button class="btn ghost" onclick="BV.closeModal()">Cancel</button></div>`);
  document.getElementById('dlZipGo').onclick = () => {
    const sel = [...document.querySelectorAll('[data-zip]:checked')].map((c) => c.dataset.zip);
    if (!sel.length) return D.ui.toast('Choose at least one file');
    triggerDownload(`/api/downloads/${x.id}/zip?files=${sel.join(',')}`);
    D.ui.closeModal();
  };
}
function triggerDownload(href) {
  const a = document.createElement('a');
  a.href = href; a.download = '';
  document.body.appendChild(a); a.click(); a.remove();
}

async function onClick(e) {
  const b = e.target.closest('[data-a]');
  if (!b || !D) return;
  const a = b.dataset.a, id = b.dataset.id;
  const x = D.items.find((i) => i.id === id);
  try {
    if (a === 'filter') { D.filter = b.dataset.v; return render(); }
    if (a === 'view') { D.view = b.dataset.v; localStorage.setItem('dl.view', D.view); return render(); }
    if (a === 'sel') { if (b.checked) D.sel.add(id); else D.sel.delete(id); return render(); }
    if (a === 'clearsel') { D.sel.clear(); return render(); }
    if (a === 'preview') {
      return D.ui.openModal(`<div class="modal-head"><h2>${esc(x.title)}</h2><button class="icon-btn" onclick="BV.closeModal()">✕</button></div>
        <video controls autoplay playsinline src="/api/downloads/${x.id}/file/captioned?inline=1" style="width:100%;max-height:72vh;background:#000;border-radius:10px"></video>
        <p class="fine">${dur(x.duration)} · ${x.width}×${x.height} · ${x.fps} fps · ${mb(x.size)}</p>`, 'wide');
    }
    if (a === 'files') {
      return D.ui.openModal(`<div class="modal-head"><h2>Files · ${esc(x.title)}</h2><button class="icon-btn" onclick="BV.closeModal()">✕</button></div>
        <table class="rx-table">${Object.entries(x.files).map(([k, f]) => `<tr><td>${esc(label(k, x))}</td><td class="fine">${esc(f.rel)}</td><td>${mb(f.size)}</td><td><a class="btn tiny ghost" href="/api/downloads/${x.id}/file/${k}" download>⬇</a></td></tr>`).join('')}</table>
        <h4>Verification</h4><p class="fine">${esc(JSON.stringify(x.verified))}</p><p class="fine">Audio: ${esc(x.audio)} · registered ${new Date(x.registeredAt).toLocaleString()}</p>`, 'wide');
    }
    if (a === 'zip') return openZipDialog(x);
    if (a === 'thumb') return openThumbnailMaker(x, D.ui, () => load());
    if (a === 'open') { localStorage.setItem('vm.project', id); return D.ui.go('#/reels'); }
    if (a === 'del' || a === 'bulkdel') {
      const ids = a === 'del' ? [id] : [...D.sel];
      if (!confirm(`Delete ${ids.length} video(s)?\n\nThis removes them from the Download Center AND deletes their rendered files (MP4s, captions, thumbnail, reports of that version) from disk. It cannot be undone. Project, story and voice are kept.`)) return;
      for (const i of ids) await api(`/api/downloads/${i}?files=1`, 'DELETE').catch((err) => D.ui.toast(err.message));
      D.sel.clear(); D.ui.toast('Deleted'); return load();
    }
    if (a === 'bulkdl' || a === 'bulkzip') {
      const ids = [...D.sel];
      for (const [k, i] of ids.entries()) setTimeout(() => triggerDownload(a === 'bulkdl' ? `/api/downloads/${i}/file/captioned` : `/api/downloads/${i}/zip?files=${zipKeys(D.items.find((y) => y.id === i)).join(',')}`), k * 800);
      return D.ui.toast(`Starting ${ids.length} download(s); your browser may ask to allow multiple downloads`);
    }
    if (a === 'savedir') {
      D.settings = await api('/api/downloads/settings', 'PUT', { outputDir: D.root.querySelector('#dlDir').value, copyOnRegister: D.root.querySelector('#dlCopy').checked });
      D.ui.toast(D.settings.outputDir ? `Finished videos ${D.settings.copyOnRegister ? 'will be copied to' : 'folder set:'} ${D.settings.outputDir}` : 'Output folder cleared');
      return render();
    }
  } catch (err) { D.ui.toast(err.message); }
}
function onInput(e) {
  if (!D) return;
  if (e.target.id === 'dlSearch') { D.q = e.target.value.toLowerCase(); clearTimeout(D.qt); D.qt = setTimeout(() => { render(); const s = D.root.querySelector('#dlSearch'); s.focus(); s.setSelectionRange(s.value.length, s.value.length); }, 200); }
  if (e.target.id === 'dlSort' && e.type === 'change') { D.sort = e.target.value; render(); }
  if (e.target.id === 'dlGroup' && e.type === 'change') { D.group = e.target.checked; render(); }
}

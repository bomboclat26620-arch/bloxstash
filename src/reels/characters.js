// Characters page = the video engine's character library (video-engine/library.json via the worker), edited with a
// live 3D preview built by the same CharacterFactory that renders the videos (BLOXSTASH ROBLOX AVATAR STYLE V1).
// Saved characters keep their look; "Convert to Roblox Story Character" is optional and the original is kept to restore.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const opt = (list, cur) => list.map((x) => { const [v, l] = Array.isArray(x) ? x : [x, x]; return `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(l)}</option>`; }).join('');
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-BloxStash': '1' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
const ARCH = [['story', 'Roblox Story Character (default)'], ['modern', 'Modern Roblox Avatar'], ['classic', 'Classic Roblox (six blocks)'], ['creature', 'Roblox Creature']];
const HEADS = ['classic', 'wide', 'tall', 'stylized', 'creature'];
const TOPS = ['tshirt', 'shirt', 'hoodie', 'jacket', 'suit', 'sweater', 'dress', 'uniform', 'armor'];
const BOTTOMS = ['pants', 'jeans', 'shorts', 'skirt'];
const PATTERNS = ['none', 'stripes', 'plaid', 'floral', 'knit'];
const HAIR = ['short', 'swept', 'spiky', 'messy', 'curly', 'afro', 'long', 'straight', 'bob', 'pony', 'bun', 'bald'];
const EXPRS = ['smile', 'neutral', 'happy', 'sad', 'angry', 'scared', 'surprised', 'confused', 'laughing', 'crying', 'evil', 'suspicious', 'excited'];
const POSE = ['idle', 'walk', 'run', 'talk', 'wave', 'point', 'jump', 'sit', 'shrug', 'think'];
const COLORS = [['skin', 'Skin'], ['hair', 'Hair'], ['shirt', 'Top'], ['accent', 'Pattern / accent'], ['pants', 'Bottom'], ['shoes', 'Shoes'], ['jacket', 'Jacket / coat'], ['tie', 'Tie']];
const OPTIONAL = [['cap', 'Cap'], ['topHat', 'Top hat'], ['headphones', 'Headphones'], ['backpack', 'Backpack'], ['necklace', 'Necklace'], ['watch', 'Watch'], ['mask', 'Mask']];
const NEW_LOOK = { archetype: 'story', head: 'classic', top: 'tshirt', bottom: 'jeans', pattern: 'none', hairStyle: 'short', skin: '#e8b48f', hair: '#3b2a20', shirt: '#3f8fd2', pants: '#2f3a56', hat: '#888888', styleVersion: 1 };

let K = null;
export const charactersEnginePage = () => '<div id="chRoot" class="rx"><div class="card">Loading the character library…</div></div>';
export function unmountCharacters() { K?.preview?.destroy(); K = null; }

export async function mountCharacters(root, ui) {
  K = { root, ui, sel: null, preview: null, pose: 'idle', expr: 'smile' };
  root.addEventListener('click', onClick);
  root.addEventListener('input', onEdit);
  root.addEventListener('change', onEdit);
  await load();
}
async function load(selId) {
  try { [K.lib, K.style] = await Promise.all([api('/api/library'), api('/api/engine/style').catch(() => null)]); } catch (e) {
    K.root.innerHTML = `<div class="card error-card"><h2>Video worker not reachable</h2><p>${esc(e.message)}</p><pre>npm run worker</pre></div>`;
    return;
  }
  K.sel = selId || K.sel || K.lib.characters[0]?.id;
  draw();
}
const cur = () => K.lib.characters.find((c) => c.id === K.sel);
function draw() {
  if (K.gen) return drawGen();
  const c = cur();
  K.preview?.destroy(); K.preview = null;
  K.root.innerHTML = `
  <div class="card toolbar"><span class="pill">${K.lib.characters.length} characters</span>
    <span class="fine">The same library Video Maker and Create use. Style: BLOXSTASH ROBLOX AVATAR STYLE V1. Original characters only.</span>
    <button class="btn small" data-a="new">+ New character</button><button class="btn small" data-a="fromimg">Create Character from Image</button><button class="btn small ghost" data-a="import">Import JSON</button></div>
  <div class="ch-layout">
    <div class="card ch-list">${K.lib.characters.map((x) => `<button class="vm-item ${x.id === K.sel ? 'on' : ''}" data-a="pick" data-id="${esc(x.id)}"><b>${esc(x.name)}</b><small>${esc(x.role || '')} · ${esc(ARCH.find((a) => a[0] === (x.look.archetype || 'story'))?.[1] || '')}</small></button>`).join('')}</div>
    ${c ? `<div class="card ch-preview"><div id="chCanvas" class="ch-canvas"></div>
      <div class="row wrap"><select data-ui="pose">${opt(POSE, K.pose)}</select><select data-ui="expr">${opt(EXPRS, K.expr)}</select>
      ${[['Front', 0], ['Side', Math.PI / 2], ['Back', Math.PI], ['3/4', Math.PI / 4], ['Turn', '']].map(([l, a]) => `<button class="btn tiny ghost" data-a="view" data-v="${a}">${l}</button>`).join('')}</div></div>
    <div class="card ch-edit">${editHTML(c)}</div>` : '<div class="card">No characters yet.</div>'}
  </div>`;
  if (c) import('../../video-engine/preview/character.ts').then(({ mountCharacterPreview }) => {
    if (!K || cur() !== c) return;
    K.preview = mountCharacterPreview(K.root.querySelector('#chCanvas'), c.look, K.style?.saved);
    K.preview.pose(K.pose); K.preview.expr(K.expr);
  }).catch((e) => { const el = K?.root.querySelector('#chCanvas'); if (el) el.innerHTML = `<p class="fine bad-t">3D preview failed: ${esc(e.message)}</p>`; });
}
function editHTML(c) {
  const L = c.look;
  const classic = (L.archetype || 'story') === 'classic';
  return `<h4>${esc(c.name)} ${L.styleVersion === 0 ? '<span class="badge warn">saved before style v1</span>' : '<span class="badge ok">style v1</span>'} <span class="badge" id="chSave">${K.saved ? 'Saved' : ''}</span></h4>
  ${classic && c.lookOriginal ? '<p class="callout">This character keeps its original six-block look. Convert it to the Roblox Story Character (colors, hair and accessories are kept; the original stays restorable).</p><button class="btn small" data-a="convert">Convert to Roblox Story Character</button>' : ''}
  ${c.lookOriginal && !classic ? '<button class="btn tiny ghost" data-a="restore">Restore original look</button>' : ''}
  <div class="field-pair"><label class="field"><span>Name</span><input data-c="name" value="${esc(c.name)}"></label><label class="field"><span>Role</span><select data-c="role">${opt(['hero', 'friend', 'side'], c.role)}</select></label></div>
  <label class="field"><span>Personality</span><input data-c="personality" value="${esc(c.personality || '')}"></label>
  <div class="field-pair"><label class="field"><span>Body preset</span><select data-l="archetype">${opt(ARCH, L.archetype || 'story')}</select></label><label class="field"><span>Head</span><select data-l="head">${opt(HEADS, L.head || 'classic')}</select></label></div>
  <div class="field-pair"><label class="field"><span>Build</span><select data-l="build">${opt(['classic', 'slim', 'broad'], L.build || 'classic')}</select></label><label class="field"><span>Height ${esc(L.height || 1)}</span><input type="range" data-l="height" min="0.85" max="1.25" step="0.01" value="${L.height || 1}"></label></div>
  <div class="field-pair"><label class="field"><span>Top</span><select data-l="top">${opt(TOPS, L.top || 'tshirt')}</select></label><label class="field"><span>Bottom</span><select data-l="bottom">${opt(BOTTOMS, L.bottom || 'pants')}</select></label></div>
  <div class="field-pair"><label class="field"><span>Pattern</span><select data-l="pattern">${opt(PATTERNS, L.pattern || 'none')}</select></label><label class="field"><span>Hair</span><select data-l="hairStyle">${opt(HAIR, L.hairStyle || 'short')}</select></label></div>
  <div class="ch-colors">${COLORS.map(([k, l]) => `<label class="field"><span>${l}</span><input type="color" data-l="${k}" value="${esc(L[k] || '#888888')}"></label>`).join('')}</div>
  <div class="ch-colors">${OPTIONAL.map(([k, l]) => `<label class="field"><span><input type="checkbox" data-on="${k}" ${L[k] ? 'checked' : ''}> ${l}</span><input type="color" data-opt="${k}" value="${esc(L[k] || '#2b2d38')}"></label>`).join('')}
    <label class="chk"><input type="checkbox" data-flag="glasses" ${L.glasses ? 'checked' : ''}> Glasses</label><label class="chk"><input type="checkbox" data-flag="boots" ${L.boots ? 'checked' : ''}> Boots</label></div>
  <div class="row wrap"><button class="btn small" data-a="save">Save</button><button class="btn small ghost" data-a="dup">Duplicate</button><button class="btn small ghost" data-a="json">Export JSON</button><button class="btn small ghost" data-a="glb">Export GLB</button><button class="btn small danger" data-a="del">Delete</button></div>
  <p class="fine">Changes show in the preview at once; Save stores them for every future video. A saved character is never changed by the renderer.</p>`;
}
function readForm(c) {
  const L = { ...c.look };
  K.root.querySelectorAll('[data-l]').forEach((el) => { L[el.dataset.l] = el.type === 'range' ? Number(el.value) : el.value; });
  K.root.querySelectorAll('[data-opt]').forEach((el) => { const on = K.root.querySelector(`[data-on="${el.dataset.opt}"]`)?.checked; if (on) L[el.dataset.opt] = el.value; else delete L[el.dataset.opt]; });
  K.root.querySelectorAll('[data-flag]').forEach((el) => { if (el.checked) L[el.dataset.flag] = true; else delete L[el.dataset.flag]; });
  if (L.top !== 'suit' && L.top !== 'jacket' && !K.root.querySelector('[data-l="jacket"]')?.dataset.touched) delete L.jacket;
  if (L.archetype !== 'classic') L.styleVersion = 1;
  const meta = {}; K.root.querySelectorAll('[data-c]').forEach((el) => { meta[el.dataset.c] = el.value; });
  return { ...c, ...meta, look: L };
}
let editTimer = 0;
function onEdit(e) {
  if (!K) return;
  const el = e.target;
  if (K.gen) {
    const G = K.gen;
    if (el.dataset.g === 'pose') { G.pose = el.value; return K.preview?.pose(el.value); }
    if (el.dataset.g === 'expr') { G.expr = el.value; return K.preview?.expr(el.value); }
    if (el.dataset.gl) G.look = { ...G.look, [el.dataset.gl]: el.value };
    else if (el.dataset.gf) { G.look = { ...G.look }; if (el.checked) G.look[el.dataset.gf] = true; else delete G.look[el.dataset.gf]; }
    else if (el.dataset.gc) { G[el.dataset.gc] = el.value; return; }
    else return;
    if (G.step === 'inspect') { G.step = 'edit'; const ol = K.root.querySelector('.cg-steps'); if (ol) ol.innerHTML = stepsHTML(G); }
    clearTimeout(editTimer); editTimer = setTimeout(() => K?.preview?.update(G.look), 120);
    return;
  }
  if (el.dataset.ui === 'pose') { K.pose = el.value; return K.preview?.pose(el.value); }
  if (el.dataset.ui === 'expr') { K.expr = el.value; return K.preview?.expr(el.value); }
  if (el.dataset.l === 'jacket') el.dataset.touched = '1';
  if (!el.closest('.ch-edit')) return;
  K.saved = false;
  clearTimeout(editTimer);
  editTimer = setTimeout(() => { const c = cur(); if (c && K.preview) K.preview.update(readForm(c).look); }, 120);
}
async function saveChars(list, msg, selId) {
  K.lib = await api('/api/library', { method: 'PUT', body: { characters: list } });
  K.saved = true; K.ui.toast(msg);
  await load(selId);
}
async function onClick(e) {
  const b = e.target.closest('[data-a]');
  if (!b || !K) return;
  if (b.dataset.a === 'fromimg') { K.gen = { step: 'upload' }; return draw(); }
  if (b.dataset.a?.startsWith('g-')) return genClick(b, e);
  const c = cur();
  const list = K.lib.characters.slice();
  try {
    if (b.dataset.a === 'pick') { K.sel = b.dataset.id; K.saved = false; return draw(); }
    if (b.dataset.a === 'view') return K.preview?.view(b.dataset.v === '' ? null : Number(b.dataset.v));
    if (b.dataset.a === 'new') { const id = 'char-' + Date.now().toString(36); list.push({ id, name: 'New character', role: 'side', personality: '', voice: 'am_puck', look: { ...NEW_LOOK } }); return saveChars(list, 'New Roblox Story Character created', id); }
    if (!c) return;
    const i = list.findIndex((x) => x.id === c.id);
    if (b.dataset.a === 'save') { list[i] = readForm(c); return saveChars(list, 'Character saved'); }
    if (b.dataset.a === 'dup') { const id = 'char-' + Date.now().toString(36); list.push({ ...readForm(c), id, name: c.name + ' copy' }); return saveChars(list, 'Character duplicated', id); }
    if (b.dataset.a === 'convert') {
      const L = c.look;
      list[i] = { ...c, lookOriginal: c.lookOriginal || { ...L }, look: { ...L, archetype: 'story', head: L.head || 'classic', top: L.top || (L.tie ? 'suit' : L.jacket ? 'jacket' : 'tshirt'), bottom: L.bottom || 'pants', styleVersion: 1 } };
      return saveChars(list, `${c.name} converted (original kept: "Restore original look")`);
    }
    if (b.dataset.a === 'restore') { if (!confirm(`Restore ${c.name}'s original look? The current look is replaced.`)) return; list[i] = { ...c, look: { ...c.lookOriginal, archetype: c.lookOriginal.archetype || 'classic', styleVersion: 0 } }; return saveChars(list, 'Original look restored'); }
    if (b.dataset.a === 'del') { if (!confirm(`Delete ${c.name} from the library? Projects that already use this character keep their saved plan.`)) return; list.splice(i, 1); K.sel = list[0]?.id; return saveChars(list, 'Character deleted', K.sel); }
    if (b.dataset.a === 'json') return download(`${c.id}.json`, new Blob([JSON.stringify(readForm(c), null, 2)], { type: 'application/json' }));
    if (b.dataset.a === 'glb') { const blob = await K.preview.exportGLB(); return download(`${c.id}.glb`, blob); }
    if (b.dataset.a === 'import') {
      const input = document.createElement('input'); input.type = 'file'; input.accept = 'application/json';
      input.onchange = async () => {
        try { const d = JSON.parse(await input.files[0].text()); if (!d?.look || typeof d.look !== 'object') throw new Error('Not a BloxStash character file'); const id = 'char-' + Date.now().toString(36); const next = K.lib.characters.concat({ ...d, id, name: String(d.name || 'Imported').slice(0, 60) }); await saveChars(next, 'Character imported', id); } catch (err) { K.ui.toast(err.message); }
      };
      input.click();
    }
  } catch (err) { K.ui.toast(err.message); }
}
function download(name, blob) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }

// ------------------------------------------------------------------ Create Character from Image
// upload -> analyze (vision provider or procedural pixel measurement on the worker) -> extract appearance ->
// generate the 3D avatar with the SAME CharacterFactory as the videos -> inspect (rotate, zoom, views, light) ->
// edit -> save into the library (Video Maker, Create and stories use it at once).
const GSTEPS = [['upload', 'Upload image'], ['analyze', 'Analyze image'], ['extract', 'Extract appearance'], ['generate', 'Generate 3D model'], ['preview', 'Load 3D preview'], ['inspect', 'Inspect (rotate, zoom, light)'], ['edit', 'Edit'], ['save', 'Save character']];
function drawGen() {
  const G = K.gen, r = G.result;
  K.preview?.destroy(); K.preview = null;
  const at = GSTEPS.findIndex(([k]) => k === G.step);
  K.root.innerHTML = `<div class="card toolbar"><b>Create Character from Image</b><span class="fine">PNG, JPG/JPEG or WebP. The picture drives a real jointed 3D avatar; it is never pasted on a flat card.</span><button class="btn small ghost" data-a="g-close">Back to characters</button></div>
  <div class="cg-wrap">
    <div class="card"><label class="cg-drop" data-a="g-pick">${G.url ? `<img src="${esc(G.url)}" alt="">` : 'Drop an image here or click to choose'}<input type="file" id="cgFile" accept="image/png,image/jpeg,image/webp" hidden></label>
      ${G.file && !r ? `<p class="fine">${esc(G.file.name)} · ${(G.file.size / 1024).toFixed(0)} KB</p><div class="row wrap"><button class="btn small" data-a="g-go" ${G.busy ? 'disabled' : ''}>${G.busy ? 'Analyzing…' : 'Use this image'}</button><label class="chk"><input type="checkbox" id="cgProc"> Measure pixels only (skip AI vision)</label></div>` : ''}
      <ol class="cg-steps">${stepsHTML(G)}</ol>
      ${G.fail ? `<p class="bad-t">${esc(G.fail)}</p>` : ''}
      ${r ? `<p class="fine"><b>How:</b> ${esc(r.method)}</p>${r.bandsImage ? `<details><summary class="fine">What was measured</summary><img src="${esc(r.bandsImage)}" style="width:100%;border-radius:8px" alt=""><ul class="fine">${Object.entries(r.procedural?.measured || {}).map(([k, m]) => `<li><b>${k}</b>: ${esc(m.value)} (${esc(m.how)})</li>`).join('')}</ul></details>` : ''}
        ${(r.notInferred || []).length ? `<p class="fine">Not inferred from one picture: ${esc(r.notInferred.join('; '))}.</p>` : ''}${(r.notes || []).map((n) => `<p class="fine">${esc(n)}</p>`).join('')}
        <div class="cg-swatches">${(r.colors || []).map((c) => `<i style="background:${esc(c)}" title="${esc(c)}"></i>`).join('')}</div>` : ''}
    </div>
    <div class="card">${r ? `<div id="cgCanvas" class="cg-canvas"></div>
      <div class="row wrap">${[['Front', 0], ['Side', Math.PI / 2], ['Back', Math.PI], ['3/4', Math.PI / 4], ['360°', '']].map(([l, a]) => `<button class="btn tiny ghost" data-a="g-view" data-v="${a}">${l}</button>`).join('')}
        <button class="btn tiny ghost" data-a="g-zoom" data-v="0.85">Zoom +</button><button class="btn tiny ghost" data-a="g-zoom" data-v="1.18">Zoom −</button>
        ${[['Light left', -0.9], ['Light front', 0], ['Light right', 0.9], ['Light back', 3]].map(([l, a]) => `<button class="btn tiny ghost" data-a="g-light" data-v="${a}">${l}</button>`).join('')}
        <select data-g="pose">${opt(POSE, G.pose || 'idle')}</select><select data-g="expr">${opt(EXPRS, G.expr || r.expression || 'smile')}</select></div>
      <p class="fine">Drag to rotate, mouse wheel to zoom. Rigged: the same joints as every BlockViral character (idle, walk, run, talk, jump, wave…).</p>` : '<p class="fine">The 3D model appears here after the analysis.</p>'}</div>
    <div class="card">${r ? genEditHTML(G) : '<p class="fine">Upload an image to start.</p>'}</div>
  </div>`;
  const inp = K.root.querySelector('#cgFile'); if (inp) inp.onchange = () => inp.files[0] && genFile(inp.files[0]);
  if (r) import('../../video-engine/preview/character.ts').then(({ mountCharacterPreview }) => {
    if (!K?.gen || K.gen !== G) return;
    K.preview = mountCharacterPreview(K.root.querySelector('#cgCanvas'), G.look, K.style?.saved);
    K.preview.pose(G.pose || 'idle'); K.preview.expr(G.expr || r.expression || 'smile');
    if (G.step === 'generate' || G.step === 'preview') { G.step = 'inspect'; const ol = K.root.querySelector('.cg-steps'); if (ol) ol.innerHTML = stepsHTML(G); }
  }).catch((e) => { G.fail = '3D preview failed: ' + e.message; drawGen(); });
}
function stepsHTML(G) {
  const at = GSTEPS.findIndex(([k]) => k === G.step);
  return GSTEPS.map(([k, l], i) => { const done = i < at || (k === 'save' && G.saved); return `<li class="${G.fail && i === at ? 'fail' : done ? 'done' : i === at ? 'run' : ''}">${done ? '✓' : i === at ? '●' : '○'} ${l}</li>`; }).join('');
}
function genEditHTML(G) {
  const L = G.look;
  return `<h4>Edit before saving</h4>
    <div class="field-pair"><label class="field"><span>Name</span><input data-gc="name" value="${esc(G.name || 'New character')}"></label><label class="field"><span>Role</span><select data-gc="role">${opt(['hero', 'friend', 'side'], G.role || 'side')}</select></label></div>
    <div class="field-pair"><label class="field"><span>Top</span><select data-gl="top">${opt(TOPS, L.top)}</select></label><label class="field"><span>Bottom</span><select data-gl="bottom">${opt(BOTTOMS, L.bottom)}</select></label></div>
    <div class="field-pair"><label class="field"><span>Hair</span><select data-gl="hairStyle">${opt(HAIR, L.hairStyle)}</select></label><label class="field"><span>Pattern</span><select data-gl="pattern">${opt(PATTERNS, L.pattern || 'none')}</select></label></div>
    <div class="field-pair"><label class="field"><span>Head</span><select data-gl="head">${opt(HEADS, L.head || 'classic')}</select></label><label class="field"><span>Build</span><select data-gl="build">${opt(['classic', 'slim', 'broad'], L.build || 'classic')}</select></label></div>
    <div class="ch-colors">${[['skin', 'Skin'], ['hair', 'Hair'], ['shirt', 'Top'], ['pants', 'Bottom'], ['shoes', 'Shoes'], ['accent', 'Accent']].map(([k, l]) => `<label class="field"><span>${l}</span><input type="color" data-gl="${k}" value="${esc(L[k] || '#888888')}"></label>`).join('')}</div>
    <div class="row wrap">${[['glasses', 'Glasses'], ['boots', 'Boots']].map(([k, l]) => `<label class="chk"><input type="checkbox" data-gf="${k}" ${L[k] ? 'checked' : ''}> ${l}</label>`).join('')}</div>
    <div class="row wrap"><button class="btn" data-a="g-save" ${G.saved ? 'disabled' : ''}>${G.saved ? 'Saved ✓' : 'Save character'}</button>${G.saved ? '<button class="btn small ghost" data-a="g-open">Open in the full editor</button>' : ''}<button class="btn small ghost" data-a="g-redo">Try another image</button></div>
    <p class="fine">Saved characters keep this look in Video Maker, Create and every story; you can keep editing them in the full editor.</p>`;
}
async function genFile(f) {
  if (!/^image\/(png|jpeg|webp)$/.test(f.type)) return K.ui.toast('Choose a PNG, JPG/JPEG or WebP image');
  if (f.size > 12 * 1024 * 1024) return K.ui.toast('Image larger than 12 MB');
  if (K.gen.url) URL.revokeObjectURL(K.gen.url);
  K.gen = { step: 'upload', file: f, url: URL.createObjectURL(f) };
  drawGen();
}
async function genClick(b, e) {
  const G = K.gen, a = b.dataset.a;
  try {
    if (a === 'g-close') { K.gen = null; return draw(); }
    if (a === 'g-redo') { K.gen = { step: 'upload' }; return draw(); }
    if (a === 'g-pick') return; // the label opens the file picker itself (onchange is bound in drawGen)
    if (a === 'g-go') {
      G.busy = true; G.step = 'analyze'; G.fail = null; drawGen();
      const proc = K.root.querySelector('#cgProc')?.checked;
      const res = await fetch(`/api/chargen/analyze${proc ? '?mode=procedural' : ''}`, { method: 'POST', headers: { 'Content-Type': G.file.type, 'X-BloxStash': '1' }, body: G.file });
      const r = await res.json().catch(() => ({}));
      G.busy = false;
      if (!res.ok) { G.fail = r.error || res.statusText; return drawGen(); }
      G.result = r; G.look = { ...r.look }; G.expr = r.expression; G.step = 'generate';
      return drawGen();
    }
    if (a === 'g-view') return K.preview?.view(b.dataset.v === '' ? null : Number(b.dataset.v));
    if (a === 'g-zoom') return K.preview?.zoom(Number(b.dataset.v));
    if (a === 'g-light') return K.preview?.light(Number(b.dataset.v));
    if (a === 'g-save') {
      b.disabled = true;
      const name = K.root.querySelector('[data-gc="name"]').value, role = K.root.querySelector('[data-gc="role"]').value;
      G.name = name; G.role = role;
      const r = await api('/api/chargen/save', { method: 'POST', body: { imageId: G.result.id, name, role, look: G.look, expression: G.expr } });
      K.lib = r.library; G.saved = r.character.id; G.step = 'save'; K.ui.toast(`${r.character.name} saved: available in Video Maker, Create and stories`);
      return drawGen();
    }
    if (a === 'g-open') { const id = G.saved; K.gen = null; K.sel = id; return load(id); }
  } catch (err) { K.ui.toast(err.message); if (G) { G.busy = false; drawGen(); } }
}
document.addEventListener('drop', (e) => { const z = e.target.closest?.('.cg-drop'); if (!z || !K?.gen) return; e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) genFile(f); });
document.addEventListener('dragover', (e) => { if (e.target.closest?.('.cg-drop')) e.preventDefault(); });

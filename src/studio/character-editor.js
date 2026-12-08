import { Engine3D } from '../engine/engine.js';
import { normalizeAppearance, HAIR_STYLES, ACCESSORIES, SHIRT_STYLES, EXPRESSIONS, FACE_STYLES, SHIRT_PATTERNS, SHIRT_GRAPHICS, PANTS_PATTERNS, WEAR_LEVELS } from '../engine/characters.js';
import { saveCharacter, getCharacter } from './store.js';
import { listVoices } from './voice.js';

// Character editor with a live 3D preview (its own small engine instance,
// disposed when the dialog closes). Used by the Characters page and Studio.

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PREVIEW_CLIPS = ['idle', 'walk', 'run', 'wave', 'talk', 'point', 'jump', 'dance', 'shock', 'sit'];

let active = null;

export function closeCharacterEditor() {
  if (!active) return;
  active.engine?.dispose();
  active = null;
}

/**
 * Open the editor in the app modal. ui = { openModal, closeModal, toast }.
 * onSaved(appearance) is called after saving.
 */
export function openCharacterEditor(id, ui, onSaved, { readOnly = false } = {}) {
  closeCharacterEditor();
  const base = id ? getCharacter(id) : null;
  const a = normalizeAppearance(base ? { ...base, ...(base.builtIn && !readOnly ? { id: 'char-' + Date.now().toString(36), name: base.name + ' (copy)', builtIn: false } : {}) } : { id: 'char-' + Date.now().toString(36), name: 'New Blocky', shirt: '#2563EB', pants: '#1E3A8A' });
  const color = (k, label) => `<label class="field"><span>${label}</span><input type="color" data-k="${k}" value="${esc(a[k])}"></label>`;
  const select = (k, label, list) => `<label class="field"><span>${label}</span><select data-k="${k}">${list.map((x) => `<option ${a[k] === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>`;
  ui.openModal(`
    <div class="modal-head"><div><h2>${readOnly ? esc(a.name) : base && !base.builtIn ? 'Edit character' : 'Create character'}</h2><p class="fine">Live 3D preview · drag to orbit · every limb is a jointed block</p></div><button class="icon-btn" data-ce="close">✕</button></div>
    <div class="ce-grid">
      <div class="ce-stage"><div id="ceViewport" class="ce-viewport"></div>
        <div class="ce-clips">${PREVIEW_CLIPS.map((c) => `<button class="btn tiny ghost" data-ce-clip="${c}">${c}</button>`).join('')}</div>
      </div>
      <div class="ce-form" ${readOnly ? 'hidden' : ''}>
        <label class="field"><span>Name</span><input data-k="name" value="${esc(a.name)}"></label>
        <div class="field-pair">${color('skin', 'Skin')}${color('shirt', 'Shirt')}</div>
        <div class="field-pair">${color('pants', 'Pants')}${color('shoes', 'Shoes')}</div>
        <div class="field-pair">${color('hairColor', 'Hair colour')}${color('eyeColor', 'Eyes')}</div>
        <div class="field-pair">${select('hairStyle', 'Hair', HAIR_STYLES)}${select('shirtStyle', 'Clothing', SHIRT_STYLES)}</div>
        <div class="field-pair">${select('shirtPattern', 'Shirt pattern', SHIRT_PATTERNS)}${select('shirtGraphic', 'Shirt print', SHIRT_GRAPHICS)}</div>
        <div class="field-pair">${select('pantsPattern', 'Pants', PANTS_PATTERNS)}${select('wear', 'Wear & marks', WEAR_LEVELS)}</div>
        <div class="field-pair">${select('faceStyle', 'Face style', FACE_STYLES)}${select('expression', 'Expression', EXPRESSIONS)}</div>
        <div class="field-pair">
          <label class="field"><span>Height</span><input type="range" min="0.8" max="1.25" step="0.01" data-k="height" value="${a.height}"></label></div>
        <div class="field"><span>Accessories</span><div class="ce-acc">${ACCESSORIES.map((x) => `<label class="chk"><input type="checkbox" data-acc="${x}" ${a.accessories.includes(x) ? 'checked' : ''}> ${x}</label>`).join('')}</div></div>
        <label class="field"><span>Voice (ElevenLabs)</span><select data-k="voiceId" id="ceVoice"><option value="">Default narrator voice</option>${a.voiceId ? `<option value="${esc(a.voiceId)}" selected>${esc(a.voiceId)}</option>` : ''}</select></label>
        <label class="field"><span>GLB/GLTF model URL <em class="fine">(optional, licensed models only)</em></span><input data-k="glbUrl" placeholder="/models/hero.glb" value="${esc(a.glbUrl)}"></label>
        <div class="row"><button class="btn" data-ce="save">Save character</button><button class="btn ghost" data-ce="close">Cancel</button></div>
      </div>
    </div>`, 'wide');

  const modal = document.getElementById('modal');
  const viewport = document.getElementById('ceViewport');
  let engine;
  try {
    engine = new Engine3D(viewport, { interactive: false, viewMode: 'camera' });
  } catch (error) {
    viewport.innerHTML = `<div class="st-error">${esc(error.message)}</div>`;
  }
  active = { engine, a };
  let clip = 'idle';
  let t = 0;
  const stage = { id: 'ce-stage', name: 'Stage', updatedAt: 1, lighting: { time: 'day' }, objects: [{ id: 'g', kind: 'ground', p: [0, 0, 0], r: 0, s: [1, 1, 1], color: '#7fb069', params: { w: 40, d: 40 } }, { id: 'f', kind: 'floor', p: [0, 0, 0], r: 0, s: [1, 1, 1], color: '#cbd5e1', params: { w: 6, d: 6 } }], locations: [{ name: 'Stage', x: 0, z: 0 }] };
  const project = () => ({
    scenes: [{
      id: 'ce', duration: 1000, environmentId: 'ce-stage',
      characters: [{ characterId: a.id, position: [clip === 'walk' || clip === 'run' ? -2 : 0, 0], rotation: 200, expression: a.expression, actions: clip === 'idle' ? [] : [{ clip, start: 0, duration: 1000, ...(clip === 'walk' || clip === 'run' ? { to: [-2, 0.001] } : {}) }] }],
      dialogue: clip === 'talk' ? [{ characterId: a.id, text: 'hello', start: 0, duration: 1000 }] : [],
      camera: { preset: 'orbit', move: 'none', fov: 40 },
      objects: [],
    }],
  });
  const refresh = () => {
    if (!engine) return;
    engine.setCast([a]);
    engine.setProject(project());
  };
  if (engine) {
    engine.worldResolver = () => stage;
    engine.setWorld(stage);
    refresh();
    engine.onFrame = (dt) => {
      t += dt;
      engine.evaluate(t);
    };
    engine.start();
  }

  const read = (el) => {
    const k = el.dataset.k;
    a[k] = el.type === 'range' ? Number(el.value) : el.value;
    refresh();
  };
  modal.oninput = (e) => {
    if (e.target.dataset.k) read(e.target);
    if (e.target.dataset.acc) {
      a.accessories = [...modal.querySelectorAll('[data-acc]:checked')].map((x) => x.dataset.acc);
      refresh();
    }
  };
  modal.onchange = modal.oninput;
  modal.onclick = (e) => {
    const c = e.target.closest('[data-ce-clip]');
    if (c) {
      clip = c.dataset.ceClip;
      t = 0;
      refresh();
      return;
    }
    const act = e.target.closest('[data-ce]')?.dataset.ce;
    if (act === 'close' || e.target.classList.contains('modal-backdrop')) {
      closeCharacterEditor();
      ui.closeModal();
    } else if (act === 'save') {
      if (!a.name.trim()) return ui.toast('Give the character a name');
      const saved = saveCharacter(a);
      closeCharacterEditor();
      ui.closeModal();
      ui.toast(`${saved.name} saved to your character library`);
      onSaved?.(saved);
    }
  };
  listVoices()
    .then((voices) => {
      const sel = document.getElementById('ceVoice');
      if (!sel || !voices.length) return;
      sel.innerHTML = `<option value="">Default narrator voice</option>` + voices.map((v) => `<option value="${esc(v.id)}" ${v.id === a.voiceId ? 'selected' : ''}>${esc(v.name)}</option>`).join('');
    })
    .catch((error) => ui.toast(error.message));
}

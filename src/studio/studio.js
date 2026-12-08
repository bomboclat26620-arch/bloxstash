import * as THREE from 'three';
import { Engine3D, webglProblem } from '../engine/engine.js';
import { CLIP_NAMES, CLIP_INFO, MOVING_CLIPS } from '../engine/animation.js';
import { CAMERA_PRESETS, CAMERA_MOVES } from '../engine/camera.js';
import { EXPRESSIONS } from '../engine/characters.js';
import { generateWorld, WORLD_TYPES, WORLD_LABELS, PROP_KINDS, HANDHELD, LIGHTING } from '../engine/worlds.js';
import { projectDuration, sceneAt, sceneStart, audioEvents, actionDuration, evaluateActor } from '../engine/timeline.js';
import { validateProject, localDirector, anchorToWorld, aiDirectorPrompt, storyBeats, FORMATS, SFX_NAMES, TRANSITIONS, uid, speechSeconds } from './schema.js';
import * as store from './store.js';
import { prepareVoices, listVoices, synthesize, serverHealth, voiceMode, voiceFor, DEFAULT_VOICE } from './voice.js';
import { scheduleMusic, scheduleSfx, MUSIC } from './soundtrack.js';
import { exportMp4, ExportCancelled, webcodecsSupport } from './export.js';
import { DURATIONS, DEFAULT_DURATION, SCENE_COUNT, SCENE_ROLES, buildScript, fitDurations, durationProblem, projectWords, wordRange, fmtClock, trimWords, sceneWordBudget, countWords } from './script.js';
import { drawOverlay } from './overlay.js';
import { openCharacterEditor } from './character-editor.js';
import { generateStructuredJson, resolveProvider, getKeys } from '../ai.js';
import { voice as browserVoice } from '../audio.js';

// The 3D Video Maker: a simplified Roblox-Studio-style workspace.
//   left: Story · Scenes · Explorer · Cast · Worlds · Props · Animations
//   center: the Three.js viewport (edit view with gizmos / camera view = final frame)
//   right: inspector    bottom: timeline (scenes, camera, actors, dialogue, voice, SFX, music)

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
const opt = (list, cur, label = (x) => x) => list.map((x) => `<option value="${esc(x)}" ${String(cur) === String(x) ? 'selected' : ''}>${esc(label(x))}</option>`).join('');
const RAD = 180 / Math.PI;

let S = null; // the one mounted studio

export function isStudioMounted() {
  return !!S;
}
export function studioTogglePlay() {
  if (S) S.playing ? stopPlayback() : startPlayback();
}

/**
 * Mount the studio into `root`. ui = { toast, openModal, closeModal, go, draft(), saveDraft(), scheduleModal(videoId) }
 */
export function mountStudio(root, ui) {
  if (S) unmountStudio();
  const problem = webglProblem();
  if (problem) {
    root.innerHTML = `<div class="card error-card"><h2>3D studio unavailable</h2><p>${esc(problem)}</p></div>`;
    return;
  }
  S = {
    root, ui, engine: null, project: null, playing: false, t: 0, tool: 'translate', view: 'camera',
    left: 'story', sel: null, sceneIndex: 0, clips: {}, envelopes: {}, voiceEvents: [], voices: [], health: {},
    saveTimer: 0, worldSaveTimer: 0, live: null, exportCtl: null, dragging: false, pxPerSec: 40, issues: [], director: '',
  };
  S.project = loadInitialProject();
  if (import.meta.env?.DEV) window.__studio = S;
  root.innerHTML = layoutHTML();
  try {
    S.engine = new Engine3D(root.querySelector('#stFrame'), { viewMode: S.view });
  } catch (error) {
    root.querySelector('#stFrame').innerHTML = `<div class="st-error">${esc(error.message)}</div>`;
    return;
  }
  const E = S.engine;
  E.worldResolver = (id) => store.getWorld(id) || store.getWorld(S.project.worldId) || store.listWorlds()[0];
  E.talkLevel = talkLevel;
  E.setTransformMode(S.tool);
  E.addEventListener('selectionchange', onEngineSelect);
  E.addEventListener('transformend', onTransformEnd);
  E.addEventListener('error', (e) => status(e.detail.message, 'bad'));
  E.transform?.addEventListener('dragging-changed', (e) => (S.dragging = e.value));
  E.onFrame = frame;
  syncEngine();
  const world = currentWorld();
  if (world) E.setWorld(world);
  E.evaluate(0);
  E.editorFromDirector();
  E.start();
  bindUI();
  renderAll();
  serverHealth().then((h) => {
    if (!S) return; // left the page before the check finished
    S.health = h;
    renderStatus();
  });
  listVoices().then((v) => { if (S) S.voices = v; }).catch((e) => S && status(e.message, 'bad'));
  applyPending();
}

// Actions queued by other pages (Characters → Use, Worlds → Use, + Create World).
function applyPending() {
  let list = [];
  try { list = JSON.parse(sessionStorage.getItem('bv3d.pending') || '[]'); } catch { list = []; }
  sessionStorage.removeItem('bv3d.pending');
  for (const a of list) {
    try {
      if (a.type === 'cast' && store.getCharacter(a.id)) {
        S.sceneIndex = 0;
        if (scene().characters.some((c) => c.characterId === a.id)) continue;
        ACTIONS.addactor({ id: a.id });
        S.ui.toast((store.getCharacter(a.id).name || 'Character') + ' added to scene 1');
      } else if (a.type === 'world' && store.getWorld(a.id)) {
        ACTIONS.useworldall({ id: a.id });
      } else if (a.type === 'tab') {
        S.left = a.v;
        renderLeft();
      }
    } catch (error) {
      status('Could not apply queued action: ' + error.message, 'bad');
    }
  }
}

export function unmountStudio() {
  if (!S) return;
  stopPlayback();
  S.exportCtl?.abort();
  flushSave();
  S.engine?.dispose();
  window.removeEventListener('keydown', S.onKey);
  S.root.innerHTML = '';
  S = null;
}

// ------------------------------------------------------------------ project bootstrap

function ctxForValidation() {
  const worlds = store.listWorlds();
  return { characters: store.listCharacters(), worlds, defaultWorldId: worlds[0].id };
}

function loadInitialProject() {
  const draft = S.ui.draft();
  const id = store.currentProjectId();
  const saved = id ? store.getProject(id) : null;
  const fresh = draft?.sendTo3D && (!saved || (saved.fromDraftAt || 0) < draft.sendTo3D);
  if (saved && !fresh) {
    const { project } = validateProject(saved, ctxForValidation());
    project.fromDraftAt = saved.fromDraftAt;
    return project;
  }
  return projectFromDraft(draft);
}

function projectFromDraft(draft = {}) {
  const chars = store.listCharacters();
  const hero = chars.find((c) => c.id === draft.characterId) || chars.find((c) => c.id === 'signature') || chars[0];
  const friend = chars.find((c) => c.id !== hero.id && !c.builtIn) || chars.find((c) => c.id === 'char-2') || chars[1];
  const world = store.worldForLegacyName(draft.world) || store.listWorlds()[0];
  const lines = Array.isArray(draft.scenes) && draft.scenes.length ? draft.scenes.map((s) => s.text || s.caption).filter(Boolean) : null;
  const story = String(draft.prompt || draft.title || 'Milo walked to school. "Why is it so quiet?" Suddenly the lights went out.');
  const raw = localDirector({ title: draft.title || story.slice(0, 60), story, style: draft.style || 'Story', cast: [hero, friend], world, lines: lines || storyBeats(story) });
  anchorToWorld(raw, world);
  raw.worldId = world.id;
  raw.prompt = story;
  raw.style = draft.style || 'Story';
  raw.cast = [{ characterId: hero.id, role: 'hero' }, { characterId: friend.id, role: 'friend' }];
  raw.music = draft.music && MUSIC.includes(draft.music) ? draft.music : 'Suspense';
  const { project, issues } = validateProject(raw, ctxForValidation());
  project.fromDraftAt = draft.sendTo3D || Date.now();
  S && (S.issues = issues);
  S && (S.director = 'Local director');
  store.saveProject(project);
  return project;
}

function currentWorld() {
  const sc = scene();
  return store.getWorld(sc?.environmentId) || store.getWorld(S.project.worldId) || store.listWorlds()[0];
}
function scene() {
  return S.project.scenes[S.sceneIndex ?? 0] || S.project.scenes[0];
}
function castAppearances() {
  const ids = new Set([...(S.project.cast || []).map((c) => c.characterId), ...S.project.scenes.flatMap((s) => s.characters.map((c) => c.characterId))]);
  return store.listCharacters().filter((c) => ids.has(c.id));
}
function names() {
  const out = {};
  store.listCharacters().forEach((c) => (out[c.id] = c.name));
  return out;
}
function syncEngine() {
  S.engine.setCast(castAppearances());
  S.engine.setProject(S.project);
  S.voiceEvents = audioEvents(S.project).filter((e) => e.type === 'voice');
}

// ------------------------------------------------------------------ frame loop

function frame(dt) {
  const total = projectDuration(S.project);
  if (S.playing) {
    S.t += dt;
    if (S.t >= total) {
      S.t = total;
      stopPlayback();
    }
  }
  if (!S.dragging) {
    const ev = S.engine.evaluate(Math.min(S.t, Math.max(0, total - 0.0001)));
    if (ev && ev.index !== S.sceneIndex) {
      S.sceneIndex = ev.index;
      renderLeft();
      if (!S.sel) renderInspector();
      highlightTimeline();
    }
  }
  if (S.view === 'camera') {
    const ov = S.root.querySelector('#stOverlay');
    const fr = S.root.querySelector('#stFrame');
    if (ov && fr) {
      const w = fr.clientWidth;
      const h = fr.clientHeight;
      if (ov.width !== w || ov.height !== h) {
        ov.width = w;
        ov.height = h;
      }
      drawOverlay(ov.getContext('2d'), w, h, S.project, Math.min(S.t, total - 0.0001), names());
    }
  }
  S.frameCount = (S.frameCount || 0) + 1;
  if (S.frameCount % 3 === 0) updatePlayhead();
}

function talkLevel(characterId, t) {
  for (const ev of S.voiceEvents) {
    if (ev.characterId !== characterId && !(ev.narration && characterId === null)) continue;
    const env = S.envelopes[ev.key];
    if (!env) continue;
    if (t >= ev.at && t <= ev.at + env.duration) return env.values[Math.min(env.values.length - 1, Math.floor((t - ev.at) * env.fps))] || 0;
  }
  return Math.abs(Math.sin(t * 11)) * (0.5 + 0.5 * Math.abs(Math.sin(t * 3.3)));
}

// ------------------------------------------------------------------ playback + live audio

function startPlayback() {
  const total = projectDuration(S.project);
  if (S.t >= total - 0.05) S.t = 0;
  S.playing = true;
  startLiveAudio(S.t);
  setPlayButton();
}
function stopPlayback() {
  if (!S) return;
  S.playing = false;
  stopLiveAudio();
  setPlayButton();
}
function setPlayButton() {
  const b = S.root.querySelector('[data-act="play"]');
  if (b) b.innerHTML = S.playing ? '❚❚ Pause' : '▶ Play';
}

function startLiveAudio(from) {
  stopLiveAudio();
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return;
  S.audioCtx = S.audioCtx || new Ctor();
  const ctx = S.audioCtx;
  ctx.resume().catch(() => {});
  const p = S.project;
  const master = ctx.createGain();
  master.connect(ctx.destination);
  const music = ctx.createGain();
  music.gain.value = p.musicVol ?? 0.25;
  music.connect(master);
  const sfx = ctx.createGain();
  sfx.gain.value = p.sfxVol ?? 0.6;
  sfx.connect(master);
  const vo = ctx.createGain();
  vo.gain.value = p.voiceVol ?? 1;
  vo.connect(master);
  const base = ctx.currentTime + 0.05 - from;
  const total = projectDuration(p);
  scheduleMusic(ctx, music, p.music, ctx.currentTime + 0.05, ctx.currentTime + 0.05 + (total - from));
  const timers = [];
  for (const ev of audioEvents(p)) {
    if (ev.type === 'sfx') {
      if (ev.at >= from) scheduleSfx(ctx, sfx, ev.name, base + ev.at);
    } else if (S.clips[ev.key]) {
      const buf = S.clips[ev.key];
      if (ev.at + buf.duration < from) continue;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(vo);
      const offset = Math.max(0, from - ev.at);
      src.start(base + ev.at + offset, offset);
    } else if (ev.at >= from) {
      // No ElevenLabs clip: browser speech for preview only (cannot be exported).
      timers.push(setTimeout(() => browserVoice.speak(ev.text, { voiceId: ev.narration ? 'deep' : 'calm-male', rate: p.voiceSpeed || 1 }), (ev.at - from) * 1000));
    }
  }
  S.live = { master, timers };
}
function stopLiveAudio() {
  if (!S?.live) return;
  try {
    S.live.master.disconnect();
  } catch {
    /* already gone */
  }
  S.live.timers.forEach(clearTimeout);
  browserVoice.cancel();
  S.live = null;
}

function seek(t) {
  S.t = Math.max(0, Math.min(projectDuration(S.project), t));
  if (S.playing) startLiveAudio(S.t);
  updatePlayhead();
}

// ------------------------------------------------------------------ persistence

function touch(structural = false) {
  S.project.updatedAt = Date.now();
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(flushSave, 500);
  if (structural) {
    syncEngine();
    renderTimeline();
  }
}
function flushSave() {
  if (!S) return;
  clearTimeout(S.saveTimer);
  try {
    store.saveProject(S.project);
  } catch (error) {
    status(error.message, 'bad');
  }
}
function touchWorld(world) {
  clearTimeout(S.worldSaveTimer);
  S.worldSaveTimer = setTimeout(() => {
    try {
      store.saveWorld(world);
      S.engine.worldDesc = world;
    } catch (error) {
      status(error.message, 'bad');
    }
  }, 600);
}

// ------------------------------------------------------------------ selection

function onEngineSelect(e) {
  const o = e.detail.object;
  if (!o) S.sel = null;
  else if (o.userData.kind === 'character') S.sel = { type: 'actor', id: o.userData.characterId };
  else if (o.userData.kind === 'prop') S.sel = { type: 'prop', id: o.userData.descId };
  else if (o.userData.kind === 'worldObject') S.sel = { type: 'wobj', id: o.userData.descId };
  if (S.sel?.type === 'actor' && S.tool === 'scale') {
    S.engine.setTransformMode('translate');
  } else S.engine.setTransformMode(S.tool);
  renderInspector();
  renderLeft();
}

function selectThing(sel) {
  S.sel = sel;
  let obj = null;
  if (sel?.type === 'actor') obj = S.engine.cast.get(sel.id)?.root;
  else if (sel?.type === 'prop') obj = S.engine.propsBuilt?.objects.get(sel.id);
  else if (sel?.type === 'wobj') obj = S.engine.worldBuilt?.objects.get(sel.id);
  S.engine.selected = obj || null;
  if (S.engine.transform) {
    if (obj && S.view === 'edit') S.engine.transform.attach(obj);
    else S.engine.transform.detach();
    S.engine.selectionBox.visible = !!obj && S.view === 'edit';
    if (obj) S.engine.selectionBox.setFromObject(obj);
  }
  if (obj && S.view === 'edit' && sel.type !== 'wobj') S.engine.frameObject(obj);
  renderInspector();
  renderLeft();
}

function selActor() {
  return S.sel?.type === 'actor' ? scene().characters.find((c) => c.characterId === S.sel.id) : null;
}
function selProp() {
  return S.sel?.type === 'prop' ? scene().objects.find((o) => o.id === S.sel.id) : null;
}
function selWobj() {
  return S.sel?.type === 'wobj' ? currentWorld().objects.find((o) => o.id === S.sel.id) : null;
}

function onTransformEnd(e) {
  const o = e.detail.object;
  if (!o) return;
  if (o.userData.kind === 'character') {
    const actor = scene().characters.find((c) => c.characterId === o.userData.characterId);
    if (actor) {
      const at = sceneAt(S.project, S.t);
      const st = evaluateActor(actor, scene(), at.local);
      const dx = o.position.x - st.x;
      const dz = o.position.z - st.z;
      actor.position = [+(actor.position[0] + dx).toFixed(2), +(actor.position[1] + dz).toFixed(2)];
      actor.actions.forEach((a) => {
        if (a.to) a.to = [+(a.to[0] + dx).toFixed(2), +(a.to[1] + dz).toFixed(2)];
      });
      actor.rotation = Math.round(actor.rotation + (o.rotation.y - st.yaw) * RAD);
    }
  } else if (o.userData.kind === 'prop') {
    const d = scene().objects.find((x) => x.id === o.userData.descId);
    if (d) writeTransform(d, o);
    scene().objectsRev = (scene().objectsRev || 0) + 1;
  } else if (o.userData.kind === 'worldObject') {
    const w = currentWorld();
    const d = w.objects.find((x) => x.id === o.userData.descId);
    if (d) {
      writeTransform(d, o);
      w.updatedAt = Date.now();
      S.engine.worldDesc = w;
      touchWorld(w);
    }
  }
  touch(true);
  renderInspector();
}
function writeTransform(d, o) {
  d.p = [+o.position.x.toFixed(2), +o.position.y.toFixed(2), +o.position.z.toFixed(2)];
  d.r = Math.round(o.rotation.y * RAD);
  d.s = [+o.scale.x.toFixed(2), +o.scale.y.toFixed(2), +o.scale.z.toFixed(2)];
}

// ------------------------------------------------------------------ layout

function layoutHTML() {
  const p = S.project;
  return `
  <div class="studio">
    <div class="st-toolbar">
      <input class="st-title" data-field="project.title" value="${esc(p.title)}" aria-label="Project title">
      <div class="st-group">
        ${[['select', '⬚', 'Select'], ['translate', '✥', 'Move'], ['rotate', '⟳', 'Rotate'], ['scale', '⤡', 'Scale']].map(([k, i, l]) => `<button class="st-tool ${S.tool === k ? 'on' : ''}" data-act="tool" data-v="${k}" title="${l}"><b>${i}</b>${l}</button>`).join('')}
      </div>
      <div class="st-group">
        <button class="st-tool ${S.view === 'edit' ? 'on' : ''}" data-act="view" data-v="edit" title="Free camera with gizmos"><b>✎</b>Edit view</button>
        <button class="st-tool ${S.view === 'camera' ? 'on' : ''}" data-act="view" data-v="camera" title="Exactly what the video shows"><b>🎥</b>Camera view</button>
      </div>
      <div class="st-group">
        <button class="btn small" data-act="play">▶ Play</button>
        <button class="btn small ghost" data-act="rewind">⏮</button>
        <span class="st-time" id="stTime">0:00 / 0:00</span>
      </div>
      <div class="st-spacer"></div>
      <select class="st-mini" data-field="project.format" title="Export size">${opt(Object.keys(FORMATS), p.format, (k) => FORMATS[k].label)}</select>
      <button class="btn small ghost" data-act="save">💾 Save</button>
      <button class="btn small ghost" data-act="thumb">🖼 Thumbnail</button>
      <button class="btn small" data-act="export">⬇ Export MP4</button>
    </div>
    <div class="st-body">
      <aside class="st-left">
        <div class="st-tabs">${[['story', 'Story'], ['scenes', 'Scenes'], ['explorer', 'Explorer'], ['cast', 'Cast'], ['worlds', 'Worlds'], ['props', 'Props'], ['anims', 'Anims']].map(([k, l]) => `<button data-act="left" data-v="${k}" class="${S.left === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        <div class="st-left-body" id="stLeft"></div>
      </aside>
      <section class="st-center">
        <div class="st-viewport ${S.view}" id="stViewport">
          <div class="st-frame" id="stFrame" style="--ar:${FORMATS[p.format].w}/${FORMATS[p.format].h}"><canvas id="stOverlay" class="st-overlay"></canvas></div>
          <div class="st-hud" id="stHud"></div>
          <div class="st-clock"><span id="stClock">0:00 / 0:00</span><div class="st-progress"><i id="stProgress"></i></div></div>
          <div class="st-gen" id="stGenHud" hidden><b>Generating…</b><div class="st-progress"><i></i></div></div>
        </div>
      </section>
      <aside class="st-right" id="stInspector"></aside>
    </div>
    <div class="st-timeline" id="stTimeline"></div>
    <div class="st-status" id="stStatus"></div>
  </div>`;
}

function renderAll() {
  renderLeft();
  renderInspector();
  renderTimeline();
  renderHud();
  renderStatus();
}

function renderHud() {
  const hud = S.root.querySelector('#stHud');
  if (!hud) return;
  hud.innerHTML = S.view === 'edit'
    ? `<span>Edit view · drag to orbit · right-drag to pan · click an object to select</span><button class="btn tiny ghost" data-act="snapview">Snap to shot camera</button>`
    : `<span>Camera view · this is the exported frame (${esc(FORMATS[S.project.format].label)})</span>`;
}

function status(msg, kind = '') {
  if (!S) return;
  S.lastStatus = { msg, kind, at: Date.now() };
  renderStatus();
  if (kind === 'bad') console.error('[studio]', msg);
}
function renderStatus() {
  const el = S.root.querySelector('#stStatus');
  if (!el) return;
  const st = S.engine?.stats?.() || {};
  const h = S.health || {};
  el.innerHTML = `
    <span class="dot ok"></span>Three.js r${THREE.REVISION}
    <span>${st.calls ?? 0} draw calls · ${Math.round((st.triangles || 0) / 1000)}k tris · ${st.geometries ?? 0} geometries</span>
    <span class="dot ${h.ffmpeg ? 'ok' : 'warn'}"></span>${h.ffmpeg ? 'FFmpeg encoder ready' : 'FFmpeg server not found (WebCodecs fallback)'}
    <span class="dot ${h.elevenlabs || getKeys().elevenlabs ? 'ok' : 'warn'}"></span>${h.elevenlabs ? 'ElevenLabs via server key' : getKeys().elevenlabs ? 'ElevenLabs via browser key' : 'No ElevenLabs key (browser voice preview only)'}
    ${S.lastStatus ? `<span class="st-msg ${S.lastStatus.kind}">${esc(S.lastStatus.msg)}</span>` : ''}`;
}

// ------------------------------------------------------------------ left panel

function renderLeft() {
  const el = S.root.querySelector('#stLeft');
  if (!el) return;
  S.root.querySelectorAll('.st-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.left));
  const fn = { story: leftStory, scenes: leftScenes, explorer: leftExplorer, cast: leftCast, worlds: leftWorlds, props: leftProps, anims: leftAnims }[S.left];
  const scroll = el.scrollTop;
  el.innerHTML = fn();
  el.scrollTop = scroll;
}

function leftStory() {
  const p = S.project;
  const chars = store.listCharacters();
  const castIds = new Set(p.cast.map((c) => c.characterId));
  const keys = getKeys();
  return `
    <h4>Story → 3D</h4>
    <label class="field"><span>Story</span><textarea rows="7" data-field="project.prompt" placeholder="Write the story. Use quotes for dialogue, or lines like  Milo: Hello!">${esc(p.prompt)}</textarea></label>
    <div class="field-pair">
      <label class="field"><span>Style</span><select data-field="project.style">${opt(['Story', 'Horror', 'Funny', 'School', 'Mystery', 'Space'], p.style)}</select></label>
      <label class="field"><span>Category</span><select data-field="project.category">${opt(['', 'Horror', 'Funny', 'School', 'Space', 'Family'], p.category || '', (x) => x || '—')}</select></label>
    </div>
    <div class="field"><span>Video length (8 scenes)</span><div class="st-dur">${DURATIONS.map((d) => `<button class="btn tiny ${(p.targetDuration || 0) === d ? '' : 'ghost'}" data-act="duration" data-v="${d}">${d}s</button>`).join('')}</div></div>
    ${storyStats()}
    <label class="field"><span>Director</span><select id="stDirector">
      <option value="auto">Auto (connected AI, else local)</option>
      <option value="local">Local director (no AI)</option>
      <option value="openai" ${keys.openai ? '' : 'disabled'}>OpenAI ${keys.openai ? '' : '(no key)'}</option>
      <option value="gemini" ${keys.gemini ? '' : 'disabled'}>Gemini ${keys.gemini ? '' : '(no key)'}</option>
      <option value="groq" ${keys.groq ? '' : 'disabled'}>Groq ${keys.groq ? '' : '(no key)'}</option>
    </select></label>
    <label class="field"><span>World</span><select data-field="project.worldId">${store.listWorlds().map((w) => `<option value="${w.id}" ${w.id === p.worldId ? 'selected' : ''}>${esc(w.name)} · ${WORLD_LABELS[w.type]}</option>`).join('')}</select></label>
    <div class="field"><span>Cast (${castIds.size})</span><div class="st-cast-pick">${chars.slice(0, 40).map((c) => `<label class="chk"><input type="checkbox" data-act="castpick" data-id="${c.id}" ${castIds.has(c.id) ? 'checked' : ''}><i class="sw" style="background:${c.shirt}"></i>${esc(c.name)}</label>`).join('')}</div></div>
    <button class="btn" data-act="direct" style="width:100%">🎬 Generate 3D scenes from story</button>
    <div class="progress-track"><div id="stDirectBar" style="width:${S.directing ? Math.round(S.directing.k * 100) : 0}%"></div></div>
    <p class="fine" id="stDirectStatus">${esc(S.director ? 'Last directed by: ' + S.director : 'The director returns validated JSON scene instructions; the engine executes them.')}</p>
    ${S.issues.length ? `<details class="st-issues"><summary>${S.issues.length} repaired instruction(s)</summary><ul>${S.issues.slice(0, 30).map((i) => `<li>${esc(i)}</li>`).join('')}</ul></details>` : ''}
    <h4>Voice</h4>
    <button class="btn small ghost" data-act="voices" style="width:100%">🎙 Generate ElevenLabs voices</button>
    <button class="btn tiny ghost" data-act="voices-regen" style="width:100%;margin-top:6px">↻ Regenerate all voices</button>
    <p class="fine" id="stVoiceStatus">${Object.keys(S.clips).length ? `${Object.keys(S.clips).length} voice clips loaded and synced to the timeline.` : 'Voice clips set each line’s real duration on the timeline.'}</p>
    <h4>Projects</h4>
    <div class="st-list">${store.listProjects().slice(0, 12).map((x) => `<div class="st-item ${x.id === p.id ? 'on' : ''}"><span data-act="openproj" data-id="${x.id}">${esc(x.title)}</span><small>${x.scenes.length} scenes</small><button class="tiny icon-btn" data-act="delproj" data-id="${x.id}" title="Delete project">✕</button></div>`).join('')}</div>
    <button class="btn tiny ghost" data-act="newproj" style="width:100%">+ New empty project</button>`;
}

function storyStats() {
  const p = S.project;
  const total = projectDuration(p);
  const words = projectWords(p);
  if (!p.targetDuration) return `<p class="callout warn">This project is ${fmtClock(total)} with ${p.scenes.length} scenes. Pick 60s, 75s or 90s and generate to apply the 8-scene rule.</p>`;
  const r = wordRange(p.targetDuration);
  const okWords = words >= r.min && words <= r.max;
  const okLen = !durationProblem(p) && p.scenes.length === SCENE_COUNT;
  return `<div class="st-script">
      <div class="st-script-head"><span class="${okLen ? 'ok' : 'bad'}">⏱ ${fmtClock(total)} / target ${fmtClock(p.targetDuration)}</span><span class="${okWords ? 'ok' : 'bad'}">✎ ${words} words (${r.min}–${r.max})</span></div>
      ${p.scenes.map((s, i) => `<div class="st-script-row" data-act="gotoscene" data-i="${i}"><b>${i + 1}. ${esc(SCENE_ROLES[i] || 'Scene')}</b><small>${s.duration.toFixed(1)}s · ${countWords(s.narration?.text) + s.dialogue.reduce((n, d) => n + countWords(d.text), 0)}w</small><p>${esc(s.narration?.text || s.dialogue.map((d) => d.text).join(' ') || '—')}</p></div>`).join('')}
    </div>`;
}

function leftScenes() {
  return `<h4>Scenes</h4><div class="st-list">${S.project.scenes.map((s, i) => `
    <div class="st-item ${i === S.sceneIndex ? 'on' : ''}" data-act="gotoscene" data-i="${i}">
      <b>${i + 1}</b><span>${esc(s.caption || s.location || 'Scene')}</span><small>${s.duration.toFixed(1)}s · ${esc(CAMERA_PRESETS[s.camera.preset] || 'Keyframes')}</small>
    </div>`).join('')}</div>
    <div class="row wrap">
      <button class="btn tiny ghost" data-act="addscene">+ Scene</button>
      <button class="btn tiny ghost" data-act="dupscene">Duplicate</button>
      <button class="btn tiny ghost" data-act="movescene" data-v="-1">↑</button>
      <button class="btn tiny ghost" data-act="movescene" data-v="1">↓</button>
      <button class="btn tiny danger" data-act="delscene">Delete</button>
    </div>`;
}

function leftExplorer() {
  const sc = scene();
  const w = currentWorld();
  const nm = names();
  const q = (S.explorerFilter || '').toLowerCase();
  const kinds = {};
  w.objects.forEach((o) => {
    if (q && !o.name.toLowerCase().includes(q) && !o.kind.includes(q)) return;
    (kinds[o.kind] ||= []).push(o);
  });
  const on = (t, id) => (S.sel?.type === t && S.sel.id === id ? 'on' : '');
  return `
    <h4>Workspace</h4>
    <div class="st-tree">
      <div class="tn">▾ Scene ${S.sceneIndex + 1}: ${esc(sc.location)}</div>
      <div class="tn l1">▾ Characters</div>
      ${sc.characters.map((c) => `<div class="tn l2 ${on('actor', c.characterId)}" data-act="sel" data-t="actor" data-id="${c.characterId}">☺ ${esc(nm[c.characterId] || c.characterId)}</div>`).join('') || '<div class="tn l2 fine">none</div>'}
      <div class="tn l1">▾ Props</div>
      ${sc.objects.map((o) => `<div class="tn l2 ${on('prop', o.id)}" data-act="sel" data-t="prop" data-id="${o.id}">◆ ${esc(o.name)}</div>`).join('') || '<div class="tn l2 fine">none</div>'}
      <div class="tn l1">▾ World: ${esc(w.name)} (${w.objects.length})</div>
      <input class="st-filter" placeholder="Filter objects…" value="${esc(S.explorerFilter || '')}" data-act-input="filter">
      ${Object.entries(kinds).map(([k, list]) => `<details class="tn l2" ${q || list.some((o) => S.sel?.id === o.id) ? 'open' : ''}><summary>${esc(k.replace(/_/g, ' '))} (${list.length})</summary>${list.map((o) => `<div class="tn l3 ${on('wobj', o.id)}" data-act="sel" data-t="wobj" data-id="${o.id}">${esc(o.name)}</div>`).join('')}</details>`).join('')}
    </div>`;
}

function leftCast() {
  const sc = scene();
  const inScene = new Set(sc.characters.map((c) => c.characterId));
  return `<h4>Character library</h4>
    <button class="btn small" data-act="newchar" style="width:100%">+ New character</button>
    <div class="st-chars">${store.listCharacters().map((c) => `
      <div class="st-char">
        <div class="st-av" style="--skin:${c.skin};--shirt:${c.shirt};--pants:${c.pants};--hair:${c.hairColor}"><i class="h"></i><i class="t"></i><i class="l"></i></div>
        <div><b>${esc(c.name)}</b><small>${c.builtIn ? 'built-in' : 'yours'}${c.voiceId ? ' · voice set' : ''}</small></div>
        <div class="st-char-act">
          <button class="btn tiny ${inScene.has(c.id) ? 'ghost' : ''}" data-act="addactor" data-id="${c.id}" ${inScene.has(c.id) ? 'disabled' : ''}>${inScene.has(c.id) ? 'In scene' : '+ Scene'}</button>
          <button class="btn tiny ghost" data-act="editchar" data-id="${c.id}">${c.builtIn ? 'Copy' : 'Edit'}</button>
        </div>
      </div>`).join('')}</div>`;
}

function leftWorlds() {
  const sc = scene();
  return `<h4>Generate world</h4>
    <div class="field-pair">
      <label class="field"><span>Type</span><select id="stWorldType">${opt(WORLD_TYPES, 'town', (k) => WORLD_LABELS[k])}</select></label>
      <label class="field"><span>Time</span><select id="stWorldTime">${opt(Object.keys(LIGHTING), 'day')}</select></label>
    </div>
    <div class="field-pair">
      <label class="field"><span>Seed</span><input id="stWorldSeed" type="number" value="${Math.floor(Math.random() * 9999)}"></label>
      <label class="field"><span>Weather</span><select id="stWorldWeather">${opt(['clear', 'snow', 'fog'], 'clear')}</select></label>
    </div>
    <button class="btn small" data-act="genworld" style="width:100%">⬡ Generate &amp; save world</button>
    <h4>Saved worlds</h4>
    <div class="st-list">${store.listWorlds().map((w) => `
      <div class="st-item ${w.id === sc.environmentId ? 'on' : ''}">
        <span data-act="useworld" data-id="${w.id}" title="Use for this scene">${esc(w.name)}</span><small>${WORLD_LABELS[w.type]} · ${w.objects.length} obj</small>
        <button class="tiny icon-btn" data-act="useworldall" data-id="${w.id}" title="Use for every scene">⇉</button>
        <button class="tiny icon-btn" data-act="dupworld" data-id="${w.id}" title="Duplicate">⧉</button>
        <button class="tiny icon-btn" data-act="renworld" data-id="${w.id}" title="Rename">✎</button>
        <button class="tiny icon-btn" data-act="delworld" data-id="${w.id}" title="Delete">✕</button>
      </div>`).join('')}</div>
    <p class="fine">World edits (move/rotate/scale/colour/delete) are saved to the world, so every story that uses it sees them.</p>
    <h4>Locations in ${esc(currentWorld().name)}</h4>
    <div class="st-list">${currentWorld().locations.map((l, i) => `<div class="st-item" data-act="gotoloc" data-i="${i}"><span>📍 ${esc(l.name)}</span><small>${l.kind}</small></div>`).join('')}</div>`;
}

function leftProps() {
  return `<h4>Props</h4><p class="fine">Click to add at the scene's focus, or drag onto the viewport.</p>
    <div class="st-props">${PROP_KINDS.map((k) => `<button class="st-prop" draggable="true" data-act="addprop" data-kind="${k}">${esc(k.replace(/_/g, ' '))}${HANDHELD.has(k) ? '<small>handheld</small>' : ''}</button>`).join('')}</div>`;
}

function leftAnims() {
  const a = selActor();
  return `<h4>Animations</h4><p class="fine">${a ? `Click to add to <b>${esc(names()[a.characterId])}</b> at the playhead.` : 'Select a character first (viewport or Explorer).'}</p>
    <div class="st-props">${CLIP_NAMES.map((c) => `<button class="st-prop" data-act="addclip" data-clip="${c}" ${a ? '' : 'disabled'}>${esc(CLIP_INFO[c])}${MOVING_CLIPS.has(c) ? '<small>moves</small>' : ''}</button>`).join('')}</div>`;
}

// ------------------------------------------------------------------ inspector

function renderInspector() {
  const el = S.root.querySelector('#stInspector');
  if (!el) return;
  const scroll = el.scrollTop;
  el.innerHTML = S.sel?.type === 'actor' && selActor() ? inspActor() : S.sel?.type === 'prop' && selProp() ? inspProp() : S.sel?.type === 'wobj' && selWobj() ? inspWobj() : inspScene();
  el.scrollTop = scroll;
}

const numF = (path, v, label, step = 0.1, extra = '') => `<label class="field"><span>${label}</span><input type="number" step="${step}" data-field="${path}" value="${esc(v)}" ${extra}></label>`;

function inspActor() {
  const a = selActor();
  const nm = names();
  const chars = store.listCharacters();
  const app = chars.find((c) => c.id === a.characterId);
  const castEntry = S.project.cast.find((c) => c.characterId === a.characterId);
  const castIdx = S.project.cast.indexOf(castEntry);
  const props = scene().objects;
  return `
    <div class="insp-head"><h3>☺ ${esc(nm[a.characterId])}</h3><button class="icon-btn" data-act="desel">✕</button></div>
    <div class="insp-sec"><h4>Character</h4>
      <label class="field"><span>Avatar</span><select data-act-change="swapactor">${chars.map((c) => `<option value="${c.id}" ${c.id === a.characterId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
      <div class="field-pair">${numF('actor.position.0', a.position[0], 'Start X')}${numF('actor.position.1', a.position[1], 'Start Z')}</div>
      <div class="field-pair">${numF('actor.rotation', a.rotation, 'Facing °', 5)}<label class="field"><span>Expression</span><select data-field="actor.expression">${opt(EXPRESSIONS, a.expression)}</select></label></div>
      <label class="chk"><input type="checkbox" data-field="actor.hidden" ${a.hidden ? 'checked' : ''}> Hidden at scene start</label>
      <div class="row wrap"><button class="btn tiny ghost" data-act="editchar" data-id="${a.characterId}">${app?.builtIn ? 'Copy & edit look' : 'Edit look'}</button><button class="btn tiny danger" data-act="removeactor">Remove from scene</button></div>
      ${castIdx >= 0 ? `<label class="field"><span>Voice</span><select data-field="cast.${castIdx}.voiceId">${voiceOptions(castEntry.voiceId, 'Character default')}</select></label><button class="btn tiny ghost" data-act="previewvoice" data-voice="${esc(castEntry.voiceId || app?.voiceId || '')}">▶ Preview voice</button>` : ''}
    </div>
    <div class="insp-sec"><h4>Actions (${a.actions.length})</h4>
      ${a.actions.map((x, i) => `
        <div class="act-row">
          <div class="field-pair"><label class="field"><span>Clip</span><select data-field="action.${i}.clip" data-structural="1">${opt(CLIP_NAMES, x.clip, (c) => CLIP_INFO[c])}</select></label>${numF(`action.${i}.start`, x.start, 'Start s')}</div>
          <div class="field-pair">${numF(`action.${i}.duration`, x.duration ?? '', 'Duration s', 0.1, 'placeholder="auto"')}
          ${x.to ? `<label class="field"><span>To X, Z</span><span class="pair">${`<input type="number" step="0.5" data-field="action.${i}.to.0" value="${x.to[0]}"><input type="number" step="0.5" data-field="action.${i}.to.1" value="${x.to[1]}">`}</span></label>` : x.clip === 'pickup' ? `<label class="field"><span>Object</span><select data-field="action.${i}.object"><option value="">—</option>${props.map((o) => `<option value="${o.id}" ${o.id === x.object ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select></label>` : '<span></span>'}</div>
          <div class="row"><button class="btn tiny ghost" data-act="setto" data-i="${i}" ${MOVING_CLIPS.has(x.clip) ? '' : 'hidden'}>Destination = 5m ahead</button><button class="btn tiny danger" data-act="delaction" data-i="${i}">Delete</button></div>
        </div>`).join('')}
      <p class="fine">Add actions from the Anims tab. Moving the character with the gizmo shifts its whole path.</p>
    </div>`;
}

function inspProp() {
  const o = selProp();
  return `
    <div class="insp-head"><h3>◆ ${esc(o.name)}</h3><button class="icon-btn" data-act="desel">✕</button></div>
    <div class="insp-sec"><h4>Prop · ${esc(o.kind)}</h4>
      <label class="field"><span>Name</span><input data-field="prop.name" value="${esc(o.name)}"></label>
      <div class="field-pair">${numF('prop.p.0', o.p[0], 'X')}${numF('prop.p.2', o.p[2], 'Z')}</div>
      <div class="field-pair">${numF('prop.p.1', o.p[1], 'Y')}${numF('prop.r', o.r, 'Rotation °', 5)}</div>
      <div class="field-pair">${numF('prop.s.0', o.s[0], 'Scale X')}${numF('prop.s.1', o.s[1], 'Scale Y')}</div>
      <label class="field"><span>Colour</span><input type="color" data-field="prop.color" value="${esc(o.color || '#b45309')}"></label>
      <div class="row wrap"><button class="btn tiny ghost" data-act="dupprop">Duplicate</button><button class="btn tiny danger" data-act="delprop">Delete</button></div>
    </div>`;
}

function inspWobj() {
  const o = selWobj();
  const w = currentWorld();
  const numericParams = Object.entries(o.params || {}).filter(([, v]) => typeof v === 'number');
  return `
    <div class="insp-head"><h3>⬡ ${esc(o.name)}</h3><button class="icon-btn" data-act="desel">✕</button></div>
    <div class="insp-sec"><h4>World object · ${esc(o.kind)}</h4>
      <p class="fine">Part of the saved world “${esc(w.name)}”.</p>
      <label class="field"><span>Name</span><input data-field="wobj.name" value="${esc(o.name)}"></label>
      <div class="field-pair">${numF('wobj.p.0', o.p[0], 'X', 0.5)}${numF('wobj.p.2', o.p[2], 'Z', 0.5)}</div>
      <div class="field-pair">${numF('wobj.p.1', o.p[1], 'Y', 0.1)}${numF('wobj.r', o.r, 'Rotation °', 5)}</div>
      <div class="field-pair">${numF('wobj.s.0', o.s[0], 'Scale X')}${numF('wobj.s.1', o.s[1], 'Scale Y')}</div>
      ${numF('wobj.s.2', o.s[2], 'Scale Z')}
      <label class="field"><span>Material colour</span><input type="color" data-field="wobj.color" value="${esc(o.color || '#e2e8f0')}"></label>
      ${numericParams.length ? `<h4>Shape</h4><div class="field-pair">${numericParams.map(([k, v]) => numF(`wobj.params.${k}`, v, k, 0.5)).join('')}</div>` : ''}
      <div class="row wrap"><button class="btn tiny ghost" data-act="dupwobj">Duplicate</button><button class="btn tiny danger" data-act="delwobj">Delete</button><button class="btn tiny ghost" data-act="saveworld">Save world</button></div>
    </div>`;
}

function voiceOptions(cur, emptyLabel) {
  const list = S.voices.length ? S.voices : cur ? [{ id: cur, name: cur }] : [];
  return `<option value="">${esc(emptyLabel)}</option>` + list.map((v) => `<option value="${esc(v.id)}" ${v.id === cur ? 'selected' : ''}>${esc(v.name)}</option>`).join('');
}

function inspScene() {
  const s = scene();
  const p = S.project;
  const nm = names();
  const w = currentWorld();
  const speakers = s.characters.map((c) => c.characterId);
  return `
    <div class="insp-head"><h3>Scene ${S.sceneIndex + 1}</h3></div>
    <div class="insp-sec"><h4>Scene</h4>
      <div class="field-pair">${numF('scene.duration', s.duration, 'Duration s', 0.1, 'min="1"')}<label class="field"><span>Transition in</span><select data-field="scene.transition">${opt(TRANSITIONS, s.transition)}</select></label></div>
      <label class="field"><span>Location</span><select data-field="scene.location">${opt(w.locations.map((l) => l.name), s.location)}</select></label>
      <div class="field-pair"><label class="field"><span>Caption</span><input data-field="scene.caption" value="${esc(s.caption)}"></label><label class="field"><span>Highlight</span><input data-field="scene.highlight" value="${esc(s.highlight)}"></label></div>
      <div class="field-pair"><label class="field"><span>Lighting</span><select data-field="light.time"><option value="">World default</option>${opt(Object.keys(LIGHTING), s.lighting.time)}</select></label>
      <label class="field"><span>Weather</span><select data-field="light.weather"><option value="">World default</option>${opt(['clear', 'snow', 'fog'], s.lighting.weather)}</select></label></div>
    </div>
    <div class="insp-sec"><h4>Camera</h4>
      <div class="field-pair"><label class="field"><span>Preset</span><select data-field="cam.preset">${opt(Object.keys(CAMERA_PRESETS), s.camera.preset, (k) => CAMERA_PRESETS[k])}</select></label>
      <label class="field"><span>Move</span><select data-field="cam.move">${opt(Object.keys(CAMERA_MOVES), s.camera.move, (k) => CAMERA_MOVES[k])}</select></label></div>
      <div class="field-pair"><label class="field"><span>Subject</span><select data-field="cam.subject"><option value="">Auto (speaker)</option>${speakers.map((id) => `<option value="${id}" ${s.camera.subject === id ? 'selected' : ''}>${esc(nm[id])}</option>`).join('')}</select></label>${numF('cam.fov', s.camera.fov ?? '', 'FOV °', 1, 'placeholder="auto"')}</div>
      <h4 class="sub">Keyframes ${s.camera.keyframes.length ? `(${s.camera.keyframes.length}, override preset)` : ''}</h4>
      ${s.camera.keyframes.map((k, i) => `<div class="kf-row"><span>◆ ${k.t.toFixed(2)}s</span>${numF(`kf.${i}.t`, k.t, 't', 0.1)}${numF(`kf.${i}.fov`, k.fov, 'fov', 1)}<button class="tiny icon-btn" data-act="delkf" data-i="${i}">✕</button></div>`).join('')}
      <div class="row wrap"><button class="btn tiny ghost" data-act="addkf">+ Keyframe from edit view</button>${s.camera.keyframes.length ? '<button class="btn tiny danger" data-act="clearkf">Clear keyframes</button>' : ''}</div>
      <p class="fine">Frame the shot in Edit view, scrub to a time, then add a keyframe. Two or more keyframes are interpolated smoothly.</p>
    </div>
    <div class="insp-sec"><h4>Dialogue</h4>
      ${s.dialogue.map((d, i) => `<div class="act-row">
        <div class="field-pair"><label class="field"><span>Speaker</span><select data-field="line.${i}.characterId">${speakers.map((id) => `<option value="${id}" ${d.characterId === id ? 'selected' : ''}>${esc(nm[id])}</option>`).join('')}</select></label>${numF(`line.${i}.start`, d.start, 'Start s')}</div>
        <textarea rows="2" data-field="line.${i}.text">${esc(d.text)}</textarea>
        <div class="row"><span class="fine">${d.duration.toFixed(1)}s${d.clip ? ' · ElevenLabs clip' : ''}</span><button class="btn tiny ghost" data-act="sayline" data-i="${i}">▶</button><button class="btn tiny danger" data-act="delline" data-i="${i}">Delete</button></div>
      </div>`).join('')}
      <button class="btn tiny ghost" data-act="addline" ${speakers.length ? '' : 'disabled'}>+ Line</button>
    </div>
    <div class="insp-sec"><h4>Narration</h4>
      <textarea rows="2" data-field="narr.text" placeholder="Narrator voice-over">${esc(s.narration?.text || '')}</textarea>
      <div class="field-pair">${numF('narr.start', s.narration?.start ?? 0, 'Start s')}<span class="fine">${s.narration ? s.narration.duration.toFixed(1) + 's' : ''}</span></div>
    </div>
    <div class="insp-sec"><h4>Sound effects</h4>
      ${s.sfx.map((x, i) => `<div class="kf-row"><select data-field="sfx.${i}.name">${opt(SFX_NAMES, x.name)}</select>${numF(`sfx.${i}.at`, x.at, 'at s')}<button class="tiny icon-btn" data-act="delsfx" data-i="${i}">✕</button></div>`).join('')}
      <button class="btn tiny ghost" data-act="addsfx">+ SFX at playhead</button>
    </div>
    <div class="insp-sec"><h4>Project audio &amp; export</h4>
      <div class="field-pair"><label class="field"><span>Music</span><select data-field="project.music">${opt(MUSIC, p.music)}</select></label>${numF('project.musicVol', p.musicVol, 'Music vol', 0.05, 'min="0" max="1"')}</div>
      <div class="field-pair">${numF('project.voiceVol', p.voiceVol, 'Voice vol', 0.05, 'min="0" max="1.5"')}${numF('project.sfxVol', p.sfxVol, 'SFX vol', 0.05, 'min="0" max="1"')}</div>
      <div class="field-pair"><label class="field"><span>Narrator voice</span><select data-field="project.narratorVoice">${voiceOptions(p.narratorVoice, 'Default (Rachel)')}</select></label>${numF('project.voiceSpeed', p.voiceSpeed, 'Voice speed', 0.05, 'min="0.7" max="1.2"')}</div>
      <div class="field-pair"><label class="field"><span>FPS</span><select data-field="project.fps">${opt([24, 30, 60], p.fps)}</select></label><label class="chk"><input type="checkbox" data-field="project.captions" ${p.captions ? 'checked' : ''}> Burn in captions</label></div>
    </div>`;
}

// ------------------------------------------------------------------ timeline

function renderTimeline() {
  const el = S.root.querySelector('#stTimeline');
  if (!el) return;
  const p = S.project;
  const total = projectDuration(p);
  const px = S.pxPerSec;
  const W = Math.max(400, total * px + 40);
  const nm = names();
  const castIds = [...new Set(p.scenes.flatMap((s) => s.characters.map((c) => c.characterId)))];
  let ruler = '';
  for (let s = 0; s <= total; s += total > 60 ? 5 : 1) ruler += `<i style="left:${s * px}px" class="${s % 5 === 0 ? 'major' : ''}">${s % 5 === 0 ? s + 's' : ''}</i>`;
  const sceneBlocks = [];
  const camBlocks = [];
  const lines = [];
  const narr = [];
  const sfx = [];
  const actorRows = Object.fromEntries(castIds.map((id) => [id, []]));
  p.scenes.forEach((s, si) => {
    const st = sceneStart(p, si);
    sceneBlocks.push(`<div class="tl-block scene ${si === S.sceneIndex ? 'on' : ''}" style="left:${st * px}px;width:${s.duration * px - 2}px" data-act="gotoscene" data-i="${si}"><b>${si + 1}</b> ${esc(s.caption || s.location)}<span class="tl-handle" data-drag="scenedur" data-i="${si}"></span></div>`);
    camBlocks.push(`<div class="tl-block cam" style="left:${st * px}px;width:${s.duration * px - 2}px" data-act="gotoscene" data-i="${si}">🎥 ${esc(s.camera.keyframes.length ? 'Keyframes' : CAMERA_PRESETS[s.camera.preset])}${s.camera.move !== 'none' ? ' · ' + CAMERA_MOVES[s.camera.move] : ''}${s.camera.keyframes.map((k) => `<i class="kf" style="left:${k.t * px}px"></i>`).join('')}</div>`);
    s.characters.forEach((c) => {
      let cursor = c.position;
      c.actions.forEach((a, ai) => {
        const d = actionDuration(a, cursor);
        if (a.to) cursor = a.to;
        actorRows[c.characterId]?.push(`<div class="tl-block act ${MOVING_CLIPS.has(a.clip) ? 'move' : ''}" style="left:${(st + a.start) * px}px;width:${Math.max(14, d * px - 2)}px" data-drag="action" data-s="${si}" data-c="${c.characterId}" data-i="${ai}" title="${esc(CLIP_INFO[a.clip])} @ ${a.start}s">${esc(CLIP_INFO[a.clip])}</div>`);
      });
    });
    s.dialogue.forEach((d, di) => lines.push(`<div class="tl-block line" style="left:${(st + d.start) * px}px;width:${Math.max(14, d.duration * px - 2)}px" data-drag="line" data-s="${si}" data-i="${di}" title="${esc(d.text)}"><b>${esc((nm[d.characterId] || '?').split(' ')[0])}:</b> ${esc(d.text)}</div>`));
    if (s.narration) narr.push(`<div class="tl-block narr" style="left:${(st + s.narration.start) * px}px;width:${Math.max(14, s.narration.duration * px - 2)}px" data-drag="narr" data-s="${si}" title="${esc(s.narration.text)}">🎙 ${esc(s.narration.text)}</div>`);
    s.sfx.forEach((x, xi) => sfx.push(`<div class="tl-mark" style="left:${(st + x.at) * px}px" data-drag="sfx" data-s="${si}" data-i="${xi}" title="${esc(x.name)}">♪ ${esc(x.name)}</div>`));
  });
  const row = (label, content, cls = '') => `<div class="tl-row ${cls}"><div class="tl-label">${label}</div><div class="tl-track" style="width:${W}px">${content}</div></div>`;
  el.innerHTML = `
    <div class="tl-head"><b>Timeline</b><span class="fine">${p.scenes.length} scenes · ${total.toFixed(1)}s · ${p.fps} fps</span>
      <span class="st-spacer"></span><button class="btn tiny ghost" data-act="zoom" data-v="0.75">−</button><button class="btn tiny ghost" data-act="zoom" data-v="1.33">+</button></div>
    <div class="tl-scroll" id="tlScroll">
      ${row('', `<div class="tl-ruler" data-drag="scrub">${ruler}</div>`, 'ruler')}
      ${row('Scenes', sceneBlocks.join(''))}
      ${row('Camera', camBlocks.join(''))}
      ${castIds.map((id) => row('☺ ' + esc((nm[id] || id).split(' ')[0]), actorRows[id].join(''))).join('')}
      ${row('Dialogue', lines.join(''))}
      ${row('Voice-over', narr.join(''))}
      ${row('SFX', sfx.join(''))}
      ${row('Music', `<div class="tl-block music" style="left:0;width:${total * px - 2}px">♫ ${esc(p.music)} · vol ${Math.round(p.musicVol * 100)}%</div>`)}
      <div class="tl-playhead" id="tlPlayhead"></div>
    </div>`;
  updatePlayhead();
}

function highlightTimeline() {
  S.root.querySelectorAll('.tl-block.scene').forEach((b) => b.classList.toggle('on', Number(b.dataset.i) === S.sceneIndex));
}

function updatePlayhead() {
  const ph = S.root.querySelector('#tlPlayhead');
  if (ph) ph.style.left = `${96 + S.t * S.pxPerSec}px`;
  const tm = S.root.querySelector('#stTime');
  const total = projectDuration(S.project);
  const clock = `${fmtClock(S.t)} / ${fmtClock(total)}`;
  if (tm) tm.textContent = clock;
  const ck = S.root.querySelector('#stClock');
  if (ck) ck.textContent = clock;
  const pr = S.root.querySelector('#stProgress');
  if (pr) pr.style.width = `${total ? Math.min(100, (S.t / total) * 100) : 0}%`;
  if (S.frameCount % 60 === 0) renderStatus();
}

// ------------------------------------------------------------------ field binding

function resolve(path) {
  const parts = path.split('.');
  const head = parts.shift();
  const s = scene();
  let obj;
  if (head === 'project') obj = S.project;
  else if (head === 'scene') obj = s;
  else if (head === 'actor') obj = selActor();
  else if (head === 'action') obj = selActor()?.actions[Number(parts.shift())];
  else if (head === 'line') obj = s.dialogue[Number(parts.shift())];
  else if (head === 'narr') obj = s.narration || (s.narration = { text: '', start: 0, duration: 2 });
  else if (head === 'sfx') obj = s.sfx[Number(parts.shift())];
  else if (head === 'prop') obj = selProp();
  else if (head === 'wobj') obj = selWobj();
  else if (head === 'cam') obj = s.camera;
  else if (head === 'kf') obj = s.camera.keyframes[Number(parts.shift())];
  else if (head === 'light') obj = s.lighting;
  else if (head === 'cast') obj = S.project.cast[Number(parts.shift())];
  if (!obj) return null;
  let target = obj;
  while (parts.length > 1) target = target[parts.shift()];
  return { head, target, key: parts[0] };
}

function setField(el) {
  const r = resolve(el.dataset.field);
  if (!r) return;
  let v = el.type === 'checkbox' ? el.checked : el.value;
  if (el.type === 'number') {
    if (v === '') v = null;
    else v = Number(v);
    if (v !== null && !Number.isFinite(v)) return;
  }
  if (el.type === 'range') v = Number(v);
  if (['fps'].includes(r.key)) v = Number(v);
  if (v === null || v === '') {
    if (['duration', 'fov', 'subject', 'time', 'weather'].includes(r.key)) {
      if (r.head === 'action') delete r.target[r.key];
      else r.target[r.key] = null;
    } else return;
  } else r.target[r.key] = v;

  if (r.head === 'line' && r.key === 'text') {
    r.target.duration = +speechSeconds(v).toFixed(2);
    delete r.target.clip;
  }
  if (r.head === 'narr' && r.key === 'text') {
    if (!v) scene().narration = null;
    else {
      r.target.duration = +speechSeconds(v).toFixed(2);
      delete r.target.clip;
    }
  }
  if (r.head === 'action' && r.key === 'clip' && MOVING_CLIPS.has(v) && !r.target.to) {
    const a = selActor();
    r.target.to = [a.position[0], a.position[1] + 5];
  }
  if (r.head === 'prop') scene().objectsRev = (scene().objectsRev || 0) + 1;
  if (r.head === 'wobj') {
    const w = currentWorld();
    w.updatedAt = Date.now();
    S.engine.worldDesc = w;
    S.engine.updateWorldObject(selWobj());
    touchWorld(w);
  }
  if (r.head === 'project' && r.key === 'format') applyFormat();
  if (r.head === 'project' && r.key === 'worldId') {
    S.project.scenes.forEach((s) => (s.environmentId = v));
    renderLeft();
  }
  if (r.head === 'scene' && r.key === 'location') moveSceneToLocation(v);
  if (r.head === 'project' && r.key === 'title') {
    /* text only */
  }
  touch(true);
}

function applyFormat() {
  const f = FORMATS[S.project.format];
  S.root.querySelector('#stFrame').style.setProperty('--ar', `${f.w}/${f.h}`);
  renderHud();
}

function moveSceneToLocation(name) {
  const s = scene();
  const w = currentWorld();
  const L = w.locations.find((l) => l.name === name);
  if (!L || !s.characters.length) return;
  const c = s.characters[0];
  const dx = L.x - c.position[0];
  const dz = L.z - c.position[1];
  s.characters.forEach((a) => {
    a.position = [a.position[0] + dx, a.position[1] + dz];
    a.actions.forEach((x) => x.to && (x.to = [x.to[0] + dx, x.to[1] + dz]));
  });
  s.objects.forEach((o) => (o.p = [o.p[0] + dx, o.p[1], o.p[2] + dz]));
  s.objectsRev = (s.objectsRev || 0) + 1;
}

// ------------------------------------------------------------------ actions

function focusPoint() {
  const s = scene();
  const at = sceneAt(S.project, S.t);
  if (s.characters[0]) {
    const st = evaluateActor(s.characters[0], s, at?.local || 0);
    return [st.x, st.z];
  }
  const L = currentWorld().locations.find((l) => l.name === s.location) || currentWorld().locations[0];
  return [L.x, L.z];
}

const ACTIONS = {
  tool(d) {
    S.tool = d.v;
    S.root.querySelectorAll('[data-act="tool"]').forEach((b) => b.classList.toggle('on', b.dataset.v === d.v));
    if (d.v === 'select') S.engine.transform?.detach();
    else {
      S.engine.setTransformMode(d.v === 'scale' && S.sel?.type === 'actor' ? 'translate' : d.v);
      if (S.engine.selected && S.view === 'edit') S.engine.transform.attach(S.engine.selected);
    }
    if (d.v !== 'select' && S.view !== 'edit') ACTIONS.view({ v: 'edit' });
  },
  view(d) {
    S.view = d.v;
    S.engine.setViewMode(d.v);
    S.root.querySelector('#stViewport').className = 'st-viewport ' + d.v;
    S.root.querySelectorAll('[data-act="view"]').forEach((b) => b.classList.toggle('on', b.dataset.v === d.v));
    if (d.v === 'edit' && S.tool === 'select') S.engine.transform?.detach();
    const ov = S.root.querySelector('#stOverlay');
    if (ov && d.v === 'edit') ov.getContext('2d').clearRect(0, 0, ov.width, ov.height);
    renderHud();
  },
  play: () => (S.playing ? stopPlayback() : startPlayback()),
  rewind: () => seek(0),
  snapview: () => S.engine.editorFromDirector(),
  save() {
    flushSave();
    store.saveWorld(currentWorld());
    S.ui.toast('Project and world saved');
  },
  thumb() {
    const url = S.engine.snapshot(FORMATS[S.project.format].w, FORMATS[S.project.format].h);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${S.project.title.replace(/\W+/g, '-')}-thumbnail.png`;
    a.click();
    S.ui.toast('Thumbnail rendered from the 3D scene');
  },
  export: () => openExport(),
  left(d) {
    S.left = d.v;
    renderLeft();
  },
  zoom(d) {
    S.pxPerSec = Math.max(8, Math.min(200, S.pxPerSec * Number(d.v)));
    renderTimeline();
  },
  gotoscene(d) {
    S.sceneIndex = Number(d.i);
    seek(sceneStart(S.project, S.sceneIndex) + 0.01);
    S.sel = null;
    S.engine.select(null);
    renderAll();
  },
  gotoloc(d) {
    const L = currentWorld().locations[Number(d.i)];
    if (!L) return;
    if (S.view !== 'edit') ACTIONS.view({ v: 'edit' });
    S.engine.controls.target.set(L.x, 2, L.z);
    S.engine.editorCamera.position.set(L.x + 12, 9, L.z + 14);
  },
  sel(d) {
    selectThing({ type: d.t, id: d.id });
  },
  desel() {
    S.engine.select(null);
  },
  castpick(d, el) {
    const p = S.project;
    if (el.checked) {
      if (!p.cast.some((c) => c.characterId === d.id)) p.cast.push({ characterId: d.id, role: 'cast', voiceId: '' });
    } else p.cast = p.cast.filter((c) => c.characterId !== d.id);
    touch(true);
  },
  direct: () => runDirector(),
  duration(d) {
    const v = Number(d.v);
    if (!DURATIONS.includes(v)) return;
    S.project.targetDuration = v;
    S.project.voiceSpeed = 0.95;
    if (S.project.scenes.length === SCENE_COUNT) {
      S.issues = fitDurations(S.project);
      touch(true);
      seek(Math.min(S.t, projectDuration(S.project)));
      S.ui.toast(`Video length set to ${fmtClock(v)}`);
    } else {
      touch(false);
      S.ui.toast(`${v}s selected — press Generate to build 8 scenes`);
    }
    renderAll();
  },
  voices: () => runVoices(false),
  'voices-regen': () => runVoices(true),
  openproj(d) {
    const pr = store.getProject(d.id);
    if (!pr) return;
    flushSave();
    S.project = validateProject(pr, ctxForValidation()).project;
    S.clips = {};
    S.envelopes = {};
    S.sceneIndex = 0;
    S.sel = null;
    store.saveProject(S.project);
    syncEngine();
    seek(0);
    S.root.querySelector('.st-title').value = S.project.title;
    applyFormat();
    renderAll();
  },
  delproj(d) {
    if (d.id === S.project.id) return S.ui.toast('Open another project before deleting this one');
    if (!confirm('Delete this project? Its exported videos stay in My Videos.')) return;
    store.deleteProject(d.id);
    renderLeft();
  },
  newproj() {
    flushSave();
    const w = store.listWorlds()[0];
    const hero = store.listCharacters().find((c) => c.id === 'signature');
    const { project } = validateProject({ title: 'New story', worldId: w.id, cast: [{ characterId: hero.id }], scenes: [{ duration: 5, location: w.locations[0].name, characters: [{ characterId: hero.id, position: [w.locations[0].x, w.locations[0].z], rotation: 180 }], camera: { preset: 'medium' } }] }, ctxForValidation());
    S.project = project;
    S.sceneIndex = 0;
    S.sel = null;
    store.saveProject(project);
    syncEngine();
    seek(0);
    S.root.querySelector('.st-title').value = project.title;
    renderAll();
  },
  addscene() {
    const s = scene();
    const n = { ...JSON.parse(JSON.stringify(s)), id: uid('scene'), dialogue: [], narration: null, sfx: [], caption: 'NEW SCENE', highlight: '' };
    n.characters.forEach((c) => {
      const st = evaluateActor(c, s, s.duration);
      c.position = [+st.x.toFixed(2), +st.z.toFixed(2)];
      c.rotation = Math.round(st.yaw * RAD);
      c.actions = [];
      c.hidden = !st.visible;
    });
    n.camera = { preset: 'medium', move: 'none', subject: null, fov: null, keyframes: [] };
    S.project.scenes.splice(S.sceneIndex + 1, 0, n);
    touch(true);
    ACTIONS.gotoscene({ i: S.sceneIndex + 1 });
  },
  dupscene() {
    const n = JSON.parse(JSON.stringify(scene()));
    n.id = uid('scene');
    S.project.scenes.splice(S.sceneIndex + 1, 0, n);
    touch(true);
    ACTIONS.gotoscene({ i: S.sceneIndex + 1 });
  },
  movescene(d) {
    const i = S.sceneIndex;
    const j = i + Number(d.v);
    const list = S.project.scenes;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    touch(true);
    ACTIONS.gotoscene({ i: j });
  },
  delscene() {
    if (S.project.scenes.length <= 1) return S.ui.toast('A project needs at least one scene');
    S.project.scenes.splice(S.sceneIndex, 1);
    S.sceneIndex = Math.max(0, S.sceneIndex - 1);
    touch(true);
    ACTIONS.gotoscene({ i: S.sceneIndex });
  },
  newchar() {
    openCharacterEditor(null, S.ui, (a) => {
      syncEngine();
      renderLeft();
      if (S) S.ui.toast(`${a.name} is ready — add it to a scene`);
    });
  },
  editchar(d) {
    stopPlayback();
    openCharacterEditor(d.id, S.ui, (a) => {
      if (!S) return;
      const before = store.getCharacter(d.id);
      if (before?.builtIn && a.id !== d.id) {
        // A copy of a built-in avatar replaces it in this project.
        S.project.cast.forEach((c) => c.characterId === d.id && (c.characterId = a.id));
        S.project.scenes.forEach((s) => {
          s.characters.forEach((c) => c.characterId === d.id && (c.characterId = a.id));
          s.dialogue.forEach((l) => l.characterId === d.id && (l.characterId = a.id));
        });
      }
      syncEngine();
      touch(true);
      renderAll();
    });
  },
  addactor(d) {
    const s = scene();
    const [x, z] = focusPoint();
    s.characters.push({ characterId: d.id, position: [x + 2 + s.characters.length, z + 0.5], rotation: 220, expression: 'Neutral', hidden: false, actions: [] });
    if (!S.project.cast.some((c) => c.characterId === d.id)) S.project.cast.push({ characterId: d.id, role: 'cast', voiceId: '' });
    touch(true);
    renderLeft();
    setTimeout(() => S && selectThing({ type: 'actor', id: d.id }), 30);
  },
  removeactor() {
    const s = scene();
    const id = S.sel.id;
    s.characters = s.characters.filter((c) => c.characterId !== id);
    s.dialogue = s.dialogue.filter((l) => l.characterId !== id);
    S.engine.select(null);
    touch(true);
  },
  addprop(d, el, pos) {
    const s = scene();
    const [x, z] = pos || focusPoint();
    const o = { id: uid('prop'), kind: d.kind, name: d.kind.replace(/_/g, ' '), p: [+(x + (pos ? 0 : 1.6)).toFixed(2), 0, +(z + (pos ? 0 : 1)).toFixed(2)], r: 0, s: [1, 1, 1], color: null, params: {} };
    s.objects.push(o);
    s.objectsRev = (s.objectsRev || 0) + 1;
    touch(true);
    setTimeout(() => S && selectThing({ type: 'prop', id: o.id }), 30);
    S.ui.toast(`${o.name} added to scene ${S.sceneIndex + 1}`);
  },
  delprop() {
    const s = scene();
    s.objects = s.objects.filter((o) => o.id !== S.sel.id);
    s.characters.forEach((c) => c.actions.forEach((a) => a.object === S.sel.id && delete a.object));
    s.objectsRev++;
    S.engine.select(null);
    touch(true);
  },
  dupprop() {
    const s = scene();
    const o = JSON.parse(JSON.stringify(selProp()));
    o.id = uid('prop');
    o.p[0] += 1.5;
    s.objects.push(o);
    s.objectsRev++;
    touch(true);
    setTimeout(() => S && selectThing({ type: 'prop', id: o.id }), 30);
  },
  addclip(d) {
    const a = selActor();
    if (!a) return;
    const at = sceneAt(S.project, S.t);
    const local = at.index === S.sceneIndex ? at.local : 0;
    const st = evaluateActor(a, scene(), local);
    const act = { clip: d.clip, start: +local.toFixed(2) };
    if (MOVING_CLIPS.has(d.clip)) act.to = [+(st.x + Math.sin(st.yaw) * 5).toFixed(2), +(st.z + Math.cos(st.yaw) * 5).toFixed(2)];
    a.actions.push(act);
    a.actions.sort((x, y) => x.start - y.start);
    const end = local + actionDuration(act, [st.x, st.z]) + 0.3;
    if (end > scene().duration) scene().duration = +end.toFixed(2);
    touch(true);
    renderInspector();
    S.ui.toast(`${CLIP_INFO[d.clip]} added at ${local.toFixed(1)}s`);
  },
  setto(d) {
    const a = selActor();
    const x = a.actions[Number(d.i)];
    const at = sceneAt(S.project, S.t);
    const st = evaluateActor(a, scene(), x.start);
    x.to = [+(st.x + Math.sin(st.yaw) * 5).toFixed(2), +(st.z + Math.cos(st.yaw) * 5).toFixed(2)];
    void at;
    touch(true);
    renderInspector();
  },
  delaction(d) {
    selActor().actions.splice(Number(d.i), 1);
    touch(true);
    renderInspector();
  },
  addline() {
    const s = scene();
    const last = s.dialogue[s.dialogue.length - 1];
    const text = 'Wait… did you hear that?';
    s.dialogue.push({ characterId: s.characters[0].characterId, text, start: last ? +(last.start + last.duration + 0.2).toFixed(2) : 0.4, duration: +speechSeconds(text).toFixed(2), voiceId: '' });
    touch(true);
    renderInspector();
  },
  delline(d) {
    scene().dialogue.splice(Number(d.i), 1);
    touch(true);
    renderInspector();
  },
  sayline(d) {
    const line = scene().dialogue[Number(d.i)];
    previewSpeech(line.text, voiceFor(S.project, { line, characterId: line.characterId }, store.listCharacters()));
  },
  previewvoice(d) {
    previewSpeech('Hey! This is how I sound in your video.', d.voice || DEFAULT_VOICE);
  },
  addsfx() {
    const at = sceneAt(S.project, S.t);
    scene().sfx.push({ name: 'Whoosh', at: +(at.index === S.sceneIndex ? at.local : 0).toFixed(2) });
    touch(true);
    renderInspector();
  },
  delsfx(d) {
    scene().sfx.splice(Number(d.i), 1);
    touch(true);
    renderInspector();
  },
  addkf() {
    const s = scene();
    const at = sceneAt(S.project, S.t);
    const t = at.index === S.sceneIndex ? at.local : 0;
    const E = S.engine;
    if (S.view !== 'edit') {
      E.editorFromDirector();
      ACTIONS.view({ v: 'edit' });
      return S.ui.toast('Frame the shot in Edit view, then press “+ Keyframe” again');
    }
    s.camera.keyframes = s.camera.keyframes.filter((k) => Math.abs(k.t - t) > 0.05);
    s.camera.keyframes.push({ t: +t.toFixed(2), position: E.editorCamera.position.toArray().map((v) => +v.toFixed(2)), target: E.controls.target.toArray().map((v) => +v.toFixed(2)), fov: Math.round(E.editorCamera.fov) });
    s.camera.keyframes.sort((a, b) => a.t - b.t);
    touch(true);
    renderInspector();
    S.ui.toast(`Camera keyframe at ${t.toFixed(2)}s`);
  },
  delkf(d) {
    scene().camera.keyframes.splice(Number(d.i), 1);
    touch(true);
    renderInspector();
  },
  clearkf() {
    scene().camera.keyframes = [];
    touch(true);
    renderInspector();
  },
  genworld() {
    const type = S.root.querySelector('#stWorldType').value;
    const time = S.root.querySelector('#stWorldTime').value;
    const weather = S.root.querySelector('#stWorldWeather').value;
    const seed = Number(S.root.querySelector('#stWorldSeed').value) || Date.now();
    const w = generateWorld(type, seed, { time, weather });
    w.name = `${WORLD_LABELS[type]} #${seed}`;
    store.saveWorld(w);
    ACTIONS.useworld({ id: w.id });
    S.ui.toast(`${w.name}: ${w.objects.length} objects generated and saved`);
  },
  useworld(d) {
    const w = store.getWorld(d.id);
    const s = scene();
    const oldW = currentWorld();
    s.environmentId = d.id;
    // Re-anchor the scene's blocking onto the matching (or first) location.
    const oldL = oldW.locations.find((l) => l.name === s.location) || oldW.locations[0];
    const newL = w.locations.find((l) => l.name === s.location) || w.locations[0];
    if (oldW.id !== w.id && oldL && newL) {
      const dx = newL.x - oldL.x;
      const dz = newL.z - oldL.z;
      s.location = newL.name;
      s.characters.forEach((a) => {
        a.position = [a.position[0] + dx, a.position[1] + dz];
        a.actions.forEach((x) => x.to && (x.to = [x.to[0] + dx, x.to[1] + dz]));
      });
      s.objects.forEach((o) => (o.p = [o.p[0] + dx, o.p[1], o.p[2] + dz]));
      s.objectsRev = (s.objectsRev || 0) + 1;
      s.camera.keyframes = [];
    }
    S.engine.select(null);
    touch(true);
    renderAll();
  },
  useworldall(d) {
    const keep = S.sceneIndex;
    S.project.scenes.forEach((_, i) => {
      S.sceneIndex = i;
      ACTIONS.useworld(d);
    });
    S.project.worldId = d.id;
    S.sceneIndex = keep;
    touch(true);
    renderAll();
  },
  dupworld(d) {
    const w = JSON.parse(JSON.stringify(store.getWorld(d.id)));
    w.id = 'world-' + Date.now().toString(36);
    w.name += ' (copy)';
    store.saveWorld(w);
    renderLeft();
  },
  renworld(d) {
    const w = store.getWorld(d.id);
    const name = prompt('World name', w.name);
    if (!name) return;
    w.name = name.slice(0, 60);
    store.saveWorld(w);
    renderLeft();
  },
  delworld(d) {
    const using = store.listProjects().filter((p) => p.scenes.some((s) => s.environmentId === d.id) || p.worldId === d.id);
    if (store.listWorlds().length <= 1) return S.ui.toast('Keep at least one world');
    if (using.length) return S.ui.toast(`Used by ${using.length} project(s): ${using.map((p) => p.title).slice(0, 3).join(', ')}`);
    if (!confirm('Delete this world?')) return;
    store.deleteWorld(d.id);
    renderLeft();
  },
  delwobj() {
    const w = currentWorld();
    const id = S.sel.id;
    w.objects = w.objects.filter((o) => o.id !== id);
    w.updatedAt = Date.now();
    S.engine.removeWorldObject(id);
    S.engine.worldDesc = w;
    store.saveWorld(w);
    S.sel = null;
    renderAll();
  },
  dupwobj() {
    const w = currentWorld();
    const o = JSON.parse(JSON.stringify(selWobj()));
    o.id = o.kind + '-' + Date.now().toString(36);
    o.name += ' copy';
    o.p[0] += 4;
    w.objects.push(o);
    w.updatedAt = Date.now();
    S.engine.worldDesc = w;
    S.engine.updateWorldObject(o);
    store.saveWorld(w);
    selectThing({ type: 'wobj', id: o.id });
  },
  saveworld() {
    store.saveWorld(currentWorld());
    S.ui.toast('World saved');
  },
};

function previewSpeech(text, voiceId) {
  voiceMode().then(async (mode) => {
    if (mode === 'none') {
      browserVoice.speak(text, { voiceId: 'calm-male' });
      return S?.ui.toast('Browser voice preview (add an ElevenLabs key for real voices)');
    }
    try {
      const blob = await synthesize(text, voiceId || DEFAULT_VOICE, S.project.voiceSpeed || 1);
      const a = new Audio(URL.createObjectURL(blob));
      a.onended = () => URL.revokeObjectURL(a.src);
      await a.play();
    } catch (error) {
      S?.ui.toast(error.message);
      status(error.message, 'bad');
    }
  });
}

// ------------------------------------------------------------------ director + voices

/**
 * Story → 8 validated 3D scenes at the project's target duration (50–60 s).
 * Progress reflects real stages (script, AI request, validation, scene build).
 */
async function runDirector({ auto = false } = {}) {
  if (S.directing) return;
  stopPlayback();
  flushSave();
  const p = S.project;
  const statusEl = () => S?.root.querySelector('#stDirectStatus');
  const progress = (k, m) => {
    if (!S) return;
    S.directing = { k, m };
    const el = statusEl();
    if (el) el.textContent = m;
    const bar = S.root.querySelector('#stDirectBar');
    if (bar) bar.style.width = `${Math.round(k * 100)}%`;
    const hud = S.root.querySelector('#stGenHud');
    if (hud) {
      hud.hidden = false;
      hud.querySelector('b').textContent = `${m} ${Math.round(k * 100)}%`;
      hud.querySelector('i').style.width = `${Math.round(k * 100)}%`;
    }
  };
  const story = String(p.prompt || p.title || '').trim();
  if (!story) return S.ui.toast('Write a story or a title first');
  const cast = store.listCharacters().filter((c) => p.cast.some((x) => x.characterId === c.id));
  if (!cast.length) return S.ui.toast('Pick at least one cast member');
  if (!DURATIONS.includes(p.targetDuration)) p.targetDuration = DEFAULT_DURATION;
  const target = p.targetDuration;
  const world = store.getWorld(p.worldId) || store.listWorlds()[0];
  const choice = S.root.querySelector('#stDirector')?.value || 'auto';
  const provider = choice === 'local' ? 'simulated' : resolveProvider(choice === 'auto' ? 'auto' : choice);
  const firstName = (c) => (c?.name || '').split(' ')[0];
  const base = { id: p.id, storyId: p.storyId, prompt: p.prompt, style: p.style, cast: p.cast, category: p.category, status: p.status, targetDuration: target, format: p.format, fps: p.fps, music: p.music, musicVol: p.musicVol, voiceVol: p.voiceVol, sfxVol: p.sfxVol, narratorVoice: p.narratorVoice, voiceSpeed: p.voiceSpeed, captions: p.captions, createdAt: p.createdAt };
  let raw = null;
  let issues = [];
  let director = 'Local director';
  try {
    progress(0.05, `Generating ${SCENE_COUNT} scenes…`);
    const script = buildScript({ title: p.title, story: p.prompt, target, hero: firstName(cast[0]), friend: firstName(cast[1]) || 'Nova' });
    progress(0.15, `Script ready: ${script.words} words for ${fmtClock(target)}`);
    if (provider !== 'simulated') {
      const prompt = aiDirectorPrompt({ title: p.title, story, style: p.style, cast, world, sceneCount: SCENE_COUNT, target, script });
      for (let attempt = 1; attempt <= 2 && !raw; attempt++) {
        progress(0.2 + (attempt - 1) * 0.3, `Asking ${provider} for ${SCENE_COUNT} scenes (attempt ${attempt})…`);
        try {
          const { json } = await generateStructuredJson({ provider, system: prompt.system, user: attempt === 1 ? prompt.user : prompt.user + `\n\nYour previous answer was invalid: ${issues.slice(0, 8).join(' | ')}. Return corrected JSON only.` });
          if (!S) return;
          progress(0.55 + (attempt - 1) * 0.2, 'Validating AI scene JSON…');
          const candidate = anchorToWorld(JSON.parse(JSON.stringify(json)), world);
          if ((candidate.scenes || []).length !== SCENE_COUNT) {
            issues = [`Returned ${(candidate.scenes || []).length} scenes; exactly ${SCENE_COUNT} are required.`];
            continue;
          }
          candidate.scenes.forEach((s, i) => {
            if (s.narration?.text) s.narration.text = trimWords(s.narration.text, sceneWordBudget(target, i) + 6);
            else if (typeof s.narration === 'string') s.narration = { text: trimWords(s.narration, sceneWordBudget(target, i) + 6) };
          });
          const v = validateProject({ ...candidate, ...base, worldId: world.id, title: json.title || p.title }, ctxForValidation());
          issues = v.issues;
          const emptyScenes = v.project.scenes.filter((s) => !s.characters.length).length;
          const words = projectWords(v.project);
          const range = wordRange(target);
          if (emptyScenes > SCENE_COUNT / 2) {
            issues.unshift(`${emptyScenes}/${SCENE_COUNT} scenes had no valid characters.`);
            continue;
          }
          if (words < range.min || words > range.max) {
            issues.unshift(`Narration has ${words} words; it must be ${range.min}-${range.max}.`);
            continue;
          }
          raw = v.project;
          director = `${provider} (validated${issues.length ? `, ${issues.length} repairs` : ''})`;
        } catch (error) {
          issues = [error.message];
          status(`AI director: ${error.message}`, 'bad');
        }
      }
      if (!raw) progress(0.75, `AI failed (${issues[0] || 'invalid output'}). Using the local director instead.`);
    }
    if (!raw) {
      progress(0.8, `Building ${SCENE_COUNT} scenes with the local director…`);
      const local = localDirector({ title: p.title, story, style: p.style, cast, world, lines: script.beats.map((b) => b.text) });
      anchorToWorld(local, world);
      const v = validateProject({ ...local, ...base, worldId: world.id, title: p.title }, ctxForValidation());
      raw = v.project;
      issues = provider !== 'simulated' ? [...issues, ...v.issues] : v.issues;
      if (provider !== 'simulated') director = 'Local director (AI fallback)';
    }
    const problem = durationProblem(raw);
    if (problem || raw.scenes.length !== SCENE_COUNT) throw new Error(problem || `Generated ${raw.scenes.length} scenes instead of ${SCENE_COUNT}.`);
    progress(0.95, 'Placing scenes in the 3D world…');
    raw.fromDraftAt = p.fromDraftAt;
    S.project = raw;
    S.issues = issues;
    S.director = director;
    S.clips = {};
    S.envelopes = {};
    S.sceneIndex = 0;
    S.sel = null;
    store.saveProject(S.project);
    syncEngine();
    seek(0);
    S.root.querySelector('.st-title').value = S.project.title;
    S.directing = null;
    renderAll();
    progress(1, `${SCENE_COUNT} scenes · ${fmtClock(projectDuration(S.project))} · ${projectWords(S.project)} words — directed by ${director}`);
    const hud = S.root.querySelector('#stGenHud');
    if (hud) setTimeout(() => (hud.hidden = true), 2500);
    if (!auto) S.ui.toast(`${SCENE_COUNT} 3D scenes (${fmtClock(projectDuration(S.project))}) directed by ${director}`);
  } catch (error) {
    if (!S) return;
    S.directing = null;
    const el = statusEl();
    if (el) el.textContent = 'Generation failed: ' + error.message;
    const hud = S.root.querySelector('#stGenHud');
    if (hud) hud.hidden = true;
    status('Generation failed: ' + error.message, 'bad');
    S.ui.toast('Generation failed: ' + error.message);
  }
}

async function runVoices(regenerate) {
  stopPlayback();
  const el = S.root.querySelector('#stVoiceStatus');
  const say = (m) => el && (el.textContent = m);
  const mode = await voiceMode();
  if (mode === 'none') {
    say('No ElevenLabs key. Put ELEVENLABS_API_KEY in .env.local (then restart npm run dev), or save a key in Connect AI.');
    return S.ui.toast('ElevenLabs is not configured');
  }
  try {
    const res = await prepareVoices(S.project, store.listCharacters(), { regenerate, onProgress: (k, m) => say(`${m} (${Math.round(k * 100)}%)`) });
    S.clips = res.clips;
    S.envelopes = res.envelopes;
    // Real clip lengths may be longer than estimates: re-validate to fit scenes.
    const v = validateProject(S.project, ctxForValidation());
    v.project.fromDraftAt = S.project.fromDraftAt;
    S.project = v.project;
    store.saveProject(S.project);
    syncEngine();
    renderAll();
    const msg = `${Object.keys(res.clips).length}/${res.total} voice clips ready (${res.generated} new, via ${mode === 'server' ? 'server key' : 'browser key'}).`;
    say(res.failed.length ? `${msg} Failed: ${res.failed[0].message}` : msg);
    if (res.failed.length) status(`ElevenLabs: ${res.failed[0].message}`, 'bad');
    else S.ui.toast(msg);
  } catch (error) {
    say(error.message);
    status(error.message, 'bad');
  }
}

/** Load already-generated clips from the cache without calling the API. */
async function loadCachedVoices() {
  const evs = audioEvents(S.project).filter((e) => e.type === 'voice' && e.line.clip);
  if (!evs.length) return;
  const ctx = new OfflineAudioContext(1, 1, 48000);
  const { media } = store;
  const { envelope } = await import('./soundtrack.js');
  for (const ev of evs) {
    if (!S) return; // studio closed while loading
    try {
      const blob = await media.getAudio(ev.line.clip);
      if (!blob) continue;
      const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
      if (!S) return;
      S.clips[ev.key] = buf;
      S.envelopes[ev.key] = { ...envelope(buf), duration: buf.duration };
    } catch (error) {
      status('Cached voice clip unreadable: ' + error.message, 'bad');
    }
  }
}

// ------------------------------------------------------------------ export dialog

async function openExport() {
  stopPlayback();
  flushSave();
  const p = S.project;
  const problem = durationProblem(p);
  if (problem) {
    status(problem, 'bad');
    S.ui.toast(problem);
    return;
  }
  const f = FORMATS[p.format];
  const h = await serverHealth(true);
  const wc = await webcodecsSupport(f.w, f.h, p.fps);
  const vevents = audioEvents(p).filter((e) => e.type === 'voice');
  const haveClips = vevents.filter((e) => S.clips[e.key]).length;
  const total = projectDuration(p);
  S.ui.openModal(`
    <div class="modal-head"><div><h2>Export MP4</h2><p class="fine">Every frame is rendered by the 3D engine with the director camera.</p></div><button class="icon-btn" data-x="close">✕</button></div>
    <div class="exp-grid">
      <div>
        <label class="field"><span>Size</span><select id="expFormat">${opt(Object.keys(FORMATS), p.format, (k) => FORMATS[k].label)}</select></label>
        <div class="field-pair"><label class="field"><span>FPS</span><select id="expFps">${opt([24, 30, 60], p.fps)}</select></label>
        <label class="field"><span>Encoder</span><select id="expBackend">
          <option value="ffmpeg" ${h.ffmpeg ? '' : 'disabled'}>FFmpeg · H.264 + AAC ${h.ffmpeg ? '' : '(not running)'}</option>
          <option value="webcodecs" ${wc ? '' : 'disabled'} ${!h.ffmpeg && wc ? 'selected' : ''}>Browser WebCodecs ${wc ? '' : '(unsupported)'}</option>
        </select></label></div>
        <ul class="exp-check">
          <li class="ok">${p.scenes.length} scenes · ${total.toFixed(1)}s · ${Math.ceil(total * p.fps)} frames</li>
          <li class="${vevents.length && haveClips < vevents.length ? 'warn' : 'ok'}">${vevents.length ? `${haveClips}/${vevents.length} voice lines have ElevenLabs audio${haveClips < vevents.length ? ' — lines without a clip will be silent in the MP4 (browser speech cannot be recorded)' : ''}` : 'No dialogue or narration'}</li>
          <li class="ok">Music: ${esc(p.music)} · SFX: ${p.scenes.reduce((n, s) => n + s.sfx.length, 0)} cues</li>
          <li class="${h.ffmpeg || wc ? 'ok' : 'bad'}">${h.ffmpeg ? esc(h.ffmpegVersion) : wc ? 'WebCodecs H.264 available' : 'No encoder available'}</li>
        </ul>
        ${vevents.length && haveClips < vevents.length ? `<button class="btn small ghost" data-x="voices">🎙 Generate missing voices first</button>` : ''}
        <div class="row"><button class="btn ghost small" data-x="srt">⬇ Subtitles (.srt)</button></div>
        <div class="row"><button class="btn" data-x="start" ${h.ffmpeg || wc ? '' : 'disabled'}>Render MP4</button><button class="btn ghost" data-x="cancel" hidden>Cancel</button></div>
        <div class="progress-track"><div id="expBar"></div></div>
        <p class="fine" id="expMsg">Ready.</p>
      </div>
      <div class="exp-out" id="expOut"><p class="fine">The finished video appears here, is saved to My Videos${h.ffmpeg ? ' and to the project’s renders/ folder' : ''}.</p></div>
    </div>`, 'wide');
  const modal = document.getElementById('modal');
  modal.onclick = async (e) => {
    const x = e.target.closest('[data-x]')?.dataset.x;
    if (x === 'close' || e.target.classList.contains('modal-backdrop')) {
      S?.exportCtl?.abort();
      S.ui.closeModal();
    } else if (x === 'voices') {
      S.ui.closeModal();
      await runVoices(false);
      openExport();
    } else if (x === 'cancel') S.exportCtl?.abort();
    else if (x === 'start') runExport(modal);
    else if (x === 'srt') downloadSrt();
  };
}

async function runExport(modal) {
  const p = S.project;
  const problem = durationProblem(p);
  if (problem) {
    modal.querySelector('#expMsg').textContent = problem;
    return;
  }
  const fmtKey = modal.querySelector('#expFormat').value;
  const fps = Number(modal.querySelector('#expFps').value);
  const backend = modal.querySelector('#expBackend').value;
  const { w, h } = FORMATS[fmtKey];
  const bar = modal.querySelector('#expBar');
  const msg = modal.querySelector('#expMsg');
  const out = modal.querySelector('#expOut');
  modal.querySelector('[data-x="start"]').disabled = true;
  modal.querySelector('[data-x="cancel"]').hidden = false;
  S.exportCtl = new AbortController();
  const wasView = S.view;
  try {
    const res = await exportMp4({
      engine: S.engine, project: p, width: w, height: h, fps, clips: S.clips, names: names(), prefer: backend, signal: S.exportCtl.signal,
      onProgress: ({ k, message }) => {
        bar.style.width = `${(k * 100).toFixed(1)}%`;
        msg.textContent = message;
      },
    });
    // Thumbnail from a real rendered frame (scene 1, 40%).
    const tcan = document.createElement('canvas');
    tcan.width = w > h ? 480 : 270;
    tcan.height = Math.round(tcan.width * (h / w));
    S.engine.renderExportFrame(Math.min(projectDuration(p) * 0.15, 2.5), w, h);
    tcan.getContext('2d').drawImage(S.engine.canvas, 0, 0, tcan.width, tcan.height);
    S.engine.endExport();
    const thumb = tcan.toDataURL('image/jpeg', 0.8);
    const videoId = await store.addToLibrary({ project: p, blob: res.blob, thumb, width: w, height: h, serverUrl: res.serverUrl, warnings: res.warnings });
    const url = URL.createObjectURL(res.blob);
    out.innerHTML = `
      <video src="${url}" controls playsinline class="exp-video"></video>
      <p class="fine">${esc(res.backend === 'ffmpeg' ? res.probe?.summary || '' : `H.264 ${w}x${h} @ ${fps}fps (WebCodecs)`)} · ${(res.blob.size / 1048576).toFixed(2)} MB · verified ${res.check.duration?.toFixed?.(2)}s${res.check.viaProbe ? ' (FFprobe)' : ''}</p>
      ${res.serverPath ? `<p class="fine">Saved to <code>${esc(res.serverPath)}</code></p>` : ''}
      ${res.warnings.map((x) => `<p class="fine warn">⚠ ${esc(x)}</p>`).join('')}
      <div class="row wrap"><a class="btn small" href="${url}" download="${esc(p.title.replace(/\W+/g, '-'))}.mp4">Download MP4</a>
      <button class="btn small ghost" data-x2="videos">Open My Videos</button><button class="btn small ghost" data-x2="schedule">Schedule</button></div>`;
    out.onclick = (e) => {
      const a = e.target.closest('[data-x2]')?.dataset.x2;
      if (a === 'videos') {
        S.ui.closeModal();
        S.ui.go('#/videos');
      } else if (a === 'schedule') {
        S.ui.scheduleModal(videoId);
      }
    };
    msg.textContent = `Done in ${res.backend === 'ffmpeg' ? 'FFmpeg' : 'WebCodecs'} — saved to My Videos.`;
    S.ui.toast('MP4 exported and saved to My Videos');
  } catch (error) {
    if (error instanceof ExportCancelled) msg.textContent = 'Export cancelled.';
    else {
      msg.textContent = 'Export failed: ' + error.message;
      msg.classList.add('bad');
      status('Export failed: ' + error.message, 'bad');
    }
    bar.style.width = '0%';
  } finally {
    if (S) {
      S.exportCtl = null;
      const start = modal.querySelector('[data-x="start"]');
      if (start) start.disabled = false;
      const cancel = modal.querySelector('[data-x="cancel"]');
      if (cancel) cancel.hidden = true;
      S.engine.setViewMode(wasView);
    }
  }
}

// ------------------------------------------------------------------ DOM events

function bindUI() {
  const root = S.root;
  root.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    if (el.tagName === 'INPUT' && el.type === 'checkbox' && el.dataset.act !== 'castpick') return;
    const fn = ACTIONS[el.dataset.act];
    if (fn) {
      try {
        fn(el.dataset, el);
      } catch (error) {
        status(error.message, 'bad');
        console.error(error);
      }
    }
  });
  root.addEventListener('input', (e) => {
    const el = e.target;
    if (el.dataset.field && el.tagName !== 'SELECT' && el.type !== 'checkbox') setField(el);
    if (el.dataset.actInput === 'filter') {
      S.explorerFilter = el.value;
      clearTimeout(S.filterT);
      S.filterT = setTimeout(() => {
        renderLeft();
        const f = root.querySelector('.st-filter');
        if (f) {
          f.focus();
          f.setSelectionRange(f.value.length, f.value.length);
        }
      }, 250);
    }
  });
  root.addEventListener('change', (e) => {
    const el = e.target;
    if (el.dataset.field && (el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'color')) {
      setField(el);
      if (el.dataset.structural || el.tagName === 'SELECT') renderInspector();
    } else if (el.dataset.field && el.type === 'number') renderTimeline();
    if (el.dataset.actChange === 'swapactor') {
      const a = selActor();
      const next = el.value;
      if (scene().characters.some((c) => c.characterId === next)) return S.ui.toast('That character is already in the scene');
      scene().dialogue.forEach((l) => l.characterId === a.characterId && (l.characterId = next));
      a.characterId = next;
      if (!S.project.cast.some((c) => c.characterId === next)) S.project.cast.push({ characterId: next, role: 'cast', voiceId: '' });
      S.sel = { type: 'actor', id: next };
      touch(true);
      renderAll();
    }
  });

  // Timeline: scrub + drag blocks to retime.
  root.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('[data-drag]');
    if (!el || !root.querySelector('#stTimeline').contains(el)) return;
    e.preventDefault();
    const kind = el.dataset.drag;
    const scroll = root.querySelector('#tlScroll');
    const x0 = e.clientX;
    const timeAt = (cx) => (cx - scroll.getBoundingClientRect().left + scroll.scrollLeft - 96) / S.pxPerSec;
    if (kind === 'scrub') {
      stopPlayback();
      seek(timeAt(e.clientX));
    }
    const s = kind !== 'scrub' && kind !== 'scenedur' ? S.project.scenes[Number(el.dataset.s)] : null;
    let item = null;
    if (kind === 'action') item = s.characters.find((c) => c.characterId === el.dataset.c)?.actions[Number(el.dataset.i)];
    if (kind === 'line') item = s.dialogue[Number(el.dataset.i)];
    if (kind === 'narr') item = s.narration;
    if (kind === 'sfx') item = s.sfx[Number(el.dataset.i)];
    const key = kind === 'sfx' ? 'at' : 'start';
    const orig = item ? item[key] : kind === 'scenedur' ? S.project.scenes[Number(el.dataset.i)].duration : 0;
    let moved = false;
    const move = (ev) => {
      const dt = (ev.clientX - x0) / S.pxPerSec;
      if (Math.abs(ev.clientX - x0) > 3) moved = true;
      if (kind === 'scrub') seek(timeAt(ev.clientX));
      else if (kind === 'scenedur') {
        S.project.scenes[Number(el.dataset.i)].duration = +Math.max(1, orig + dt).toFixed(2);
        el.parentElement.style.width = `${S.project.scenes[Number(el.dataset.i)].duration * S.pxPerSec - 2}px`;
      } else if (item) {
        item[key] = +Math.max(0, Math.min(s.duration - 0.2, orig + dt)).toFixed(2);
        el.style.left = `${(sceneStart(S.project, Number(el.dataset.s)) + item[key]) * S.pxPerSec}px`;
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (kind === 'scrub') return;
      if (moved) {
        touch(true);
        renderInspector();
      } else if (kind === 'action') {
        S.sceneIndex = Number(el.dataset.s);
        seek(sceneStart(S.project, S.sceneIndex) + item.start + 0.01);
        setTimeout(() => S && selectThing({ type: 'actor', id: el.dataset.c }), 20);
      } else if (s) {
        seek(sceneStart(S.project, Number(el.dataset.s)) + (item?.[key] || 0) + 0.01);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });

  // Drag props from the palette onto the viewport.
  root.addEventListener('dragstart', (e) => {
    const k = e.target.closest?.('[data-kind]')?.dataset.kind;
    if (k) e.dataTransfer.setData('text/x-prop', k);
  });
  const vp = root.querySelector('#stViewport');
  vp.addEventListener('dragover', (e) => e.preventDefault());
  vp.addEventListener('drop', (e) => {
    e.preventDefault();
    const kind = e.dataTransfer.getData('text/x-prop');
    if (!kind) return;
    const E = S.engine;
    const rect = E.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, S.view === 'edit' ? E.editorCamera : E.directorCamera);
    const hit = new THREE.Vector3();
    if (!ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit)) return;
    ACTIONS.addprop({ kind }, null, [hit.x, hit.z]);
  });

  S.onKey = (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName) || document.body.classList.contains('modal-open')) return;
    const map = { q: 'select', w: 'translate', e: 'rotate', r: 'scale' };
    if (map[e.key]) ACTIONS.tool({ v: map[e.key] });
    if (e.key === 'f' && S.engine.selected) S.engine.frameObject(S.engine.selected);
    if (e.key === 'Delete' && S.sel) ({ prop: ACTIONS.delprop, wobj: ACTIONS.delwobj, actor: ACTIONS.removeactor })[S.sel.type]?.();
  };
  window.addEventListener('keydown', S.onKey);
  loadCachedVoices().then(() => S && renderLeft());
}

/** One SRT entry per scene (narration or dialogue), spanning the whole scene. */
function downloadSrt() {
  const p = S.project;
  const ts = (t) => {
    const ms = Math.round(t * 1000);
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
  };
  let t = 0;
  const srt = p.scenes.map((s, i) => {
    const text = s.narration?.text || s.dialogue.map((d) => d.text).join(' ') || s.caption || '';
    const row = `${i + 1}\n${ts(t)} --> ${ts(t + s.duration)}\n${text}\n`;
    t += s.duration;
    return row;
  }).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([srt], { type: 'text/plain' }));
  a.download = (p.title || 'video').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') + '.srt';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

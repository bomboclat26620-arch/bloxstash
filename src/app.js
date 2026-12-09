import {
  TITLES, HOOKS, NICHES, STYLES, PLATFORMS, DURATIONS, QUALITIES, SHAPES, VOICES,
  MUSIC_STYLES, SFX_LIST, EMOTIONS, HAIR_STYLES, HAIR_COLORS, EYE_COLORS,
  HOODIE_COLORS, PANTS_COLORS, ACCESSORIES, PALETTE, WORLDS, CHARACTER_LIBRARY,
  poster, cleanCaption, worldForPrompt, scenesForPrompt, generateFeed, generateRadar,
} from './data.js';
import { music, playSfx, voice } from './audio.js';
import {
  PROVIDERS, getKeys, saveKey, deleteKey, maskKey, getStatuses, saveStatuses,
  testProvider, generateScript, generateElevenLabsSpeech,
} from './ai.js';
// The old in-browser 3D studio (studio/studio.js) no longer makes videos: every video goes through the Roblox
// Reels engine (Create -> worker). Only its character editor is still used by the Characters page.
import { createPage, mountCreate, unmountCreate } from './reels/create.js';
import { connectAIPage, mountConnect, unmountConnect } from './reels/connect.js';
import { charactersEnginePage, mountCharacters, unmountCharacters } from './reels/characters.js';
import { mountMembers } from './cloud/members.js';
import { signOut } from './cloud/gate.js';
import { openCharacterEditor, closeCharacterEditor } from './studio/character-editor.js';
import { media, listWorlds } from './studio/store.js';
import { WORLD_LABELS } from './engine/worlds.js';
import { reelsPage, mountReels, unmountReels } from './reels/reels.js';
import { skillsPage, mountSkills, unmountSkills } from './reels/skills.js';
import { downloadPage, mountDownload, unmountDownload } from './reels/download.js';
import { autoPostPage, mountAutoPost, unmountAutoPost, decorateSchedule } from './reels/autopost.js';
import { mountReelVideos } from './reels/thumb.js';
import { radarPage2, mountRadar, unmountRadar } from './reels/radar.js';
import { schedulePage2, mountSchedule, unmountSchedule } from './reels/schedule.js';
import { mountHomeFeed } from './reels/home.js';
import { remakePage2, mountRemake, unmountRemake } from './reels/remake.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function safeParse(raw, fallback) {
  try {
    const value = JSON.parse(raw);
    return value === null || value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}
function read(key, fallback) {
  try {
    return safeParse(localStorage.getItem(key), fallback);
  } catch {
    return fallback;
  }
}
function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
function ensure(key, factory) {
  const current = read(key, null);
  if (Array.isArray(current)) return current;
  const seeded = factory();
  write(key, seeded);
  return seeded;
}
function uid(prefix = 'id') {
  return prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}
function fmtViews(n) {
  const value = Number(n) || 0;
  if (value >= 1000000) return (value / 1000000).toFixed(1).replace('.', ',') + ' jt';
  if (value >= 1000) return Math.round(value / 1000) + ' rb';
  return String(value);
}
function fmtDate(ts) {
  try {
    return new Date(ts).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
  } catch {
    return '';
  }
}
function downloadFile(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

const NAV = [
  ['#/home', 'Home', '⌂'],
  ['#/radar', 'Radar', '◈'],
  ['#/feed', 'Feed', '▤'],
  ['#/create', 'Create', '＋'],
  ['#/reels', 'Video Maker', '▣'],
  ['#/remake', 'Remake', '↻'],
  ['#/videos', 'My Videos', '▶'],
  ['#/download', 'Download', '⤓'],
  ['#/autopost', 'Auto Post', '➚'],
  ['#/characters', 'Characters', '☺'],
  ['#/worlds', 'Worlds', '⬡'],
  ['#/schedule', 'Schedule', '▦'],
  ['#/skills', 'Skills', '✦'],
  ['#/connect', 'Connect AI', '⌁'],
  ['#/settings', 'Settings', '⚙'],
];

let booted = false;
let toastTimer = 0;

const SIGNATURE = {
  id: 'signature', name: 'Milo Block', gender: 'Male', style: 'Hero',
  skin: '#FFD700', hairStyle: 'Flat', hairColor: '#111111', shirt: '#2E6B7A',
  hoodie: '#2E6B7A', pants: '#1E3A8A', accessory: [], emotion: 'Tired',
  height: 3.2, builtIn: true,
};

const state = {
  page: 'home',
  search: '',
  mode: '3d',
  create: null,
  player: null,
};

function toast(message) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = String(message || '');
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

function openModal(html, extraClass = '') {
  const modal = $('#modal');
  modal.innerHTML = `<div class="modal-backdrop" onclick="BV.closeModal()"></div><div class="modal-panel ${extraClass}">${html}</div>`;
  modal.classList.add('open');
  document.body.classList.add('modal-open');
}
function closeModal() {
  const modal = $('#modal');
  if (!modal) return;
  modal.classList.remove('open');
  modal.innerHTML = '';
  document.body.classList.remove('modal-open');
  closeCharacterEditor();
}

function activeCreate() {
  if (!state.create) {
    const saved = read('createDraft', {});
    const base = {
      title: 'POV: I GOT SENT TO THE BACKROOMS',
      prompt: 'POV: I GOT SENT TO THE BACKROOMS',
      style: 'Horror',
      duration: 60,
      world: 'Backrooms',
      characterId: 'signature',
      voice: 'calm-male',
      music: 'Suspense',
      sfx: 'Auto',
      ai: 'auto',
      voiceProvider: 'browser',
      musicProvider: 'web',
      shape: 'Portrait 9:16',
      quality: '720p',
      rate: 0.95,
      pitch: 0.9,
      musicVol: 20,
      captionPreset: 'seermaster',
      captionColor: '#FFFFFF',
      captionHighlight: '#FFD23F',
      captionPosition: 'bottom',
      captionSize: 36,
      mutedVoice: false,
      mutedMusic: false,
      mode: state.mode,
    };
    const merged = { ...base, ...(saved && typeof saved === 'object' ? saved : {}) };
    merged.photos = [];
    merged.scenes = Array.isArray(saved.scenes) && saved.scenes.length >= 4 ? saved.scenes : scenesForPrompt(merged.prompt, merged.style, merged.duration);
    merged.mode = state.mode;
    state.create = merged;
  }
  return state.create;
}
function saveDraft() {
  const c = activeCreate();
  write('createDraft', { ...c, photos: [] });
}

function createCharacterId() {
  const c = activeCreate();
  if (c.characterId === 'random') {
    if (!c.randomCharacter) {
      c.randomCharacter = CHARACTER_LIBRARY[Math.floor(Math.random() * CHARACTER_LIBRARY.length)];
    }
    return c.randomCharacter;
  }
  if (c.characterId === 'custom') {
    const custom = read('myCharacters', [])[0];
    if (custom) return custom;
  }
  return allCharacters().find((item) => item.id === c.characterId) || SIGNATURE;
}

function allCharacters() {
  return [SIGNATURE, ...CHARACTER_LIBRARY.filter((c) => c.id !== 'char-1'), ...read('myCharacters', [])];
}
function allWorlds() {
  return [...WORLDS, ...read('myWorlds', [])];
}
function worldByName(name) {
  return allWorlds().find((w) => w.name === name) || WORLDS[0];
}

const CAPTION_STOPWORDS = new Set(['I', 'A', 'AN', 'THE', 'TO', 'OF', 'IN', 'ON', 'AT', 'IT', 'IS', 'MY', 'WE', 'YOU', 'HE', 'SHE', 'AND', 'BUT', 'SO', 'AS', 'BY']);

function captionWord(scene) {
  const highlight = String(scene?.highlight || '').replace(/[^A-Za-z0-9' ]/g, '').trim();
  const upper = highlight.toUpperCase();
  if (highlight && upper.length > 2 && !CAPTION_STOPWORDS.has(upper)) return upper;
  const text = String(scene?.caption || '')
    .replace(/^(pov\s*:\s*)+/i, '')
    .replace(/[^A-Za-z0-9' ]/g, ' ')
    .trim();
  const words = text.split(/\s+/).filter(Boolean);
  return (words[words.length - 1] || '').toUpperCase();
}


// ------------------------------------------------------------------ shell
function mountShell() {
  const app = $('#app');
  app.innerHTML = `
    <aside id="sidebar">
      <a class="brand" href="#/home">
        <span class="brand-mark">BV</span>
        <span><strong>BlockViral</strong><small>3D STUDIO</small></span>
      </a>
      <button class="btn new-video" onclick="BV.go('#/create')">+ New Video</button>
      <nav id="sidenav">
        ${NAV.map(([href, label, icon]) => `<a href="${href}" data-route="${href.slice(2)}"><span>${icon}</span>${label}</a>`).join('')}
      </nav>
      <div class="sidebar-foot">
        <span class="unlimited">Unlimited ∞</span>
        <p>Everything free. Data stays in your browser.</p>
      </div>
    </aside>
    <main id="main">
      <header id="topbar">
        <div class="top-title"><h1 id="pageTitle">Home</h1><p id="pageSub">Blocky 3D shorts, made locally.</p></div>
        <div class="top-actions">
          <input id="globalSearch" type="search" placeholder="Search videos, ideas, characters…" value="${esc(state.search)}" oninput="BV.search(this.value)" />
          <span class="pill mode-pill">3D Mode</span>
          <button class="btn ghost" onclick="BV.go('#/connect')">Connect AI</button>
          <span class="avatar">BV</span>
        </div>
      </header>
      <div id="page"></div>
    </main>`;
}

function updateChrome() {
  const route = '#' + location.hash.replace(/^#/, '');
  $$('#sidenav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === (route === '#' ? '#/home' : route)));
  const titles = {
    home: ['Home', 'Blocky 3D shorts, made locally.'],
    radar: ['Radar', 'Find the next hook before it peaks.'],
    feed: ['Feed', 'Original blocky story ideas and references.'],
    create: ['Create', 'Your idea becomes a 50-60 s Roblox 3D story video (Roblox Reels engine).'],
    download: ['Download', 'Finished Roblox Reels videos, verified and ready to download.'],
    autopost: ['Auto Post', 'Publish to Instagram, TikTok and YouTube with the official APIs.'],
    reels: ['Video Maker', 'Roblox-style 3D story reels: three.js in Remotion, Kokoro voice, word-synced captions, QA (Roblox Reels skill).'],
    skills: ['Skills', 'Claude Code skills installed in this project.'],
    remake: ['Remake', 'Cut a clip down and rebuild it.'],
    videos: ['My Videos', 'Recorded and generated videos on this device.'],
    characters: ['Characters', 'Your Roblox story characters: the library every video uses.'],
    worlds: ['Worlds', 'Bright toy sets for every story.'],
    schedule: ['Schedule', 'Your content calendar: 30 days at a glance.'],
    connect: ['Connect AI', 'Your AI keys, kept encrypted by the local worker and tested for real.'],
    settings: ['Settings', 'Device, storage and AI preferences.'],
  };
  const [title, sub] = titles[state.page] || titles.home;
  const t = $('#pageTitle');
  const s = $('#pageSub');
  if (t) t.textContent = title;
  if (s) s.textContent = sub;
}

function render() {
  let hash = location.hash || '#/home';
  if (!hash || hash === '#' || hash === '#/' || hash === '#/view') {
    history.replaceState(null, '', '#/home');
    hash = '#/home';
  }
  const page = hash.replace(/^#\/?/, '').split('?')[0] || 'home';
  state.page = page;
  updateChrome();
  const pageEl = $('#page');
  if (!pageEl) return;
  try {
    unmountCreate();
    unmountConnect();
    unmountCharacters();
    unmountReels();
    unmountDownload();
    unmountAutoPost();
    unmountSkills();
    unmountRadar(); unmountSchedule(); unmountRemake();
    document.body.classList.toggle('reels-mode', page === 'reels');
    closeModal();
    document.body.classList.remove('studio-mode');
    const pages = {
      home: homePage, radar: radarPage2, feed: feedPage, create: createPage,
      remake: remakePage2, videos: videosPage, characters: charactersEnginePage,
      worlds: worldsPage, schedule: schedulePage2, skills: skillsPage, reels: reelsPage, download: downloadPage, autopost: autoPostPage, connect: connectAIPage, settings: settingsPage,
    };
    pageEl.innerHTML = (pages[page] || homePage)();
    if (page === 'create') { const c = activeCreate(); const fresh = c.sendTo3D && Date.now() - c.sendTo3D < 600000; mountCreate($('#crRoot'), appUI(), fresh ? { title: c.title, prompt: c.prompt, source: c.source || 'another page' } : {}); if (fresh) { c.sendTo3D = 0; saveDraft(); } }
    if (page === 'remake') mountRemake($('#rmRoot'), appUI());
    if (page === 'radar') mountRadar($('#rdRoot'), appUI());
    if (page === 'schedule') mountSchedule($('#scRoot'), appUI());
    if (page === 'home') mountHomeFeed($('#homeFeed'), appUI());
    if (page === 'skills') mountSkills($('#skRoot'), appUI());
    if (page === 'connect') mountConnect($('#caRoot'), appUI());
    if (page === 'characters') mountCharacters($('#chRoot'), appUI());
    if (page === 'settings' && window.BX_CLOUD) mountMembers($('#membersRoot'), appUI());
    if (page === 'reels') mountReels($('#vmRoot'), appUI());
    if (page === 'download') mountDownload($('#dlRoot'), appUI());
    if (page === 'videos') mountReelVideos($('#mvReels'), appUI());
    if (page === 'autopost') mountAutoPost($('#apRoot'), appUI());

  } catch (error) {
    pageEl.innerHTML = `<div class="card error-card"><h2>Something went wrong</h2><p>${esc(error?.message || 'Unknown error')}</p><button class="btn" onclick="BV.go('#/home')">Back to Home</button></div>`;
  }
}

function go(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

function search(value) {
  state.search = String(value || '').toLowerCase();
  if (['home', 'feed', 'radar', 'characters', 'videos'].includes(state.page)) render();
}

// ------------------------------------------------------------------ cards
function captionHTML(text, highlight) {
  const key = String(highlight || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return String(text || '')
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      const plain = word.toLowerCase().replace(/[^a-z0-9]/g, '');
      return key && plain === key ? `<b>${esc(word)}</b>` : esc(word);
    })
    .join(' ');
}

function feedCard(item) {
  return `<article class="v-card" onclick="BV.feedDetail('${item.id}')">
    <div class="v-thumb">
      <img src="${item.imageUrl}" alt="${esc(item.title)}" loading="lazy" />
      <span class="badge ${item.score >= 85 ? 'viral' : item.score >= 70 ? 'rising' : ''}">${item.score >= 85 ? 'VIRAL' : item.score >= 70 ? 'RISING' : 'NEW'}</span>
      <span class="v-views">▶ ${fmtViews(item.views)}</span>
      <div class="thumb-caption">${captionHTML(item.captionInVideo || item.caption || '', item.highlight)}</div>
    </div>
    <div class="v-body"><h4>${esc(item.title)}</h4><p>${esc(item.niche)} · ${item.duration}s</p></div>
  </article>`;
}

function radarCard(item) {
  return `<article class="card radar-card">
    <div class="radar-top"><span class="badge rising">${esc(item.niche)}</span><span class="score">${item.score}</span></div>
    <h3>${esc(item.title)}</h3>
    <p class="hook">“${esc(item.hook)}”</p>
    <div class="spark">${(item.spark || []).map((v) => `<i style="height:${Math.max(8, v * 0.5)}px"></i>`).join('')}</div>
    <div class="mini-stats"><span>+${item.spike}% spike</span><span>${fmtViews(item.views)} views</span><span>${item.hookRate}% hook</span></div>
    <p class="fine">${esc((item.script || []).slice(0, 2).join(' / '))}</p>
    <div class="row wrap">
      <button class="btn small" onclick="BV.radarToCreate('${item.id}')">Send to Video Maker</button>
      <button class="btn tiny ghost" onclick="BV.radarCopy('${item.id}')">Copy Hook</button>
      <button class="btn tiny ghost" onclick="BV.radarSave('${item.id}')">Save</button>
      <button class="btn tiny danger" onclick="BV.radarDismiss('${item.id}')">Dismiss</button>
    </div>
  </article>`;
}

// ------------------------------------------------------------------ pages
function homePage() {
  const videos = read('myVideos', []);

  return `
  <section class="hero">
    <div>
      <span class="eyebrow">ORIGINAL BLOCKY STORIES · 100% FRONTEND</span>
      <h2>Make people stop scrolling.</h2>
      <p>Sharp box characters, bright toy worlds, AI scripts and voice — everything free, unlimited, no server.</p>
      <div class="row wrap">
        <button class="btn big" onclick="BV.go('#/create')">Create a Video</button>
        <button class="btn ghost" onclick="BV.go('#/radar')">Scan Radar</button>
        <span class="pill">Unlimited ∞</span>
      </div>
    </div>
    <div class="hero-art"><img src="${poster('hero', 'I GOT SENT TO THE BACKROOMS', 'BACKROOMS')}" alt="Blocky character in a bright world" /></div>
  </section>
  <div class="stats-grid">
    <div class="stat card"><strong>${videos.length}</strong><span>Videos made</span></div>
    <div class="stat card"><strong id="homeProjects">…</strong><span>Projects</span></div>
    <div class="stat card"><strong>${ensure('feedData', () => generateFeed(18)).length}</strong><span>Feed stories</span></div>
    <div class="stat card"><strong>${allCharacters().length}</strong><span>Characters</span></div>
  </div>
  <div class="home-grid">
    <div class="card radar-alert">
      <span class="eyebrow">RADAR</span>
      <h3>Real viral videos, any period</h3>
      <p>Search YouTube from the last 24 hours to All Time, follow growth over time and send a trend to Video Maker.</p>
      <div class="row wrap">
        <button class="btn small" onclick="BV.go('#/radar')">Open Radar</button>
      </div>
    </div>
    <div class="card quick-card">
      <span class="eyebrow">QUICK ACTIONS</span>
      <div class="quick-grid">
        <button onclick="BV.go('#/create')"><b>＋</b>New Video</button>
        <button onclick="BV.go('#/remake')"><b>↻</b>Remake</button>
        <button onclick="BV.go('#/feed')"><b>▤</b>Browse Feed</button>
        <button onclick="BV.go('#/connect')"><b>⌁</b>Connect AI</button>
      </div>
    </div>
  </div>
  <div class="section-head"><h3>Trending in your feed</h3><a href="#/videos">See all →</a></div>
  <div id="homeFeed" class="video-grid"><div class="card">Loading your videos…</div></div>`;
}

function radarPage() {
  const ideas = read('radarIdeas', []);
  const saved = read('radarSaved', []);
  return `
  <div class="card toolbar">
    <select id="radarNiche">${['Any niche', ...NICHES].map((n) => `<option>${n}</option>`).join('')}</select>
    <select id="radarStyle">${STYLES.map((s) => `<option>${s}</option>`).join('')}</select>
    <select id="radarPlatform">${PLATFORMS.map((p) => `<option>${p}</option>`).join('')}</select>
    <select id="radarWindow"><option>7d</option><option>24h</option><option>30d</option></select>
    <button class="btn" onclick="BV.scanRadar()">Scan Radar</button>
    <button class="btn ghost" onclick="BV.surpriseRadar()">Surprise Niche</button>
    <span class="pill">${saved.length} saved</span>
  </div>
  <div id="radarStatus" class="fine"></div>
  <div class="radar-grid">${(ideas.filter((i) => !state.search || (i.title + i.niche + i.hook).toLowerCase().includes(state.search)) ?? []).map(radarCard).join('')}</div>`;
}

function feedPage() {
  const feed = ensure('feedData', () => generateFeed(18)).filter((f) => !state.search || (f.title + f.niche + f.caption).toLowerCase().includes(state.search));
  return `
  <div class="card toolbar">
    <span class="pill">${feed.length} stories</span>
    <span class="fine">Original prompts. Not copied from any channel.</span>
    <button class="btn ghost" onclick="BV.reseedFeed()">Refresh Feed</button>
  </div>
  <div class="video-grid">${(feed ?? []).map(feedCard).join('')}</div>`;
}


function remakePage() {
  const feed = ensure('feedData', () => generateFeed(18));
  return `
  <div class="remake-grid">
    <div class="card">
      <h3>Pick a source</h3>
      <div class="pick-list">${feed.slice(0, 10).map((f) => `<button class="pick-item ${activeCreate().remakeId === f.id ? 'selected' : ''}" onclick="BV.pickRemake('${f.id}')"><img src="${f.imageUrl}" alt="" /><span>${esc(f.title)}</span></button>`).join('')}</div>
      <label class="field"><span>Trim start</span><input id="trimStart" type="range" min="0" max="20" value="2" oninput="BV.trimChanged()" /></label>
      <label class="field"><span>Trim end</span><input id="trimEnd" type="range" min="5" max="25" value="12" oninput="BV.trimChanged()" /></label>
      <p class="fine" id="trimLabel">2s → 12s (10s)</p>
      <label class="field"><span>Your prompt</span><textarea id="remakePrompt" rows="3" placeholder="Change the story, keep the twist…"></textarea></label>
      <button class="btn" onclick="BV.startRemake()">Remake — FREE</button>
      <div class="progress-track"><div id="remakeProgress"></div></div>
      <p class="fine" id="remakeStatus">Nothing is charged. Cancel any time.</p>
    </div>
    <div class="card">
      <h3>How Remake works</h3>
      <ol class="steps">
        <li>Pick one of your feed stories.</li>
        <li>Trim it to 4–25 seconds.</li>
        <li>Add a new prompt, character and look.</li>
        <li>We rebuild the 3D preview and save it to My Videos.</li>
      </ol>
      <div class="callout">Original story, original voice, original score. Nothing is copied.</div>
    </div>
  </div>`;
}

function updateRemakeUI() {
  const start = $('#trimStart');
  const end = $('#trimEnd');
  const label = $('#trimLabel');
  if (start && end && label) label.textContent = `${start.value}s → ${end.value}s (${Math.max(1, end.value - start.value)}s)`;
}

function videosPage() {
  const videos = read('myVideos', []);
  if (!videos.length) {
    return `<div id="mvReels"></div><div class="empty card"><h3>No videos yet</h3><p>Generate a story or record a preview, then save it here.</p><button class="btn" onclick="BV.go('#/create')">Create your first video</button></div>`;
  }
  return `<div id="mvReels"></div><div class="video-grid">${videos.map((v) => `
    <article class="v-card">
      <div class="v-thumb"><img src="${v.imageUrl || poster(v.id, v.title)}" alt="" /><span class="badge ${v.status === 'Done' ? 'rising' : ''}">${esc(v.status)}</span></div>
      <div class="v-body">
        <h4>${esc(v.title)}</h4>
        <p>${v.duration}s · ${esc(v.quality || '720p')} · ${esc(v.shape || 'Portrait')}</p>
        <div class="row wrap">
          <button class="btn tiny" onclick="BV.playVideo('${v.id}')">Play</button>
          <button class="btn tiny ghost" onclick="BV.downloadSaved('${v.id}')">Download</button>
          <button class="btn tiny ghost" onclick="BV.copyCaption('${v.id}')">Copy caption</button>
          <button class="btn tiny ghost" onclick="BV.scheduleVideo('${v.id}')">Schedule</button>
          <button class="btn tiny ghost" onclick="BV.sendToRadar('${v.id}')">Radar</button>
          <button class="btn tiny danger" onclick="BV.deleteVideo('${v.id}')">Delete</button>
        </div>
      </div>
    </article>`).join('')}</div>`;
}

function characterAvatar(character, size = 92) {
  const c = character || {};
  const skin = c.skin || '#FFD700';
  const hairColor = c.hairColor || '#111111';
  const shirt = c.shirt || c.hoodie || '#2E6B7A';
  return `<div class="avatar-block" style="--skin:${skin};--hair:${hairColor};--shirt:${shirt};--pants:${c.pants || '#1E3A8A'};width:${size}px;height:${size}px">
    <i class="av-hair"></i><i class="av-head"><i class="av-eye l"></i><i class="av-eye r"></i><i class="av-mouth"></i></i>
    <i class="av-body"></i><i class="av-arm l"></i><i class="av-arm r"></i>
  </div>`;
}

function charactersPage() {
  const all = allCharacters().filter((c) => !state.search || c.name.toLowerCase().includes(state.search));
  return `
  <div class="card toolbar">
    <span class="pill">${all.length} characters</span>
    <span class="fine">All original sharp-box designs. No copied characters.</span>
    <button class="btn" onclick="BV.customCharacter()">+ Create Character</button>
  </div>
  <div class="character-grid">${(all ?? []).map((c) => `
    <article class="card character-card">
      ${characterAvatar(c, 96)}
      <h3>${esc(c.name)}</h3>
      <p>${esc(c.style || 'Story')} · ${esc(c.gender || 'Any')}</p>
      <div class="row wrap">
        <button class="btn tiny" onclick="BV.openCharacter('${c.id}')">Live 3D</button>
        <button class="btn tiny ghost" onclick="BV.useCharacter('${c.id}')">Use</button>
      </div>
    </article>`).join('')}</div>`;
}

function worldsPage() {
  const worlds = listWorlds().filter((w) => !state.search || w.name.toLowerCase().includes(state.search));
  return `
  <div class="card toolbar">
    <span class="pill">${worlds.length} 3D worlds</span>
    <span class="fine">Procedural 3D worlds. Edit them in Create → Worlds.</span>
    <button class="btn" onclick="BV.customWorld()">+ Create World</button>
  </div>
  <div class="world-grid">${worlds.map((w) => `
    <article class="world-card" style="--sky:${w.lighting?.time === 'night' ? '#1e2a4a' : '#87CEEB'};--ground:#22C55E;--accent:#FFD700">
      <div class="world-scene"><span>⬡</span><i class="sun"></i><i class="hill"></i><i class="tree"></i></div>
      <div class="world-body"><h3>${esc(w.name)}</h3><p>${esc(WORLD_LABELS[w.type] || w.type)} · ${esc(w.lighting?.time || 'day')} · ${w.objects?.length || 0} objects · ${w.locations?.length || 0} locations</p>
      <button class="btn tiny" onclick="BV.useWorld('${w.id}')">Use World</button></div>
    </article>`).join('')}</div>`;
}

function schedulePage() {
  const entries = read('schedules', []);
  const today = new Date();
  const monday = new Date(today);
  const day = (today.getDay() + 6) % 7;
  monday.setDate(today.getDate() - day);
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    return d;
  });
  return `
  <div class="card toolbar">
    <span class="pill">${entries.length} scheduled</span>
    <span class="fine">Reminders you add here never publish. Auto Post posts (with their platform status) are shown on the same calendar.</span>
    <button class="btn" onclick="BV.scheduleModal()">+ Schedule Video</button>
  </div>
  <div class="week-grid">${days.map((d) => {
    const key = d.toISOString().slice(0, 10);
    const list = entries.filter((e) => e.date === key);
    return `<div class="day-col ${key === today.toISOString().slice(0, 10) ? 'today' : ''}" data-day="${d.toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' })}">
      <div class="day-head"><strong>${d.toLocaleDateString('en-GB', { weekday: 'short' })}</strong><span>${d.getDate()}</span></div>
      ${list.map((e) => `<div class="slot"><b>${esc(e.time)}</b><span>${esc(e.title)}</span><button class="tiny" onclick="BV.removeSchedule('${e.id}')">✕</button></div>`).join('') || '<p class="fine">—</p>'}
    </div>`;
  }).join('')}</div>`;
}

function connectPage() {
  const keys = getKeys();
  const statuses = getStatuses();
  return `
  <div class="callout card">Keys are stored in <b>your browser localStorage</b> and sent directly to the provider you choose. BlockViral has no server, so we never receive them. Leave a key empty to keep using the free simulated AI, browser voice and Web Audio music.</div>
  <div class="provider-grid">${PROVIDERS.map((p) => {
    const status = statuses[p.id];
    const connected = status?.state === 'connected';
    const failed = status?.state === 'failed';
    return `<article class="card provider-card">
      <div class="provider-head">
        <span class="provider-icon">${p.icon}</span>
        <div><h3>${esc(p.name)}</h3><p>${esc(p.does)}</p></div>
        <span class="status ${connected ? 'ok' : failed ? 'bad' : ''}" id="status-${p.id}">${connected ? 'Connected ✅' : failed ? 'Failed ❌' : keys[p.id] ? 'Not tested' : 'Not connected'}</span>
      </div>
      <div class="key-row">
        <input id="key-${p.id}" type="password" autocomplete="off" spellcheck="false" placeholder="${keys[p.id] ? esc(maskKey(keys[p.id])) : esc(p.placeholder)}" />
        <button class="btn small" onclick="BV.saveProvider('${p.id}')">Save</button>
        <button class="btn small ghost" onclick="BV.testProvider('${p.id}')">Test Connection</button>
        <button class="btn small danger" onclick="BV.deleteProvider('${p.id}')">Delete Key</button>
      </div>
      <div class="provider-foot">
        <a href="${p.url}" target="_blank" rel="noopener noreferrer">${esc(p.docs)} →</a>
        <span>${keys[p.id] ? 'Saved: ' + esc(maskKey(keys[p.id])) : 'No key saved'}</span>
      </div>
    </article>`;
  }).join('')}</div>
  <div class="card row wrap">
    <button class="btn ghost" onclick="BV.exportKeys()">Export AI Settings</button>
    <button class="btn ghost" onclick="BV.importKeys()">Import AI Settings</button>
    <button class="btn danger" onclick="BV.clearKeys()">Clear AI Keys</button>
  </div>`;
}

function settingsPage() {
  return `
  <div class="settings-grid">
    <section class="card">
      <h3>Video maker</h3>
      <label class="field"><span>Auto-scan Radar daily at 9AM</span><select><option>On</option><option>Off</option></select></label>
      <div class="row wrap">
        <button class="btn ghost" onclick="BV.resetMaker()">Reset Video Maker</button>
        <button class="btn ghost" onclick="BV.go('#/connect')">Connect AI</button>
        <button class="btn danger" onclick="BV.clearAll()">Clear All Data</button>
      </div>
    </section>
    ${window.BX_CLOUD ? `<section class="card" id="membersRoot"><h3>Members & Access</h3><p class="fine">Loading…</p></section>
    <section class="card"><h3>Your account</h3><p>Signed in as <b>${esc(window.BX_USER?.name || '')}</b> (${esc(window.BX_USER?.email || '')}), role <b>${esc(window.BX_USER?.role || '')}</b>.</p><button class="btn ghost" onclick="BV.signOut()">Sign out</button></section>` : ''}
    <section class="card">
      <h3>Privacy</h3>
      <p>${window.BX_CLOUD ? 'Online: projects, videos and your AI keys are kept on the BloxStash server. Private projects are visible only to you; shared ones to the members of this workspace. Your AI keys are encrypted and never shown to anyone, including the owner.' : 'This PC: projects, videos and AI keys stay on this computer (video worker) and in this browser.'}</p>
      <p class="fine">Phone mode has been removed. The studio now uses the full desktop layout.</p>
    </section>
    <section class="card about">
      <h3>About</h3>
      <p><b>BlockViral 3D v1.0</b> — frontend only. Blocky style inspired by blocky games; not affiliated with Roblox, Seermaster or Gingerbread. All stories, characters, voices and music are original.</p>
    </section>
  </div>`;
}


// ------------------------------------------------------------------ feed / radar actions
function feedDetail(id) {
  const item = ensure('feedData', () => generateFeed(18)).find((f) => f.id === id);
  if (!item) return;
  openModal(`
    <div class="modal-head"><div><h2>${esc(item.title)}</h2><p class="fine">${esc(item.niche)} · ${item.duration}s · ${fmtViews(item.views)} views</p></div><button class="icon-btn" onclick="BV.closeModal()">✕</button></div>
    <div class="detail-grid">
      <img class="detail-img" src="${item.imageUrl}" alt="" />
      <div>
        <p><b>Hook:</b> ${esc(item.hook)}</p>
        <p><b>Caption:</b> ${esc(item.captionInVideo)}</p>
        <p><b>Hashtags:</b> ${esc(item.hashtags)}</p>
        <div class="mini-stats"><span>${item.score} score</span><span>${item.hookRate}% hook</span><span>${item.saturation}% saturation</span></div>
        <h4>8-scene script</h4>
        <ol class="script-list">${(item.script || []).map((line) => `<li>${esc(line)}</li>`).join('')}</ol>
        <div class="row wrap">
          <button class="btn small" onclick="BV.feedToCreate('${item.id}', false)">Create Similar</button>
          <button class="btn small ghost" onclick="BV.feedToCreate('${item.id}', true)">Remake</button>
          <button class="btn small ghost" onclick="BV.copy('${esc(item.hashtags)}')">Copy hashtags</button>
        </div>
      </div>
    </div>`);
}

function radarToCreate(id) {
  const item = read('radarIdeas', []).find((r) => r.id === id);
  if (!item) return;
  const c = activeCreate();
  c.title = item.title;
  c.prompt = item.hook;
  c.style = item.style || 'Horror';
  c.world = worldForPrompt(item.title + ' ' + item.hook);
  c.source = 'Radar';
  c.sendTo3D = Date.now();
  saveDraft();
  go('#/create');
}
function radarCopy(id) {
  const item = read('radarIdeas', []).find((r) => r.id === id);
  if (item) navigator.clipboard?.writeText(item.hook).then(() => toast('Hook copied')).catch(() => toast('Copy failed'));
}
function radarSave(id) {
  const saved = read('radarSaved', []);
  if (!saved.includes(id)) {
    saved.unshift(id);
    write('radarSaved', saved);
    toast('Idea saved');
  }
}
function radarDismiss(id) {
  write('radarIdeas', read('radarIdeas', []).filter((r) => r.id !== id));
  render();
}
function scanRadar() {
  const status = $('#radarStatus');
  if (status) status.textContent = 'Scanning TikTok, Shorts and Reels patterns…';
  setTimeout(() => {
    const niche = $('#radarNiche')?.value === 'Any niche' ? null : $('#radarNiche')?.value;
    const style = $('#radarStyle')?.value;
    const platform = $('#radarPlatform')?.value;
    const ideas = generateRadar(12, niche, style, platform);
    write('radarIdeas', ideas);
    write('radarScans', (read('radarScans', 0) || 0) + 1);
    render();
    toast('Radar found ' + ideas.length + ' ideas');
  }, 1400);
}
function surpriseRadar() {
  const niches = ['Horror', 'Story', 'Funny', 'School', 'Space', 'Christmas', 'Backrooms', 'Mystery'];
  const pick = niches[Math.floor(Math.random() * niches.length)];
  const nicheEl = $('#radarNiche');
  if (nicheEl) nicheEl.value = pick;
  toast('Niche: ' + pick);
  scanRadar();
}
function reseedFeed() {
  write('feedData', generateFeed(18));
  render();
  toast('Feed refreshed');
}
function feedToCreate(id, remake) {
  const item = ensure('feedData', () => generateFeed(18)).find((f) => f.id === id);
  if (!item) return;
  const c = activeCreate();
  c.title = item.title;
  c.prompt = item.hook;
  c.style = item.style;
  c.world = worldForPrompt(item.title);
  c.scenes = scenesForPrompt(item.hook, item.style, c.duration);
  c.remakeId = remake ? id : c.remakeId;
  if (!remake) { c.sendTo3D = Date.now(); c.source = 'Feed'; }
  saveDraft();
  closeModal();
  go(remake ? '#/remake' : '#/create');
}

// ------------------------------------------------------------------ remake / videos
function pickRemake(id) {
  activeCreate().remakeId = id;
  render();
}
function trimChanged() {
  updateRemakeUI();
}
function startRemake() {
  const start = Number($('#trimStart')?.value) || 2;
  const end = Number($('#trimEnd')?.value) || 12;
  const prompt = $('#remakePrompt')?.value || activeCreate().prompt;
  if (end - start < 4) return toast('Trim must be at least 4 seconds');
  const c = activeCreate();
  c.prompt = prompt;
  c.title = 'Remake · ' + (prompt.slice(0, 46) || 'Untitled');
  c.source = 'Remake';
  c.sendTo3D = Date.now();
  saveDraft();
  toast('Opening Create: the remake is produced by the Roblox Reels engine (50-60 s)');
  go('#/create');
}
async function savedVideoUrl(video) {
  if (video.serverUrl) {
    try { const r = await fetch(video.serverUrl, { method: 'HEAD' }); if (r.ok) return video.serverUrl; } catch { /* fall through */ }
  }
  if (video.hasFile) {
    const blob = await media.getVideo(video.id);
    if (blob) return URL.createObjectURL(blob);
  }
  return '';
}
async function playVideo(id) {
  const video = read('myVideos', []).find((v) => v.id === id);
  if (!video) return;
  const url = await savedVideoUrl(video);
  openModal(`<div class="modal-head"><h2>${esc(video.title)}</h2><button class="icon-btn" onclick="BV.closeModal()">✕</button></div>
    ${url ? `<video controls playsinline src="${url}" style="width:100%;max-height:70vh;background:#000"></video>` : `<img class="detail-img" src="${video.imageUrl}" alt="" /><div class="callout">No MP4 file is stored for this entry. Open it in Create and export again.</div>`}
    <p>${esc(video.caption || '')}</p>
    <p class="fine">${video.duration}s · ${esc(video.quality || '')} · ${esc(video.shape || '')} · ${fmtDate(video.createdAt)}${video.width ? ' · ' + video.width + '×' + video.height : ''}</p>
    <div class="row">${video.projectId ? `<button class="btn ghost" onclick="BV.openProject('${video.projectId}')">Open project</button>` : ''}<button class="btn" onclick="BV.closeModal()">Close</button></div>`);
}
async function downloadSaved(id) {
  const video = read('myVideos', []).find((v) => v.id === id);
  if (!video) return;
  const url = await savedVideoUrl(video);
  if (!url) return toast('No MP4 stored for this video — export it again from Create');
  const a = document.createElement('a');
  a.href = url;
  a.download = (video.title || 'video').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') + '.mp4';
  document.body.appendChild(a); a.click(); a.remove();
}
function openProject(projectId) {
  closeModal();
  if (String(projectId || '').startsWith('reels:')) { localStorage.setItem('vm.project', projectId.slice(6)); go('#/reels'); return; }
  toast('This video was made by the old in-browser studio, which no longer makes videos. Create a new one with the Roblox Reels engine.');
  go('#/create');
}
function copyCaption(id) {
  const video = read('myVideos', []).find((v) => v.id === id);
  if (!video) return;
  navigator.clipboard?.writeText((video.caption || '') + '\n' + (video.hashtags || '')).then(() => toast('Caption copied')).catch(() => toast('Copy failed'));
}
function deleteVideo(id) {
  media.deleteVideo(id).catch(() => {});
  write('myVideos', read('myVideos', []).filter((v) => v.id !== id));
  render();
  toast('Video deleted');
}
function sendToRadar(id) {
  const video = read('myVideos', []).find((v) => v.id === id);
  if (!video) return;
  const radar = read('radarIdeas', []);
  radar.unshift({ id: uid('radar'), title: video.title, hook: video.caption, score: 78, spike: 40, views: 0, niche: 'Story', style: 'Story', platform: 'TikTok', spark: [20, 35, 30, 55, 60, 75, 88], script: (video.scenes || []).map((s) => s.text), imageUrl: video.imageUrl });
  write('radarIdeas', radar);
  toast('Sent to Radar');
}
function scheduleVideo(id) {
  scheduleModal(id);
}
function scheduleModal(preselected) {
  const videos = read('myVideos', []);
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  openModal(`<div class="modal-head"><h2>Schedule a video</h2><button class="icon-btn" onclick="BV.closeModal()">✕</button></div>
    <label class="field"><span>Video</span><select id="schedVideo">${videos.map((v) => `<option value="${v.id}" ${v.id === preselected ? 'selected' : ''}>${esc(v.title)}</option>`).join('') || '<option value="">No saved videos</option>'}</select></label>
    <label class="field"><span>Date</span><input id="schedDate" type="date" value="${tomorrow}" /></label>
    <label class="field"><span>Time</span><input id="schedTime" type="time" value="19:00" /></label>
    <div class="row"><button class="btn" onclick="BV.saveSchedule()">Save</button><button class="btn ghost" onclick="BV.closeModal()">Cancel</button></div>`);
}
function saveSchedule() {
  const title = $('#schedVideo')?.selectedOptions?.[0]?.textContent || 'Untitled video';
  const date = $('#schedDate')?.value || new Date().toISOString().slice(0, 10);
  const time = $('#schedTime')?.value || '19:00';
  const schedules = read('schedules', []);
  schedules.push({ id: uid('sched'), title, date, time });
  write('schedules', schedules);
  closeModal();
  render();
  toast('Scheduled for ' + date + ' at ' + time);
}
function removeSchedule(id) {
  write('schedules', read('schedules', []).filter((s) => s.id !== id));
  render();
}
function pickRemakeId(id) {
  activeCreate().remakeId = id;
  render();
}

// ------------------------------------------------------------------ characters / worlds
// Both pages use the 3D engine's character library and saved procedural worlds.
function appUI() {
  return {
    toast, openModal, closeModal, go, scheduleModal,
    addVideo(entry) {
      const videos = read('myVideos', []);
      const existing = videos.find((v) => v.jobId && v.jobId === entry.jobId);
      if (existing) {
        Object.assign(existing, entry);
        write('myVideos', videos);
        return existing.id;
      }
      const v = { id: uid('video'), createdAt: Date.now(), hasFile: false, ...entry };
      videos.unshift(v);
      write('myVideos', videos);
      return v.id;
    },
  };
}
function studioUI() {
  return { toast, openModal, closeModal, go, draft: () => activeCreate(), saveDraft, scheduleModal };
}
function queueStudio(action) {
  const list = safeParse(sessionStorage.getItem('bv3d.pending'), []);
  list.push(action);
  sessionStorage.setItem('bv3d.pending', JSON.stringify(list));
}
function openCharacter(id) {
  openCharacterEditor(id, studioUI(), () => render(), { readOnly: false });
}
function useCharacter(id) {
  closeModal();
  go('#/reels');
  toast('Videos use the Video Maker character library: pick the main character in Create or in Video Maker > Characters');
}
function useWorld(id) {
  go('#/reels');
  toast('Videos use the Video Maker world library: pick the world in Create or in Video Maker > Worlds');
}
function customCharacter() {
  openCharacterEditor(null, studioUI(), () => render());
}
function customWorld() {
  go('#/reels');
}

// ------------------------------------------------------------------ connect AI
function saveProvider(id) {
  const input = $('#key-' + id);
  const value = String(input?.value || '').trim();
  if (!value) return toast('Paste a key first');
  if (!saveKey(id, value)) return toast('Could not save key');
  const status = getStatuses();
  status[id] = { state: 'saved', message: 'Saved — test to connect' };
  saveStatuses(status);
  if (input) {
    input.value = '';
    input.placeholder = maskKey(value);
  }
  const foot = input?.closest('.provider-card')?.querySelector('.provider-foot span');
  if (foot) foot.textContent = 'Saved: ' + maskKey(value);
  const chip = $('#status-' + id);
  if (chip) {
    chip.textContent = 'Saved — test to connect';
    chip.className = 'status';
  }
  toast('Key saved locally');
}
async function testProviderConnection(id) {
  const chip = $('#status-' + id);
  if (chip) chip.textContent = 'Testing…';
  const result = await testProvider(id);
  const status = getStatuses();
  status[id] = { state: result.ok ? 'connected' : 'failed', message: result.message };
  saveStatuses(status);
  if (chip) {
    chip.textContent = result.ok ? 'Connected ✅' : 'Failed ❌';
    chip.className = 'status ' + (result.ok ? 'ok' : 'bad');
  }
  toast((PROVIDERS.find((p) => p.id === id)?.name || id) + ': ' + result.message);
}
function deleteProvider(id) {
  deleteKey(id);
  const status = getStatuses();
  delete status[id];
  saveStatuses(status);
  render();
  toast('Key deleted');
}
function clearKeys() {
  if (!confirm('Clear every saved AI key from this browser?')) return;
  PROVIDERS.forEach((p) => deleteKey(p.id));
  saveStatuses({});
  render();
  toast('AI keys cleared');
}
function exportKeys() {
  const keys = getKeys();
  downloadFile('blockviral-ai-settings.json', new Blob([JSON.stringify(keys, null, 2)], { type: 'application/json' }));
  toast('Settings exported — keep the file private');
}
function importKeys() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json';
  input.onchange = () => {
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = safeParse(String(reader.result || ''), null);
      if (!parsed || typeof parsed !== 'object') return toast('Invalid settings file');
      Object.entries(parsed).forEach(([id, value]) => {
        if (PROVIDERS.some((p) => p.id === id) && typeof value === 'string') saveKey(id, value);
      });
      render();
      toast('AI settings imported');
    };
    reader.readAsText(file);
  };
  input.click();
}

// ------------------------------------------------------------------ settings
function resetMaker() {
  if (!confirm('Reset the video maker to its defaults?')) return;
  localStorage.removeItem('createDraft');
  localStorage.removeItem('lastScenes');
  localStorage.removeItem('bv3d.currentProject');
  state.create = null;
  go('#/create');
  toast('Video maker reset');
}
function clearAll() {
  if (!confirm('Clear all BlockViral data in this browser? This cannot be undone.')) return;
  localStorage.clear();
  state.create = null;
  location.hash = '#/home';
  location.reload();
}

// ------------------------------------------------------------------ boot
function bindKeys() {
  document.addEventListener('keydown', (event) => {
    const tag = event.target?.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
    if (event.key === 'Escape') closeModal();
  });
}

export function boot() {
  if (booted) return;
  booted = true;
  mountShell();
  if (localStorage.getItem('assetStyle') !== 'blocky-4') {
    write('feedData', generateFeed(18));
    write('radarIdeas', generateRadar(12));
    localStorage.setItem('assetStyle', 'blocky-4');
  }
  ensure('feedData', () => generateFeed(18));
  ensure('radarIdeas', () => generateRadar(12));
  ensure('myVideos', () => []);
  ensure('myCharacters', () => []);
  ensure('myWorlds', () => []);
  ensure('schedules', () => []);
  activeCreate();
  window.addEventListener('hashchange', render);
  bindKeys();
  render();
}

// Expose the UI actions used by the rendered markup.
window.BV = {
  go, search, closeModal,
  feedDetail, radarToCreate, radarCopy, radarSave, radarDismiss, scanRadar, surpriseRadar,
  reseedFeed, feedToCreate, pickRemake, trimChanged, startRemake,
  playVideo, downloadSaved, openProject, copyCaption, deleteVideo, sendToRadar, scheduleVideo, scheduleModal,
  saveSchedule, removeSchedule,
  openCharacter, useCharacter, useWorld, customCharacter, customWorld,
  signOut, saveProvider, testProvider: testProviderConnection, deleteProvider, clearKeys, exportKeys, importKeys,
  resetMaker, clearAll,
  copy(text) {
    navigator.clipboard?.writeText(String(text || '')).then(() => toast('Copied')).catch(() => toast('Copy failed'));
  },
};

document.addEventListener('DOMContentLoaded', () => {
  if (!booted) boot();
});

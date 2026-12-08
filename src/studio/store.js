import { CHARACTER_LIBRARY } from '../data.js';
import { normalizeAppearance } from '../engine/characters.js';
import { generateWorld, LEGACY_WORLD_MAP } from '../engine/worlds.js';

// Persistence for the 3D studio. Small JSON (projects, worlds, characters)
// lives in localStorage next to the app's existing keys; rendered MP4 files
// and voice clips live in IndexedDB because they are binary and large.

const K = { projects: 'bv3d.projects', worlds: 'bv3d.worlds', current: 'bv3d.currentProject' };

function read(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v ?? fallback;
  } catch {
    return fallback;
  }
}
function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    throw new Error('Browser storage is full — delete old projects or worlds. (' + (error.message || error) + ')');
  }
}

export const SIGNATURE = { id: 'signature', name: 'Milo Block', gender: 'Male', style: 'Hero', skin: '#FFD700', hairStyle: 'Swept Tuft', hairColor: '#f5c518', shirt: '#f8fafc', shirtStyle: 'Tee', shirtPattern: 'Plain', shirtGraphic: 'Lightning', wear: 'Marks', pants: '#1E3A8A', pantsPattern: 'Denim', faceStyle: 'Classic', eyeColor: '#111111', accessory: [], builtIn: true };

// ---------------------------------------------------------------- characters
/** All characters: built-in library + the user's saved ones (existing `myCharacters` key). */
export function listCharacters() {
  const mine = read('myCharacters', []);
  const lib = [SIGNATURE, ...CHARACTER_LIBRARY.filter((c) => c.id !== 'char-1')];
  return [...mine.map(normalizeAppearance), ...lib.map((c) => normalizeAppearance({ ...c, builtIn: true }))];
}
export function getCharacter(id) {
  return listCharacters().find((c) => c.id === id) || null;
}
export function saveCharacter(app) {
  const mine = read('myCharacters', []);
  const a = normalizeAppearance({ ...app, builtIn: false });
  // Keep the old fields the rest of the app reads (hoodie/accessory/emotion).
  const record = { ...a, hoodie: a.shirt, accessory: a.accessories, emotion: a.expression, updatedAt: Date.now() };
  const i = mine.findIndex((c) => c.id === a.id);
  if (i >= 0) mine[i] = record;
  else mine.unshift(record);
  write('myCharacters', mine);
  return a;
}
export function deleteCharacter(id) {
  write('myCharacters', read('myCharacters', []).filter((c) => c.id !== id));
}

// ---------------------------------------------------------------- worlds
export function listWorlds() {
  let worlds = read(K.worlds, null);
  if (!Array.isArray(worlds) || !worlds.length) {
    worlds = [
      generateWorld('town', 1, { id: 'world-town', name: 'Blockville Town' }),
      generateWorld('school', 2, { id: 'world-school', name: 'Blockville School' }),
      generateWorld('house', 3, { id: 'world-house', name: 'Family House' }),
    ];
    write(K.worlds, worlds);
  }
  return worlds;
}
export function getWorld(id) {
  return listWorlds().find((w) => w.id === id) || null;
}
export function saveWorld(world) {
  const worlds = listWorlds();
  world.updatedAt = Date.now();
  const i = worlds.findIndex((w) => w.id === world.id);
  if (i >= 0) worlds[i] = world;
  else worlds.unshift(world);
  write(K.worlds, worlds);
  return world;
}
export function deleteWorld(id) {
  const worlds = listWorlds().filter((w) => w.id !== id);
  write(K.worlds, worlds);
}
/** A world for an old BlockViral world name (Backrooms, Space…), created once and reused. */
export function worldForLegacyName(name) {
  const map = LEGACY_WORLD_MAP[name];
  if (!map) return null;
  const id = 'world-legacy-' + String(name).toLowerCase().replace(/\W+/g, '-');
  const have = getWorld(id);
  if (have) return have;
  const [type, time] = map;
  return saveWorld(generateWorld(type, 7, { id, name, time: time === 'snow' ? 'day' : time, weather: time === 'snow' ? 'snow' : 'clear' }));
}

// ---------------------------------------------------------------- projects
export function listProjects() {
  return read(K.projects, []);
}
export function getProject(id) {
  return listProjects().find((p) => p.id === id) || null;
}
export function saveProject(project) {
  const all = listProjects();
  project.updatedAt = Date.now();
  const i = all.findIndex((p) => p.id === project.id);
  if (i >= 0) all[i] = project;
  else all.unshift(project);
  write(K.projects, all.slice(0, 40));
  localStorage.setItem(K.current, project.id);
  return project;
}
export function deleteProject(id) {
  write(K.projects, listProjects().filter((p) => p.id !== id));
}
export function currentProjectId() {
  return localStorage.getItem(K.current);
}

// ---------------------------------------------------------------- media (IndexedDB)
let dbPromise = null;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open('blockviral-media', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('videos');
        req.result.createObjectStore('audio');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(new Error('IndexedDB unavailable: ' + req.error?.message));
    });
  }
  return dbPromise;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    const r = fn(s);
    t.oncomplete = () => resolve(r?.result);
    t.onerror = () => reject(t.error);
  });
}
export const media = {
  putVideo: (id, blob) => tx('videos', 'readwrite', (s) => s.put(blob, id)),
  getVideo: (id) => tx('videos', 'readonly', (s) => s.get(id)),
  deleteVideo: (id) => tx('videos', 'readwrite', (s) => s.delete(id)),
  putAudio: (id, blob) => tx('audio', 'readwrite', (s) => s.put(blob, id)),
  getAudio: (id) => tx('audio', 'readonly', (s) => s.get(id)),
};

/** Add an exported MP4 to the existing "My Videos" library. */
export async function addToLibrary({ project, blob, thumb, width, height, serverUrl, warnings }) {
  const id = 'video-' + Date.now().toString(36);
  await media.putVideo(id, blob);
  const videos = read('myVideos', []);
  const duration = Math.round((project.scenes || []).reduce((s, x) => s + x.duration, 0));
  videos.unshift({
    id,
    title: project.title,
    caption: project.scenes?.[0]?.caption || project.title,
    hashtags: '#fyp #viral #blocky #3d',
    duration,
    quality: `${width}x${height}`,
    shape: width > height ? 'Landscape 16:9' : width === height ? 'Square 1:1' : 'Portrait 9:16',
    status: 'Done',
    createdAt: Date.now(),
    imageUrl: thumb,
    scenes: (project.scenes || []).map((s) => ({ text: s.narration?.text || s.dialogue?.[0]?.text || s.caption, caption: s.caption })),
    projectId: project.id,
    hasFile: true,
    size: blob.size,
    mime: blob.type,
    serverUrl: serverUrl || '',
    warnings: warnings || [],
  });
  while (videos.length > 30) {
    const old = videos.pop();
    if (old?.hasFile) media.deleteVideo(old.id).catch(() => {});
  }
  write('myVideos', videos);
  return id;
}

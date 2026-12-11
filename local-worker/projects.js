// File manager: video projects (one folder each), the character/world library, safe paths.
import { clampTarget } from './duration.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CHARACTERS, DEFAULT_WORLDS, WALLS, ROOFS, OLD_WALLS, OLD_ROOFS } from './library-defaults.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ENGINE = path.join(ROOT, 'video-engine');
export const PROJECTS = path.join(ENGINE, 'projects');
export const TEMPLATE = path.join(ENGINE, 'templates', 'bloxstash-town');
const LIB_FILE = path.join(ENGINE, 'library.json');
try { fs.mkdirSync(PROJECTS, { recursive: true }); } catch { /* read-only disk (the online hub on Vercel never uses local projects) */ }

export const now = () => new Date().toISOString();
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// a file that does not exist gives the default at once; a file being replaced (Windows sharing violation, or caught
// between writes) is read again a few times, so a save in progress never looks like a missing project
export const readJSON = (f, d) => { for (let i = 0; i < 6; i++) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (e.code === 'ENOENT' || e.code === 'EISDIR') return d; if (i < 5) pause(15 * (i + 1)); } } return d; };
// Windows can refuse the rename for a moment (a file still open by a scanner or a reader): retry briefly, then fail loudly
export const writeJSON = (f, v) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + '.tmp', JSON.stringify(v, null, 1));
  for (let i = 0; ; i++) {
    try { fs.renameSync(f + '.tmp', f); return; }
    catch (e) { if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code) || i >= 7) throw e; pause(30 * (i + 1)); }
  }
};
export const str = (v, max = 4000) => String(v ?? '').slice(0, max);
export function httpErr(code, msg) { const e = new Error(msg); e.code = code; return e; }

export const slug = (t) => (String(t || 'story').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'story');
export function projectDir(id) {
  if (!/^[a-z0-9-]{3,60}$/.test(String(id))) throw httpErr(400, 'bad project id');
  const d = path.join(PROJECTS, id);
  if (!d.startsWith(PROJECTS + path.sep)) throw httpErr(400, 'bad project id');
  return d;
}
/** A file inside a project; refuses traversal and anything outside the project's folders. */
export function projectFile(id, rel) {
  const d = projectDir(id);
  const clean = String(rel).replace(/\\/g, '/');
  if (clean.includes('..') || path.isAbsolute(clean)) throw httpErr(403, 'path not allowed');
  if (!/^(story|out|audio|logs)\/[\w./ -]+$|^project\.json$/.test(clean)) throw httpErr(403, 'path not allowed');
  const f = path.join(d, clean);
  if (!f.startsWith(d + path.sep)) throw httpErr(403, 'path not allowed');
  return f;
}

// One-time move of saved worlds to the Classic Roblox Story Cinematic palette: only colours still equal to the
// old default palette change (anything the user picked is kept); the signed TOWN HALL becomes a hall building.
function migratePalette(lib) {
  if (lib.palette === 'classic-roblox-story-cinematic') return lib;
  for (const w of lib.worlds || []) (w.plan?.buildings || []).forEach((b, i) => {
    const wi = OLD_WALLS.indexOf(b.wall), ri = OLD_ROOFS.indexOf(b.roof);
    if (wi >= 0) b.wall = WALLS[(wi + i) % WALLS.length];
    if (ri >= 0) b.roof = ROOFS[(ri + i) % ROOFS.length];
    if (b.sign && /HALL/.test(b.sign[0]) && !b.kind) { b.kind = 'hall'; if (wi >= 0) b.wall = '#f3b48c'; if (ri >= 0) b.roof = '#2f3a56'; b.w = Math.max(b.w, 15); }
    else if (b.sign && !b.kind) b.kind = 'shop';
  });
  for (const w of lib.worlds || []) {
    const sky = JSON.stringify(w.plan?.sky || []);
    if (sky === '["#3e7fd2","#b8d0ec"]' || sky === '["#4a8be0","#c6dcf2"]') w.plan.sky = ['#5f9be0', '#dbe8f3']; // softer pastel sky
  }
  lib.palette = 'classic-roblox-story-cinematic';
  writeJSON(LIB_FILE, lib);
  return lib;
}
// Character style v1 (2026-12-08): characters saved before it keep exactly their look (archetype "classic"), with an
// untouched copy in lookOriginal; converting to the Roblox Story Character is optional per character (Characters page).
function migrateCharacters(lib) {
  let changed = false;
  for (const c of lib.characters || []) if (c.look && c.look.styleVersion == null) {
    c.lookOriginal = c.lookOriginal || { ...c.look };
    c.look = { ...c.look, archetype: c.look.archetype || 'classic', styleVersion: 0 };
    changed = true;
  }
  if (changed) writeJSON(LIB_FILE, lib);
  return lib;
}
export function library() {
  const lib = readJSON(LIB_FILE, null);
  if (lib) return migrateCharacters(migratePalette(lib));
  const init = { characters: DEFAULT_CHARACTERS, worlds: DEFAULT_WORLDS, palette: 'classic-roblox-story-cinematic', updatedAt: now() };
  writeJSON(LIB_FILE, init);
  return init;
}
const clean = (v, depth = 0) => {
  if (depth > 6) return null;
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => clean(x, depth + 1));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).slice(0, 60).map(([k, x]) => [str(k, 40), clean(x, depth + 1)]));
  if (typeof v === 'string') return str(v, 400);
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'boolean' || v === null) return v;
  return null;
};
export function saveLibrary(b) {
  const lib = library();
  if (Array.isArray(b.characters)) lib.characters = clean(b.characters).filter((c) => c && c.id && c.look);
  if (Array.isArray(b.worlds)) lib.worlds = clean(b.worlds).filter((w) => w && w.id && w.plan);
  lib.updatedAt = now();
  writeJSON(LIB_FILE, lib);
  return lib;
}

export const getProject = (id) => { const p = readJSON(path.join(projectDir(id), 'project.json'), null); if (!p) throw httpErr(404, 'project not found'); return p; };
export const saveProject = (p) => { p.updatedAt = now(); writeJSON(path.join(projectDir(p.id), 'project.json'), p); return p; };
export function listProjects() {
  return fs.readdirSync(PROJECTS).map((n) => readJSON(path.join(PROJECTS, n, 'project.json'), null)).filter(Boolean)
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

function copyTemplate(dir) {
  for (const n of ['src', 'stills.mjs', 'tsconfig.json', 'README.md']) fs.cpSync(path.join(TEMPLATE, n), path.join(dir, n), { recursive: true });
  for (const d of ['story/voice', 'audio', 'out/stills', 'out/frames', 'out/captions', 'out/qa', 'out/final', 'logs']) fs.mkdirSync(path.join(dir, d), { recursive: true });
}

export function createProject(b) {
  const base = slug(b.title);
  let id = base;
  for (let i = 2; fs.existsSync(path.join(PROJECTS, id)); i++) id = `${base}-${i}`;
  const dir = projectDir(id);
  fs.mkdirSync(dir, { recursive: true });
  copyTemplate(dir);
  const lib = library();
  const p = {
    id, createdAt: now(), format: b.format === 'world' ? 'In This World' : 'In This Town',
    title: str(b.title, 120) || 'Untitled story', premise: str(b.premise, 4000), tone: str(b.tone, 40) || 'Rule world with a twist',
    language: str(b.language, 40) || 'English', targetSeconds: clampTarget(b.targetSeconds),
    castIds: (Array.isArray(b.castIds) && b.castIds.length ? b.castIds : ['milo', 'nova']).filter((x) => lib.characters.some((c) => c.id === x)).slice(0, 6),
    worldId: b.worldId === 'auto' || !b.worldId ? 'auto' : lib.worlds.some((w) => w.id === b.worldId) ? b.worldId : lib.worlds[0].id,
    script: str(b.script, 8000), scriptVersions: [],
    voice: { engine: 'kokoro', voice: 'am_puck', speed: 1.3, ...(b.voice || {}) },
    output: { preset: b.preset === '1440x2560' ? '1440x2560' : '1080x1920', fps: 30 },
    captions: { maxWords: 3, keys: '', case: 'upper', y: 0.715, size: 0.032, maxWidth: 0.64 },
    audio: { voiceGain: 1.0, musicGain: 0.55, sfxGain: 0.5, musicFile: '', fade: 1.3 },
    music: { enabled: b.music === 'yes', decided: b.music === 'yes' || b.music === 'no', start: 0, volume: 0.55, fadeIn: 0, fadeOut: 0.3, short: b.music === 'yes' ? 'loop' : 'ask' }, // asked for every video
    stages: {}, versions: [], status: 'draft', source: b.source || 'video-maker',
  };
  if (p.script) fs.writeFileSync(path.join(dir, 'story', 'script.txt'), p.script.trim() + '\n');
  return saveProject(p);
}

export function duplicateProject(id) {
  const src = getProject(id);
  const copy = createProject({ title: src.title + ' copy', premise: src.premise, castIds: src.castIds, worldId: src.worldId, script: src.script, voice: src.voice, preset: src.output.preset, format: src.format === 'In This World' ? 'world' : 'town' });
  Object.assign(copy, { tone: src.tone, captions: src.captions, audio: { ...src.audio }, ...(src.skills ? { skills: [...src.skills], skillVersions: { ...(src.skillVersions || {}) }, skillsSavedAt: src.skillsSavedAt } : {}), ...(src.music ? { music: { ...src.music } } : {}), ...(src.style ? { style: src.style } : {}), ownerId: src.ownerId, ownerName: src.ownerName });
  return saveProject(copy);
}

export const scriptLines = (p) => String(p.script || '').split('\n').map((s) => s.trim()).filter(Boolean);
export const newId = () => 'job-' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex');

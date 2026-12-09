// Visual presets for the Roblox Reels renderer. The knobs are read by the 3D template
// (video-engine/templates/bloxstash-town/src/bx/kit.ts STYLE) through plan.style.
// The saved settings are global (video-engine/style.json) and kept between projects; each project keeps a
// snapshot so a world or character re-rendered later keeps the look it was approved with.
import path from 'node:path';
import { ENGINE, readJSON, writeJSON, httpErr } from './projects.js';

export const PRESETS = {
  'classic-roblox-story-cinematic': {
    id: 'classic-roblox-story-cinematic',
    name: 'CLASSIC ROBLOX STORY CINEMATIC',
    description: 'A colorful, polished, blocky Roblox storytelling aesthetic: real 3D avatars with soft plastic shading and no black outlines, pastel architecture, cobblestone environments, warm sunlight with soft shadows and cinematic vertical composition.',
    defaultFor: ['In This Town', 'In This World'],
    settings: { outline: 0, shadow: 0.85, warmth: 0.6, saturation: 1, head: 1, complexity: 'normal', fov: 1, material: 'polished' },
  },
};
export const DEFAULT_PRESET = 'classic-roblox-story-cinematic';
const FILE = path.join(ENGINE, 'style.json');

// knob ranges (the UI uses the same limits)
// (no outline or toon knob: black outlines are permanently off, see cleanStyle and kit.ts RENDER)
export const KNOBS = {
  shadow: { label: 'Shadow strength', min: 0, max: 1, step: 0.05 },
  warmth: { label: 'Lighting temperature (cool to warm)', min: 0, max: 1, step: 0.05 },
  saturation: { label: 'Color saturation', min: 0.6, max: 1.4, step: 0.05 },
  head: { label: 'Character proportions (head size)', min: 0.85, max: 1.2, step: 0.01 },
  fov: { label: 'Camera field of view', min: 0.8, max: 1.25, step: 0.01 },
  complexity: { label: 'Environment complexity', options: ['low', 'normal', 'high'] },
};

export function cleanStyle(s = {}) {
  // Black outlines are permanently off (user rule 2026-12-09): whatever a saved style, project snapshot, preset or
  // request says, the result is outline 0 + material polished. The renderer enforces the same (kit.ts RENDER).
  if (!s || typeof s !== 'object') s = {};
  const base = PRESETS[s.preset] ? s.preset : DEFAULT_PRESET;
  const d = PRESETS[base].settings;
  const out = { preset: base };
  for (const [k, r] of Object.entries(KNOBS)) {
    if (r.options) out[k] = r.options.includes(s[k]) ? s[k] : d[k];
    else { const n = Number(s[k]); out[k] = Number.isFinite(n) ? Math.max(r.min, Math.min(r.max, n)) : d[k]; }
  }
  out.outline = 0; out.material = 'polished';
  return out;
}
export const savedStyle = () => cleanStyle(readJSON(FILE, {}));
export function saveStyle(s) {
  if (!s || typeof s !== 'object') throw httpErr(400, 'style settings expected');
  const c = cleanStyle(s);
  writeJSON(FILE, c);
  return c;
}
export const resetStyle = (preset = DEFAULT_PRESET) => saveStyle({ preset, ...PRESETS[preset].settings });

// ------------------------------------------------------------------ character style profile (2026-12-08)
// BLOXSTASH ROBLOX AVATAR STYLE V1: controls the CharacterFactory in the template (chars.ts). New characters and
// every generated NPC use defaultArchetype; saved library characters keep their own archetype until converted.
const CHAR_FILE = path.join(ENGINE, 'character-style.json');
export const CHARACTER_STYLE_V1 = {
  id: 'bloxstash-roblox-avatar-v1', name: 'BloxStash Roblox Story Character', enabled: true, defaultArchetype: 'story',
  archetypes: { story: 'Roblox Story Character (default)', modern: 'Modern Roblox Avatar', classic: 'Classic Roblox (six blocks)', creature: 'Roblox Creature' },
  geometry: 'blocky-roblox (rounded parts)', headStyles: ['classic', 'wide', 'tall', 'stylized', 'creature'], armStyle: 'separate-articulated (shoulder, elbow)',
  legStyle: 'separate-articulated (hip, knee)', clothing: 'three-dimensional layers + UV-mapped patterns', hair: 'three-dimensional', accessories: 'attached to joints',
  facialExpressions: true, rigged: true, animations: ['idle', 'walk', 'run', 'jump', 'sit', 'talk', 'wave', 'point', 'shrug', 'think', 'cheer', 'facepalm', 'cross'], persistentAppearance: true,
};
export const characterStyle = () => ({ ...CHARACTER_STYLE_V1, ...readJSON(CHAR_FILE, {}) });
export function saveCharacterStyle(b = {}) {
  const cur = readJSON(CHAR_FILE, {});
  if (b.defaultArchetype && CHARACTER_STYLE_V1.archetypes[b.defaultArchetype]) cur.defaultArchetype = b.defaultArchetype;
  writeJSON(CHAR_FILE, cur);
  return characterStyle();
}

// Character identity and roles (spec: "Dynamic character variety and persistent identity").
// - eligibility: each library character may be a main character, a side character and/or a background character.
//   The owner's setting is respected: a background-only character can never be cast as main or side.
// - background people are saved in the character library with a permanent ID and their own look, so the same person
//   returns in later scenes and later videos (the saved record is the identity; a look is never regenerated silently).
import { now } from './projects.js';

export const ROLES = ['main', 'side', 'background'];
export const eligibleOf = (c) => ({ main: true, side: true, background: true, ...(c.eligible || {}) });

/** problems with a cast: the first id is the main character, the rest are side characters */
export function checkCast(castIds, lib) {
  const problems = [];
  castIds.forEach((id, i) => {
    const c = lib.characters.find((x) => x.id === id);
    if (!c) { problems.push(`${id} is not in the character library`); return; }
    const need = i === 0 ? 'main' : 'side';
    if (!eligibleOf(c)[need]) problems.push(`${c.name} is not allowed to be a ${need === 'main' ? 'main' : 'side'} character (change it on the Characters page)`);
  });
  return problems;
}

const SKINS = ['#f1c6a6', '#d9a07c', '#8d5a3b', '#e8b48f', '#b57a52', '#f0d0b0', '#6e4630'];
const SHIRTS = ['#3f8fd2', '#e0a12a', '#5aa55a', '#c4553e', '#8a5cc2', '#e07a3a', '#2f9e9a', '#d65c8a', '#7a5a3a', '#4d6bd1'];
const PANTS = ['#3d4352', '#4a3f35', '#2f3a56', '#5a4632', '#2b2d38', '#6b6f78'];
const HAIR = ['#3b2a20', '#151515', '#7a4a2a', '#c9a35a', '#d9752b', '#5a3a28', '#9a9a9a'];
const STYLES = ['short', 'pony', 'bob', 'spiky', 'curly', 'long', 'messy', 'short', 'bald', 'bob'];
const TOPS = ['tshirt', 'hoodie', 'shirt', 'sweater', 'jacket', 'tshirt', 'dress', 'uniform', 'suit', 'hoodie'];
const HEADS = ['classic', 'wide', 'tall', 'stylized', 'classic'];

/** a background person's look: a different combination for each number, in the same Roblox style */
export function backgroundLook(n) {
  const i = n - 1;
  const o = { skin: SKINS[(i * 3) % 7], shirt: SHIRTS[(i * 7) % 10], pants: PANTS[(i * 5) % 6], hair: HAIR[(i * 3 + 1) % 7], hairStyle: STYLES[i % 10], hat: '#888888' };
  if (i % 5 === 1) o.cap = SHIRTS[(i * 7 + 3) % 10];
  if (i % 4 === 2) o.glasses = true;
  if (i % 6 === 3) o.backpack = ['#c4553e', '#3f8fd2', '#5aa55a'][i % 3];
  if (i % 7 === 4) o.jacket = ['#2b2d38', '#7a5a3a', '#3d5a80'][i % 3];
  o.archetype = i % 4 === 3 ? 'modern' : 'story';
  o.head = HEADS[(i * 2) % 5];
  o.top = TOPS[(i * 3) % TOPS.length];
  o.bottom = o.top === 'dress' ? 'skirt' : ['pants', 'jeans', 'shorts', 'jeans'][(i * 5) % 4];
  o.pattern = o.top === 'sweater' ? 'knit' : o.top === 'dress' ? 'floral' : ['none', 'stripes', 'none', 'plaid', 'none'][(i * 7) % 5];
  o.boots = i % 6 === 2;
  o.height = [1, 0.94, 1.06, 0.97, 1.03][i % 5];
  o.styleVersion = 1;
  return o;
}

/** the permanent background people for this library: created once, saved, and reused by every later video */
export function ensureBackgrounds(lib, count) {
  let changed = false;
  const list = [];
  for (let n = 1; n <= count; n++) {
    const id = `bg-${String(n).padStart(2, '0')}`;
    let c = lib.characters.find((x) => x.id === id);
    if (!c) {
      c = { id, name: `Background ${n}`, role: 'background', eligible: { main: false, side: false, background: true }, generated: true, createdAt: now(), look: backgroundLook(n) };
      lib.characters.push(c); changed = true;
    }
    list.push(c);
  }
  return { list, changed };
}

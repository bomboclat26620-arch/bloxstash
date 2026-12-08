import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mesh } from './cache.js';
import { FACE_STYLES, SHIRT_PATTERNS, SHIRT_GRAPHICS, PANTS_PATTERNS, WEAR_LEVELS, faceTexture, fabricTexture, printTexture, seedOf } from './textures.js';

export { FACE_STYLES, SHIRT_PATTERNS, SHIRT_GRAPHICS, PANTS_PATTERNS, WEAR_LEVELS };

// Articulated blocky avatar with soft (rounded) parts, a painted face that
// changes with expression / speech / blinks, styled hair and patterned
// clothing. Every limb hangs from a pivot group placed at the real joint
// (hips, waist, neck, shoulders), so animation rotates joints.
//
//  root (world position + facing)
//   └ body (vertical offset: jump, sit)
//      ├ hipL ─ leg        ├ hipR ─ leg
//      └ waist ─ torso (+ print decal)
//           ├ neck ─ head (face decal, hair, hats)
//           ├ shoulderL ─ arm ─ handL
//           └ shoulderR ─ arm ─ handR (holds props)

export const HAIR_STYLES = [
  'Swept Tuft', 'Messy', 'Side Part', 'Bangs Bob', 'Long Bangs', 'Twin Tails', 'Bun', 'Curly',
  'Flat Top', 'Spiky', 'Long', 'Bob', 'Ponytail', 'Afro', 'Mohawk', 'Buzz', 'Cap', 'Beanie', 'Crown Hair', 'Bald',
];
export const ACCESSORIES = ['Crown', 'Halo', 'Angel Wings', 'Devil Horns', 'Santa Hat', 'Sunglasses', 'Glasses', 'Mustache', 'Beard', 'Backpack', 'Sword', 'Cape', 'Tie', 'Police Badge', 'Headphones', 'Key Head', 'Tree Hat'];
export const SHIRT_STYLES = ['Tee', 'Hoodie', 'Jacket', 'Suit', 'Uniform', 'Dress', 'Overalls'];
export const EXPRESSIONS = ['Neutral', 'Happy', 'Sad', 'Angry', 'Scared', 'Shocked', 'Tired', 'Worried'];

const HAIR_ALIASES = { Flat: 'Flat Top', Headband: 'Flat Top' };
const ACC_ALIASES = { Horns: 'Devil Horns' };
// Built-in characters made before the hair/clothing upgrade get varied looks.
const UPGRADE_HAIR = { 'Flat Top': 'Swept Tuft', Long: 'Long Bangs', Bob: 'Bangs Bob', Ponytail: 'Twin Tails', Buzz: 'Messy', Spiky: 'Side Part' };

/** Normalise any stored character record (old or new format) to an appearance. */
export function normalizeAppearance(src = {}) {
  const acc = Array.isArray(src.accessory) ? src.accessory : src.accessory ? [src.accessory] : Array.isArray(src.accessories) ? src.accessories : [];
  let hair = HAIR_ALIASES[src.hairStyle] || src.hairStyle;
  const id = String(src.id || 'char-' + Math.random().toString(36).slice(2, 8));
  const h = seedOf(id + (src.name || ''));
  const pick = (list, salt) => list[(h >>> salt) % list.length];
  const fem = /female|girl|woman/i.test(src.gender || '');
  if (src.builtIn && !src.styled && UPGRADE_HAIR[hair] && h % 3 !== 0) hair = UPGRADE_HAIR[hair];
  const legacy = !('faceStyle' in src);
  return {
    id,
    name: String(src.name || 'Blocky'),
    gender: src.gender || 'Any',
    style: src.style || 'Story',
    skin: src.skin || '#FFD700',
    shirt: src.shirt || src.hoodie || '#2E6B7A',
    shirtStyle: SHIRT_STYLES.includes(src.shirtStyle) ? src.shirtStyle : src.hoodie && !src.shirt ? 'Hoodie' : 'Tee',
    shirtPattern: SHIRT_PATTERNS.includes(src.shirtPattern) ? src.shirtPattern : legacy ? pick(['Plain', 'Plain', 'Stripes', 'Floral', 'Plaid', 'Polka', 'Plain', 'Hearts'], 3) : 'Plain',
    shirtGraphic: SHIRT_GRAPHICS.includes(src.shirtGraphic) ? src.shirtGraphic : legacy ? pick(['None', 'Star', 'Lightning', 'None', 'Smiley', 'Number', 'Pocket', 'Heart'], 7) : 'None',
    pants: src.pants || '#1E3A8A',
    pantsPattern: PANTS_PATTERNS.includes(src.pantsPattern) ? src.pantsPattern : legacy ? pick(['Denim', 'Plain', 'Denim', 'Shorts'], 11) : 'Plain',
    shoes: src.shoes || '#111111',
    wear: WEAR_LEVELS.includes(src.wear) ? src.wear : legacy ? pick(['Clean', 'Marks', 'Clean', 'Messy'], 13) : 'Clean',
    hairStyle: HAIR_STYLES.includes(hair) ? hair : 'Swept Tuft',
    hairColor: src.hairColor || '#111111',
    eyeColor: src.eyeColor || '#111111',
    faceStyle: FACE_STYLES.includes(src.faceStyle) ? src.faceStyle : legacy ? (fem ? pick(['Cute', 'Cute', 'Freckles', 'Classic'], 5) : pick(['Classic', 'Goofy', 'Cool', 'Freckles', 'Tough', 'Classic'], 5)) : 'Classic',
    expression: EXPRESSIONS.includes(src.expression) ? src.expression : mapEmotion(src.emotion),
    accessories: acc.map((a) => ACC_ALIASES[a] || a).filter((a) => ACCESSORIES.includes(a)),
    height: Math.max(0.8, Math.min(1.25, Number(src.scale) || (Number(src.height) > 0 ? Number(src.height) / 3.0 : 1))),
    voiceId: src.voiceId || '',
    glbUrl: src.glbUrl || '',
    builtIn: !!src.builtIn,
    styled: true,
  };
}

export function mapEmotion(e) {
  const v = String(e || '');
  if (EXPRESSIONS.includes(v)) return v;
  return { Tired: 'Tired', Worried: 'Worried', Scared: 'Scared', Shocked: 'Shocked', Happy: 'Happy', Angry: 'Angry', Sad: 'Sad' }[v] || 'Neutral';
}

/**
 * Build an articulated character. Returns the root group; the rig lives on
 * root.userData.rig. `cache` is the engine AssetCache (geometry reuse).
 */
export function buildCharacter(appearanceInput, cache) {
  const a = normalizeAppearance(appearanceInput);
  const root = new THREE.Group();
  root.name = a.name;
  root.userData.kind = 'character';
  root.userData.characterId = a.id;
  const seed = seedOf(a.id);

  const skin = cache.mat(a.skin, { roughness: 0.7 });
  const fabric = (color, pattern, wear) => {
    const map = fabricTexture(color, pattern, wear, seed);
    return map ? cache.texMat(`fab:${color}:${pattern}:${wear}:${seed % 4}`, map) : cache.mat(color);
  };
  const shirt = fabric(a.shirt, a.shirtPattern, a.wear);
  const shirtDark = cache.mat(shade(a.shirt, -0.18));
  const pantsPattern = a.pantsPattern === 'Shorts' ? 'Plain' : a.pantsPattern;
  const pants = fabric(a.pants, pantsPattern, a.wear === 'Messy' ? 'Marks' : 'Clean');
  const shoes = cache.mat(a.shoes, { roughness: 0.6 });
  const sole = cache.mat('#f1f5f9');
  const hairM = cache.mat(a.hairColor, { roughness: 0.75 });
  const white = cache.mat('#ffffff');
  const black = cache.mat('#111111');
  const gold = cache.mat('#ffc400', { roughness: 0.5, metalness: 0.3 });
  const red = cache.mat('#e11d2b');
  const R = 0.07;

  const body = new THREE.Group();
  body.name = 'Body';
  root.add(body);

  // ---- legs
  const hips = [];
  const dress = a.shirtStyle === 'Dress';
  const shorts = a.pantsPattern === 'Shorts' && !dress;
  [-1, 1].forEach((side) => {
    const hip = new THREE.Group();
    hip.name = side < 0 ? 'LeftHip' : 'RightHip';
    hip.position.set(side * 0.25, 1.0, 0);
    body.add(hip);
    const name = side < 0 ? 'LeftLeg' : 'RightLeg';
    if (dress) {
      mesh(hip, cache.rbox(0.48, 0.5, 0.5, R), shirt, [0, -0.25, 0]);
      mesh(hip, cache.rbox(0.44, 0.4, 0.46, R), skin, [0, -0.68, 0], null, name);
    } else if (shorts) {
      mesh(hip, cache.rbox(0.49, 0.42, 0.51, R), pants, [0, -0.2, 0], null, name);
      mesh(hip, cache.rbox(0.44, 0.48, 0.46, R), skin, [0, -0.62, 0]);
    } else {
      mesh(hip, cache.rbox(0.48, 0.86, 0.5, R), pants, [0, -0.43, 0], null, name);
    }
    mesh(hip, cache.rbox(0.5, 0.15, 0.58, 0.05), shoes, [0, -0.91, 0.04]);
    mesh(hip, cache.rbox(0.51, 0.05, 0.59, 0.02), sole, [0, -0.975, 0.04]);
    hips.push(hip);
  });

  // ---- torso
  const waist = new THREE.Group();
  waist.name = 'Waist';
  waist.position.set(0, 1.0, 0);
  body.add(waist);
  mesh(waist, cache.rbox(1.0, 1.0, 0.5, R), shirt, [0, 0.5, 0], null, 'Torso');
  const front = 0.252;
  if (a.shirtStyle === 'Hoodie') {
    mesh(waist, cache.rbox(0.84, 0.32, 0.16, 0.06), shirt, [0, 0.92, -0.3]);
    mesh(waist, cache.rbox(0.54, 0.22, 0.05, 0.02), shirtDark, [0, 0.27, front]);
    mesh(waist, cache.box(0.035, 0.3, 0.03), white, [-0.12, 0.78, front + 0.01]);
    mesh(waist, cache.box(0.035, 0.3, 0.03), white, [0.12, 0.78, front + 0.01]);
  } else if (a.shirtStyle === 'Jacket') {
    const jacket = cache.mat(shade(a.shirt, -0.3), { roughness: 0.6 });
    mesh(waist, cache.rbox(0.36, 1.0, 0.06, 0.02), jacket, [-0.33, 0.5, front]);
    mesh(waist, cache.rbox(0.36, 1.0, 0.06, 0.02), jacket, [0.33, 0.5, front]);
    mesh(waist, cache.rbox(1.04, 0.16, 0.54, 0.04), jacket, [0, 0.95, 0]);
  } else if (a.shirtStyle === 'Suit') {
    mesh(waist, cache.box(0.3, 0.55, 0.03), white, [0, 0.72, front]);
    mesh(waist, cache.box(0.1, 0.45, 0.04), red, [0, 0.66, front + 0.012]);
  } else if (a.shirtStyle === 'Uniform') {
    mesh(waist, cache.box(0.16, 0.18, 0.04), gold, [-0.26, 0.74, front + 0.01]);
    mesh(waist, cache.rbox(1.03, 0.1, 0.53, 0.03), black, [0, 0.06, 0]);
    mesh(waist, cache.box(0.06, 0.9, 0.03), shirtDark, [0, 0.5, front]);
  } else if (a.shirtStyle === 'Dress') {
    mesh(waist, cache.rbox(1.12, 0.2, 0.62, 0.06), shirt, [0, 0.02, 0]);
  } else if (a.shirtStyle === 'Overalls') {
    mesh(waist, cache.rbox(0.7, 0.55, 0.06, 0.02), pants, [0, 0.3, front]);
    mesh(waist, cache.box(0.1, 0.5, 0.04), pants, [-0.27, 0.75, front]);
    mesh(waist, cache.box(0.1, 0.5, 0.04), pants, [0.27, 0.75, front]);
    mesh(waist, cache.box(0.08, 0.08, 0.05), gold, [-0.27, 0.56, front + 0.03]);
    mesh(waist, cache.box(0.08, 0.08, 0.05), gold, [0.27, 0.56, front + 0.03]);
  } else {
    mesh(waist, cache.rbox(0.36, 0.08, 0.04, 0.015), shirtDark, [0, 0.96, front]);
  }
  if (a.shirtGraphic !== 'None' || a.wear !== 'Clean') {
    const map = printTexture(a.shirtGraphic, a.wear, a.shirt, seed);
    if (map) {
      const print = mesh(waist, cache.plane(0.84, 0.84), cache.texMat(`print:${a.shirtGraphic}:${a.wear}:${a.shirt}:${seed % 4}`, map, { transparent: true, decal: true }), [0, 0.5, front + 0.004]);
      print.castShadow = false;
      if (a.shirtStyle === 'Jacket') print.scale.set(0.45, 0.6, 1);
    }
  }

  // ---- arms
  const shoulders = [];
  const hands = [];
  [-1, 1].forEach((side) => {
    const sh = new THREE.Group();
    sh.name = side < 0 ? 'LeftShoulder' : 'RightShoulder';
    sh.position.set(side * 0.74, 0.92, 0);
    waist.add(sh);
    const sleeve = a.shirtStyle === 'Tee' || a.shirtStyle === 'Dress' || a.shirtStyle === 'Overalls' ? 0.42 : 0.82;
    const sleeveMat = a.shirtStyle === 'Jacket' ? cache.mat(shade(a.shirt, -0.3), { roughness: 0.6 }) : shirt;
    mesh(sh, cache.rbox(0.46, sleeve, 0.5, R), sleeveMat, [0, -sleeve / 2 + 0.06, 0], null, side < 0 ? 'LeftArm' : 'RightArm');
    mesh(sh, cache.rbox(0.42, 1.0 - sleeve + 0.04, 0.46, R), skin, [0, -sleeve - (1.0 - sleeve) / 2 + 0.06, 0]);
    const hand = new THREE.Group();
    hand.name = side < 0 ? 'LeftHand' : 'RightHand';
    hand.position.set(0, -0.92, 0.05);
    sh.add(hand);
    shoulders.push(sh);
    hands.push(hand);
  });

  // ---- head
  const neck = new THREE.Group();
  neck.name = 'Neck';
  neck.position.set(0, 1.0, 0);
  waist.add(neck);
  mesh(neck, cache.rbox(0.36, 0.12, 0.36, 0.04), skin, [0, 0.03, 0]);
  const headSize = a.accessories.includes('Key Head') ? 0.7 : 0.8;
  mesh(neck, cache.rbox(headSize + 0.04, headSize, headSize, 0.16, 3), skin, [0, 0.44, 0], null, 'Head');
  const face = buildFace(neck, a, cache, headSize);
  buildHair(neck, a, cache, hairM);
  buildAccessories(root, waist, neck, hands, a, cache, { gold, red, white, black });

  root.scale.setScalar(a.height);
  root.userData.rig = {
    appearance: a,
    body,
    waist,
    neck,
    shoulderL: shoulders[0],
    shoulderR: shoulders[1],
    hipL: hips[0],
    hipR: hips[1],
    handL: hands[0],
    handR: hands[1],
    face,
    held: null,
  };
  setExpression(root, a.expression);
  return root;
}

function shade(hex, amount) {
  const c = new THREE.Color(hex);
  const hsl = {};
  c.getHSL(hsl);
  c.setHSL(hsl.h, hsl.s, Math.max(0, Math.min(1, hsl.l + amount)));
  return '#' + c.getHexString();
}

function buildFace(neck, a, cache, headSize) {
  const mat = cache.own(new THREE.MeshStandardMaterial({ transparent: true, roughness: 0.8, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  const plane = new THREE.Mesh(cache.plane(0.64, 0.64), mat);
  plane.name = 'Face';
  plane.position.set(0, 0.44, headSize / 2 + 0.003);
  plane.renderOrder = 2;
  neck.add(plane);
  return { plane, mat, style: a.faceStyle, eyeColor: a.eyeColor, skin: a.skin, expression: 'Neutral', mouth: -1, blink: null };
}

function paintFace(f, mouth, blink) {
  if (f.mouth === mouth && f.blink === blink && f.painted === f.expression) return;
  const tex = faceTexture({ style: f.style, eyeColor: f.eyeColor, skin: f.skin, expression: f.expression, mouth, blink });
  f.mouth = mouth;
  f.blink = blink;
  f.painted = f.expression;
  if (tex && f.mat.map !== tex) {
    const first = !f.mat.map;
    f.mat.map = tex;
    if (first) f.mat.needsUpdate = true;
  }
}

/** Change the facial expression (repaints the face decal). */
export function setExpression(root, expression) {
  const f = root.userData.rig?.face;
  if (!f) return;
  f.expression = EXPRESSIONS.includes(expression) ? expression : 'Neutral';
  paintFace(f, 0, false);
}

function buildHair(neck, a, cache, hairM) {
  const g = new THREE.Group();
  g.name = 'Hair';
  g.position.set(0, 0.44, 0);
  neck.add(g);
  const add = (w, h, d, p, r, rad = 0.06) => mesh(g, cache.rbox(w, h, d, rad), hairM, p, r);
  const ball = (r, p) => mesh(g, cache.sphere(r, 10), hairM, p);
  const cap = (h = 0.2) => add(0.9, h, 0.86, [0, 0.44 - h / 2 + 0.1, -0.01], null, 0.08);
  const back = (h = 0.4) => add(0.9, h, 0.12, [0, 0.4 - h / 2, -0.4], null, 0.05);
  switch (a.hairStyle) {
    case 'Swept Tuft':
      cap(0.24);
      back(0.36);
      add(0.12, 0.3, 0.86, [-0.44, 0.24, -0.02], null, 0.05);
      add(0.12, 0.3, 0.86, [0.44, 0.24, -0.02], null, 0.05);
      // front tufts sweeping up and forward
      add(0.34, 0.2, 0.3, [-0.18, 0.5, 0.3], [-0.5, 0, 0.25]);
      add(0.3, 0.22, 0.28, [0.08, 0.53, 0.32], [-0.6, 0, -0.1]);
      add(0.26, 0.16, 0.26, [0.28, 0.47, 0.3], [-0.4, 0, -0.35]);
      break;
    case 'Messy':
      cap(0.2);
      back(0.34);
      [[-0.3, 0.6, 0.2, 0.4], [-0.05, 0.64, 0.05, -0.2], [0.24, 0.6, 0.18, -0.5], [0.05, 0.58, -0.28, 0.3], [-0.28, 0.56, -0.25, 0.6], [0.3, 0.55, -0.2, -0.7]].forEach(([x, y, z, rz]) => add(0.2, 0.26, 0.2, [x, y, z], [0.2, 0, rz], 0.05));
      break;
    case 'Side Part':
      cap(0.22);
      back(0.42);
      add(0.12, 0.34, 0.86, [-0.44, 0.22, -0.02], null, 0.05);
      add(0.12, 0.34, 0.86, [0.44, 0.22, -0.02], null, 0.05);
      add(0.62, 0.18, 0.3, [0.12, 0.52, 0.3], [-0.3, 0, -0.12]);
      add(0.2, 0.28, 0.1, [-0.36, 0.3, 0.42], [0, 0, 0.15], 0.04);
      break;
    case 'Bangs Bob':
      cap(0.22);
      back(0.62);
      add(0.12, 0.62, 0.84, [-0.45, 0.12, -0.02], null, 0.05);
      add(0.12, 0.62, 0.84, [0.45, 0.12, -0.02], null, 0.05);
      // fringe strands of varied length across the forehead
      [[-0.32, 0.17], [-0.16, 0.2], [0, 0.15], [0.16, 0.21], [0.32, 0.17]].forEach(([x, h], i) => add(0.17, h, 0.1, [x, 0.42 - h / 2, 0.42], [0, 0, (i - 2) * 0.06], 0.04));
      break;
    case 'Long Bangs':
      cap(0.22);
      add(0.92, 1.05, 0.14, [0, -0.08, -0.4], null, 0.06);
      add(0.13, 1.0, 0.84, [-0.45, -0.06, -0.02], null, 0.06);
      add(0.13, 1.0, 0.84, [0.45, -0.06, -0.02], null, 0.06);
      [[-0.28, 0.16], [-0.09, 0.2], [0.1, 0.17], [0.29, 0.2]].forEach(([x, h]) => add(0.2, h, 0.1, [x, 0.42 - h / 2, 0.42], null, 0.04));
      break;
    case 'Twin Tails': {
      cap(0.22);
      back(0.4);
      [[-0.3, 0.17], [-0.1, 0.2], [0.1, 0.18], [0.3, 0.16]].forEach(([x, h]) => add(0.2, h, 0.1, [x, 0.42 - h / 2, 0.42], null, 0.04));
      const tie = cache.mat('#f43f5e');
      [-1, 1].forEach((s) => {
        mesh(g, cache.sphere(0.08, 8), tie, [s * 0.5, 0.3, -0.12]);
        add(0.2, 0.75, 0.22, [s * 0.62, -0.08, -0.14], [0, 0, s * 0.22], 0.08);
      });
      break;
    }
    case 'Bun':
      cap(0.24);
      back(0.36);
      add(0.12, 0.3, 0.84, [-0.44, 0.24, -0.02], null, 0.05);
      add(0.12, 0.3, 0.84, [0.44, 0.24, -0.02], null, 0.05);
      ball(0.22, [0, 0.62, -0.2]);
      break;
    case 'Curly':
      for (let i = 0; i < 14; i++) {
        const a2 = (i / 14) * Math.PI * 2;
        ball(0.16, [Math.cos(a2) * 0.36, 0.42 + (i % 2) * 0.06, Math.sin(a2) * 0.34 - 0.04]);
      }
      ball(0.24, [0, 0.52, -0.05]);
      ball(0.18, [-0.2, 0.5, 0.18]);
      ball(0.18, [0.2, 0.5, 0.18]);
      break;
    case 'Flat Top':
      add(0.88, 0.2, 0.86, [0, 0.46, 0]);
      add(0.88, 0.24, 0.12, [0, 0.3, -0.4]);
      add(0.5, 0.12, 0.08, [-0.12, 0.34, 0.42]);
      break;
    case 'Spiky':
      add(0.88, 0.14, 0.86, [0, 0.44, 0]);
      for (let i = 0; i < 5; i++) mesh(g, cache.cone(0.11, 0.3, 4), hairM, [-0.32 + i * 0.16, 0.62, 0.05 * (i % 2)]);
      break;
    case 'Long':
      add(0.9, 0.18, 0.88, [0, 0.45, 0]);
      add(0.12, 0.95, 0.86, [-0.45, -0.02, 0]);
      add(0.12, 0.95, 0.86, [0.45, -0.02, 0]);
      add(0.9, 1.0, 0.12, [0, -0.05, -0.44]);
      break;
    case 'Bob':
      add(0.9, 0.2, 0.88, [0, 0.44, 0]);
      add(0.12, 0.5, 0.86, [-0.45, 0.15, 0]);
      add(0.12, 0.5, 0.86, [0.45, 0.15, 0]);
      add(0.9, 0.5, 0.12, [0, 0.15, -0.44]);
      break;
    case 'Cap':
      mesh(g, cache.rbox(0.9, 0.22, 0.88, 0.08), cache.mat('#dc2626'), [0, 0.46, 0]);
      mesh(g, cache.rbox(0.62, 0.05, 0.36, 0.02), cache.mat('#dc2626'), [0, 0.38, 0.56]);
      add(0.9, 0.16, 0.12, [0, 0.28, -0.41]);
      break;
    case 'Beanie':
      mesh(g, cache.rbox(0.92, 0.32, 0.9, 0.12), cache.mat('#334155'), [0, 0.48, 0]);
      mesh(g, cache.rbox(0.94, 0.1, 0.92, 0.04), cache.mat('#475569'), [0, 0.34, 0]);
      break;
    case 'Ponytail':
      add(0.9, 0.18, 0.88, [0, 0.45, 0]);
      add(0.9, 0.3, 0.12, [0, 0.3, -0.44]);
      add(0.22, 0.6, 0.22, [0, 0.05, -0.58], [0.3, 0, 0], 0.08);
      break;
    case 'Afro':
      ball(0.42, [0, 0.62, -0.12]);
      ball(0.3, [-0.36, 0.42, -0.16]);
      ball(0.3, [0.36, 0.42, -0.16]);
      ball(0.32, [0, 0.4, -0.38]);
      break;
    case 'Mohawk':
      add(0.18, 0.34, 0.86, [0, 0.55, 0]);
      break;
    case 'Crown Hair':
      add(0.88, 0.18, 0.86, [0, 0.45, 0]);
      mesh(g, cache.box(0.6, 0.1, 0.6), cache.mat('#ffc400', { metalness: 0.3, roughness: 0.5 }), [0, 0.58, 0]);
      break;
    case 'Buzz':
      add(0.86, 0.07, 0.84, [0, 0.42, 0], null, 0.03);
      break;
    default:
      break; // Bald
  }
  return g;
}

function buildAccessories(root, waist, neck, hands, a, cache, m) {
  const head = (geom, mat, p, r) => mesh(neck, geom, mat, [p[0], p[1] + 0.44, p[2]], r);
  for (const acc of a.accessories) {
    if (acc === 'Crown') {
      head(cache.box(0.6, 0.12, 0.6), m.gold, [0, 0.56, 0]);
      for (let i = 0; i < 4; i++) head(cache.cone(0.08, 0.22, 4), m.gold, [-0.24 + i * 0.16, 0.72, 0.24]);
      head(cache.box(0.1, 0.1, 0.04), m.red, [0, 0.58, 0.31]);
    } else if (acc === 'Halo') {
      head(cache.torus(0.28, 0.035), cache.mat('#fde047', { emissive: '#fde047', emissiveIntensity: 0.8 }), [0, 0.76, 0], [Math.PI / 2, 0, 0]);
    } else if (acc === 'Devil Horns') {
      head(cache.cone(0.08, 0.28, 6), m.red, [-0.26, 0.6, 0.1]);
      head(cache.cone(0.08, 0.28, 6), m.red, [0.26, 0.6, 0.1]);
    } else if (acc === 'Santa Hat') {
      head(cache.cone(0.34, 0.6, 10), m.red, [0, 0.76, 0], [0, 0, 0.12]);
      head(cache.rbox(0.92, 0.12, 0.92, 0.05), m.white, [0, 0.48, 0]);
      head(cache.sphere(0.09), m.white, [0.1, 1.06, 0]);
    } else if (acc === 'Sunglasses') {
      head(cache.box(0.64, 0.05, 0.03), m.black, [0, 0.1, 0.42]);
      head(cache.rbox(0.25, 0.15, 0.03, 0.01), m.black, [-0.17, 0.04, 0.43]);
      head(cache.rbox(0.25, 0.15, 0.03, 0.01), m.black, [0.17, 0.04, 0.43]);
    } else if (acc === 'Glasses') {
      const f = cache.mat('#1f2937');
      head(cache.box(0.64, 0.03, 0.03), f, [0, 0.12, 0.42]);
      [-0.18, 0.18].forEach((x) => {
        head(cache.box(0.22, 0.03, 0.03), f, [x, -0.03, 0.42]);
        head(cache.box(0.03, 0.18, 0.03), f, [x - 0.11, 0.05, 0.42]);
        head(cache.box(0.03, 0.18, 0.03), f, [x + 0.11, 0.05, 0.42]);
      });
    } else if (acc === 'Mustache') {
      head(cache.rbox(0.3, 0.06, 0.04, 0.02), cache.mat(a.hairColor), [0, -0.1, 0.42]);
    } else if (acc === 'Beard') {
      head(cache.rbox(0.82, 0.3, 0.12, 0.05), cache.mat(a.hairColor), [0, -0.3, 0.38]);
    } else if (acc === 'Headphones') {
      const hp = cache.mat('#0f172a');
      head(cache.rbox(0.94, 0.08, 0.14, 0.03), hp, [0, 0.5, 0]);
      head(cache.rbox(0.1, 0.28, 0.28, 0.04), hp, [-0.47, 0.05, 0]);
      head(cache.rbox(0.1, 0.28, 0.28, 0.04), hp, [0.47, 0.05, 0]);
    } else if (acc === 'Key Head') {
      head(cache.torus(0.18, 0.05), m.gold, [0, 0.62, 0]);
    } else if (acc === 'Tree Hat') {
      head(cache.cone(0.42, 0.85, 10), cache.mat('#16a34a'), [0, 0.9, 0]);
      head(cache.sphere(0.06, 6), m.red, [-0.18, 0.78, 0.2]);
      head(cache.sphere(0.06, 6), m.gold, [0.16, 0.92, 0.18]);
    } else if (acc === 'Angel Wings') {
      mesh(waist, cache.rbox(0.7, 0.9, 0.06, 0.03), m.white, [-0.42, 0.65, -0.36], [0, 0.4, 0.2]);
      mesh(waist, cache.rbox(0.7, 0.9, 0.06, 0.03), m.white, [0.42, 0.65, -0.36], [0, -0.4, -0.2]);
    } else if (acc === 'Backpack') {
      mesh(waist, cache.rbox(0.8, 0.8, 0.3, 0.08), cache.mat('#ef4444'), [0, 0.5, -0.42]);
      mesh(waist, cache.rbox(0.6, 0.3, 0.1, 0.04), cache.mat('#b91c1c'), [0, 0.35, -0.62]);
    } else if (acc === 'Cape') {
      mesh(waist, cache.box(1.1, 1.6, 0.05), m.red, [0, 0.2, -0.3], [0.08, 0, 0]);
    } else if (acc === 'Tie') {
      mesh(waist, cache.box(0.12, 0.5, 0.04), m.red, [0, 0.66, 0.27]);
    } else if (acc === 'Police Badge') {
      mesh(waist, cache.box(0.16, 0.18, 0.04), m.gold, [-0.26, 0.74, 0.27]);
    } else if (acc === 'Sword') {
      const blade = new THREE.Group();
      blade.name = 'Sword';
      mesh(blade, cache.box(0.08, 1.0, 0.04), cache.mat('#cbd5e1', { metalness: 0.6, roughness: 0.3 }), [0, 0.5, 0]);
      mesh(blade, cache.box(0.3, 0.06, 0.1), m.gold, [0, 0, 0]);
      blade.rotation.x = Math.PI / 2;
      hands[1].add(blade);
    }
  }
}

/** Expressions, blinking and the talking mouth; called every frame. */
export function updateFace(root, time, talkLevel, blinkSeed = 0) {
  const f = root.userData.rig?.face;
  if (!f) return;
  const blink = ((time + blinkSeed) % 3.7) < 0.12;
  const mouth = talkLevel > 0.02 ? (talkLevel < 0.25 ? 1 : talkLevel < 0.55 ? 2 : 3) : 0;
  paintFace(f, mouth, blink);
}

// ----------------------------------------------------------------- GLB models

const gltfCache = new Map();
/**
 * Load a licensed GLB/GLTF avatar. Its embedded clips are kept so the
 * animator can play clips named idle/walk/run/... when they exist.
 */
export async function loadGLBCharacter(url, appearance) {
  if (!gltfCache.has(url)) {
    gltfCache.set(url, new GLTFLoader().loadAsync(url));
  }
  let gltf;
  try {
    gltf = await gltfCache.get(url);
  } catch (error) {
    gltfCache.delete(url);
    throw new Error(`Could not load model ${url}: ${error.message || error}`);
  }
  const root = new THREE.Group();
  root.name = appearance?.name || 'Model';
  const model = gltf.scene.clone(true);
  model.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  const box = new THREE.Box3().setFromObject(model);
  const h = Math.max(0.01, box.max.y - box.min.y);
  model.scale.setScalar(3 / h);
  model.position.y = -box.min.y * (3 / h);
  root.add(model);
  root.userData.kind = 'character';
  root.userData.characterId = appearance?.id;
  root.userData.glb = { model, clips: gltf.animations || [], mixer: new THREE.AnimationMixer(model), actions: {} };
  return root;
}

// CharacterFactory: BLOXSTASH ROBLOX AVATAR STYLE V1 (2026-12-08), the one character builder every video uses.
// Original Roblox-story avatars (roblox-in-this-town: characters_and_faces.md; never other creators' avatars):
//   - jointed R15-style rig: hips > lower torso + chest; shoulder > upper arm > elbow > forearm > hand;
//     hip > thigh > knee > shin > foot; neck > head. Groups armL/armR/legL/legR stay the shoulder/hip joints, so
//     every existing pose keeps working; elbowL/R and kneeL/R add the bends.
//   - softened block parts (rounded boxes), clothing as its own geometry layer with UV-mapped patterns, volumetric
//     hair, five head presets, accessories attached to the joint they belong to (watch on the forearm, mask on the head).
//   - archetypes: "story" (default Roblox Story Character), "modern", "classic" (the old six-block look, kept so saved
//     characters render exactly as before until you convert them) and "creature" (giants, zombies, monsters).
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { box, toon, canvasTex, geo, ink, INK, STYLE, RAMP, tint } from "./kit";

export const CHARACTER_STYLE = { id: "bloxstash-roblox-avatar-v1", name: "BloxStash Roblox Story Character", defaultArchetype: "story" as const };

// soft square-ish contact shadow under each character (strong grounding)
let blobTex: THREE.Texture | null = null;
const blob = () => {
  if (!blobTex) blobTex = canvasTex(128, 128, (g) => {
    const r = g.createRadialGradient(64, 64, 8, 64, 64, 62);
    r.addColorStop(0, "rgba(20,14,10,0.62)"); r.addColorStop(0.55, "rgba(20,14,10,0.34)"); r.addColorStop(1, "rgba(20,14,10,0)");
    g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, opacity: 0.35 + 0.65 * STYLE.shadow }));
  m.rotation.x = -Math.PI / 2; m.position.y = 0.03; m.renderOrder = 1;
  return m;
};

// ------------------------------------------------------------------ faces
export type Expr = "neutral" | "smile" | "smug" | "grin" | "suspicious" | "proud" | "shocked" | "awe" | "nervous" | "bored" | "wink" | "worried"
  | "happy" | "sad" | "angry" | "scared" | "surprised" | "confused" | "laughing" | "crying" | "evil" | "excited";
type Mouth = "line" | "smile" | "big" | "smirk" | "o" | "frown" | "wavy" | "talk" | "grit" | "laugh" | "evil" | "wobble";
type ExSpec = { brow: [number, number]; mouth: Mouth; eye: number; py: number; px: number; sweat?: boolean; wink?: boolean; heavy?: boolean; closed?: boolean; tears?: boolean; tilt?: number };
const EX: Record<Expr, ExSpec> = {
  neutral: { brow: [0, 0], mouth: "line", eye: 1, py: 0, px: 0 },
  smile: { brow: [-4, 0], mouth: "smile", eye: 1, py: 0, px: 0 },
  happy: { brow: [-6, -2], mouth: "smile", eye: 1, py: 0, px: 0 },
  smug: { brow: [6, -6], mouth: "smirk", eye: 0.9, py: 0, px: 0, heavy: true },
  grin: { brow: [-8, -2], mouth: "big", eye: 1.05, py: 0, px: 0 },
  excited: { brow: [-14, -8], mouth: "big", eye: 1.2, py: -2, px: 0 },
  suspicious: { brow: [10, -4], mouth: "smirk", eye: 0.75, py: 0, px: -6, heavy: true },
  proud: { brow: [-8, -4], mouth: "big", eye: 0.9, py: 0, px: 0, heavy: true },
  shocked: { brow: [-16, -16], mouth: "o", eye: 1.25, py: 0, px: 0 },
  surprised: { brow: [-16, -14], mouth: "o", eye: 1.2, py: 0, px: 0 },
  awe: { brow: [-14, -10], mouth: "o", eye: 1.15, py: -12, px: 0 },
  nervous: { brow: [-12, 6], mouth: "wavy", eye: 1, py: 0, px: 0, sweat: true },
  scared: { brow: [-14, 10], mouth: "wobble", eye: 1.3, py: 0, px: 0, sweat: true },
  bored: { brow: [2, 2], mouth: "line", eye: 0.8, py: 2, px: 0, heavy: true },
  wink: { brow: [-6, -2], mouth: "smirk", eye: 1, py: 0, px: 0, wink: true },
  worried: { brow: [-14, 8], mouth: "frown", eye: 1.05, py: 0, px: 0 },
  sad: { brow: [-12, 10], mouth: "frown", eye: 0.9, py: 4, px: 0 },
  crying: { brow: [-14, 12], mouth: "wobble", eye: 0.85, py: 4, px: 0, tears: true, closed: true },
  angry: { brow: [14, -10], mouth: "grit", eye: 0.85, py: 2, px: 0 },
  confused: { brow: [-12, 4], mouth: "wavy", eye: 1, py: 0, px: 4, tilt: 1 },
  laughing: { brow: [-10, -4], mouth: "laugh", eye: 1, py: 0, px: 0, closed: true },
  evil: { brow: [16, -12], mouth: "evil", eye: 0.8, py: 2, px: 0, heavy: true },
};
const faceCache = new Map<string, THREE.Texture>();
export const faceTex = (skin: string, e: Expr, talk: boolean, blink: boolean, creature = false) => {
  const k = `${skin}|${e}|${talk}|${blink}|${creature}`;
  if (faceCache.has(k)) return faceCache.get(k)!;
  const S = 256, p = EX[e] || EX.neutral;
  const t = canvasTex(S, S, (g) => {
    g.fillStyle = skin; g.fillRect(0, 0, S, S);
    g.fillStyle = INK; g.strokeStyle = INK; g.lineCap = "round"; g.lineJoin = "round";
    const eyes = [[86, 112], [170, 112]];
    eyes.forEach(([x, y], i) => {
      const closed = blink || p.closed || (p.wink && i === 1);
      if (creature) { // sunken dark sockets with small bright pupils
        g.fillStyle = "rgba(20,10,10,0.85)"; g.beginPath(); g.ellipse(x, y, 22, 18, 0, 0, Math.PI * 2); g.fill();
        if (!closed) { g.fillStyle = "#f5e9a8"; g.beginPath(); g.arc(x + p.px * 0.5, y + 2, 5, 0, Math.PI * 2); g.fill(); }
        g.fillStyle = INK; return;
      }
      if (closed) { g.lineWidth = 9; g.beginPath(); g.moveTo(x - 16, y + (p.mouth === "laugh" ? 10 : 4)); g.quadraticCurveTo(x, y + (p.mouth === "laugh" ? -6 : 12), x + 16, y + (p.mouth === "laugh" ? 10 : 4)); g.stroke(); return; }
      g.beginPath(); g.ellipse(x + p.px, y + p.py, 12 * p.eye, 18 * p.eye, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#ffffff"; g.beginPath(); g.arc(x + p.px - 3.5, y + p.py - 7, 3.8, 0, Math.PI * 2); g.fill(); g.fillStyle = INK;
      if (p.heavy) { g.fillStyle = skin; g.fillRect(x - 24, y + p.py - 30, 48, 20); g.fillStyle = INK; g.lineWidth = 6; g.beginPath(); g.moveTo(x - 17, y + p.py - 10); g.lineTo(x + 17, y + p.py - 10); g.stroke(); }
    });
    eyes.forEach(([x], i) => {
      const s = i === 0 ? 1 : -1;
      const tilt = p.tilt && i === 1 ? -10 : 0;
      const inner = 72 + p.brow[0] + tilt, outer = 72 + p.brow[1] + tilt;
      const xi = x + 14 * s, xo = x - 17 * s;
      g.beginPath(); g.moveTo(xo, outer + 2); g.lineTo(xi, inner + 2); g.lineTo(xi, inner + (creature ? 12 : 9)); g.lineTo(xo, outer + (creature ? 12 : 9)); g.closePath(); g.fill();
    });
    const my = 178, m: Mouth = talk ? "talk" : creature && p.mouth === "line" ? "grit" : p.mouth;
    g.lineWidth = 9;
    if (m === "line") { g.beginPath(); g.moveTo(104, my); g.lineTo(152, my); g.stroke(); }
    if (m === "smile") { g.beginPath(); g.moveTo(96, my - 6); g.quadraticCurveTo(128, my + 22, 160, my - 6); g.stroke(); }
    if (m === "smirk") { g.beginPath(); g.moveTo(100, my + 2); g.quadraticCurveTo(140, my + 10, 162, my - 12); g.stroke(); }
    if (m === "frown") { g.beginPath(); g.moveTo(100, my + 10); g.quadraticCurveTo(128, my - 10, 156, my + 10); g.stroke(); }
    if (m === "wavy" || m === "wobble") { const a = m === "wobble" ? 16 : 12; g.beginPath(); g.moveTo(94, my); g.bezierCurveTo(108, my - a, 116, my + a, 128, my); g.bezierCurveTo(140, my - a, 150, my + a, 162, my); g.stroke(); }
    if (m === "grit") { g.fillStyle = "#ffffff"; g.fillRect(98, my - 10, 60, 20); g.strokeRect(98, my - 10, 60, 20); g.lineWidth = 4; for (let x = 113; x < 158; x += 15) { g.beginPath(); g.moveTo(x, my - 10); g.lineTo(x, my + 10); g.stroke(); } g.fillStyle = INK; }
    if (m === "evil") { g.beginPath(); g.moveTo(88, my - 12); g.quadraticCurveTo(128, my + 26, 168, my - 12); g.quadraticCurveTo(128, my + 8, 88, my - 12); g.fill(); }
    if (m === "big" || m === "talk" || m === "laugh") {
      g.beginPath();
      if (m === "talk") g.ellipse(128, my + 2, 20, 17, 0, 0, Math.PI * 2);
      else { g.moveTo(90, my - 14); g.lineTo(166, my - 14); g.quadraticCurveTo(164, my + (m === "laugh" ? 40 : 30), 128, my + (m === "laugh" ? 42 : 32)); g.quadraticCurveTo(92, my + (m === "laugh" ? 40 : 30), 90, my - 14); }
      g.fill();
      g.fillStyle = m === "talk" ? "#c8495a" : "#ffffff";
      if (m === "talk") { g.beginPath(); g.ellipse(128, my + 10, 11, 6, 0, 0, Math.PI * 2); g.fill(); } else g.fillRect(98, my - 10, 60, 10);
      if (m === "laugh") { g.fillStyle = "#c8495a"; g.beginPath(); g.ellipse(128, my + 24, 18, 9, 0, 0, Math.PI * 2); g.fill(); }
      g.fillStyle = INK;
    }
    if (m === "o") { g.beginPath(); g.ellipse(128, my + 4, 16, 22, 0, 0, Math.PI * 2); g.fill(); }
    if (p.sweat) { g.fillStyle = "#7cc7ff"; g.strokeStyle = INK; g.lineWidth = 4; g.beginPath(); g.moveTo(206, 60); g.quadraticCurveTo(222, 92, 206, 98); g.quadraticCurveTo(190, 92, 206, 60); g.fill(); g.stroke(); }
    if (p.tears) { g.fillStyle = "#7cc7ff"; for (const x of [80, 176]) { g.fillRect(x - 6, 124, 12, 60); g.beginPath(); g.arc(x, 186, 8, 0, Math.PI * 2); g.fill(); } }
  });
  faceCache.set(k, t);
  return t;
};

// ------------------------------------------------------------------ look (what the library stores)
export type Archetype = "story" | "modern" | "classic" | "creature";
export type HeadShape = "classic" | "wide" | "tall" | "stylized" | "creature";
export type Top = "tshirt" | "shirt" | "hoodie" | "jacket" | "suit" | "sweater" | "dress" | "uniform" | "armor";
export type Bottom = "pants" | "jeans" | "shorts" | "skirt";
export type Pattern = "none" | "stripes" | "plaid" | "floral" | "knit";
export type Look = {
  skin: string; shirt: string; pants: string; hair: string; hat: string; hat2?: string;
  hairStyle?: "short" | "pony" | "messy" | "bald" | "bob" | "spiky" | "long" | "curly" | "swept" | "bun" | "afro" | "straight";
  apron?: string; sash?: string; hatW?: number;
  cap?: string; glasses?: boolean; backpack?: string; headphones?: string; tie?: string; jacket?: string; shoes?: string;
  build?: "classic" | "slim" | "broad";
  // Roblox avatar style v1
  archetype?: Archetype; head?: HeadShape; top?: Top; bottom?: Bottom; pattern?: Pattern; accent?: string;
  boots?: boolean; height?: number; necklace?: string; mask?: string; watch?: string; topHat?: string;
  styleVersion?: number;
};
export const HAT_H = 0.55;

// ------------------------------------------------------------------ geometry + materials
const rgeo = new Map<string, THREE.BufferGeometry>();
const rounded = (w: number, h: number, d: number, r: number) => {
  const k = `${w}|${h}|${d}|${r}`;
  if (!rgeo.has(k)) rgeo.set(k, new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2 - 0.001, h / 2 - 0.001, d / 2 - 0.001)));
  return rgeo.get(k)!;
};
/** rounded block with an ink hull; color may be a material (patterned cloth) */
const part = (parent: THREE.Object3D, w: number, h: number, d: number, color: string | THREE.Material, x = 0, y = 0, z = 0, r = 0.08, t: number | false = 0.04) => {
  const mat = typeof color === "string" ? toon(color) : color;
  const m = new THREE.Mesh(rounded(w, h, d, r), mat);
  m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true;
  if (t !== false) ink(m, w, h, d, t);
  parent.add(m);
  return m;
};
const patCache = new Map<string, THREE.Material>();
/** cloth material: plain toon, or a UV-mapped pattern texture drawn in the cloth's own colours */
const cloth = (base: string, pattern: Pattern = "none", accent?: string): string | THREE.Material => {
  if (!pattern || pattern === "none") return base;
  const k = `${base}|${pattern}|${accent}`;
  if (patCache.has(k)) return patCache.get(k)!;
  const a = accent || shade(base, 0.72);
  const t = canvasTex(128, 128, (g) => {
    g.fillStyle = base; g.fillRect(0, 0, 128, 128);
    g.fillStyle = a; g.strokeStyle = a;
    if (pattern === "stripes") for (let y = 0; y < 128; y += 32) g.fillRect(0, y, 128, 14);
    if (pattern === "plaid") { g.globalAlpha = 0.55; for (let i = 0; i < 128; i += 32) { g.fillRect(i, 0, 12, 128); g.fillRect(0, i, 128, 12); } g.globalAlpha = 1; }
    if (pattern === "knit") { g.lineWidth = 6; for (let x = -32; x < 160; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 32, 64); g.lineTo(x, 128); g.stroke(); g.beginPath(); g.moveTo(x + 32, 0); g.lineTo(x, 64); g.lineTo(x + 32, 128); g.stroke(); } }
    if (pattern === "floral") for (let y = 16; y < 128; y += 42) for (let x = (y % 84 ? 16 : 37); x < 128; x += 42) { for (let i = 0; i < 5; i++) { g.beginPath(); g.arc(x + Math.cos(i * 1.256) * 7, y + Math.sin(i * 1.256) * 7, 6, 0, Math.PI * 2); g.fill(); } g.fillStyle = "#f6d36a"; g.beginPath(); g.arc(x, y, 4, 0, Math.PI * 2); g.fill(); g.fillStyle = a; }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1.5, 1.5);
  const m = new THREE.MeshToonMaterial({ color: "#ffffff", map: t, gradientMap: RAMP });
  patCache.set(k, m);
  return m;
};

/** a skirt or dress hem: a box whose bottom is wider than its top (real flare, square corners, ink hull) */
const flare = (w: number, h: number, d: number, k: number, mat: THREE.Material) => {
  const g = new THREE.BoxGeometry(w, h, d, 1, 1, 1);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) if (pos.getY(i) < 0) { pos.setX(i, pos.getX(i) * k); pos.setZ(i, pos.getZ(i) * k); }
  pos.needsUpdate = true; g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat); m.castShadow = true; m.receiveShadow = true;
  const o = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: INK, side: THREE.BackSide })); o.scale.set(1.03, 1.03, 1.05); m.add(o);
  return m;
};

export class Char {
  root = new THREE.Group();
  hips = new THREE.Group();
  chest = new THREE.Group();   // upper body, twists and leans
  head = new THREE.Group();
  armL = new THREE.Group(); armR = new THREE.Group();     // shoulders
  elbowL = new THREE.Group(); elbowR = new THREE.Group();
  legL = new THREE.Group(); legR = new THREE.Group();     // hips
  kneeL = new THREE.Group(); kneeR = new THREE.Group();
  hat = new THREE.Group();
  blocks: THREE.Mesh[] = [];
  faceMat: THREE.MeshToonMaterial;
  prop = new THREE.Group(); // held in the right hand
  seat: THREE.Mesh;          // a block stool, shown only while the character sits
  look: Look;
  archetype: Archetype;
  chestBase = 0;
  constructor(look: Look, maxHat = 24) {
    this.look = look;
    const L = look;
    const A: Archetype = L.archetype || CHARACTER_STYLE.defaultArchetype;
    this.archetype = A;
    this.root.add(this.hips);
    const sh = blob(); sh.scale.set(3.3, 2.2, 1); this.root.add(sh);
    this.seat = box(this.root, 2.1, 1.05, 1.5, "#9a6a3e", 0, 0.525, -0.35, 0.04); this.seat.visible = false;
    this.hips.add(this.chest);
    if (A === "classic") this.buildClassic(L);
    else this.buildAvatar(L, A);
    this.chestBase = this.chest.rotation.x;
    this.head.scale.multiplyScalar(STYLE.head); // "character proportions" knob (1 = as designed)
    const hgt = Math.max(0.85, Math.min(1.25, L.height || (A === "creature" ? 1.2 : 1)));
    this.root.scale.setScalar(hgt);
    // hat stack (the town's block-hat rule; hidden unless a story uses it)
    this.head.add(this.hat);
    const hw = L.hatW ?? 1.36;
    for (let i = 0; i < maxHat; i++) {
      const c = i % 2 ? (L.hat2 ?? shade(L.hat || "#888888", 0.86)) : (L.hat || "#888888");
      const b = box(this.hat, hw, HAT_H, hw, c, 0, HAT_H / 2 + i * HAT_H, 0, 0.04);
      b.visible = false;
      this.blocks.push(b);
    }
  }

  /** the old six-block look, unchanged, so saved characters render as before until converted */
  private buildClassic(L: Look) {
    const bw = L.build === "slim" ? 0.88 : L.build === "broad" ? 1.12 : 1;
    for (const [g, k, x] of [[this.legL, this.kneeL, -0.5 * bw], [this.legR, this.kneeR, 0.5 * bw]] as const) {
      g.position.set(x, 2, 0); this.hips.add(g);
      box(g, 0.98 * bw, 1.0, 1, L.pants, 0, -0.5, 0);
      k.position.set(0, -1.0, 0); g.add(k);
      box(k, 0.98 * bw, 1.0, 1, L.pants, 0, -0.5, 0);
      if (L.shoes) box(k, 1.0 * bw, 0.32, 1.06, L.shoes, 0, -0.84, 0.02, 0.03);
    }
    box(this.chest, 2 * bw, 2, 1, L.shirt, 0, 3, 0);
    if (L.jacket) { box(this.chest, 0.62 * bw, 2.02, 1.05, L.jacket, -0.7 * bw, 3, 0, 0.03); box(this.chest, 0.62 * bw, 2.02, 1.05, L.jacket, 0.7 * bw, 3, 0, 0.03); box(this.chest, 2.02 * bw, 2.02, 0.2, L.jacket, 0, 3, -0.43, 0.03); }
    if (L.tie) box(this.chest, 0.26, 1.3, 0.06, L.tie, 0, 3.25, 0.53, 0.02);
    if (L.backpack) box(this.chest, 1.5 * bw, 1.6, 0.6, L.backpack, 0, 3.05, -0.8, 0.04);
    if (L.apron) box(this.chest, 1.5, 1.7, 0.06, L.apron, 0, 2.8, 0.53, 0.03);
    if (L.sash) { const s = box(this.chest, 0.42, 2.6, 1.08, L.sash, 0, 3, 0, 0.03); s.rotation.z = 0.75; }
    for (const [g, e, x] of [[this.armL, this.elbowL, -1.5 * bw], [this.armR, this.elbowR, 1.5 * bw]] as const) {
      g.position.set(x, 3.9, 0); this.chest.add(g);
      box(g, 0.98, 1.0, 1, L.jacket || L.shirt, 0, -0.4, 0);
      e.position.set(0, -0.9, 0); g.add(e);
      box(e, 0.98, 1.0, 1, L.jacket || L.shirt, 0, -0.5, 0);
      box(e, 0.99, 0.5, 1.01, L.skin, 0, -0.78, 0, false);
    }
    this.armR.add(this.prop); this.prop.position.set(0, -1.9, 0.3);
    this.head.position.set(0, 4, 0); this.chest.add(this.head);
    this.faceMat = new THREE.MeshToonMaterial({ color: "#ffffff", gradientMap: RAMP });
    const sk = toon(L.skin);
    const hm = new THREE.Mesh(geo(1.25, 1.25, 1.25), [sk, sk, sk, sk, this.faceMat, sk]);
    hm.position.y = 0.625; hm.castShadow = true; ink(hm, 1.25, 1.25, 1.25, 0.04);
    this.head.add(hm);
    this.hair(L, 1.25, 1.25, 1.25);
    this.accessories(L, 1.25, 1.25);
    this.hat.position.y = L.hairStyle === "messy" ? 2.05 : L.cap ? 1.64 : 1.42;
  }

  /** Roblox Story Character (default), Modern and Creature: jointed, clothed, rounded */
  private buildAvatar(L: Look, A: Archetype) {
    const cre = A === "creature", mod = A === "modern";
    const bw = (L.build === "slim" ? 0.9 : L.build === "broad" ? 1.14 : 1) * (cre ? 1.1 : 1);
    const top: Top = L.top || (L.jacket ? "jacket" : L.tie ? "suit" : "tshirt");
    const bottom: Bottom = L.bottom || "pants";
    const pat = L.pattern || "none";
    const shirt = cloth(L.shirt, pat, L.accent);
    const outer = top === "jacket" || top === "suit" ? (L.jacket || shade(L.shirt, 0.55)) : null;
    const pants = cloth(L.pants, bottom === "jeans" ? "none" : "none");
    const skin = L.skin;
    const limb = (cre ? 0.78 : mod ? 0.82 : 0.9) * bw; // limb thickness
    const legLen = cre ? 1.25 : 1.0, armLen = cre ? 1.35 : 1.0;

    // ---- legs: thigh (hip joint) > knee > shin > foot
    for (const [g, k, x] of [[this.legL, this.kneeL, -0.49 * bw], [this.legR, this.kneeR, 0.49 * bw]] as const) {
      g.position.set(x, 2, 0); this.hips.add(g);
      const thighCol = bottom === "skirt" ? skin : pants;
      part(g, limb, legLen + 0.05, limb, thighCol, 0, -legLen / 2, 0, 0.1);
      if (bottom === "jeans") part(g, limb + 0.02, 0.06, limb + 0.02, shade(L.pants, 0.7), 0, -0.12, 0, 0.02, false); // belt line
      k.position.set(0, -legLen, 0); g.add(k);
      const shin = bottom === "shorts" || bottom === "skirt" ? skin : pants;
      part(k, limb * 0.96, 0.78, limb * 0.96, shin, 0, -0.39, 0, 0.1);
      const boot = L.boots;
      part(k, limb * 1.02, boot ? 0.5 : 0.26, limb * 1.25, L.shoes || (boot ? "#3a2a20" : "#2b2b33"), 0, boot ? -0.66 : -0.82, 0.1, 0.08, 0.035);
      if (!boot && !L.shoes) part(k, limb * 1.04, 0.07, limb * 1.28, "#f2f2f2", 0, -0.94, 0.1, 0.02, false); // sneaker sole
    }
    // compensate shin/foot so feet touch y=0 at rest
    const legDrop = legLen + 0.95;
    this.hips.position.y = 0;
    this.legL.position.y = this.legR.position.y = legDrop;

    // ---- torso: lower (belt/hips) + chest, slightly tapered, clothing as its own layer
    const ty = legDrop; // hip height
    part(this.hips, 1.86 * bw, 0.62, 0.98, bottom === "skirt" || top === "dress" ? shirt : pants, 0, ty + 0.25, 0, 0.1);
    if (bottom === "jeans" || bottom === "pants") part(this.hips, 1.9 * bw, 0.14, 1.0, shade(L.pants, 0.6), 0, ty + 0.52, 0, 0.04, false); // belt
    const cy = ty + 0.55;          // chest base
    const chestH = cre ? 1.6 : 1.45, chestW = 2.0 * bw;
    this.chest.position.set(0, cy, 0);
    part(this.chest, chestW, chestH, 1.02, shirt, 0, chestH / 2, 0, 0.12);
    if (top === "dress") { const sk = flare(1.9 * bw, 1.25, 1.0, 1.28, typeof shirt === "string" ? toon(shirt) : shirt); sk.position.set(0, ty - 0.38, 0); this.hips.add(sk); }
    else if (bottom === "skirt") { const sk = flare(1.9 * bw, 0.85, 1.0, 1.2, toon(L.pants)); sk.position.set(0, ty - 0.12, 0); this.hips.add(sk); }
    if (top === "hoodie") {
      part(this.chest, chestW * 0.62, 0.5, 0.08, shade(L.shirt, 0.85), 0, 0.42, 0.53, 0.04, 0.02);           // front pocket
      part(this.chest, 1.25, 0.55, 0.5, shade(L.shirt, 0.92), 0, chestH + 0.05, -0.55, 0.15, 0.03);         // hood
      for (const x of [-0.18, 0.18]) part(this.chest, 0.06, 0.5, 0.06, "#f4f1ea", x, chestH - 0.35, 0.54, 0.02, false); // strings
    }
    if (top === "shirt" || top === "uniform") {
      part(this.chest, 0.08, chestH - 0.2, 0.04, shade(L.shirt, 0.8), 0, chestH / 2 - 0.05, 0.52, 0.02, false);  // button line
      for (const x of [-0.3, 0.3]) { const c = part(this.chest, 0.5, 0.2, 0.1, "#f4f1ea", x, chestH - 0.08, 0.5, 0.03, 0.02); c.rotation.z = x < 0 ? -0.35 : 0.35; } // collar
      if (top === "uniform") part(this.chest, 0.36, 0.3, 0.05, L.accent || "#e2b33c", -0.55, chestH - 0.45, 0.52, 0.04, 0.02); // badge
    }
    if (outer) {
      // open jacket / suit coat over the shirt: two front panels, back panel, lapels for a suit
      for (const sx of [-1, 1]) part(this.chest, chestW * 0.36, chestH + 0.04, 1.08, outer, sx * chestW * 0.33, chestH / 2, 0, 0.1, 0.03);
      part(this.chest, chestW + 0.04, chestH + 0.04, 0.3, outer, 0, chestH / 2, -0.4, 0.1, 0.03);
      if (top === "suit") { for (const sx of [-1, 1]) { const l = part(this.chest, 0.22, 0.8, 0.08, shade(outer, 0.8), sx * 0.3, chestH - 0.45, 0.55, 0.03, 0.02); l.rotation.z = sx * 0.35; } part(this.chest, 0.24, 1.0, 0.07, L.tie || "#a8322e", 0, chestH - 0.6, 0.56, 0.04, 0.02); }
    } else if (L.tie) part(this.chest, 0.24, 1.0, 0.07, L.tie, 0, chestH - 0.6, 0.55, 0.04, 0.02);
    if (top === "armor") { part(this.chest, chestW + 0.12, chestH * 0.7, 1.14, "#9aa3ad", 0, chestH * 0.55, 0, 0.12, 0.04); for (const sx of [-1, 1]) part(this.chest, 0.9, 0.35, 1.2, "#b8c0c8", sx * (chestW / 2 + 0.2), chestH - 0.05, 0, 0.12, 0.04); }
    if (L.apron) part(this.chest, chestW * 0.72, chestH * 1.1, 0.06, L.apron, 0, chestH * 0.45, 0.53, 0.03, 0.02);
    if (L.sash) { const s = part(this.chest, 0.36, chestH * 1.45, 1.1, L.sash, 0, chestH / 2, 0, 0.05, 0.03); s.rotation.z = 0.7; }
    if (L.backpack) part(this.chest, 1.4 * bw, 1.3, 0.55, L.backpack, 0, chestH / 2, -0.78, 0.15, 0.04);
    if (L.necklace) { const n = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.05, 6, 16), toon(L.necklace, 0.2)); n.position.set(0, chestH - 0.18, 0.48); n.scale.y = 0.7; this.chest.add(n); }
    if (cre) this.chest.rotation.x = 0.18; // hunched silhouette

    // ---- arms: shoulder > upper arm > elbow > forearm > hand
    const sleeveLong = top !== "tshirt" && top !== "dress";
    const sleeve = outer || shirt;
    for (const [g, e, sx] of [[this.armL, this.elbowL, -1], [this.armR, this.elbowR, 1]] as const) {
      g.position.set(sx * (chestW / 2 + limb * 0.52), chestH - 0.22, 0); this.chest.add(g);
      part(g, limb, armLen * 0.52 + 0.1, limb, sleeve, 0, -armLen * 0.26 + 0.05, 0, 0.1);
      e.position.set(0, -armLen * 0.52, 0); g.add(e);
      part(e, limb * 0.94, armLen * 0.46, limb * 0.94, sleeveLong ? sleeve : skin, 0, -armLen * 0.23, 0, 0.1);
      part(e, limb * 0.86, 0.42, limb * 0.86, skin, 0, -armLen * 0.46 - 0.2, 0, 0.12, 0.03);   // hand
      if (L.watch && sx < 0) part(e, limb * 1.0, 0.12, limb * 1.0, L.watch, 0, -armLen * 0.42, 0, 0.03, false);
    }
    this.elbowR.add(this.prop); this.prop.position.set(0, -armLen * 0.46 - 0.35, 0.3);

    // ---- neck + head (five shapes)
    const hs: HeadShape = L.head || (cre ? "creature" : "classic");
    const [hw, hh, hd, hr] = { classic: [1.3, 1.25, 1.25, 0.12], wide: [1.5, 1.2, 1.25, 0.12], tall: [1.18, 1.42, 1.2, 0.12], stylized: [1.36, 1.3, 1.3, 0.26], creature: [1.15, 1.6, 1.25, 0.2] }[hs] as number[];
    part(this.chest, 0.6, 0.22, 0.6, skin, 0, chestH + 0.08, 0, 0.05, false);
    this.head.position.set(0, chestH + 0.16, 0); this.chest.add(this.head);
    const sk = toon(skin);
    this.faceMat = new THREE.MeshToonMaterial({ color: "#ffffff", gradientMap: RAMP });
    const hm = new THREE.Mesh(rounded(hw, hh, hd, hr), sk);
    hm.position.y = hh / 2; hm.castShadow = true; ink(hm, hw, hh, hd, 0.04);
    this.head.add(hm);
    const face = new THREE.Mesh(new THREE.PlaneGeometry(hw * 0.86, hh * 0.86), this.faceMat); // face sits on the flat front
    face.position.set(0, hh / 2, hd / 2 + 0.004); this.head.add(face);
    if (cre) { part(this.head, hw * 0.5, 0.26, 0.3, shade(skin, 0.8), 0, hh * 0.3, hd / 2 + 0.05, 0.05, 0.02); } // jaw ridge
    this.hair(L, hw, hh, hd);
    this.accessories(L, hw, hh);
    this.hat.position.y = hh + (L.hairStyle === "afro" ? 0.6 : L.cap ? 0.39 : 0.2);
  }

  /** volumetric hair over a head of size w x h x d (head origin at its base) */
  private hair(L: Look, w: number, h: number, d: number) {
    const hs = L.hairStyle ?? "short";
    if (hs === "bald") return;
    const c = L.hair, H = this.head, top = h;
    const cap = (th = 0.3) => part(H, w + 0.1, th, d + 0.1, c, 0, top + th / 2 - 0.08, 0, 0.1, 0.035);
    const back = (len = 0.9) => part(H, w + 0.1, len, 0.22, c, 0, top - len / 2, -d / 2 - 0.02, 0.06, 0.035);
    const sides = (len = 0.55) => { for (const sx of [-1, 1]) part(H, 0.18, len, d * 0.8, c, sx * (w / 2 + 0.02), top - len / 2, -0.08, 0.05, 0.03); };
    const fringe = (n = 3, len = 0.28, slant = 0) => { for (let i = 0; i < n; i++) { const x = (i - (n - 1) / 2) * (w / n); const b = part(H, w / n + 0.02, len, 0.18, c, x, top - len / 2 + 0.04, d / 2 + 0.02, 0.05, 0.025); b.rotation.z = slant; } };
    if (hs === "short") { cap(); back(0.6); sides(0.4); fringe(3, 0.22); }
    if (hs === "swept") { cap(0.36); back(0.6); sides(0.4); const f = part(H, w + 0.12, 0.3, 0.22, c, 0.1, top + 0.02, d / 2 - 0.02, 0.08, 0.03); f.rotation.z = -0.22; }
    if (hs === "spiky") { cap(0.22); back(0.55); [[-0.42, 0.42, -0.3], [-0.14, 0.55, 0.1], [0.16, 0.5, -0.15], [0.44, 0.4, 0.25], [0, 0.45, -0.5]].forEach(([x, hh, z], i) => { const b = part(H, 0.34, hh, 0.34, c, x, top + hh / 2, z, 0.04, 0.025); b.rotation.z = (i % 2 ? 1 : -1) * 0.25; b.rotation.x = z * 0.4; }); }
    if (hs === "messy") { cap(0.3); back(0.65); [[-0.45, 0.25, 0.5, 0.3], [0.1, 0.45, 0.35, -0.2], [0.5, 0.2, 0.3, 0.45], [-0.2, 0.35, 0.3, -0.5], [0.35, 0.55, 0.25, 0.1]].forEach(([x, hh, ww, z], i) => { const b = part(H, ww, hh, ww, c, x, top + hh / 2, z, 0.04, 0.025); b.rotation.z = (i % 2 ? 1 : -1) * 0.3; b.rotation.x = 0.2 * (i - 2); }); fringe(2, 0.26, 0.15); }
    if (hs === "curly") { for (let i = 0; i < 9; i++) { const x = ((i % 3) - 1) * (w / 3), z = (Math.floor(i / 3) - 1) * (d / 3); part(H, 0.5, 0.42, 0.5, c, x, top + 0.12 + (i % 2) * 0.06, z, 0.2, 0.025); } back(0.7); for (const sx of [-1, 1]) part(H, 0.3, 0.6, 0.6, c, sx * (w / 2 + 0.05), top - 0.25, -0.1, 0.15, 0.025); }
    if (hs === "afro") { part(H, w + 0.6, 0.9, d + 0.5, c, 0, top + 0.25, -0.1, 0.4, 0.035); }
    if (hs === "long" || hs === "straight") { cap(); back(hs === "long" ? 1.9 : 1.6); sides(hs === "long" ? 1.5 : 1.2); fringe(hs === "straight" ? 4 : 2, hs === "straight" ? 0.34 : 0.25); }
    if (hs === "bob") { cap(); back(0.95); sides(0.85); fringe(4, 0.3); }
    if (hs === "pony") { cap(); back(0.6); fringe(3, 0.22); part(H, 0.42, 1.0, 0.42, c, 0, top - 0.55, -d / 2 - 0.3, 0.15, 0.03); }
    if (hs === "bun") { cap(); back(0.6); fringe(3, 0.2); part(H, 0.6, 0.5, 0.6, c, 0, top + 0.3, -0.25, 0.22, 0.03); }
  }

  private accessories(L: Look, w: number, h: number) {
    const H = this.head;
    if (L.cap) { part(H, w + 0.12, 0.36, w + 0.12, L.cap, 0, h + 0.22, 0, 0.12, 0.035); part(H, w * 0.85, 0.09, 0.66, L.cap, 0, h + 0.07, w / 2 + 0.3, 0.03, 0.03); }
    if (L.topHat) { part(H, w + 0.5, 0.1, w + 0.5, L.topHat, 0, h + 0.1, 0, 0.03, 0.03); part(H, w * 0.8, 0.9, w * 0.8, L.topHat, 0, h + 0.6, 0, 0.06, 0.035); }
    if (L.headphones) { part(H, w + 0.24, 0.14, 0.3, L.headphones, 0, h + 0.12, 0, 0.05, 0.03); for (const sx of [-1, 1]) part(H, 0.22, 0.5, 0.5, L.headphones, sx * (w / 2 + 0.1), h * 0.58, 0, 0.08, 0.03); }
    if (L.glasses) { const y = h * 0.56, z = w > 1.4 ? 0.64 : 0.64; for (const x of [-0.3, 0.3]) { box(H, 0.38, 0.28, 0.04, "#1b1b22", x, y, z, false); box(H, 0.3, 0.2, 0.05, toon("#cfe8ff", 0.15), x, y, z + 0.01, false); } box(H, 0.24, 0.05, 0.04, "#1b1b22", 0, y + 0.04, z, false); }
    if (L.mask) part(H, w * 0.8, h * 0.32, 0.08, L.mask, 0, h * 0.25, 0.66, 0.04, 0.02);
  }

  /** n blocks; the newest pops in over 6 frames when it appeared `since` frames ago; wobble grows with height */
  setHat(n: number, since = 99, wob = 0, t = 0) {
    this.blocks.forEach((b, i) => {
      b.visible = i < n;
      if (!b.visible) return;
      const top = i === n - 1 && since < 6;
      const s = top ? [0.2, 0.7, 1.15, 1.18, 1.06, 1][since] : 1;
      b.scale.set(s, s, s);
      const h = i / Math.max(1, n);
      b.position.x = wob * Math.sin(t * 0.13 + i * 0.15) * h * h;
      b.position.z = wob * 0.5 * Math.cos(t * 0.11 + i * 0.12) * h * h;
    });
  }
  hatTop(n: number) {
    const v = new THREE.Vector3(0, this.hat.position.y + n * HAT_H + 0.4, 0);
    return this.head.localToWorld(v);
  }
  setFace(e: Expr, talk = false, blink = false) {
    const t = faceTex(this.look.skin, e, talk, blink, this.archetype === "creature");
    if (this.faceMat.map !== t) { this.faceMat.map = t; this.faceMat.needsUpdate = true; }
  }
}

export const shade = (hex: string, k: number) => {
  const c = new THREE.Color(hex); c.multiplyScalar(k); return "#" + c.getHexString();
};
void tint;

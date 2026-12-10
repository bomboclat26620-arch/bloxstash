// Story objects (BlockViral V3): real 3D objects for everything a character holds, picks up, uses or opens, built
// procedurally at Roblox scale (a character is about 5.4 units tall, a hand about 0.4) with the shared polished
// materials. Each object has ONE identity for the whole video (same id, colour, size); its place every frame is a pure
// function of the frame and the planned interactions (plan.objects / plan.interactions from local-worker/interactions.js):
//   on its surface -> reached for -> attached to the character's hand group (c.prop) -> used -> put down at a place.
// Camera cuts never change it: the object lives in the world, or in the hand of the character holding it.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { toon, surface, canvasTex, smooth } from "./kit";
import type { Char } from "./chars";

export type PlanObject = { id: string; kind: string; color: string; carry: "hand" | "table" | "back" | "world"; owner: string; home: [number, number, number] | null; appear: number | null; on?: string; size?: number; label?: string };
export type Interaction = { hand?: "R" | "L"; line?: number; who: string; obj: string; action: "pickup" | "putdown" | "hold" | "use" | "open" | "sit" | "point" | "wear"; use?: "phone" | "drink" | "eat" | "type" | "read"; from: number; to: number; place?: [number, number, number]; table?: string };

const rb = (w: number, h: number, d: number, r = 0.03) => new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2 - 0.001, h / 2 - 0.001, d / 2 - 0.001));
const part = (g: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; g.add(m); return m; };
const shade = (hex: string, k: number) => "#" + new THREE.Color(hex).multiplyScalar(k).getHexString();

/** one object, centred on its grip point (hand objects) or standing on y = 0 (world objects) */
// Story creatures: one procedural model per kind, built at the size the story gives (plan.objects[].size). Every part is real
// geometry; the same creature id always builds the same model, so it looks the same in every scene.
const creatureMat = (c: string, k = 0.4) => toon(c, 0, k);
const eyeMat = new THREE.MeshBasicMaterial({ color: "#ffe066" });
export function buildCreature(o: PlanObject): THREE.Group {
  const g = new THREE.Group(); g.name = o.id; g.userData.creature = true; g.userData.base = o.home ? [...o.home] : [0, 0, 0];
  // the model is drawn in units where its full height is about 4: scale so the creature is o.size tall
  const S = o.size || 3, c = o.color, dark = shade(c, 0.7), S_ = (x: number) => (x * S) / 4;
  const box = (w: number, h: number, d: number, col: string, x: number, y: number, z: number) => part(g, rb(S_(w), S_(h), S_(d), S_(0.05)), creatureMat(col), S_(x), S_(y), S_(z));
  const eye = (x: number, y: number, z: number, r = 0.07) => part(g, new THREE.SphereGeometry(S_(r), 12, 8), eyeMat, S_(x), S_(y), S_(z));
  switch (o.kind) {
    case "creature-giant-monster": {
      box(0.9, 0.9, 0.6, c, 0, 2.45, 0);            // torso
      box(0.9, 0.2, 0.6, dark, 0, 1.92, 0);          // belt of armour plates
      box(0.62, 0.52, 0.56, c, 0, 3.22, 0);          // head
      box(0.18, 0.08, 0.05, dark, -0.36, 3.56, 0.1); box(0.18, 0.08, 0.05, dark, 0.36, 3.56, 0.1); // brow ridges
      eye(-0.16, 3.26, 0.3); eye(0.16, 3.26, 0.3);
      for (const x of [-0.3, 0.3]) { box(0.22, 1.9, 0.22, c, x, 0.95, 0); box(0.26, 0.2, 0.34, dark, x, 0.1, 0.06); }   // legs from the ground up to the body, with feet on the ground
      for (const x of [-0.62, 0.62]) box(0.24, 0.9, 0.24, c, x, 2.4, 0);                                              // arms
      for (const x of [-0.36, 0.36]) { const h = part(g, new THREE.ConeGeometry(S_(0.1), S_(0.4), 8), creatureMat(dark, 0.6), S_(x), S_(3.9), 0); h.castShadow = true; }
      break;
    }
    case "creature-dragon": {
      part(g, new THREE.SphereGeometry(S_(0.5), 20, 14), creatureMat(c), 0, S_(0.9), 0).scale.set(1.0, 0.6, 1.5);  // body
      part(g, new THREE.SphereGeometry(S_(0.26), 16, 12), creatureMat(c), 0, S_(1.4), S_(0.62));                 // neck and head
      part(g, rb(S_(0.36), S_(0.26), S_(0.5), S_(0.06)), creatureMat(c), 0, S_(1.5), S_(0.95));                   // snout
      eye(-0.12, 1.55, 0.78, 0.05); eye(0.12, 1.55, 0.78, 0.05);
      for (let i = 0; i < 5; i++) part(g, new THREE.ConeGeometry(S_(0.22 - i * 0.03), S_(0.5), 10), creatureMat(dark), 0, S_(1.1 - i * 0.06), S_(-0.7 - i * 0.4)).rotation.x = Math.PI / 2; // tail
      for (const x of [-1, 1]) { const w = new THREE.Shape(); w.moveTo(0, 0); w.lineTo(S_(1.3) * x, S_(0.6)); w.lineTo(S_(1.3) * x, S_(0.2)); w.lineTo(S_(0.3) * x, -S_(0.4)); w.lineTo(0, -S_(0.2));
        const m = new THREE.Mesh(new THREE.ShapeGeometry(w), creatureMat(dark, 0.5)); m.position.set(0, S_(1.5), S_(-0.1)); m.rotation.x = -0.15; m.castShadow = true; g.add(m); }
      for (const [x, z] of [[-0.3, 0.3], [0.3, 0.3], [-0.3, -0.3], [0.3, -0.3]]) part(g, new THREE.CylinderGeometry(S_(0.08), S_(0.1), S_(0.5), 8), creatureMat(dark), S_(x), S_(0.25), S_(z));
      break;
    }
    case "creature-slime": {
      part(g, new THREE.SphereGeometry(S_(0.6), 24, 16), new THREE.MeshStandardMaterial({ color: c, roughness: 0.25, metalness: 0, transparent: true, opacity: 0.85 }), 0, S_(0.5), 0).scale.set(1.2, 0.8, 1.2);
      eye(-0.2, 0.7, 0.5, 0.09); eye(0.2, 0.7, 0.5, 0.09);
      break;
    }
    case "creature-ghost": {
      part(g, new THREE.SphereGeometry(S_(0.5), 20, 14), new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.25, transparent: true, opacity: 0.8, roughness: 0.6 }), 0, S_(1.5), 0);
      part(g, new THREE.ConeGeometry(S_(0.5), S_(1.2), 16, 1, true), new THREE.MeshStandardMaterial({ color: c, transparent: true, opacity: 0.7, side: THREE.DoubleSide, roughness: 0.6 }), 0, S_(0.5), 0).rotation.x = Math.PI;
      eye(-0.18, 1.6, 0.44); eye(0.18, 1.6, 0.44);
      g.userData.base = [o.home?.[0] ?? 0, (o.home?.[1] ?? 0) + 1.2, o.home?.[2] ?? 0];
      break;
    }
    case "creature-alien": {
      part(g, new THREE.SphereGeometry(S_(0.42), 20, 14), creatureMat(c, 0.3), 0, S_(1.9), 0);
      part(g, new THREE.CylinderGeometry(S_(0.1), S_(0.14), S_(1.1), 10), creatureMat(dark), 0, S_(0.9), 0);
      for (const x of [-0.2, 0.2]) part(g, new THREE.SphereGeometry(S_(0.13), 12, 8), new THREE.MeshBasicMaterial({ color: "#111111" }), S_(x), S_(1.95), S_(0.34)).scale.set(1, 1.6, 0.6);
      break;
    }
    default: break;
  }
  return g;
}
export function buildObject(o: PlanObject): THREE.Group {
  if (o.kind.startsWith("creature-")) return buildCreature(o);
  const g = new THREE.Group(); g.name = o.id;
  const c = o.color, dark = shade(c, 0.6);
  switch (o.kind) {
    case "phone": {
      part(g, rb(0.36, 0.7, 0.07, 0.05), toon(c, 0, 0.35));
      const scr = canvasTex(64, 128, (x) => { x.fillStyle = "#4aa8ff"; x.fillRect(0, 0, 64, 128); x.fillStyle = "#ffffff"; for (let i = 0; i < 5; i++) x.fillRect(8, 14 + i * 22, 30 + (i % 2) * 18, 10); });
      part(g, new THREE.PlaneGeometry(0.3, 0.6), new THREE.MeshBasicMaterial({ map: scr }), 0, 0, 0.037);
      break;
    }
    case "money": for (let i = 0; i < 4; i++) { const b = part(g, rb(0.62, 0.3, 0.025, 0.01), toon(i % 2 ? c : shade(c, 0.88), 0, 0.9), 0, 0, i * 0.03); b.rotation.z = (i - 1.5) * 0.08; } part(g, rb(0.2, 0.31, 0.13, 0.01), toon("#f2f2f2", 0, 0.9), 0, 0, 0.045); break;
    case "cup": part(g, new THREE.CylinderGeometry(0.17, 0.14, 0.4, 20), toon(c, 0, 0.4), 0, 0.2, 0); part(g, new THREE.CylinderGeometry(0.145, 0.145, 0.02, 20), toon("#6b3e22", 0, 0.2), 0, 0.39, 0); { const h = part(g, new THREE.TorusGeometry(0.09, 0.025, 8, 16), toon(c, 0, 0.4), 0.19, 0.2, 0); h.rotation.y = Math.PI / 2; } break;
    case "laptop": {
      part(g, rb(1.1, 0.07, 0.76, 0.02), toon(c, 0, 0.45), 0, 0.035, 0);
      part(g, new THREE.PlaneGeometry(0.95, 0.6), toon("#3a3f48", 0, 0.8), 0, 0.072, 0).rotation.x = -Math.PI / 2;
      const lid = new THREE.Group(); lid.name = "lid"; lid.position.set(0, 0.07, -0.37); g.add(lid);
      part(lid, rb(1.1, 0.72, 0.05, 0.02), toon(c, 0, 0.45), 0, 0.36, 0);
      const scr = canvasTex(128, 80, (x) => { x.fillStyle = "#1d2a44"; x.fillRect(0, 0, 128, 80); x.fillStyle = "#7fd1ff"; for (let i = 0; i < 6; i++) x.fillRect(10, 10 + i * 11, 40 + ((i * 37) % 60), 5); });
      part(lid, new THREE.PlaneGeometry(0.98, 0.6), new THREE.MeshBasicMaterial({ map: scr }), 0, 0.37, 0.027);
      lid.rotation.x = -0.25;
      break;
    }
    case "book": part(g, rb(0.62, 0.8, 0.14, 0.02), toon(c, 0, 0.8)); part(g, rb(0.58, 0.76, 0.1, 0.01), toon("#f3ead2", 0, 0.9), 0.025, 0, 0); break;
    case "letter": part(g, rb(0.56, 0.4, 0.02, 0.005), toon(c, 0, 0.9)); part(g, new THREE.PlaneGeometry(0.4, 0.04), toon("#9a8f7a", 0, 0.9), 0, 0.08, 0.012); part(g, new THREE.PlaneGeometry(0.34, 0.04), toon("#9a8f7a", 0, 0.9), -0.03, -0.02, 0.012); break;
    case "food": part(g, new THREE.CylinderGeometry(0.26, 0.26, 0.12, 20), toon("#d9a441", 0, 0.8), 0, 0.06, 0); part(g, new THREE.CylinderGeometry(0.27, 0.27, 0.07, 20), toon("#6b3a22", 0, 0.8), 0, 0.15, 0); part(g, new THREE.CylinderGeometry(0.29, 0.29, 0.03, 20), toon("#5aa55a", 0, 0.8), 0, 0.2, 0); part(g, new THREE.SphereGeometry(0.26, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), toon("#e0a84a", 0, 0.7), 0, 0.22, 0); break;
    case "backpack": part(g, rb(1.2, 1.25, 0.5, 0.12), toon(c, 0, 0.8)); part(g, rb(0.9, 0.5, 0.18, 0.06), toon(dark, 0, 0.8), 0, -0.25, 0.3); for (const x of [-0.35, 0.35]) part(g, rb(0.14, 1.1, 0.06, 0.02), toon(dark, 0, 0.8), x, 0.05, -0.28); break;
    case "key": part(g, new THREE.TorusGeometry(0.1, 0.035, 8, 16), toon(c, 0, 0.25), 0, 0.12, 0); part(g, rb(0.05, 0.32, 0.04, 0.01), toon(c, 0, 0.25), 0, -0.08, 0); part(g, rb(0.1, 0.05, 0.04, 0.01), toon(c, 0, 0.25), 0.05, -0.2, 0); break;
    case "umbrella": { part(g, new THREE.CylinderGeometry(0.035, 0.035, 2.4, 8), toon("#3a3a40", 0, 0.4), 0, 1.0, 0); const cap = part(g, new THREE.ConeGeometry(1.4, 0.55, 12, 1, true), toon(c, 0, 0.6), 0, 2.15, 0); (cap.material as THREE.Material).side = THREE.DoubleSide; part(g, new THREE.TorusGeometry(0.12, 0.035, 8, 12, Math.PI), toon("#3a3a40", 0, 0.4), 0.12, -0.2, 0).rotation.z = Math.PI; break; }
    case "flashlight": part(g, new THREE.CylinderGeometry(0.08, 0.08, 0.5, 12), toon(c, 0, 0.4), 0, 0, 0).rotation.x = Math.PI / 2; part(g, new THREE.CylinderGeometry(0.13, 0.08, 0.14, 12), toon(c, 0, 0.4), 0, 0, 0.3).rotation.x = Math.PI / 2; part(g, new THREE.CircleGeometry(0.12, 12), surface({ color: "#fff7c2", emissive: 1.2 }), 0, 0, 0.375); break;
    case "ball": part(g, new THREE.SphereGeometry(0.3, 20, 14), toon(c, 0, 0.5)); break;
    case "gift": part(g, rb(0.7, 0.55, 0.6, 0.04), toon(c, 0, 0.7)); part(g, rb(0.72, 0.57, 0.12, 0.01), toon("#f2c230", 0, 0.5)); part(g, rb(0.12, 0.57, 0.62, 0.01), toon("#f2c230", 0, 0.5)); break;
    case "table": part(g, rb(2.6, 0.14, 1.5, 0.04), toon(c, 0, 0.7), 0, 2.03, 0); for (const [x, z] of [[-1.15, -0.6], [1.15, -0.6], [-1.15, 0.6], [1.15, 0.6]]) part(g, rb(0.16, 1.96, 0.16, 0.03), toon(dark, 0, 0.7), x, 0.98, z); break;
    case "chair": part(g, rb(1.3, 0.14, 1.2, 0.04), toon(c, 0, 0.7), 0, 1.0, 0); part(g, rb(1.3, 1.4, 0.14, 0.04), toon(c, 0, 0.7), 0, 1.7, -0.55); for (const [x, z] of [[-0.55, -0.5], [0.55, -0.5], [-0.55, 0.5], [0.55, 0.5]]) part(g, rb(0.13, 1.0, 0.13, 0.03), toon(dark, 0, 0.7), x, 0.5, z); break;
    case "door": {
      for (const x of [-1.25, 1.25]) part(g, rb(0.22, 5.6, 0.4, 0.03), toon("#efe3cf", 0, 0.7), x, 2.8, 0);
      part(g, rb(2.72, 0.24, 0.4, 0.03), toon("#efe3cf", 0, 0.7), 0, 5.66, 0);
      const leaf = new THREE.Group(); leaf.name = "leaf"; leaf.position.set(-1.13, 0, 0); g.add(leaf); // hinge on the left jamb
      part(leaf, rb(2.26, 5.5, 0.16, 0.03), toon(c, 0, 0.6), 1.13, 2.75, 0);
      for (const y of [1.6, 3.9]) part(leaf, rb(1.6, 1.6, 0.05, 0.02), toon(dark, 0, 0.6), 1.13, y, 0.1);
      part(leaf, new THREE.SphereGeometry(0.11, 12, 8), toon("#e2b33c", 0, 0.25), 2.0, 2.6, 0.18);
      break;
    }
    default: return null as unknown as THREE.Group; // unknown kind: reported by the planner, never invented here
  }
  return g;
}

// ------------------------------------------------------------------ poses for the actor (right arm unless noted)
type Arms = { ax: number; az?: number; ex: number; lx?: number; lex?: number; head?: number; lean?: number };
const HOLD: Arms = { ax: -0.45, az: 0.08, ex: -0.95 };                // carry in front, visible, not through the body
const USE: Record<string, (f: number) => Arms> = {
  phone: () => ({ ax: -1.05, az: 0.1, ex: -1.45, head: 0.22 }),
  drink: (f) => { const sip = (Math.sin(f * 0.08) + 1) / 2; return { ax: -0.7 - sip * 0.55, az: 0.1, ex: -1.1 - sip * 0.9, head: -sip * 0.15 }; },
  eat: (f) => { const bite = (Math.sin(f * 0.1) + 1) / 2; return { ax: -0.75 - bite * 0.5, az: 0.12, ex: -1.15 - bite * 0.85 }; },
  read: () => ({ ax: -0.85, az: 0.18, ex: -1.0, lx: -0.85, lex: -1.0, head: 0.3 }),
  type: (f) => ({ ax: -0.9, az: 0.05, ex: -0.45 + Math.sin(f * 0.9) * 0.08, lx: -0.9, lex: -0.45 + Math.cos(f * 0.9) * 0.08, head: 0.25 }),
};
const REACH: Arms = { ax: -1.25, az: 0.05, ex: -0.25, lean: 0.25 };
const mix = (a: Arms, b: Arms, t: number): Arms => ({ ax: a.ax + (b.ax - a.ax) * t, az: (a.az ?? 0) + ((b.az ?? 0) - (a.az ?? 0)) * t, ex: a.ex + (b.ex - a.ex) * t, lx: a.lx === undefined && b.lx === undefined ? undefined : (a.lx ?? 0) + ((b.lx ?? 0) - (a.lx ?? 0)) * t, lex: a.lex === undefined && b.lex === undefined ? undefined : (a.lex ?? 0) + ((b.lex ?? 0) - (a.lex ?? 0)) * t, head: (a.head ?? 0) + ((b.head ?? 0) - (a.head ?? 0)) * t, lean: (a.lean ?? 0) + ((b.lean ?? 0) - (a.lean ?? 0)) * t });
const REST: Arms = { ax: 0, az: 0, ex: 0 };
function applyArms(c: Char, a: Arms, side: "R" | "L" = "R") {
  if (side === "L") { c.armL.rotation.x = a.ax; c.armL.rotation.z = -(a.az ?? 0); c.elbowL.rotation.x = a.ex; }
  else { c.armR.rotation.x = a.ax; c.armR.rotation.z = a.az ?? 0; c.elbowR.rotation.x = a.ex; }
  if (a.lx !== undefined && side === "R") { c.armL.rotation.x = a.lx; c.armL.rotation.z = -(a.az ?? 0); c.elbowL.rotation.x = a.lex ?? 0; }
  if (a.head) c.head.rotation.x = a.head;
  if (a.lean) c.chest.rotation.x = c.chestBase + a.lean;
}

/** grip transform inside the hand group, so each object sits in the hand the right way round */
/** the left hand's attachment group: a mirror of c.prop on the left arm (created once per character) */
function leftHand(c: Char): THREE.Group {
  const parent = c.prop.parent === c.elbowR ? c.elbowL : c.armL;
  let h = parent.getObjectByName("propL") as THREE.Group | undefined;
  if (!h) { h = new THREE.Group(); h.name = "propL"; h.position.copy(c.prop.position); parent.add(h); }
  return h;
}
function grip(kind: string, g: THREE.Object3D, c: Char, side: "R" | "L" = "R") {
  const pitch = side === "L" ? c.armL.rotation.x + c.elbowL.rotation.x : c.armR.rotation.x + c.elbowR.rotation.x; // keep cups and food upright whatever the arm does
  g.rotation.set(0, 0, 0); g.position.set(0, 0, 0);
  switch (kind) {
    case "phone": g.position.set(0, 0.05, 0.08); g.rotation.set(-pitch - 1.35, 0, 0); break;
    case "cup": case "food": g.position.set(0, -0.05, 0.05); g.rotation.x = -pitch; break;
    case "money": case "letter": g.position.set(0, 0, 0.12); g.rotation.set(-pitch - 1.2, 0, 0.1); break;
    case "book": g.position.set(-0.45, 0.05, 0.15); g.rotation.set(-pitch - 1.2, 0, 0); break;
    case "key": g.position.set(0, -0.1, 0.05); g.rotation.x = -pitch; break;
    case "umbrella": g.position.set(0, -0.15, 0.05); g.rotation.x = -pitch; break;
    case "flashlight": g.position.set(0, 0, 0.1); g.rotation.x = -pitch * 0.5; break;
    case "ball": g.position.set(0, -0.1, 0.2); break;
    case "gift": g.position.set(-0.5, 0.05, 0.3); g.rotation.x = -pitch; break;
    default: break;
  }
}

export class StoryObjects {
  groups: Record<string, THREE.Group> = {};
  byObj: Record<string, Interaction[]> = {};
  byWho: Record<string, Interaction[]> = {};
  objs: Record<string, PlanObject> = {};
  constructor(public world: THREE.Object3D, objects: PlanObject[] = [], public inter: Interaction[] = []) {
    for (const o of objects) {
      const g = buildObject(o);
      if (!g) continue;
      this.groups[o.id] = g; this.objs[o.id] = o; world.add(g);
      if (o.home) g.position.set(...o.home);
    }
    for (const x of inter) { (this.byObj[x.obj] ||= []).push(x); (this.byWho[x.who] ||= []).push(x); }
    Object.values(this.byObj).forEach((l) => l.sort((a, b) => a.from - b.from));
    Object.values(this.byWho).forEach((l) => l.sort((a, b) => a.from - b.from));
  }
  /** where an object is at frame f: world (with position) or in a character's hand / on its back */
  state(id: string, f: number): { where: "hidden" | "world" | "hand" | "back"; who?: string; hand?: "R" | "L"; pos?: [number, number, number] } {
    const o = this.objs[id];
    let st: ReturnType<StoryObjects["state"]> = o.home ? { where: "world", pos: o.home } : { where: "hidden" };
    if (o.appear != null && f >= o.appear && st.where === "hidden") st = { where: o.carry === "back" ? "back" : "hand", who: o.owner };
    for (const x of this.byObj[id] || []) {
      if (x.from > f) break;
      const t = (f - x.from) / Math.max(1, x.to - x.from);
      if (x.action === "pickup") st = t < 0.45 ? st : { where: "hand", who: x.who, hand: x.hand || "R" };
      else if (x.action === "putdown") st = t < 0.55 ? (st.where === "hand" ? st : { where: "hand", who: x.who, hand: x.hand || "R" }) : { where: "world", pos: x.place };
      else if (x.action === "wear") st = { where: "back", who: x.who };
      else if ((x.action === "hold" || (x.action === "use" && o.carry === "hand")) && st.where !== "hand") st = { where: "hand", who: x.who, hand: x.hand || "R" };
    }
    return st;
  }
  /** after the director posed the characters: objects to their places, actors to the pose their action needs */
  update(f: number, cast: Record<string, Char>) {
    // creatures breathe and sway in place (a gentle idle, never a walk they cannot do)
    for (const [id, g] of Object.entries(this.groups)) if (g.userData.creature) { const b = g.userData.base as number[], S = this.objs[id].size || 3; g.position.set(b[0], b[1] + Math.sin(f * 0.11) * 0.04 * S, b[2]); g.rotation.y = Math.sin(f * 0.05) * 0.15; }
    // 1 actor poses (only inside planned interaction windows; carrying keeps the right arm in front)
    for (const [who, list] of Object.entries(this.byWho)) {
      const c = cast[who]; if (!c) continue;
      const act = list.find((x) => f >= x.from && f < x.to);
      const held = Object.keys(this.objs).map((id) => this.state(id, f)).filter((s) => s.where === "hand" && s.who === who);
      const holding = held.map((s) => s.hand || "R");
      const carry = (skip?: "R" | "L") => { for (const h of new Set(holding)) if (h !== skip) applyArms(c, HOLD, h); };
      if (act) {
        const side = act.hand || "R";
        const t = (f - act.from) / Math.max(1, act.to - act.from), o = this.objs[act.obj], g = this.groups[act.obj];
        const target = g && (act.action === "pickup" || act.action === "putdown" || act.action === "open" || act.action === "point" || (act.action === "use" && act.use === "type"))
          ? (act.action === "putdown" && act.place ? act.place : [g.position.x, g.position.y, g.position.z]) : null;
        if (target) c.root.rotation.y = Math.atan2(target[0] - c.root.position.x, target[2] - c.root.position.z); // turn to the object for the action
        carry(side); // the other hand keeps carrying what it holds
        if (act.action === "pickup") applyArms(c, t < 0.45 ? mix(REST, REACH, smooth(t / 0.45)) : mix(REACH, HOLD, smooth((t - 0.45) / 0.55)), side);
        else if (act.action === "putdown") applyArms(c, t < 0.55 ? mix(HOLD, REACH, smooth(t / 0.55)) : mix(REACH, REST, smooth((t - 0.55) / 0.45)), side);
        else if (act.action === "use" && act.use) applyArms(c, USE[act.use](f), act.use === "read" || act.use === "type" ? "R" : side);
        else if (act.action === "open") applyArms(c, t < 0.5 ? mix(REST, REACH, smooth(t / 0.5)) : mix(REACH, REST, smooth((t - 0.5) / 0.5)));
        else if (act.action === "point") { c.armR.rotation.x = -1.45; c.armR.rotation.z = 0.12; }
        else if (act.action === "sit") {
          c.seat.visible = false; // the real chair replaces the stool
          c.hips.position.y = -0.82; c.legL.rotation.x = c.legR.rotation.x = -1.5; c.kneeL.rotation.x = c.kneeR.rotation.x = 1.5;
          const tb = act.table && this.groups[act.table]; if (tb) c.root.rotation.y = Math.atan2(tb.position.x - c.root.position.x, tb.position.z - c.root.position.z);
        } else carry();
      } else if (holding.length && c.legL.rotation.x === 0 && c.legR.rotation.x === 0) carry(); // standing still, carrying
    }
    // 2 objects: world place, or the actor's hand / back (same object, same colour, through every cut)
    for (const [id, g] of Object.entries(this.groups)) {
      const o = this.objs[id], s = this.state(id, f);
      if (s.where === "hidden") { g.visible = false; continue; }
      g.visible = true;
      if (s.where === "world") {
        if (g.parent !== this.world) this.world.add(g);
        g.rotation.set(0, 0, 0); g.position.set(...(s.pos || o.home || [0, 0, 0]));
      } else {
        const c = cast[s.who!]; if (!c) { g.visible = false; continue; }
        if (s.where === "back") { if (g.parent !== c.chest) c.chest.add(g); g.position.set(0, 0.8, -0.8); g.rotation.set(0, 0, 0); }
        else { const hand = s.hand === "L" ? leftHand(c) : c.prop; if (g.parent !== hand) hand.add(g); grip(o.kind, g, c, s.hand || "R"); }
      }
      if (o.kind === "door") { const leaf = g.getObjectByName("leaf"); const op = (this.byObj[id] || []).find((x) => x.action === "open" && f >= x.from); if (leaf) leaf.rotation.y = op ? -1.45 * smooth(Math.min(1, (f - op.from) / Math.max(1, (op.to - op.from) * 0.8))) : 0; }
      if (o.kind === "laptop") { const lid = g.getObjectByName("lid"); const used = (this.byObj[id] || []).some((x) => x.action === "use" && f >= x.from); if (lid) lid.rotation.x = used ? -0.25 : 1.52; } // closed = folded onto the keyboard until used
    }
  }
}

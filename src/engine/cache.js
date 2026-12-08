import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

// Shared geometry + material cache. Every box of the same size and every
// material of the same colour is created once and reused by all characters,
// worlds and props. The cache is owned by one engine and disposed with it.

export class AssetCache {
  constructor() {
    this.geometries = new Map();
    this.materials = new Map();
    this.hits = 0;
  }

  box(w, h, d) {
    const key = `b:${w.toFixed(3)}:${h.toFixed(3)}:${d.toFixed(3)}`;
    let g = this.geometries.get(key);
    if (g) {
      this.hits++;
      return g;
    }
    g = new THREE.BoxGeometry(w, h, d);
    this.geometries.set(key, g);
    return g;
  }

  /** Box with softened edges (characters, props). */
  rbox(w, h, d, r = 0.06, seg = 2) {
    const key = `rb:${w.toFixed(3)}:${h.toFixed(3)}:${d.toFixed(3)}:${r}:${seg}`;
    let g = this.geometries.get(key);
    if (g) {
      this.hits++;
      return g;
    }
    g = new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2 - 0.001, h / 2 - 0.001, d / 2 - 0.001));
    this.geometries.set(key, g);
    return g;
  }

  /** Material with a (shared, cache-external) texture map, keyed by `key`. */
  texMat(key, map, opts = {}) {
    const k = 'tm:' + key;
    let m = this.materials.get(k);
    if (!m) {
      m = new THREE.MeshStandardMaterial({ map, color: 0xffffff, roughness: opts.roughness ?? 0.9, metalness: 0, transparent: !!opts.transparent, alphaTest: opts.transparent ? 0.02 : 0, depthWrite: !opts.transparent, polygonOffset: !!opts.decal, polygonOffsetFactor: opts.decal ? -2 : 0, polygonOffsetUnits: opts.decal ? -2 : 0 });
      this.materials.set(k, m);
    }
    return m;
  }

  /** Per-object material registered for disposal (e.g. animated face). */
  own(material) {
    this.materials.set('own:' + material.uuid, material);
    return material;
  }

  plane(w, h) {
    const key = `pl:${w}:${h}`;
    let g = this.geometries.get(key);
    if (!g) {
      g = new THREE.PlaneGeometry(w, h);
      this.geometries.set(key, g);
    }
    return g;
  }

  cylinder(rt, rb, h, seg = 12) {
    const key = `c:${rt}:${rb}:${h}:${seg}`;
    let g = this.geometries.get(key);
    if (!g) {
      g = new THREE.CylinderGeometry(rt, rb, h, seg);
      this.geometries.set(key, g);
    }
    return g;
  }

  cone(r, h, seg = 8) {
    const key = `k:${r}:${h}:${seg}`;
    let g = this.geometries.get(key);
    if (!g) {
      g = new THREE.ConeGeometry(r, h, seg);
      this.geometries.set(key, g);
    }
    return g;
  }

  sphere(r, seg = 10) {
    const key = `s:${r}:${seg}`;
    let g = this.geometries.get(key);
    if (!g) {
      g = new THREE.SphereGeometry(r, seg, Math.max(6, seg - 2));
      this.geometries.set(key, g);
    }
    return g;
  }

  torus(r, tube) {
    const key = `t:${r}:${tube}`;
    let g = this.geometries.get(key);
    if (!g) {
      g = new THREE.TorusGeometry(r, tube, 8, 20);
      this.geometries.set(key, g);
    }
    return g;
  }

  /** Shared material: never mutate it. Use `unique` for per-instance colours. */
  mat(color, opts = {}) {
    const c = new THREE.Color(color);
    const key = `m:${c.getHexString()}:${opts.emissive ? new THREE.Color(opts.emissive).getHexString() : ''}:${opts.emissiveIntensity || 0}:${opts.roughness ?? 0.85}:${opts.metalness ?? 0}:${opts.opacity ?? 1}`;
    let m = this.materials.get(key);
    if (!m) {
      m = new THREE.MeshStandardMaterial({
        color: c,
        roughness: opts.roughness ?? 0.85,
        metalness: opts.metalness ?? 0,
        emissive: opts.emissive ? new THREE.Color(opts.emissive) : new THREE.Color(0x000000),
        emissiveIntensity: opts.emissiveIntensity || 0,
        transparent: (opts.opacity ?? 1) < 1,
        opacity: opts.opacity ?? 1,
      });
      this.materials.set(key, m);
    }
    return m;
  }

  dispose() {
    this.geometries.forEach((g) => g.dispose());
    this.materials.forEach((m) => m.dispose());
    this.geometries.clear();
    this.materials.clear();
  }
}

/** Add a mesh that casts and receives shadows. */
export function mesh(parent, geometry, material, pos, rot, name) {
  const m = new THREE.Mesh(geometry, material);
  if (pos) m.position.set(pos[0], pos[1], pos[2]);
  if (rot) m.rotation.set(rot[0], rot[1], rot[2]);
  m.castShadow = true;
  m.receiveShadow = true;
  if (name) m.name = name;
  parent.add(m);
  return m;
}

/** Deterministic PRNG so the same world seed always builds the same world. */
export function rng(seed) {
  let s = (Number(seed) >>> 0) || 1;
  const next = () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
  next.range = (a, b) => a + next() * (b - a);
  next.int = (a, b) => Math.floor(a + next() * (b - a + 1));
  next.pick = (list) => list[Math.floor(next() * list.length)];
  return next;
}

export function hashSeed(text) {
  let h = 2166136261;
  const s = String(text);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

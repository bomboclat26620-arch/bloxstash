// A reusable town built from a world profile (plan.world), in the "Classic Roblox Story Cinematic" preset:
// simple rectangular buildings with real depth (plinth, corner pilasters, cornice, framed windows set into the
// facade, wooden doors on steps), warm peach/terracotta walls, cream frames, warm-lit windows, slate-blue roofs,
// a real 3D cobblestone plaza (instanced stones over a mortar bed, not a flat picture), warm sun with strong
// shadows. Layout and cast come from data; helpers follow hat-town/src/hat/world.ts.
import * as THREE from "three";
import { StoryObjects } from "./objects";
import { box, toon, surface, sign, canvasTex, ink, rng, STYLE, setStyle, tint, RAMP } from "./kit";
import { Char } from "./chars";
import type { Plan, Building, Prop } from "./plan";

const skyMesh = (top: string, hor: string) => {
  const m = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color(top) }, hor: { value: new THREE.Color(hor) } },
    vertexShader: "varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }",
    fragmentShader: "uniform vec3 top; uniform vec3 hor; varying vec3 vP; void main(){ float h = clamp(vP.y*1.6+0.02,0.0,1.0); gl_FragColor = vec4(mix(hor, top, pow(h,0.8)),1.0); }",
  });
  const s = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16), m);
  s.renderOrder = -10;
  return s;
};

// far ground (beyond the stone plaza): painted pavers in the same sandy palette
const groundTex = (kind: string) => {
  const t = canvasTex(512, 512, (g) => {
    if (kind === "asphalt") {
      g.fillStyle = "#6a6660"; g.fillRect(0, 0, 512, 512);
      const r = rng(3);
      for (let i = 0; i < 900; i++) { const l = 92 + r() * 30; g.fillStyle = `rgba(${l},${l - 2},${l - 6},0.35)`; g.fillRect(r() * 512, r() * 512, 3, 3); }
      return;
    }
    if (kind === "grass") {
      g.fillStyle = "#8db45e"; g.fillRect(0, 0, 512, 512);
      const r = rng(5);
      for (let i = 0; i < 700; i++) { g.fillStyle = r() > 0.5 ? "rgba(110,150,70,0.5)" : "rgba(170,205,110,0.4)"; g.fillRect(r() * 512, r() * 512, 4, 6); }
      return;
    }
    g.fillStyle = "#a8957a"; g.fillRect(0, 0, 512, 512);
    const r = rng(7);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      const ox = (y % 2) * 32, l = 205 + r() * 25;
      g.fillStyle = `rgb(${l},${l - 16},${l - 44})`;
      g.beginPath(); g.roundRect(x * 64 + ox + 4, y * 64 + 4, 56, 56, 10); g.fill();
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(36, 36);
  return t;
};

/** real 3D paving: instanced stones in running-bond rows with irregular widths, heights and sandy tones */
const STONES = ["#e3d2b2", "#d8c4a0", "#ead9bb", "#cdb894", "#dcc8a6", "#c9b08a", "#efe0c4"];
const cobbles = (root: THREE.Object3D, x0: number, x1: number, z0: number, z1: number, seed = 11) => {
  const r = rng(seed);
  const step = STYLE.complexity === "low" ? 1.5 : STYLE.complexity === "high" ? 0.95 : 1.15;
  const items: { x: number; z: number; w: number; d: number; h: number; c: number }[] = [];
  let row = 0;
  for (let z = z0; z < z1; z += step, row++) {
    let x = x0 - (row % 2) * step * 0.5;
    while (x < x1) {
      const w = step * (0.75 + r() * 0.7);
      items.push({ x: x + w / 2, z: z + step / 2, w: w - 0.13, d: step - 0.13, h: 0.1 + r() * 0.06, c: Math.floor(r() * STONES.length) });
      x += w;
    }
  }
  const geo = new THREE.BoxGeometry(1, 1, 1);
  geo.translate(0, 0.5, 0);
  const mat = surface({ rough: 0.9 });
  const mesh = new THREE.InstancedMesh(geo, mat, items.length);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  items.forEach((s, i) => {
    e.set(0, (r() - 0.5) * 0.06, 0); q.setFromEuler(e);
    m4.compose(new THREE.Vector3(s.x, 0, s.z), q, new THREE.Vector3(s.w, s.h, s.d));
    mesh.setMatrixAt(i, m4);
    mesh.setColorAt(i, tint(STONES[s.c]));
  });
  mesh.receiveShadow = true; mesh.castShadow = false;
  root.add(mesh);
  // mortar bed between the stones (darker sand, so every joint reads)
  const bed = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0 + 1, z1 - z0 + 1), toon("#9c8466"));
  bed.rotation.x = -Math.PI / 2; bed.position.set((x0 + x1) / 2, 0.02, (z0 + z1) / 2); bed.receiveShadow = true;
  root.add(bed);
  // a curb of long stones around the plaza
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  box(root, x1 - x0 + 1.2, 0.26, 0.6, "#bba88a", cx, 0.13, z0 - 0.3, 0.02);
  box(root, x1 - x0 + 1.2, 0.26, 0.6, "#bba88a", cx, 0.13, z1 + 0.3, 0.02);
  box(root, 0.6, 0.26, z1 - z0 + 1.2, "#bba88a", x0 - 0.3, 0.13, cz, 0.02);
  box(root, 0.6, 0.26, z1 - z0 + 1.2, "#bba88a", x1 + 0.3, 0.13, cz, 0.02);
};

const CREAM = "#f4e6cc", TRIM = "#e9d6b4", GLASS = "#ffd77e", WOOD = "#7b4a2c", WOOD2 = "#94603a", STEP = "#cbb89a";

/** a window set into the facade: protruding cream frame + sill + lintel, warm glass at the wall plane, mullions */
const windowAt = (g: THREE.Object3D, x: number, y: number, zf: number, w = 1.5, h = 2.0) => {
  const f = 0.2;
  box(g, w, h, 0.06, toon(GLASS, 0.28), x, y, zf + 0.01, false);                  // glass (lit, not blown out)
  box(g, w * 0.9, 0.34, 0.05, toon("#c98f4a", 0.15), x, y + h / 2 - 0.2, zf + 0.04, false); // inner shade: depth cue
  box(g, w + f * 2, f, 0.22, CREAM, x, y + h / 2 + f / 2, zf + 0.08, 0.03);      // lintel
  box(g, w + f * 2 + 0.2, f * 1.2, 0.36, CREAM, x, y - h / 2 - f * 0.6, zf + 0.14, 0.03); // sill
  box(g, f, h, 0.22, CREAM, x - w / 2 - f / 2, y, zf + 0.08, 0.03);               // jambs
  box(g, f, h, 0.22, CREAM, x + w / 2 + f / 2, y, zf + 0.08, 0.03);
  box(g, 0.1, h, 0.1, CREAM, x, y, zf + 0.06, false);                            // mullion
  box(g, w, 0.1, 0.1, CREAM, x, y + h * 0.12, zf + 0.06, false);                  // transom
};

/** wooden door on a step, in a cream surround */
const doorAt = (g: THREE.Object3D, x: number, zf: number, w = 2.0, h = 3.3, double = false) => {
  box(g, w + 1.1, 0.35, 1.3, STEP, x, 0.175, zf + 0.6, 0.03);
  box(g, w + 0.5, 0.2, 0.9, STEP, x, 0.45, zf + 0.4, 0.03);
  box(g, w, h, 0.12, WOOD, x, 0.55 + h / 2, zf + 0.02, 0.03);
  if (double) box(g, 0.08, h, 0.16, "#4d2e1b", x, 0.55 + h / 2, zf + 0.06, false);
  const panels = double ? [x - w / 4, x + w / 4] : [x];
  panels.forEach((px) => { box(g, w / (double ? 2.8 : 1.6), h * 0.3, 0.06, WOOD2, px, 0.55 + h * 0.72, zf + 0.09, false); box(g, w / (double ? 2.8 : 1.6), h * 0.3, 0.06, WOOD2, px, 0.55 + h * 0.3, zf + 0.09, false); });
  box(g, 0.14, 0.14, 0.12, "#e2b33c", x + (double ? 0.25 : w / 2 - 0.3), 0.55 + h * 0.48, zf + 0.12, false);
  box(g, w + 0.5, 0.28, 0.3, CREAM, x, 0.55 + h + 0.14, zf + 0.1, 0.03);
  box(g, 0.25, h, 0.26, CREAM, x - w / 2 - 0.125, 0.55 + h / 2, zf + 0.08, 0.03);
  box(g, 0.25, h, 0.26, CREAM, x + w / 2 + 0.125, 0.55 + h / 2, zf + 0.08, 0.03);
};

const gable = (g: THREE.Object3D, w: number, d: number, y: number, color: string, pitch = 0.36) => {
  const rd = d + 0.9, rise = d * pitch, rw = w + 0.9;
  const sh = new THREE.Shape(); sh.moveTo(-rd / 2, 0); sh.lineTo(rd / 2, 0); sh.lineTo(0, rise); sh.closePath();
  const rg = new THREE.ExtrudeGeometry(sh, { depth: rw, bevelEnabled: false }); rg.center();
  const roof = new THREE.Mesh(rg, toon(color));
  roof.rotation.y = Math.PI / 2; roof.position.set(0, y + rise / 2, 0); roof.castShadow = true; roof.receiveShadow = true;
  ink(roof, rd, rise, rw, 0.06);
  g.add(roof);
  return rise;
};
const pyramid = (g: THREE.Object3D, w: number, y: number, h: number, color: string) => {
  const m = new THREE.Mesh(new THREE.ConeGeometry(w * 0.72, h, 4, 1), toon(color));
  m.rotation.y = Math.PI / 4; m.position.set(0, y + h / 2, 0); m.castShadow = true;
  ink(m, w, h, w, 0.05);
  g.add(m);
};

const building = (root: THREE.Object3D, b: Building) => {
  const g = new THREE.Group();
  g.position.set(b.x, 0, b.z); g.rotation.y = b.face;
  root.add(g);
  const kind = b.kind || (b.sign && /HALL/.test(b.sign[0]) ? "hall" : "house");
  const zf = b.d / 2;
  const detail = STYLE.complexity !== "low";
  // body, plinth (darker terracotta band), corner pilasters, cornice
  box(g, b.w, b.h, b.d, b.wall, 0, b.h / 2, 0, 0.06);
  box(g, b.w + 0.24, 0.9, b.d + 0.24, b.base || "#b9775a", 0, 0.45, 0, 0.04);
  if (detail) for (const sx of [-1, 1]) box(g, 0.55, b.h - 0.9, 0.3, TRIM, sx * (b.w / 2 - 0.2), 0.9 + (b.h - 0.9) / 2, zf + 0.05, 0.03);
  box(g, b.w + 0.6, 0.45, b.d + 0.6, CREAM, 0, b.h + 0.22, 0, 0.05);
  if (detail) box(g, b.w + 0.1, 0.22, 0.2, TRIM, 0, b.h * 0.5 + 0.9, zf + 0.06, 0.02); // string course between floors
  // windows: as many as fit, never crossing the door, pilasters or cornice
  const cols = Math.max(2, Math.floor((b.w - 1.2) / 3.3));
  const rows = Math.max(1, Math.floor((b.h - 1.6) / 3.4));
  const doorX = 0;
  for (let row = 0; row < rows; row++) for (let i = 0; i < cols; i++) {
    const x = (i - (cols - 1) / 2) * ((b.w - 2.2) / Math.max(1, cols - 1) || 0);
    const y = 1.7 + 2.2 + row * 3.4;
    if (y + 1.3 > b.h - 0.3) continue;
    if (row === 0 && Math.abs(x - doorX) < (kind === "hall" ? 3.0 : 2.0)) continue;
    windowAt(g, x, y, zf, kind === "hall" ? 1.5 : 1.4, 2.0);
  }
  if (kind === "hall") {
    // town hall: double doors, columns, a pediment, a clock tower with a slate roof
    doorAt(g, doorX, zf, 2.8, 3.6, true);
    for (const sx of [-2.6, -1.9, 1.9, 2.6]) box(g, 0.5, b.h * 0.62, 0.5, CREAM, sx, b.h * 0.31 + 0.9, zf + 0.75, 0.03);
    box(g, 6.8, 0.5, 1.6, CREAM, 0, b.h * 0.62 + 1.15, zf + 0.5, 0.04);
    const t = new THREE.Group(); t.position.set(0, b.h + 0.45, -0.5); g.add(t);
    box(t, 4.2, 4.2, 4.2, b.wall, 0, 2.1, 0, 0.05);
    box(t, 4.7, 0.4, 4.7, CREAM, 0, 4.4, 0, 0.04);
    const clock = canvasTex(256, 256, (c) => {
      c.fillStyle = "#fbf3df"; c.beginPath(); c.arc(128, 128, 120, 0, Math.PI * 2); c.fill();
      c.strokeStyle = "#2b2530"; c.lineWidth = 14; c.stroke();
      c.lineCap = "round"; c.lineWidth = 12; c.beginPath(); c.moveTo(128, 128); c.lineTo(128, 52); c.stroke(); c.lineWidth = 10; c.beginPath(); c.moveTo(128, 128); c.lineTo(178, 150); c.stroke();
      for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; c.fillStyle = "#2b2530"; c.fillRect(128 + Math.cos(a) * 96 - 5, 128 + Math.sin(a) * 96 - 5, 10, 10); }
    });
    const cm = new THREE.Mesh(new THREE.CircleGeometry(1.4, 32), new THREE.MeshBasicMaterial({ map: clock }));
    cm.position.set(0, 2.2, 2.12); t.add(cm);
    pyramid(t, 4.8, 4.6, 3.4, b.roof);
    if (b.sign) sign(g, b.sign[0], b.sign[1], b.sign[2], Math.min(b.w - 3, 8), 1.4, 0, b.h * 0.62 + 2.1, zf + 1.35, 0, b.sign[0].length > 8 ? 70 : 92);
    gable(g, b.w, b.d, b.h + 0.45, b.roof, 0.18);
  } else {
    doorAt(g, doorX, zf);
    gable(g, b.w, b.d, b.h + 0.45, b.roof, kind === "shop" ? 0.22 : 0.36);
    if (b.sign) {
      // shop sign above the door with a small awning
      sign(g, b.sign[0], b.sign[1], b.sign[2], Math.min(b.w - 2, 7), 1.3, 0, 5.2, zf + 0.3, 0, b.sign[0].length > 8 ? 70 : 92);
      if (detail) { const aw = box(g, 3.6, 0.18, 1.4, b.awning || "#3f6f8f", 0, 4.45, zf + 0.7, 0.03); aw.rotation.x = 0.25; }
    }
    if (detail && STYLE.complexity === "high") for (let i = 0; i < cols; i++) { const x = (i - (cols - 1) / 2) * ((b.w - 2.2) / Math.max(1, cols - 1)); if (Math.abs(x) > 2) box(g, 1.6, 0.4, 0.5, "#4f8a3c", x, 2.75, zf + 0.35, 0.02); }
  }
  return g;
};
const tree = (root: THREE.Object3D, x: number, z: number, s = 1) => {
  box(root, 0.8 * s, 3 * s, 0.8 * s, "#7a5233", x, 1.5 * s, z, 0.05);
  box(root, 3.4 * s, 2.4 * s, 3.4 * s, "#5f9e3d", x, 3.8 * s, z, 0.06);
  box(root, 2.2 * s, 1.6 * s, 2.2 * s, "#6fb048", x, 5.6 * s, z, 0.06);
};
const lamp = (root: THREE.Object3D, x: number, z: number) => {
  box(root, 0.3, 6, 0.3, "#2f3540", x, 3, z, 0.04);
  box(root, 0.9, 1, 0.9, toon("#ffd98a", 0.6), x, 6.4, z, 0.05);
  box(root, 1.1, 0.25, 1.1, "#2f3540", x, 7.0, z, 0.04);
};
const bench = (root: THREE.Object3D, x: number, z: number, ry: number) => {
  const g = new THREE.Group(); g.position.set(x, 0, z); g.rotation.y = ry; root.add(g);
  box(g, 3.2, 0.25, 1, "#a8743f", 0, 1, 0, 0.04); box(g, 3.2, 0.8, 0.2, "#a8743f", 0, 1.6, -0.45, 0.04);
  box(g, 0.25, 1, 0.9, "#2f3540", -1.3, 0.5, 0, 0.03); box(g, 0.25, 1, 0.9, "#2f3540", 1.3, 0.5, 0, 0.03);
};

// Story props: built from the same toon boxes and ink hulls, so they read as part of the town.
const buildProp = (root: THREE.Object3D, p: Prop) => {
  const g = new THREE.Group();
  g.position.set(p.at[0], 0, p.at[1]); g.rotation.y = p.yaw ?? 0;
  root.add(g);
  const c = p.color;
  switch (p.kind) {
    case "car": {
      const body = c || "#d33a2c";
      box(g, 2.2, 1.1, 4.2, body, 0, 0.9, 0, 0.05); box(g, 1.9, 0.9, 2.2, body, 0, 1.9, -0.2, 0.05);
      box(g, 1.7, 0.7, 2.0, toon("#9fd3ff", 0.15), 0, 1.95, -0.2, false);
      [[-1.05, 1.3], [1.05, 1.3], [-1.05, -1.3], [1.05, -1.3]].forEach(([x, z]) => box(g, 0.35, 0.9, 0.9, "#1f1f24", x, 0.45, z, 0.03));
      box(g, 0.5, 0.25, 0.1, toon("#fff3b0", 0.6), -0.6, 1.05, 2.12, false); box(g, 0.5, 0.25, 0.1, toon("#fff3b0", 0.6), 0.6, 1.05, 2.12, false);
      break;
    }
    case "castle": {
      const st = c || "#cfc6b4";
      box(g, 7, 6, 5, st, 0, 3, 0, 0.06);
      [[-3.5, -2.5], [3.5, -2.5], [-3.5, 2.5], [3.5, 2.5]].forEach(([x, z]) => { box(g, 2.2, 9, 2.2, st, x, 4.5, z, 0.06); for (let i = 0; i < 2; i++) box(g, 0.7, 0.7, 0.7, st, x - 0.7 + i * 1.4, 9.35, z, 0.04); });
      box(g, 2.4, 3.4, 0.3, "#6b3f2a", 0, 1.7, 2.55, 0.05);
      box(g, 3.6, 0.15, 2.4, "#d33a2c", 0, 6.2, 0, 0.03);
      break;
    }
    case "house": box(g, 8, 6, 6, c || "#e7c9a0", 0, 3, 0, 0.06); box(g, 8.6, 1.2, 6.6, "#9c4a3a", 0, 6.6, 0, 0.05); break;
    case "pool": box(g, 4, 0.5, 3, "#e9f1f5", 0, 0.25, 0, 0.04); box(g, 3.5, 0.08, 2.5, toon("#3fb6ff", 0.25), 0, 0.52, 0, false); break;
    case "gold": for (let i = 0; i < 3; i++) box(g, 0.9, 0.35, 0.45, toon("#f2c230", 0.25), (i % 2) * 0.3, 0.2 + i * 0.36, 0, 0.03); break;
    case "diamond": { const d = box(g, 0.45, 0.45, 0.45, toon("#7fe7ff", 0.5), 0, 0.6, 0, 0.03); d.rotation.set(0.6, 0.6, 0); break; }
    case "crown": box(g, 0.8, 0.35, 0.8, c || "#f2c230", 0, 0.2, 0, 0.03); break;
    case "cake": box(g, 1.1, 0.7, 1.1, "#f6e2c6", 0, 0.35, 0, 0.03); box(g, 1.15, 0.2, 1.15, "#e0506a", 0, 0.8, 0, 0.03); break;
    case "box": {
      // a cardboard-box home: open side toward the camera, a flap on top
      box(g, 2.8, 2.2, 0.15, "#b98b55", 0, 1.1, -1.2, 0.04); box(g, 0.15, 2.2, 2.4, "#b98b55", -1.4, 1.1, 0, 0.04); box(g, 0.15, 2.2, 2.4, "#b98b55", 1.4, 1.1, 0, 0.04);
      const flap = box(g, 2.9, 0.12, 2.5, "#c99a62", 0, 2.25, 0, 0.04); flap.rotation.x = -0.12;
      sign(g, "HOME", "#c99a62", "#5a3b1c", 1.4, 0.5, 0.6, 1.5, 1.25, 0, 70);
      break;
    }
    case "dog": case "cat": {
      const fur = p.kind === "dog" ? ["#c98a4b", "#f2f2f2", "#3b2a20"][Math.abs(Math.round(p.at[0] * 7)) % 3] : "#8a8a8a";
      box(g, 0.7, 0.6, 1.3, fur, 0, 0.75, 0, 0.03); box(g, 0.6, 0.6, 0.6, fur, 0, 1.2, 0.75, 0.03);
      [[-0.22, 0.4], [0.22, 0.4], [-0.22, -0.4], [0.22, -0.4]].forEach(([x, z]) => box(g, 0.18, 0.5, 0.18, fur, x, 0.25, z, 0.02));
      box(g, 0.16, 0.16, 0.05, "#111111", -0.14, 1.3, 1.06, false); box(g, 0.16, 0.16, 0.05, "#111111", 0.14, 1.3, 1.06, false);
      if (p.collar) { box(g, 0.66, 0.14, 0.66, toon("#7fe7ff", 0.6), 0, 0.92, 0.75, 0.02); const gem = box(g, 0.2, 0.2, 0.2, toon("#bff7ff", 0.9), 0, 0.85, 1.08, false); gem.rotation.set(0.6, 0.6, 0); }
      break;
    }
    case "bird": box(g, 0.4, 0.35, 0.6, "#9aa4ad", 0, 0.3, 0, 0.02); box(g, 0.3, 0.3, 0.3, "#9aa4ad", 0, 0.55, 0.3, 0.02); break;
    default: box(g, 1, 1, 1, c || "#888888", 0, 0.5, 0, 0.04);
  }
};

export class World {
  root = new THREE.Group();
  cast: Record<string, Char> = {};
  extras: Char[] = [];
  objects!: StoryObjects;
  constructor(public plan: Plan) {
    setStyle(plan.style); // preset knobs before any material is made
    const R = this.root, W = plan.world;
    R.add(skyMesh(W.sky[0], W.sky[1]));
    // warm daylight: sun colour from the warmth knob, soft sky/ground fill, strong but soft-edged shadows
    const warm = new THREE.Color("#ffffff").lerp(new THREE.Color("#ffc890"), STYLE.warmth * 0.75);
    R.add(new THREE.HemisphereLight("#d8e8ff", "#cfa77e", (W.hemi ?? 0.8) + (1 - STYLE.shadow) * 0.5));
    R.add(new THREE.AmbientLight(new THREE.Color("#fff1e0").lerp(new THREE.Color("#ffe0c0"), STYLE.warmth), 0.18));
    const sun = new THREE.DirectionalLight(W.sun?.color ?? warm, W.sun?.intensity ?? 3.0);
    sun.position.set(...(W.sun?.pos ?? [-34, 46, 22])); // low side-front sun: long, visible ground shadows across the plaza
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096, 4096);
    sun.shadow.intensity = 0.5 + 0.5 * STYLE.shadow;
    sun.shadow.radius = 3;
    const sc = sun.shadow.camera; sc.left = -55; sc.right = 55; sc.top = 60; sc.bottom = -45; sc.near = 1; sc.far = 200;
    sun.shadow.bias = -0.0012; sun.shadow.normalBias = 0.07; // no acne streaks on flat shirts
    R.add(sun); R.add(sun.target);
    if (STYLE.material !== "toon") {
      // polished look: a soft cool rim from behind separates avatars from the buildings (no shadows, no outlines)
      const rim = new THREE.DirectionalLight("#cfe0ff", 0.9); rim.position.set(30, 28, -40); R.add(rim);
      R.add(new THREE.HemisphereLight("#ffffff", "#e8d2b4", 0.25)); // a little more skin and cloth fill than the toon ramp needed
    }
    const gm = STYLE.material === "toon" ? new THREE.MeshToonMaterial({ map: groundTex(W.ground), gradientMap: RAMP }) : new THREE.MeshStandardMaterial({ map: groundTex(W.ground), roughness: 0.92, metalness: 0 });
    if (W.layout === "block") {
      // story world on one floating block: a grass top over a dirt slab, edges visible, nothing else under the sky
      const B = W.block || { width: 14, depth: 14, thickness: 2.4 };
      const dirt = toon("#7a5230", 0, 0.9), grass = new THREE.MeshStandardMaterial({ map: groundTex("grass"), roughness: 0.92, metalness: 0 });
      const slab = new THREE.Group(); slab.name = "floating-block"; R.add(slab);
      const side = new THREE.Mesh(new THREE.BoxGeometry(B.width, B.thickness, B.depth), dirt); side.position.y = -B.thickness / 2; side.castShadow = true; side.receiveShadow = true; slab.add(side);
      const top = new THREE.Mesh(new THREE.BoxGeometry(B.width + 0.2, 0.35, B.depth + 0.2), grass); top.position.y = 0.17; top.receiveShadow = true; slab.add(top);
    } else {
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), gm);
    ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; R.add(ground);
    }
    if (W.layout === "street") {
      // paved sidewalk in front of the shops, asphalt road with lane marks (camera side stays open)
      cobbles(R, -62, 62, -16.6, -10.2, 5);
      for (let i = -10; i <= 10; i++) box(R, 3, 0.04, 0.4, "#f0d35a", i * 10, 0.05, 2, false);
    } else if (W.ground === "cobble") {
      cobbles(R, -29, 29, -17, 27.5, 11);
    }
    W.buildings.forEach((b) => building(R, b));
    // backdrop ring: simple houses all around the town, so no camera ever looks past the town at a bare plain
    if (STYLE.complexity !== "low" && W.layout !== "block") {
      const walls = ["#f3b48c", "#e08e6d", "#ecc9a0", "#f6d5b2", "#d98a6c"], roofs = ["#3c4a6b", "#2f3a56", "#6b4a3a"];
      for (let i = 0; i < 28; i++) {
        const a = (i / 28) * Math.PI * 2, r = 74 + (i % 3) * 6;
        const x = Math.sin(a) * r, z = Math.cos(a) * r;
        if (W.buildings.some((b) => Math.hypot(b.x - x, b.z - z) < 16)) continue;
        const g = new THREE.Group(); g.position.set(x, 0, z); g.rotation.y = Math.atan2(-x, -z); R.add(g);
        const w = 12 + (i % 4) * 2, h = 9 + (i % 5) * 2.2;
        box(g, w, h, 10, walls[i % 5], 0, h / 2, 0, 0.06);
        box(g, w + 0.5, 0.4, 10.5, CREAM, 0, h + 0.2, 0, 0.04);
        gable(g, w, 10, h + 0.4, roofs[i % 3], 0.34);
        for (let row = 0; row < Math.floor((h - 2) / 3.4); row++) for (let k = -1; k <= 1; k++) box(g, 1.5, 1.9, 0.12, toon(GLASS, 0.25), k * (w / 3.2), 3.6 + row * 3.4, 5.06, false);
      }
    }
    W.trees.forEach(([x, z], i) => tree(R, x, z, 1 + (i % 2) * 0.2));
    W.lamps.forEach(([x, z]) => lamp(R, x, z));
    W.benches.forEach(([x, z, ry]) => bench(R, x, z, ry));
    (plan.props || []).forEach((p) => buildProp(R, p));
    plan.cast.forEach((c) => { const ch = new Char(c.look, 1); ch.setHat(0); this.cast[c.id] = ch; R.add(ch.root); });
    plan.extras.forEach((e) => { const ch = new Char(e.look, 1); ch.setHat(0); this.extras.push(ch); R.add(ch.root); });
    this.objects = new StoryObjects(R, plan.objects || [], plan.interactions || []); // real 3D story objects (objects.ts)
  }
}

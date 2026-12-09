// Shared building blocks: surface materials, canvas textures for signs/faces, sprite stickers.
// Visual preset "Classic Roblox Story Cinematic" v2: polished 3D (physically based materials, soft roughness, natural
// lighting and shadows) and NO black outlines, permanently (user rule 2026-12-09).
import * as THREE from "three";

/** THE central render configuration for every scene, preview, character, still and final video. It is a constant:
 *  no plan, saved style, character preset, story or project can change it (setStyle() always re-applies it).
 *  Natural shadows, contact shadows and lighting stay on; only black contour outlines are gone. */
export const RENDER = Object.freeze({
  characterOutlines: false,     // inverted-hull black contours around characters: OFF
  toonOutlines: false,          // cartoon outline hulls on buildings, signs and props: OFF
  edgeDetectionOutlines: false, // no edge-detection / outline post-processing pass exists in this renderer
  blackContourMaterials: false, // no black back-face materials are created
  material: "polished" as const, // MeshStandardMaterial (normal 3D lighting), never the toon ramp
  naturalShadows: true,         // sun shadow maps + soft contact shadows: ON
  lighting3d: true,
});
export const INK = "#17131a"; // ink colour for drawn details (eyes, brows, sign borders), never for outline geometry
/** style knobs from plan.style (set once per render by the World before anything is built) */
export type Style = {
  preset: string; outline: number; shadow: number; warmth: number; saturation: number;
  head: number; complexity: "low" | "normal" | "high"; fov: number; material: "polished" | "toon";
};
export const DEFAULT_STYLE: Style = { preset: "classic-roblox-story-cinematic", outline: 0, shadow: 0.85, warmth: 0.6, saturation: 1, head: 1, complexity: "normal", fov: 1, material: "polished" };
export const STYLE: Style = { ...DEFAULT_STYLE };
/** applies a plan's style; outline and material are always forced from RENDER (an old plan with outline 1 or
 *  material "toon" renders without outlines anyway) */
export const setStyle = (s?: Partial<Style>) => {
  const next = { ...DEFAULT_STYLE, ...(s || {}), outline: 0, material: RENDER.material };
  if (JSON.stringify(next) !== JSON.stringify(STYLE)) { Object.assign(STYLE, next); matCache.clear(); }
};

const grad = (() => {
  // 4-step matte ramp: core shadow / shade / mid / lit (slightly stylized, not hard cel bands)
  const d = new Uint8Array([104, 104, 104, 255, 160, 160, 160, 255, 214, 214, 214, 255, 255, 255, 255, 255]);
  const t = new THREE.DataTexture(d, 4, 1, THREE.RGBAFormat);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
})();
export const RAMP = grad;

/** colour through the preset's saturation knob */
export const tint = (color: string) => {
  const c = new THREE.Color(color);
  if (STYLE.saturation !== 1) { const h = { h: 0, s: 0, l: 0 }; c.getHSL(h); c.setHSL(h.h, Math.min(1, h.s * STYLE.saturation), h.l); }
  return c;
};

const matCache = new Map<string, THREE.Material>();
/** one surface: polished = MeshStandardMaterial (plastic-like Roblox parts: soft highlight, no metal),
 *  toon = the old 4-step ramp. rough: 0 glossy .. 1 matte (hair and plastic shine a little, cloth is matte). */
export const surface = (opts: { color?: string | THREE.Color; map?: THREE.Texture; emissive?: number; rough?: number }) => {
  const color = opts.color === undefined ? new THREE.Color("#ffffff") : typeof opts.color === "string" ? tint(opts.color) : opts.color;
  const m = STYLE.material === "toon"
    ? new THREE.MeshToonMaterial({ color, map: opts.map || null, gradientMap: grad })
    : new THREE.MeshStandardMaterial({ color, map: opts.map || null, roughness: opts.rough ?? 0.72, metalness: 0, envMapIntensity: 0.6 });
  if (opts.emissive) { m.emissive = opts.color === undefined ? new THREE.Color("#ffffff") : (typeof opts.color === "string" ? tint(opts.color) : opts.color); m.emissiveIntensity = opts.emissive; }
  return m;
};
export const toon = (color: string, emissive = 0, rough?: number) => {
  const k = color + "|" + emissive + "|" + (rough ?? "");
  if (!matCache.has(k)) matCache.set(k, surface({ color, emissive, rough }));
  return matCache.get(k)!;
};
/** former outline hook (an inverted-hull black contour per block). Disabled by RENDER: it adds nothing to the mesh,
 *  so no character, building, sign or prop can get a black contour whatever a plan or preset says. */
export const ink = (m: THREE.Mesh, _w?: number, _h?: number, _d?: number, _t?: number) => m;

const boxGeo = new Map<string, THREE.BoxGeometry>();
export const geo = (w: number, h: number, d: number) => {
  const k = `${w}|${h}|${d}`;
  if (!boxGeo.has(k)) boxGeo.set(k, new THREE.BoxGeometry(w, h, d));
  return boxGeo.get(k)!;
};

export const box = (parent: THREE.Object3D, w: number, h: number, d: number, color: string | THREE.Material | THREE.Material[],
  x = 0, y = 0, z = 0, t: number | false = 0.045) => {
  const mat = typeof color === "string" ? toon(color) : color;
  const m = new THREE.Mesh(geo(w, h, d), mat as THREE.Material);
  m.position.set(x, y, z);
  m.castShadow = true; m.receiveShadow = true;
  if (t !== false) ink(m, w, h, d, t);
  parent.add(m);
  return m;
};

export const canvasTex = (w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) => {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d")!;
  draw(g);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
};

/** unlit sign face (painted signs lit by a side sun go grey: gotcha from cartoon-3d-short) */
export const signTex = (text: string, bg: string, fg: string, w = 512, h = 160, font = 92) =>
  canvasTex(w, h, (g) => {
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    g.strokeStyle = INK; g.lineWidth = 14; g.strokeRect(7, 7, w - 14, h - 14);
    g.fillStyle = fg; g.font = `900 ${font}px "DejaVu Sans", Arial, sans-serif`;
    g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(text, w / 2, h / 2 + 4);
  });

export const sign = (parent: THREE.Object3D, text: string, bg: string, fg: string, w: number, h: number,
  x: number, y: number, z: number, ry = 0, font = 92) => {
  const tex = signTex(text, bg, fg, 512, Math.round((512 * h) / w), font);
  const faceM = new THREE.MeshBasicMaterial({ map: tex });
  const side = toon(bg);
  const m = new THREE.Mesh(geo(w, h, 0.18), [side, side, side, side, faceM, side]);
  m.position.set(x, y, z); m.rotation.y = ry;
  ink(m, w, h, 0.18, 0.04);
  parent.add(m);
  return m;
};

/** comic sticker: camera-facing sprite, drawn on top, pops in (0.6 -> 1.15 -> 1) */
export type Sticker = { sprite: THREE.Sprite; at: number; dur: number; size: number; follow?: () => THREE.Vector3 };
export const makeSticker = (text: string, fill: string, size: number, at: number, dur: number, pos: THREE.Vector3 | (() => THREE.Vector3)): Sticker => {
  const W = 512, H = 256;
  const tex = canvasTex(W, H, (g) => {
    g.font = `900 ${text.length > 4 ? 120 : 170}px "DejaVu Sans", Arial, sans-serif`;
    g.textAlign = "center"; g.textBaseline = "middle";
    g.lineJoin = "round";
    g.fillStyle = INK; g.fillText(text, W / 2 + 10, H / 2 + 12);
    g.strokeStyle = INK; g.lineWidth = 26; g.strokeText(text, W / 2, H / 2);
    g.fillStyle = fill; g.fillText(text, W / 2, H / 2);
  });
  const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true });
  const s = new THREE.Sprite(mat);
  s.renderOrder = 999;
  if (typeof pos !== "function") s.position.copy(pos);
  return { sprite: s, at, dur, size, follow: typeof pos === "function" ? pos : undefined };
};
export const poseSticker = (s: Sticker, f: number) => {
  const t = f - s.at;
  const on = t >= 0 && t < s.dur;
  s.sprite.visible = on;
  if (!on) return;
  if (s.follow) s.sprite.position.copy(s.follow());
  const pop = t < 3 ? 0.6 + (0.55 * t) / 3 : t < 6 ? 1.15 - (0.15 * (t - 3)) / 3 : 1;
  const out = s.dur - t < 4 ? (s.dur - t) / 4 : 1;
  const k = s.size * pop * out;
  s.sprite.scale.set(k * 2, k, 1);
  s.sprite.position.y += Math.sin(t * 0.25) * 0.02 * s.size;
};

export const rng = (seed: number) => () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};
export const smooth = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * t * (t * (t * 6 - 15) + 10); };

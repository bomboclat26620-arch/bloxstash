// Characters page preview: the SAME CharacterFactory (templates/bloxstash-town/src/bx/chars.ts), poses and toon
// lighting that render the videos, in a small three.js turntable. Also exports the built model as GLB.
import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { Char, Look, Expr } from "../templates/bloxstash-town/src/bx/chars";
import { POSES, rest } from "../templates/bloxstash-town/src/bx/director";
import { setStyle } from "../templates/bloxstash-town/src/bx/kit";

export type CharPreview = { update(look: Look): void; pose(name: string): void; expr(e: Expr): void; view(angle: number | null): void; light(angle: number): void; zoom(k: number): void; exportGLB(): Promise<Blob>; snapshot(): string; destroy(): void };

export function mountCharacterPreview(el: HTMLElement, look: Look, style?: Record<string, unknown>): CharPreview {
  setStyle(style as never);
  const w = el.clientWidth || 360, h = el.clientHeight || 480;
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setSize(w, h);
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.NeutralToneMapping;
  el.innerHTML = ""; el.appendChild(renderer.domElement);
  const scene = new THREE.Scene(); scene.background = new THREE.Color("#2a2533");
  const cam = new THREE.PerspectiveCamera(32, w / h, 0.1, 200);
  // same light recipe as the town (hemisphere sky/ground + warm key sun with soft shadows) plus a cool rim light that
  // separates the avatar from the dark background; "light" buttons move the key light around the model.
  scene.add(new THREE.HemisphereLight("#d8e8ff", "#cfa77e", 1.0));
  scene.add(new THREE.AmbientLight("#fff1e0", 0.18));
  const sun = new THREE.DirectionalLight("#ffe2c0", 2.6); sun.position.set(-6, 10, 8); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 4; sun.shadow.bias = -0.0008; sun.shadow.normalBias = 0.04;
  const sc = sun.shadow.camera as THREE.OrthographicCamera; sc.left = -6; sc.right = 6; sc.top = 9; sc.bottom = -3;
  scene.add(sun);
  const rim = new THREE.DirectionalLight("#bcd3ff", 1.1); rim.position.set(6, 6, -8); scene.add(rim);
  const floor = new THREE.Mesh(new THREE.CircleGeometry(4, 40), new THREE.MeshStandardMaterial({ color: "#e3d2b2", roughness: 0.9 }));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
  const turn = new THREE.Group(); scene.add(turn);
  let ch: Char | null = null, poseName = "idle", face: Expr = "smile", angle: number | null = null, f = 0, raf = 0, drag: number | null = null, yaw = 0.5, dist = 15;
  const onWheel = (e: WheelEvent) => { e.preventDefault(); dist = Math.max(7, Math.min(24, dist + Math.sign(e.deltaY) * 1.2)); };
  renderer.domElement.addEventListener("wheel", onWheel, { passive: false });
  const build = (L: Look) => { if (ch) turn.remove(ch.root); ch = new Char(L, 1); ch.setHat(0); turn.add(ch.root); };
  build(look);
  const onDown = (e: PointerEvent) => { drag = e.clientX; angle = null; };
  const onMove = (e: PointerEvent) => { if (drag !== null) { yaw += (e.clientX - drag) * 0.01; drag = e.clientX; } };
  const onUp = () => { drag = null; };
  renderer.domElement.addEventListener("pointerdown", onDown); window.addEventListener("pointermove", onMove); window.addEventListener("pointerup", onUp);
  const tick = () => {
    f++;
    if (ch) {
      rest(ch);
      (POSES[poseName] || POSES.idle)(ch, f);
      ch.setFace(face, poseName === "talk" && ((f >> 2) & 1) === 0, ((f + 11) % 90) < 3);
      if (poseName === "talk") { ch.armR.rotation.x = -0.35; ch.elbowR.rotation.x = -0.9 - Math.sin(f * 0.27) * 0.3; }
    }
    if (angle === null && drag === null) yaw += 0.006;
    turn.rotation.y = angle ?? yaw;
    cam.position.set(0, 2.9 + 1.3 * dist / 15, dist); cam.lookAt(0, 2.9, 0);
    renderer.render(scene, cam);
    raf = requestAnimationFrame(tick);
  };
  tick();
  return {
    update(L) { build(L); },
    pose(n) { poseName = n; },
    expr(e) { face = e; },
    view(a) { angle = a; },
    light(a) { sun.position.set(Math.sin(a) * 10, 10, Math.cos(a) * 10); },
    zoom(k) { dist = Math.max(7, Math.min(24, dist * k)); },
    snapshot() { renderer.render(scene, cam); return renderer.domElement.toDataURL("image/jpeg", 0.85); },
    exportGLB() {
      return new Promise((resolve, reject) => {
        if (!ch) return reject(new Error("no character"));
        rest(ch); ch.root.updateMatrixWorld(true);
        new GLTFExporter().parse(ch.root, (r) => resolve(new Blob([r as ArrayBuffer], { type: "model/gltf-binary" })), (e) => reject(e), { binary: true, onlyVisible: true });
      });
    },
    destroy() { cancelAnimationFrame(raf); window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerup", onUp); renderer.dispose(); el.innerHTML = ""; },
  };
}

// Per-frame direction from plan data. Camera grammar is the hat-town Director's (roblox-reels story.ts):
// smootherstep glides between keys, every hold creeps in, 7-frame flip-kick on impacts, blinks, mouth flaps only
// inside talk windows. Pure function of the frame: the same frame always renders the same picture.
import * as THREE from "three";
import { smooth, makeSticker, poseSticker, Sticker } from "./kit";
import { World } from "./world";
import { Char, Expr } from "./chars";
import type { Plan, Beat, V3 } from "./plan";

const lerp3 = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const rest = (c: Char) => { c.seat.visible = false; for (const g of [c.armL, c.armR, c.elbowL, c.elbowR, c.legL, c.legR, c.kneeL, c.kneeR, c.head, c.hips]) g.rotation.set(0, 0, 0); c.chest.rotation.set(c.chestBase, 0, 0); c.hips.position.y = 0; };
const blinkAt = (f: number, seed: number) => ((f + Math.floor(seed * 37)) % 67) < 3;
const talking = (f: number, wins: [number, number][] = []) => wins.some(([a, b]) => f >= a && f < b) && ((f >> 2) & 1) === 0;
const faceTo = (c: Char, x: number, z: number) => { c.root.rotation.y = Math.atan2(x - c.root.position.x, z - c.root.position.z); };

export const shotAt = (plan: Plan, f: number) => { let i = 0; while (i + 1 < plan.shots.length && plan.shots[i + 1].a <= f) i++; return i; };

export const camAt = (plan: Plan, f: number) => {
  const s = plan.shots[shotAt(plan, f)], K = s.keys;
  let p = K[0].p, l = K[0].l, fov = K[0].fov;
  for (let i = 0; i + 1 < K.length; i++) {
    if (f >= K[i].f) {
      const t = smooth((f - K[i].f) / Math.max(1, K[i + 1].f - K[i].f));
      p = lerp3(K[i].p, K[i + 1].p, t); l = lerp3(K[i].l, K[i + 1].l, t); fov = K[i].fov + (K[i + 1].fov - K[i].fov) * t;
    }
  }
  const c = (s.creep ?? 0.0012) * (f - s.a);
  p = lerp3(p, l, Math.min(0.35, c));
  let kick = 0;
  for (const kf of plan.kicks) { const d = f - kf; if (d >= 0 && d < 7) kick += (d % 2 ? -1 : 1) * (1 - d / 7) * 0.22; }
  return { p, l: [l[0] + kick, l[1] + kick * 0.6, l[2]] as V3, fov: fov * (plan.style?.fov ?? 1), roll: kick * 0.04 };
};

export const POSES: Record<string, (c: Char, f: number) => void> = {
  idle: () => {},
  wave: (c, f) => { c.armR.rotation.z = Math.PI * 0.78 + Math.sin(f * 0.5) * 0.2; c.elbowR.rotation.z = 0.35 + Math.sin(f * 0.5) * 0.35; },
  point: (c) => { c.armR.rotation.x = -1.45; c.armR.rotation.z = 0.12; c.elbowR.rotation.x = -0.1; c.chest.rotation.y = -0.12; },
  armsUp: (c) => { c.armL.rotation.z = -2.5; c.armR.rotation.z = 2.5; },
  cheer: (c, f) => { c.armL.rotation.z = -2.4 - Math.sin(f * 0.6) * 0.2; c.armR.rotation.z = 2.4 + Math.sin(f * 0.6) * 0.2; c.hips.position.y = Math.abs(Math.sin(f * 0.3)) * 0.25; },
  shrug: (c) => { c.armL.rotation.z = -0.35; c.armR.rotation.z = 0.35; c.elbowL.rotation.x = c.elbowR.rotation.x = -1.4; c.elbowL.rotation.z = -0.6; c.elbowR.rotation.z = 0.6; c.head.rotation.z = 0.1; },
  facepalm: (c) => { c.armR.rotation.x = -1.2; c.armR.rotation.z = 0.35; c.elbowR.rotation.x = -2.1; c.head.rotation.x = 0.25; },
  cross: (c) => { c.armL.rotation.x = c.armR.rotation.x = -0.35; c.elbowL.rotation.x = c.elbowR.rotation.x = -1.7; c.elbowL.rotation.y = 0.9; c.elbowR.rotation.y = -0.9; },
  think: (c) => { c.armR.rotation.x = -0.9; c.armR.rotation.z = 0.2; c.elbowR.rotation.x = -2.2; c.elbowL.rotation.x = -1.4; c.elbowL.rotation.y = 0.8; c.head.rotation.z = 0.12; },
  walk: (c, f) => { const sw = Math.sin(f * 0.32) * 0.5; c.legL.rotation.x = sw; c.legR.rotation.x = -sw; c.kneeL.rotation.x = Math.max(0, sw) * 1.0; c.kneeR.rotation.x = Math.max(0, -sw) * 1.0; c.armL.rotation.x = -sw * 0.7; c.armR.rotation.x = sw * 0.7; c.elbowL.rotation.x = c.elbowR.rotation.x = -0.35; c.hips.position.y = Math.abs(Math.cos(f * 0.32)) * 0.08; },
  // run: faster, longer stride, bent arms, forward lean, a bounce on every step
  run: (c, f) => { const sw = Math.sin(f * 0.62) * 0.95; c.legL.rotation.x = sw; c.legR.rotation.x = -sw; c.kneeL.rotation.x = Math.max(0, sw) * 1.6 + 0.2; c.kneeR.rotation.x = Math.max(0, -sw) * 1.6 + 0.2; c.armL.rotation.x = -sw * 1.1; c.armR.rotation.x = sw * 1.1; c.elbowL.rotation.x = c.elbowR.rotation.x = -1.35; c.armL.rotation.z = -0.15; c.armR.rotation.z = 0.15; c.chest.rotation.x = c.chestBase + 0.18; c.hips.rotation.x = 0.08; c.hips.position.y = Math.abs(Math.cos(f * 0.62)) * 0.32; },
  // jump: crouch, take off, arms up at the top, land (20-frame cycle, feet never under the floor)
  jump: (c, f) => { const t = (f % 20) / 20; const air = t > 0.2 && t < 0.85 ? Math.sin(((t - 0.2) / 0.65) * Math.PI) : 0; const crouch = t <= 0.2 ? Math.sin((t / 0.2) * Math.PI) : 0; c.hips.position.y = air * 1.6 - crouch * 0.3; c.legL.rotation.x = c.legR.rotation.x = -crouch * 0.6 - air * 0.5; c.kneeL.rotation.x = c.kneeR.rotation.x = crouch * 1.1 + air * 1.0; c.armL.rotation.z = -0.4 - air * 2.0; c.armR.rotation.z = 0.4 + air * 2.0; },
  // sit: on a block stool; thighs forward, shins down (one-piece legs are tilted forward, hips lowered to the seat)
  sit: (c) => { c.seat.visible = true; c.hips.position.y = -0.82; c.legL.rotation.x = c.legR.rotation.x = -1.5; c.kneeL.rotation.x = c.kneeR.rotation.x = 1.5; c.armL.rotation.x = c.armR.rotation.x = -0.3; c.elbowL.rotation.x = c.elbowR.rotation.x = -0.9; },
};

export class Director {
  stickers: Sticker[] = [];
  beats: Record<string, Beat[]> = {};
  constructor(public w: World, public plan: Plan) {
    for (const b of plan.beats) (this.beats[b.id] ||= []).push(b);
    Object.values(this.beats).forEach((list) => list.sort((a, b) => a.from - b.from));
    for (const s of plan.stickers) {
      const c = s.on ? w.cast[s.on] : null;
      const st = makeSticker(s.text, s.color, s.size, s.at, s.dur, c ? () => c.head.localToWorld(new THREE.Vector3(0.9, 2.4, 0)) : new THREE.Vector3(...(s.pos || [0, 8, 0])));
      this.stickers.push(st); w.root.add(st.sprite);
    }
  }

  update(f: number, cam: THREE.PerspectiveCamera) {
    const { w, plan } = this;
    const frozen = !!plan.quiet && f >= plan.quiet[0] && f < plan.quiet[1];
    const ca = camAt(plan, f);
    cam.position.set(...ca.p); cam.fov = ca.fov; cam.up.set(0, 1, 0); cam.lookAt(...ca.l);
    cam.rotateZ(ca.roll); cam.updateProjectionMatrix();

    plan.cast.forEach((m, ci) => {
      const c = w.cast[m.id];
      rest(c);
      const list = this.beats[m.id] || [];
      let b: Beat | undefined;
      for (const x of list) if (f >= x.from && f < x.to) b = x;
      const home = b?.at || m.home;
      let x = home[0], z = home[1];
      let walking = false;
      if (b?.walkTo) {
        const t = b.pose === "run" ? (f - b.from) / Math.max(1, b.to - b.from) : smooth((f - b.from) / Math.max(1, Math.min(b.to - b.from, 45))); // a runner keeps running through the shot
        x = home[0] + (b.walkTo[0] - home[0]) * t; z = home[1] + (b.walkTo[1] - home[1]) * t;
        walking = t < 1;
      }
      c.root.position.set(x, 0, z);
      if (walking && b?.walkTo) faceTo(c, b.walkTo[0], b.walkTo[1]);
      else if (b?.faceTo) faceTo(c, b.faceTo[0], b.faceTo[1]);
      else c.root.rotation.y = b?.yaw ?? 0;
      (POSES[walking ? (b?.pose === "run" ? "run" : "walk") : b?.pose || "idle"] || POSES.idle)(c, f);
      if (b?.headUp) c.head.rotation.x = -b.headUp;
      const e: Expr = b?.expr || "neutral";
      const tk = talking(f, b?.talk);
      if ((b?.talk || []).some(([x, y]) => f >= x && f < y) && (!b?.pose || b.pose === "idle") && !walking) { c.armR.rotation.x = -0.35; c.elbowR.rotation.x = -0.9 - Math.sin(f * 0.27) * 0.3; c.head.rotation.y = Math.sin(f * 0.11) * 0.08; } // speaking hands
      c.setFace(e, tk, e !== "wink" && !frozen && blinkAt(f, ci * 0.37 + 0.2));
    });

    // Background people: STATIONARY unless the plan has an explicit crowd action (motion policy, BlockViral V3).
    // No wandering loops, no idle bob, no turning, no gestures. A crowd run moves them away from the main character and
    // they stay where the run ended; a cheer / turn lasts only its window.
    const crowd = plan.crowd || [];
    const hero = plan.cast[0]?.home || [0, 0];
    plan.extras.forEach((e, i) => {
      const c = w.extras[i];
      rest(c);
      let [x, z] = e.at;
      let yaw: number | null = null;
      const away = [x - hero[0], z - hero[1]], len = Math.hypot(away[0], away[1]) || 1, ux = away[0] / len, uz = away[1] / len;
      for (const a of crowd) {
        if (a.action !== "run" || f < a.from) continue;
        const t = Math.min(1, (f - a.from) / Math.max(1, a.to - a.from));
        x += ux * 9 * t; z += uz * 9 * t;
        if (f < a.to) { yaw = Math.atan2(ux, uz); POSES.run(c, f + e.seed * 10); }
      }
      c.root.position.set(x, 0, z);
      const act = crowd.find((a) => f >= a.from && f < a.to && a.action !== "run");
      if (yaw !== null) c.root.rotation.y = yaw;
      else if (act?.action === "turn") faceTo(c, hero[0], hero[1]);
      else if (e.faceTo) faceTo(c, e.faceTo[0], e.faceTo[1]);
      if (act?.action === "cheer") POSES.cheer(c, f + e.seed * 10);
      c.setFace(frozen ? "suspicious" : e.expr || "neutral", false, !frozen && blinkAt(f, e.seed));
    });
    w.objects?.update(f, w.cast); // story objects + the actor poses their interactions need (objects.ts)

    w.root.updateMatrixWorld(true);
    this.stickers.forEach((s) => poseSticker(s, f));
  }
}

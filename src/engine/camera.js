import * as THREE from 'three';

// Cinematic camera. A shot is either a preset framed around the subject
// (evaluated every frame, so follow/tracking shots really follow) or an
// explicit list of keyframes interpolated with Catmull-Rom splines.

export const CAMERA_PRESETS = {
  establishing: 'Establishing shot',
  wide: 'Wide shot',
  medium: 'Medium shot',
  closeup: 'Close-up',
  ots: 'Over-the-shoulder',
  follow: 'Follow camera',
  tracking: 'Tracking camera',
  low: 'Low angle',
  high: 'High angle',
  birdseye: "Bird's-eye view",
  orbit: 'Slow orbit',
};
export const CAMERA_MOVES = { none: 'Static', push: 'Push in', pull: 'Pull out', pan: 'Pan', orbit: 'Orbit', shake: 'Handheld' };

const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

/**
 * Compute camera position/target/fov for a preset.
 * ctx: { subject: {pos:Vector3, yaw}, other: {pos}, groupCenter: Vector3, k: 0..1 scene progress, t: seconds }
 */
export function presetShot(preset, ctx, move = 'none') {
  const s = ctx.subject?.pos ? ctx.subject.pos.clone() : ctx.groupCenter.clone();
  const yaw = ctx.subject?.yaw ?? 0;
  const fwd = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
  const right = new THREE.Vector3(fwd.z, 0, -fwd.x);
  const head = s.clone().add(new THREE.Vector3(0, 2.6, 0));
  const chest = s.clone().add(new THREE.Vector3(0, 1.9, 0));
  const center = ctx.groupCenter.clone().add(new THREE.Vector3(0, 1.6, 0));
  let pos;
  let target;
  let fov = 45;
  switch (preset) {
    case 'establishing':
      pos = center.clone().add(new THREE.Vector3(26, 16, 30));
      target = center.clone();
      fov = 50;
      break;
    case 'wide':
      pos = center.clone().add(fwd.clone().multiplyScalar(14)).add(new THREE.Vector3(0, 4, 0)).add(right.clone().multiplyScalar(3));
      target = center.clone();
      fov = 50;
      break;
    case 'closeup':
      pos = head.clone().add(fwd.clone().multiplyScalar(4.4)).add(new THREE.Vector3(0, 0.15, 0)).add(right.clone().multiplyScalar(0.5));
      target = head.clone().add(new THREE.Vector3(0, -0.45, 0));
      fov = 40;
      break;
    case 'ots': {
      const other = ctx.other?.pos ? ctx.other.pos.clone() : s.clone().add(fwd.clone().multiplyScalar(4));
      const dir = other.clone().sub(s).setY(0).normalize();
      const side = new THREE.Vector3(dir.z, 0, -dir.x);
      pos = s.clone().sub(dir.clone().multiplyScalar(2.6)).add(side.multiplyScalar(-1.2)).add(new THREE.Vector3(0, 3.2, 0));
      target = other.add(new THREE.Vector3(0, 2.3, 0));
      fov = 42;
      break;
    }
    case 'follow':
      pos = s.clone().sub(fwd.clone().multiplyScalar(7)).add(new THREE.Vector3(0, 4.2, 0));
      target = chest.clone().add(fwd.clone().multiplyScalar(3));
      fov = 50;
      break;
    case 'tracking':
      pos = s.clone().add(right.clone().multiplyScalar(-8)).add(new THREE.Vector3(0, 2.6, 0)).add(fwd.clone().multiplyScalar(1));
      target = chest.clone();
      fov = 42;
      break;
    case 'low':
      pos = s.clone().add(fwd.clone().multiplyScalar(4.5)).add(new THREE.Vector3(0, 0.5, 0));
      target = head.clone().add(new THREE.Vector3(0, 0.6, 0));
      fov = 48;
      break;
    case 'high':
      pos = s.clone().add(fwd.clone().multiplyScalar(5.5)).add(new THREE.Vector3(0, 8.5, 0));
      target = chest.clone();
      fov = 45;
      break;
    case 'birdseye':
      pos = center.clone().add(new THREE.Vector3(0.01, 26, 0.6));
      target = center.clone();
      fov = 50;
      break;
    case 'orbit': {
      const a = yaw + (ctx.t || 0) * 0.25;
      pos = center.clone().add(new THREE.Vector3(Math.sin(a) * 11, 4.5, Math.cos(a) * 11));
      target = center.clone();
      fov = 45;
      break;
    }
    case 'medium':
    default:
      pos = chest.clone().add(fwd.clone().multiplyScalar(6)).add(new THREE.Vector3(0, 0.6, 0)).add(right.clone().multiplyScalar(0.8));
      target = chest.clone().add(new THREE.Vector3(0, 0.2, 0));
      fov = 42;
  }
  // Camera moves are applied on top of the framing over the scene.
  const k = smooth(ctx.k || 0);
  const toTarget = target.clone().sub(pos);
  if (move === 'push') pos.add(toTarget.clone().multiplyScalar(0.35 * k));
  else if (move === 'pull') pos.sub(toTarget.clone().multiplyScalar(0.45 * k));
  else if (move === 'pan') {
    const side = new THREE.Vector3(toTarget.z, 0, -toTarget.x).normalize();
    pos.add(side.multiplyScalar((k - 0.5) * 6));
  } else if (move === 'orbit') {
    const rel = pos.clone().sub(target);
    rel.applyAxisAngle(new THREE.Vector3(0, 1, 0), (k - 0.5) * 0.9);
    pos = target.clone().add(rel);
  } else if (move === 'shake') {
    const t = ctx.t || 0;
    pos.add(new THREE.Vector3(Math.sin(t * 13.1) * 0.06, Math.sin(t * 17.3) * 0.05, Math.sin(t * 11.7) * 0.06));
    target.add(new THREE.Vector3(Math.sin(t * 9.3) * 0.08, Math.sin(t * 7.7) * 0.06, 0));
  }
  return { pos, target, fov };
}

function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return p1.clone().multiplyScalar(2)
    .add(p2.clone().sub(p0).multiplyScalar(t))
    .add(p0.clone().multiplyScalar(2).sub(p1.clone().multiplyScalar(5)).add(p2.clone().multiplyScalar(4)).sub(p3).multiplyScalar(t2))
    .add(p1.clone().multiplyScalar(3).sub(p0).sub(p2.clone().multiplyScalar(3)).add(p3).multiplyScalar(t3))
    .multiplyScalar(0.5);
}

/** keyframes: [{t, position:[x,y,z], target:[x,y,z], fov}] sorted by t (scene seconds). */
export function keyframeShot(keyframes, t) {
  const ks = keyframes;
  if (ks.length === 1) return { pos: v3(ks[0].position), target: v3(ks[0].target), fov: ks[0].fov || 45 };
  let i = ks.findIndex((k) => k.t > t) - 1;
  if (i < 0) i = t <= ks[0].t ? 0 : ks.length - 2;
  i = Math.max(0, Math.min(ks.length - 2, i));
  const a = ks[i];
  const b = ks[i + 1];
  const u = smooth(Math.max(0, Math.min(1, (t - a.t) / Math.max(0.0001, b.t - a.t))));
  const P = (j, key) => v3(ks[Math.max(0, Math.min(ks.length - 1, j))][key]);
  return {
    pos: catmull(P(i - 1, 'position'), P(i, 'position'), P(i + 1, 'position'), P(i + 2, 'position'), u),
    target: catmull(P(i - 1, 'target'), P(i, 'target'), P(i + 1, 'target'), P(i + 2, 'target'), u),
    fov: (a.fov || 45) + ((b.fov || 45) - (a.fov || 45)) * u,
  };
}

/** Pick a preset from what the scene is about (used by the AI director). */
export function autoPreset(scene, index, total) {
  const acts = (scene.characters || []).flatMap((c) => (c.actions || []).map((a) => a.clip));
  const talkers = new Set((scene.dialogue || []).map((d) => d.characterId));
  if (index === 0) return 'establishing';
  if (acts.includes('run')) return 'tracking';
  if (acts.includes('walk') || acts.includes('enter') || acts.includes('exit')) return 'follow';
  if (acts.some((a) => ['shock', 'scared'].includes(a))) return index === total - 1 ? 'closeup' : 'low';
  if (talkers.size >= 2) return 'ots';
  if (talkers.size === 1) return index % 2 ? 'closeup' : 'medium';
  if (index === total - 1) return 'high';
  return ['medium', 'wide', 'low', 'closeup'][index % 4];
}

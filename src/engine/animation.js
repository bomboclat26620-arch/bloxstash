// Procedural joint animation for the articulated rig. Each clip is a pure
// function of time, so preview playback and frame-by-frame export produce
// exactly the same pose for the same timeline time.

const S = Math.sin;
const PI = Math.PI;

export const JOINTS = ['bodyY', 'bodyX', 'waistX', 'waistY', 'waistZ', 'neckX', 'neckY', 'neckZ', 'lShX', 'lShY', 'lShZ', 'rShX', 'rShY', 'rShZ', 'lHipX', 'rHipX', 'lHipZ', 'rHipZ'];

export function zeroPose() {
  const p = {};
  JOINTS.forEach((j) => (p[j] = 0));
  return p;
}

const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const bump = (x) => S(Math.max(0, Math.min(1, x)) * PI); // 0→1→0

function idle(t) {
  const p = zeroPose();
  const b = S(t * 1.6);
  p.bodyY = b * 0.012;
  p.waistX = b * 0.012;
  p.lShZ = -0.06 - b * 0.02;
  p.rShZ = 0.06 + b * 0.02;
  p.neckY = S(t * 0.37) * 0.08;
  p.neckX = S(t * 0.53) * 0.03;
  return p;
}

function gait(t, speed, stride, lean) {
  const p = zeroPose();
  const ph = t * speed;
  const s = S(ph);
  p.lHipX = s * stride;
  p.rHipX = -s * stride;
  p.lShX = -s * stride * 0.9;
  p.rShX = s * stride * 0.9;
  p.lShZ = -0.06;
  p.rShZ = 0.06;
  p.bodyY = Math.abs(S(ph)) * 0.06 * (stride / 0.6);
  p.waistX = lean;
  p.waistY = s * 0.06;
  p.neckX = -lean * 0.6;
  return p;
}

const CLIPS = {
  idle: { loop: true, fn: (t) => idle(t) },
  walk: { loop: true, fn: (t) => gait(t, 7.5, 0.62, 0.04) },
  run: { loop: true, fn: (t) => {
    const p = gait(t, 12, 1.0, 0.2);
    p.lShX *= 1.2;
    p.rShX *= 1.2;
    p.lShZ = -0.15;
    p.rShZ = 0.15;
    return p;
  } },
  jump: { length: 1.0, fn: (t, k) => {
    const p = zeroPose();
    const crouch = k < 0.2 ? bump(k / 0.4) : k > 0.8 ? bump((k - 0.8) / 0.4) : 0;
    const air = k >= 0.2 && k <= 0.8 ? (k - 0.2) / 0.6 : -1;
    p.bodyY = air >= 0 ? S(air * PI) * 1.4 : -crouch * 0.25;
    p.lHipX = p.rHipX = air >= 0 ? -0.5 * S(air * PI) : -crouch * 0.6;
    p.lShZ = air >= 0 ? -2.4 * S(air * PI) : -0.1;
    p.rShZ = air >= 0 ? 2.4 * S(air * PI) : 0.1;
    p.waistX = crouch * 0.25;
    return p;
  } },
  sit: { loop: true, hold: true, fn: (t) => {
    const p = zeroPose();
    p.bodyY = -0.5;
    p.lHipX = p.rHipX = -PI / 2;
    p.lShX = p.rShX = -0.35;
    p.neckY = S(t * 0.4) * 0.08;
    p.waistX = S(t * 1.6) * 0.01;
    return p;
  } },
  stand: { length: 0.8, fn: (t, k) => {
    const p = zeroPose();
    const e = 1 - ease(k);
    p.bodyY = -0.5 * e;
    p.lHipX = p.rHipX = (-PI / 2) * e;
    p.waistX = bump(k) * 0.35;
    return p;
  } },
  wave: { length: 2.0, fn: (t, k) => {
    const p = idle(t);
    const up = ease(Math.min(1, k * 5)) * ease(Math.min(1, (1 - k) * 5));
    p.rShZ = 2.7 * up;
    p.rShX = -0.2 * up;
    p.rShY = S(t * 9) * 0.35 * up;
    p.neckZ = -0.08 * up;
    return p;
  } },
  talk: { loop: true, fn: (t) => {
    const p = idle(t);
    const g = S(t * 2.3);
    p.rShX = -0.35 - Math.max(0, g) * 0.35;
    p.rShZ = 0.15;
    p.lShX = -0.15 - Math.max(0, -g) * 0.25;
    p.neckX = S(t * 4.1) * 0.05;
    p.neckY = S(t * 1.3) * 0.12;
    return p;
  } },
  point: { length: 2.0, fn: (t, k) => {
    const p = idle(t);
    const up = ease(Math.min(1, k * 4)) * ease(Math.min(1, (1 - k) * 4));
    p.rShX = -1.55 * up;
    p.rShZ = 0.05;
    p.neckY = 0.1 * up;
    return p;
  } },
  look: { length: 2.5, fn: (t, k) => {
    const p = idle(t);
    const sweep = k < 0.5 ? ease(k * 2) : ease((1 - k) * 2);
    p.neckY = (k < 0.5 ? 0.9 : -0.9) * sweep;
    p.waistY = p.neckY * 0.3;
    p.neckX = -0.05;
    return p;
  } },
  turn: { length: 0.8, fn: (t, k) => {
    const p = gait(t, 6, 0.25 * bump(k), 0);
    return p;
  } },
  opendoor: { length: 1.6, fn: (t, k) => {
    const p = idle(t);
    const reach = k < 0.35 ? ease(k / 0.35) : k < 0.7 ? 1 : ease((1 - k) / 0.3);
    p.rShX = -1.3 * reach;
    p.rShY = -0.3 * reach * (k > 0.35 ? 1 + (k - 0.35) : 1);
    p.waistX = 0.1 * reach;
    return p;
  } },
  pickup: { length: 1.6, fn: (t, k) => {
    const p = zeroPose();
    const down = bump(k);
    p.waistX = 0.9 * down;
    p.lHipX = p.rHipX = -0.35 * down;
    p.bodyY = -0.25 * down;
    p.rShX = -1.2 * down - (k > 0.5 ? 0.6 * (1 - down) : 0);
    p.lShX = -0.7 * down;
    p.neckX = -0.2 * down;
    return p;
  } },
  enter: { loop: true, fn: (t) => gait(t, 7.5, 0.62, 0.04) },
  exit: { loop: true, fn: (t) => gait(t, 7.5, 0.62, 0.04) },
  shock: { length: 1.4, fn: (t, k) => {
    const p = zeroPose();
    const e = k < 0.15 ? ease(k / 0.15) : 1 - ease((k - 0.6) / 0.4) * 0.6;
    p.waistX = -0.25 * e;
    p.lShZ = -1.2 * e;
    p.rShZ = 1.2 * e;
    p.lShX = p.rShX = -0.5 * e;
    p.bodyY = 0.1 * bump(k * 3);
    p.neckX = -0.2 * e;
    return p;
  } },
  scared: { loop: true, fn: (t) => {
    const p = zeroPose();
    const shake = S(t * 40) * 0.03;
    p.waistX = 0.25;
    p.lShX = p.rShX = -1.6;
    p.lShZ = -0.5 + shake;
    p.rShZ = 0.5 - shake;
    p.lHipX = -0.2;
    p.rHipX = -0.2;
    p.bodyY = -0.12;
    p.neckX = 0.2 + shake;
    return p;
  } },
  happy: { length: 1.6, fn: (t, k) => {
    const p = zeroPose();
    const hop = Math.abs(S(t * 8)) * bump(k);
    p.bodyY = hop * 0.35;
    p.lShZ = -2.6 * bump(k);
    p.rShZ = 2.6 * bump(k);
    p.neckX = -0.15;
    return p;
  } },
  sad: { loop: true, fn: (t) => {
    const p = idle(t * 0.6);
    p.waistX = 0.25;
    p.neckX = 0.45;
    p.lShZ = -0.02;
    p.rShZ = 0.02;
    return p;
  } },
  angry: { loop: true, fn: (t) => {
    const p = idle(t);
    p.lShZ = -0.45;
    p.rShZ = 0.45;
    p.lShX = p.rShX = -0.5 + S(t * 10) * 0.15;
    p.waistX = 0.12;
    p.bodyY = Math.abs(S(t * 10)) * 0.04;
    return p;
  } },
  dance: { loop: true, fn: (t) => {
    const p = zeroPose();
    p.bodyY = Math.abs(S(t * 6)) * 0.15;
    p.waistY = S(t * 3) * 0.4;
    p.lShZ = -1.5 - S(t * 6) * 0.8;
    p.rShZ = 1.5 - S(t * 6) * 0.8;
    p.lHipZ = -Math.max(0, S(t * 3)) * 0.4;
    p.rHipZ = Math.max(0, -S(t * 3)) * 0.4;
    return p;
  } },
};

export const CLIP_NAMES = Object.keys(CLIPS);
export const CLIP_INFO = {
  idle: 'Idle', walk: 'Walk', run: 'Run', jump: 'Jump', sit: 'Sit', stand: 'Stand up', wave: 'Wave', talk: 'Talk',
  point: 'Point', look: 'Look around', turn: 'Turn', opendoor: 'Open door', pickup: 'Pick up', enter: 'Enter building',
  exit: 'Exit building', shock: 'React: shock', scared: 'React: scared', happy: 'React: happy', sad: 'React: sad',
  angry: 'React: angry', dance: 'Dance',
};
/** Clips that move the character along a path when given a `to` target. */
export const MOVING_CLIPS = new Set(['walk', 'run', 'enter', 'exit']);
export const CLIP_SPEED = { walk: 2.2, run: 5.2, enter: 2.0, exit: 2.0 };

export function clipLength(name) {
  return CLIPS[name]?.length || 0;
}
export function isHoldClip(name) {
  return !!CLIPS[name]?.hold;
}

export function samplePose(name, t, duration) {
  const clip = CLIPS[name] || CLIPS.idle;
  const length = clip.length || duration || 1;
  const k = Math.max(0, Math.min(1, t / Math.max(0.001, duration || length)));
  return clip.fn(Math.max(0, t), k);
}

export function blendPose(a, b, w) {
  const out = {};
  for (const j of JOINTS) out[j] = (a[j] || 0) * (1 - w) + (b[j] || 0) * w;
  return out;
}

/** Layer a talking gesture on top of another clip (only arms/neck). */
export function addTalkLayer(pose, t, amount) {
  if (amount <= 0) return pose;
  const g = S(t * 2.3);
  pose.neckX += S(t * 4.1) * 0.05 * amount;
  pose.rShX += (-0.25 - Math.max(0, g) * 0.3) * amount * (pose.rShX > -0.6 ? 1 : 0);
  pose.lShX += -Math.max(0, -g) * 0.2 * amount * (pose.lShX > -0.6 ? 1 : 0);
  return pose;
}

export function applyPose(root, pose) {
  const r = root.userData.rig;
  if (!r) return;
  r.body.position.y = pose.bodyY;
  r.body.rotation.x = pose.bodyX;
  r.waist.rotation.set(pose.waistX, pose.waistY, pose.waistZ);
  r.neck.rotation.set(pose.neckX, pose.neckY, pose.neckZ);
  r.shoulderL.rotation.set(pose.lShX, pose.lShY, pose.lShZ);
  r.shoulderR.rotation.set(pose.rShX, pose.rShY, pose.rShZ);
  r.hipL.rotation.set(pose.lHipX, 0, pose.lHipZ);
  r.hipR.rotation.set(pose.rHipX, 0, pose.rHipZ);
}

export const BLEND_TIME = 0.3;
export { ease };

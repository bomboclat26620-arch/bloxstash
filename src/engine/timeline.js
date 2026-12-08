import { MOVING_CLIPS, CLIP_SPEED, clipLength, isHoldClip, BLEND_TIME } from './animation.js';

// Pure evaluation of a project at a given time. Nothing here touches Three.js:
// it turns the scene JSON into "where is everyone, what are they doing,
// who is talking, which camera" for one instant. Preview playback, scrubbing
// and the MP4 exporter all call the same function.

export function projectDuration(project) {
  return (project?.scenes || []).reduce((sum, s) => sum + Math.max(0.5, Number(s.duration) || 0), 0);
}

/** Find the scene active at global time t. */
export function sceneAt(project, t) {
  const scenes = project?.scenes || [];
  let start = 0;
  for (let i = 0; i < scenes.length; i++) {
    const d = Math.max(0.5, Number(scenes[i].duration) || 0);
    if (t < start + d || i === scenes.length - 1) return { scene: scenes[i], index: i, start, local: Math.max(0, Math.min(d, t - start)), duration: d };
    start += d;
  }
  return null;
}

export function sceneStart(project, index) {
  let start = 0;
  for (let i = 0; i < index; i++) start += Math.max(0.5, Number(project.scenes[i].duration) || 0);
  return start;
}

const lerp = (a, b, k) => a + (b - a) * k;
const angLerp = (a, b, k) => {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
};
const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const deg = (d) => ((Number(d) || 0) * Math.PI) / 180;

/** Duration of an action, derived from its path length for moving clips. */
export function actionDuration(action, from) {
  if (Number(action.duration) > 0) return Number(action.duration);
  if (MOVING_CLIPS.has(action.clip) && action.to && from) {
    const dist = Math.hypot(action.to[0] - from[0], action.to[1] - from[1]);
    return Math.max(0.6, dist / (CLIP_SPEED[action.clip] || 2));
  }
  return clipLength(action.clip) || 2;
}

/**
 * Evaluate one cast member at scene-local time t.
 * Returns { x, z, yaw, visible, clip, clipTime, clipDur, prevClip, prevTime, prevDur, blend, talk, holding, doorOpen }
 */
export function evaluateActor(actor, scene, t) {
  let x = Number(actor.position?.[0]) || 0;
  let z = Number(actor.position?.[1]) || 0;
  let yaw = deg(actor.rotation);
  let visible = actor.hidden ? false : true;
  let seated = false;
  let holding = null;
  let clip = 'idle';
  let clipStart = 0;
  let clipDur = 0;
  let prev = { clip: 'idle', start: 0, dur: 0 };
  const doorEvents = [];
  const actions = [...(actor.actions || [])].sort((a, b) => (Number(a.start) || 0) - (Number(b.start) || 0));

  for (const a of actions) {
    const start = Number(a.start) || 0;
    if (start > t) break;
    const dur = actionDuration(a, [x, z]);
    const end = start + dur;
    const k = Math.max(0, Math.min(1, (t - start) / dur));
    const from = [x, z];
    if (a.clip === 'exit') visible = true;
    if (MOVING_CLIPS.has(a.clip) && a.to) {
      const tx = Number(a.to[0]);
      const tz = Number(a.to[1]);
      const travelYaw = Math.atan2(tx - from[0], tz - from[1]);
      const e = a.clip === 'run' ? k : smooth(Math.min(1, k * 1.05));
      x = lerp(from[0], tx, e);
      z = lerp(from[1], tz, e);
      if (Math.hypot(tx - from[0], tz - from[1]) > 0.05) yaw = angLerp(yaw, travelYaw, Math.min(1, k * 6));
    }
    if (a.clip === 'turn' || a.face != null) {
      const target = a.face != null ? deg(a.face) : deg(a.angle ?? 180) + yaw;
      yaw = angLerp(yaw, target, smooth(a.clip === 'turn' ? k : Math.min(1, k * 4)));
    }
    if (a.lookAt) {
      const ty = Math.atan2(a.lookAt[0] - x, a.lookAt[1] - z);
      yaw = angLerp(yaw, ty, smooth(Math.min(1, k * 3)));
    }
    if (a.clip === 'enter' && k >= 1) visible = false;
    if (a.clip === 'sit') seated = true;
    if (a.clip === 'stand') seated = false;
    if (a.clip === 'pickup' && a.object && k > 0.5) holding = a.object;
    if (a.clip === 'drop') holding = null;
    if (a.clip === 'opendoor' || a.clip === 'enter' || a.clip === 'exit') doorEvents.push({ start, dur, clip: a.clip, door: a.door || null, at: a.to || [x, z] });

    const finite = !isHoldClip(a.clip) && !MOVING_CLIPS.has(a.clip) && clipLength(a.clip) > 0;
    const loopsUntilNext = !finite;
    if (t < end || (loopsUntilNext && isHoldClip(a.clip))) {
      prev = { clip, start: clipStart, dur: clipDur };
      clip = a.clip;
      clipStart = start;
      clipDur = dur;
    } else {
      // Finished: fall back to the seated or idle pose, blending out of it.
      prev = { clip: a.clip, start, dur };
      clip = seated ? 'sit' : 'idle';
      clipStart = end;
      clipDur = 0;
    }
  }

  // Dialogue makes the speaker face the listener and talk.
  let talk = 0;
  for (const line of scene.dialogue || []) {
    if (line.characterId !== actor.characterId) continue;
    const s = Number(line.start) || 0;
    const d = Number(line.duration) || 2;
    if (t >= s && t <= s + d) talk = 1;
  }

  const sinceSwitch = t - clipStart;
  const blend = smooth(Math.min(1, sinceSwitch / BLEND_TIME));
  return {
    x, z, yaw, visible, holding, doorEvents,
    clip, clipTime: t - clipStart, clipDur,
    prevClip: prev.clip, prevTime: Math.max(0, t - prev.start), prevDur: prev.dur,
    blend, talk,
  };
}

/** Active dialogue / narration at scene-local time t (for subtitles). */
export function activeLines(scene, t) {
  const out = [];
  for (const line of scene.dialogue || []) {
    const s = Number(line.start) || 0;
    if (t >= s && t <= s + (Number(line.duration) || 2)) out.push(line);
  }
  if (scene.narration?.text) {
    const s = Number(scene.narration.start) || 0;
    if (t >= s && t <= s + (Number(scene.narration.duration) || scene.duration)) out.push({ ...scene.narration, narration: true });
  }
  return out;
}

/** Flatten every timed audio event in the project (global seconds). */
export function audioEvents(project) {
  const events = [];
  let start = 0;
  (project.scenes || []).forEach((scene, i) => {
    (scene.dialogue || []).forEach((line, j) => events.push({ type: 'voice', key: `d:${scene.id}:${j}`, scene: i, at: start + (Number(line.start) || 0), duration: Number(line.duration) || 2, text: line.text, voiceId: line.voiceId, characterId: line.characterId, line }));
    if (scene.narration?.text) events.push({ type: 'voice', key: `n:${scene.id}`, scene: i, at: start + (Number(scene.narration.start) || 0), duration: Number(scene.narration.duration) || 3, text: scene.narration.text, voiceId: scene.narration.voiceId, narration: true, line: scene.narration });
    (scene.sfx || []).forEach((s) => events.push({ type: 'sfx', scene: i, at: start + (Number(s.at) || 0), name: s.name }));
    start += Math.max(0.5, Number(scene.duration) || 0);
  });
  return events.sort((a, b) => a.at - b.at);
}

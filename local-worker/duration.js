// Global video length rule for every BloxStash video: 50-60 s, default 55 s, 30 fps.
// Enforced here in the worker (voice step, plan step, QA and Download registration), not only in the UI.
export const DURATION = Object.freeze({ min: 50, max: 60, def: 55, preferred: [53, 57], choices: [50, 52, 55, 57, 60], fps: 30, tail: 0.6 });

/** a target the user may pick: one of the choices, never outside 50-60 */
export const clampTarget = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return DURATION.def;
  return DURATION.choices.reduce((best, c) => (Math.abs(c - n) < Math.abs(best - n) ? c : best), DURATION.def);
};

/** frames of the final video for a measured narration: the voice plus a short end hold (never padded silence) */
export const framesFor = (voiceSeconds, fps = DURATION.fps) => Math.ceil((voiceSeconds + DURATION.tail) * fps);

/** pass / fail for a finished length in seconds */
export const checkSeconds = (s) => ({ ok: s >= DURATION.min - 0.005 && s <= DURATION.max + 0.005, seconds: +Number(s).toFixed(2), min: DURATION.min, max: DURATION.max });

export class DurationError extends Error {
  constructor(message, info) { super(message); this.duration = info; }
}

/** what the story has to change to reach the target, from the measured voice */
export function fitAdvice({ videoSeconds, words, target }) {
  const wps = words / Math.max(1, videoSeconds - DURATION.tail);
  const delta = Math.round((target - videoSeconds) * wps);
  return { wps: +wps.toFixed(2), wordsDelta: delta, wordsTarget: words + delta, direction: delta > 0 ? 'expand' : 'shorten' };
}

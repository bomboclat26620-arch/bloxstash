// Video length rules (global BloxStash rule): every video is 50–60 s, default 55 s, exactly 8 scenes
// (Hook → Ending), narration sized to the duration (≈2.3 words per second for the browser voice).

export const DURATIONS = [50, 52, 55, 57, 60];
export const DEFAULT_DURATION = 55;
export const MIN_DURATION = 50;
export const MAX_DURATION = 60;
export const SCENE_COUNT = 8;
export const SCENE_ROLES = ['Hook', 'Setup', 'Problem', 'Escalate', 'Twist', 'Action', 'Climax', 'Ending'];
export const VOICE_RATE = 0.95;
export const SCENE_PAUSE = 0.4; // seconds of silence before each scene's narration
export const TWIST_PAUSE = 0.6; // longer beat before the twist
export const TWIST_INDEX = 4;

// Fixed slot lengths (each list sums to its target; every scene stays within 6–8 s).
const TIMINGS = {
  50: [6, 6, 6, 6, 6.5, 6.5, 6.5, 6.5],
  52: [6, 6, 6.5, 6.5, 6.5, 7, 7, 6.5],
  55: [6.5, 6.5, 7, 7, 7, 7, 7, 7],
  57: [7, 7, 7, 7, 7, 7.5, 7.5, 7],
  60: [7, 7, 7, 7, 8, 8, 8, 8],
};
export function sceneTimings(target) {
  return (TIMINGS[target] || TIMINGS[DEFAULT_DURATION]).slice();
}
export function sceneLimits(target) {
  return { min: 5, max: 9 };
}
export function wordTarget(target) {
  return Math.round(target * 2.3);
}
export function wordRange(target) {
  const t = wordTarget(target);
  return { min: Math.max(100, t - 12), max: Math.min(150, t + 12), target: t };
}
export function countWords(text) {
  return String(text || '').replace(/["“”]/g, '').split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;
}
export function projectWords(project) {
  return (project.scenes || []).reduce((n, s) => n + countWords(s.narration?.text) + (s.dialogue || []).reduce((m, d) => m + countWords(d.text), 0), 0);
}
export function fmtClock(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
export function sceneWordBudget(target, index) {
  const dur = sceneTimings(target)[index];
  return Math.round(dur * 2.3);
}

/** Problems that block export. */
export function durationProblem(project) {
  const total = (project.scenes || []).reduce((a, s) => a + (Number(s.duration) || 0), 0);
  if (total < MIN_DURATION - 0.01 || total > MAX_DURATION + 0.01) return `Video must be 50-60 seconds, current: ${Math.round(total * 10) / 10}s`;
  return null;
}

/**
 * Give each of the 8 scenes its slot length, then move time between scenes
 * so every scene fits its spoken lines (never changing the total). Returns a
 * list of human-readable issues.
 */
export function fitDurations(project) {
  const issues = [];
  const target = project.targetDuration;
  if (!DURATIONS.includes(target)) return issues;
  const scenes = project.scenes || [];
  if (scenes.length !== SCENE_COUNT) {
    issues.push(`A ${target}s video needs exactly ${SCENE_COUNT} scenes (has ${scenes.length}). Regenerate to apply the timing.`);
    return issues;
  }
  const base = sceneTimings(target);
  const { min, max } = sceneLimits(target);
  scenes.forEach((s, i) => {
    const pause = i === TWIST_INDEX ? TWIST_PAUSE : SCENE_PAUSE;
    if (s.narration) s.narration.start = pause;
    let cursor = s.narration ? pause + s.narration.duration + 0.25 : pause;
    (s.dialogue || []).forEach((d) => {
      if (d.start < cursor) d.start = +cursor.toFixed(2);
      cursor = d.start + d.duration + 0.15;
    });
  });
  const needed = scenes.map((s) => {
    let n = 0;
    if (s.narration) n = Math.max(n, s.narration.start + s.narration.duration + 0.3);
    (s.dialogue || []).forEach((d) => (n = Math.max(n, d.start + d.duration + 0.3)));
    return n;
  });
  const dur = base.map((b, i) => Math.min(max, Math.max(b, needed[i])));
  // Pay back the extra time from scenes that have slack, keeping the total.
  let excess = dur.reduce((a, b) => a + b, 0) - target;
  for (let guard = 0; excess > 0.001 && guard < 20; guard++) {
    const donors = dur.map((d, i) => ({ i, slack: d - Math.max(min, needed[i]) })).filter((x) => x.slack > 0.01);
    const slack = donors.reduce((a, x) => a + x.slack, 0);
    if (slack <= 0.01) break;
    const take = Math.min(excess, slack);
    donors.forEach((x) => (dur[x.i] -= (x.slack / slack) * take));
    excess -= take;
  }
  if (excess > 0.01) {
    // Not enough slack: keep the fixed total and report the overflowing scenes.
    base.forEach((b, i) => (dur[i] = b));
    needed.forEach((n, i) => n > base[i] + 0.05 && issues.push(`Scene ${i + 1} (${SCENE_ROLES[i]}): its voice needs ${n.toFixed(1)}s but the slot is ${base[i]}s — shorten its text.`));
  }
  // Round to 0.01 s and put rounding error on the last scene so the sum is exact.
  let sum = 0;
  dur.forEach((d, i) => {
    dur[i] = Math.round(d * 100) / 100;
    sum += dur[i];
  });
  dur[dur.length - 1] = Math.round((dur[dur.length - 1] + (target - sum)) * 100) / 100;
  scenes.forEach((s, i) => {
    s.duration = dur[i];
    s.role = SCENE_ROLES[i];
    (s.sfx || []).forEach((x) => (x.at = Math.min(x.at, dur[i] - 0.2)));
    (s.camera?.keyframes || []).forEach((k) => (k.t = Math.min(k.t, dur[i])));
  });
  return issues;
}

/** Trim a narration to at most `max` words, cutting whole sentences when possible. */
export function trimWords(text, max) {
  const t = String(text || '').trim();
  if (countWords(t) <= max) return t;
  const sentences = t.split(/(?<=[.!?])\s+/);
  let out = '';
  for (const s of sentences) {
    const next = out ? out + ' ' + s : s;
    if (countWords(next) > max) break;
    out = next;
  }
  if (countWords(out) >= max * 0.45) return out;
  return t.split(/\s+/).slice(0, max).join(' ').replace(/[,;:]?$/, '.');
}

// ------------------------------------------------------------------ script writer

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function titleCase(s) {
  return String(s || '').toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).trim();
}
function rng(seedText) {
  let h = 2166136261;
  for (const ch of String(seedText)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  let s = h >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/** Pull the premise out of a hook-style title. */
export function parsePremise(title) {
  const raw = String(title || '').replace(/^\s*pov\s*:\s*/i, '').replace(/[!?]+$/g, '').trim();
  const up = raw.toUpperCase();
  let m;
  if ((m = up.match(/I GOT SENT TO (.+)/))) return { kind: 'place', place: titleCase(m[1]), raw };
  if ((m = up.match(/I GOT TURNED INTO (?:A |AN )?(.+)/))) return { kind: 'turned', thing: m[1].toLowerCase(), raw };
  if ((m = up.match(/IN THIS WORLD,?\s*(.+)/))) return { kind: 'rule', rule: m[1].toLowerCase(), raw };
  if ((m = up.match(/MY (\w+) CAN (.+)/))) return { kind: 'power', who: m[1].toLowerCase(), power: m[2].toLowerCase(), raw };
  if ((m = up.match(/I HAVE (\d+) (.+)/))) return { kind: 'count', n: m[1], thing: m[2].toLowerCase(), raw };
  if ((m = up.match(/I CAN'?T STOP (.+)/))) return { kind: 'cantstop', verb: m[1].toLowerCase(), raw };
  if ((m = up.match(/HE ALMOST (.+)/))) return { kind: 'almost', act: m[1].toLowerCase(), raw };
  return { kind: 'generic', topic: raw.toLowerCase(), raw };
}

function beatsFor(p, hero, friend) {
  const H = hero || 'Milo';
  const F = friend || 'Nova';
  switch (p.kind) {
    case 'place':
      return [
        [`One second I was at home, the next I was standing on ${p.place}.`, `Nobody believes me, but I can prove it happened.`],
        [`The ground felt strange under my feet and the sky looked completely wrong.`, `${F} was there too, staring at me like I had answers.`, `I definitely did not have answers.`],
        [`Then we noticed the problem. There was no way back home.`, `No door, no portal, not even a signal on my phone.`],
        [`Every minute it got worse. The storms were getting closer and louder.`, `${F} kept saying we had maybe one hour left before it reached us.`],
        [`That is when I found a note in my own handwriting.`, `It said I had been to ${p.place} before, and I chose to come back.`],
        [`So we ran. We followed the arrows I had apparently left for myself.`, `Over rocks, through the wind, without stopping once.`],
        [`At the very end of the path there was a glowing door.`, `${F} grabbed my hand, the storm hit, and I jumped through first.`],
        [`I woke up in my bed with dust still on my shoes.`, `And under my pillow there was another note. It said: see you next week.`],
      ];
    case 'turned':
      return [
        [`I woke up this morning and I was not human anymore. I had turned into a ${p.thing}.`],
        [`My mom walked in, looked straight at me, and asked where I went.`, `${F} was the only one who recognized me.`],
        [`Being a ${p.thing} sounds funny until you realize you cannot talk, eat or open doors.`],
        [`Then it got worse. People started arguing about what to do with me.`, `Someone wanted to sell me, someone wanted to keep me forever.`],
        [`But ${F} noticed something nobody else did.`, `The change only happened because I broke a promise yesterday.`],
        [`So we went back to fix it. I had to say sorry, as a ${p.thing}.`, `It was the hardest thing I ever did.`],
        [`The second the words came out, everything started shaking and glowing.`, `I could feel my arms again.`],
        [`I was me again. ${F} and I laughed until we cried.`, `And now I never, ever break promises.`],
      ];
    case 'rule':
      return [
        [`In this world, ${p.rule}. And I just found out what that really means.`],
        [`Everybody here follows the rule without asking questions.`, `${F} told me it has been this way since before we were born.`],
        [`My problem started this morning, when I broke the rule by accident.`, `Everyone on the street stopped and stared at me.`],
        [`Then the warnings started. A loud alarm, flashing lights, and a countdown.`, `I had until sunset to make it right.`],
        [`But here is the twist. I was not the first one to break it.`, `The person who made the rule broke it every single day.`],
        [`So ${F} and I went straight to the tower to prove it.`, `We had one chance and almost no time left.`],
        [`We got there right as the countdown hit zero, and everybody saw the truth.`],
        [`The rule was gone by the next morning.`, `In this world, people finally get to choose. And it started with me.`],
      ];
    case 'power':
      return [
        [`My ${p.who} can ${p.power}. And no, I am not joking.`],
        [`It started last week. At first it was small and kind of cute.`, `${F} thought I was making the whole thing up.`],
        [`Then it stopped being cute. It happened in front of the whole neighborhood.`],
        [`People started showing up at our door asking questions.`, `A strange van parked across the street and never left.`],
        [`That night I learned the real secret.`, `My ${p.who} was not doing it for fun. It was protecting us.`],
        [`The people in the van came in fast, so we had to move faster.`, `${F} distracted them while I opened the back gate.`],
        [`My ${p.who} used the power one last time, bigger than ever before.`, `The whole street lit up.`],
        [`When the light faded, the van was gone and so was the problem.`, `Now it is our secret. Well, it was.`],
      ];
    case 'count':
      return [
        [`I have ${p.n} ${p.thing}. Yes, really. Let me explain how this happened.`],
        [`It started with just one. ${F} said it was a lucky find.`, `The next day there were two, then ten.`],
        [`By the end of the week there was no room left in my house.`, `And they kept coming.`],
        [`My parents started asking questions I could not answer.`, `The neighbors started complaining. Then the news showed up.`],
        [`Then ${F} figured it out. Every time I said thank you, another one appeared.`],
        [`So we stopped saying it. Not one single time for a whole day.`, `It was way harder than it sounds.`],
        [`By night the number finally stopped growing. Everything went silent.`],
        [`Now I have exactly ${p.n} ${p.thing}, and a very strange way of saying thank you.`],
      ];
    case 'cantstop':
      return [
        [`I can't stop ${p.verb}. I have tried everything, and it only gets worse.`],
        [`It started at breakfast. One moment I was fine, the next I could not stop.`, `${F} thought it was a prank.`],
        [`At school it became a real problem. The teacher was not amused.`],
        [`By lunch the whole school was watching. Someone started filming.`, `I felt like everyone was laughing at me.`],
        [`Then I noticed something weird. Every time I did it, something good happened nearby.`],
        [`So ${F} and I tested it, all over town, as fast as we could.`, `Lost dogs came home. Broken lights turned back on.`],
        [`At the big game, everything depended on one more time.`, `The whole crowd held its breath.`],
        [`We won. And now, when I can't stop ${p.verb}, people cheer instead of laugh.`],
      ];
    case 'almost':
      return [
        [`He almost ${p.act}. And I was the only one who saw it coming.`],
        [`It was a normal day. ${F} and I were just hanging out like always.`],
        [`Then a stranger walked in carrying something that did not belong there.`],
        [`Nobody else noticed. Every second he got closer to doing it.`],
        [`Then the twist. The stranger was trying to stop someone else.`],
        [`So we ran to help instead of getting in his way.`, `Every second counted.`],
        [`At the last moment we pulled the plug together.`, `Silence filled the whole room.`],
        [`He almost ${p.act}. Almost. And now we are friends for life.`],
      ];
    default:
      return [
        [`${cap(p.topic)}. This is the story nobody believes when I tell it.`],
        [`It started like any normal day. ${F} and I were just hanging out.`],
        [`Then something strange happened that neither of us could explain.`],
        [`It kept getting bigger. Soon everybody around us was involved.`],
        [`That is when we discovered the truth. It was never what we thought.`],
        [`So we made a plan and ran with it, as fast as we could.`],
        [`At the very last second, everything came down to one choice.`],
        [`We made the right call. And that is why I can tell you this story.`],
      ];
  }
}

const FILLERS = {
  Hook: ['Watch until the end, because nobody saw this coming.', 'This is the strangest day of my life.'],
  Setup: ['Everything looked normal, which honestly made it creepier.', 'I tried to stay calm and look around.'],
  Problem: ['That is when my heart started pounding.', 'We looked at each other and knew we were in trouble.'],
  Escalate: ['Every second made it worse.', 'I could hear my own heartbeat getting louder.'],
  Twist: ['I read it twice just to be sure.', 'Nothing made sense anymore.'],
  Action: ['We did not stop, not even once.', 'My legs were burning but I kept going.'],
  Climax: ['Everything went silent for one second.', 'It was now or never.'],
  Ending: ['I still think about it every single day.', 'Follow for part two.'],
};

/**
 * Write the 8 narration beats for a story. Long user stories are spread over
 * the 8 scenes; short prompts (a title) are expanded from the premise. Each
 * beat is sized to its scene's word budget.
 */
export function buildScript({ title, story, target = DEFAULT_DURATION, hero, friend }) {
  const range = wordRange(target);
  const r = rng(title + story);
  const userText = String(story || '').trim();
  const userSentences = userText.split(/\n+|(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length > 2);
  const userWords = countWords(userText);
  let beats;
  if (userWords >= range.min * 0.6 && userSentences.length >= SCENE_COUNT) {
    // Spread the writer's own sentences over 8 scenes.
    beats = Array.from({ length: SCENE_COUNT }, () => []);
    const per = userSentences.length / SCENE_COUNT;
    userSentences.forEach((s, i) => beats[Math.min(SCENE_COUNT - 1, Math.floor(i / per))].push(s));
  } else {
    const premise = parsePremise(title || userText);
    beats = beatsFor(premise, hero, friend).map((b) => b.slice());
    // Weave the user's own short story lines into the matching beats.
    if (userSentences.length && countWords(userText) > countWords(title) + 2) userSentences.slice(0, SCENE_COUNT).forEach((s, i) => beats[Math.min(SCENE_COUNT - 1, i + 1)].unshift(s));
  }
  const out = beats.map((b, i) => {
    const budget = sceneWordBudget(target, i);
    let text = b.join(' ');
    const pool = FILLERS[SCENE_ROLES[i]].slice();
    while (countWords(text) < budget - 5 && pool.length) text += ' ' + pool.splice(Math.floor(r() * pool.length), 1)[0];
    text = trimWords(text, budget + 6);
    return { role: SCENE_ROLES[i], text };
  });
  // Global word budget pass.
  let words = out.reduce((n, b) => n + countWords(b.text), 0);
  for (let i = SCENE_COUNT - 1; words > range.max && i >= 0; i--) {
    const w = countWords(out[i].text);
    out[i].text = trimWords(out[i].text, Math.max(8, w - (words - range.max)));
    words = out.reduce((n, b) => n + countWords(b.text), 0);
  }
  for (let i = 0; words < range.min && i < SCENE_COUNT; i++) {
    const extra = FILLERS[SCENE_ROLES[i]].find((f) => !out[i].text.includes(f));
    if (extra) out[i].text += ' ' + extra;
    words = out.reduce((n, b) => n + countWords(b.text), 0);
  }
  return { beats: out, words, range };
}

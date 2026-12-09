// Object + interaction planning and the movement policy (BlockViral V3).
//   planInteractions(): reads every script line for WHO does WHAT with WHICH object, and returns
//     objects       one entry per real story object (same id, colour and size for the whole video),
//     interactions  timed actions (pickup / putdown / hold / use / open / sit / point) synced to the voice,
//     report        what was understood and anything that could not be built (never silently dropped).
//   motionPlan(): the per-character movement plan the renderer obeys. Every character is STATIONARY by default;
//     movement exists only where a beat, an interaction or an explicit crowd line asks for it.
// The 3D objects themselves are built by the template (src/bx/objects.ts), procedurally, at Roblox scale.

// kind, nouns, how it is carried, default colour (a story colour word overrides it)
export const OBJECTS = [
  { kind: 'phone', re: /\b(phones?|smartphones?|cellphones?|cell phones?|mobiles?)\b/, carry: 'hand', color: '#1d1f27' },
  { kind: 'money', re: /\b(money|cash|dollars?|bills|banknotes?|wad of)\b/, carry: 'hand', color: '#5fae5a' },
  { kind: 'cup', re: /\b(cups?|mugs?|coffee|tea|glass(es)? of|soda|juice|milkshake)\b/, carry: 'hand', color: '#f2f2f2' },
  { kind: 'laptop', re: /\b(laptops?|computers?|notebook computer)\b/, carry: 'table', color: '#9aa3ad' },
  { kind: 'book', re: /\b(books?|diary|diaries|notebooks?|journal)\b/, carry: 'hand', color: '#8a3b3b' },
  { kind: 'letter', re: /\b(letters?|notes?|envelopes?|maps?|tickets?|papers?)\b/, carry: 'hand', color: '#f3ead2' },
  { kind: 'food', re: /\b(burgers?|sandwich(es)?|pizza|apples?|cookies?|donuts?|doughnuts?|snacks?|ice cream|hot ?dogs?|tacos?|food)\b/, carry: 'hand', color: '#d9a441' },
  { kind: 'backpack', re: /\b(backpacks?|school ?bags?|rucksacks?)\b/, carry: 'back', color: '#c4553e' },
  { kind: 'key', re: /\bkeys?\b/, carry: 'hand', color: '#e2b33c' },
  { kind: 'umbrella', re: /\bumbrellas?\b/, carry: 'hand', color: '#c0392b' },
  { kind: 'flashlight', re: /\b(flashlights?|torch(es)?)\b/, carry: 'hand', color: '#2b2d38' },
  { kind: 'ball', re: /\b(balls?|football|basketball|soccer ball)\b/, carry: 'hand', color: '#e8742a' },
  { kind: 'gift', re: /\b(gifts?|presents?|packages?|parcels?)\b/, carry: 'hand', color: '#8a5cc2' },
  { kind: 'door', re: /\bdoors?\b/, carry: 'world', color: '#7a4f2e' },
  { kind: 'table', re: /\b(tables?|desks?|counters?)\b/, carry: 'world', color: '#a8774a' },
  { kind: 'chair', re: /\b(chairs?|stools?)\b/, carry: 'world', color: '#6b4a32' },
];
const COLORS = { red: '#c0392b', blue: '#2f6fd1', green: '#3a9a4a', yellow: '#f2c230', gold: '#e2b33c', golden: '#e2b33c', black: '#1d1f27', white: '#f2f2f2', pink: '#e86fa8', purple: '#8a5cc2', orange: '#e8742a', brown: '#7a4f2e', silver: '#b8c0c8', grey: '#8a8f98', gray: '#8a8f98' };
const V = {
  pickup: /\b(picks? (it |them )?up|picked (it |them )?up|picking up|grabs?|grabbed|grabbing|takes? out|took out|pulls? out|pulled out|lifts?|lifted|snatch(es|ed)?|takes?|took)\b/,
  putdown: /\b(puts?|put|sets?|set|lays?|laid)\b(\s+[\w']+){0,4}\s+(back|down)\b|\b(places?|placed|drops?|dropped|leaves? (it|them) on|left (it|them) on)\b/,
  hold: /\b(holds?|holding|held|carr(y|ies|ied|ying)|clutch(es|ing|ed)?|waves? (his|her|a|the|their)|has (a|an|his|her|the)|had (a|an|his|her|the)|with (a|an|his|her|their|the) \w+ in)\b/,
  phoneUse: /\b(looks? at|looked at|stares? at|stared at|checks?|checked|reads?|texts?|texted|calls?|called|scroll(s|ed|ing)?|answers?|answered)\b/,
  drink: /\b(drinks?|drank|drinking|sips?|sipped|sipping|gulps?|gulped)\b/,
  eat: /\b(eats?|ate|eating|bites?|bit into|munch(es|ed)?|chews?)\b/,
  type: /\b(types?|typed|typing|works? on|uses?|used|using|opens? (his|her|the|a) laptop|codes?|coding)\b/,
  read: /\b(reads?|reading|opens? (the|a|his|her) (book|diary|letter|note|map)|unfolds?|unfolded|studies|studied)\b/,
  open: /\b(opens?|opened|opening|unlocks?|unlocked|knocks?|knocked|pushes? (the |open )|pushed (the |open))\b/,
  sit: /\b(sits?|sat|sitting|seated)\b/,
  point: /\bpoint(s|ed|ing)? (at|to|toward)\b/,
};
// explicit body actions (the subject must be the character): the only gestures a main character performs
export const ACTION_POSES = [
  [/\b(runs?|ran|running|rush(es|ed)|sprints?|sprinted|flees|fled|races? (off|away)|raced (off|away))\b/, 'run'],
  [/\b(jumps?|jumped|jumping|leaps?|leaped|leapt|hops?|hopped)\b/, 'jump'],
  [/\b(sits?|sat|sitting)\b/, 'sit'],
  [/\b(waves?|waved|waving)\b/, 'wave'],
  [/\bpoint(s|ed|ing)?\b/, 'point'],
  [/\bshrug(s|ged|ging)?\b/, 'shrug'],
  [/\bfacepalm(s|ed)?|slaps? (his|her) (head|forehead)\b/, 'facepalm'],
  [/\b(cheers?|cheered|celebrates?|celebrated|throws? (his|her|their) (arms|hands) up)\b/, 'cheer'],
  [/\b(thinks?|thought|wonders?|wondered|scratch(es|ed)? (his|her) head)\b/, 'think'],
  [/\b(cross(es|ed)? (his|her|their) arms|arms crossed)\b/, 'cross'],
  [/\b(raises? (his|her|their) arms|arms up|hands up)\b/, 'armsUp'],
  [/\b(walks?|walked|walking|steps?|stepped|stepping|strolls?|strolled|wanders?)\b/, 'walk'],
];
const CROWD = /\b(everyone|everybody|the (whole )?(town|crowd|village)|the townspeople|people|they all|all of them|the others|the kids|the neighbou?rs)\b/;

const nameRe = (n) => new RegExp(`\\b${String(n).toLowerCase().replace(/[^a-z0-9 ]/g, '').trim()}\\b`);
/** who does the line's action: a cast name before the verb, "I"/"my" = the hero (first-person narration), a crowd
 *  word = the crowd, he/she/they = the last named character; otherwise the hero */
export function subjectOf(line, cast, hero, last) {
  const lt = line.toLowerCase().replace(/"[^"]*"/g, ' ');
  let best = null, at = Infinity;
  for (const c of cast) { const m = nameRe(c.name).exec(lt); if (m && m.index < at) { at = m.index; best = c.id; } }
  const crowd = CROWD.exec(lt);
  if (crowd && crowd.index < at) return { id: 'crowd', explicit: true };
  if (best) return { id: best, explicit: true };
  if (/^\s*(i|my|me)\b|\b(i|i'm|i've)\b/.test(lt)) return { id: hero.id, explicit: true };
  if (/\b(he|she|they|his|her)\b/.test(lt) && last) return { id: last, explicit: true };
  return { id: hero.id, explicit: false };
}

export function planInteractions({ lines, words, castPlan, hero, F, totalFrames }) {
  const objects = [], interactions = [], report = { understood: [], missing: [] };
  const byKind = {};
  const homeOf = (id) => castPlan.find((c) => c.id === id)?.home || castPlan[0].home;
  let last = hero.id;
  const lineSpan = (li) => { const ws = words.filter((w) => w.line === li); return ws.length ? [F(ws[0].s), F(ws[ws.length - 1].e)] : null; };
  const wordTime = (li, re) => { const ws = words.filter((w) => w.line === li); const i = ws.findIndex((w) => re.test(w.w.toLowerCase().replace(/[^a-z']/g, ''))); return i >= 0 ? F(ws[i].s) : null; };
  const nextLineStart = (li) => { for (let j = li + 1; j < lines.length; j++) { const s = lineSpan(j); if (s) return s[0]; } return totalFrames; };
  const ensure = (kind, owner, lt) => {
    const def = OBJECTS.find((o) => o.kind === kind);
    const key = `${kind}:${def.carry === 'world' ? 'world' : owner}`;
    if (byKind[key]) return byKind[key];
    const colorWord = Object.keys(COLORS).find((c) => new RegExp(`\\b${c}\\s+(\\w+\\s+)?${kind === 'money' ? '\\w+' : kind}`).test(lt));
    const [hx, hz] = homeOf(owner);
    // world objects stand beside the character (never between the character and the camera)
    const place = { table: [hx + 2.3, 0, hz + 0.2], chair: [hx, 0, hz], door: [hx - 2.6, 0, hz - 1.2] }[kind] || null;
    const o = { id: `${kind}-${objects.length + 1}`, kind, color: colorWord ? COLORS[colorWord] : def.color, carry: def.carry, owner, home: place, appear: null };
    objects.push(o); byKind[key] = o;
    return o;
  };
  const surfaceFor = (owner, lt) => { const t = ensure('table', owner, lt); return t; };
  let curLine = -1;
  // where each object is while planning (to pick it up again before using it, and to choose the free hand)
  const where = {}; // obj -> { held: who, hand: 'R'|'L' } | { held: null }
  const handsOf = (who) => Object.entries(where).filter(([, w]) => w.held === who).map(([, w]) => w.hand);
  const add = (x) => {
    const o = objects.find((y) => y.id === x.obj);
    const handHeld = o && o.carry === 'hand';
    // using / holding something that lies on a table: a real pick-up first, no pop into the hand
    if (handHeld && ['use', 'hold'].includes(x.action) && where[x.obj] && where[x.obj].held === null) {
      const pick = { who: x.who, obj: x.obj, action: 'pickup', from: Math.max(0, x.from - 26), to: x.from, line: curLine, hand: handsOf(x.who).includes('R') ? 'L' : 'R' };
      interactions.push(pick); report.understood.push(`${pick.who} pickup ${pick.obj} @${pick.from}-${pick.to} (before using it)`);
      where[x.obj] = { held: x.who, hand: pick.hand };
    }
    if (handHeld && ['pickup', 'use', 'hold'].includes(x.action) && !(where[x.obj] && where[x.obj].held === x.who)) {
      const used = handsOf(x.who);
      where[x.obj] = { held: x.who, hand: used.includes('R') ? 'L' : 'R' }; // a second object goes into the free (left) hand
    }
    if (handHeld && x.action === 'putdown') where[x.obj] = { held: null };
    if (handHeld && where[x.obj]?.held) x.hand = where[x.obj].hand;
    x.line = curLine;
    interactions.push(x); report.understood.push(`${x.who} ${x.action} ${x.obj}${x.hand ? ' (' + x.hand + ' hand)' : ''} @${x.from}-${x.to}`);
  };

  lines.forEach((line, li) => {
    const span = lineSpan(li);
    curLine = li;
    if (!span) return;
    const lt = line.toLowerCase();
    const sub = subjectOf(line, castPlan, hero, last);
    if (sub.id !== 'crowd') last = sub.id;
    const who = sub.id === 'crowd' ? hero.id : sub.id;
    const end = Math.max(span[1], nextLineStart(li) - 1);
    // a negated line ("nobody ever puts their phone down", "Milo never opens the door") describes no action
    if (/\b(nobody|no one|never|not|cannot|can't|won't|doesn't|don't|didn't|isn't|aren't)\b/.test(lt.replace(/"[^"]*"/g, ' '))) return;
    for (const def of OBJECTS) {
      if (!def.re.test(lt)) continue;
      const t0 = wordTime(li, /^(picks?|picked|grabs?|grabbed|takes?|took|pulls?|pulled|lifts?|lifted|puts?|sets?|places?|placed|drops?|dropped|holds?|holding|held|carr\w*|drinks?|drank|sips?|sipped|eats?|ate|bites?|types?|typed|reads?|opens?|opened|sits?|sat|looks?|checks?|points?|pointed)$/) ?? span[0];
      if (def.kind === 'table' || def.kind === 'chair') {
        if (V.sit.test(lt)) { const tb = ensure('table', who, lt); const ch = ensure('chair', who, lt); add({ who, obj: ch.id, action: 'sit', from: t0, to: end, table: tb.id }); }
        else ensure(def.kind, who, lt);
        continue;
      }
      if (def.kind === 'door') {
        const d = ensure('door', who, lt);
        if (V.open.test(lt) || /\bwalks? (in|through|out)\b/.test(lt)) add({ who, obj: d.id, action: 'open', from: t0, to: Math.min(end, t0 + 30) });
        continue;
      }
      const o = ensure(def.kind, who, lt);
      if (def.kind === 'laptop') {
        if (!o.home) { const tb = surfaceFor(who, lt); o.home = [tb.home[0], 2.12, tb.home[2]]; o.on = tb.id; }
        if (V.type.test(lt) || V.open.test(lt)) add({ who, obj: o.id, action: 'use', use: 'type', from: t0, to: end });
        continue;
      }
      if (V.putdown.test(lt) && !V.pickup.test(lt.replace(V.putdown, ''))) {
        const tb = surfaceFor(who, lt);
        add({ who, obj: o.id, action: 'putdown', from: t0, to: Math.min(end, t0 + 26), place: [tb.home[0] - 0.3 + (objects.indexOf(o) % 3) * 0.3, 2.12, tb.home[2]], on: tb.id });
        continue;
      }
      if (V.pickup.test(lt)) {
        if (!o.home && o.appear == null) { const tb = surfaceFor(who, lt); o.home = [tb.home[0], 2.12, tb.home[2]]; o.on = tb.id; where[o.id] = { held: null }; } // it was lying somewhere: on a table beside the character
        add({ who, obj: o.id, action: 'pickup', from: t0, to: Math.min(end, t0 + 26) });
      } else if (o.appear == null && !interactions.some((x) => x.obj === o.id) && V.hold.test(lt)) {
        o.appear = span[0]; // first mentioned as already held / carried: it appears with the line
      }
      const use = def.kind === 'phone' && V.phoneUse.test(lt) ? 'phone' : def.kind === 'cup' && V.drink.test(lt) ? 'drink' : def.kind === 'food' && V.eat.test(lt) ? 'eat' : ['book', 'letter'].includes(def.kind) && V.read.test(lt) ? 'read' : null;
      if (use) add({ who, obj: o.id, action: 'use', use, from: V.pickup.test(lt) ? Math.min(end, t0 + 26) : t0, to: end });
      else if (!V.pickup.test(lt) && (V.hold.test(lt) || (def.carry === 'back' && /\b(wears?|wore|wearing|carr)/.test(lt)))) add({ who, obj: o.id, action: def.carry === 'back' ? 'wear' : 'hold', from: span[0], to: end });
    }
    if (V.point.test(lt)) {
      const target = OBJECTS.find((d) => d.re.test(lt.slice(lt.search(V.point))));
      if (target) { const o = ensure(target.kind, who, lt); add({ who, obj: o.id, action: 'point', from: span[0], to: end }); }
    }
  });
  // objects only mentioned ("nobody puts their phone down") are not put in anyone's hand: keep the ones the story
  // uses, plus the world pieces (tables, chairs, doors) those need
  const used = new Set(interactions.map((x) => x.obj));
  for (const x of interactions) { if (x.on) used.add(x.on); if (x.table) used.add(x.table); }
  for (const o of objects) if (o.on && used.has(o.id)) used.add(o.on);
  for (let i = objects.length - 1; i >= 0; i--) if (!used.has(objects[i].id) && objects[i].appear == null) { report.understood.push(`${objects[i].kind} only mentioned: not placed`); objects.splice(i, 1); }
  // anything the template cannot build is reported, never dropped silently
  const BUILDABLE = new Set(OBJECTS.map((o) => o.kind));
  for (const o of objects) if (!BUILDABLE.has(o.kind)) report.missing.push(o.kind);
  interactions.sort((a, b) => a.from - b.from);
  return { objects, interactions, report };
}

/** true when a line has a character physically using a story object: that line is filmed on the actor (the camera
 *  must see the phone being picked up, the door being opened), not cut away to a list-beat vignette */
export function lineHasInteraction(line) {
  const lt = String(line).toLowerCase().replace(/"[^"]*"/g, ' ');
  if (/\b(nobody|no one|never|not|cannot|can't|won't|doesn't|don't|didn't)\b/.test(lt)) return false;
  if (!OBJECTS.some((d) => d.re.test(lt))) return false;
  return [V.pickup, V.putdown, V.hold, V.phoneUse, V.drink, V.eat, V.type, V.read, V.open, V.sit, V.point].some((re) => re.test(lt));
}

/** crowd lines that explicitly move the crowd ("everyone ran away"); nothing else moves background people */
export function crowdActions({ lines, words, F, totalFrames }) {
  const out = [];
  lines.forEach((line, li) => {
    const lt = line.toLowerCase().replace(/"[^"]*"/g, ' ');
    if (!CROWD.test(lt)) return;
    const ws = words.filter((w) => w.line === li);
    if (!ws.length) return;
    const from = F(ws[0].s), to = Math.min(totalFrames, F(ws[ws.length - 1].e) + 30);
    if (/\b(run|runs|ran|running|flee|flees|fled|scatter(s|ed)?|rush(es|ed)? (off|away|out))\b/.test(lt)) out.push({ action: 'run', from, to });
    else if (/\b(cheer|cheers|cheered|celebrate[sd]?|clap(s|ped)?)\b/.test(lt)) out.push({ action: 'cheer', from, to });
    else if (/\b(turn(s|ed)? (around|to look)|look(s|ed)? at)\b/.test(lt)) out.push({ action: 'turn', from, to });
  });
  return out;
}

/** the explicit movement plan: every character's role and the only windows in which it may move */
export function motionPlan({ castPlan, extras, beats, interactions, crowd, hero, friend, totalFrames }) {
  const role = (c) => (c.id === hero.id ? 'main' : friend && c.id === friend.id ? 'supporting' : c.role === 'vignette' ? 'supporting' : 'supporting');
  const chars = castPlan.map((c) => {
    const bs = beats.filter((b) => b.id === c.id);
    const actions = [
      ...bs.filter((b) => b.walkTo || (b.pose && b.pose !== 'idle')).map((b) => ({ from: b.from, to: b.to, action: b.walkTo ? (b.pose === 'run' ? 'run' : 'walk') : b.pose, start: b.at, end: b.walkTo || b.at })),
      ...bs.filter((b) => (b.talk || []).length).map((b) => ({ from: b.talk[0][0], to: b.talk[b.talk.length - 1][1], action: 'talk', start: b.at, end: b.at })),
      ...interactions.filter((x) => x.who === c.id).map((x) => ({ from: x.from, to: x.to, action: `${x.action}${x.use ? ':' + x.use : ''}`, object: x.obj })),
    ].sort((a, b) => a.from - b.from);
    return { id: c.id, name: c.name, role: bs.some((b) => (b.talk || []).length) && role(c) !== 'main' ? 'speaking' : role(c), home: c.home, stationaryByDefault: true, actions };
  });
  const bg = extras.map((e, i) => ({ id: `extra-${i}`, role: crowd.length ? 'crowd' : 'background', home: e.at, stationaryByDefault: true, actions: crowd.map((a) => ({ from: a.from, to: a.to, action: a.action })) }));
  return { policy: 'stationary unless a planned action', totalFrames, characters: [...chars, ...bg] };
}

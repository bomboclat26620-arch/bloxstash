// Shot planner: script + word times + cast + world -> plan.json for the BloxStash director.
// Direction rules from the roblox-reels skill (SKILL.md "Rules that decide whether it looks good" and
// references/direction.md): one shot per phrase of 2-5 words, cut on the phrase's first word, no shot over 2 s except
// the opener (<= 3.2 s), every hold creeps, a character big and readable in the first second, faces toward the camera,
// over-the-shoulder for dialogue, stickers land on the word, big expressions only at turning points, flip-kick on impacts.

import { creatureHome } from './creatures.js';
import { planInteractions, crowdActions, motionPlan, ACTION_POSES, subjectOf, lineHasInteraction } from './interactions.js';
const NUMBERS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1000, million: 1000000 };
const norm = (w) => String(w).toLowerCase().replace(/[^a-z0-9']/g, '');

const EXPR_WORDS = [
  [/\b(impossible|what|shock|shocked|gasp|wait)\b/, 'shocked'],
  [/\b(quiet|nothing|silence|uh|nervous)\b/, 'nervous'],
  [/\b(lie|lied|lying|suspicious|tested|test)\b/, 'suspicious'],
  [/\b(sad|alone|never|lost|cry|cried|worried)\b/, 'worried'],
  [/\b(laugh|happy|win|won|yay|love|great)\b/, 'grin'],
  [/\b(rich|proud|best|perfect|famous)\b/, 'proud'],
  [/\b(bored|boring|normal|every day)\b/, 'bored'],
  [/\b(look|up|huge|giant|tower|sky)\b/, 'awe'],
];
const POSE_WORDS = [
  // movement verbs first: they decide the whole body (run / jump / sit, 2026-12-08)
  [/\b(run|runs|running|ran|rushed|rushing|chased|chasing|sprinted|sprinting|fled|escaping)\b/, 'run'],
  [/\b(jump|jumps|jumped|jumping|leap|leaped|leapt|hopped|bounced)\b/, 'jump'],
  [/\b(sit|sits|sat|sitting|seated|bench|chair|couch|sofa)\b/, 'sit'],
  [/\b(hi|hello|friend|meet)\b/, 'wave'],
  [/\b(you|look|there|that one)\b/, 'point'],
  [/\b(nothing|no idea|dunno|maybe)\b/, 'shrug'],
  [/\b(terrible|oops|ugh|bad)\b/, 'facepalm'],
  [/\b(win|won|yay|party|cheer)\b/, 'cheer'],
  [/\b(think|wonder|how|why)\b/, 'think'],
  [/\b(rich|everyone|whole town)\b/, 'armsUp'],
];


// Who and what a line names, so list beats can cut to their own place (roles, animals, props).
const ROLES = [
  [/\b(bakers?)\b/, 'baker', { shirt: '#f4f1ea', apron: '#ffffff', pants: '#6b6f78' }, /baker/],
  [/\b(mailman|mailmen|postman|mail carrier)\b/, 'mailman', { shirt: '#3b6fb6', pants: '#1e3a5f' }, /mail|post/],
  [/\b(mayor)\b/, 'mayor', { shirt: '#6a3d8f', sash: '#e2b33c', hair: '#9a9a9a' }, /mayor/],
  [/\b(teachers?)\b/, 'teacher', { shirt: '#a0522d', pants: '#2b2433' }, /teacher/],
  [/\b(doctors?|nurses?)\b/, 'doctor', { shirt: '#f2f2f2', pants: '#8fa3b8' }, /doctor|nurse/],
  [/\b(police|cops?|officers?|sheriff)\b/, 'police', { shirt: '#1e3a8a', pants: '#111827' }, /police|officer/],
  [/\b(grandma|granny|grandpa|old lady|old man)\b/, 'grandma', { hair: '#d9d9d9', shirt: '#c48fb0' }, /grand/],
  [/\b(firefighters?|firemen|fireman)\b/, 'firefighter', { shirt: '#c0392b', pants: '#2b2b2b' }, /fire/],
  [/\b(chefs?|cooks?)\b/, 'chef', { shirt: '#ffffff', apron: '#eeeeee' }, /chef|cook/],
  [/\b(farmers?)\b/, 'farmer', { shirt: '#7a9a3a', pants: '#3a5a8a' }, /farm/],
  [/\b(barbers?)\b/, 'barber', { shirt: '#e9eef2', pants: '#2f3a56' }, /barber/],
  [/\b(neighbou?rs?)\b/, 'neighbor', { shirt: '#b08a7a' }, /neighbo/],
  [/\b(kids|children|kid)\b/, 'kid', { shirt: '#ff8a3d', pants: '#2f3a56' }, /kid/],
  [/\b(king|queen|prince|princess)\b/, 'royal', { shirt: '#8a1c3c', sash: '#ffd23f' }, /king|queen|royal/],
];
const ANIMALS = [[/\b(dogs?|puppies|puppy)\b/, 'dog'], [/\b(cats?|kittens?)\b/, 'cat'], [/\b(pigeons?|birds?)\b/, 'bird']];
const PROP_RE = [[/\bcars?\b/, 'car'], [/\bcastles?\b/, 'castle'], [/\bpools?\b/, 'pool'], [/\b(mansions?|houses?)\b/, 'house'], [/\b(gold|coins?|money|cash)\b/, 'gold'],
  [/\bdiamonds?\b/, 'diamond'], [/\b(cardboard box|box)\b/, 'box'], [/\bcrowns?\b/, 'crown'], [/\b(cake|bread|loaf)\b/, 'cake']];

function phrases(words) {
  // break at punctuation or after 5 words; merge single words into the next phrase (2-5 words)
  const out = [];
  let cur = [];
  words.forEach((w, i) => {
    cur.push(i);
    const next = words[i + 1];
    const punct = /[.,!?;:]["”]?$/.test(w.w);
    const lineEnd = !next || next.line !== w.line;
    if (lineEnd || punct || cur.length >= 5) { out.push(cur); cur = []; }
  });
  if (cur.length) out.push(cur);
  const merged = [];
  for (const p of out) {
    const prev = merged[merged.length - 1];
    if (prev && prev.length === 1 && words[prev[0]].line === words[p[0]].line && prev.length + p.length <= 5) prev.push(...p);
    else merged.push(p.slice());
  }
  return merged;
}

export function planVideo({ title, lines, words, cast, world, fps = 30, width = 1080, height = 1920, voiceSeconds, extras = 12, library = [], style = null, charStyle = { defaultArchetype: 'story' }, backgrounds = [] }) {
  if (!words?.length) throw new Error('No word times: generate the voice and word timing first.');
  if (!cast?.length) throw new Error('No cast: add at least a hero.');
  const F = (s) => Math.max(0, Math.round(s * fps));
  const totalFrames = Math.ceil((voiceSeconds + 0.6) * fps);
  const hero = cast.find((c) => c.role === 'hero') || cast[0];
  const friend = cast.find((c) => c.id !== hero.id && c.role !== 'hero') || null;
  const others = cast.filter((c) => c !== hero && c !== friend);
  const spot = world.spots || { hero: [0, -4], friend: [4, -3.2], crowd: [0, -10] };
  const H = spot.hero, P = spot.friend;
  // a floating block is small: at most two people, standing on it (no crowd walking in the sky)
  const onBlock = world.plan?.layout === "block";
  if (onBlock) extras = Math.min(extras, 2);
  const castPlan = [
    { id: hero.id, name: hero.name, role: 'hero', look: hero.look, home: H },
    ...(friend ? [{ id: friend.id, name: friend.name, role: 'friend', look: friend.look, home: P }] : []),
    ...others.map((c, i) => ({ id: c.id, name: c.name, role: c.role || 'side', look: c.look, home: [-4 - i * 3, -5 - (i % 2) * 2] })),
  ];

  // ---- the town's people: a horseshoe open toward the camera, plus a few walkers for the establishing shots
  const ex = [];
  // original background NPCs: same blocky style, different clothes, hair, faces, accessories and builds (no clones)
  const skins = ['#f1c6a6', '#d9a07c', '#8d5a3b', '#e8b48f', '#b57a52', '#f0d0b0', '#6e4630'];
  const shirts = ['#3f8fd2', '#e0a12a', '#5aa55a', '#c4553e', '#8a5cc2', '#e07a3a', '#2f9e9a', '#d65c8a', '#7a5a3a', '#4d6bd1'];
  const pantsC = ['#3d4352', '#4a3f35', '#2f3a56', '#5a4632', '#2b2d38', '#6b6f78'];
  const hairC = ['#3b2a20', '#151515', '#7a4a2a', '#c9a35a', '#d9752b', '#5a3a28', '#9a9a9a'];
  const styles = ['short', 'pony', 'bob', 'spiky', 'curly', 'long', 'messy', 'short', 'bald', 'bob'];
  const extrasLook = (i) => {
    const o = { skin: skins[(i * 3) % 7], shirt: shirts[(i * 7) % 10], pants: pantsC[(i * 5) % 6], hair: hairC[(i * 3 + 1) % 7], hairStyle: styles[i % 10], hat: '#888888', build: ['classic', 'slim', 'broad', 'classic'][(i * 3) % 4] };
    if (i % 5 === 1) o.cap = shirts[(i * 7 + 3) % 10];
    if (i % 4 === 2) o.glasses = true;
    if (i % 6 === 3) o.backpack = ['#c4553e', '#3f8fd2', '#5aa55a'][i % 3];
    if (i % 7 === 4) o.jacket = ['#2b2d38', '#7a5a3a', '#3d5a80'][i % 3];
    if (i % 8 === 5) o.headphones = '#22232b';
    if (i % 9 === 6) o.tie = '#a8322e';
    // BLOXSTASH ROBLOX AVATAR STYLE V1: every generated townsperson is a jointed, clothed Roblox story character,
    // each with its own head shape, outfit, pattern, hair, accessories and height (no clones, no six-box mannequins)
    const tops = ['tshirt', 'hoodie', 'shirt', 'sweater', 'jacket', 'tshirt', 'dress', 'uniform', 'suit', 'hoodie'];
    o.archetype = charStyle.defaultArchetype === 'classic' ? 'classic' : i % 4 === 3 ? 'modern' : 'story';
    o.head = ['classic', 'wide', 'tall', 'stylized', 'classic'][(i * 2) % 5];
    o.top = tops[(i * 3) % tops.length];
    o.bottom = o.top === 'dress' ? 'skirt' : ['pants', 'jeans', 'shorts', 'jeans'][(i * 5) % 4];
    o.pattern = o.top === 'sweater' ? 'knit' : o.top === 'dress' ? 'floral' : ['none', 'stripes', 'none', 'plaid', 'none'][(i * 7) % 5];
    if (o.top === 'suit') { o.jacket = '#23262f'; o.tie = o.tie || '#a8322e'; }
    if (o.top === 'jacket') o.jacket = o.jacket || ['#2b2d38', '#7a5a3a', '#3d5a80'][i % 3];
    o.boots = i % 6 === 2;
    o.height = [1, 0.94, 1.06, 0.97, 1.03][i % 5];
    if (i % 7 === 2) o.necklace = '#f2c230';
    if (i % 8 === 6) o.watch = '#2b2d38';
    o.styleVersion = 1;
    return o;
  };
  for (let i = 0; i < extras; i++) {
    const a = ((200 + (i * 140) / Math.max(1, extras - 1)) * Math.PI) / 180;
    const r = onBlock ? 3.2 + (i % 2) * 0.8 : 9 + (i % 3) * 1.6;
    const at = [H[0] + Math.cos(a) * r, H[1] - 2 + Math.sin(a) * r * 0.8];
    ex.push({
      look: backgrounds[i]?.look || extrasLook(i), bg: backgrounds[i]?.id || null,
      at, faceTo: [H[0], H[1]], loop: 0, seed: i * 7.3 + 1, /* stationary background (V3 motion policy) */ expr: ['neutral', 'smile', 'bored', 'suspicious'][i % 4],
    });
  }

  // ---- shots, one per phrase
  const ph = phrases(words);

  const lineText = lines.map((l) => l.toLowerCase());
  const lastLine = lines.length - 1;
  const twistLine = lines.findIndex((l, i) => i >= Math.floor(lines.length * 0.6) && /\b(never|actually|truth|turns out|was never|realized|real reason|all along)\b/i.test(l));
  // ---- list beats get their own place (roblox-reels references/direction.md: "the baker ... the mailman ... grandma is
  // three cuts to three places, each with the character doing the rule in their own setting; 2-3 quick angles each").
  // Props stay in the world, so a later line that names one cuts back to it (planted details pay off on screen).
  const spots = (world.vignetteSpots || [[-21, 13], [21, 13], [-22, -2], [22, -2], [0, 19], [-11, 21], [11, 21]]).slice();
  const OPEN = world.openCenter || [0, 2];
  const unit = (v) => { const l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l]; };
  const props = [];
  const looks = [];
  const stages = {};
  const placed = {}; // prop kind -> { spot, owner }
  const signed = (world.plan.buildings || []).filter((b) => b.sign && b.face === 0);
  let heroHome = signed.length ? [signed[0].x - 3, signed[0].z + signed[0].d / 2 + 4] : [-18, -14]; // the outer side of the first sign, away from the crowd
  const numberBefore = (lt, noun) => {
    const m = lt.match(new RegExp(`\\b(\\w+)\\s+(?:\\w+\\s+)?${noun}`));
    return m && m[1] in NUMBERS ? NUMBERS[m[1]] : null;
  };
  const addProps = (lt, at, dir, owner) => {
    const side = [-dir[1], dir[0]];
    const gold = /\bgold(en)?\b/.test(lt);
    const out = [];
    for (const [re, kind] of PROP_RE) {
      if (!re.test(lt)) continue;
      const n = Math.min(kind === 'car' ? 4 : 5, Math.max(1, numberBefore(lt, kind === 'car' ? 'cars?' : kind === 'pool' ? 'pools?' : kind) || (/s\b/.test((lt.match(re) || [''])[0]) ? 3 : 1)));
      for (let i = 0; i < (['car', 'pool', 'diamond', 'gold'].includes(kind) ? n : 1); i++) {
        let p;
        if (kind === 'castle' || kind === 'house') p = [at[0] - dir[0] * 6 + side[0] * 1.5, at[1] - dir[1] * 6 + side[1] * 1.5];
        else if (kind === 'pool') p = [at[0] - side[0] * (5 + i * 4.2) - dir[0] * 3, at[1] - side[1] * (5 + i * 4.2) - dir[1] * 3];
        else if (kind === 'car') p = [at[0] + side[0] * (3.0 + i * 2.8) - dir[0] * (1 + i * 1.2), at[1] + side[1] * (3.0 + i * 2.8) - dir[1] * (1 + i * 1.2)];
        else if (kind === 'box') p = [at[0] + side[0] * 2.4 - dir[0] * 0.6, at[1] + side[1] * 2.4 - dir[1] * 0.6];
        else p = [at[0] + side[0] * (1.6 + i * 0.9), at[1] + side[1] * (1.6 + i * 0.9)];
        props.push({ kind, at: p, yaw: Math.atan2(side[0], side[1]), color: gold && ['car', 'crown'].includes(kind) ? '#e8b923' : undefined });
        out.push(kind);
      }
      placed[kind] = placed[kind] || { spot: at, dir, owner };
    }
    return out;
  };
  lines.forEach((line, li) => {
    const lt = line.toLowerCase();
    if (li === 0 || li === lastLine || li === twistLine || /["“]/.test(line) || lineHasInteraction(line)) return; // an object action stays on its actor (V3)
    const role = ROLES.find(([re]) => re.test(lt));
    const animal = ANIMALS.find(([re]) => re.test(lt));
    const propHit = PROP_RE.find(([re]) => re.test(lt));
    const mine = /\b(i|my|me)\b/.test(lt);
    if (role && spots.length) {
      const at = spots.shift(), dir = unit([OPEN[0] - at[0], OPEN[1] - at[1]]);
      const [, key, look, libRe] = role;
      const lib = (library || []).find((c) => libRe.test(`${c.name} ${c.role}`.toLowerCase()) && !castPlan.some((x) => x.id === c.id));
      const id = lib ? lib.id : `role-${key}`;
      if (!castPlan.some((x) => x.id === id)) {
        castPlan.push({ id, name: lib ? lib.name : key, role: 'vignette', look: lib ? lib.look : { skin: '#e8b48f', pants: '#3d4352', hair: '#3b2a20', hat: '#888888', hairStyle: 'short', shirt: '#8a9bb0', ...look }, home: at });
      }
      stages[li] = { type: 'vignette', at, dir, char: id, props: addProps(lt, at, dir, id) };
    } else if (animal && spots.length) {
      const at = spots.shift(), dir = unit([OPEN[0] - at[0], OPEN[1] - at[1]]);
      const n = Math.min(4, numberBefore(lt, animal[1] + 's?') || 3);
      const side = [-dir[1], dir[0]];
      for (let i = 0; i < n; i++) props.push({ kind: animal[1], at: [at[0] + side[0] * (i - (n - 1) / 2) * 1.8, at[1] + side[1] * (i - (n - 1) / 2) * 1.8], yaw: Math.atan2(dir[0], dir[1]), collar: /\bdiamond/.test(lt) });
      stages[li] = { type: 'animals', at, dir, props: addProps(lt.replace(/\bdiamonds?\b/, ''), at, dir, null) };
    } else if (propHit && mine && !placed[propHit[1]]) {
      const at = heroHome, dir = unit([OPEN[0] - at[0], OPEN[1] - at[1]]);
      stages[li] = { type: 'heroPlace', at, dir, props: addProps(lt, at, dir, hero.id) };
    } else if (propHit && placed[propHit[1]] && !['gold', 'diamond'].includes(propHit[1])) { // only distinct planted objects pay off
      stages[li] = { type: 'callback', at: placed[propHit[1]].spot, dir: placed[propHit[1]].dir, prop: propHit[1] };
    }
  });

  const shots = [];
  const beats = [];
  const stickers = [];
  const kicks = [];
  let flash = null;
  let quiet = null;
  let prevKind = '';
  const preset = (kind, S, extra = {}) => {
    const [x, z] = S;
    switch (kind) {
      case 'mcu': return { p: [x + 0.6, 5.6, z + 7.5], l: [x, 4.8, z], fov: 50 };
      case 'medium': return { p: [x + 1.2, 6.4, z + 11], l: [x, 4.3, z], fov: 50 };
      case 'low': return { p: [x + 0.4, 2.4, z + 6.6], l: [x, 5.3, z], fov: 52 };
      case 'wide': return { p: [x + 2, 10.5, z + 20], l: [x, 3.6, z - 1], fov: 52 };
      case 'drone': return { p: [x - 5, 24, z + 22], l: [x, 2.5, z - 2], fov: 55 };
      case 'establish': return { p: [x - 3, 13, z + 27], l: [x, 4, z - 2], fov: 50 };
      case 'two': { const cx = (H[0] + P[0]) / 2, cz = (H[1] + P[1]) / 2; return { p: [cx + 0.4, 6.8, cz + 13], l: [cx, 4.3, cz], fov: 52 }; }
      case 'ots': {
        const [lx, lz] = extra.listener, [sx, sz] = extra.speaker;
        const dx = sx - lx, dz = sz - lz, len = Math.hypot(dx, dz) || 1, ux = dx / len, uz = dz / len;
        // roblox-reels rule: over the listener's shoulder, offset sideways so the listener's head does not cover the
        // speaker; medium close-up = fov 50 at 7-8 units from the speaker (not 40 at 5)
        const side = (sx - lx) * -uz + (sz - lz) * ux >= 0 ? 1 : -1;
        // listener's shoulder as a frame edge, not a wall: further back and wider aside (2026-12-08 stills: 3.6/2.6 filled ~40 % of the frame)
        return { p: [lx - ux * 5.2 + uz * 3.4 * side, 6.6, lz - uz * 5.2 - ux * 3.4 * side], l: [sx, 4.9, sz], fov: 48 };
      }
      default: return { p: [x + 1, 7, z + 12], l: [x, 4, z], fov: 50 };
    }
  };
  const drift = (k, kind) => {
    const d = { wide: [-1.2, -0.6, -2.5], establish: [1.5, -1.5, -4], drone: [3, -2, -3] }[kind] || [0, 0, 0];
    return { p: [k.p[0] + d[0], k.p[1] + d[1], k.p[2] + d[2]], l: k.l, fov: k.fov };
  };

  const first = (idxs) => idxs[0] === words.findIndex((w) => w.line === words[idxs[0]].line);
  castPlan.filter((c) => c.role === 'vignette').forEach((c) => beats.push({ id: c.id, from: 0, to: totalFrames, at: c.home, faceTo: OPEN, expr: 'neutral' }));
  ph.forEach((idxs, n) => {
    const w0 = words[idxs[0]], wl = words[idxs[idxs.length - 1]];
    const li = w0.line;
    const text = idxs.map((i) => words[i].w).join(' ');
    const lt = lineText[li] || '';
    const a = n === 0 ? 0 : Math.max(shots.length ? shots[shots.length - 1].a + 6 : 0, F(w0.s) - 2);
    let kind = 'medium', subject = hero.id, S = H, why = '';
    const quoted = /["“]/.test(lines[li] || '');
    if (n === 0) { kind = 'mcu'; why = 'hook: the rule said over the hero, big and readable in the first second'; }
    else if (li === lastLine) { kind = 'mcu'; why = 'last line to the viewer: hero to camera'; }
    else if (li === twistLine && idxs[0] === words.findIndex((w) => w.line === twistLine)) { kind = 'low'; why = 'the twist: low angle, flash and kick'; }
    else if (stages[li]) {
      const st = stages[li];
      const first = idxs[0] === words.findIndex((w) => w.line === li);
      kind = st.type === 'callback' ? 'callback' : first ? (st.type === 'animals' ? 'vwide' : 'vwide') : (st.type === 'animals' ? 'vlow' : 'vmed');
      subject = st.char || (st.type === 'heroPlace' ? hero.id : subject);
      S = st.at;
      why = { vignette: 'list beat: this character doing the rule in their own place', animals: 'list beat: the animals, low and close', heroPlace: "the hero's own place (planted detail)", callback: 'callback: the planted detail returns' }[st.type];
    }
    else if (quoted && friend) { kind = 'ots'; subject = /\b(i said|said i)\b/.test(lt) ? hero.id : friend.id; why = 'dialogue over the listener\'s shoulder'; }
    else if (/\b(everyone|everybody|whole town|people|nobody|town)\b/.test(text.toLowerCase())) { kind = n < 3 ? 'establish' : (prevKind === 'wide' ? 'drone' : 'wide'); why = 'the town and its people'; }
    else if (/\b(except me|me|my|i)\b/.test(text.toLowerCase())) { kind = prevKind === 'mcu' ? 'medium' : 'mcu'; why = 'the hero is the exception'; }
    else if (friend && (lt.includes(friend.name.toLowerCase().split(' ')[0]) || /\b(friend|he|she|they)\b/.test(text.toLowerCase()))) { kind = 'two'; subject = friend.id; why = 'hero and friend together'; }
    else { kind = ['medium', 'wide', 'two', 'medium'][n % 4]; if (kind === 'two' && !friend) kind = 'wide'; why = 'phrase coverage'; }
    if (kind === 'mcu' && prevKind === 'mcu') kind = 'medium';
    if (kind === 'two' && !friend) kind = 'medium';
    if (subject === (friend && friend.id)) S = P;
    let k0;
    const st = stages[li];
    if (st && ['vwide', 'vmed', 'vlow', 'callback'].includes(kind)) {
      const [x, z] = st.at, [dx, dz] = st.dir, sx = -dz, sz = dx;
      if (kind === 'vwide') k0 = st.type === 'animals' ? { p: [x + dx * 6.5, 4, z + dz * 6.5], l: [x, 1.0, z], fov: 50 } : { p: [x + dx * 15 + sx * 2, 8.5, z + dz * 15 + sz * 2], l: [x, 3.2, z], fov: 52 };
      else if (kind === 'vmed') k0 = { p: [x + dx * 8 + sx * 1.2, 5.8, z + dz * 8 + sz * 1.2], l: [x, 4.4, z], fov: 50 };
      else if (kind === 'vlow') k0 = { p: [x + dx * 4.5 + sx * 0.8, 1.5, z + dz * 4.5 + sz * 0.8], l: [x, 1.0, z], fov: 52 };
      else {
        const crowd = [H[0], H[1] - 6], u = unit([crowd[0] - x, crowd[1] - z]);
        k0 = { p: [x - u[0] * 3.5, 8.5, z - u[1] * 3.5], l: [crowd[0], 3.4, crowd[1]], fov: 55 }; // over the planted prop, at the crowd that turns to it
      }
    } else if (kind === 'ots') {
      const speaker = subject === hero.id ? H : P, listener = subject === hero.id ? P : H;
      k0 = preset('ots', S, { speaker, listener });
    } else k0 = preset(kind, S);
    const end = n + 1 < ph.length ? F(words[ph[n + 1][0]].s) - 2 : totalFrames;
    const keys = [{ f: a, ...k0 }];
    if (kind === 'vwide') keys.push({ f: Math.max(a + 1, end), p: [k0.p[0] + (k0.l[0] - k0.p[0]) * 0.12, k0.p[1] - 0.8, k0.p[2] + (k0.l[2] - k0.p[2]) * 0.12], l: k0.l, fov: k0.fov });
    if (['wide', 'establish', 'drone'].includes(kind)) keys.push({ f: Math.max(a + 1, end), ...drift(k0, kind) });
    shots.push({ a, name: `${n + 1}-${kind}`, why, subject, keys, creep: ['mcu', 'low', 'vmed', 'vlow'].includes(kind) ? 0.003 : 0.0015, words: text });
    prevKind = kind;

    // ---- acting for this phrase
    const tl = text.toLowerCase();
    let heroExpr = n === 0 ? 'smile' : 'neutral';
    for (const [re, e] of EXPR_WORDS) if (re.test(lt)) { heroExpr = e; break; }
    if (/\bexcept me\b/.test(lt)) heroExpr = 'smug';
    if (li === lastLine) heroExpr = 'wink';
    // V3 motion policy: no gestures from loose words ("you", "rich", "how"...). A pose only when the line's subject is
    // this character and the line names the action (runs, waves, sits...); otherwise the character stays still.
    const subj = subjectOf(lines[li] || '', castPlan, hero, null);
    const actionOf = (id) => (subj.explicit && subj.id === id ? (ACTION_POSES.find(([re]) => re.test(lt.replace(/"[^"]*"/g, ' '))) || [])[1] : null) || 'idle';
    let pose = actionOf(hero.id);
    void tl;
    const talk = quoted ? [[F(w0.s), F(wl.e)]] : [];
    const shotEnd = Math.max(a + 1, end);
    const heroSpeaks = quoted && subject === hero.id;
    const home = st?.type === 'heroPlace' ? st.at : H;
    const shotIx = shots.length - 1;
    // a runner comes toward the lens on a slight diagonal: grows in frame instead of leaving it (a sideways run of 3
    // units left a medium shot's frame, 2026-12-08 stills)
    const runPath = (at, cam) => { const v = unit([at[0] - cam.p[0], at[1] - cam.p[2]]); return [at[0] - v[0] * 2.0 - v[1] * 0.8, at[1] - v[1] * 2.0 + v[0] * 0.8]; };
    beats.push({ shotIx, id: hero.id, from: a, to: shotEnd, at: home, ...(pose === 'run' && kind !== 'ots' ? { walkTo: runPath(home, k0) } : pose === 'walk' && kind !== 'ots' ? { walkTo: [home[0] + 2.2, home[1] + 0.6] } : {}), faceTo: st?.type === 'heroPlace' ? [st.at[0] + st.dir[0] * 10, st.at[1] + st.dir[1] * 10] : kind === 'ots' && friend ? P : undefined, yaw: 0, expr: heroExpr, pose: kind === 'ots' && !heroSpeaks ? 'idle' : pose, talk: heroSpeaks ? talk : [] });
    if (friend) {
      let fe = 'suspicious';
      if (li === twistLine || (twistLine >= 0 && li > twistLine)) fe = 'shocked';
      else if (/\b(laugh|joke|funny)\b/.test(lt)) fe = 'grin';
      const friendSpeaks = quoted && subject === friend.id;
      beats.push({ shotIx, id: friend.id, from: a, to: shotEnd, at: P, faceTo: kind === 'ots' ? [H[0], H[1]] : [H[0] + 1.5, H[1] + 3], expr: fe, pose: ['run', 'walk'].includes(actionOf(friend.id)) ? 'idle' : actionOf(friend.id), talk: friendSpeaks ? talk : [], headUp: li === twistLine ? 0.35 : 0 });
    }

    if (st?.type === 'vignette') {
      let vp = 'idle';
      for (const [re, pp] of ACTION_POSES) if (re.test(lt.replace(/"[^"]*"/g, ' '))) { vp = pp; break; }
      if (vp === 'walk') vp = 'idle';
      beats.push({ shotIx, id: st.char, from: a, to: shotEnd, at: st.at, ...(vp === 'run' ? { walkTo: runPath(st.at, k0) } : {}), faceTo: [st.at[0] + st.dir[0] * 10, st.at[1] + st.dir[1] * 10], expr: vp === 'run' ? 'nervous' : first(idxs) ? 'proud' : 'smug', pose: vp });
    }
    // ---- stickers on the word
    idxs.forEach((i) => {
      const w = words[i], nw = norm(w.w);
      if (nw in NUMBERS && nw !== 'one' && nw !== 'a') stickers.push({ text: String(NUMBERS[nw]), color: '#ffffff', size: 1.4, at: F(w.s), dur: 28, ...(st?.type === 'animals' ? { pos: [st.at[0], 3.6, st.at[1]] } : { on: subject }) });
      if (/\?$/.test(w.w) && i === idxs[idxs.length - 1]) stickers.push({ text: '???', color: '#ffd21f', size: 1.0, at: F(w.e) - 4, dur: 24, on: subject });
      if (/!$/.test(w.w) && i === idxs[idxs.length - 1]) stickers.push({ text: '!!!', color: '#ff5a4a', size: 0.9, at: F(w.e) - 4, dur: 22, on: subject });
    });
    if (/\b(nothing|silence)\b/.test(tl) && !quiet) quiet = [F(w0.s), F(wl.e) + 20];
  });
  // Shots are kept at least 6 frames apart, so a shot can start after the word its beats ended on. Each shot's beats
  // now last until the next shot really starts: no frames without a beat, where a character snapped back to its home
  // spot (the empty street + flicker at 56 s in The Gold Friday, 2026-12-08).
  for (const b of beats) {
    if (b.shotIx == null) continue;
    const next = shots[b.shotIx + 1];
    if (b.from === shots[b.shotIx].a) b.to = Math.max(b.to, next ? next.a : totalFrames);
    delete b.shotIx;
  }
  // a run that continues into the next shot keeps going from where it got to (no snap back to the start spot), and
  // that shot's camera travels with the runner, so the framing planned for the shot is kept
  const byId = {};
  for (const b of [...beats].sort((x, y) => x.from - y.from)) {
    const prev = byId[b.id];
    if (b.pose === 'run' && b.walkTo && prev?.pose === 'run' && prev.walkTo && prev.to === b.from) {
      const off = [prev.walkTo[0] - b.at[0], prev.walkTo[1] - b.at[1]];
      b.at = prev.walkTo.slice(); b.walkTo = [b.walkTo[0] + off[0], b.walkTo[1] + off[1]];
      const sh = shots.find((s) => s.a === b.from && s.subject === b.id);
      if (sh) sh.keys = sh.keys.map((k) => ({ ...k, p: [k.p[0] + off[0], k.p[1], k.p[2] + off[1]], l: [k.l[0] + off[0], k.l[1], k.l[2] + off[1]] }));
    }
    if (b.to - b.from < totalFrames) byId[b.id] = b;
  }
  if (twistLine >= 0) {
    const w = words.find((x) => x.line === twistLine);
    if (w) { flash = Math.max(0, F(w.s) - 2); kicks.push(F(w.s)); }
  }
  // opener may be up to 3.2 s; other shots should stay under 2 s (reported, not forced: the voice decides)
  const long = shots.filter((s, i) => (i + 1 < shots.length ? shots[i + 1].a : totalFrames) - s.a > (i === 0 ? 3.2 : 2.0) * fps).map((s) => s.name);

  // Film-set trick (roblox-in-this-town troubleshooting): archive street furniture and trees that stand between a
  // camera and what it films, so no lamp post or crown of leaves fills the lens.
  const segDist = (px, pz, ax, az, bx, bz) => {
    const vx = bx - ax, vz = bz - az, L = vx * vx + vz * vz || 1;
    const t = Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / L));
    return Math.hypot(px - (ax + t * vx), pz - (az + t * vz));
  };
  const blocks = (x, z, r) => shots.some((sh) => sh.keys.some((k) => segDist(x, z, k.p[0], k.p[2], k.l[0], k.l[2]) < r));
  const archived = [];
  const worldPlan = { ...world.plan,
    lamps: world.plan.lamps.filter(([x, z]) => (blocks(x, z, 2.6) ? (archived.push(`lamp ${x},${z}`), false) : true)),
    trees: world.plan.trees.filter(([x, z]) => (blocks(x, z, 2.6) ? (archived.push(`tree ${x},${z}`), false) : true)),
    benches: world.plan.benches.filter(([x, z]) => (blocks(x, z, 1.8) ? (archived.push(`bench ${x},${z}`), false) : true)) };
  // townspeople standing in a camera line step aside (they are moved, not removed)
  ex.forEach((e) => { if (!e.loop && blocks(e.at[0], e.at[1], 1.3)) { e.at = [e.at[0] * 1.25, e.at[1] - 2]; archived.push('extra moved'); } });
  // ---- creature reveal: the first time the story names a creature, a wide shot frames it, so it is on screen (a creature
  // that is never framed would be invisible to the viewer). The shot is short; the story's shots continue after it.
  const CREATURE_WORD = { 'giant-monster': /^(monster|creature|beast)s?$/i, dragon: /^dragons?$/i, slime: /^slimes?$/i, ghost: /^(ghost|spirit|figure)s?$/i, alien: /^(aliens?|ufo)$/i };
  for (const c of world.creatures || []) {
    const re = CREATURE_WORD[c.kind]; if (!re) continue;
    const wi = words.findIndex((w) => re.test(String(w.w || '').replace(/[^A-Za-z]/g, '')));
    if (wi < 0) continue;
    const a = Math.min(totalFrames - 2, F(words[wi].s) + Math.round(fps * 0.3));
    const h = c.home ?? creatureHome(world.plan, (world.creatures || []).indexOf(c));
    const cz = h[2], cx = h[0], size = c.size || 3;
    const k = { p: [cx * 0.5, Math.max(3.2, size * 0.55), cz + Math.max(12, size * 2.6)], l: [cx, size * 0.5, cz], fov: 46 };
    // the reveal holds for its whole length: shots that would start inside it are dropped (their lines keep playing)
    const end = a + Math.round(fps * 2.2);
    for (let i = shots.length - 1; i >= 0; i--) if (shots[i].a > a && shots[i].a < end) shots.splice(i, 1);
    const idx = shots.findIndex((x, i) => x.a <= a && (i + 1 >= shots.length || shots[i + 1].a > a));
    const reveal = { a, name: 'creature-' + c.kind, why: 'the story names this creature: frame it', subject: c.id, keys: [{ f: a, ...k }, { f: Math.min(totalFrames - 1, end), ...k, p: [k.p[0], k.p[1], k.p[2] - 1.5] }], creep: 0.0015, words: '' };
    if (idx >= 0) shots.splice(idx + 1, 0, reveal); else shots.unshift(reveal);
  }
  // ---- V3: story objects + interactions (what is held / used and when) and the explicit movement plan
  const io = planInteractions({ lines, words, castPlan, hero, F, totalFrames });
  // story creatures: one model per kind, standing in the environment at a fixed place (continuity across scenes)
  const creatureObjects = (world.creatures || []).map((c, i) => ({ id: c.id, kind: 'creature-' + c.kind, color: c.color, carry: 'world', owner: '', home: creatureHome(world.plan, i), appear: null, size: c.size, label: c.label }));
  const crowd = crowdActions({ lines, words, F, totalFrames });
  const motion = motionPlan({ castPlan, extras: ex, beats, interactions: io.interactions, crowd, hero, friend, totalFrames });
  return {
    plan: {
      version: 1, title, fps, totalFrames, width, height,
      world: worldPlan, cast: castPlan, extras: ex, shots, beats, stickers, kicks, flash, quiet, props, looks,
      objects: [...io.objects, ...creatureObjects], interactions: io.interactions, crowd, motion,
      ...(style ? { style } : {}),
    },
    report: {
      shots: shots.length, meanShotSeconds: +(totalFrames / fps / shots.length).toFixed(2), longShots: long,
      stickers: stickers.length, twistLine, totalFrames, seconds: +(totalFrames / fps).toFixed(2),
      archived,
      objects: io.objects.map((o) => `${o.id} (${o.kind}, ${o.color})`), interactions: io.report.understood, missingObjects: io.report.missing,
      crowdActions: crowd.map((c) => `${c.action} ${c.from}-${c.to}`), movement: 'background people stationary; characters move only on planned actions',
      staged: Object.fromEntries(Object.entries(stages).map(([k, v]) => [k, `${v.type}${v.char ? ':' + v.char : ''}${v.props?.length ? ' +' + v.props.join(',') : ''}${v.prop ? ' ->' + v.prop : ''}`])),
    },
  };
}

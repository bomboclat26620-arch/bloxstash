// V3 regression tests: story objects + interactions, and the stationary-by-default movement policy.
//   node --test tests/objects-motion.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { planVideo } from '../local-worker/planner.js';
import { library } from '../local-worker/projects.js';

// a script with every interaction the spec lists; word times are synthetic (0.32 s per word) so the plan is exact
export const LINES = [
  'In this town, nobody ever puts their phone down.',
  'Milo walks into the square and picks up his phone from the table.',
  'He looks at the message on his phone for a long time.',
  '"Who sent this?" Milo asks Nova.',
  'Nova sits at the table and types on her laptop.',
  'Milo drinks from his red cup while five people stand behind him.',
  'He holds a wad of money in his other hand.',
  'Milo opens the door of the town hall.',
  'Then he puts his phone back down on the table.',
  'Everyone runs away from the square.',
  'Nova closes her laptop and looks at Milo.',
  'Would you have read that message? Tell me in the comments.',
];
export function synthWords(lines, per = 0.32) {
  const words = []; let t = 0.2;
  lines.forEach((l, li) => { for (const w of l.split(/\s+/)) { words.push({ w, s: +t.toFixed(2), e: +(t + per - 0.04).toFixed(2), line: li }); t += per; } t += 0.25; });
  return { words, seconds: t + 0.3 };
}
function plan(lines = LINES) {
  const lib = library();
  const cast = ['milo', 'nova'].map((id) => lib.characters.find((c) => c.id === id)).filter(Boolean).map((c, i) => ({ ...c, role: i ? 'friend' : 'hero' }));
  const world = lib.worlds[0];
  const { words, seconds } = synthWords(lines);
  return planVideo({ title: 'V3 test', lines, words, cast, world: { ...world, plan: world.plan }, voiceSeconds: seconds, library: lib.characters, style: { outline: 0, material: 'polished' } }).plan;
}

test('objects the story needs are planned as real objects (one identity each)', () => {
  const p = plan();
  const kinds = p.objects.map((o) => o.kind).sort();
  for (const k of ['phone', 'table', 'laptop', 'cup', 'money', 'door']) assert.ok(kinds.includes(k), `missing ${k}: ${kinds}`);
  assert.equal(p.objects.filter((o) => o.kind === 'phone').length, 1, 'one phone for the whole video, not a new one per line');
  assert.equal(p.objects.filter((o) => o.kind === 'table').length, 1, 'one table');
  assert.equal(p.objects.find((o) => o.kind === 'cup').color, '#c0392b', 'the story said red cup');
});

test('interactions are timed to the words that describe them', () => {
  const p = plan();
  const phone = p.objects.find((o) => o.kind === 'phone');
  const acts = p.interactions.filter((x) => x.obj === phone.id).map((x) => `${x.action}${x.use ? ':' + x.use : ''}`);
  assert.deepEqual(acts.filter((a) => ['pickup', 'use:phone', 'putdown'].includes(a)), ['pickup', 'use:phone', 'putdown'], acts.join(','));
  const pick = p.interactions.find((x) => x.obj === phone.id && x.action === 'pickup');
  const put = p.interactions.find((x) => x.obj === phone.id && x.action === 'putdown');
  assert.ok(pick.from < put.from && pick.to <= pick.from + 26, 'pick up before put down, a short reach');
  assert.ok(put.place && put.place[1] > 2, 'put down ON the table (not the floor)');
  assert.ok(phone.home && phone.home[1] > 2, 'the phone starts on the table it is picked up from');
  assert.ok(p.interactions.some((x) => x.action === 'use' && x.use === 'drink'), 'drinking from the cup');
  assert.ok(p.interactions.some((x) => x.action === 'use' && x.use === 'type' && x.who === 'nova'), 'Nova types on the laptop');
  assert.ok(p.interactions.some((x) => x.action === 'sit' && x.who === 'nova'), 'Nova sits at the table');
  assert.ok(p.interactions.some((x) => x.action === 'open' && x.who === 'milo'), 'Milo opens the door');
  assert.ok(p.interactions.some((x) => x.action === 'hold' && p.objects.find((o) => o.id === x.obj).kind === 'money'), 'Milo holds money');
});

test('background people are stationary unless the story moves the crowd', () => {
  const p = plan();
  assert.ok(p.extras.length >= 5);
  assert.ok(p.extras.every((e) => !e.loop), 'no wandering loops');
  assert.deepEqual((p.looks || []).length, 0, 'no automatic crowd turns');
  assert.equal(p.crowd.length, 1, 'exactly one crowd action: "Everyone runs away"');
  assert.equal(p.crowd[0].action, 'run');
  const quiet = plan(LINES.filter((l) => !/Everyone runs/.test(l)));
  assert.equal(quiet.crowd.length, 0, 'without that line the crowd never moves');
  assert.ok(p.motion.characters.filter((c) => c.id.startsWith('extra-')).every((c) => c.stationaryByDefault));
});

test('characters gesture only on explicit actions', () => {
  const p = plan(['In this town, you can be rich or poor.', 'Why does everyone look at you like that?', 'How could anyone think so?', 'Milo waves at the baker.', 'Tell me what you think in the comments.']);
  const posesOf = (li) => p.beats.filter((b) => b.id === 'milo' && b.from >= 0).map((b) => b.pose);
  const heroPoses = p.beats.filter((b) => b.id === 'milo').map((b) => b.pose || 'idle');
  assert.ok(heroPoses.includes('wave'), 'the explicit "Milo waves" gives a wave');
  assert.ok(!heroPoses.some((x) => ['point', 'armsUp', 'think', 'cheer'].includes(x)), `no gestures from loose words ("you", "rich", "how"): ${heroPoses}`);
  void posesOf;
  const friendTalk = plan(['In this town, nobody talks.', '"Hello Milo," Nova says.', 'Milo stays quiet.', 'What would you do?']);
  assert.ok(!friendTalk.beats.some((b) => b.id === 'nova' && b.pose === 'point'), 'a speaking friend does not point');
});

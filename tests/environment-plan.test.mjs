// Story-based environments: the analyzer, the worlds it builds, and that the planner keeps people on a floating block.
//   node --test tests/environment-plan.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeStory, buildEnvironment, resolveWorld } from '../local-worker/environment-plan.js';
import { planVideo } from '../local-worker/planner.js';
import { DEFAULT_WORLDS, DEFAULT_CHARACTERS } from '../local-worker/library-defaults.js';

const ONE_BLOCK = 'In This World, Everyone Lives on One Block.\nEveryone has a small house with a red door.\nThe boy opens his umbrella because it starts raining.';
const SCHOOL = 'Mia walks into the school. The teacher writes on the blackboard.\nShe takes out her phone and a book.';
const MULTI = 'Leo lives in a small house. He grabs his backpack.\nHe walks to school and sees the teacher.\nAfter class he walks through the town square and shops.\nHe goes back home to the house.';

test('a one-block story gets a floating block, never the city or town', () => {
  const p = analyzeStory(ONE_BLOCK);
  assert.equal(p.dominant, 'one_block');
  assert.ok(p.environments.every((e) => e.type !== 'city' && e.renderer !== 'street'), JSON.stringify(p.environments));
  const w = buildEnvironment(p.environments.find((e) => e.type === 'one_block'));
  assert.equal(w.plan.layout, 'block');
  assert.ok(w.plan.block.width > 0 && w.plan.block.thickness > 0);
  assert.equal(w.plan.buildings.length, 1, 'one house only');
  assert.deepEqual(w.plan.trees, []);
  assert.deepEqual(w.plan.lamps, []);
});

test('a school story gets the school square, with its classroom objects detected', () => {
  const p = analyzeStory(SCHOOL);
  assert.equal(p.dominant, 'school');
  assert.equal(buildEnvironment(p.environments[0]).plan.layout, 'square');
  for (const k of ['phone', 'book']) assert.ok(p.props.includes(k), `prop ${k} missing: ${p.props}`);
});

test('a multi-location story: each distinct place, and the home is reused when the story returns', () => {
  const p = analyzeStory(MULTI);
  assert.deepEqual(p.locations.map((l) => l.type), ['house', 'school', 'town', 'house']);
  assert.equal(p.locations[0].environment, p.locations[3].environment, 'returning home must reuse the same environment');
  assert.equal(p.environments.length, 3);
});

test('a type the renderer cannot draw yet is reported, not hidden', () => {
  const p = analyzeStory('The kingdom has a castle. A dragon sleeps in the dungeon.');
  assert.equal(p.dominant, 'fantasy');
  assert.equal(p.environments[0].fallback, true);
  assert.ok(p.reasons.some((r) => /fantasy/.test(r)));
});

test('"auto" builds the world from the story; a saved world id is kept as it is', () => {
  const lib = { worlds: DEFAULT_WORLDS };
  const auto = resolveWorld({ worldId: 'auto', premise: ONE_BLOCK }, lib, '');
  assert.ok(auto.environmentPlan, 'auto must record its environment plan');
  assert.equal(auto.world.plan.layout, 'block');
  const saved = resolveWorld({ worldId: 'school-square', premise: ONE_BLOCK }, lib, '');
  assert.equal(saved.environmentPlan, null);
  assert.equal(saved.world.id, 'school-square');
});

test('the planner keeps the people on a floating block (at most two, inside the block)', () => {
  const w = buildEnvironment(analyzeStory(ONE_BLOCK).environments.find((e) => e.type === 'one_block'));
  const words = 'In This World Everyone Lives on One Block Everyone has a small house with a red door The boy opens his umbrella because it starts raining'.split(' ')
    .map((t, i) => ({ text: t, start: i * 0.4, end: i * 0.4 + 0.35 }));
  const lines = ['In This World, Everyone Lives on One Block.', 'Everyone has a small house with a red door.', 'The boy opens his umbrella because it starts raining.'];
  const hero = { ...DEFAULT_CHARACTERS[0], role: 'hero' };
  const { plan } = planVideo({ title: 'block', lines, words, cast: [hero], world: w, voiceSeconds: 16, extras: 12, library: DEFAULT_CHARACTERS });
  assert.ok(plan.extras.length <= 2, `extras ${plan.extras.length}`);
  for (const e of plan.extras) assert.ok(Math.abs(e.at[0]) <= 7 && Math.abs(e.at[1]) <= 7, `extra outside the block: ${e.at}`);
  for (const v of w.vignetteSpots) assert.ok(Math.abs(v[0]) <= 7 && Math.abs(v[1]) <= 7, `vignette outside the block: ${v}`);
});

const MONSTER = 'Everyone was walking home when a giant monster appeared behind the school.\nThe monster chased the students down the street.\nThe students ran, and the monster roared at the house.';
test('a story with a monster gets one creature with one ID, larger than the house on the block', () => {
  const p = analyzeStory(MONSTER);
  assert.equal(p.creatures.length, 1);
  assert.equal(p.creatures[0].kind, 'giant-monster');
  assert.equal(p.creatures[0].id, 'creature-giant-monster');
  assert.ok(p.creatures[0].lines.length >= 2, 'the same monster is named in several lines');
  assert.ok(p.creatures[0].size > 6.5, `giant monster ${p.creatures[0].size} must be taller than the house (6.5)`);
});

test('a story without monsters adds no creature', () => {
  assert.deepEqual(analyzeStory(ONE_BLOCK).creatures, []);
  assert.deepEqual(analyzeStory(MULTI).creatures, []);
});

test('the planner places the creature as a story object, at the same ID in every scene', () => {
  const env = buildEnvironment(analyzeStory(MONSTER).environments.find((e) => e.type === 'town') || analyzeStory(MONSTER).environments[0]);
  const world = { ...env, creatures: analyzeStory(MONSTER).creatures };
  const words = MONSTER.replace(/\n/g, ' ').split(/\s+/).map((t, i) => ({ text: t.replace(/[^A-Za-z']/g, ''), start: i * 0.4, end: i * 0.4 + 0.35 })).filter((w) => w.text);
  const lines = MONSTER.split('\n');
  const { plan } = planVideo({ title: 'monster', lines, words, cast: [{ ...DEFAULT_CHARACTERS[0], role: 'hero' }], world, voiceSeconds: 16, extras: 4, library: DEFAULT_CHARACTERS });
  const c = plan.objects.filter((o) => o.kind === 'creature-giant-monster');
  assert.equal(c.length, 1);
  assert.equal(c[0].id, 'creature-giant-monster');
  assert.ok(c[0].home && c[0].home.length === 3, 'creature has a place in the world');
});

test('on the floating block the hero stands outside the house, not inside it', () => {
  const w = buildEnvironment(analyzeStory(ONE_BLOCK).environments.find((e) => e.type === 'one_block'));
  for (const b of w.plan.buildings) {
    const inside = (p) => Math.abs(p[0] - b.x) < b.w / 2 && Math.abs(p[1] - b.z) < b.d / 2;
    assert.equal(inside(w.spots.hero), false, 'hero inside the house');
    assert.equal(inside(w.spots.friend), false, 'friend inside the house');
    for (const v of w.vignetteSpots) assert.equal(inside(v), false, `vignette ${v} inside the house`);
  }
});

test('the planner frames a creature the first time the story names it (a reveal shot, in order)', () => {
  const env = buildEnvironment(analyzeStory(MONSTER).environments.find((e) => e.type === 'town') || analyzeStory(MONSTER).environments[0]);
  const world = { ...env, creatures: analyzeStory(MONSTER).creatures };
  const words = MONSTER.replace(/\n/g, ' ').split(/\s+/).map((t, i) => ({ w: t.replace(/[^A-Za-z']/g, ''), s: i * 0.4, e: i * 0.4 + 0.35, line: 0 })).filter((w) => w.w);
  const lines = MONSTER.split('\n');
  const { plan } = planVideo({ title: 'monster', lines, words, cast: [{ ...DEFAULT_CHARACTERS[0], role: 'hero' }], world, voiceSeconds: 16, extras: 4, library: DEFAULT_CHARACTERS });
  const reveal = plan.shots.filter((s) => s.name === 'creature-giant-monster');
  assert.equal(reveal.length, 1, 'one reveal for the creature');
  assert.ok(reveal[0].keys[0].p.every(Number.isFinite) && reveal[0].keys[0].l.every(Number.isFinite));
  const starts = plan.shots.map((s) => s.a);
  assert.deepEqual(starts, [...starts].sort((x, y) => x - y), 'shots stay in time order');
});

test('a creature reveal holds for its full length (no one-frame shot)', () => {
  const env = buildEnvironment(analyzeStory(MONSTER).environments.find((e) => e.type === 'town') || analyzeStory(MONSTER).environments[0]);
  const world = { ...env, creatures: analyzeStory(MONSTER).creatures };
  const words = MONSTER.replace(/\n/g, ' ').split(/\s+/).map((t, i) => ({ w: t.replace(/[^A-Za-z']/g, ''), s: i * 0.4, e: i * 0.4 + 0.35, line: 0 })).filter((w) => w.w);
  const { plan } = planVideo({ title: 'monster', lines: MONSTER.split('\n'), words, cast: [{ ...DEFAULT_CHARACTERS[0], role: 'hero' }], world, voiceSeconds: 16, extras: 4, library: DEFAULT_CHARACTERS });
  const i = plan.shots.findIndex((s) => s.name === 'creature-giant-monster');
  assert.ok(i >= 0);
  const next = plan.shots[i + 1];
  assert.ok(!next || next.a - plan.shots[i].a >= 50, `reveal lasts ${next ? next.a - plan.shots[i].a : 'to the end'} frames`);
});

// Character roles and identity: role permissions are enforced, background people keep their saved identity.
//   node --test tests/characters.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkCast, ensureBackgrounds, backgroundLook } from '../local-worker/characters.js';

const lib = () => ({ characters: [
  { id: 'milo', name: 'Milo', role: 'hero', look: { skin: '#000' } },
  { id: 'rex', name: 'Rex', role: 'side', look: { skin: '#111' }, eligible: { main: false, side: true, background: true } },
  { id: 'ghost-bg', name: 'Only Background', role: 'side', look: { skin: '#222' }, eligible: { main: false, side: false, background: true } },
] });

test('a background-only character can never be the main or a side character', () => {
  const l = lib();
  assert.deepEqual(checkCast(['milo', 'ghost-bg'], l).length, 1);
  assert.match(checkCast(['ghost-bg', 'milo'], l)[0], /not allowed to be a main character/);
  assert.deepEqual(checkCast(['milo', 'rex'], l), [], 'a side-eligible character may be a side character');
});

test('background people are created once with a permanent ID and keep their look', () => {
  const l = lib();
  const first = ensureBackgrounds(l, 4);
  assert.equal(first.changed, true);
  const again = ensureBackgrounds(l, 4);
  assert.equal(again.changed, false, 'nothing is regenerated on the next video');
  assert.deepEqual(again.list.map((c) => c.id), ['bg-01', 'bg-02', 'bg-03', 'bg-04']);
  assert.deepEqual(again.list[0].look, first.list[0].look);
  assert.ok(first.list.every((c) => c.eligible.main === false && c.eligible.side === false), 'background people are never main or side');
});

test('different background people look different', () => {
  const looks = [1, 2, 3, 4, 5, 6].map((n) => backgroundLook(n));
  const keys = new Set(looks.map((x) => `${x.skin}|${x.shirt}|${x.top}|${x.hairStyle}|${x.head}`));
  assert.equal(keys.size, 6);
});

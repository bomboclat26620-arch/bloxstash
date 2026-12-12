import test from 'node:test';
import assert from 'node:assert/strict';
import { applyEdits, cleanEdits } from '../local-worker/editor.js';

const plan = () => ({
  fps: 30, totalFrames: 300, cast: [{ id: 'hero', role: 'hero', home: [0, 3] }, { id: 'pal', role: 'friend', home: [4, 3] }],
  shots: [{ a: 0, name: '1-mcu', subject: 'hero', keys: [{ f: 0, p: [0, 5, 10], l: [0, 4, 3], fov: 50 }] }, { a: 60, name: '2-ots', subject: 'pal', keys: [{ f: 60, p: [1, 6, 1], l: [4, 4, 3], fov: 48 }] }, { a: 120, name: 'creature-dragon', subject: 'd', keys: [{ f: 120, p: [0, 3, 20], l: [0, 1, 0], fov: 46 }] }],
  beats: [{ id: 'hero', from: 0, to: 60, pose: 'idle', expr: 'smile', walkTo: [1, 1] }], stickers: [{ text: '3', at: 10, dur: 20 }], kicks: [90], flash: 90, quiet: null,
});

test('only known values are kept', () => {
  const e = cleanEdits({ shots: { 1: { camera: 'wide', pose: 'fly', expr: 'shocked' }, abc: { camera: 'mcu' } }, stickers: [{ text: '', at: 1 }, { text: 'HI', at: 99 }], kicks: ['x', 2], flash: '' }, 60);
  assert.deepEqual(e, { shots: { 1: { camera: 'wide', expr: 'shocked' } }, stickers: [{ text: 'HI', at: 60, dur: 0.8, color: '#ffffff' }], kicks: [2], flash: null });
});

test('edits change the copy that is rendered, never the planned original', () => {
  const p = plan(), { plan: out, applied } = applyEdits(p, { shots: { 1: { camera: 'wide', pose: 'cheer' }, 2: { camera: 'drone' } }, kicks: [], flash: null });
  assert.equal(out.shots[0].name, '1-wide'); assert.equal(out.shots[0].keys.length, 2);
  assert.equal(out.beats[0].pose, 'cheer'); assert.equal(out.beats[0].walkTo, undefined);
  assert.equal(out.shots[1].name, '2-ots'); // dialogue framing follows the story
  assert.deepEqual([out.kicks, out.flash], [[], null]);
  assert.equal(p.shots[0].name, '1-mcu'); assert.equal(p.beats[0].pose, 'idle');
  assert.ok(applied.length >= 3);
  assert.equal(applyEdits(p, {}).plan, p);
});

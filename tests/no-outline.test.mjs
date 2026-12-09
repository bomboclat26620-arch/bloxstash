// Regression tests: black outlines can never come back (user rule 2026-12-09).
//   node --test tests/no-outline.test.mjs            (fast checks)
//   BX_RENDER_TEST=1 node --test tests/no-outline.test.mjs   (+ a real render: a plan that ASKS for thick outlines and
//                                                      the toon look must render pixel-identical to a no-outline plan)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TPL = path.join(ROOT, 'video-engine', 'templates', 'bloxstash-town');
const kit = fs.readFileSync(path.join(TPL, 'src', 'bx', 'kit.ts'), 'utf8');
const chars = fs.readFileSync(path.join(TPL, 'src', 'bx', 'chars.ts'), 'utf8');

test('saved styles, project snapshots and requests always come out without outlines', async () => {
  const { cleanStyle, KNOBS } = await import('../local-worker/style.js');
  for (const s of [{}, { outline: 1 }, { outline: 2, material: 'toon' }, { preset: 'nope', outline: '5' }, null, { material: 'toon', shadow: 0.2 }]) {
    const c = cleanStyle(s);
    assert.equal(c.outline, 0, JSON.stringify(s));
    assert.equal(c.material, 'polished', JSON.stringify(s));
  }
  assert.ok(!('outline' in KNOBS) && !('material' in KNOBS), 'no outline / toon control is offered in the Style tab');
});

test('the shared renderer has one locked render configuration with outlines off and shadows on', () => {
  assert.match(kit, /export const RENDER = Object\.freeze\(\{/);
  for (const k of ['characterOutlines', 'toonOutlines', 'edgeDetectionOutlines', 'blackContourMaterials']) assert.match(kit, new RegExp(`${k}: false`));
  assert.match(kit, /naturalShadows: true/);
  assert.match(kit, /outline: 0, material: RENDER\.material \}/, 'setStyle forces outline 0 and the polished material');
  assert.match(kit, /export const ink = \(m: THREE\.Mesh[^)]*\) => m;/, 'the outline hook adds nothing');
  assert.ok(!/BackSide/.test(kit) && !/BackSide/.test(chars), 'no back-face (inverted hull) outline material in kit.ts or chars.ts');
});

test('every project renders with the current shared renderer (no stale outline-drawing copy)', async () => {
  const { syncEngine } = await import('../local-worker/pipeline.js');
  const projects = path.join(ROOT, 'video-engine', 'projects');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-sync-'));
  fs.mkdirSync(path.join(tmp, 'src', 'bx'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'src', 'bx', 'kit.ts'), '// an old copy that drew outlines');
  syncEngine(tmp);
  assert.equal(fs.readFileSync(path.join(tmp, 'src', 'bx', 'kit.ts'), 'utf8'), kit);
  fs.rmSync(tmp, { recursive: true, force: true });
  assert.ok(fs.existsSync(projects));
});

test('a scene that asks for outlines renders exactly like one without them', { skip: !process.env.BX_RENDER_TEST && 'set BX_RENDER_TEST=1 (renders two stills, about 1-2 minutes)' }, () => {
  const src = path.join(ROOT, 'video-engine', 'projects', process.env.BX_RENDER_PROJECT || 'the-gold-friday-online-test');
  const plan0 = JSON.parse(fs.readFileSync(path.join(src, 'src', 'bx', 'plan.json'), 'utf8'));
  const frame = plan0.shots?.[1]?.from ?? 34;
  const out = {};
  for (const [name, style] of [['clean', { ...plan0.style, outline: 0, material: 'polished' }], ['asks-for-outlines', { ...plan0.style, outline: 2, material: 'toon' }]]) {
    const d = fs.mkdtempSync(path.join(ROOT, 'video-engine', `.test-render-${name}-`)); // inside video-engine: node_modules resolve from there
    for (const n of ['src', 'stills.mjs', 'tsconfig.json']) fs.cpSync(path.join(TPL, n), path.join(d, n), { recursive: true });
    fs.writeFileSync(path.join(d, 'src', 'bx', 'plan.json'), JSON.stringify({ ...plan0, style }));
    const r = spawnSync(process.execPath, ['stills.mjs', 'out/s_', String(frame), '0.5', 'angle'], { cwd: d, encoding: 'utf8', timeout: 600000 });
    assert.equal(r.status, 0, r.stderr?.slice(-400));
    out[name] = fs.readFileSync(path.join(d, 'out', `s_${String(frame).padStart(4, '0')}.jpg`));
    fs.rmSync(d, { recursive: true, force: true });
  }
  assert.ok(out.clean.equals(out['asks-for-outlines']), 'the outline request changed the rendered pixels');
});

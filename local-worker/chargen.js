// "Create Character from Image": an uploaded picture -> the appearance of a REAL 3D character built by the same
// CharacterFactory (chars.ts: jointed, rigged for every existing pose and expression) that renders the videos.
// Understanding the image: a vision model when the user connected one that can see images (OpenAI, Gemini,
// Anthropic, or a Groq vision model), otherwise the procedural pixel measurement in py/char_from_image.py.
// The picture is never put on a flat plane: it only drives the avatar's parameters; every value stays editable.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { ENGINE, ROOT, readJSON, writeJSON, httpErr, now, str, library, saveLibrary } from './projects.js';
import { PY } from './pipeline.js';
import { getSecret, publicProviders } from './secrets.js';
import { TEXT_PROVIDERS, listModels } from './ai-providers.js';
import * as anth from './anthropic-provider.js';

const DIR = path.join(ENGINE, 'char-images');
fs.mkdirSync(DIR, { recursive: true });
const SCRIPT = path.join(ROOT, 'local-worker', 'py', 'char_from_image.py');
const ID = /^img-[a-f0-9]{16}$/;
const OPTIONS = {
  top: ['tshirt', 'shirt', 'hoodie', 'jacket', 'suit', 'sweater', 'dress', 'uniform', 'armor'], bottom: ['pants', 'jeans', 'shorts', 'skirt'],
  pattern: ['none', 'stripes', 'plaid', 'floral', 'knit'], hairStyle: ['short', 'swept', 'spiky', 'messy', 'curly', 'afro', 'long', 'straight', 'bob', 'pony', 'bun', 'bald'],
  head: ['classic', 'wide', 'tall', 'stylized', 'creature'], build: ['classic', 'slim', 'broad'],
  expression: ['smile', 'neutral', 'happy', 'sad', 'angry', 'scared', 'surprised', 'confused', 'laughing', 'crying', 'evil', 'suspicious', 'excited'],
};
const HEX = /^#[0-9a-f]{6}$/i;

function sniff(buf) {
  if (buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: '.png' };
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: '.jpg' };
  if (buf.length > 12 && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return { mime: 'image/webp', ext: '.webp' };
  return null;
}
function run(args) {
  return new Promise((resolve, reject) => {
    const c = spawn(PY, ['-I', SCRIPT, ...args], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    let out = '', err = ''; const t = setTimeout(() => { c.kill(); reject(new Error('image analysis timed out')); }, 120000);
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
    c.on('close', (code) => { clearTimeout(t); code === 0 ? resolve(out) : reject(httpErr(422, (err || out).trim().split('\n').pop().slice(0, 300))); });
  });
}

/** which connected provider can look at an image (connected = saved key); Groq only with a vision model on the key */
async function visionRoute() {
  const P = publicProviders().providers;
  for (const id of ['anthropic', 'openai', 'gemini']) if (P[id]?.saved) return { id, model: id === 'openai' ? 'gpt-4o-mini' : id === 'gemini' ? (P.gemini.model || TEXT_PROVIDERS.gemini.model) : (P.anthropic.model || anth.ANTHROPIC.model) };
  if (P.groq?.saved) {
    try { const m = (await listModels('groq')).find((x) => /llama-4|vision|scout|maverick/i.test(x.id)); if (m) return { id: 'groq', model: m.id }; } catch { /* no list: no vision */ }
  }
  return null;
}
const SYSTEM = 'You convert a character picture into parameters for a blocky Roblox-style 3D avatar builder. Describe only what is visible; when something is hidden or unclear, choose the closest simple option. Reply with one JSON object only.';
const PROMPT = `Return JSON with exactly these keys:
{"skin":"#rrggbb","hair":"#rrggbb","shirt":"#rrggbb","pants":"#rrggbb","shoes":"#rrggbb","accent":"#rrggbb or null",
 "top":one of ${JSON.stringify(OPTIONS.top)},"bottom":one of ${JSON.stringify(OPTIONS.bottom)},"pattern":one of ${JSON.stringify(OPTIONS.pattern)},
 "hairStyle":one of ${JSON.stringify(OPTIONS.hairStyle)},"head":one of ${JSON.stringify(OPTIONS.head)},"build":one of ${JSON.stringify(OPTIONS.build)},
 "expression":one of ${JSON.stringify(OPTIONS.expression)},"jacket":"#rrggbb or null","tie":"#rrggbb or null","cap":"#rrggbb or null","glasses":true/false,
 "backpack":"#rrggbb or null","headphones":"#rrggbb or null","boots":true/false,"proportions":"short note","colors":["#rrggbb", "..."],"notes":"what you could not see"}`;
async function askVision(route, mime, b64) {
  let text;
  if (route.id === 'anthropic') text = (await anth.vision(getSecret('anthropic'), { system: SYSTEM, prompt: PROMPT, mime, b64, model: route.model })).text;
  else if (route.id === 'gemini') {
    const r = await fetch(`${TEXT_PROVIDERS.gemini.base}/models/${encodeURIComponent(route.model)}:generateContent`, { method: 'POST', headers: { 'x-goog-api-key': getSecret('gemini'), 'Content-Type': 'application/json' }, body: JSON.stringify({ systemInstruction: { parts: [{ text: SYSTEM }] }, contents: [{ role: 'user', parts: [{ inline_data: { mime_type: mime, data: b64 } }, { text: PROMPT }] }], generationConfig: { temperature: 0.2, responseMimeType: 'application/json' } }), signal: AbortSignal.timeout(90000) });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`Gemini ${r.status}: ${String(j.error?.message || '').slice(0, 160)}`);
    text = j.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
  } else {
    const base = route.id === 'openai' ? (publicProviders().providers.openai?.base || TEXT_PROVIDERS.openai.base) : (publicProviders().providers.groq?.base || TEXT_PROVIDERS.groq.base);
    const r = await fetch(`${base}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${getSecret(route.id)}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: route.model, temperature: 0.2, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } }] }] }), signal: AbortSignal.timeout(90000) });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${route.id} ${r.status}: ${String(j.error?.message || '').slice(0, 160)}`);
    text = j.choices?.[0]?.message?.content || '';
  }
  const j = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  return j;
}
/** vision answer -> a valid Look (every field checked against the builder's options; unknown values dropped) */
function lookFromVision(v) {
  const L = { archetype: 'story', styleVersion: 1, hat: '#888888' };
  for (const k of ['skin', 'hair', 'shirt', 'pants', 'shoes']) L[k] = HEX.test(v[k]) ? v[k].toLowerCase() : { skin: '#e8b48f', hair: '#3b2a20', shirt: '#3f8fd2', pants: '#2f3a56', shoes: '#2b2b33' }[k];
  for (const k of ['top', 'bottom', 'pattern', 'hairStyle', 'head', 'build']) L[k] = OPTIONS[k].includes(v[k]) ? v[k] : { top: 'tshirt', bottom: 'pants', pattern: 'none', hairStyle: 'short', head: 'classic', build: 'classic' }[k];
  for (const k of ['accent', 'jacket', 'tie', 'cap', 'backpack', 'headphones']) if (HEX.test(v[k] || '')) L[k] = v[k].toLowerCase();
  if (v.glasses === true) L.glasses = true;
  if (v.boots === true) L.boots = true;
  return { look: L, expression: OPTIONS.expression.includes(v.expression) ? v.expression : 'smile' };
}

export async function analyzeImage(buf, { mode = 'auto' } = {}) {
  if (!buf?.length) throw httpErr(400, 'No image received.');
  const kind = sniff(buf);
  if (!kind) throw httpErr(415, 'Upload a PNG, JPG/JPEG or WebP image.');
  const id = 'img-' + crypto.randomBytes(8).toString('hex');
  const file = path.join(DIR, id + kind.ext);
  fs.writeFileSync(file, buf);
  const steps = [{ step: 'upload', ok: true, detail: `${kind.mime}, ${(buf.length / 1024).toFixed(0)} KB` }];
  // procedural measurement always runs: it is also the cross-check and the fallback
  const outJ = path.join(DIR, id + '.json'), dbg = path.join(DIR, id + '-bands.png');
  let proc = null, procError = null;
  try { await run([file, outJ, dbg]); proc = readJSON(outJ, null); } catch (e) { procError = e.message; }
  steps.push({ step: 'analyze', ok: !!proc, detail: proc ? `character found in ${proc.bbox[2]}x${proc.bbox[3]} px of ${proc.image[0]}x${proc.image[1]}` : procError });
  let result = null, route = null, visionError = null;
  if (mode !== 'procedural') {
    route = await visionRoute();
    if (route) {
      try { const v = await askVision(route, kind.mime === 'image/webp' && route.id === 'groq' ? 'image/webp' : kind.mime, buf.toString('base64')); const lv = lookFromVision(v); result = { look: lv.look, expression: lv.expression, method: `vision: ${route.id} (${route.model})`, notes: [v.notes, v.proportions].filter(Boolean).map(String), colors: (v.colors || []).filter((c) => HEX.test(c)).slice(0, 8) }; }
      catch (e) { visionError = e.message; }
    }
  }
  if (!result && proc) result = { look: proc.look, expression: 'smile', method: route ? `procedural (vision ${route.id} failed: ${visionError})` : 'procedural (no vision-capable AI provider connected)', measured: proc.measured, notInferred: proc.notInferred, notes: proc.notes, colors: [...new Set(Object.values(proc.measured).map((m) => m.value).filter((x) => HEX.test(x)))] };
  if (!result) { fs.rmSync(file, { force: true }); throw httpErr(422, `Could not read a character from this image: ${procError}`); }
  steps.push({ step: 'extract', ok: true, detail: result.method });
  const rec = { id, file: path.basename(file), mime: kind.mime, at: now(), ...result, procedural: proc ? { measured: proc.measured, bbox: proc.bbox, bands: proc.bands } : null, steps };
  writeJSON(path.join(DIR, id + '.result.json'), rec);
  return { ...rec, image: `/api/chargen/image/${id}`, bandsImage: proc ? `/api/chargen/image/${id}?bands=1` : null };
}
export function imagePath(id, bands = false) {
  if (!ID.test(id)) throw httpErr(400, 'bad image id');
  const f = bands ? path.join(DIR, id + '-bands.png') : fs.readdirSync(DIR).map((n) => path.join(DIR, n)).find((p) => new RegExp(`^${id}\\.(png|jpg|webp)$`).test(path.basename(p)));
  if (!f || !fs.existsSync(f)) throw httpErr(404, 'image not found');
  return f;
}
/** save the generated (and possibly edited) character into the shared library: Video Maker, Create and stories see it */
export function saveCharacter(b = {}) {
  if (!ID.test(b.imageId || '')) throw httpErr(400, 'bad image id');
  const rec = readJSON(path.join(DIR, b.imageId + '.result.json'), null);
  if (!rec) throw httpErr(404, 'Analyze the image first.');
  const look = b.look && typeof b.look === 'object' ? b.look : rec.look;
  const lib = library();
  const id = 'char-' + Date.now().toString(36);
  const ch = { id, name: str(b.name, 60) || 'Image character', role: ['hero', 'friend', 'side'].includes(b.role) ? b.role : 'side', personality: str(b.personality, 200), voice: 'am_puck', look: { ...look, archetype: look.archetype || 'story', styleVersion: 1 },
    fromImage: { imageId: rec.id, file: rec.file, method: rec.method, analyzedAt: rec.at, savedAt: now(), expression: str(b.expression || rec.expression, 20), edited: JSON.stringify(look) !== JSON.stringify(rec.look) } };
  saveLibrary({ characters: [...lib.characters, ch] });
  return { character: ch, library: library() };
}

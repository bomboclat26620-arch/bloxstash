// Server-side store for Connect AI credentials (moved out of browser localStorage, 2026-12-08).
// AES-256-GCM at rest in video-engine/secrets.json. Key: APP_ENCRYPTION_KEY from .env.local when set, otherwise a
// random key generated once in video-engine/.secrets-key (both files are git-ignored). Keys never leave the worker:
// the API only reports "saved, ends in 1234" and test results.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ENGINE, readJSON, writeJSON, now } from './projects.js';

const FILE = path.join(ENGINE, 'secrets.json');
const KEYFILE = path.join(ENGINE, '.secrets-key');
let envKeyFn = () => '';
export const useEnvReader = (fn) => { envKeyFn = fn; };

function masterKey() {
  const env = envKeyFn('APP_ENCRYPTION_KEY');
  if (env) return { key: crypto.createHash('sha256').update(env).digest(), source: 'APP_ENCRYPTION_KEY' };
  if (!fs.existsSync(KEYFILE)) fs.writeFileSync(KEYFILE, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return { key: crypto.createHash('sha256').update(fs.readFileSync(KEYFILE, 'utf8').trim()).digest(), source: 'video-engine/.secrets-key' };
}
const enc = (text) => {
  const { key } = masterKey();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
};
const dec = (o) => {
  const { key } = masterKey();
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(o.iv, 'base64'));
  d.setAuthTag(Buffer.from(o.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(o.data, 'base64')), d.final()]).toString('utf8');
};

const all = () => readJSON(FILE, { providers: {} });
const K = (provider, ns) => (ns ? `${ns}:${provider}` : provider);
export function setSecret(provider0, value, extra = {}, ns = null) {
  const provider = K(provider0, ns);
  const s = all();
  const v = String(value || '').trim();
  s.providers[provider] = { ...(s.providers[provider] || {}), ...extra, secret: enc(v), last4: v.slice(-4), savedAt: now(), status: { state: 'untested', at: now() } };
  writeJSON(FILE, s);
}
export function updateMeta(provider0, extra, ns = null) {
  const provider = K(provider0, ns);
  const s = all();
  if (!s.providers[provider]) s.providers[provider] = {};
  Object.assign(s.providers[provider], extra);
  writeJSON(FILE, s);
}
export function getSecret(provider0, ns = null) {
  const s = all();
  let p = s.providers[K(provider0, ns)];
  if (!p?.secret && ns) p = Object.entries(s.providers).find(([k, v]) => k.endsWith(`:${provider0}`) && v.shared && v.secret)?.[1]; // the owner's shared provider
  if (!p?.secret) return '';
  try { return dec(p.secret); } catch { return ''; } // wrong master key: treated as missing, never as a crash
}
export function deleteSecret(provider0, ns = null) {
  const s = all();
  delete s.providers[K(provider0, ns)];
  writeJSON(FILE, s);
}
/** what the browser may see: never the secret */
export function publicProviders(ns = null) {
  const s = all();
  const out = {};
  for (const [key, p] of Object.entries(s.providers)) {
    const [owner, id] = key.includes(':') ? key.split(':') : [null, key];
    if (owner === ns) out[id] = { saved: !!p.secret, last4: p.last4 || null, savedAt: p.savedAt || null, model: p.model || null, base: p.base || null, status: p.status || null, shared: !!p.shared, usage: p.usage || null, dailyLimit: p.dailyLimit ?? null, isDefault: !!p.isDefault };
  }
  if (ns) for (const [key, p] of Object.entries(s.providers)) {
    const [owner, id] = key.split(':');
    if (owner !== ns && id !== 'gateway' && p.shared && p.secret && !out[id]) out[id] = { saved: true, last4: null, model: p.model || null, base: p.base || null, status: p.status || null, sharedByOwner: true };
  }
  return { providers: out, encryption: masterKey().source };
}

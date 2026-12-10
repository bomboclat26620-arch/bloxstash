// The PC app's third-party inference gateway: storage only (the requests are in gateway-core.js, shared with the website).
// The API key and secret header values use the existing encrypted store (secrets.js, AES-256-GCM with
// video-engine/.secrets-key). The browser only ever gets "saved" and the last 4 characters.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { getSecret, setSecret, deleteSecret, updateMeta, publicProviders } from './secrets.js';
import { ENGINE } from './projects.js';
import { PROTOCOLS, AUTH_SCHEMES, DEFAULTS, validateSettings, gatewayCall, gatewayModels, gatewayTest, gwError } from './gateway-core.js';

const SECRETS_FILE = path.join(ENGINE, 'secrets.json');
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];
const PC_DEFAULTS = { ...DEFAULTS, mode: 'local', base: 'http://127.0.0.1:31415' };
const entry = (ns) => { try { return JSON.parse(readFileSync(SECRETS_FILE, 'utf8')).providers?.[ns ? `${ns}:gateway` : 'gateway'] || {}; } catch { return {}; } };
const settings = (ns) => ({ ...PC_DEFAULTS, ...(entry(ns).gateway || {}) });
const hdrKey = (name) => `gateway-header-${name.toLowerCase()}`;
const secretHeaders = (cfg, ns) => Object.fromEntries((cfg.headers || []).filter((h) => h.secret).map((h) => [h.name.toLowerCase(), getSecret(hdrKey(h.name), ns)]));

/** the saved settings as the browser may see them (never the key or a secret header value) */
export function gatewayConfig(ns = null) {
  const p = publicProviders(ns).providers.gateway || {};
  const c = settings(ns);
  return {
    saved: !!p.saved, keyLast4: p.last4 || null, savedAt: p.savedAt || null, mode: c.mode, base: c.base, path: c.path, modelsPath: c.modelsPath, protocol: c.protocol,
    authScheme: c.authScheme, customHeader: c.customHeader, model: c.model, maxTokens: c.maxTokens, temperature: c.temperature, stream: !!c.stream, anthropicVersion: c.anthropicVersion,
    headers: (c.headers || []).map((h) => ({ name: h.name, secret: !!h.secret, value: h.secret ? null : h.value, saved: h.secret ? !!getSecret(hdrKey(h.name), ns) : true })),
    status: p.status || null, lastConnected: entry(ns).lastConnected || null, usage: p.usage || null, isDefault: !!entry(ns).isDefault,
    protocols: PROTOCOLS, authSchemes: AUTH_SCHEMES, encryption: publicProviders(ns).encryption,
  };
}

export function saveGateway(b, ns = null) {
  const current = settings(ns);
  const mode = b.mode || current.mode;
  if (!['local', 'hosted'].includes(mode)) throw gwError('invalid', 'Mode must be local or hosted.', { code: 400 });
  const next = { ...validateSettings(b, current), mode };
  const u = new URL(next.base);
  const local = LOCAL_HOSTS.includes(u.hostname);
  if (mode === 'local' && !local) throw gwError('invalid_endpoint', 'Local mode is for a gateway on this computer (127.0.0.1 or localhost). Choose Hosted for any other address.', { code: 400 });
  if (mode === 'hosted' && !local && u.protocol !== 'https:') throw gwError('invalid_endpoint', 'A hosted gateway must use https:// (encrypted connection).', { code: 400 });
  if (typeof b.key === 'string' && b.key.trim()) {
    if (b.key.trim().length > 600 || /[\r\n]/.test(b.key)) throw gwError('invalid', 'The gateway API key is not valid text.', { code: 400 });
    setSecret('gateway', b.key.trim(), {}, ns);
  }
  // secret header values go to the encrypted store; the settings keep only their names
  const typed = new Map((Array.isArray(b.headers) ? b.headers : []).filter((h) => h.secret && h.value).map((h) => [String(h.name).trim().toLowerCase(), h.value]));
  for (const [name, value] of typed) setSecret(hdrKey(name), value, {}, ns);
  const keep = new Set((next.headers || []).filter((h) => h.secret).map((h) => h.name.toLowerCase()));
  for (const old of (current.headers || []).filter((h) => h.secret)) if (!keep.has(old.name.toLowerCase())) deleteSecret(hdrKey(old.name), ns);
  next.headers = (next.headers || []).map((h) => ({ name: h.name, secret: h.secret, ...(h.secret ? {} : { value: h.value }) }));
  // changed settings are untested again: "Connected" must come from a request made with them
  const changed = JSON.stringify(next) !== JSON.stringify(current) || !!b.key || typed.size > 0;
  updateMeta('gateway', { gateway: next, model: next.model || null, base: next.base, ...(changed ? { status: { state: 'untested' } } : {}) }, ns);
  return gatewayConfig(ns);
}

/** Delete Key: the key and secret header values go; the other settings stay */
export function deleteGatewayKey(ns = null) {
  const c = settings(ns);
  for (const h of (c.headers || []).filter((x) => x.secret)) deleteSecret(hdrKey(h.name), ns);
  updateMeta('gateway', { secret: null, last4: null, savedAt: null, status: null, isDefault: false }, ns);
  return gatewayConfig(ns);
}
export function removeGateway(ns = null) { deleteGatewayKey(ns); deleteSecret('gateway', ns); return gatewayConfig(ns); }

export async function gatewayChat({ system, user, model, maxTokens, timeoutMs, signal, ns = null, onDelta }) {
  const c = settings(ns);
  return gatewayCall(c, getSecret('gateway', ns), secretHeaders(c, ns), { system, user, model, maxTokens: maxTokens ? Math.min(maxTokens, c.maxTokens) : c.maxTokens, timeoutMs, signal, onDelta });
}
export async function testGateway(ns = null, model = null) {
  const c = settings(ns);
  let result;
  try { result = await gatewayTest(c, getSecret('gateway', ns), secretHeaders(c, ns), { model: model || undefined }); }
  catch (e) { result = { state: 'failed', kind: e.kind || 'configuration', detail: e.message, at: new Date().toISOString() }; }
  updateMeta('gateway', { status: result, ...(result.state === 'connected' ? { lastConnected: result.at } : {}) }, ns);
  return result;
}
export async function listGatewayModels(ns = null) {
  const c = settings(ns);
  return (await gatewayModels(c, getSecret('gateway', ns), secretHeaders(c, ns))).map((m) => ({ ...m, chat: true }));
}

// Third-party inference gateway (Connect AI provider "gateway"). The gateway is any server that accepts one of the
// documented request formats below. BloxStash never guesses a format: the user picks the protocol, and each protocol is
// implemented from its published request/response shape.
//
// Secrets: the gateway API key and any secret header values are stored with the existing encrypted store
// (secrets.js, AES-256-GCM with video-engine/.secrets-key). They never leave the worker: the browser gets "saved" and a
// masked tail only. Non-secret settings (URL, path, protocol, model, header names) are plain config in the same file.
//
// Connected is reported only after a real text request succeeded (testGateway), never because a port answered.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { getSecret, setSecret, deleteSecret, updateMeta, publicProviders } from './secrets.js';
import { now, ENGINE } from './projects.js';

export const PROTOCOLS = {
  'anthropic-messages': { name: 'Anthropic Messages API', path: '/v1/messages', modelsPath: '/v1/models', note: 'POST /v1/messages with x-api-key and anthropic-version. Used by Claude-compatible gateways.' },
  'openai-chat': { name: 'OpenAI Chat Completions API', path: '/v1/chat/completions', modelsPath: '/v1/models', note: 'POST /v1/chat/completions. Used by OpenAI-compatible gateways.' },
};
export const AUTH_SCHEMES = {
  'x-api-key': 'x-api-key header (default for this gateway)',
  bearer: 'Authorization: Bearer header',
  custom: 'a custom header you name (below)',
};
const DEFAULTS = { mode: 'local', base: 'http://127.0.0.1:31415', path: '', protocol: 'anthropic-messages', authScheme: 'x-api-key', customHeader: '', model: '', maxTokens: 4096, headers: [] };
// headers the gateway settings may never set (they would change how the request is routed or authenticated)
const BLOCKED = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'upgrade', 'te', 'trailer', 'proxy-authorization', 'cookie', 'set-cookie', 'expect']);
const NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
// code 400 = the browser's request was wrong (the route answers 400 with the reason); kind says what went wrong
const err = (kind, message, extra = {}) => Object.assign(new Error(message), { kind, code: 400, ...extra });
const scrub = (t) => String(t || '').replace(/\b(sk|gsk|AIza|xi|r8|key|IGAA|clt)[-_A-Za-z0-9*.:]{6,}/g, '[hidden]').replace(/[\r\n]+/g, ' ').slice(0, 300);
const hdrKey = (name) => `gateway-header-${name.toLowerCase()}`;

/** the saved settings, as the browser may see them (never the key or a secret header value) */
export function gatewayConfig(ns = null) {
  const p = publicProviders(ns).providers.gateway || {};
  const meta = readMeta(ns);
  return {
    saved: !!p.saved, keyLast4: p.last4 || null, savedAt: p.savedAt || null,
    mode: meta.mode || DEFAULTS.mode, base: meta.base || DEFAULTS.base, path: meta.path || '', protocol: meta.protocol || DEFAULTS.protocol,
    authScheme: meta.authScheme || DEFAULTS.authScheme, customHeader: meta.customHeader || '', model: meta.model || p.model || '', maxTokens: meta.maxTokens || DEFAULTS.maxTokens,
    headers: (meta.headers || []).map((h) => ({ name: h.name, secret: !!h.secret, value: h.secret ? null : h.value, saved: h.secret ? hasSecretHeader(h.name, ns) : true })),
    status: p.status || null, usage: p.usage || null, protocols: Object.fromEntries(Object.entries(PROTOCOLS).map(([k, v]) => [k, { name: v.name, note: v.note }])), authSchemes: AUTH_SCHEMES,
    hosted: meta.mode === 'hosted', encryption: publicProviders(ns).encryption,
  };
}
// the config lives under the provider entry, next to the encrypted key (publicProviders exposes only selected fields)
const SECRETS_FILE = path.join(ENGINE, 'secrets.json');
function readMeta(ns = null) {
  try { const s = JSON.parse(readFileSync(SECRETS_FILE, 'utf8')); return s.providers?.[ns ? `${ns}:gateway` : 'gateway']?.gateway || {}; } catch { return {}; }
}
function hasSecretHeader(name, ns = null) { return !!getSecret(hdrKey(name), ns); }

/** validates and normalises a settings change (throws a clear error; nothing is saved then) */
export function validateSettings(b, current) {
  const out = { ...current };
  if ('mode' in b) { if (!['local', 'hosted'].includes(b.mode)) throw err('invalid', 'Mode must be local or hosted.'); out.mode = b.mode; }
  if ('base' in b) {
    let u; try { u = new URL(String(b.base).trim()); } catch { throw err('invalid_endpoint', 'The gateway base URL is not a valid address (example: http://127.0.0.1:31415).'); }
    if (!['http:', 'https:'].includes(u.protocol)) throw err('invalid_endpoint', 'The gateway URL must start with http:// or https://.');
    if (u.username || u.password) throw err('invalid_endpoint', 'Do not put a password in the URL: use the gateway API key field.');
    const local = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname);
    if (out.mode === 'hosted' && !local && u.protocol !== 'https:') throw err('invalid_endpoint', 'A hosted gateway must use https:// (encrypted connection).');
    if (out.mode === 'local' && !local) throw err('invalid_endpoint', 'Local mode is for a gateway on this computer (127.0.0.1 or localhost). Choose Hosted for any other address.');
    out.base = u.origin;
  }
  if ('path' in b) { const p = String(b.path || '').trim(); if (p && !/^\/[\w\-./]*$/.test(p)) throw err('invalid_endpoint', 'The API path must start with / and contain only letters, digits, - _ . /.'); out.path = p; }
  if ('protocol' in b) { if (!PROTOCOLS[b.protocol]) throw err('unsupported_protocol', `Protocol "${b.protocol}" is not implemented. Choose Anthropic Messages or OpenAI Chat Completions.`); out.protocol = b.protocol; }
  if ('authScheme' in b) { if (!AUTH_SCHEMES[b.authScheme]) throw err('invalid', 'Choose x-api-key, Authorization: Bearer or Custom header.'); out.authScheme = b.authScheme; }
  if ('customHeader' in b) { const h = String(b.customHeader || '').trim(); if (h && (!NAME.test(h) || BLOCKED.has(h.toLowerCase()))) throw err('invalid_header', `Header name "${h}" is not allowed.`); out.customHeader = h; }
  if (out.authScheme === 'custom' && !out.customHeader) throw err('invalid_header', 'Custom header scheme needs a header name.');
  if ('model' in b) { const m = String(b.model || '').trim(); if (m.length > 120 || /[\r\n]/.test(m)) throw err('invalid', 'Model name is not valid.'); out.model = m; }
  if ('maxTokens' in b) { const n = Math.round(Number(b.maxTokens)); if (!(n >= 16 && n <= 64000)) throw err('invalid', 'Maximum output tokens must be between 16 and 64000.'); out.maxTokens = n; }
  if ('headers' in b) {
    if (!Array.isArray(b.headers) || b.headers.length > 20) throw err('invalid_header', 'Up to 20 additional headers.');
    out.headers = b.headers.map((h) => {
      const name = String(h?.name || '').trim();
      if (!NAME.test(name) || BLOCKED.has(name.toLowerCase())) throw err('invalid_header', `Header name "${name}" is not allowed.`);
      if (name.toLowerCase() === 'x-api-key' || name.toLowerCase() === 'authorization') throw err('invalid_header', 'Use the authentication scheme above for x-api-key and Authorization; do not add them as extra headers.');
      const secret = !!h.secret;
      const value = secret ? null : String(h.value ?? '');
      if (!secret && (/[\r\n\0]/.test(value) || value.length > 500)) throw err('invalid_header', `Value of header "${name}" is not allowed.`);
      return { name, secret, value, typedSecret: secret && typeof h.value === 'string' && h.value.length > 0 ? h.value : undefined };
    });
  }
  return out;
}

/** saves the settings and the secrets (key, secret header values); returns the public view */
export function saveGateway(b, ns = null) {
  const current = { ...DEFAULTS, ...readMeta(ns) };
  const next = validateSettings(b, current);
  if (typeof b.key === 'string' && b.key.trim()) {
    if (b.key.trim().length > 600 || /[\r\n]/.test(b.key)) throw err('invalid', 'The gateway API key is not valid text.');
    setSecret('gateway', b.key.trim(), {}, ns);
  }
  for (const h of next.headers || []) if (h.typedSecret) setSecret(hdrKey(h.name), h.typedSecret, {}, ns);
  // secret headers removed from the list lose their stored value
  const keep = new Set((next.headers || []).filter((h) => h.secret).map((h) => hdrKey(h.name)));
  for (const old of (current.headers || []).filter((h) => h.secret)) if (!keep.has(hdrKey(old.name))) deleteSecret(hdrKey(old.name), ns);
  const meta = { ...next, headers: (next.headers || []).map(({ name, secret, value }) => ({ name, secret, ...(secret ? {} : { value }) })) };
  delete meta.typedSecret;
  updateMeta('gateway', { gateway: meta, model: next.model || undefined, base: next.base }, ns);
  return gatewayConfig(ns);
}

/** the headers a request really sends, built from saved settings and the stored secrets */
function requestHeaders(cfg, key, ns) {
  const h = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (cfg.protocol === 'anthropic-messages') h['anthropic-version'] = '2023-06-01';
  if (cfg.authScheme === 'x-api-key') h['x-api-key'] = key;
  else if (cfg.authScheme === 'bearer') h.Authorization = `Bearer ${key}`;
  else if (cfg.authScheme === 'custom') h[cfg.customHeader] = key;
  for (const x of cfg.headers || []) {
    const v = x.secret ? getSecret(hdrKey(x.name), ns) : x.value;
    if (x.secret && !v) throw err('invalid_header', `Secret header "${x.name}" has no saved value. Enter it again and save.`);
    h[x.name] = v;
  }
  return h;
}

/** one request to the gateway: returns { text, model, usage, ms }; every failure is classified */
export async function gatewayChat({ system = '', user, model, maxTokens, timeoutMs = 120000, signal, ns = null, base = null }) {
  const cfg = { ...DEFAULTS, ...readMeta(ns) };
  const key = getSecret('gateway', ns);
  if (!key && cfg.authScheme !== 'none') throw err('not_configured', 'No gateway API key is saved. Enter it in Connect AI > Third-party gateway and press Save.');
  const proto = PROTOCOLS[cfg.protocol];
  if (!proto) throw err('unsupported_protocol', `Protocol "${cfg.protocol}" is not implemented.`);
  const url = `${base || cfg.base}${cfg.path || proto.path}`;
  const m = model || cfg.model;
  if (!m) throw err('model_unavailable', 'No model is set for the gateway. Choose one in Connect AI (Refresh models) or type its name.');
  let body;
  if (cfg.protocol === 'anthropic-messages') body = { model: m, max_tokens: maxTokens || cfg.maxTokens, ...(system ? { system } : {}), messages: [{ role: 'user', content: user }] };
  else body = { model: m, max_tokens: maxTokens || cfg.maxTokens, messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: user }] };
  const headers = requestHeaders(cfg, key, ns);
  const t0 = Date.now();
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    if (e.name === 'TimeoutError' || e.name === 'AbortError') throw err('timeout', `The gateway did not answer within ${Math.round(timeoutMs / 1000)} s.`);
    const code = e.cause?.code || e.code || '';
    if (/ECONNREFUSED/.test(code) || /ECONNREFUSED/.test(e.message)) throw err('unreachable', `Gateway Offline: nothing is listening at ${cfg.base} (ECONNREFUSED). For a gateway on this computer, start it first. Remote BloxStash servers cannot reach 127.0.0.1 on your PC.`);
    throw err('unreachable', `Gateway Unreachable: ${code || 'network error'} at ${cfg.base}.`);
  }
  const text = await res.text();
  let j = null; try { j = JSON.parse(text); } catch { /* checked below */ }
  if (!res.ok) {
    const msg = scrub(j?.error?.message || j?.message || text || res.statusText);
    if (res.status === 401 || res.status === 403) throw err(res.status === 401 ? 'auth' : 'forbidden', `Authentication Failed (HTTP ${res.status}): ${msg}`, { status: res.status });
    if (res.status === 404) throw err('model_unavailable', `Model Unavailable or endpoint not found (HTTP 404): ${msg}. Check the model name and the API path.`, { status: 404 });
    if (res.status === 400 || res.status === 422) throw err('invalid_request', `The gateway rejected the request (HTTP ${res.status}): ${msg}`, { status: res.status });
    if (res.status === 429) throw err('rate_limit', `Rate limit exceeded at the gateway (HTTP 429): ${msg}`, { status: 429 });
    throw err('provider_error', `Gateway error (HTTP ${res.status}): ${msg}`, { status: res.status });
  }
  if (!j) throw err('invalid_response', 'The gateway answered, but not with JSON. Check the protocol and the API path.');
  let out;
  if (cfg.protocol === 'anthropic-messages') {
    const parts = Array.isArray(j.content) ? j.content.filter((c) => c?.type === 'text').map((c) => c.text) : [];
    out = { text: parts.join(''), model: j.model || m, usage: { input: j.usage?.input_tokens ?? null, output: j.usage?.output_tokens ?? null } };
  } else {
    out = { text: j.choices?.[0]?.message?.content || '', model: j.model || m, usage: { input: j.usage?.prompt_tokens ?? null, output: j.usage?.completion_tokens ?? null } };
  }
  if (!out.text) throw err('invalid_response', `The gateway answered without text (${j.stop_reason || j.choices?.[0]?.finish_reason || 'no reason given'}). Check the model and the protocol.`);
  return { ...out, ms: Date.now() - t0 };
}

/** the real connection test: a short request that must return text. Only this sets "connected". */
export async function testGateway(ns = null, model = null) {
  const started = Date.now();
  try {
    const r = await gatewayChat({ user: 'Reply with the single word OK.', maxTokens: 16, timeoutMs: 30000, ns, model });
    const result = { state: 'connected', detail: `Gateway answered with text from model ${r.model} (${r.ms} ms)`, model: r.model, ms: r.ms };
    updateMeta('gateway', { status: { ...result, at: now() } }, ns);
    return result;
  } catch (e) {
    const result = { state: 'failed', kind: e.kind || 'unknown', detail: e.message, ms: Date.now() - started };
    updateMeta('gateway', { status: { ...result, at: now() } }, ns);
    return result;
  }
}

/** models the gateway lists (GET /v1/models with the same authentication), when it offers the list */
export async function listGatewayModels(ns = null) {
  const cfg = { ...DEFAULTS, ...readMeta(ns) };
  const key = getSecret('gateway', ns);
  if (!key) throw err('not_configured', 'No gateway API key is saved.');
  const proto = PROTOCOLS[cfg.protocol];
  let res;
  try { res = await fetch(`${cfg.base}${proto.modelsPath}`, { headers: requestHeaders(cfg, key, ns), signal: AbortSignal.timeout(20000) }); }
  catch (e) { throw err('unreachable', `Gateway Unreachable: ${e.cause?.code || e.message} at ${cfg.base}.`); }
  const j = await res.json().catch(() => null);
  if (!res.ok) throw err(res.status === 401 || res.status === 403 ? 'auth' : 'provider_error', `The gateway did not list models (HTTP ${res.status}). Type the model name instead.`);
  return (j?.data || j?.models || []).map((m) => ({ id: m.id || m.name, name: m.display_name || m.id || m.name, chat: true })).filter((m) => m.id);
}

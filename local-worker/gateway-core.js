// Third-party inference gateway: the request logic shared by the PC worker (gateway.js) and the website
// (server/gateway-hub.mjs). No disk access and no storage here: the caller passes the settings and the secrets.
//
// Each protocol is written from its published format; BloxStash never guesses one:
//   openai-chat        POST {path:/v1/chat/completions}  choices[0].message.content   stream: choices[0].delta.content, [DONE]
//   openai-responses   POST {path:/v1/responses}         output[].content[].text      stream: response.output_text.delta, response.completed
//   anthropic-messages POST {path:/v1/messages}          content[].text               stream: content_block_delta, message_stop
// The base URL is kept exactly as typed (including its own path); the request path is appended to it.

export const PROTOCOLS = {
  'anthropic-messages': { name: 'Anthropic Messages', path: '/v1/messages' },
  'openai-chat': { name: 'OpenAI Chat Completions', path: '/v1/chat/completions' },
  'openai-responses': { name: 'OpenAI Responses', path: '/v1/responses' },
};
export const AUTH_SCHEMES = { 'x-api-key': 'x-api-key (default)', bearer: 'Authorization: Bearer', custom: 'Custom header' };
export const DEFAULTS = { base: '', path: '', modelsPath: '', protocol: 'anthropic-messages', authScheme: 'x-api-key', customHeader: '', model: '', maxTokens: 4096, temperature: null, stream: false, anthropicVersion: '2023-06-01', headers: [] };

// never settable as an extra header: they change routing, framing or authentication
const BLOCKED = new Set(['host', 'content-length', 'content-type', 'transfer-encoding', 'connection', 'keep-alive', 'upgrade', 'te', 'trailer', 'proxy-authorization', 'cookie', 'set-cookie', 'expect', 'x-api-key', 'authorization']);
const NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
export const gwError = (kind, message, extra = {}) => Object.assign(new Error(message), { kind, ...extra });
const bad = (kind, message) => gwError(kind, message, { code: 400 });

/** validates a settings change on top of the current settings; throws (code 400) and changes nothing when invalid */
export function validateSettings(b, current) {
  const out = { ...DEFAULTS, ...current };
  if ('base' in b) {
    let u; try { u = new URL(String(b.base).trim()); } catch { throw bad('invalid_endpoint', 'The gateway base URL is not a valid address (example: https://gateway.example.com).'); }
    if (!['http:', 'https:'].includes(u.protocol)) throw bad('invalid_endpoint', 'The gateway URL must start with http:// or https://.');
    if (u.username || u.password) throw bad('invalid_endpoint', 'Do not put a password in the URL: use the gateway API key field.');
    if (u.search || u.hash) throw bad('invalid_endpoint', 'The base URL cannot contain ? or #.');
    out.base = (u.origin + u.pathname).replace(/\/+$/, '');
  }
  for (const [k, label] of [['path', 'API request path'], ['modelsPath', 'Model list path']]) {
    if (!(k in b)) continue;
    const p = String(b[k] || '').trim();
    if (p && (!/^\/[\w\-./:]*$/.test(p) || p.includes('..') || p.startsWith('//'))) throw bad('invalid_endpoint', `${label} must start with / and contain only letters, digits, - _ . : /.`);
    out[k] = p;
  }
  if ('protocol' in b) { if (!PROTOCOLS[b.protocol]) throw bad('unsupported_protocol', `Protocol "${b.protocol}" is not implemented.`); out.protocol = b.protocol; }
  if ('authScheme' in b) { if (!AUTH_SCHEMES[b.authScheme]) throw bad('invalid', 'Choose x-api-key, Authorization: Bearer or Custom header.'); out.authScheme = b.authScheme; }
  if ('customHeader' in b) {
    const h = String(b.customHeader || '').trim();
    if (h && (!NAME.test(h) || (BLOCKED.has(h.toLowerCase()) && !['x-api-key', 'authorization'].includes(h.toLowerCase())))) throw bad('invalid_header', `Header name "${h}" is not allowed.`);
    out.customHeader = h;
  }
  if (out.authScheme === 'custom' && !out.customHeader) throw bad('invalid_header', 'The custom header scheme needs a header name.');
  if ('model' in b) { const m = String(b.model || '').trim(); if (m.length > 120 || /[\r\n]/.test(m)) throw bad('invalid', 'Model name is not valid.'); out.model = m; }
  if ('maxTokens' in b) { const n = Math.round(Number(b.maxTokens)); if (!(n >= 16 && n <= 64000)) throw bad('invalid', 'Maximum output tokens must be between 16 and 64000.'); out.maxTokens = n; }
  if ('temperature' in b) {
    if (b.temperature === '' || b.temperature === null) out.temperature = null; // not sent at all
    else { const t = Number(b.temperature); if (!(t >= 0 && t <= 2)) throw bad('invalid', 'Temperature must be between 0 and 2 (or left empty).'); out.temperature = t; }
  }
  if ('stream' in b) out.stream = !!b.stream;
  if ('anthropicVersion' in b) { const v = String(b.anthropicVersion || '').trim(); if (v && !/^[\w.-]{1,40}$/.test(v)) throw bad('invalid', 'anthropic-version is not valid.'); out.anthropicVersion = v || DEFAULTS.anthropicVersion; }
  if ('headers' in b) {
    if (!Array.isArray(b.headers) || b.headers.length > 20) throw bad('invalid_header', 'Up to 20 additional headers.');
    const seen = new Set();
    out.headers = b.headers.map((h) => {
      const name = String(h?.name || '').trim(), low = name.toLowerCase();
      if (!NAME.test(name) || BLOCKED.has(low)) throw bad('invalid_header', `Header "${name}" is not allowed here (authentication headers come from the scheme above).`);
      if (seen.has(low)) throw bad('invalid_header', `Header "${name}" is listed twice.`);
      seen.add(low);
      const value = typeof h.value === 'string' ? h.value : '';
      if (/[\r\n\0]/.test(value) || value.length > 500) throw bad('invalid_header', `The value of header "${name}" is not allowed.`);
      return { name, secret: !!h.secret, value };
    });
  }
  return out;
}

/** the headers a request sends: exactly one credential header, from the chosen scheme */
export function requestHeaders(cfg, key, secretHeaders = {}) {
  const h = { 'content-type': 'application/json', accept: 'application/json' };
  for (const x of cfg.headers || []) {
    const v = x.secret ? secretHeaders[x.name.toLowerCase()] : x.value;
    if (x.secret && !v) throw gwError('invalid_header', `Secret header "${x.name}" has no saved value. Enter it again and save.`);
    h[x.name.toLowerCase()] = v;
  }
  if (cfg.protocol === 'anthropic-messages') h['anthropic-version'] = cfg.anthropicVersion || DEFAULTS.anthropicVersion;
  if (cfg.authScheme === 'bearer') h.authorization = `Bearer ${key}`;
  else if (cfg.authScheme === 'custom') h[cfg.customHeader.toLowerCase()] = key;
  else h['x-api-key'] = key;
  return h;
}

function requestBody(cfg, { system, user, model, maxTokens }) {
  const max = maxTokens || cfg.maxTokens;
  const temp = cfg.temperature === null || cfg.temperature === undefined ? {} : { temperature: cfg.temperature };
  const stream = cfg.stream ? { stream: true } : {};
  if (cfg.protocol === 'anthropic-messages') return { model, max_tokens: max, ...(system ? { system } : {}), messages: [{ role: 'user', content: user }], ...temp, ...stream };
  if (cfg.protocol === 'openai-responses') return { model, max_output_tokens: max, ...(system ? { instructions: system } : {}), input: user, ...temp, ...stream };
  return { model, max_tokens: max, messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: user }], ...temp, ...stream };
}

const scrubber = (secrets) => (t) => {
  let s = String(t || '');
  for (const v of secrets) if (v && v.length > 3) s = s.split(v).join('[hidden]'); // a gateway may echo what it was sent
  return s.replace(/\b(sk|gsk|AIza|xi|r8)[-_A-Za-z0-9*.]{6,}/g, '[hidden]').replace(/[\r\n]+/g, ' ').slice(0, 300);
};

function httpFailure(status, text, json, scrub, retryAfter) {
  const msg = scrub(json?.error?.message || json?.message || json?.detail || text || '');
  const low = String(text).toLowerCase();
  const extra = { status, retryAfter };
  if (status === 429 && /insufficient_quota|exceeded your current quota|no credits|out of credits|add credits|quota exceeded|credit balance/.test(low)) return gwError('quota_exhausted', `Quota exhausted at the gateway (HTTP 429): ${msg}`, extra);
  if (status === 429) return gwError('rate_limit', `Rate limit at the gateway (HTTP 429): ${msg}${retryAfter ? ` Wait ${retryAfter} s.` : ''}`, extra);
  if (status === 401) return gwError('auth', `Authentication failed (HTTP 401): ${msg}`, extra);
  if (status === 402) return gwError('billing_restricted', `Billing restriction at the gateway (HTTP 402): ${msg}`, extra);
  if (status === 403) return gwError('forbidden', `Authentication failed or not allowed (HTTP 403): ${msg}`, extra);
  if (status === 404) return /model/i.test(msg) ? gwError('model_unavailable', `Model unavailable (HTTP 404): ${msg}`, extra) : gwError('invalid_endpoint', `Endpoint not found (HTTP 404): ${msg || 'no such path'}. Check the base URL and request path.`, extra);
  if (status === 400 || status === 422) return /model/i.test(msg) && /not|unknown|invalid|does not exist/i.test(msg) ? gwError('model_unavailable', `Model unavailable (HTTP ${status}): ${msg}`, extra) : gwError('invalid_request', `The gateway rejected the request (HTTP ${status}): ${msg}. Check the protocol.`, extra);
  if (status >= 300 && status < 400) return gwError('invalid_endpoint', `The gateway answered with a redirect (HTTP ${status}); redirects are not followed. Use the final URL.`, extra);
  return gwError('provider_error', `Gateway server error (HTTP ${status}): ${msg}`, extra);
}

function parseWhole(cfg, j) {
  if (cfg.protocol === 'anthropic-messages') return { text: (Array.isArray(j.content) ? j.content : []).filter((c) => c?.type === 'text').map((c) => c.text).join(''), usage: { input: j.usage?.input_tokens ?? null, output: j.usage?.output_tokens ?? null }, stop: j.stop_reason };
  if (cfg.protocol === 'openai-responses') return { text: typeof j.output_text === 'string' && j.output_text ? j.output_text : (Array.isArray(j.output) ? j.output : []).flatMap((o) => o?.content || []).filter((c) => c?.type === 'output_text').map((c) => c.text).join(''), usage: { input: j.usage?.input_tokens ?? null, output: j.usage?.output_tokens ?? null }, stop: j.status };
  return { text: j.choices?.[0]?.message?.content || '', usage: { input: j.usage?.prompt_tokens ?? null, output: j.usage?.completion_tokens ?? null }, stop: j.choices?.[0]?.finish_reason };
}

/** reads a server-sent-event stream; the answer counts only when the protocol's own end marker arrived */
async function readStream(cfg, res, onDelta) {
  let text = '', done = false, model = null, buf = '', failed = null;
  const usage = { input: null, output: null };
  const dec = new TextDecoder();
  const event = (data) => {
    if (data === '[DONE]') { done = true; return; }
    let j; try { j = JSON.parse(data); } catch { return; }
    let d = '';
    if (j.error || j.type === 'error' || j.type === 'response.failed') { failed = j.error?.message || j.response?.error?.message || 'stream error'; return; }
    if (cfg.protocol === 'anthropic-messages') {
      if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') d = j.delta.text;
      if (j.type === 'message_start') { model = j.message?.model; usage.input = j.message?.usage?.input_tokens ?? null; }
      if (j.type === 'message_delta') usage.output = j.usage?.output_tokens ?? usage.output;
      if (j.type === 'message_stop') done = true;
    } else if (cfg.protocol === 'openai-responses') {
      if (j.type === 'response.output_text.delta') d = j.delta;
      if (j.type === 'response.completed') { done = true; model = j.response?.model; usage.input = j.response?.usage?.input_tokens ?? null; usage.output = j.response?.usage?.output_tokens ?? null; }
    } else {
      d = j.choices?.[0]?.delta?.content || '';
      if (j.model) model = j.model;
      if (j.choices?.[0]?.finish_reason) done = true;
    }
    if (d) { text += d; onDelta?.(d, text); }
  };
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
      if (line.startsWith('data:')) event(line.slice(5).trim());
    }
  }
  if (buf.startsWith('data:')) event(buf.slice(5).trim());
  if (failed) throw gwError('provider_error', `The gateway stream reported an error: ${String(failed).slice(0, 200)}`);
  if (!done) throw gwError('interrupted', `The stream stopped before the answer was complete (${text.length} characters received). Nothing was saved from it.`);
  return { text, usage, model };
}

/**
 * One real request. `fetcher` lets the website use its network-checked fetch; the default is Node's fetch with
 * redirects off. Returns { text, model, usage, ms, status, streamed }.
 */
export async function gatewayCall(cfg, key, secretHeaders, { system = '', user, model, maxTokens, timeoutMs = 120000, signal, onDelta, fetcher = fetch } = {}) {
  if (!cfg.base) throw gwError('configuration', 'No gateway base URL is set.');
  if (!key) throw gwError('not_configured', 'No gateway API key is saved.');
  const proto = PROTOCOLS[cfg.protocol];
  if (!proto) throw gwError('unsupported_protocol', `Protocol "${cfg.protocol}" is not implemented.`);
  const m = model || cfg.model;
  if (!m) throw gwError('model_unavailable', 'No model is set for the gateway. Type its name or use Refresh models.');
  const url = `${cfg.base}${cfg.path || proto.path}`;
  const headers = requestHeaders(cfg, key, secretHeaders);
  const scrub = scrubber([key, ...Object.values(secretHeaders || {})]);
  const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  const t0 = Date.now();
  const netFail = (e) => {
    if (e.kind) return e;
    if (signal?.aborted) return gwError('cancelled', 'The request was cancelled.');
    if (e.name === 'TimeoutError' || e.name === 'AbortError' || sig.aborted) return gwError('timeout', `The gateway did not finish within ${Math.round(timeoutMs / 1000)} s.`);
    const code = e.cause?.code || e.code || e.cause?.errors?.[0]?.code || e.message;
    return gwError('unreachable', `Gateway unreachable: ${/ECONNREFUSED/.test(code) ? 'nothing is listening (ECONNREFUSED)' : scrub(code)} at ${cfg.base}.`);
  };
  let res;
  try { res = await fetcher(url, { method: 'POST', headers, body: JSON.stringify(requestBody(cfg, { system, user, model: m, maxTokens })), signal: sig, redirect: 'manual' }); }
  catch (e) { throw netFail(e); }
  const streamed = res.ok && cfg.stream && /text\/event-stream/i.test(res.headers.get('content-type') || '');
  let out;
  try {
    if (streamed) out = await readStream(cfg, res, onDelta);
    else {
      const text = await res.text();
      let j = null; try { j = JSON.parse(text); } catch { /* checked below */ }
      if (!res.ok) throw httpFailure(res.status, text, j, scrub, Number(res.headers.get('retry-after')) || null);
      if (!j) throw gwError('invalid_response', 'The gateway answered, but not with JSON. Check the protocol and the request path.');
      const p = parseWhole(cfg, j);
      out = { ...p, model: j.model };
    }
  } catch (e) { throw netFail(e); }
  if (!out.text) throw gwError('invalid_response', `The gateway answered without text (${out.stop || 'no reason given'}). Check the model and the protocol.`);
  return { text: out.text, model: out.model || m, usage: out.usage, ms: Date.now() - t0, status: res.status, streamed };
}

/** model discovery, only where the gateway offers a list (GET base + /v1/models by default) */
export async function gatewayModels(cfg, key, secretHeaders, { fetcher = fetch } = {}) {
  if (!cfg.base || !key) throw gwError('not_configured', 'Save the base URL and API key first.', { code: 400 });
  const scrub = scrubber([key, ...Object.values(secretHeaders || {})]);
  let res;
  try { res = await fetcher(`${cfg.base}${cfg.modelsPath || '/v1/models'}`, { method: 'GET', headers: requestHeaders(cfg, key, secretHeaders), signal: AbortSignal.timeout(20000), redirect: 'manual' }); }
  catch (e) { throw e.kind ? e : gwError('unreachable', `Gateway unreachable: ${scrub(e.cause?.code || e.message)}`, { code: 502 }); }
  const j = await res.json().catch(() => null);
  if (!res.ok) throw gwError(res.status === 401 || res.status === 403 ? 'auth' : 'provider_error', `The gateway did not list its models (HTTP ${res.status}). Type the model name instead.`, { code: 502 });
  const list = j?.data || j?.models;
  if (!Array.isArray(list)) throw gwError('invalid_response', 'The gateway has no model list in a known format. Type the model name instead.', { code: 502 });
  return list.map((m) => ({ id: m.id || m.name, name: m.display_name || m.id || m.name })).filter((m) => m.id).slice(0, 300);
}

/** the connection test: a small real request that must return text */
export async function gatewayTest(cfg, key, secretHeaders, { model, fetcher } = {}) {
  const t0 = Date.now();
  const at = new Date().toISOString();
  const where = { url: cfg.base ? `${cfg.base}${cfg.path || PROTOCOLS[cfg.protocol]?.path || ''}` : '', protocol: cfg.protocol, authScheme: cfg.authScheme };
  try {
    const r = await gatewayCall(cfg, key, secretHeaders, { user: 'Reply with the single word OK.', model, maxTokens: 64, timeoutMs: 30000, fetcher });
    return { state: 'connected', detail: `Reachable, key accepted, model ${r.model} answered with text (${r.ms} ms${r.streamed ? ', streamed' : ''})`, model: r.model, ms: r.ms, httpStatus: r.status, at, ...where };
  } catch (e) {
    return { state: 'failed', kind: e.kind || 'unknown', detail: e.message, ms: Date.now() - t0, httpStatus: e.status || null, at, ...where };
  }
}

// Connect AI providers, called from the worker only (keys from secrets.js, never from the browser).
// Every failure is classified, never collapsed into one message: unreachable (ECONNREFUSED / DNS / network),
// timeout, 401 invalid key, 403 forbidden, 404 model/endpoint not found, 429 rate limit, 5xx provider error,
// invalid response.
import { getSecret, updateMeta, publicProviders } from './secrets.js';
// optional endpoint override (OpenAI-compatible base URL, e.g. a proxy); defaults are the official endpoints
const baseOf = (id, ns) => publicProviders(ns).providers[id]?.base || TEXT_PROVIDERS[id]?.base;
// providers sometimes echo part of the key in their error text: never pass that on
const scrub = (t) => String(t).replace(/\b(sk|gsk|AIza|xi|r8|key)[-_A-Za-z0-9*.]{6,}/g, '[key hidden]');
import { now } from './projects.js';

export const TEXT_PROVIDERS = {
  openai: { name: 'OpenAI', base: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  groq: { name: 'Groq', base: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  gemini: { name: 'Google Gemini', base: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.0-flash' },
};
export const ALL_PROVIDERS = ['openai', 'groq', 'gemini', 'elevenlabs'];

export class ProviderError extends Error {
  constructor(kind, message, extra = {}) { super(message); Object.assign(this, { kind, ...extra }); }
}
const CAUSE = {
  unreachable: 'The provider could not be reached (connection refused, DNS or network).',
  timeout: 'The provider did not answer in time.',
  auth: 'The API key was rejected (invalid or revoked key).',
  forbidden: 'The key is valid but not allowed to do this (permissions or plan).',
  not_found: 'The model or endpoint does not exist for this key.',
  rate_limit: 'Rate limit or quota exceeded at the provider.',
  provider_error: 'The provider had an internal error or is unavailable.',
  invalid_response: 'The provider answered with something that is not a usable response.',
  not_configured: 'No API key is saved for this provider.',
  cancelled: 'The request was cancelled.',
};
export const causeOf = (kind) => CAUSE[kind] || 'Unknown error';

async function call(url, opts = {}, { timeoutMs = 20000, signal } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort('timeout'), timeoutMs);
  const onAbort = () => ctl.abort('cancelled');
  signal?.addEventListener('abort', onAbort);
  let res;
  try {
    res = await fetch(url, { ...opts, signal: ctl.signal });
  } catch (e) {
    const reason = ctl.signal.reason;
    if (reason === 'cancelled') throw new ProviderError('cancelled', causeOf('cancelled'));
    if (reason === 'timeout') throw new ProviderError('timeout', `${causeOf('timeout')} (${timeoutMs / 1000} s)`);
    const code = e.cause?.code || e.cause?.errors?.[0]?.code || e.code || (e.cause?.message ? `(${e.cause.message})` : '');
    throw new ProviderError('unreachable', `${causeOf('unreachable')} ${code}`.trim(), { code });
  } finally { clearTimeout(t); signal?.removeEventListener('abort', onAbort); }
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* checked below */ }
  if (!res.ok) {
    const kind = res.status === 401 ? 'auth' : res.status === 403 ? 'forbidden' : res.status === 404 ? 'not_found' : res.status === 429 ? 'rate_limit' : res.status >= 500 ? 'provider_error' : 'invalid_response';
    // provider message without echoing any key (keys are only ever sent in headers)
    const msg = scrub(String(json?.error?.message || json?.detail?.message || json?.message || text)).slice(0, 200);
    throw new ProviderError(kind, `HTTP ${res.status}: ${causeOf(kind)} ${msg}`, { status: res.status });
  }
  if (json === null) throw new ProviderError('invalid_response', causeOf('invalid_response'));
  return json;
}

const keyOr = (id, ns, direct) => { const k = direct || getSecret(id, ns); if (!k) throw new ProviderError('not_configured', `${causeOf('not_configured')} Add it in Connect AI.`); return k; };

/** real request to the provider; records the result (Connected only after this succeeds) */
export async function testProvider(id, model, ns = null, directKey = null) {
  let result;
  try {
    const key = keyOr(id, ns, directKey);
    if (id === 'elevenlabs') {
      const u = await call('https://api.elevenlabs.io/v1/user', { headers: { 'xi-api-key': key } });
      result = { state: 'connected', detail: `ElevenLabs account reached (${u.subscription?.tier || 'plan unknown'})` };
    } else if (id === 'gemini') {
      const P = TEXT_PROVIDERS.gemini, m = model || P.model;
      const r = await call(`${P.base}/models/${encodeURIComponent(m)}`, { headers: { 'x-goog-api-key': key } });
      result = { state: 'connected', detail: `Model ${r.name || m} available` };
    } else if (TEXT_PROVIDERS[id]) {
      const P = TEXT_PROVIDERS[id], m = model || P.model;
      const r = await call(`${baseOf(id, ns)}/models`, { headers: { Authorization: `Bearer ${key}` } });
      const ids = (r.data || []).map((x) => x.id);
      if (ids.length && !ids.includes(m)) throw new ProviderError('not_found', `${causeOf('not_found')} "${m}" is not in this key's model list.`);
      result = { state: 'connected', detail: `Key valid; model ${m} available` };
    } else throw new ProviderError('not_found', 'Unknown provider');
  } catch (e) {
    result = { state: 'failed', kind: e.kind || 'unknown', detail: e.message };
  }
  if (!directKey && !publicProviders(ns).providers[id]?.sharedByOwner) updateMeta(id, { status: { ...result, at: now() }, ...(model ? { model } : {}) }, ns);
  return result;
}

/** one chat completion; returns text */
export async function chat(id, { system, user, model, signal, timeoutMs = 120000, ns = null, key: directKey = null, base = null }) {
  const key = keyOr(id, ns, directKey);
  if (id === 'gemini') {
    const P = TEXT_PROVIDERS.gemini, m = model || P.model;
    const r = await call(`${P.base}/models/${encodeURIComponent(m)}:generateContent`, { method: 'POST', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' }, body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: { temperature: 0.9, responseMimeType: 'application/json' } }) }, { timeoutMs, signal });
    const t = r.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
    if (!t) throw new ProviderError('invalid_response', `${causeOf('invalid_response')} (no text; finish reason ${r.candidates?.[0]?.finishReason || 'none'})`);
    return t;
  }
  const P = TEXT_PROVIDERS[id];
  if (!P) throw new ProviderError('not_found', 'Not a text provider');
  const r = await call(`${base || baseOf(id, ns)}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: model || P.model, temperature: 0.9, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }) }, { timeoutMs, signal });
  const t = r.choices?.[0]?.message?.content || '';
  if (!t) throw new ProviderError('invalid_response', causeOf('invalid_response'));
  return t;
}

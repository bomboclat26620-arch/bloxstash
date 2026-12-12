// Connect AI providers, called from the worker only (keys from secrets.js, never from the browser).
// Every failure is classified, never collapsed into one message: unreachable (ECONNREFUSED / DNS / network),
// timeout, 401 invalid key, 403 forbidden, 404 model/endpoint not found, 429 rate limit, 5xx provider error,
// invalid response.
import { getSecret, updateMeta, publicProviders } from './secrets.js';
// optional endpoint override (OpenAI-compatible base URL, e.g. a proxy); defaults are the official endpoints
const baseOf = (id, ns, direct = null) => (direct ? null : publicProviders(ns).providers[id]?.base) || TEXT_PROVIDERS[id]?.base;
// providers sometimes echo part of the key in their error text: never pass that on
const scrub = (t) => String(t).replace(/\b(sk|gsk|AIza|xi|r8|key)[-_A-Za-z0-9*.]{6,}/g, '[key hidden]');
import { now } from './projects.js';
import * as anth from './anthropic-provider.js';
import { gatewayChat, testGateway, listGatewayModels } from './gateway.js';

// OpenAI-compatible providers: one request format (POST {base}/chat/completions, Bearer key). Each one is a real
// adapter entry here; the base URL and default model are the provider's documented defaults. A local server (Ollama,
// LM Studio) or a self-hosted FreeLLMAPI needs a URL the worker can reach: a cloud server cannot reach a private PC.
export const OPENAI_COMPATIBLE = {
  openai: { name: 'OpenAI', base: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  groq: { name: 'Groq', base: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b' },
  deepseek: { name: 'DeepSeek', base: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  openrouter: { name: 'OpenRouter', base: 'https://openrouter.ai/api/v1', model: 'openrouter/auto' },
  mistral: { name: 'Mistral AI', base: 'https://api.mistral.ai/v1', model: 'mistral-small-latest' },
  cerebras: { name: 'Cerebras', base: 'https://api.cerebras.ai/v1', model: 'llama3.1-8b' },
  together: { name: 'Together AI', base: 'https://api.together.xyz/v1', model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' },
  fireworks: { name: 'Fireworks AI', base: 'https://api.fireworks.ai/inference/v1', model: 'accounts/fireworks/models/llama-v3p1-8b-instruct' },
  xai: { name: 'xAI', base: 'https://api.x.ai/v1', model: 'grok-2-latest' },
  perplexity: { name: 'Perplexity', base: 'https://api.perplexity.ai', model: 'sonar' },
  nvidia: { name: 'NVIDIA NIM', base: 'https://integrate.api.nvidia.com/v1', model: 'meta/llama-3.1-8b-instruct' },
  github: { name: 'GitHub Models', base: 'https://models.github.ai/inference', model: 'openai/gpt-4o-mini' },
  ollama: { name: 'Ollama (local server)', base: 'http://127.0.0.1:11434/v1', model: 'llama3.2', local: true },
  lmstudio: { name: 'LM Studio (local server)', base: 'http://127.0.0.1:1234/v1', model: 'local-model', local: true },
  freellmapi: { name: 'FreeLLMAPI gateway', base: 'http://127.0.0.1:3001/v1', model: 'auto', local: true },
  customai: { name: 'Custom OpenAI-compatible', base: '', model: '', custom: true },
};
export const TEXT_PROVIDERS = {
  ...OPENAI_COMPATIBLE,
  gemini: { name: 'Google Gemini', base: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.0-flash' },
  anthropic: { name: 'Anthropic API', base: 'https://api.anthropic.com', model: anth.ANTHROPIC.model },
  // third-party inference gateway (gateway.js): its own URL, protocol and key; base/model come from its settings
  gateway: { name: 'Third-party gateway', base: null, model: '' },
};
export const ALL_PROVIDERS = [...Object.keys(OPENAI_COMPATIBLE), 'gemini', 'anthropic', 'elevenlabs', 'youtube', 'instagram', 'tiktok', 'gateway'];
export const DEFAULT_DAILY_LIMIT = 100; // requests per provider per day (changeable in Connect AI); protects paid keys

// SDK errors -> ProviderError with the same kinds and wording as the fetch-based providers
function anthErr(e) {
  const c = anth.classify(e);
  if (c.status === 400 && /credit balance|billing/i.test(e.message || '')) c.kind = 'billing_restricted';
  return new ProviderError(c.kind, `${c.status ? `HTTP ${c.status}: ` : ''}${causeOf(c.kind)} ${scrub(e.message || '').slice(0, 200)}`.trim(), { status: c.status });
}

export class ProviderError extends Error {
  constructor(kind, message, extra = {}) { super(message); Object.assign(this, { kind, ...extra }); }
}
const CAUSE = {
  unreachable: 'The provider could not be reached (connection refused, DNS or network).',
  timeout: 'The provider did not answer in time.',
  auth: 'The API key was rejected (invalid or revoked key).',
  forbidden: 'The key is valid but not allowed to do this (permissions or plan).',
  not_found: 'The model or endpoint does not exist for this key.',
  rate_limit: 'Temporary rate limit at the provider: too many requests in a short time.',
  quota_exhausted: 'The provider reports no usable quota or credits left for this API key. Retrying will not help until credits are added or another provider is chosen.',
  billing_restricted: 'The provider blocked usage because of a billing or account restriction (not a rate limit).',
  provider_error: 'The provider had an internal error or is unavailable.',
  invalid_response: 'The provider answered with something that is not a usable response.',
  not_configured: 'No API key is saved for this provider.',
  model_unavailable: 'The model is not available.',
  invalid_endpoint: 'The endpoint address or path is wrong.',
  invalid_request: 'The provider rejected the request format (check the protocol).',
  invalid_header: 'A configured header is not usable.',
  unsupported_protocol: 'That API protocol is not supported.',
  configuration: 'The settings are incomplete.',
  interrupted: 'The connection was interrupted before the answer was complete.',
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
    const keyBad = res.status === 400 && /API[_ ]KEY[_ ]INVALID|API key not valid/i.test(text); // Gemini reports a bad key as 400
    // HTTP 429 is not one problem: 'no credits / quota' never clears by retrying, a rate limit does (after Retry-After)
    const low = text.toLowerCase();
    const quota = res.status === 429 && /insufficient_quota|exceeded your current quota|no credits|out of credits|run out of credits|add credits|quota exceeded/.test(low);
    const billing = res.status === 402 || ((res.status === 400 || res.status === 403) && /billing|payment required|payment method|credit balance|insufficient (balance|credit|funds)/.test(low));
    const gone = res.status === 400 && /decommissioned|model_not_found|invalid model|not a valid model|model .{0,80}(does not exist|not found|not supported)/.test(low);
    const kind = res.status === 401 || keyBad ? 'auth' : quota ? 'quota_exhausted' : billing ? 'billing_restricted' : res.status === 403 ? 'forbidden' : res.status === 404 ? 'not_found' : gone ? 'model_unavailable' : res.status === 429 || res.status === 413 ? 'rate_limit' : res.status >= 500 ? 'provider_error' : 'invalid_response';
    const retryAfter = Number(res.headers.get('retry-after')) || null;
    // provider message without echoing any key (keys are only ever sent in headers)
    const msg = scrub(String(json?.error?.message || json?.detail?.message || json?.message || text)).slice(0, 200);
    throw new ProviderError(kind, `HTTP ${res.status}: ${causeOf(kind)} ${msg}${retryAfter && kind === 'rate_limit' ? ` The provider asks to wait ${retryAfter} s before trying again.` : ''}`, { status: res.status, retryAfter });
  }
  if (json === null) throw new ProviderError('invalid_response', causeOf('invalid_response'));
  return json;
}

const keyOr = (id, ns, direct) => { const k = direct || getSecret(id, ns); if (!k) throw new ProviderError('not_configured', `${causeOf('not_configured')} Add it in Connect AI.`); return k; };

/** real request to the provider; records the result (Connected only after this succeeds) */
export async function testProvider(id, model, ns = null, directKey = null, base = null) {
  let result;
  try {
    const key = keyOr(id, ns, directKey);
    if (id === 'gateway') {
      result = await testGateway(ns, model);
    } else if (id === 'instagram' || id === 'tiktok') {
      const d = await import('./data-apis.js');
      result = { state: 'connected', ...(id === 'instagram' ? await d.testInstagram(key) : await d.testTikTok(key)) };
    } else if (id === 'youtube') {
      result = { state: 'connected', detail: await (await import('./radar.js')).testYouTubeKey(key) };
    } else if (id === 'elevenlabs') {
      const u = await call('https://api.elevenlabs.io/v1/user', { headers: { 'xi-api-key': key } });
      result = { state: 'connected', detail: `ElevenLabs account reached (${u.subscription?.tier || 'plan unknown'})` };
    } else if (id === 'gemini') {
      const P = TEXT_PROVIDERS.gemini, m = model || P.model;
      const r = await call(`${P.base}/models/${encodeURIComponent(m)}`, { headers: { 'x-goog-api-key': key } });
      result = { state: 'connected', detail: `Model ${r.name || m} available` };
    } else if (id === 'anthropic') {
      const m = model || anth.ANTHROPIC.model;
      let r; try { r = await anth.checkModel(key, m); } catch (e) { throw anthErr(e); }
      result = { state: 'connected', detail: `Key valid; model ${r.name || r.id} available` };
    } else if (TEXT_PROVIDERS[id]) {
      const P = TEXT_PROVIDERS[id], m = model || P.model;
      const url = base || baseOf(id, ns, directKey);
      if (!url) throw new ProviderError('not_configured', 'Enter the API endpoint for this provider first, then test.');
      if (id === 'openai' || id === 'groq') {
        // their model list needs a valid key and costs nothing
        const r = await call(`${url}/models`, { headers: { Authorization: `Bearer ${key}` } });
        const ids = (r.data || []).map((x) => x.id);
        if (ids.length && !ids.includes(m)) throw new ProviderError('not_found', `${causeOf('not_found')} "${m}" is not in this key's model list.`);
        result = { state: 'connected', detail: `Key valid; model ${m} available` };
      } else {
        // some providers publish their model list to anyone, so only a real (tiny) request proves the key works
        const r = await chatFull(id, { system: 'Reply with the single word OK.', user: 'OK', model: m, ns, key: directKey, base: url, json: false, maxTokens: 200, timeoutMs: 30000 });
        result = { state: 'connected', detail: `Key valid; ${r.model || m} answered a test request` };
      }
    } else throw new ProviderError('not_found', 'Unknown provider');
  } catch (e) {
    result = { state: 'failed', kind: e.kind || 'unknown', detail: e.message };
  }
  if (!directKey && !publicProviders(ns).providers[id]?.sharedByOwner) updateMeta(id, { status: { ...result, at: now() }, ...(model ? { model } : {}) }, ns);
  return result;
}

/** models the key can use, from the provider's own model list */
export async function listModels(id, ns = null, directKey = null) {
  if (id === 'gateway') return listGatewayModels(ns);
  const key = keyOr(id, ns, directKey);
  if (id === 'anthropic') { try { return (await anth.listModels(key)).map((m) => ({ ...m, chat: true })); } catch (e) { throw anthErr(e); } }
  if (id === 'gemini') {
    const r = await call(`${TEXT_PROVIDERS.gemini.base}/models?pageSize=1000`, { headers: { 'x-goog-api-key': key } });
    return (r.models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => ({ id: m.name.replace(/^models\//, ''), name: m.displayName, context: m.inputTokenLimit ?? null, maxOutput: m.outputTokenLimit ?? null, chat: true }));
  }
  if (!TEXT_PROVIDERS[id]) throw new ProviderError('not_found', 'Not a text provider');
  const r = await call(`${baseOf(id, ns, directKey)}/models`, { headers: { Authorization: `Bearer ${key}` } });
  return (r.data || []).map((m) => ({ id: m.id, name: m.id, context: m.context_window ?? null, owner: m.owned_by || null, chat: !/embed|whisper|tts|dall-e|moderation|audio|image|transcribe|realtime|guard|orpheus|playai/i.test(m.id) })).sort((a, b) => a.id.localeCompare(b.id));
}

const today = () => new Date().toISOString().slice(0, 10);
function usageOf(id, ns) { const p = publicProviders(ns).providers[id] || {}; const u = p.usage || {}; return { u: { requests: 0, input: 0, output: 0, ...u, ...(u.day !== today() ? { day: today(), dayRequests: 0 } : {}) }, limit: p.dailyLimit ?? DEFAULT_DAILY_LIMIT, shared: !!p.sharedByOwner }; }
function countUsage(id, ns, usage) {
  const { u, shared } = usageOf(id, ns);
  if (shared) return; // a shared key's usage is recorded on the owner's entry by the hub
  updateMeta(id, { usage: { ...u, requests: u.requests + 1, dayRequests: (u.dayRequests || 0) + 1, input: u.input + (usage?.input || 0), output: u.output + (usage?.output || 0), last: now() } }, ns);
}

/** one request to the provider: { text, usage: { input, output }, model, ms } (usage counted, daily limit enforced) */
export async function chatFull(id, { system, user, model, signal, timeoutMs = 120000, ns = null, key: directKey = null, base = null, json = true, maxTokens = 16000, onDelta = null }) {
  const key = keyOr(id, ns, directKey);
  const { u, limit } = directKey ? { u: {}, limit: 0 } : usageOf(id, ns); // own key: no PC usage store (read-only disk online)
  if (!directKey && limit > 0 && (u.dayRequests || 0) >= limit) throw new ProviderError('rate_limit', `Daily limit reached: ${limit} requests to ${TEXT_PROVIDERS[id]?.name || id} today (set in Connect AI). Nothing was sent.`);
  const t0 = Date.now();
  let out;
  if (id === 'gateway') {
    try { out = await gatewayChat({ system, user, model, maxTokens, timeoutMs, signal, ns, onDelta }); } catch (e) { throw e.kind ? new ProviderError(e.kind, e.message, { status: e.status }) : e; }
  } else if (id === 'anthropic') {
    try { const r = await anth.message(key, { system, user, model, signal, timeoutMs, json, maxTokens }); out = { text: r.text, usage: r.usage, model: r.model }; }
    catch (e) { throw e.kind ? new ProviderError(e.kind, e.message) : anthErr(e); }
  } else if (id === 'gemini') {
    const P = TEXT_PROVIDERS.gemini, m = model || P.model;
    const r = await call(`${P.base}/models/${encodeURIComponent(m)}:generateContent`, { method: 'POST', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' }, body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: { temperature: 0.9, maxOutputTokens: Math.min(maxTokens, 8192), ...(json ? { responseMimeType: 'application/json' } : {}) } }) }, { timeoutMs, signal });
    const t = r.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
    if (!t) throw new ProviderError('invalid_response', `${causeOf('invalid_response')} (no text; finish reason ${r.candidates?.[0]?.finishReason || 'none'})`);
    out = { text: t, model: r.modelVersion || m, usage: { input: r.usageMetadata?.promptTokenCount ?? null, output: r.usageMetadata?.candidatesTokenCount ?? null } };
  } else {
    const P = TEXT_PROVIDERS[id];
    if (!P) throw new ProviderError('not_found', 'Not a text provider');
    // Groq: no JSON mode (its server-side check rejects long answers from some models and the failed try still counts
    // against the free tier's tokens-per-minute) and a capped answer, because Groq counts the answer room in that limit.
    const groq = id === 'groq', noJsonMode = groq || !!P.local || !!P.custom; // FreeLLMAPI routes to many providers: not all accept response_format
    const req = (strict) => call(`${base || baseOf(id, ns, directKey)}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: model || P.model, temperature: strict ? 0.9 : 0.7, ...(groq ? { max_tokens: Math.max(1200, Math.min(maxTokens, 7600 - Math.ceil((system.length + user.length) / 3.5))), ...(/gpt-oss/.test(model || P.model) ? { reasoning_effort: 'low' } : {}) } : {}), ...(strict && !noJsonMode ? { response_format: { type: 'json_object' } } : {}), messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }) }, { timeoutMs, signal });
    let r;
    // Groq's JSON mode rejects some long answers server-side ("Failed to validate JSON", HTTP 400). The callers parse and
    // validate the JSON themselves, so one retry without JSON mode is safe; any other error is reported as it is.
    try { r = await req(json); } catch (e) {
      if (!(json && e.status === 400 && /validate JSON|json_validate_failed/i.test(e.message))) throw e;
      r = await req(false);
    }
    const t = r.choices?.[0]?.message?.content || '';
    if (!t) throw new ProviderError('invalid_response', `${causeOf('invalid_response')} (no text; finish reason ${r.choices?.[0]?.finish_reason || 'none'}${r.choices?.[0]?.finish_reason === 'length' ? ': the answer ran out of room' : ''})`);
    out = { text: t, model: r.model || model || P.model, usage: { input: r.usage?.prompt_tokens ?? null, output: r.usage?.completion_tokens ?? null } };
  }
  if (!directKey) countUsage(id, ns, out.usage);
  return { ...out, ms: Date.now() - t0 };
}

/** one chat completion; returns text */
export async function chat(id, opts) { return (await chatFull(id, opts)).text; }

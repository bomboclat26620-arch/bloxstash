// Anthropic API adapter (official @anthropic-ai/sdk), used only by the worker with the user's OWN Anthropic API key.
// Never a Claude Code / claude.ai subscription, session or the developer's credentials: each user brings their key.
import Anthropic from '@anthropic-ai/sdk';

export const ANTHROPIC = { name: 'Anthropic API', model: 'claude-opus-5-5' };

// Everything explicit: the official endpoint and ONLY the user's saved key. Never ANTHROPIC_AUTH_TOKEN,
// ANTHROPIC_BASE_URL or an `ant auth login` profile from this PC's environment (those belong to the developer).
const client = (apiKey, timeoutMs) => new Anthropic({ apiKey, authToken: null, baseURL: 'https://api.anthropic.com', timeout: timeoutMs, maxRetries: 1 });

// SDK typed errors -> the same kinds every other provider reports (most specific first)
export function classify(e) {
  if (e instanceof Anthropic.AuthenticationError) return { kind: 'auth', status: 401 };
  if (e instanceof Anthropic.PermissionDeniedError) return { kind: 'forbidden', status: 403 };
  if (e instanceof Anthropic.NotFoundError) return { kind: 'not_found', status: 404 };
  if (e instanceof Anthropic.RateLimitError) return { kind: 'rate_limit', status: 429 };
  if (e instanceof Anthropic.BadRequestError) return { kind: 'invalid_response', status: 400 };
  if (e instanceof Anthropic.APIConnectionTimeoutError) return { kind: 'timeout' };
  if (e instanceof Anthropic.APIUserAbortError) return { kind: 'cancelled' };
  if (e instanceof Anthropic.APIConnectionError) return { kind: 'unreachable' };
  if (e instanceof Anthropic.InternalServerError) return { kind: 'provider_error', status: e.status };
  if (e instanceof Anthropic.APIError) return { kind: e.status >= 500 ? 'provider_error' : 'invalid_response', status: e.status };
  return { kind: 'invalid_response' };
}

export async function listModels(apiKey) {
  const out = [];
  for await (const m of client(apiKey, 20000).models.list()) out.push({ id: m.id, name: m.display_name, context: m.max_input_tokens ?? null, maxOutput: m.max_tokens ?? null });
  return out;
}

export async function checkModel(apiKey, model) {
  const m = await client(apiKey, 20000).models.retrieve(model || ANTHROPIC.model);
  return { id: m.id, name: m.display_name };
}

/** one message; returns { text, usage, model, stopReason } */
export async function message(apiKey, { system, user, model, signal, timeoutMs = 180000, maxTokens = 16000, json = true }) {
  const r = await client(apiKey, timeoutMs).beta.messages.create({
    model: model || ANTHROPIC.model,
    max_tokens: maxTokens,
    output_config: { effort: 'medium' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default', // a safety decline is retried server-side on a fallback model instead of failing the story
    system: json ? `${system}\n\nAnswer with the JSON object only, no other text.` : system,
    messages: [{ role: 'user', content: user }],
  }, { signal });
  if (r.stop_reason === 'refusal') { const e = new Error(`The model declined this request${r.stop_details?.category ? ` (${r.stop_details.category})` : ''}.`); e.kind = 'invalid_response'; throw e; }
  const text = r.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  if (r.stop_reason === 'max_tokens' && json) { const e = new Error('The answer was cut off at the token limit.'); e.kind = 'invalid_response'; throw e; }
  return { text, model: r.model, stopReason: r.stop_reason, usage: { input: r.usage?.input_tokens ?? null, output: r.usage?.output_tokens ?? null } };
}

/** one image + instruction -> text (vision); used by "Create Character from Image" with the user's own key */
export async function vision(apiKey, { system, prompt, mime, b64, model, timeoutMs = 120000, maxTokens = 2000 }) {
  const r = await client(apiKey, timeoutMs).messages.create({
    model: model || ANTHROPIC.model, max_tokens: maxTokens, system,
    messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: mime, data: b64 } }, { type: 'text', text: prompt }] }],
  });
  if (r.stop_reason === 'refusal') { const e = new Error('The model declined to describe this image.'); e.kind = 'invalid_response'; throw e; }
  return { text: r.content.filter((b) => b.type === 'text').map((b) => b.text).join(''), model: r.model };
}

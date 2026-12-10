// BloxStashAIProviderRouter: the one place that decides which AI provider answers a request and what happens when it
// fails. Used by the PC app (ai-router.js) and the website (server/ai-router-hub.mjs). No storage and no network here:
// the caller supplies `call(providerId)` and keeps health, usage and logs.
//
// Rules:
//   - the chosen provider goes first; others are used only when automatic switching is ON and the member allowed them
//   - temporary rate limit: wait (Retry-After, else 2 s then 4 s) and try the same provider again, at most twice
//   - quota / credits / billing / key / model problems: never retry that provider; try the next allowed one
//   - a timeout, an interrupted stream or an unreadable answer: STOP. The provider may already have processed (and
//     charged) the request, so it is not sent again automatically, to it or to anyone else
export const STATUS = {
  rate_limit: 'Rate Limited', quota_exhausted: 'Quota Exhausted', billing_restricted: 'Billing Restriction', auth: 'Authentication Failed', forbidden: 'Authentication Failed',
  model_unavailable: 'Model Unavailable', not_found: 'Model Unavailable', unreachable: 'Provider Offline', provider_error: 'Provider Offline',
};
const SWITCH = new Set(['quota_exhausted', 'billing_restricted', 'auth', 'forbidden', 'model_unavailable', 'not_found', 'unreachable', 'provider_error', 'rate_limit', 'not_configured', 'too_large', 'limit']);
const MAX_WAIT_S = 15;
// how long a provider is skipped by automatic switching after such an error (a manual choice still calls it)
const BLOCK_MIN = { quota_exhausted: 60, billing_restricted: 60, auth: 60, forbidden: 60, model_unavailable: 30, not_found: 30 };

/** the real reason behind an error: not every HTTP 429 is "no credits" */
export function classify(e) {
  let kind = e?.kind || 'invalid_response';
  const msg = String(e?.message || '');
  let retryAfter = Number(e?.retryAfter) || null;
  const hint = msg.match(/(?:retry|try again) in\s*(?:(\d+)h)?\s*(?:(\d+)m(?!s))?\s*(\d+(?:\.\d+)?)?s?/i);
  if (!retryAfter && hint && (hint[1] || hint[2] || hint[3])) retryAfter = Math.ceil((Number(hint[1]) || 0) * 3600 + (Number(hint[2]) || 0) * 60 + (Number(hint[3]) || 0));
  // some providers word a per-minute limit as "quota": it clears by itself
  if (kind === 'quota_exhausted' && !/insufficient_quota|no credits|credits|per ?day|billing/i.test(msg) && (/per ?minute/i.test(msg) || (retryAfter && retryAfter <= 120))) kind = 'rate_limit';
  if (e?.status === 413 || /request too large/i.test(msg)) kind = 'too_large';
  if (/^Daily limit reached/.test(msg)) kind = 'limit'; // our own configured limit: nothing was sent
  return { kind, retryAfter, message: msg.slice(0, 300), status: e?.status || null };
}
export const statusLabel = (kind) => STATUS[kind] || 'Request Failed';
export const blockedUntil = (f, now = Date.now()) => {
  const min = BLOCK_MIN[f.kind];
  if (min) return now + min * 60000;
  if (f.kind === 'rate_limit' && f.retryAfter) return now + Math.min(f.retryAfter, 24 * 3600) * 1000;
  return 0;
};

export const DEFAULT_PREFS = { auto: false, primary: null, order: [], disabled: [], fallback: [], free: [], confirmPaid: true, maxPerDay: 0, maxTokens: 0, monthlyTokens: 0 };
export function cleanPrefs(b = {}, cur = DEFAULT_PREFS, ids = []) {
  const out = { ...DEFAULT_PREFS, ...cur };
  const list = (v) => [...new Set((Array.isArray(v) ? v : []).filter((x) => ids.includes(x)))];
  for (const k of ['auto', 'confirmPaid']) if (k in b) out[k] = !!b[k];
  if ('primary' in b) out.primary = ids.includes(b.primary) ? b.primary : null;
  for (const k of ['order', 'disabled', 'fallback', 'free']) if (k in b) out[k] = list(b[k]);
  for (const k of ['maxPerDay', 'maxTokens', 'monthlyTokens']) if (k in b) { const n = Math.round(Number(b[k]) || 0); out[k] = Math.max(0, Math.min(1e9, n)); }
  return out;
}

/**
 * Which providers may answer, in order. `available` = ids that have a key and that this member may use.
 * `requested` = a provider picked for this one request (manual choice). Returns { first, fallbacks, needConfirm }.
 */
export function plan({ prefs, available, requested = null, disabledByOwner = [] }) {
  const usable = (id) => !prefs.disabled.includes(id) && !disabledByOwner.includes(id);
  const ordered = [...new Set([...prefs.order, ...available])].filter((id) => available.includes(id));
  const first = requested || prefs.primary || ordered.find(usable) || null;
  const others = ordered.filter((id) => id !== first && usable(id) && prefs.fallback.includes(id));
  // "confirm before paid fallback": only providers the member marked as free of charge are used without asking
  const fallbacks = !prefs.auto ? [] : prefs.confirmPaid ? others.filter((id) => prefs.free.includes(id)) : others;
  const needConfirm = prefs.auto && prefs.confirmPaid ? others.filter((id) => !prefs.free.includes(id)) : [];
  return { first, fallbacks, needConfirm };
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * Runs one generation through the plan. call(id) returns the provider's result or throws { kind, ... }.
 * isBlocked(id) skips providers that just reported no quota etc. (never the one picked by hand).
 * Throws an error with .attempts (what happened to each provider) and .kind of the last failure.
 */
export async function route({ first, fallbacks = [], manual = false, call, isBlocked = async () => null, onFail = async () => {}, signal, sleep = sleepMs, maxWaitTotalMs = 25000 }) {
  const attempts = [];
  const started = Date.now();
  const fail = (kind, message) => Object.assign(new Error(message), { kind, attempts });
  if (!first) throw fail('not_configured', 'No AI provider is connected.');
  for (const [i, id] of [first, ...fallbacks].entries()) {
    const blocked = !(manual && i === 0) ? await isBlocked(id) : null;
    if (blocked) { attempts.push({ provider: id, kind: blocked.kind, skipped: true, message: blocked.message }); continue; }
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw fail('cancelled', 'The request was cancelled.');
      try {
        const result = await call(id);
        return { result, provider: id, requested: first, attempts, switched: id !== first };
      } catch (e) {
        const f = classify(e);
        attempts.push({ provider: id, kind: f.kind, message: f.message, retryAfter: f.retryAfter });
        const wait = f.retryAfter || 2 * 2 ** attempt;
        if (f.kind === 'rate_limit' && attempt < 2 && wait <= MAX_WAIT_S && Date.now() - started + wait * 1000 <= maxWaitTotalMs) { await sleep(wait * 1000); continue; }
        await onFail(id, f);
        if (!SWITCH.has(f.kind)) throw fail(f.kind, f.message);
        break; // next provider
      }
    }
  }
  const last = attempts.at(-1);
  throw fail(last?.kind || 'not_configured', last?.message || 'No permitted provider is available right now.');
}

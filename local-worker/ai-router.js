// The PC app's side of the AI provider router: switching settings, provider health from real errors and a short request
// log, kept in video-engine/ai-router.json (no keys, no prompts). The decisions are in ai-router-core.js.
import path from 'node:path';
import { ENGINE, readJSON, writeJSON, now } from './projects.js';
import { TEXT_PROVIDERS, chatFull } from './ai-providers.js';
import { publicProviders, updateMeta } from './secrets.js';
import { route, plan, cleanPrefs, blockedUntil, statusLabel, DEFAULT_PREFS } from './ai-router-core.js';

const FILE = path.join(ENGINE, 'ai-router.json');
const load = () => ({ prefs: {}, health: {}, log: [], ...readJSON(FILE, {}) });
const who = (ns) => ns || 'pc';
const IDS = Object.keys(TEXT_PROVIDERS);
const nameOf = (id) => TEXT_PROVIDERS[id]?.name || id;

export function routerPrefs(ns = null) {
  const prov = publicProviders(ns).providers;
  const primary = IDS.find((id) => prov[id]?.isDefault) || null; // "default provider" and "primary" are the same thing
  return { ...cleanPrefs(load().prefs[who(ns)] || {}, DEFAULT_PREFS, IDS), primary };
}
export function saveRouterPrefs(b, ns = null) {
  const prov = publicProviders(ns).providers;
  if ('primary' in b) {
    if (b.primary && !prov[b.primary]?.saved) throw Object.assign(new Error('Save a key for that provider first.'), { code: 409 });
    for (const id of IDS) if (prov[id]?.isDefault && id !== b.primary) updateMeta(id, { isDefault: false }, ns);
    if (b.primary) updateMeta(b.primary, { isDefault: true }, ns);
  }
  const s = load();
  s.prefs[who(ns)] = cleanPrefs(b, s.prefs[who(ns)] || DEFAULT_PREFS, IDS);
  writeJSON(FILE, s);
  return routerView(ns);
}

const healthOf = (ns, id) => load().health[`${who(ns)}:${id}`] || null;
function setHealth(ns, id, h) { const s = load(); if (h) s.health[`${who(ns)}:${id}`] = h; else delete s.health[`${who(ns)}:${id}`]; writeJSON(FILE, s); }
export const clearHealth = (id, ns = null) => { if (healthOf(ns, id)) setHealth(ns, id, null); };
function record(row) { const s = load(); s.log = [{ at: now(), ...row }, ...s.log].slice(0, 200); writeJSON(FILE, s); }

const available = (ns) => { const prov = publicProviders(ns).providers; return IDS.filter((id) => prov[id]?.saved).sort((a, b) => (prov[b].status?.state === 'connected') - (prov[a].status?.state === 'connected')); };

export function routerView(ns = null) {
  const prov = publicProviders(ns).providers, log = load().log.filter((r) => r.user === who(ns));
  const providers = {};
  for (const id of IDS) {
    const p = prov[id] || {}, h = healthOf(ns, id), ok = log.find((r) => r.used === id && r.status === 'completed');
    let status = 'Not Connected';
    if (p.saved) status = h ? statusLabel(h.kind) : p.status?.state === 'failed' ? statusLabel(p.status.kind) : p.status?.state === 'connected' || ok ? 'Connected' : 'Saved, not tested';
    providers[id] = { name: nameOf(id), configured: !!p.saved, status, detail: (p.saved && h?.message) || null, lastSuccess: ok?.at || null };
  }
  return { prefs: routerPrefs(ns), providers, recent: log.slice(0, 10), quota: 'Providers do not report remaining credits here: status comes from their real answers to your requests.' };
}

/**
 * One generation. system may be a function of the provider id (each gets instructions that fit it).
 * requested = provider picked by hand. Throws the provider's kind, with .attempts and .alternatives.
 */
export async function generate({ system, user, task, projectId = null, requested = null, signal, ns = null, onDelta = null, onProvider = null, json = true, maxTokens, timeoutMs }) {
  const prefs = routerPrefs(ns), avail = available(ns);
  if (requested === 'auto') requested = null;
  const p = plan({ prefs, available: avail, requested });
  const month = new Date().toISOString().slice(0, 7);
  const used = load().log.filter((r) => r.user === who(ns) && r.at.startsWith(month)).reduce((n, r) => n + (r.input || 0) + (r.output || 0), 0);
  const base = { user: who(ns), task, projectId, requested: p.first };
  try {
    const out = await route({
      first: p.first, fallbacks: p.fallbacks, manual: !!requested, signal, nameOf,
      isBlocked: async (id) => { const h = healthOf(ns, id); return h && h.until > Date.now() ? { kind: h.kind, message: `Skipped: ${statusLabel(h.kind)} a moment ago.` } : null; },
      onFail: async (id, f) => { if (!['limit', 'not_configured', 'cancelled'].includes(f.kind)) setHealth(ns, id, { kind: f.kind, message: f.message, until: blockedUntil(f), at: now() }); },
      call: async (id) => {
        if (!avail.includes(id)) throw Object.assign(new Error(`${nameOf(id)} has no saved key.`), { kind: 'not_configured' });
        if (prefs.monthlyTokens > 0 && used >= prefs.monthlyTokens) throw Object.assign(new Error(`Your monthly limit of ${prefs.monthlyTokens} reported tokens is reached.`), { kind: 'limit' });
        onProvider?.(id);
        const cap = prefs.maxTokens && maxTokens ? Math.min(prefs.maxTokens, maxTokens) : prefs.maxTokens || maxTokens;
        return chatFull(id, { system: typeof system === 'function' ? system(id) : system, user, signal, ns, onDelta, json, model: publicProviders(ns).providers[id]?.model || undefined, ...(cap ? { maxTokens: cap } : {}), ...(timeoutMs ? { timeoutMs } : {}) });
      },
    });
    clearHealth(out.provider, ns);
    record({ ...base, used: out.provider, model: out.result.model, status: 'completed', attempts: out.attempts, input: out.result.usage?.input ?? null, output: out.result.usage?.output ?? null });
    return { text: out.result.text, model: out.result.model, usage: out.result.usage, provider: out.provider, requested: p.first, switched: out.switched, attempts: out.attempts };
  } catch (e) {
    record({ ...base, status: e.kind === 'cancelled' ? 'cancelled' : 'failed', kind: e.kind, attempts: e.attempts || [] });
    const tried = new Set((e.attempts || []).map((a) => a.provider)), view = routerView(ns);
    const alternatives = available(ns).filter((id) => !tried.has(id)).map((id) => ({ id, name: nameOf(id), status: view.providers[id].status, needsOk: p.needConfirm.includes(id) }));
    throw Object.assign(e, { alternatives, requested: p.first });
  }
}

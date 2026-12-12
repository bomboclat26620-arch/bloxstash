// The website's side of the AI provider router: member preferences, provider health from real errors, a request log
// without secrets, workspace limits set by the owner, and who may use the third-party gateway.
// The gateway belongs to the owner. Admins get it only when the owner grants it; nobody else ever sees it.
import crypto from 'node:crypto';
import { OPENAI_COMPATIBLE } from '../local-worker/ai-providers.js';
import { route, plan, classify, cleanPrefs, blockedUntil, statusLabel, DEFAULT_PREFS } from '../local-worker/ai-router-core.js';

export const ROUTER_SCHEMA = `
CREATE TABLE IF NOT EXISTS ai_health (user_id TEXT NOT NULL, provider TEXT NOT NULL, kind TEXT NOT NULL, message TEXT, until_ms TEXT, at TEXT NOT NULL, PRIMARY KEY (user_id, provider));
CREATE TABLE IF NOT EXISTS ai_log (id TEXT PRIMARY KEY, at TEXT NOT NULL, user_id TEXT NOT NULL, project_id TEXT, task TEXT NOT NULL, requested TEXT, used TEXT, model TEXT,
  status TEXT NOT NULL, kind TEXT, attempts TEXT, input_tokens INTEGER, output_tokens INTEGER);
CREATE INDEX IF NOT EXISTS ai_log_user ON ai_log(user_id, at);
CREATE TABLE IF NOT EXISTS ai_relay (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, provider TEXT NOT NULL, request TEXT NOT NULL, state TEXT NOT NULL, result TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`;

const err = (code, message) => Object.assign(new Error(message), { code });
const now = () => new Date().toISOString();
export const NORMAL = [...Object.keys(OPENAI_COMPATIBLE), 'gemini', 'anthropic'];

export function makeRouterHub({ db, metaGet, metaSet, prefsGet, prefsSet, keyFor, names, callProvider, gwHub, isOwner }) {
  // ---- gateway permission (checked on every call, so a revoke takes effect at once)
  const gatewayAdmins = async () => metaGet('gatewayAdmins', []);
  const mayGateway = async (u) => isOwner(u) || (u.role === 'admin' && (await gatewayAdmins()).includes(u.id));
  const gatewayRules = async () => ({ fallback: false, priority: 'last', maxPerDay: 0, ...(await metaGet('gatewayRouter', {})) });
  const workspace = async () => ({ disabled: [], autoAllowed: true, memberMaxPerDay: 0, ...(await metaGet('aiWorkspace', {})) });
  const idsFor = async (u) => [...NORMAL, ...((await mayGateway(u)) ? ['gateway'] : [])];

  async function prefsOf(u) {
    const p = await prefsGet(u), ids = await idsFor(u);
    return cleanPrefs({ ...(p.router || {}), ...(p.router ? {} : { primary: p.textProvider || null }) }, DEFAULT_PREFS, ids);
  }
  async function savePrefs(u, b) {
    if (u.role === 'viewer') throw err(403, 'Viewers cannot change AI settings.');
    const ids = await idsFor(u);
    if (ids.indexOf('gateway') < 0 && [b.primary, ...(b.order || []), ...(b.free || [])].includes('gateway')) throw err(403, 'You do not have access to that provider.');
    const next = cleanPrefs(b, await prefsOf(u), ids);
    await prefsSet(u, { router: next, textProvider: next.primary });
    return next;
  }

  /** ids this member can really use now: a saved key (own or shared by the owner), or the permitted gateway */
  async function available(u, prefs) {
    const out = [];
    for (const id of NORMAL) if (await keyFor(u, id)) out.push(id);
    if (await mayGateway(u) && await gwHub.pick(u)) {
      const g = await gatewayRules();
      // the gateway takes part only when picked as primary by a permitted user, or when gateway fallback is enabled
      if (g.fallback || prefs.primary === 'gateway') out[g.priority === 'first' ? 'unshift' : 'push']('gateway');
    }
    return out;
  }

  const healthOf = async (u, id) => db.one('SELECT * FROM ai_health WHERE user_id=$1 AND provider=$2', [u.id, id]);
  const clearHealth = (u, id) => db.q('DELETE FROM ai_health WHERE user_id=$1 AND provider=$2', [u.id, id]);
  async function setHealth(u, id, f) {
    await db.q('INSERT INTO ai_health(user_id,provider,kind,message,until_ms,at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (user_id,provider) DO UPDATE SET kind=excluded.kind, message=excluded.message, until_ms=excluded.until_ms, at=excluded.at',
      [u.id, id, f.kind, f.message, String(blockedUntil(f)), now()]);
  }
  const countSince = async (u, id, since) => Number((await db.one('SELECT COUNT(*) AS n FROM ai_log WHERE user_id=$1 AND used=$2 AND at >= $3', [u.id, id, since])).n);
  /** configured limits; returns the reason a provider may not be called now, or null */
  async function limitReason(u, id, prefs) {
    const day = `${now().slice(0, 10)}T00:00:00.000Z`;
    const ws = await workspace(), g = await gatewayRules();
    const max = Math.min(...[prefs.maxPerDay, !isOwner(u) ? ws.memberMaxPerDay : 0, id === 'gateway' ? g.maxPerDay : 0].filter((n) => n > 0), Infinity);
    if (max !== Infinity && await countSince(u, id, day) >= max) return `Your limit of ${max} requests a day to ${names[id]} is reached.`;
    if (prefs.monthlyTokens > 0) {
      const t = await db.one('SELECT COALESCE(SUM(input_tokens),0) + COALESCE(SUM(output_tokens),0) AS n FROM ai_log WHERE user_id=$1 AND at >= $2', [u.id, `${now().slice(0, 7)}-01T00:00:00.000Z`]);
      if (Number(t.n) >= prefs.monthlyTokens) return `Your monthly limit of ${prefs.monthlyTokens} reported tokens is reached.`;
    }
    return null;
  }

  /** a provider picked by hand must be one this member may use */
  async function assertAllowed(u, requested) {
    if (!requested || requested === 'auto') return;
    if (!(await idsFor(u)).includes(requested)) throw err(403, 'You do not have access to that provider.');
    if ((await workspace()).disabled.includes(requested)) throw err(403, `The owner has turned ${names[requested]} off for this workspace.`);
  }
  /**
   * One generation for a member. requested = provider picked by hand for this request.
   * validate(text) must throw { kind } for an unusable answer. Every outcome is logged without secrets.
   */
  async function generate(u, { system, user, task, projectId = null, requested = null, signal }) {
    const prefs = await prefsOf(u), ws = await workspace();
    if (requested === 'auto') requested = null;
    await assertAllowed(u, requested);
    const avail = await available(u, prefs);
    if (requested === 'gateway' && !avail.includes('gateway') && await gwHub.pick(u)) avail.push('gateway'); // picked by hand
    const effective = { ...prefs, auto: prefs.auto && ws.autoAllowed };
    const p = plan({ prefs: effective, available: avail, requested, disabledByOwner: ws.disabled });
    // a chosen provider without a key is reported, never silently replaced (automatic switching may move on from it)
    const record = async (row) => db.q('INSERT INTO ai_log(id,at,user_id,project_id,task,requested,used,model,status,kind,attempts,input_tokens,output_tokens) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
      [crypto.randomUUID(), now(), u.id, projectId, task, p.first, row.used || null, row.model || null, row.status, row.kind || null, JSON.stringify(row.attempts || []).slice(0, 4000), row.input ?? null, row.output ?? null]);
    try {
      const out = await route({
        first: p.first, fallbacks: p.fallbacks, manual: !!requested, signal, nameOf: (id) => names[id] || id,
        isBlocked: async (id) => { const h = await healthOf(u, id); return h && Number(h.until_ms) > Date.now() ? { kind: h.kind, message: `Skipped: ${statusLabel(h.kind)} a moment ago.` } : null; },
        onFail: async (id, f) => { if (!['limit', 'not_configured', 'cancelled'].includes(f.kind)) await setHealth(u, id, f); },
        call: async (id) => {
          if (!avail.includes(id)) throw Object.assign(new Error(`${names[id]} has no saved key here.`), { kind: 'not_configured' });
          const stop = await limitReason(u, id, prefs);
          if (stop) throw Object.assign(new Error(stop), { kind: 'limit' });
          return callProvider(u, id, { system: typeof system === 'function' ? system(id) : system, user, signal, maxTokens: prefs.maxTokens || undefined });
        },
      });
      await clearHealth(u, out.provider);
      await record({ used: out.provider, model: out.result.model, status: 'completed', attempts: out.attempts, input: out.result.usage?.input, output: out.result.usage?.output });
      return { text: out.result.text, model: out.result.model, provider: out.provider, requested: p.first, switched: out.switched, attempts: out.attempts, scope: out.result.scope };
    } catch (e) {
      if (e.code && Number.isInteger(e.code)) throw e;
      await record({ status: e.kind === 'cancelled' ? 'cancelled' : 'failed', kind: e.kind, attempts: e.attempts });
      // what the member may choose next (only providers they can use, never revealing the gateway to others)
      const tried = new Set((e.attempts || []).map((a) => a.provider));
      const alternatives = [];
      for (const id of await available(u, { ...prefs, primary: 'gateway' })) {
        if (tried.has(id) || ws.disabled.includes(id)) continue;
        const h = await healthOf(u, id);
        alternatives.push({ id, name: names[id], status: h && Number(h.until_ms) > Date.now() ? statusLabel(h.kind) : 'Connected', needsOk: p.needConfirm.includes(id) });
      }
      throw Object.assign(e, { alternatives, requested: p.first, needConfirm: p.needConfirm });
    }
  }

  /** each provider's real state for this member: from keys, the last real error, and the last real test */
  async function statuses(u) {
    const prefs = await prefsOf(u), ws = await workspace(), out = {};
    for (const id of await idsFor(u)) {
      let has, tested = null;
      if (id === 'gateway') { const g = await gwHub.pick(u); has = !!g; tested = g?.row.status ? JSON.parse(g.row.status) : null; }
      else { const k = await keyFor(u, id); has = !!k; const row = await db.one('SELECT status FROM user_keys WHERE user_id=$1 AND provider=$2', [u.id, id]); tested = row?.status ? JSON.parse(row.status) : null; }
      const h = await healthOf(u, id);
      const ok = await db.one("SELECT at FROM ai_log WHERE user_id=$1 AND used=$2 AND status='completed' ORDER BY at DESC LIMIT 1", [u.id, id]);
      let status = 'Not Connected';
      if (has) status = h ? statusLabel(h.kind) : tested?.state === 'failed' ? statusLabel(tested.kind) : tested?.state === 'connected' || ok ? 'Connected' : 'Saved, not tested';
      out[id] = { name: names[id], configured: has, status, detail: has ? h?.message || tested?.detail || null : null, since: h?.at || null, lastSuccess: ok?.at || null, disabledByOwner: ws.disabled.includes(id) };
    }
    return out;
  }
  async function view(u) {
    const ws = await workspace();
    return { prefs: await prefsOf(u), providers: await statuses(u), autoAllowed: ws.autoAllowed, gateway: await mayGateway(u),
      quota: 'Providers do not report remaining credits here: status comes from their real answers to your requests.' };
  }

  // ---- owner: workspace rules, gateway permissions, history
  async function management(u) {
    if (!isOwner(u)) throw err(403, 'Only the owner manages AI providers.');
    const admins = await db.q("SELECT id, name, email FROM users WHERE role='admin' AND disabled=0 ORDER BY name");
    const granted = await gatewayAdmins();
    const totals = await db.q('SELECT used, status, COUNT(*) AS n, COALESCE(SUM(input_tokens),0) AS i, COALESCE(SUM(output_tokens),0) AS o FROM ai_log GROUP BY used, status');
    const errors = await db.q("SELECT l.at, l.task, l.requested, l.used, l.kind, l.status, l.attempts, us.name FROM ai_log l JOIN users us ON us.id=l.user_id WHERE l.status <> 'completed' OR l.attempts <> '[]' ORDER BY l.at DESC LIMIT 25");
    return { workspace: await workspace(), gatewayRules: await gatewayRules(), providers: await statuses(u), prefs: await prefsOf(u), names,
      admins: admins.map((a) => ({ ...a, gateway: granted.includes(a.id) })),
      totals: totals.map((t) => ({ provider: t.used, status: t.status, requests: Number(t.n), inputTokens: Number(t.i), outputTokens: Number(t.o) })),
      errors: errors.map((e) => ({ at: e.at, who: e.name, task: e.task, requested: e.requested, used: e.used, status: e.status, attempts: JSON.parse(e.attempts || '[]') })) };
  }
  async function saveManagement(u, b) {
    if (!isOwner(u)) throw err(403, 'Only the owner manages AI providers.');
    const ws = await workspace();
    if ('disabled' in b) ws.disabled = (Array.isArray(b.disabled) ? b.disabled : []).filter((x) => [...NORMAL, 'gateway'].includes(x));
    if ('autoAllowed' in b) ws.autoAllowed = !!b.autoAllowed;
    if ('memberMaxPerDay' in b) ws.memberMaxPerDay = Math.max(0, Math.round(Number(b.memberMaxPerDay) || 0));
    await metaSet('aiWorkspace', ws);
    if (b.gatewayRules) {
      const g = await gatewayRules();
      if ('fallback' in b.gatewayRules) g.fallback = !!b.gatewayRules.fallback;
      if ('priority' in b.gatewayRules) g.priority = b.gatewayRules.priority === 'first' ? 'first' : 'last';
      if ('maxPerDay' in b.gatewayRules) g.maxPerDay = Math.max(0, Math.round(Number(b.gatewayRules.maxPerDay) || 0));
      await metaSet('gatewayRouter', g);
    }
    if (Array.isArray(b.gatewayAdmins)) {
      const real = (await db.q("SELECT id FROM users WHERE role='admin'")).map((r) => r.id);
      await metaSet('gatewayAdmins', b.gatewayAdmins.filter((x) => real.includes(x)));
    }
    return management(u);
  }
  return { generate, assertAllowed, view, savePrefs, prefsOf, mayGateway, management, saveManagement, clearHealth, statuses };
}

// The website's third-party inference gateway: one workspace gateway for the owner (and admins the owner grants), and
// a network guard. The server calls addresses that people type, so it only ever connects to public https addresses (checked at
// connect time, so a DNS answer cannot be swapped for an internal one), and never follows redirects.
// Storage: one row in user_keys (provider "gateway"); the whole bundle (key, secret header values, settings) is
// encrypted with the same AES-256-GCM key as the other provider keys. Nothing secret is ever sent to a browser.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { Readable } from 'node:stream';
import { PROTOCOLS, AUTH_SCHEMES, DEFAULTS, validateSettings, gatewayCall, gatewayModels, gatewayTest, gwError } from '../local-worker/gateway-core.js';

const err = (code, message, kind) => Object.assign(new Error(message), { code, ...(kind ? { kind } : {}) });
const BLOCK = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) BLOCK.addSubnet(a, p, 'ipv4');
// IPv6: only global unicast (2000::/3) is accepted, minus the ranges that tunnel to IPv4 or are documentation
const GLOBAL6 = new net.BlockList(); GLOBAL6.addSubnet('2000::', 3, 'ipv6');
for (const [a, p] of [['2001::', 32], ['2001:db8::', 32], ['2002::', 16]]) BLOCK.addSubnet(a, p, 'ipv6');
export function isPublicAddress(ip) {
  const v = net.isIP(ip);
  if (v === 4) return !BLOCK.check(ip, 'ipv4');
  if (v === 6) return GLOBAL6.check(ip, 'ipv6') && !BLOCK.check(ip, 'ipv6');
  return false;
}
const hostOf = (u) => u.hostname.replace(/^\[|\]$/g, '');
const REFUSED = 'That address is private or internal. The website only connects to public https addresses. A gateway on your own PC can only be used in the PC app.';

/** testOrigin: one local origin allowed in the local test emulator only (never set on Vercel) */
export function makeSafeFetch({ testOrigin = null } = {}) {
  const check = (url) => {
    const u = new URL(url);
    if (testOrigin && u.origin === testOrigin) return { u, test: true };
    if (u.protocol !== 'https:') throw gwError('invalid_endpoint', 'A gateway on the website must use https://.');
    const h = hostOf(u).toLowerCase();
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || (net.isIP(h) && !isPublicAddress(h))) throw gwError('invalid_endpoint', REFUSED);
    return { u, test: false };
  };
  const lookup = (hostname, options, cb) => dns.lookup(hostname, { all: true }, (e, list) => {
    if (e) return cb(e);
    if (!list.length || list.some((a) => !isPublicAddress(a.address))) return cb(gwError('invalid_endpoint', REFUSED));
    return options?.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
  });
  const safeFetch = (url, { method = 'GET', headers = {}, body, signal } = {}) => new Promise((resolve, reject) => {
    let c; try { c = check(url); } catch (e) { reject(e); return; }
    const mod = c.u.protocol === 'https:' ? https : http;
    const req = mod.request(c.u, { method, headers: { ...headers, ...(body ? { 'content-length': Buffer.byteLength(body) } : {}) }, signal, ...(c.test ? {} : { lookup }) }, (res) => {
      let size = 0;
      res.on('data', (d) => { size += d.length; if (size > 4e6) res.destroy(new Error('answer too large')); });
      const h = new Headers(); for (const [k, v] of Object.entries(res.headers)) if (typeof v === 'string') h.set(k, v);
      const status = res.statusCode >= 200 && res.statusCode <= 599 ? res.statusCode : 502;
      resolve(new Response([204, 205, 304].includes(status) ? null : Readable.toWeb(res), { status, headers: h }));
    });
    req.on('error', reject);
    req.end(body);
  });
  safeFetch.check = check;
  return safeFetch;
}

export function makeGatewayHub({ db, enc, dec, may, testOrigin = null }) {
  // One workspace gateway, stored under the owner's account. may(u) = owner, or an admin the owner granted it: it is
  // asked on every call. Members get no data and no requests from here.
  const fetcher = makeSafeFetch({ testOrigin });
  const now = () => new Date().toISOString();
  const unpack = (row) => { if (!row) return null; try { const b = JSON.parse(dec(row.secret)); return { row, key: b.key || '', secretHeaders: b.secretHeaders || {}, config: { ...DEFAULTS, ...(b.config || {}) } }; } catch { return null; } };
  const ownerId = async () => (await db.one("SELECT id FROM users WHERE role='owner'"))?.id || null;
  const stored = async () => unpack(await db.one("SELECT k.* FROM user_keys k JOIN users u ON u.id=k.user_id WHERE k.provider='gateway' AND u.role='owner'", []));
  const need = async (u) => { if (!(await may(u))) throw err(403, 'You do not have access to this.'); };

  /** the gateway for a request, or null when this member may not use it or none is set up */
  async function pick(u) { if (!(await may(u))) return null; const g = await stored(); return g?.key ? { ...g, scope: 'workspace' } : null; }

  async function view(u) {
    await need(u);
    const g = await stored(), c = g?.config || DEFAULTS;
    return {
      saved: !!g?.key, keyLast4: g?.key ? g.row.last4 : null, status: g?.row.status ? JSON.parse(g.row.status) : null, lastConnected: c.lastConnected || null,
      base: c.base, path: c.path, modelsPath: c.modelsPath, protocol: c.protocol, authScheme: c.authScheme, customHeader: c.customHeader, model: c.model, maxTokens: c.maxTokens,
      temperature: c.temperature, stream: !!c.stream, anthropicVersion: c.anthropicVersion, timeoutSeconds: c.timeoutSeconds || 55,
      headers: (c.headers || []).map((h) => ({ name: h.name, secret: h.secret, value: h.secret ? null : h.value, saved: h.secret ? !!g?.secretHeaders[h.name.toLowerCase()] : true })),
      protocols: PROTOCOLS, authSchemes: AUTH_SCHEMES,
    };
  }

  async function store(bundle, { status, model, last4 }) {
    const id = await ownerId(); if (!id) throw err(409, 'There is no owner account yet.');
    await db.q("INSERT INTO user_keys(user_id,provider,secret,last4,model,shared,status,updated_at) VALUES($1,'gateway',$2,$3,$4,0,$5,$6) ON CONFLICT (user_id,provider) DO UPDATE SET secret=excluded.secret, last4=excluded.last4, model=excluded.model, shared=0, status=excluded.status, updated_at=excluded.updated_at",
      [id, enc(JSON.stringify(bundle)), last4, model || null, status, now()]);
  }

  async function save(u, b) {
    await need(u);
    const cur = await stored();
    const current = cur?.config || DEFAULTS;
    const next = validateSettings(b, current);
    if (!next.base) throw err(400, 'Enter the gateway base URL.');
    try { fetcher.check(next.base); } catch (e) { throw err(400, e.message); }
    if ('timeoutSeconds' in b) next.timeoutSeconds = Math.max(5, Math.min(55, Math.round(Number(b.timeoutSeconds) || 55))); // a web request is cut off at 60 s
    let key = cur?.key || '';
    if (typeof b.key === 'string' && b.key.trim()) { if (b.key.trim().length > 600 || /[\r\n]/.test(b.key)) throw err(400, 'The gateway API key is not valid text.'); key = b.key.trim(); }
    const secretHeaders = {};
    for (const h of next.headers || []) if (h.secret) { const v = h.value || cur?.secretHeaders[h.name.toLowerCase()]; if (v) secretHeaders[h.name.toLowerCase()] = v; }
    next.headers = (next.headers || []).map((h) => ({ name: h.name, secret: h.secret, ...(h.secret ? {} : { value: h.value }) }));
    // a saved key is tied to the address it was typed for: moving the gateway means typing the key again
    if (cur?.key && !b.key && new URL(next.base).origin !== new URL(current.base || next.base).origin) throw err(400, 'The gateway address changed: type the API key again, so a saved key is never sent to a new address by mistake.');
    const same = cur && JSON.stringify({ ...current, lastConnected: undefined }) === JSON.stringify({ ...next, lastConnected: undefined }) && key === cur.key;
    await store({ key, secretHeaders, config: next }, { status: same ? cur.row.status : null, model: next.model, last4: key.slice(-4) });
    return view(u);
  }

  async function deleteKey(u) {
    await need(u);
    const cur = await stored(); if (!cur) return view(u);
    await store({ key: '', secretHeaders: {}, config: cur.config }, { status: null, model: cur.config.model, last4: '' });
    return view(u);
  }

  async function test(u, model) {
    await need(u);
    const g = await pick(u); if (!g) throw err(400, 'Save a gateway URL and API key first.');
    const result = await gatewayTest(g.config, g.key, g.secretHeaders, { model: model || undefined, fetcher });
    if (result.state === 'connected') g.config.lastConnected = result.at;
    await store({ key: g.key, secretHeaders: g.secretHeaders, config: g.config }, { status: JSON.stringify(result), model: g.config.model, last4: g.row.last4 });
    return result;
  }

  async function models(u) { await need(u); const g = await pick(u); if (!g) throw err(400, 'Save a gateway URL and API key first.'); return gatewayModels(g.config, g.key, g.secretHeaders, { fetcher }); }

  /** one text request through the gateway, for a permitted user only */
  async function chat(u, { system, user, signal, maxTokens }) {
    const g = await pick(u); if (!g) throw gwError('not_configured', 'That provider is not available to you.');
    const r = await gatewayCall(g.config, g.key, g.secretHeaders, { system, user, signal, maxTokens: maxTokens ? Math.min(maxTokens, g.config.maxTokens) : g.config.maxTokens, timeoutMs: (g.config.timeoutSeconds || 55) * 1000, fetcher });
    return { text: r.text, model: r.model, usage: r.usage, scope: g.scope };
  }

  return { view, save, deleteKey, test, models, chat, pick };
}

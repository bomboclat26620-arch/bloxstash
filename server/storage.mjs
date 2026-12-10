// Video/file storage for the online hub.
// Supabase Storage (Free: 1 GB in all, 50 MB per file, private bucket) when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set: the render agent
// uploads straight to Supabase with one-time signed upload URLs, and people download with short-lived signed URLs, so
// videos never pass through the hub (Vercel bandwidth stays small). Endpoints as in supabase/storage-js.
// Without Supabase (testing on this PC): a local folder, with HMAC-signed URLs served by the hub itself.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function makeStorage({ url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY, bucket = 'bloxstash', localDir, publicOrigin, secret }) {
  if (url && key) {
    const base = url.replace(/\/$/, '') + '/storage/v1';
    // new Supabase secret keys (sb_secret_...) are not JWTs: send them as apikey only; legacy service_role JWTs go in both
    const H = key.startsWith('sb_') ? { apikey: key } : { Authorization: `Bearer ${key}`, apikey: key };
    // what kind of key this is (never logged): sb_secret_ / sb_publishable_ / legacy JWT with a role claim
    const keyKind = key.startsWith('sb_secret_') ? 'secret' : key.startsWith('sb_publishable_') ? 'publishable' : (() => { try { return JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()).role === 'service_role' ? 'secret' : 'anon'; } catch { return 'unknown'; } })();
    const call = async (p, opt = {}) => {
      const r = await fetch(base + p, { ...opt, headers: { ...H, 'Content-Type': 'application/json', ...(opt.headers || {}) } });
      const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* text */ }
      if (!r.ok) throw Object.assign(new Error(`Storage ${r.status}: ${(j && (j.message || j.error)) || t.slice(0, 160)}`), { status: r.status });
      return j;
    };
    return {
      kind: 'supabase',
      // the bucket is made on first start; a wrong key type is named instead of failing later on every upload
      async init() {
        if (keyKind === 'publishable' || keyKind === 'anon') throw new Error(`SUPABASE_SERVICE_ROLE_KEY is the ${keyKind === 'anon' ? 'anon (public)' : 'publishable'} key. Use the secret key (sb_secret_...) or the legacy service_role key from Supabase > Project Settings > API Keys.`);
        try { await call(`/bucket/${bucket}`); return; } catch (e) { if (e.status !== 400 && e.status !== 404) throw e; }
        await call('/bucket', { method: 'POST', body: JSON.stringify({ id: bucket, name: bucket, public: false, file_size_limit: 50 * 1024 * 1024 }) });
      },
      async uploadUrl(p) { const d = await call(`/object/upload/sign/${bucket}/${p}`, { method: 'POST', headers: { 'x-upsert': 'true' }, body: '{}' }); return { url: base + d.url, method: 'PUT' }; },
      async downloadUrl(p, name, seconds = 3600) { const d = await call(`/object/sign/${bucket}/${p}`, { method: 'POST', body: JSON.stringify({ expiresIn: seconds }) }); return encodeURI(base + d.signedURL) + (name ? `&download=${encodeURIComponent(name)}` : ''); },
      async remove(paths) { if (paths.length) await call(`/object/${bucket}`, { method: 'DELETE', body: JSON.stringify({ prefixes: paths }) }); },
      async usage() { return null; },
      // server-side write (backups): goes straight to the private bucket
      async get(p) { const r = await fetch(`${base}/object/${bucket}/${p}`, { headers: H }); if (!r.ok) throw Object.assign(new Error(`Storage ${r.status}: could not read the file`), { status: r.status }); return Buffer.from(await r.arrayBuffer()); },
      async put(p, data, type = 'application/json') { const r = await fetch(`${base}/object/${bucket}/${p}`, { method: 'POST', headers: { ...H, 'Content-Type': type, 'x-upsert': 'true' }, body: data }); if (!r.ok) throw new Error(`Storage ${r.status}: ${(await r.text()).slice(0, 160)}`); },
      async ping() { const t = Date.now(); await call(`/bucket/${bucket}`); return Date.now() - t; },
    };
  }
  // ---- local folder (testing)
  fs.mkdirSync(localDir, { recursive: true });
  const sign = (p, exp) => crypto.createHmac('sha256', secret).update(`${p}|${exp}`).digest('hex');
  const safe = (p) => { const f = path.resolve(localDir, p); if (!f.startsWith(path.resolve(localDir) + path.sep)) throw new Error('bad path'); return f; };
  return {
    kind: 'local',
    async init() {},
    async uploadUrl(p) { const exp = Date.now() + 3600e3; return { url: `${publicOrigin}/_store/up/${p}?exp=${exp}&sig=${sign('up:' + p, exp)}`, method: 'PUT' }; },
    async downloadUrl(p, name, seconds = 3600) { const exp = Date.now() + seconds * 1000; return `${publicOrigin}/_store/dl/${p}?exp=${exp}&sig=${sign('dl:' + p, exp)}${name ? `&name=${encodeURIComponent(name)}` : ''}`; },
    async remove(paths) { for (const p of paths) fs.rmSync(safe(p), { recursive: true, force: true }); },
    async get(p) { return fs.readFileSync(safe(p)); },
    async put(p, data) { const f = safe(p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); },
    async ping() { return 0; },
    // the hub calls this for /_store/... requests (local testing only)
    async serve(req, res, url) {
      const m = url.pathname.match(/^\/_store\/(up|dl)\/(.+)$/);
      const p = m && decodeURIComponent(m[2]);
      const exp = Number(url.searchParams.get('exp')), sig = url.searchParams.get('sig') || '';
      const want = m && sign(`${m[1]}:${p}`, exp);
      if (!m || exp < Date.now() || sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) { res.writeHead(403); return res.end('link expired or invalid'); }
      const f = safe(p);
      if (m[1] === 'up') { fs.mkdirSync(path.dirname(f), { recursive: true }); const out = fs.createWriteStream(f); req.pipe(out); out.on('finish', () => { res.writeHead(200); res.end('{}'); }); return undefined; }
      if (!fs.existsSync(f)) { res.writeHead(404); return res.end('missing'); }
      const name = url.searchParams.get('name');
      res.writeHead(200, { 'Content-Length': fs.statSync(f).size, 'Content-Type': f.endsWith('.mp4') ? 'video/mp4' : f.endsWith('.png') ? 'image/png' : f.endsWith('.jpg') ? 'image/jpeg' : 'application/octet-stream', ...(name ? { 'Content-Disposition': `attachment; filename="${name.replace(/[^\w.\- ]/g, '')}"` } : {}) });
      fs.createReadStream(f).pipe(res); return undefined;
    },
  };
}

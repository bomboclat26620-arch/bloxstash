import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

// Same-origin proxy from the Vite dev server to the local BloxStash video worker (127.0.0.1:5200). The browser never
// sees the worker token: it is read from video-engine/.worker-token here and added to the forwarded request. Only
// same-origin requests to this dev server's own host are forwarded (blocks other websites and DNS rebinding).
export function bridgeProxy({ port, match, strip = '', tokenFile, header, name, down, publicGet = null }) {
  return {
    name,
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!match(req.url)) return next();
        const host = req.headers.host || '';
        const allowedHosts = new Set([`127.0.0.1:${server.config.server.port}`, `localhost:${server.config.server.port}`]);
        const origin = req.headers.origin;
        const site = req.headers['sec-fetch-site'];
        const deny = (code, error) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ error })); };
        // OAuth provider redirects and Meta's media fetch arrive cross-site (and via a public host): only these GET paths,
        // protected by single-use OAuth state / expiring signed tokens, skip the same-origin checks.
        const isPublic = publicGet && req.method === 'GET' && publicGet.test(req.url);
        if (!isPublic && !allowedHosts.has(host)) return deny(421, 'wrong host');
        if (!isPublic && origin && !allowedHosts.has(origin.replace(/^https?:\/\//, ''))) return deny(403, 'cross-origin request refused');
        if (!isPublic && site && !['same-origin', 'none'].includes(site)) return deny(403, 'cross-site request refused');
        if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-bloxstash'] !== '1') return deny(403, 'missing X-BloxStash header');
        let token = '';
        try { token = fs.readFileSync(tokenFile, 'utf8').trim(); } catch { return deny(503, down); }
        const headers = { [header]: token, host: `127.0.0.1:${port}` };
        for (const h of ['content-type', 'content-length', 'range', 'x-file-name']) if (req.headers[h]) headers[h] = req.headers[h];
        const up = http.request({ host: '127.0.0.1', port, method: req.method, path: strip ? req.url.slice(strip.length) : req.url, headers }, (r) => {
          res.writeHead(r.statusCode, Object.fromEntries(Object.entries(r.headers).filter(([k]) => ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control', 'content-disposition', 'location'].includes(k))));
          r.pipe(res);
        });
        up.on('error', () => deny(503, down));
        req.pipe(up);
      });
    },
  };
}

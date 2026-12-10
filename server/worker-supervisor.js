import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

// Starts and watches the BloxStash video worker (local-worker/server.js) together with `npm run dev`, so the app never
// needs a second terminal. One worker only: if one already answers on 127.0.0.1:5200 it is used, not duplicated.
// A worker that crashes is restarted with backoff; one that keeps dying at startup (configuration or dependency
// error) is NOT restarted in a loop: its last log lines are shown instead. Logs go to video-engine/logs/worker.log.
const ROOT = process.cwd();
const PORT = Number(process.env.WORKER_PORT || 5200);
const LOG_DIR = path.join(ROOT, 'video-engine', 'logs');
const LOG_FILE = path.join(LOG_DIR, 'worker.log');
const TOKEN_FILE = path.join(ROOT, 'video-engine', '.worker-token');

function probe(p = '/health', timeout = 4000, method = 'GET') {
  return new Promise((resolve) => {
    const headers = { host: `127.0.0.1:${PORT}` };
    if (p.startsWith('/api/')) { try { headers['x-worker-token'] = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch { /* no token yet */ } }
    const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers, timeout }, (res) => {
      let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => { try { resolve({ ok: true, code: res.statusCode, body: JSON.parse(b) }); } catch { resolve({ ok: false, error: `invalid response (HTTP ${res.statusCode})` }); } });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'timed out after ' + timeout / 1000 + ' s' }); });
    req.on('error', (e) => resolve({ ok: false, error: e.code === 'ECONNREFUSED' ? 'connection refused: nothing is listening on 127.0.0.1:' + PORT : e.message }));
    req.end();
  });
}

function makeSupervisor() {
  const S = { child: null, managed: false, state: 'starting', lastOk: null, lastCheck: null, health: null, error: null, crashes: [], gaveUp: false, tail: [], startedAt: null, wantStop: false, restarts: 0 };
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const write = (line) => {
    const l = `${new Date().toISOString()} ${line}`;
    S.tail.push(l); if (S.tail.length > 300) S.tail.shift();
    try { fs.appendFileSync(LOG_FILE, l + '\n'); } catch { /* disk full: tail still in memory */ }
  };
  // keep the log file bounded (about 2 MB)
  try { if (fs.statSync(LOG_FILE).size > 2e6) fs.renameSync(LOG_FILE, LOG_FILE + '.old'); } catch { /* none yet */ }

  function spawnWorker(why) {
    if (S.child) return;
    S.gaveUp = false; S.wantStop = false; S.state = 'starting'; S.startedAt = Date.now();
    write(`[supervisor] starting worker (${why})`);
    // the worker never inherits Claude Code / Anthropic credentials of whoever started the app
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC_|CLAUDE)/i.test(k)));
    const c = spawn(process.execPath, [path.join('local-worker', 'server.js')], { cwd: ROOT, windowsHide: true, env });
    S.child = c; S.managed = true;
    const take = (d) => String(d).split(/\r?\n/).filter(Boolean).forEach((x) => write(x));
    c.stdout.on('data', take); c.stderr.on('data', take);
    c.on('error', (e) => { write(`[supervisor] could not start node: ${e.message}`); });
    c.on('exit', (code, sig) => {
      S.child = null;
      write(`[supervisor] worker exited (code ${code}${sig ? ', signal ' + sig : ''})`);
      if (S.wantStop) { S.state = 'stopped'; return; }
      if (code === 3) { // port taken: either another BloxStash worker (use it) or some other program (stop and say so)
        S.managed = false;
        probe('/health').then((r) => {
          if (r.ok && r.body?.service === 'bloxstash-worker') return check();
          S.gaveUp = true; S.state = 'port-conflict';
          S.error = `Port ${PORT} is used by another program that is not the BloxStash worker (${r.error || 'unexpected answer'}). Close that program, then press Start Worker.`;
          write('[supervisor] ' + S.error);
        });
        return;
      }
      const quick = Date.now() - S.startedAt < 8000;
      S.crashes = [...S.crashes.filter((t) => Date.now() - t < 120000), Date.now()];
      if (S.crashes.length >= 4 || (quick && S.crashes.length >= 2)) {
        S.gaveUp = true; S.state = 'crashed';
        S.error = `The worker stopped ${S.crashes.length} times${quick ? ' right after starting' : ''}, so it is not restarted automatically (this usually means a configuration or dependency error). Last log lines: ` + S.tail.slice(-6).join(' | ');
        write('[supervisor] not restarting automatically: ' + S.error);
        return;
      }
      S.state = 'restarting'; S.restarts++;
      const wait = 1500 * S.crashes.length;
      write(`[supervisor] restarting in ${wait / 1000} s`);
      setTimeout(() => { if (!S.child && !S.wantStop) spawnWorker('after a crash'); }, wait);
    });
  }

  async function check() {
    const r = await probe('/health');
    S.lastCheck = new Date().toISOString();
    if (r.ok && r.body?.service !== 'bloxstash-worker') { S.health = null; S.state = 'port-conflict'; S.error = `another program (not the BloxStash worker) answers on port ${PORT}`; return S; }
    if (r.ok) { S.health = r.body; S.lastOk = S.lastCheck; S.error = null; S.gaveUp = false; S.state = r.body.status; // online | degraded | stopping
      if (!S.child) S.managed = false;
    } else {
      S.health = null; S.error = S.gaveUp ? S.error : r.error;
      // only when nothing listens on the port: a worker that is busy (a long render step) answers late, and starting
      // a second one would fight it for the port and interrupt its jobs
      if (!S.child && !S.gaveUp && S.state !== 'stopped' && /ECONNREFUSED|refused|nothing is listening/i.test(String(r.error || ''))) spawnWorker('no worker answered: ' + r.error);
      else if (S.child && Date.now() - S.startedAt > 60000) S.state = 'unresponsive';
    }
    return S;
  }

  async function stop() {
    S.wantStop = true;
    const r = await probe('/api/worker/shutdown', 5000, 'POST');
    if (!r.ok && S.child) { try { S.child.kill(); } catch { /* gone */ } }
    for (let i = 0; i < 40; i++) { if (!(await probe('/health', 1000)).ok) break; await new Promise((ok) => setTimeout(ok, 250)); }
    // wait for our process to be really gone before anything starts a new one
    const c = S.child;
    if (c && c.exitCode === null && c.signalCode === null) await new Promise((ok) => { c.once('exit', ok); setTimeout(ok, 6000); try { c.kill(); } catch { ok(); } });
  }

  return {
    S, check, stop,
    async start() { S.gaveUp = false; S.crashes = []; S.state = 'starting'; S.wantStop = false; const r = await probe('/health'); if (r.ok) return check(); spawnWorker('Start Worker button'); return S; },
    async restart() { write('[supervisor] restart requested'); await stop(); S.gaveUp = false; S.crashes = []; spawnWorker('Restart Worker button'); for (let i = 0; i < 40; i++) { await new Promise((ok) => setTimeout(ok, 500)); if ((await probe('/health', 1500)).ok) break; } return check(); },
    view() {
      return { state: S.state, managed: S.managed, pid: S.health?.pid || S.child?.pid || null, address: `http://127.0.0.1:${PORT}`, lastOk: S.lastOk, lastCheck: S.lastCheck, error: S.error, gaveUp: S.gaveUp, restarts: S.restarts, health: S.health, canStart: true, logFile: 'video-engine/logs/worker.log' };
    },
  };
}

export function workerSupervisor() {
  // one supervisor per Vite process, even when Vite reloads its config
  const sup = (globalThis.__bxWorkerSupervisor ||= makeSupervisor());
  return {
    name: 'bloxstash-worker-supervisor',
    configureServer(server) {
      sup.check();
      if (!globalThis.__bxWorkerTimer) {
        globalThis.__bxWorkerTimer = setInterval(() => sup.check(), 10000);
        const bye = () => { if (sup.S.child) { try { sup.S.child.kill(); } catch { /* gone */ } } };
        process.on('exit', bye);
        for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { sup.stop().finally(() => process.exit(0)); });
      }
      server.middlewares.use(async (req, res, next) => {
        if (!req.url.startsWith('/__bx/')) return next();
        const port = server.config.server.port;
        const ok = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
        const send = (code, v) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(v)); };
        if (!ok.has(req.headers.host || '')) return send(421, { error: 'wrong host' });
        if (req.headers.origin && !ok.has(req.headers.origin.replace(/^https?:\/\//, ''))) return send(403, { error: 'cross-origin request refused' });
        if (req.method !== 'GET' && req.headers['x-bloxstash'] !== '1') return send(403, { error: 'missing X-BloxStash header' });
        try {
          if (req.method === 'GET' && req.url === '/__bx/services') { await sup.check(); return send(200, { worker: sup.view(), frontend: { state: 'online', address: `http://127.0.0.1:${port}` } }); }
          if (req.method === 'GET' && req.url === '/__bx/worker/logs') return send(200, { file: 'video-engine/logs/worker.log', lines: sup.S.tail.slice(-200) });
          if (req.method === 'POST' && req.url === '/__bx/worker/start') { await sup.start(); await new Promise((r) => setTimeout(r, 2500)); await sup.check(); return send(200, sup.view()); }
          if (req.method === 'POST' && req.url === '/__bx/worker/stop') { await sup.stop(); sup.S.state = 'stopped'; return send(200, sup.view()); }
          if (req.method === 'POST' && req.url === '/__bx/worker/restart') { await sup.restart(); return send(200, sup.view()); }
          if (req.method === 'POST' && req.url === '/__bx/worker/test') { const t = Date.now(); const r = await probe('/health'); return send(200, { ok: r.ok, ms: Date.now() - t, error: r.error || null, health: r.body || null }); }
          return send(404, { error: 'no such action' });
        } catch (e) { return send(500, { error: e.message }); }
      });
    },
  };
}

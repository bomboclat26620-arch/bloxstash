// One command for the owner's PC: starts the video worker and the render agent together (npm run render-pc).
// Close this window (or press Ctrl+C) to stop rendering; queued videos wait online until you start it again.
// One worker only: if the BloxStash app (npm run dev) already runs a worker on port 5200, the agent uses that one and
// this window starts its own only when the port is free (checked every 10 s).
import { spawn } from 'node:child_process';
import http from 'node:http';

const PORT = Number(process.env.WORKER_PORT || 5200);
const tag = (name) => (d) => String(d).split(/\r?\n/).filter(Boolean).forEach((l) => console.log(`[${name}] ${l}`));
const workerUp = () => new Promise((resolve) => {
  const rq = http.get({ host: '127.0.0.1', port: PORT, path: '/health', headers: { host: `127.0.0.1:${PORT}` }, timeout: 3000 }, (res) => {
    let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => { try { resolve(JSON.parse(s).service === 'bloxstash-worker'); } catch { resolve(false); } });
  });
  rq.on('error', () => resolve(false)); rq.on('timeout', () => { rq.destroy(); resolve(false); });
});

let worker = null, shared = null;
async function keepWorker() {
  if (!worker) {
    if (await workerUp()) { if (shared !== true) console.log(`[worker] using the BloxStash worker already running on port ${PORT}`); shared = true; }
    else {
      shared = false;
      worker = spawn(process.execPath, ['local-worker/server.js'], { stdio: ['ignore', 'pipe', 'pipe'] });
      worker.stdout.on('data', tag('worker')); worker.stderr.on('data', tag('worker'));
      worker.on('exit', (code) => { console.log(`[worker] stopped (${code})`); worker = null; });
    }
  }
  setTimeout(keepWorker, 10000);
}
function runAgent() {
  const c = spawn(process.execPath, ['local-worker/agent.js'], { stdio: ['ignore', 'pipe', 'pipe'] });
  c.stdout.on('data', tag('agent')); c.stderr.on('data', tag('agent'));
  c.on('exit', (code) => { console.log(`[agent] stopped (${code}); restarting in 5 s`); setTimeout(runAgent, 5000); });
}

console.log('BloxStash render PC: worker + agent. Keep this window open while you want videos to render.');
await keepWorker();
setTimeout(runAgent, 4000);

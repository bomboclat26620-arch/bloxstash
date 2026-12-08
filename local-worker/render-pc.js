// One command for the owner's PC: starts the video worker and the render agent together (npm run render-pc).
// Close this window (or press Ctrl+C) to stop rendering; queued videos wait online until you start it again.
import { spawn } from 'node:child_process';
const run = (name, file) => {
  const c = spawn(process.execPath, [file], { stdio: ['ignore', 'pipe', 'pipe'] });
  const tag = (d) => String(d).split(/\r?\n/).filter(Boolean).forEach((l) => console.log(`[${name}] ${l}`));
  c.stdout.on('data', tag); c.stderr.on('data', tag);
  c.on('exit', (code) => { console.log(`[${name}] stopped (${code}); restarting in 5 s`); setTimeout(() => run(name, file), 5000); });
  return c;
};
console.log('BloxStash render PC: worker + agent. Keep this window open while you want videos to render.');
run('worker', 'local-worker/server.js');
setTimeout(() => run('agent', 'local-worker/agent.js'), 4000);

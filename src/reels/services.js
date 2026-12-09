// Service status shared by pages: the dev server's supervisor (/__bx/*) reports the real video-worker state (it starts,
// watches and restarts the worker). Nothing here is assumed: every value comes from a health check that just ran.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function services(timeout = 8000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch('/__bx/services', { signal: ctl.signal, cache: 'no-store' });
    if (!r.ok) throw new Error(`status check failed (HTTP ${r.status})`);
    return await r.json();
  } catch (e) {
    return { worker: { state: 'unknown', error: e.name === 'AbortError' ? 'status check timed out' : e.message, health: null } };
  } finally { clearTimeout(t); }
}
export async function workerAction(a) {
  const r = await fetch(`/__bx/worker/${a}`, { method: a === 'logs' ? 'GET' : 'POST', headers: { 'X-BloxStash': '1' } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || r.statusText);
  return d;
}
const ago = (iso) => (iso ? `${Math.max(0, Math.round((Date.now() - new Date(iso)) / 1000))} s ago` : 'never');
const dur = (s) => (s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);

export function workerCard(w) {
  const h = w.health;
  const up = h && ['online', 'degraded'].includes(h.status);
  const bad = h ? Object.entries(h.checks || {}).filter(([, c]) => !c.ok) : [];
  const btns = `<div class="row wrap">${!up ? '<button class="btn tiny" data-svc="start">Start Worker</button>' : ''}
    <button class="btn tiny ghost" data-svc="restart">Restart Worker</button><button class="btn tiny ghost" data-svc="test">Test Connection</button><button class="btn tiny ghost" data-svc="logs">View Logs</button></div>`;
  if (!up) return `<div class="card svc-card svc-off"><h3>VIDEO WORKER ${w.state === 'starting' || w.state === 'restarting' ? 'STARTING…' : 'OFFLINE'}</h3>
    <p><b>Reason:</b> ${esc(w.error || w.state)}</p>
    <p class="fine">Last successful connection: ${esc(w.lastOk ? new Date(w.lastOk).toLocaleString() : 'never in this session')} · Address: ${esc(w.address || 'http://127.0.0.1:5200')} · Log: ${esc(w.logFile || 'video-engine/logs/worker.log')}</p>
    ${w.gaveUp && w.state !== 'port-conflict' ? '<p class="callout bad">Automatic restarts stopped because the worker keeps failing at startup. Read View Logs for the error, fix it, then press Start Worker.</p>' : '<p class="fine">Suggested action: the app starts the worker by itself and checks again every few seconds. If it stays offline, press Start Worker or View Logs.</p>'}
    ${btns}<pre class="svc-log" hidden></pre></div>`;
  return `<div class="card svc-card ${h.status === 'online' ? 'svc-on' : 'svc-warn'}"><h3>VIDEO WORKER ${h.status === 'online' ? 'ONLINE' : 'DEGRADED'}</h3>
    <p class="fine">Version ${esc(h.version)} · uptime ${dur(h.uptimeSeconds)} · active jobs ${h.jobs?.running ?? 0} · queue length ${h.jobs?.queueLength ?? 0} · failed jobs ${h.jobs?.failed ?? 0} · rendering ${h.capabilities.videoRendering ? 'available' : 'NOT available'} · last health check ${ago(w.lastCheck)}${w.managed ? ' · started by the app' : ''}</p>
    ${bad.map(([k, c]) => `<p class="callout bad">${esc(k)}: ${esc(c.detail)}</p>`).join('')}
    ${btns}<pre class="svc-log" hidden></pre></div>`;
}

// wires the buttons of a workerCard inside root; onChange reloads the page data
export function bindWorkerCard(root, toast, onChange) {
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-svc]'); if (!b) return;
    const a = b.dataset.svc; const card = b.closest('.svc-card');
    b.disabled = true; const label = b.textContent; b.textContent = a === 'logs' ? 'Loading…' : a === 'test' ? 'Testing…' : 'Working…';
    try {
      const d = await workerAction(a);
      if (a === 'logs') { const pre = card.querySelector('.svc-log'); pre.hidden = false; pre.textContent = d.lines.join('\n') || '(no log lines yet)'; pre.scrollTop = pre.scrollHeight; }
      else if (a === 'test') toast(d.ok ? `Worker answered in ${d.ms} ms: ${d.health.status}` : `Worker did not answer: ${d.error}`);
      else { toast(`Worker ${d.state}`); onChange(); }
    } catch (err) { toast(`${label} failed: ${err.message}`); }
    finally { b.disabled = false; b.textContent = label; }
  });
}

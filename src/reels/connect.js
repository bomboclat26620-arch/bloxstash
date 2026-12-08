// Connect AI (server side since 2026-12-08): keys are sent once to the local worker, stored encrypted there and never
// returned to the browser. "Connected" is shown only after a real request to the provider succeeded (Test connection).
// Keys found in this browser's old localStorage store are moved to the worker once and then removed from the browser.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-BloxStash': '1' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
const INFO = {
  openai: { name: 'OpenAI', does: 'Story writing for Video Maker (with the roblox-in-this-town and roblox-reels skill files) and captions.', placeholder: 'sk-...', url: 'https://platform.openai.com/api-keys', model: 'gpt-4o-mini' },
  groq: { name: 'Groq', does: 'Fast story drafts on open models (same skill files).', placeholder: 'gsk_...', url: 'https://console.groq.com/keys', model: 'llama-3.3-70b-versatile' },
  gemini: { name: 'Google Gemini', does: 'Story writing with Gemini (same skill files).', placeholder: 'AIza...', url: 'https://aistudio.google.com/app/apikey', model: 'gemini-2.0-flash' },
  elevenlabs: { name: 'ElevenLabs', does: 'Narration voice for the Roblox Reels engine (when a project picks ElevenLabs).', placeholder: 'xi-... / sk_...', url: 'https://elevenlabs.io/app/settings/api-keys' },
};
const LABEL = { connected: 'Connected ✓', failed: 'Failed ✕', untested: 'Saved, not tested', none: 'Not connected' };
let A = null;
export const connectAIPage = () => '<div id="caRoot" class="rx"><div class="card">Reading AI connections from the local worker…</div></div>';
export function unmountConnect() { A = null; }

export async function mountConnect(root, ui) {
  A = { root, ui, busy: {} };
  root.addEventListener('click', onClick);
  await migrateBrowserKeys();
  await load();
}
async function migrateBrowserKeys() {
  let old = {};
  try { old = JSON.parse(localStorage.getItem('aiKeys') || '{}') || {}; } catch { old = {}; }
  const moved = [];
  for (const [id, v] of Object.entries(old)) if (INFO[id] && typeof v === 'string' && v.trim()) {
    try { await api(`/api/ai/providers/${id}`, { method: 'PUT', body: { key: v.trim() } }); moved.push(id); } catch { return; } // worker down: keep them, try next time
  }
  localStorage.removeItem('aiKeys'); localStorage.removeItem('aiStatus');
  if (moved.length) A.ui.toast(`Moved ${moved.join(', ')} key(s) from browser storage to the worker (encrypted) and removed them from the browser`);
}
async function load() {
  try { A.data = await api('/api/ai/providers'); } catch (e) {
    A.root.innerHTML = `<div class="card error-card"><h2>Video worker not reachable</h2><p>${esc(e.message)}</p><pre>npm run worker</pre><p class="fine">AI keys are kept by the worker, so it must run to change them.</p></div>`;
    return;
  }
  draw();
}
function draw() {
  if (!A) return;
  const { providers, encryption, routes } = A.data;
  const cli = routes.cli;
  A.root.innerHTML = `
  <div class="card"><h2>Connect AI</h2>
    <p class="fine">Keys are stored by the local worker, encrypted (AES-256-GCM, key from ${esc(encryption)}), and never sent back to the browser, logs or error messages. "Connected" appears only after Test connection made a real request to the provider.</p></div>
  <div class="card"><h3>Story writer routes</h3>
    <p><span class="badge ${cli.ready ? 'ok' : 'bad'}">Claude Code skills: ${cli.ready ? 'ready' : 'not available'}</span> ${cli.version ? `<span class="fine">${esc(cli.version)}</span>` : ''}</p>
    ${cli.ready ? '<p class="fine">The worker runs Claude Code headless; it loads roblox-in-this-town and roblox-reels itself.</p>' : `<p class="callout bad">${esc(cli.problem)}</p>`}
    <p class="fine">With a Connect AI text provider below, the worker gives the installed skill files to that provider instead. Video Maker picks Claude Code when it is ready, otherwise a connected provider.</p></div>
  <div class="provider-grid">${Object.entries(INFO).map(([id, p]) => {
    const s = providers[id];
    const st = s?.status?.state || (s?.saved ? 'untested' : 'none');
    return `<article class="card provider-card">
      <div class="provider-head"><div><h3>${esc(p.name)}</h3><p>${esc(p.does)}</p></div>
        <span class="badge ${st === 'connected' ? 'ok' : st === 'failed' ? 'bad' : 'warn'}">${LABEL[st] || st}</span></div>
      <div class="key-row"><input data-key="${id}" type="password" autocomplete="off" spellcheck="false" placeholder="${s?.saved ? 'saved, ends in ' + esc(s.last4) + ' (type to replace)' : esc(p.placeholder)}"></div>
      ${p.model ? `<label class="field"><span>Model</span><input data-model="${id}" value="${esc(s?.model || p.model)}"></label>` : ''}
      ${['openai', 'groq'].includes(id) ? `<label class="field"><span>API endpoint (optional, OpenAI-compatible)</span><input data-base="${id}" value="${esc(s?.base || '')}" placeholder="default: official endpoint"></label>` : ''}
      <div class="row wrap">
        <button class="btn small" data-a="save" data-id="${id}">Save</button>
        <button class="btn small ghost" data-a="test" data-id="${id}" ${s?.saved ? '' : 'disabled'}>${A.busy[id] ? 'Testing…' : 'Test connection'}</button>
        <button class="btn small danger" data-a="del" data-id="${id}" ${s?.saved ? '' : 'disabled'}>Delete key</button>
        <a class="fine" href="${p.url}" target="_blank" rel="noopener noreferrer">Get a key →</a></div>
      ${s?.status?.detail ? `<p class="fine ${st === 'failed' ? 'bad-t' : ''}">${esc(s.status.detail)}${s.status.at ? ` · ${new Date(s.status.at).toLocaleString()}` : ''}</p>` : ''}
    </article>`;
  }).join('')}</div>`;
}
async function onClick(e) {
  const b = e.target.closest('[data-a]');
  if (!b || !A) return;
  const id = b.dataset.id;
  const val = (sel) => A.root.querySelector(sel)?.value?.trim() || '';
  try {
    if (b.dataset.a === 'save') {
      const key = val(`[data-key="${id}"]`), model = val(`[data-model="${id}"]`), baseEl = A.root.querySelector(`[data-base="${id}"]`);
      if (!key && !model && !baseEl) return A.ui.toast('Type a key first');
      await api(`/api/ai/providers/${id}`, { method: 'PUT', body: { ...(key ? { key } : {}), ...(model ? { model } : {}), ...(baseEl ? { base: baseEl.value.trim() } : {}) } });
      A.ui.toast(key ? 'Key saved on the worker (encrypted). Press Test connection.' : 'Model saved');
    } else if (b.dataset.a === 'test') {
      A.busy[id] = true; draw();
      const r = await api(`/api/ai/providers/${id}/test`, { method: 'POST', body: { model: val(`[data-model="${id}"]`) || undefined } });
      A.busy[id] = false;
      A.ui.toast(r.state === 'connected' ? `Connected: ${r.detail}` : `Not connected: ${r.detail}`);
    } else if (b.dataset.a === 'del') {
      if (!confirm(`Delete the saved ${INFO[id].name} key from the worker?`)) return;
      await api(`/api/ai/providers/${id}`, { method: 'DELETE' });
      A.ui.toast('Key deleted');
    }
  } catch (err) { A.busy[id] = false; A.ui.toast(err.message); }
  await load();
}

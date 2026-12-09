// Connect AI: BloxStash's own AI runtime (no Claude Code, no subscription). Keys are sent once to the local worker,
// stored encrypted there and never returned to the browser. "Connected" appears only after a real request to the
// provider succeeded (Test Connection). Model lists come from each provider's own API. Test Generation sends the
// prompt you type to the provider and shows its real answer.
// Keys found in this browser's old localStorage store are moved to the worker once and then removed from the browser.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-BloxStash': '1' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
const INFO = {
  openai: { name: 'OpenAI', does: 'Story writing with the roblox-in-this-town and roblox-reels skill files; Auto Post captions.', placeholder: 'sk-...', url: 'https://platform.openai.com/api-keys', text: true },
  groq: { name: 'Groq', does: 'Fast story drafts on open models (same skill files). Has a free tier.', placeholder: 'gsk_...', url: 'https://console.groq.com/keys', text: true },
  gemini: { name: 'Google Gemini', does: 'Story writing with Gemini (same skill files). Has a free tier.', placeholder: 'AIza...', url: 'https://aistudio.google.com/app/apikey', text: true },
  anthropic: { name: 'Anthropic API', does: 'Story writing with Claude through your own Anthropic API key (same skill files). A Claude.ai or Claude Code subscription is not used and does not work here.', placeholder: 'sk-ant-...', url: 'https://console.anthropic.com/settings/keys', text: true },
  youtube: { name: 'YouTube Data API (Radar)', does: 'Real viral-video search for Radar: dates, views, likes, comments, channels and real thumbnails. Free (10,000 units a day, no billing needed): Google Cloud → enable "YouTube Data API v3" → Credentials → API key.', placeholder: 'AIza...', url: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com' },
  instagram: { name: 'Instagram Data API', does: 'Your Instagram professional account: profile, followers and media numbers (Analytics). Token from your own Meta app.', placeholder: 'IGAA... access token', url: 'https://developers.facebook.com/apps/' },
  tiktok: { name: 'TikTok Data API', does: 'Your TikTok developer app (Client key + Client secret) for TikTok data APIs such as the Research API.', placeholder: 'client key', url: 'https://developers.tiktok.com/apps/', pair: true },
  elevenlabs: { name: 'ElevenLabs', does: 'Narration voice for the Roblox Reels engine (when a project picks ElevenLabs).', placeholder: 'xi-... / sk_...', url: 'https://elevenlabs.io/app/settings/api-keys' },
};
const LABEL = { connected: 'CONNECTED', failed: 'NOT CONNECTED', untested: 'Saved, not tested', none: 'Not configured' };
const KIND = { auth: 'Authentication failed', forbidden: 'Not allowed', not_found: 'Model unavailable', rate_limit: 'Rate limited', unreachable: 'Provider offline / unreachable', timeout: 'Timed out', provider_error: 'Provider error', invalid_response: 'Invalid response', not_configured: 'Not configured' };
const FIX = {
  auth: 'Create a new key on the provider site, paste it here, Save, then Test Connection.',
  forbidden: 'Check the key\'s permissions, project or billing plan on the provider site.',
  not_found: 'Press Refresh Models and pick a model from the list.',
  rate_limit: 'Wait a minute, or raise the provider quota / BloxStash daily limit.',
  unreachable: 'Check the internet connection, firewall or proxy; check the API endpoint if you changed it.',
  timeout: 'Retry; the provider may be busy.',
  provider_error: 'The provider has a problem right now: retry later.',
  invalid_response: 'Check the endpoint and model; retry.',
};
let A = null;
export const connectAIPage = () => '<div id="caRoot" class="rx"><div class="card">Reading AI connections from the local worker…</div></div>';
export function unmountConnect() { A = null; }

export async function mountConnect(root, ui) {
  A = { root, ui, busy: {}, models: {}, results: {}, gen: null };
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
  try { [A.data, A.status] = await Promise.all([api('/api/ai/providers'), api('/api/ai/status')]); } catch (e) {
    if (!A) return;
    A.root.innerHTML = `<div class="card error-card"><h2>AI settings unavailable</h2><p>${esc(e.message)}</p><p class="fine">AI keys are kept by the BloxStash video worker. The app starts it automatically; open Auto Post for its status and the Start / Restart buttons.</p></div>`;
    return;
  }
  draw();
}
const ok = (x) => `<span class="badge ${x ? 'ok' : 'bad'}">${x ? 'Ready' : 'Not ready'}</span>`;
function draw() {
  if (!A) return;
  const { providers, encryption } = A.data, S = A.status;
  const saved = Object.keys(INFO).filter((id) => INFO[id].text && providers[id]?.saved);
  const g = A.gen;
  A.root.innerHTML = `
  <div class="card"><h2>BLOXSTASH AI STATUS</h2>
    <table class="rx-table">${[['Skill Pack', S.skillPack], ['AI Provider', S.aiProvider], ['Story Generator', S.storyGenerator], ['Character Generator', S.characterGenerator], ['3D Renderer', S.renderer], ['Caption Engine', S.captions], ['Video Worker', S.worker]].map(([l, x]) => `<tr><td><b>${l}</b></td><td>${ok(x.ok)}</td><td class="fine">${esc(x.detail)}</td></tr>`).join('')}</table>
    <p class="fine">BloxStash writes stories with the provider you connect here: the worker gives it the installed roblox-in-this-town and roblox-reels skill files as rules. Claude Code is not needed (${esc(S.claudeCode.detail)}). Keys are stored encrypted by the local worker (AES-256-GCM, key from ${esc(encryption)}) and never sent back to the browser, logs or error messages.</p></div>
  <div class="row wrap ca-saveall"><button class="btn" data-a="saveall">Save all keys</button><span class="fine">Saves every key you typed below in one go. Keys are kept encrypted on this PC's worker under your account, so signing out and in again never deletes them.</span></div>
  <div class="provider-grid">${Object.entries(INFO).map(([id, p]) => card(id, p, providers[id])).join('')}</div>
  <div class="card"><h3>Test Generation</h3>
    <p class="fine">Sends your prompt to the provider and shows its real answer, time, model and tokens. One small request (at most 700 output tokens).</p>
    <div class="row wrap"><select id="caGenProv">${saved.map((id) => `<option value="${id}" ${providers[id]?.isDefault ? 'selected' : ''}>${esc(INFO[id].name)}</option>`).join('') || '<option value="">No provider saved</option>'}</select>
      <input id="caGenModel" placeholder="model (empty = saved model)" style="min-width:220px"></div>
    <textarea id="caGenPrompt" rows="3" style="width:100%">${esc(A.genPrompt || 'Write a three-sentence original story about a blocky Roblox character who discovers a secret in their town.')}</textarea>
    <div class="row wrap"><button class="btn small" data-a="gen" ${saved.length && !A.busy.gen ? '' : 'disabled'}>${A.busy.gen ? 'Waiting for the provider…' : 'TEST GENERATION'}</button></div>
    ${g ? (g.ok ? `<div class="callout ok"><b>Response received</b> · ${esc(g.provider)} · model ${esc(g.model)} · ${g.ms} ms · tokens in ${g.usage?.input ?? '?'} / out ${g.usage?.output ?? '?'}<pre class="ca-out">${esc(g.text)}</pre></div>`
      : `<div class="callout bad"><b>Generation failed</b> · ${esc(g.provider)} · ${esc(KIND[g.kind] || g.kind)}${g.status ? ` · HTTP ${g.status}` : ''}<p>${esc(g.error)}</p><p class="fine">${esc(FIX[g.kind] || '')}</p></div>`) : ''}
  </div>`;
}
function card(id, p, s) {
  const st = s?.status?.state || (s?.saved ? 'untested' : 'none');
  const r = A.results[id];
  const models = A.models[id];
  const u = s?.usage;
  const today = new Date().toISOString().slice(0, 10);
  return `<article class="card provider-card">
    <div class="provider-head"><div><h3>${esc(p.name)} ${s?.isDefault ? '<span class="badge ok">Default</span>' : ''}</h3><p>${esc(p.does)}</p></div>
      <span class="badge ${st === 'connected' ? 'ok' : st === 'failed' ? 'bad' : 'warn'}">${LABEL[st] || st}</span></div>
    ${p.pair ? `<div class="field-pair"><label class="field"><span>Client key</span><input data-key="${id}" type="password" autocomplete="off" spellcheck="false" placeholder="${s?.saved ? 'saved (enter both to replace)' : 'client key'}"></label><label class="field"><span>Client secret</span><input data-key2="${id}" type="password" autocomplete="off" spellcheck="false" placeholder="client secret"></label></div>` : ''}
    <label class="field" ${p.pair ? 'hidden' : ''}><span>API key</span><input data-key="${p.pair ? id + '-single' : id}" type="password" autocomplete="off" spellcheck="false" placeholder="${s?.saved ? `saved: ${esc(p.placeholder.split('.')[0].split(' ')[0])}••••••••${esc(s.last4)} (type to replace)` : esc(p.placeholder)}"></label>
    ${p.text ? `<label class="field"><span>Model</span><input data-model="${id}" list="caModels-${id}" value="${esc(s?.model || A.data.text[id]?.model || '')}"><datalist id="caModels-${id}">${(models?.list || []).filter((m) => m.chat).map((m) => `<option value="${esc(m.id)}">${esc(m.name || '')}</option>`).join('')}</datalist></label>
      ${models?.list ? `<p class="fine">${models.list.filter((m) => m.chat).length} models available to this key (from ${esc(p.name)}, ${new Date(models.at).toLocaleTimeString()}). Pick one or type a model the provider supports.</p>` : models?.error ? `<p class="fine bad-t">Model list: ${esc(models.error)}</p>` : ''}` : ''}
    ${['openai', 'groq'].includes(id) ? `<label class="field"><span>API endpoint (optional, OpenAI-compatible)</span><input data-base="${id}" value="${esc(s?.base || '')}" placeholder="default: ${esc(A.data.text[id]?.base || '')}"></label>` : ''}
    ${p.text && s?.saved ? `<label class="field"><span>Daily limit (requests; 0 = no limit)</span><input data-limit="${id}" type="number" min="0" value="${s.dailyLimit ?? A.status.dailyLimitDefault}" style="max-width:120px"></label>
      <p class="fine">Usage: ${u ? `${u.day === today ? u.dayRequests || 0 : 0} requests today · ${u.requests} in total · ${u.input} input / ${u.output} output tokens${u.last ? ` · last ${new Date(u.last).toLocaleString()}` : ''}` : 'no requests yet'}. Costs are billed by ${esc(p.name)} to your key.</p>` : ''}
    <div class="row wrap">
      <button class="btn small" data-a="save" data-id="${id}">Save Configuration</button>
      <button class="btn small ghost" data-a="test" data-id="${id}" ${s?.saved ? '' : 'disabled'}>${A.busy[id] ? 'Testing…' : 'Test Connection'}</button>
      ${p.text ? `<button class="btn small ghost" data-a="models" data-id="${id}" ${s?.saved ? '' : 'disabled'}>Refresh Models</button>
      <button class="btn small ghost" data-a="default" data-id="${id}" ${s?.saved && !s.isDefault ? '' : 'disabled'}>Set Default Provider</button>` : ''}
      <button class="btn small danger" data-a="del" data-id="${id}" ${s?.saved ? '' : 'disabled'}>Disconnect Provider</button>
      <a class="btn small ghost" href="${esc(A.data.getKey?.[id]?.url || p.url)}" target="_blank" rel="noopener noreferrer">Get key ↗</a></div>
    ${A.data.getKey?.[id]?.steps ? `<details class="getkey"><summary>How to get this key</summary><p class="fine">${esc(A.data.getKey[id].steps)}</p></details>` : ''}
    ${r ? `<pre class="ca-result ${r.state === 'connected' ? 'ok' : 'bad'}">${r.state === 'connected'
      ? `CONNECTION SUCCESSFUL\nProvider: ${esc(p.name)}\nModel: ${esc(r.model || s?.model || '')}\nAuthentication: Valid\nResponse: Received (${esc(r.detail)})\nLatency: ${r.ms} ms`
      : `CONNECTION FAILED\nProvider: ${esc(p.name)}\nProblem: ${esc(KIND[r.kind] || r.kind)}: ${esc(r.detail)}\nSuggested Fix: ${esc(FIX[r.kind] || 'Check the key and model, then retry.')}`}</pre>`
      : s?.status?.detail ? `<p class="fine ${st === 'failed' ? 'bad-t' : ''}">Last test: ${esc(s.status.detail)}${s.status.at ? ` · ${new Date(s.status.at).toLocaleString()}` : ''}</p>` : ''}
  </article>`;
}
async function onClick(e) {
  const b = e.target.closest('[data-a]');
  if (!b || !A) return;
  const id = b.dataset.id;
  const val = (sel) => A.root.querySelector(sel)?.value?.trim() || '';
  try {
    if (b.dataset.a === 'saveall') {
      // every card with a newly typed key, plus the settings of providers already saved
      let n = 0; const errs = [];
      for (const pid of Object.keys(INFO)) {
        const k2 = val(`[data-key2="${pid}"]`), k1 = val(`[data-key="${pid}"]`), key = INFO[pid].pair ? (k1 && k2 ? `${k1}:${k2}` : '') : k1;
        const model = val(`[data-model="${pid}"]`), baseEl = A.root.querySelector(`[data-base="${pid}"]`), lim = A.root.querySelector(`[data-limit="${pid}"]`);
        if (!key && !A.data.providers[pid]?.saved) continue;
        try { await api(`/api/ai/providers/${pid}`, { method: 'PUT', body: { ...(key ? { key } : {}), ...(model ? { model } : {}), ...(baseEl ? { base: baseEl.value.trim() } : {}), ...(lim ? { dailyLimit: lim.value } : {}) } }); if (key) n++; }
        catch (err) { errs.push(`${INFO[pid].name}: ${err.message}`); }
      }
      A.ui.toast(errs.length ? `Not saved: ${errs.join('; ')}` : n ? `Saved ${n} new key(s) on this PC's worker (encrypted). Test each one.` : 'All settings saved (no new keys typed)');
    } else if (b.dataset.a === 'save') {
      const k2 = val(`[data-key2="${id}"]`), key = INFO[id].pair ? (val(`[data-key="${id}"]`) && k2 ? `${val(`[data-key="${id}"]`)}:${k2}` : '') : val(`[data-key="${id}"]`), model = val(`[data-model="${id}"]`), baseEl = A.root.querySelector(`[data-base="${id}"]`), lim = A.root.querySelector(`[data-limit="${id}"]`);
      if (!key && !A.data.providers[id]?.saved) return A.ui.toast('Paste the API key first');
      await api(`/api/ai/providers/${id}`, { method: 'PUT', body: { ...(key ? { key } : {}), ...(model ? { model } : {}), ...(baseEl ? { base: baseEl.value.trim() } : {}), ...(lim ? { dailyLimit: lim.value } : {}) } });
      A.ui.toast(key ? 'Saved on the worker (encrypted). Now press Test Connection.' : 'Configuration saved');
      delete A.results[id];
    } else if (b.dataset.a === 'test') {
      A.busy[id] = true; draw();
      const model = val(`[data-model="${id}"]`) || undefined;
      const r = await api(`/api/ai/providers/${id}/test`, { method: 'POST', body: { model } });
      A.busy[id] = false; A.results[id] = { ...r, model };
    } else if (b.dataset.a === 'models') {
      try { const r = await api(`/api/ai/providers/${id}/models`); A.models[id] = { list: r.models, at: r.at }; }
      catch (err) { A.models[id] = { error: err.message }; }
    } else if (b.dataset.a === 'default') {
      await api(`/api/ai/providers/${id}`, { method: 'PUT', body: { isDefault: true } });
      A.ui.toast(`${INFO[id].name} is now the default story provider`);
    } else if (b.dataset.a === 'del') {
      if (!confirm(`Disconnect ${INFO[id].name}? The saved key is deleted from this PC's worker.`)) return;
      await api(`/api/ai/providers/${id}`, { method: 'DELETE' });
      delete A.results[id]; delete A.models[id];
      A.ui.toast('Provider disconnected; key deleted');
    } else if (b.dataset.a === 'gen') {
      const provider = val('#caGenProv'), prompt = val('#caGenPrompt'), model = val('#caGenModel');
      A.genPrompt = prompt; A.busy.gen = true; A.gen = null; draw();
      try { A.gen = await api('/api/ai/test-generation', { method: 'POST', body: { provider, prompt, ...(model ? { model } : {}) } }); }
      finally { A.busy.gen = false; }
    }
  } catch (err) { A.busy[id] = false; A.busy.gen = false; A.ui.toast(err.message); }
  await load();
}

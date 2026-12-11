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
  deepseek: { name: 'DeepSeek', does: 'Story writing on DeepSeek (OpenAI-compatible, same skill files).', placeholder: 'sk-...', url: 'https://platform.deepseek.com/api_keys', text: true },
  openrouter: { name: 'OpenRouter', does: 'One key for many hosted models (OpenAI-compatible). Some models are paid, some free.', placeholder: 'sk-or-...', url: 'https://openrouter.ai/keys', text: true },
  mistral: { name: 'Mistral AI', does: 'Story writing on Mistral (OpenAI-compatible, same skill files).', placeholder: 'key', url: 'https://console.mistral.ai/api-keys', text: true },
  cerebras: { name: 'Cerebras', does: 'Fast open models on Cerebras (OpenAI-compatible).', placeholder: 'csk-...', url: 'https://cloud.cerebras.ai/', text: true },
  together: { name: 'Together AI', does: 'Open models on Together AI (OpenAI-compatible).', placeholder: 'key', url: 'https://api.together.xyz/settings/api-keys', text: true },
  fireworks: { name: 'Fireworks AI', does: 'Open models on Fireworks AI (OpenAI-compatible).', placeholder: 'fw_...', url: 'https://fireworks.ai/account/api-keys', text: true },
  xai: { name: 'xAI (Grok)', does: 'Grok models through the xAI API (OpenAI-compatible).', placeholder: 'xai-...', url: 'https://console.x.ai/', text: true },
  perplexity: { name: 'Perplexity', does: 'Sonar models on Perplexity (OpenAI-compatible).', placeholder: 'pplx-...', url: 'https://www.perplexity.ai/settings/api', text: true },
  nvidia: { name: 'NVIDIA NIM', does: 'Hosted models on NVIDIA NIM (OpenAI-compatible).', placeholder: 'nvapi-...', url: 'https://build.nvidia.com/', text: true },
  github: { name: 'GitHub Models', does: 'Models through a GitHub token with the models permission (OpenAI-compatible).', placeholder: 'github_pat_...', url: 'https://github.com/settings/tokens', text: true },
  ollama: { name: 'Ollama (on this PC)', does: 'A model running on your own computer. Enter any text in the key box; the endpoint must be reachable from the worker.', placeholder: 'local', url: 'https://ollama.com/', text: true },
  lmstudio: { name: 'LM Studio (on this PC)', does: 'A model served by LM Studio on your own computer (OpenAI-compatible). Enter any text in the key box.', placeholder: 'local', url: 'https://lmstudio.ai/', text: true },
  freellmapi: { name: 'FreeLLMAPI gateway', does: 'Your FreeLLMAPI unified gateway (OpenAI-compatible). Enter its URL in the endpoint box and its key here. A cloud server cannot reach a gateway that only runs on your PC.', placeholder: 'FreeLLMAPI key', url: 'https://github.com/tashfeenahmed/freellmapi', text: true },
  customai: { name: 'Custom OpenAI-compatible', does: 'Any server that speaks the OpenAI chat API. Enter its endpoint (for example https://host/v1), a key, and a model name.', placeholder: 'key', url: '', text: true },
  elevenlabs: { name: 'ElevenLabs', does: 'Narration voice for the Roblox Reels engine (when a project picks ElevenLabs).', placeholder: 'xi-... / sk_...', url: 'https://elevenlabs.io/app/settings/api-keys' },
};
const LABEL = { connected: 'CONNECTED', failed: 'NOT CONNECTED', untested: 'Saved, not tested', none: 'Not configured' };
const KIND = { model_unavailable: 'Model Unavailable', invalid_endpoint: 'Configuration Error (endpoint)', invalid_request: 'Configuration Error (request rejected)', invalid_header: 'Configuration Error (header)', unsupported_protocol: 'Configuration Error (protocol)', configuration: 'Configuration Error', interrupted: 'Connection interrupted', not_configured: 'Not Connected', quota_exhausted: 'No credits or quota left at the provider', billing_restricted: 'Billing restriction at the provider',  auth: 'Authentication failed', forbidden: 'Not allowed', not_found: 'Model unavailable', rate_limit: 'Rate limited', unreachable: 'Provider offline / unreachable', timeout: 'Timed out', provider_error: 'Provider error', invalid_response: 'Invalid response', not_configured: 'Not configured' };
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
  if (!root.dataset.rtWired) { root.dataset.rtWired = '1'; root.addEventListener('change', (e) => { if (A && e.target.dataset.r) saveRouter(); }); }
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
  try { [A.data, A.status, A.gw, A.rt] = await Promise.all([api('/api/ai/providers'), api('/api/ai/status'), api('/api/ai/gateway').catch(() => null), api('/api/ai/router')]); } catch (e) {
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
  const saved = [...Object.keys(INFO).filter((id) => INFO[id].text && providers[id]?.saved), ...(A.gw?.saved ? ['gateway'] : [])];
  const g = A.gen;
  A.root.innerHTML = `
  <div class="card"><h2>BLOXSTASH AI STATUS</h2>
    <table class="rx-table">${[['Skill Pack', S.skillPack], ['AI Provider', S.aiProvider], ['Story Generator', S.storyGenerator], ['Character Generator', S.characterGenerator], ['3D Renderer', S.renderer], ['Caption Engine', S.captions], ['Video Worker', S.worker]].map(([l, x]) => `<tr><td><b>${l}</b></td><td>${ok(x.ok)}</td><td class="fine">${esc(x.detail)}</td></tr>`).join('')}</table>
    <p class="fine">BloxStash writes stories with the provider you connect here: the worker gives it the installed roblox-in-this-town and roblox-reels skill files as rules. Claude Code is not needed (${esc(S.claudeCode.detail)}). Keys are stored encrypted by the local worker (AES-256-GCM, key from ${esc(encryption)}) and never sent back to the browser, logs or error messages.</p></div>
  <div class="row wrap ca-saveall"><button class="btn" data-a="saveall">Save all keys</button><span class="fine">Saves every key you typed below in one go. Keys are kept encrypted on this PC's worker under your account, so signing out and in again never deletes them.</span></div>
  ${routerCard()}
  <div class="provider-grid">${Object.entries(INFO).map(([id, p]) => card(id, p, providers[id])).join('')}${gatewayCard()}</div>
  <div class="card"><h3>Test Generation</h3>
    <p class="fine">Sends your prompt to the provider and shows its real answer, time, model and tokens. One small request (at most 700 output tokens).</p>
    <div class="row wrap"><select id="caGenProv">${saved.map((id) => `<option value="${id}" ${providers[id]?.isDefault ? 'selected' : ''}>${esc(id === 'gateway' ? 'Third-party gateway' : INFO[id].name)}</option>`).join('') || '<option value="">No provider saved</option>'}</select>
      <input id="caGenModel" placeholder="model (empty = saved model)" style="min-width:220px"></div>
    <textarea id="caGenPrompt" rows="3" style="width:100%">${esc(A.genPrompt || 'Write a three-sentence original story about a blocky Roblox character who discovers a secret in their town.')}</textarea>
    <div class="row wrap"><button class="btn small" data-a="gen" ${saved.length && !A.busy.gen ? '' : 'disabled'}>${A.busy.gen ? 'Waiting for the provider…' : 'TEST GENERATION'}</button></div>
    ${g ? (g.ok ? `<div class="callout ok"><b>Response received</b> · ${esc(g.provider)} · model ${esc(g.model)} · ${g.ms} ms · tokens in ${g.usage?.input ?? '?'} / out ${g.usage?.output ?? '?'}<pre class="ca-out">${esc(g.text)}</pre></div>`
      : `<div class="callout bad"><b>Generation failed</b> · ${esc(g.provider)} · ${esc(KIND[g.kind] || g.kind)}${g.status ? ` · HTTP ${g.status}` : ''}<p>${esc(g.error)}</p><p class="fine">${esc(FIX[g.kind] || '')}</p></div>`) : ''}
  </div>`;
}
// Automatic provider switching: what the app may do when a provider has no quota, rejects its key or is offline
function routerCard() {
  const rt = A.rt;
  if (!rt) return '';
  const pr = rt.prefs, ids = [...new Set([...pr.order, ...Object.keys(rt.providers)])].filter((id) => rt.providers[id]);
  const cls = (s) => (s === 'Connected' ? 'ok' : s === 'Not Connected' || s === 'Saved, not tested' ? '' : 'bad');
  return `<div class="card" id="rtCard"><h3>Automatic AI provider switching <span class="badge ${pr.auto ? 'ok' : ''}">${pr.auto ? 'ON' : 'OFF'}</span></h3>
    <label class="row wrap"><input type="checkbox" data-r="auto" ${pr.auto ? 'checked' : ''}> Switch automatically when a provider has no quota, rejects its key or is offline</label>
    <label class="field"><span>Primary provider</span><select data-r="primary"><option value="">First connected one</option>${ids.filter((id) => rt.providers[id].configured).map((id) => `<option value="${id}" ${pr.primary === id ? 'selected' : ''}>${esc(rt.providers[id].name)}</option>`).join('')}</select></label>
    <table class="rx-table"><tr><th>Order</th><th>Provider</th><th>Status</th><th>Use</th><th>May be used as fallback</th><th>Free for me</th></tr>
    ${ids.map((id, i) => { const v = rt.providers[id]; return `<tr data-p="${id}"><td><button class="btn tiny ghost" data-a="rt-up" ${i ? '' : 'disabled'} aria-label="Move up">↑</button> <button class="btn tiny ghost" data-a="rt-down" ${i < ids.length - 1 ? '' : 'disabled'} aria-label="Move down">↓</button></td><td>${esc(v.name)}</td><td><span class="badge ${cls(v.status)}">${esc(v.status)}</span>${v.detail && v.status !== 'Connected' ? `<br><small class="fine">${esc(v.detail.slice(0, 120))}</small>` : ''}</td>
      <td><input type="checkbox" data-r="use" ${pr.disabled.includes(id) ? '' : 'checked'}></td><td><input type="checkbox" data-r="fallback" ${pr.fallback.includes(id) ? 'checked' : ''}></td><td><input type="checkbox" data-r="free" ${pr.free.includes(id) ? 'checked' : ''}></td></tr>`; }).join('')}</table>
    <label class="row wrap"><input type="checkbox" data-r="confirmPaid" ${pr.confirmPaid ? 'checked' : ''}> Ask me before switching to a provider that may charge money (only ones marked "Free for me" are used without asking)</label>
    <div class="field-pair"><label class="field"><span>Max output tokens per request (0 = default)</span><input type="number" min="0" data-r="maxTokens" value="${pr.maxTokens}"></label><label class="field"><span>Max reported tokens a month (0 = no limit)</span><input type="number" min="0" data-r="monthlyTokens" value="${pr.monthlyTokens}"></label></div>
    <p class="fine">${esc(rt.quota)} Daily request limits are set on each provider card. A request that times out or is cut off is never sent again by itself, because the provider may already have charged for it.</p></div>`;
}
async function saveRouter() {
  const box = A.root.querySelector('#rtCard'), rows = [...box.querySelectorAll('tr[data-p]')], on = (k) => rows.filter((x) => x.querySelector(`[data-r="${k}"]`).checked).map((x) => x.dataset.p);
  const v = (k) => box.querySelector(`[data-r="${k}"]`);
  const body = { auto: v('auto').checked, confirmPaid: v('confirmPaid').checked, order: rows.map((x) => x.dataset.p), disabled: rows.filter((x) => !x.querySelector('[data-r="use"]').checked).map((x) => x.dataset.p), fallback: on('fallback'), free: on('free'), maxTokens: v('maxTokens').value, monthlyTokens: v('monthlyTokens').value };
  if ((v('primary').value || null) !== A.rt.prefs.primary) body.primary = v('primary').value || null;
  try { await api('/api/ai/router', { method: 'PUT', body }); A.ui.toast('AI switching settings saved'); } catch (e) { A.ui.toast(e.message); }
  await load();
}
// Third-party inference gateway: its own URL, protocol, authentication scheme, model, custom headers and a real test.
// The key and secret header values are never shown again: only "saved" and the last 4 characters.
const GW_BLOCK = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'cookie', 'authorization']);
function gatewayCard() {
  const g = A.gw;
  if (!g && A.data.text && !A.data.text.gateway) return ''; // not the owner: nothing about the gateway is shown
  if (!g) return '<div class="card"><h3>Third-party inference gateway</h3><p class="fine">Gateway settings could not be read from the worker. Check that the app is running, then reload.</p></div>';
  const st = g.status?.state; const GWK = { auth: 'Authentication Failed', forbidden: 'Authentication Failed', unreachable: 'Gateway Unreachable', timeout: 'Gateway Unreachable' };
  const badge = A.busyGw ? '<span class="badge warn">Connecting…</span>' : st === 'connected' && g.saved ? '<span class="badge ok">Connected</span>' : st === 'failed' && g.saved ? '<span class="badge bad">' + esc(GWK[g.status.kind] || KIND[g.status.kind] || 'Failed') + '</span>' : '<span class="badge warn">Not Connected' + (g.saved ? ' (not tested)' : '') + '</span>';
  const opt = (obj, cur) => Object.entries(obj).map(([k, v]) => `<option value="${esc(k)}" ${k === cur ? 'selected' : ''}>${esc(typeof v === 'string' ? v : v.name)}</option>`).join('');
  const hdrs = g.headers.map((h, i) => `<div class="row gw-hdr" style="flex-wrap:nowrap"><input data-gh="name" data-i="${i}" value="${esc(h.name)}" placeholder="Header name" style="max-width:200px"><input data-gh="value" data-i="${i}" ${h.secret ? 'type="password" placeholder="' + (h.saved ? 'saved (type to replace)' : 'secret value') + '"' : 'value="' + esc(h.value || '') + '"'} style="flex:1"><label class="row"><input type="checkbox" data-gh="secret" data-i="${i}" ${h.secret ? 'checked' : ''}> secret</label><button class="ghost small" data-a="gw-rmhdr" data-i="${i}">Remove</button></div>`).join('');
  const r = A.gwResult;
  return `<article class="card provider-card gateway-card"><div class="provider-head"><div><h3>⇄ Third-party inference gateway ${g.isDefault ? '<span class="badge ok">Default</span>' : ''}</h3><p>Connect BloxStash to an external AI inference gateway using a custom endpoint, API key, authentication scheme, and model. Connection type: Third-Party Inference Gateway. 127.0.0.1 always means the computer BloxStash runs on.</p></div>${badge}</div>
    <div class="field"><span>Credential kind</span><p class="fine">Static API key</p></div>
    <div class="field-pair"><label class="field"><span>Connection</span><select data-gw="mode">${opt({ local: 'Local gateway (this computer)', hosted: 'Hosted gateway (https)' }, g.mode)}</select></label>
      <label class="field"><span>Gateway base URL</span><input data-gw="base" value="${esc(g.base)}" placeholder="http://127.0.0.1:31415"></label></div>
    <div class="field-pair"><label class="field"><span>Protocol</span><select data-gw="protocol">${opt(Object.fromEntries(Object.entries(g.protocols).map(([k, v]) => [k, v.name])), g.protocol)}</select></label>
      <label class="field"><span>API request path (blank = protocol default)</span><input data-gw="path" value="${esc(g.path)}" placeholder="/v1/messages"></label></div>
    <div class="field-pair"><label class="field"><span>Authentication scheme</span><select data-gw="authScheme">${opt(g.authSchemes, g.authScheme)}</select></label>
      <label class="field"><span>Custom header name (only for Custom header)</span><input data-gw="customHeader" value="${esc(g.customHeader)}" placeholder="X-Gateway-Key"></label></div>
    <div class="field-pair"><label class="field"><span>Gateway API key (static key)</span><input data-gw="key" type="password" autocomplete="off" spellcheck="false" placeholder="${g.saved ? 'saved, ends in ' + esc(g.keyLast4 || '????') + ' (type to replace)' : 'Enter Gateway API Key'}"></label>
      <label class="field"><span>Model</span><div class="row" style="flex-wrap:nowrap"><input data-gw="model" value="${esc(g.model)}" list="gwModels" placeholder="model name"><datalist id="gwModels"></datalist><button class="ghost small" data-a="gw-models" ${g.saved ? '' : 'disabled'}>Refresh models</button></div></label></div>
    <div class="field-pair"><label class="field"><span>Temperature (empty = not sent)</span><input data-gw="temperature" type="number" min="0" max="2" step="0.1" value="${g.temperature ?? ''}"></label><label class="field"><span>Streaming</span><span class="row"><input type="checkbox" data-gw="stream" ${g.stream ? 'checked' : ''} style="width:auto"> my gateway supports streaming</span></label></div>
    <div class="field-pair"><label class="field"><span>Model list path (blank = /v1/models)</span><input data-gw="modelsPath" value="${esc(g.modelsPath || '')}"></label><label class="field"><span>anthropic-version (Messages only)</span><input data-gw="anthropicVersion" value="${esc(g.anthropicVersion || '')}"></label></div>
    <div class="field-pair"><label class="field"><span>Maximum output tokens</span><input data-gw="maxTokens" type="number" min="16" max="64000" value="${g.maxTokens}"></label><div class="field"><span>Encryption</span><p class="fine">${esc(g.encryption || 'encrypted')}. The key is never sent back to the browser.</p></div></div>
    <div class="field"><span>Additional headers</span>${hdrs || '<p class="fine">None.</p>'}<button class="ghost small" data-a="gw-addhdr">ADD HEADER</button><p class="fine">Secret header values are stored encrypted and shown as "saved". x-api-key, Authorization, Host, Cookie and similar headers cannot be added here.</p></div>
    <div class="row wrap" style="margin-top:8px"><button class="small" data-a="gw-save">Save gateway</button><button class="ghost small" data-a="gw-test" ${g.saved ? '' : 'disabled'}>TEST GATEWAY CONNECTION</button><button class="ghost small" data-a="gw-default" ${g.saved ? '' : 'disabled'}>Use as default text provider</button><button class="ghost small" data-a="gw-diag">View Diagnostics</button><button class="danger small" data-a="gw-delkey" ${g.saved ? '' : 'disabled'}>Delete Key</button></div>
    ${A.gwDiag ? `<pre class="ca-result">Endpoint: ${esc(g.status?.url || g.base + (g.path || g.protocols[g.protocol].path))}\nProtocol: ${esc(g.protocols[g.protocol].name)}\nAuthentication: ${esc(g.authScheme)}\nModel: ${esc(g.model || 'not set')}\nLast test: ${g.status?.at ? new Date(g.status.at).toLocaleString() : 'never'}\nResult: ${esc(g.status?.state || 'not tested')}${g.status?.kind ? ' (' + esc(g.status.kind) + ')' : ''}\nHTTP status: ${esc(g.status?.httpStatus ?? '—')}\nResponse time: ${g.status?.ms ?? '—'} ms\nLast successful connection: ${g.lastConnected ? new Date(g.lastConnected).toLocaleString() : 'never'}\nKey: ${g.saved ? 'saved, ends in ' + esc(g.keyLast4 || '') : 'not saved'}</pre>` : ''}
    ${g.hosted ? '<p class="callout">Hosted gateway: BloxStash\'s server sends requests to this address. Use https. Only you can use this gateway key.</p>' : '<p class="fine">Local gateway: only BloxStash running on this computer can reach 127.0.0.1. A cloud deployment of BloxStash cannot use your local gateway; use a hosted gateway there.</p>'}
    ${r ? `<pre class="ca-result ${r.state === 'connected' ? 'ok' : 'bad'}">${r.state === 'connected' ? 'GATEWAY CONNECTED\n' + esc(r.detail) + '\nResponse time: ' + r.ms + ' ms' : 'GATEWAY STATUS: ' + esc(KIND[r.kind] || r.kind) + '\n' + esc(r.detail)}</pre>` : (g.status?.detail ? `<p class="fine">Last test: ${esc(g.status.detail)}${g.status.at ? ' · ' + new Date(g.status.at).toLocaleString() : ''}</p>` : '')}
  </article>`;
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
    ${['openai', 'groq', 'deepseek', 'openrouter', 'mistral', 'cerebras', 'together', 'fireworks', 'xai', 'perplexity', 'nvidia', 'github', 'ollama', 'lmstudio', 'freellmapi', 'customai'].includes(id) ? `<label class="field"><span>API endpoint (optional, OpenAI-compatible)</span><input data-base="${id}" value="${esc(s?.base || '')}" placeholder="default: ${esc(A.data.text[id]?.base || '')}"></label>` : ''}
    ${p.text && s?.saved ? `<label class="field"><span>Daily limit (requests; 0 = no limit)</span><input data-limit="${id}" type="number" min="0" value="${s.dailyLimit ?? A.status.dailyLimitDefault}" style="max-width:120px"></label>
      <p class="fine">Usage: ${u ? `${u.day === today ? u.dayRequests || 0 : 0} requests today · ${u.requests} in total · ${u.input} input / ${u.output} output tokens${u.last ? ` · last ${new Date(u.last).toLocaleString()}` : ''}` : 'no requests yet'}. Costs are billed by ${esc(p.name)} to your key.</p>` : ''}
    <div class="row wrap">
      <button class="btn small" data-a="save" data-id="${id}">Save Configuration</button>
      <button class="btn small ghost" data-a="test" data-id="${id}">${A.busy[id] ? 'Testing…' : 'Test key'}</button>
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
// gateway form values (secret header values are typed fresh; saved ones are never read back)
function gwForm() {
  const g = A.gw, q = (sel) => A.root.querySelector(sel);
  const headers = [...A.root.querySelectorAll('.gw-hdr')].map((row) => {
    const i = Number(row.querySelector('[data-gh="name"]').dataset.i);
    const secret = row.querySelector('[data-gh="secret"]').checked;
    const value = row.querySelector('[data-gh="value"]').value;
    return { name: row.querySelector('[data-gh="name"]').value.trim(), secret, ...(secret ? (value ? { value } : {}) : { value }) };
  });
  const body = { mode: q('[data-gw="mode"]').value, base: q('[data-gw="base"]').value.trim(), protocol: q('[data-gw="protocol"]').value, path: q('[data-gw="path"]').value.trim(), authScheme: q('[data-gw="authScheme"]').value, customHeader: q('[data-gw="customHeader"]').value.trim(), model: q('[data-gw="model"]').value.trim(), maxTokens: Number(q('[data-gw="maxTokens"]').value), temperature: q('[data-gw="temperature"]').value, stream: q('[data-gw="stream"]').checked, modelsPath: q('[data-gw="modelsPath"]').value.trim(), anthropicVersion: q('[data-gw="anthropicVersion"]').value.trim(), headers };
  const key = q('[data-gw="key"]').value.trim(); if (key) body.key = key;
  return body;
}
async function onClick(e) {
  const b = e.target.closest('[data-a]');
  if (!b || !A) return;
  const id = b.dataset.id;
  const val = (sel) => A.root.querySelector(sel)?.value?.trim() || '';
  try {
    if (b.dataset.a === 'rt-up' || b.dataset.a === 'rt-down') {
      const tr = b.closest('tr'), up = b.dataset.a === 'rt-up';
      if (up) tr.previousElementSibling.before(tr); else tr.nextElementSibling.after(tr);
      return await saveRouter();
    }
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
      A.ui.toast(key ? 'Saved on the worker (encrypted). Press Test key to check it.' : 'Configuration saved');
      delete A.results[id];
    } else if (b.dataset.a === 'test') {
      const model = val(`[data-model="${id}"]`) || undefined;
      // the key just typed (and its endpoint) is saved first, so it is the one tested
      const k1 = val(`[data-key="${id}"]`), k2 = val(`[data-key2="${id}"]`), key = INFO[id].pair ? (k1 && k2 ? `${k1}:${k2}` : '') : k1, baseEl = A.root.querySelector(`[data-base="${id}"]`);
      if (!key && !A.data.providers[id]?.saved) return A.ui.toast('Paste the key first, then press Test key.');
      if (key || (baseEl && baseEl.value.trim() !== (A.data.providers[id]?.base || ''))) await api(`/api/ai/providers/${id}`, { method: 'PUT', body: { ...(key ? { key } : {}), ...(model ? { model } : {}), ...(baseEl ? { base: baseEl.value.trim() } : {}) } });
      A.busy[id] = true; draw();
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
    } else if (b.dataset.a === 'gw-addhdr') {
      A.gw = { ...A.gw, headers: [...A.gw.headers, { name: '', secret: false, value: '', saved: false }] }; A.gwHdrDraft = true; return draw();
    } else if (b.dataset.a === 'gw-rmhdr') {
      A.gw = { ...A.gw, headers: A.gw.headers.filter((_, i) => i !== Number(b.dataset.i)) }; return draw();
    } else if (b.dataset.a === 'gw-save') {
      A.gw = await api('/api/ai/gateway', { method: 'PUT', body: gwForm() }); A.gwResult = null; A.ui.toast('Gateway saved (key encrypted). Now press TEST GATEWAY CONNECTION.');
    } else if (b.dataset.a === 'gw-test') {
      A.busyGw = true; draw();
      A.gwResult = await api('/api/ai/gateway/test', { method: 'POST', body: { model: val('[data-gw="model"]') || undefined } }); A.busyGw = false;
      A.gw = await api('/api/ai/gateway');
    } else if (b.dataset.a === 'gw-models') {
      const r = await api('/api/ai/gateway/models'); const dl = A.root.querySelector('#gwModels');
      if (dl) dl.innerHTML = r.models.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
      A.ui.toast(`${r.models.length} models listed: pick one, then Save gateway`);
    } else if (b.dataset.a === 'gw-default') {
      await api('/api/ai/providers/gateway', { method: 'PUT', body: { isDefault: true } }); A.ui.toast('Third-party gateway is now the default text provider');
      A.data = await api('/api/ai/providers');
    } else if (b.dataset.a === 'gw-diag') {
      A.gwDiag = !A.gwDiag; return draw();
    } else if (b.dataset.a === 'gw-delkey') {
      if (!confirm('Delete the gateway key? The key and secret header values are removed from this PC. Your other providers are not touched.')) return;
      A.gw = await api('/api/ai/gateway/key', { method: 'DELETE' }); A.gwResult = null; A.ui.toast('Gateway key deleted');
    } else if (b.dataset.a === 'gen') {
      const provider = val('#caGenProv'), prompt = val('#caGenPrompt'), model = val('#caGenModel');
      A.genPrompt = prompt; A.busy.gen = true; A.gen = null; draw();
      try { A.gen = await api('/api/ai/test-generation', { method: 'POST', body: { provider, prompt, ...(model ? { model } : {}) } }); }
      finally { A.busy.gen = false; }
    }
  } catch (err) { A.busy[id] = false; A.busy.gen = false; A.ui.toast(err.message); }
  await load();
}

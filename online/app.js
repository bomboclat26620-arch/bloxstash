// BloxStash online studio (served by server/hub.mjs). Plain ES module, no build step, no inline scripts (strict CSP).
// Your work is safe: story edits autosave (and are mirrored in this browser until the server confirms), failures and
// cancels never clear anything, and every generated or restored script keeps the previous one as a version.
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const app = $('#app');
let ME = null, LIB = { characters: [], worlds: [] }, timer = 0;
// one permanent listener each; every page sets its own handler (never stacked, never used up)
let onClick = null, onChange = null;
app.addEventListener('click', (e) => onClick && onClick(e));
app.addEventListener('change', (e) => onChange && onChange(e));
async function api(path, method = 'GET', body) {
  const r = await fetch(path, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-BloxStash': '1' }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  // session ended while signed in: show the sign-in screen once (never retry in a loop)
  if (r.status === 401 && path.startsWith('/api/')) { if (ME) { ME = null; clearInterval(timer); start(); } throw Object.assign(new Error('Signed out'), { status: 401 }); }
  if (!r.ok) throw Object.assign(new Error(d.error || r.statusText), { status: r.status });
  return d;
}
function toast(t) { const el = $('#toast'); el.textContent = t; el.style.display = 'block'; clearTimeout(toast.t); toast.t = setTimeout(() => { el.style.display = 'none'; }, 4200); }
const STATUS = { draft: ['Story', 'warn'], queued_preview: ['Waiting for the render PC (preview)', 'warn'], rendering_preview: ['Making preview stills', 'warn'], stills_ready: ['Preview ready: approve it', 'ok'], queued_final: ['Waiting for the render PC (video)', 'warn'], rendering: ['Rendering the 3D video', 'warn'], done: ['Video ready', 'ok'], failed: ['Failed (your work is kept)', 'bad'], cancelled: ['Cancelled (your work is kept)', 'bad'] };
const badge = (s) => { const [t, c] = STATUS[s] || [s, '']; return `<span class="badge ${c}">${esc(t)}</span>`; };

// ------------------------------------------------------------------ auth screens
function authScreen(title, fields, button, sub, onSubmit) {
  app.innerHTML = `<div class="center"><div class="card auth"><div class="brand"><span class="logo">BV</span><div><b>BloxStash</b><div class="fine">Roblox-style 3D story videos</div></div></div>
    <h2>${esc(title)}</h2>${sub ? `<p class="fine">${sub}</p>` : ''}
    <form id="f">${fields.map(([n, l, t = 'text', ex = '']) => `<label><span>${esc(l)}</span><input name="${n}" type="${t}" ${ex} required></label>`).join('')}<button type="submit">${esc(button)}</button><p class="err" id="e"></p></form></div></div>`;
  $('#f').addEventListener('submit', async (e) => { e.preventDefault(); const b = $('#f button'); b.disabled = true; try { await onSubmit(Object.fromEntries(new FormData(e.target))); } catch (er) { $('#e').textContent = er.message; b.disabled = false; } });
}
async function start() {
  const inv = location.hash.match(/^#\/invite\/([\w-]{20,80})/), rst = location.hash.match(/^#\/reset\/([\w-]{20,80})/);
  if (inv) {
    let info; try { info = await api(`/auth/invite/${inv[1]}`); } catch (e) { app.innerHTML = `<div class="center"><div class="card auth"><h2>Invite</h2><p>${esc(e.message)}</p><a class="btn" href="/">Sign in</a></div></div>`; return; }
    return authScreen('Join BloxStash', [...(info.email ? [] : [['email', 'Email', 'email']]), ['name', 'Your name'], ['password', 'Choose a password (10+ characters)', 'password', 'minlength="10" autocomplete="new-password"']], 'Create my account', `Invited as <b>${esc(info.role)}</b>${info.email ? ` for ${esc(info.email)}` : ''}. The link works once.`, async (d) => { await api(`/auth/invite/${inv[1]}`, 'POST', { ...d, email: info.email || d.email }); location.hash = ''; boot(); });
  }
  if (rst) return authScreen('New password', [['password', 'New password (10+ characters)', 'password', 'minlength="10" autocomplete="new-password"']], 'Save', 'This link was made by the owner and works once.', async (d) => { await api(`/auth/reset/${rst[1]}`, 'POST', d); location.hash = ''; toast('Password saved: sign in'); boot(); });
  const st = await api('/auth/status');
  if (st.setupNeeded) return authScreen('Set up the owner account', [['code', st.setupHint === 'vercel' ? 'Setup code (Vercel > your project > Logs: the line "BloxStash owner setup code")' : 'Setup code (shown in the hub window on this PC)'], ['name', 'Your name'], ['email', 'Email', 'email'], ['password', 'Password (10+ characters)', 'password', 'minlength="10" autocomplete="new-password"']], 'Create owner account', 'This runs once. After it, people join only with your invite links.', async (d) => { await api('/auth/setup', 'POST', d); boot(); });
  return authScreen('Sign in', [['email', 'Email', 'email', 'autocomplete="username"'], ['password', 'Password', 'password', 'autocomplete="current-password"']], 'Sign in', 'Members only. Ask the owner for an invite link.', async (d) => { await api('/auth/login', 'POST', d); boot(); });
}
async function boot() {
  try { ME = await api('/api/me'); LIB = await api('/api/library'); } catch { return start(); }
  if (!location.hash || location.hash.startsWith('#/invite') || location.hash.startsWith('#/reset')) location.hash = '#/videos';
  route();
}
window.addEventListener('hashchange', () => { if (ME) route(); });

// ------------------------------------------------------------------ shell
function shell(tab, inner) {
  onClick = null; onChange = null;
  const a = ME.agent;
  app.innerHTML = `<div class="top"><span class="logo">BV</span><b>BloxStash</b>
    <nav>${[['videos', 'My videos'], ['new', '+ New video'], ['ai', 'Connect AI'], ...(['owner', 'admin'].includes(ME.user.role) ? [['members', 'Members']] : [])].map(([k, l]) => `<a href="#/${k}" class="${tab === k ? 'on' : ''}">${l}</a>`).join('')}</nav>
    <span class="spacer"></span>
    <span class="badge ${a.online ? 'ok' : 'warn'}" title="Videos render on the owner's PC">${a.online ? 'Render PC online' : `Render PC offline${a.lastSeen ? ' (seen ' + new Date(a.lastSeen).toLocaleString() + ')' : ''}`}</span>
    <span class="fine">${esc(ME.user.name)} · ${esc(ME.user.role)}</span><button class="ghost" id="out">Sign out</button></div><main>${inner}</main>`;
  $('#out').addEventListener('click', async () => { await api('/auth/logout', 'POST'); ME = null; start(); });
}
async function route() {
  clearInterval(timer);
  const h = location.hash.replace(/^#\//, '');
  const [tab, id] = h.split('/');
  try { ME = { ...ME, ...(await api('/api/me')) }; } catch { return; }
  if (tab === 'p' && id) return projectPage(id);
  if (tab === 'new') return newPage();
  if (tab === 'ai') return aiPage();
  if (tab === 'members') return membersPage();
  return videosPage();
}

// ------------------------------------------------------------------ pages
async function videosPage() {
  const list = await api('/api/projects');
  shell('videos', `<div class="row"><h2>My videos</h2><span class="spacer"></span><a class="btn" href="#/new">+ New video</a></div>
    ${ME.agent.online ? '' : '<p class="callout">The render PC is offline right now. You can still write stories and queue videos; they render as soon as the owner\'s PC is on.</p>'}
    <div class="grid">${list.map((p) => `<a class="card" href="#/p/${p.id}" style="text-decoration:none;color:inherit">
      ${p.files['thumbnail.png'] ? `<img class="sheet" src="${esc(p.files['thumbnail.png'].url)}" alt="" loading="lazy">` : ''}
      <h3>${esc(p.title)}</h3><p>${badge(p.status)} ${p.visibility === 'shared' ? '<span class="badge">shared</span>' : ''}</p><p class="fine">${p.mine ? 'Yours' : `By ${esc(p.ownerName || 'a member')}`} · ${new Date(p.updatedAt).toLocaleString()}</p></a>`).join('') || '<p class="fine">No videos yet.</p>'}</div>`);
}
function newPage() {
  if (ME.user.role === 'viewer') return shell('new', '<p>Viewers can watch and download shared videos but cannot create new ones.</p>');
  const draft = JSON.parse(localStorage.getItem('bx.newDraft') || '{}');
  const opt = (list, cur) => list.map(([v, l]) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`).join('');
  shell('new', `<div class="card"><h2>New Roblox story video</h2><p class="fine">50-60 seconds, 1080 x 1920, rendered in 3D with the BloxStash engine and its skills (roblox-reels, roblox-in-this-town, captions).</p>
    <form id="nf"><label><span>Story name</span><input name="title" value="${esc(draft.title || '')}" placeholder="In this town, nobody can lie"></label>
    <label><span>Your idea (kept; the AI builds on it, never replaces it)</span><textarea name="premise" style="min-height:120px">${esc(draft.premise || '')}</textarea></label>
    <div class="row"><label style="flex:1"><span>Format</span><select name="format">${opt([['town', 'Roblox In This Town'], ['world', 'Roblox In This World']], draft.format)}</select></label>
    <label style="flex:1"><span>World</span><select name="worldId">${opt(LIB.worlds.map((w) => [w.id, w.name]), draft.worldId)}</select></label>
    <label style="flex:1"><span>Length</span><select name="targetSeconds">${opt([50, 52, 55, 57, 60].map((n) => [String(n), `${n} seconds`]), draft.targetSeconds || '55')}</select></label></div>
    <div class="row"><label style="flex:1"><span>Main character</span><select name="hero">${opt(LIB.characters.map((c) => [c.id, c.name]), draft.hero)}</select></label>
    <label style="flex:1"><span>Friend</span><select name="friend">${opt([['', '— none —'], ...LIB.characters.map((c) => [c.id, c.name])], draft.friend)}</select></label>
    <label style="flex:1"><span>Who can see it</span><select name="visibility">${opt([['private', 'Only me'], ['shared', 'Everyone here']], draft.visibility)}</select></label></div>
    ${LIB.characters.length ? '' : '<p class="callout">The character library arrives when the owner\'s render PC connects for the first time.</p>'}
    <div class="row"><button type="submit" name="go" value="write">Create and write the story with AI</button><button type="submit" name="go" value="self" class="ghost">Create, I write it myself</button></div><p class="err" id="e"></p></form></div>`);
  const f = $('#nf');
  f.addEventListener('input', () => localStorage.setItem('bx.newDraft', JSON.stringify(Object.fromEntries(new FormData(f)))));
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); const go = e.submitter?.value; const d = Object.fromEntries(new FormData(f));
    if (!d.premise.trim() && !d.title.trim()) return ($('#e').textContent = 'Write your idea first.');
    e.submitter.disabled = true;
    try {
      const p = await api('/api/projects', 'POST', { ...d, castIds: [d.hero, d.friend].filter(Boolean) });
      localStorage.removeItem('bx.newDraft');
      if (go === 'write') await api(`/api/projects/${p.id}/write`, 'POST', { action: 'generate' }).catch(() => {});
      location.hash = `#/p/${p.id}`;
    } catch (er) { $('#e').textContent = er.message; e.submitter.disabled = false; }
  });
}

const DKEY = (id) => `bx.draft.${id}`;
async function projectPage(id) {
  let p;
  try { p = await api(`/api/projects/${id}`); } catch (e) { return shell('videos', `<p class="callout bad">${esc(e.message)}</p>`); }
  const local = JSON.parse(localStorage.getItem(DKEY(id)) || 'null');
  const unsaved = local && local.base === p.script && local.text !== p.script ? local.text : null; // edits the server has not confirmed
  const steps = [['draft', 'Story'], ['queued_preview', 'Preview'], ['stills_ready', 'Approve stills'], ['rendering', '3D render'], ['done', 'Video']];
  const order = ['draft', 'queued_preview', 'rendering_preview', 'stills_ready', 'queued_final', 'rendering', 'done'];
  const at = order.indexOf(p.status);
  const w = p.writer || {};
  const ed = p.canWrite;
  const prog = p.job?.state === 'running' && p.job.progress ? p.job.progress : null;
  shell('videos', `<div class="row"><a href="#/videos">← My videos</a><span class="spacer"></span>${badge(p.status)}</div>
  <div class="card"><h2>${esc(p.title)}</h2><div class="steps">${steps.map(([k, l]) => `<span class="${order.indexOf(k) < at ? 'done' : order.indexOf(k) === at || (k === 'queued_preview' && at === 2) || (k === 'rendering' && at === 4) ? 'on' : ''}">${l}</span>`).join('')}</div>
    ${p.lastError && p.status === 'failed' ? `<div class="callout bad"><b>What failed:</b> ${esc(p.lastError.stage)}: ${esc(p.lastError.message)}<br><span class="fine">Your story and settings are unchanged. Fix the story if needed (for length problems use Fit length), approve it again to retry.</span></div>` : ''}
    ${prog ? `<p class="fine">Render PC: ${esc(prog.step || 'working')} ${prog.frames ? `· ${prog.frames.done}/${prog.frames.total} ${esc(prog.frames.kind)}` : ''}</p><div class="bar"><i style="width:${prog.frames ? Math.round((100 * prog.frames.done) / prog.frames.total) : 10}%"></i></div>` : ''}
    ${['queued_preview', 'queued_final'].includes(p.status) && !ME.agent.online ? '<p class="callout">Queued. The render PC is offline; it starts automatically when the owner\'s PC is on.</p>' : ''}
    ${['queued_preview', 'rendering_preview', 'queued_final', 'rendering'].includes(p.status) && ed ? '<button class="danger" data-a="cancel-render">Cancel render (keeps everything)</button>' : ''}
  </div>
  ${p.files['captioned.mp4'] ? `<div class="card"><h3>Your video ${p.video ? `<span class="fine">${p.video.duration ? p.video.duration + ' s' : ''} ${p.video.width ? `· ${p.video.width}×${p.video.height}` : ''}</span>` : ''}</h3><video controls preload="metadata" src="${esc(p.files['captioned.mp4'].url)}"></video>
    <div class="row">${['captioned.mp4', 'clean.mp4', 'thumbnail.png', 'captions.srt', 'qa.json'].filter((n) => p.files[n]).map((n) => `<a class="btn ghost" href="${esc(p.files[n].download)}">⬇ ${esc(n)}</a>`).join('')}</div><p class="fine">Download links are private and valid for 1 hour (reload the page for new ones).</p></div>` : ''}
  ${p.status === 'stills_ready' && p.files['sheet.jpg'] ? `<div class="card"><h3>Preview stills: check the visual direction</h3><img class="sheet" src="${esc(p.files['sheet.jpg'].url)}" alt="preview stills">
    ${p.durationCheck ? `<p class="fine">Measured length: ${esc(p.durationCheck.seconds)} s (${p.durationCheck.state === 'pass' ? 'PASS' : 'outside 50-60 s'})</p>` : ''}
    ${ed ? '<button data-a="approve-stills">Approve stills and render the video</button>' : ''}</div>` : ''}
  <div class="two"><div class="card"><h3>Story <span class="badge" id="sv">${unsaved ? 'Unsaved changes' : 'Saved'}</span></h3>
    ${w.state === 'running' ? `<p class="callout">AI is writing (${esc(w.route)})… your current script stays until a valid new version arrives. <button class="ghost" data-a="cancel-write">Cancel</button></p>` : ''}
    ${['failed', 'interrupted'].includes(w.state) ? `<div class="callout bad"><b>Story generation failed.</b> ${esc(w.diagnostic?.cause || 'The writer stopped.')}<br><span class="fine">${esc(w.diagnostic?.details || '')}</span><br><span class="fine">Your idea, settings and script are unchanged.</span><div class="row"><button data-a="write" data-v="${esc(w.action || 'generate')}">Retry</button><a class="btn ghost" href="#/ai">Connect AI</a></div></div>` : ''}
    ${w.state === 'done' ? `<p class="callout ok">New version from ${esc(p.storyMeta?.provider || w.route)} (${esc(w.words)} words). The previous one is under Versions.</p>` : ''}
    <textarea id="script" ${ed ? '' : 'readonly'}>${esc(unsaved ?? p.script ?? '')}</textarea>
    <p class="fine" id="wc"></p>
    ${ed ? `<div class="row"><button data-a="write" data-v="generate" ${w.state === 'running' ? 'disabled' : ''}>Write with AI</button><button class="ghost" data-a="write" data-v="rewrite" ${!p.script || w.state === 'running' ? 'disabled' : ''}>Rewrite</button><button class="ghost" data-a="write" data-v="hook" ${!p.script || w.state === 'running' ? 'disabled' : ''}>Improve hook</button><button class="ghost" data-a="write" data-v="fit" ${!p.durationCheck || w.state === 'running' ? 'disabled' : ''}>Fit length</button><button class="ghost" data-a="save-version" ${p.script ? '' : 'disabled'}>Save version</button></div>
    <p><button data-a="approve-story" ${!['draft', 'failed', 'cancelled', 'stills_ready', 'done'].includes(p.status) ? 'disabled' : ''}>Approve story → make preview</button></p>` : ''}
    ${(p.scriptVersions || []).length ? `<details><summary>Versions (${p.scriptVersions.length})</summary>${p.scriptVersions.map((v, i) => ({ v, i })).reverse().map(({ v, i }) => `<div><b>v${v.n || i + 1}</b> <span class="fine">${new Date(v.at).toLocaleString()} · ${esc(v.source || '')}</span> ${ed ? `<button class="ghost" data-a="restore" data-i="${i}">Restore</button>` : ''}<pre class="v">${esc(v.script)}</pre></div>`).join('')}</details>` : ''}
  </div>
  <div class="card"><h3>Settings</h3>
    <label><span>Story name</span><input data-f="title" value="${esc(p.title)}" ${ed ? '' : 'disabled'}></label>
    <label><span>Your idea</span><textarea data-f="premise" style="min-height:110px" ${ed ? '' : 'disabled'}>${esc(p.premise)}</textarea></label>
    <label><span>Length</span><select data-f="targetSeconds" ${ed ? '' : 'disabled'}>${[50, 52, 55, 57, 60].map((n) => `<option ${n === p.targetSeconds ? 'selected' : ''} value="${n}">${n} seconds</option>`).join('')}</select></label>
    ${p.mine ? `<label><span>Who can see it</span><select data-f="visibility"><option value="private" ${p.visibility === 'private' ? 'selected' : ''}>Only me</option><option value="shared" ${p.visibility === 'shared' ? 'selected' : ''}>Everyone here</option></select></label>` : `<p class="fine">Shared by ${esc(p.ownerName || 'a member')}.</p>`}
    <p class="fine">Cast: ${esc((p.castIds || []).map((c) => LIB.characters.find((x) => x.id === c)?.name || c).join(', '))} · World: ${esc(LIB.worlds.find((x) => x.id === p.worldId)?.name || p.worldId || '')}</p>
    ${p.mine || ['owner', 'admin'].includes(ME.user.role) ? '<button class="danger" data-a="delete">Delete project</button>' : ''}</div></div>`);
  let rev = p.rev, base = p.script, saveT = 0;
  const ta = $('#script'), sv = $('#sv'), wc = () => { $('#wc').textContent = `${ta.value.split(/\s+/).filter(Boolean).length} words · aim about 180-215 for ${p.targetSeconds} s (the real length is measured from the voice)`; };
  wc();
  const save = async (fields) => {
    sv.textContent = 'Saving…';
    try { const r = await api(`/api/projects/${id}`, 'PUT', { ...fields, rev }); rev = r.rev; if ('script' in fields) { base = r.script; localStorage.removeItem(DKEY(id)); } sv.textContent = 'Saved'; }
    catch (e) { sv.textContent = 'Save failed'; toast(e.message); }
  };
  if (unsaved) save({ script: unsaved });
  if (ed) ta.addEventListener('input', () => { wc(); sv.textContent = 'Unsaved changes'; localStorage.setItem(DKEY(id), JSON.stringify({ base, text: ta.value })); clearTimeout(saveT); saveT = setTimeout(() => save({ script: ta.value }), 800); });
  app.querySelectorAll('[data-f]').forEach((el) => el.addEventListener('change', () => save({ [el.dataset.f]: el.dataset.f === 'targetSeconds' ? Number(el.value) : el.value })));
  onClick = async (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return;
    const a = b.dataset.a;
    if (saveT) { clearTimeout(saveT); saveT = 0; if (ed && ta.value !== base) await save({ script: ta.value }); } // save typing before any action
    try {
      if (a === 'delete') { if (!confirm('Delete this project and its videos? This cannot be undone.')) return; await api(`/api/projects/${id}`, 'DELETE'); location.hash = '#/videos'; return; }
      if (a === 'restore') { if (!confirm('Restore this version? The current script is kept as a version.')) return; await api(`/api/projects/${id}/versions/${b.dataset.i}/restore`, 'POST'); }
      else if (a === 'write') await api(`/api/projects/${id}/write`, 'POST', { action: b.dataset.v });
      else await api(`/api/projects/${id}/${a}`, 'POST');
      toast({ 'approve-story': 'Queued: the render PC makes preview stills next', 'approve-stills': 'Queued: the render PC renders the 3D video next', 'cancel-render': 'Cancelled. Nothing was deleted.', 'cancel-write': 'Cancelled. Nothing was changed.' }[a] || 'Done');
      projectPage(id);
    } catch (er) { toast(er.message); }
  };
  const busy = w.state === 'running' || ['queued_preview', 'rendering_preview', 'queued_final', 'rendering'].includes(p.status);
  if (busy) timer = setInterval(async () => { if (document.activeElement === ta || saveT) return; const q = await api(`/api/projects/${id}`).catch(() => null); if (q && (q.status !== p.status || q.writer?.state !== w.state || JSON.stringify(q.job?.progress) !== JSON.stringify(p.job?.progress))) projectPage(id); }, 5000);
}

async function aiPage() {
  const d = await api('/api/keys');
  shell('ai', `<div class="card"><h2>Connect AI</h2><p class="fine">Your key writes your stories. It is stored encrypted on the server and never shown to anyone (the owner included). ${d.canShare ? 'As owner you can share a key so members can use it without seeing it.' : ''}</p></div>
  <div class="grid">${Object.entries(d.providers).map(([id, pv]) => { const k = d.keys[id] || {}; const st = k.status?.state; return `<div class="card"><h3>${esc(pv.name)} ${k.sharedByOwner ? '<span class="badge ok">shared by the owner</span>' : st === 'connected' ? '<span class="badge ok">Connected</span>' : st === 'failed' ? '<span class="badge bad">Failed</span>' : k.saved ? '<span class="badge warn">Saved, not tested</span>' : '<span class="badge">Not connected</span>'}</h3>
    <label><span>API key</span><input data-k="${id}" type="password" autocomplete="off" placeholder="${k.last4 ? 'saved, ends in ' + esc(k.last4) : 'paste your key'}"></label>
    <label><span>Model</span><input data-m="${id}" value="${esc(k.model || pv.model)}"></label>
    ${d.canShare ? `<label class="row"><input type="checkbox" data-s="${id}" ${k.shared ? 'checked' : ''} style="width:auto;min-height:auto"> Share with members (they cannot see the key)</label>` : ''}
    ${k.status?.detail ? `<p class="fine">${esc(k.status.detail)}</p>` : ''}
    <div class="row"><button data-a="save" data-id="${id}">Save</button><button class="ghost" data-a="test" data-id="${id}" ${k.saved ? '' : 'disabled'}>Test connection</button>${k.saved && !k.sharedByOwner ? `<button class="danger" data-a="del" data-id="${id}">Delete</button>` : ''}</div></div>`; }).join('')}</div>`);
  onClick = async (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return; const id = b.dataset.id;
    try {
      if (b.dataset.a === 'save') await api(`/api/keys/${id}`, 'PUT', { key: $(`[data-k="${id}"]`).value.trim() || undefined, model: $(`[data-m="${id}"]`).value.trim(), ...($(`[data-s="${id}"]`) ? { shared: $(`[data-s="${id}"]`).checked } : {}) });
      if (b.dataset.a === 'test') { b.textContent = 'Testing…'; const r = await api(`/api/keys/${id}/test`, 'POST'); toast(r.state === 'connected' ? `Connected: ${r.detail}` : `Not connected: ${r.detail}`); }
      if (b.dataset.a === 'del') { if (!confirm('Delete this key?')) return; await api(`/api/keys/${id}`, 'DELETE'); }
      aiPage();
    } catch (er) { toast(er.message); }
  };
}

async function membersPage() {
  const d = await api('/auth/members');
  shell('members', `<div class="card"><h2>Members & access</h2><form id="inv" class="row"><input name="email" type="email" placeholder="friend@example.com (optional)" style="flex:2"><select name="role" style="flex:1"><option value="editor">Editor</option><option value="viewer">Viewer</option>${ME.user.role === 'owner' ? '<option value="admin">Admin</option>' : ''}</select><select name="days" style="flex:1"><option value="1">1 day</option><option value="7" selected>7 days</option><option value="30">30 days</option></select><button>Create invite link</button></form><div id="out"></div></div>${ME.user.role === 'owner' ? '<div class="card"><h3>Render PC</h3><p class="fine">Videos render on your PC. Put these two lines in <b>.env.local</b> in the BloxStash folder on that PC, then run <b>npm run render-pc</b>. Keep the token private: it lets a PC take render jobs.</p><button class="ghost" data-a="agent">Show PC connection lines</button><div id="agentout"></div></div>' : ''}
  <div class="card"><table><tr><th>Name</th><th>Email</th><th>Role</th><th>Last sign-in</th><th></th></tr>${d.members.map((m) => `<tr><td>${esc(m.name)}</td><td>${esc(m.email)}</td><td>${m.role === 'owner' ? 'owner' : `<select data-role="${m.id}">${['admin', 'editor', 'viewer'].map((r) => `<option ${r === m.role ? 'selected' : ''}>${r}</option>`).join('')}</select>`}</td><td>${m.lastLogin ? new Date(m.lastLogin).toLocaleString() : '—'}</td><td>${m.role === 'owner' ? '' : `<button class="ghost" data-a="reset" data-id="${m.id}">Reset link</button> <button class="${m.disabled ? '' : 'danger'}" data-a="${m.disabled ? 'restore' : 'revoke'}" data-id="${m.id}">${m.disabled ? 'Restore' : 'Revoke'}</button>`}</td></tr>`).join('')}</table>
  <h3>Open invites</h3>${d.invites.filter((i) => !i.used_at && !i.revoked_at && i.expires_at > new Date().toISOString()).map((i) => `<p>${esc(i.email || 'any email')} as ${esc(i.role)}, until ${new Date(i.expires_at).toLocaleString()} <button class="ghost" data-a="cancel" data-id="${i.id}">Cancel</button></p>`).join('') || '<p class="fine">None.</p>'}</div>`);
  $('#inv').addEventListener('submit', async (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); try { const r = await api('/auth/invites', 'POST', { email: f.email || undefined, role: f.role, days: Number(f.days) }); $('#out').innerHTML = `<p class="callout ok">Send this link (works once): <input readonly value="${esc(r.link)}"></p>`; } catch (er) { toast(er.message); } });
  onClick = async (e) => { const b = e.target.closest('[data-a]'); if (!b) return; try {
    if (b.dataset.a === 'agent') { const r = await api('/auth/agent-setup'); $('#agentout').innerHTML = `<textarea readonly rows="2" style="width:100%;font-family:monospace">HUB_URL=${esc(r.hubUrl)}
AGENT_TOKEN=${esc(r.agentToken)}</textarea>`; return; }
    if (b.dataset.a === 'reset') { const r = await api(`/auth/members/${b.dataset.id}/reset`, 'POST'); $('#out').innerHTML = `<p class="callout ok">Password reset link (works once, 2 days): <input readonly value="${esc(r.link)}"></p>`; return; }
    if (b.dataset.a === 'revoke' && !confirm('Revoke access? They are signed out at once.')) return;
    if (['revoke', 'restore'].includes(b.dataset.a)) await api(`/auth/members/${b.dataset.id}`, 'PATCH', { disabled: b.dataset.a === 'revoke' });
    if (b.dataset.a === 'cancel') await api(`/auth/invites/${b.dataset.id}`, 'DELETE');
    membersPage();
  } catch (er) { toast(er.message); } };
  onChange = async (e) => { const s = e.target.closest('[data-role]'); if (!s) return; try { await api(`/auth/members/${s.dataset.role}`, 'PATCH', { role: s.value }); toast('Role changed'); } catch (er) { toast(er.message); } };
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
boot();

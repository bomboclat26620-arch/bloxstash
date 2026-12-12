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
  let r;
  // the browser says only "Failed to fetch" when no answer arrives at all: say what that means
  try { r = await fetch(path, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-BloxStash': '1' }, body: body ? JSON.stringify(body) : undefined }); }
  catch { throw Object.assign(new Error(navigator.onLine === false ? 'You are offline. Reconnect to the internet and try again; nothing was lost.' : 'No answer from the website (your connection dropped or the server was restarting). Try again in a moment; nothing was lost.'), { status: 0 }); }
  const d = await r.json().catch(() => ({}));
  // session ended while signed in: show the sign-in screen once (never retry in a loop)
  if (r.status === 401 && path.startsWith('/api/')) { if (ME) { ME = null; clearInterval(timer); start(); } throw Object.assign(new Error('Signed out'), { status: 401 }); }
  if (!r.ok) throw Object.assign(new Error(d.error || (r.status === 504 || r.status === 502 ? `The server took too long to answer (HTTP ${r.status}). Try again; nothing was lost.` : `The server could not finish this (HTTP ${r.status}). Try again.`)), { status: r.status });
  return d;
}
function toast(t) { const el = $('#toast'); el.textContent = t; el.style.display = 'block'; clearTimeout(toast.t); toast.t = setTimeout(() => { el.style.display = 'none'; }, 4200); }
const STATUS = { draft: ['Story', 'warn'], queued_preview: ['Waiting for the render PC (preview)', 'warn'], rendering_preview: ['Making preview stills', 'warn'], stills_ready: ['Preview ready: approve it', 'ok'], queued_final: ['Waiting for the render PC (video)', 'warn'], rendering: ['Rendering the 3D video', 'warn'], done: ['Video ready', 'ok'], failed: ['Failed (your work is kept)', 'bad'], cancelled: ['Cancelled (your work is kept)', 'bad'] };
const badge = (s) => { const [t, c] = STATUS[s] || [s, '']; return `<span class="badge ${c}">${esc(t)}</span>`; };
const BRAND = '<div class="brand"><span class="brand-mark">BV</span><div><strong>BloxStash</strong><small>3D STUDIO</small></div></div>';
const initials = (n) => String(n || '?').trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2);
const thumbOf = (p) => (p.files['thumbnail.png'] || p.files['sheet.jpg'])?.url;

// ------------------------------------------------------------------ auth screens
const GBTN = (href, label) => `<a class="btn gbtn" href="${href}"><b>G</b>${esc(label)}</a>`;
function authScreen(title, fields, button, sub, onSubmit, top = '') {
  app.innerHTML = `<div class="center"><div class="card auth">${BRAND}
    <h2>${esc(title)}</h2>${sub ? `<p class="fine">${sub}</p>` : ''}${top}
    <form id="f">${fields.map(([n, l, t = 'text', ex = '']) => `<label><span>${esc(l)}</span><input name="${n}" type="${t}" ${ex} required></label>`).join('')}<button type="submit">${esc(button)}</button><p class="err" id="e"></p></form></div></div>`;
  $('#f').addEventListener('submit', async (e) => { e.preventDefault(); const b = $('#f button'); b.disabled = true; try { await onSubmit(Object.fromEntries(new FormData(e.target))); } catch (er) { $('#e').textContent = er.message; b.disabled = false; } });
}
async function start() {
  const se = location.hash.match(/^#\/signin-error\/(.+)$/);
  if (se) { app.innerHTML = `<div class="center"><div class="card auth">${BRAND}<h2>Sign-in did not work</h2><p class="callout bad">${esc(decodeURIComponent(se[1]))}</p><a class="btn" href="/">Back to sign in</a></div></div>`; history.replaceState(null, '', '/'); return; }
  const st = await api('/auth/status').catch(() => ({}));
  const inv = location.hash.match(/^#\/invite\/([\w-]{20,80})/), rst = location.hash.match(/^#\/reset\/([\w-]{20,80})/);
  if (inv) {
    let info; try { info = await api(`/auth/invite/${inv[1]}`); } catch (e) { app.innerHTML = `<div class="center"><div class="card auth"><h2>Invite</h2><p>${esc(e.message)}</p><a class="btn" href="/">Sign in</a></div></div>`; return; }
    return authScreen('Join BloxStash', [...(info.email ? [] : [['email', 'Email', 'email']]), ['name', 'Your name'], ['password', 'Choose a password (10+ characters)', 'password', 'minlength="10" autocomplete="new-password"']], 'Create my account', `Invited as <b>${esc(info.role)}</b>${info.email ? ` for ${esc(info.email)}` : ''}. The link works once.`, async (d) => { await api(`/auth/invite/${inv[1]}`, 'POST', { ...d, email: info.email || d.email }); location.hash = ''; boot(); }, st.google ? `${GBTN(`/auth/google/start?invite=${inv[1]}`, 'Join with Google')}<p class="or">or create a password</p>` : '');
  }
  if (rst) return authScreen('New password', [['password', 'New password (10+ characters)', 'password', 'minlength="10" autocomplete="new-password"']], 'Save', 'This link was made by the owner and works once.', async (d) => { await api(`/auth/reset/${rst[1]}`, 'POST', d); location.hash = ''; toast('Password saved: sign in'); boot(); });
  if (st.setupNeeded) return authScreen('Set up the owner account', [['code', st.setupHint === 'vercel' ? 'Setup code (Vercel > your project > Logs: the line "BloxStash owner setup code")' : 'Setup code (shown in the hub window on this PC)'], ['name', 'Your name'], ['email', 'Email', 'email'], ['password', 'Password (10+ characters)', 'password', 'minlength="10" autocomplete="new-password"']], 'Create owner account', 'This runs once. After it, people join only with your invite links.', async (d) => { await api('/auth/setup', 'POST', d); boot(); });
  return authScreen('Sign in', [['email', 'Email', 'email', 'autocomplete="username"'], ['password', 'Password', 'password', 'autocomplete="current-password"']], 'Sign in', 'Members only. Ask the owner for an invite link.', async (d) => { await api('/auth/login', 'POST', d); boot(); }, st.google ? `${GBTN('/auth/google/start', 'Continue with Google')}${st.ownerPending ? '<p class="callout">Owner: continue with Google using your owner email to finish setting up.</p>' : ''}<p class="or">or sign in with email</p>` : '');
}
function applyTheme(t) { document.documentElement.dataset.theme = t === 'light' ? 'light' : 'dark'; localStorage.setItem('bx.theme', document.documentElement.dataset.theme); }
applyTheme(localStorage.getItem('bx.theme'));
async function boot() {
  try { ME = await api('/api/me'); LIB = await api('/api/library'); } catch { return start(); }
  if (ME.prefs?.theme) applyTheme(ME.prefs.theme);
  if (!location.hash || location.hash.startsWith('#/invite') || location.hash.startsWith('#/reset')) location.hash = '#/home';
  route();
}
window.addEventListener('hashchange', () => { if (ME) route(); });

// ------------------------------------------------------------------ shell
const TITLES = { characters: ['Characters', 'Your blocky cast. Saved by the render PC into the library the 3D renderer uses.'], worlds: ['Worlds', 'The 3D towns your stories happen in.'], skills: ['Skills', 'The production skills behind every story and video.'], schedule: ['Schedule', 'Plan when each video goes out. Default time zone: Asia/Jakarta.'], autopost: ['Auto Post', 'Your connected channels, how new videos reach your calendar, and every approval.'], analytics: ['Analytics', 'Real numbers from your connected accounts. Nothing here is made up.'], home: ['Home', 'Your workspace at a glance, from real data.'], radar: ['Radar', 'Roblox story inspiration from YouTube: save, analyse, create your own version.'], videos: ['My Videos', 'Your stories and the ones shared with everyone here.'], maker: ['Video Maker', 'Roblox-style 3D story reels: three.js in Remotion, Kokoro voice, word-synced captions, QA (Roblox Reels skill).'], new: ['New Video', '50-60 seconds · 1080 x 1920 · rendered in 3D on the BloxStash engine.'], ai: ['Connect AI', 'Your own key writes your stories.'], members: ['Members', 'Invite friends, roles, access and the render PC.'], owner: ['Owner Control', 'Only you. Real numbers from the database, health, backups and versions.'] };
function shell(tab, inner, title) {
  onClick = null; onChange = null;
  const a = ME.agent, [t, sub] = title || TITLES[tab] || TITLES.videos;
  const nav = [['home', '⌂', 'Home'], ['radar', '◈', 'Radar'], ['maker', '▤', 'Video Maker'], ['videos', '▶', 'My Videos'], ['characters', '☺', 'Characters'], ['worlds', '⌖', 'Worlds'], ['schedule', '▦', 'Schedule'], ['autopost', '⇪', 'Auto Post'], ['analytics', '▲', 'Analytics'], ['skills', '✦', 'Skills'], ['ai', '⌁', 'Connect AI'], ...(['owner', 'admin'].includes(ME.user.role) ? [['members', '◎', 'Members']] : []), ...(ME.isOwner ? [['owner', '⛨', 'Owner Control']] : [])];
  const pc = `<span class="pc-pill ${a.online ? 'on' : 'off'}" title="Videos render on the owner's PC"><i></i>${a.online ? 'Render PC online' : 'Render PC offline'}</span>`;
  app.innerHTML = `<div class="shell"><aside id="sidebar">${BRAND}
    ${ME.user.role === 'viewer' ? '' : '<a class="btn new-video" href="#/new">+ New Video</a>'}
    <nav id="sidenav">${nav.map(([k, i, l]) => `<a href="#/${k}" class="${tab === k ? 'active' : ''}"><span>${i}</span>${l}</a>`).join('')}</nav>
    <div class="sidebar-foot">${pc}${a.online || !a.lastSeen ? '' : `<p>Last seen ${esc(new Date(a.lastSeen).toLocaleString())}</p>`}
      <button class="ghost small theme-btn" id="theme">${document.documentElement.dataset.theme === 'light' ? '☾ Dark mode' : '☀ Light mode'}</button>
      <div class="me"><span class="avatar">${esc(initials(ME.user.name))}</span><div><b>${esc(ME.user.name)}</b><small>${esc(ME.user.role)}</small></div><span class="spacer"></span><button class="ghost small" id="out">Sign out</button></div></div></aside>
    <div id="main"><header id="topbar"><div class="top-title"><h1>${esc(t)}</h1><p>${esc(sub)}</p></div><div class="top-actions">${pc}<span class="avatar" title="${esc(ME.user.name)}">${esc(initials(ME.user.name))}</span></div></header>
    <section id="page">${inner}</section></div></div>`;
  $('#out').addEventListener('click', async () => { await api('/auth/logout', 'POST'); ME = null; start(); });
  $('#theme').addEventListener('click', async (e) => { const t = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'; applyTheme(t); e.target.textContent = t === 'light' ? '☾ Dark mode' : '☀ Light mode'; ME.prefs = await api('/api/prefs', 'PUT', { theme: t }).catch(() => ME.prefs); });
}
async function route() {
  clearInterval(timer);
  const h = location.hash.replace(/^#\//, '');
  const [tab, id] = h.split('/');
  // refreshed in the background (one round trip less before every page); a lost session still shows the sign-in screen
  api('/api/me').then((m) => { if (ME) ME = { ...ME, ...m }; }).catch(() => {});
  if (tab === 'p' && id) return projectPage(id);
  if (tab === 'edit' && id) return editorPage(id);
  if (tab === 'maker') return makerPage();
  if (tab === 'new') return newPage();
  if (tab === 'ai') return aiPage();
  if (tab === 'members') return membersPage();
  if (tab === 'owner') return ownerPage();
  if (tab === 'videos') return videosPage();
  if (tab === 'radar') return radarPage();
  if (tab === 'characters') return charactersPage();
  if (tab === 'worlds') return worldsPage();
  if (tab === 'skills') return skillsPage();
  if (tab === 'schedule') return schedulePage();
  if (tab === 'autopost') return autopostPage(id, h.split('/').slice(2).join('/'));
  if (tab === 'analytics') return analyticsPage(id, h.split('/')[2]);
  return homePage();
}

// ------------------------------------------------------------------ pages
async function videosPage() {
  const list = await api('/api/projects');
  shell('videos', `${ME.agent.online ? '' : '<p class="callout">The render PC is offline right now. You can still write stories and queue videos; they render as soon as the owner\'s PC is on.</p>'}
    ${list.length ? `<div class="vgrid">${list.map((p) => `<a class="vcard" href="#/p/${p.id}">
      <div class="vthumb">${thumbOf(p) ? `<img src="${esc(thumbOf(p))}" alt="" loading="lazy">` : '<span class="ph">🎬</span>'}${p.visibility === 'shared' ? '<span class="badge">Shared</span>' : ''}</div>
      <div class="vbody"><h4>${esc(p.title)}</h4><div>${badge(p.status)}</div><span class="fine">${p.mine ? 'Yours' : `By ${esc(p.ownerName || 'a member')}`} · ${new Date(p.updatedAt).toLocaleString()}</span></div></a>`).join('')}</div>`
    : `<div class="card empty"><h3>No videos yet</h3><p>Write an idea, let AI turn it into a 55-second story, approve it, and the render PC makes the 3D video.</p>${ME.user.role === 'viewer' ? '' : '<a class="btn" href="#/new">+ New Video</a>'}</div>`}`);
}
async function makerPage() {
  const list = await api('/api/projects');
  const p = list.find((x) => x.canWrite) || list[0];
  if (p) { location.replace(`#/p/${p.id}`); return; }
  shell('maker', `<div class="card empty"><h3>No project open</h3><p>Start a new video and it opens here, in the Video Maker.</p>${ME.user.role === 'viewer' ? '' : '<a class="btn" href="#/new">+ New Video</a>'}</div>`);
}
function newPage() {
  if (ME.user.role === 'viewer') return shell('new', '<p>Viewers can watch and download shared videos but cannot create new ones.</p>');
  const draft = JSON.parse(localStorage.getItem('bx.newDraft') || '{}');
  const opt = (list, cur) => list.map(([v, l]) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`).join('');
  shell('new', `<div class="card" style="max-width:880px"><span class="eyebrow">Roblox story video</span><h2>What happens in your town?</h2><p class="fine">Rendered in 3D with the BloxStash engine and its skills (roblox-reels, roblox-in-this-town, captions).</p>
    <form id="nf"><label><span>Story name</span><input name="title" value="${esc(draft.title || '')}" placeholder="In this town, nobody can lie"></label>
    <label><span>Your idea (kept; the AI builds on it, never replaces it)</span><textarea name="premise" style="min-height:120px">${esc(draft.premise || '')}</textarea></label>
    <div class="row"><label style="flex:1"><span>Format</span><select name="format">${opt([['town', 'Roblox In This Town'], ['world', 'Roblox In This World']], draft.format)}</select></label>
    <label style="flex:1"><span>World</span><select name="worldId">${opt(LIB.worlds.map((w) => [w.id, w.name]), draft.worldId)}</select></label>
    <label style="flex:1"><span>Length</span><select name="targetSeconds">${opt([50, 52, 55, 57, 60].map((n) => [String(n), `${n} seconds`]), draft.targetSeconds || '55')}</select></label></div>
    <div class="row"><label style="flex:1"><span>Main character</span><select name="hero">${opt(LIB.characters.map((c) => [c.id, c.name]), draft.hero)}</select></label>
    <label style="flex:1"><span>Friend</span><select name="friend">${opt([['', '— none —'], ...LIB.characters.map((c) => [c.id, c.name])], draft.friend)}</select></label>
    <label style="flex:1"><span>Who can see it</span><select name="visibility">${opt([['private', 'Only me'], ['shared', 'Everyone here']], draft.visibility)}</select></label></div>
    ${LIB.characters.length ? '' : '<p class="callout">The character library arrives when the owner\'s render PC connects for the first time.</p>'}
    <fieldset id="musicAsk" class="music-ask"><legend>Background music (required)</legend><label class="row"><input type="radio" name="music" value="yes" required ${draft.music === 'yes' ? 'checked' : ''}> Yes, use the song</label><label class="row"><input type="radio" name="music" value="no" ${draft.music === 'no' ? 'checked' : ''}> No music</label></fieldset>
    <div class="row"><button type="submit" name="go" value="write">Create and write the story with AI</button><button type="submit" name="go" value="self" class="ghost">Create, I write it myself</button></div><p class="err" id="e"></p></form></div>`);
  const f = $('#nf');
  api('/api/music').then((m) => { if (m.allVideos && $('#musicAsk')) $('#musicAsk').innerHTML = '<legend>Background music</legend><p class="fine">Yes: you turned on music for all videos (Auto Post page).</p>'; }).catch(() => {});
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
// ---- Projects panel of Video Maker: own scroll, search, sort, collapse to a slim strip (remembered)
let PJ = { collapsed: localStorage.getItem('bx.projCollapsed') === '1', q: '', sort: localStorage.getItem('bx.projSort') || 'edited' };
const agoW = (iso) => { const s = (Date.now() - Date.parse(iso)) / 1000; return !iso ? '' : s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : new Date(iso).toLocaleDateString(); };
const storyBadge = (x) => (['done', 'stills_ready', 'queued_final', 'rendering', 'queued_preview', 'rendering_preview'].includes(x.status) ? ['Story approved', 'ok'] : x.writer?.state === 'running' ? ['Writing…', 'warn'] : String(x.script || '').trim() ? ['Story written', 'warn'] : ['No story yet', '']);
const renderBadge = (x) => (x.status === 'done' ? ['Video ready', 'ok'] : x.status === 'failed' ? ['Failed', 'bad'] : ['queued_preview', 'rendering_preview', 'queued_final', 'rendering'].includes(x.status) ? [(STATUS[x.status] || [x.status])[0], 'warn'] : x.status === 'stills_ready' ? ['Stills ready', 'warn'] : ['Not rendered', '']);
function pjList(list) {
  const q = PJ.q.trim().toLowerCase();
  const by = { edited: (a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)), created: (a, b) => String(b.createdAt).localeCompare(String(a.createdAt)), name: (a, b) => a.title.localeCompare(b.title), status: (a, b) => renderBadge(a)[0].localeCompare(renderBadge(b)[0]) };
  return list.filter((x) => !q || `${x.title} ${x.premise || ''} ${x.format || ''}`.toLowerCase().includes(q)).sort(by[PJ.sort] || by.edited);
}
function pjCards(list, curId) {
  return pjList(list).map((x) => { const th = (x.files?.['thumbnail.png'] || x.files?.['sheet.jpg'])?.url, [ss, sc] = storyBadge(x), [rs, rc] = renderBadge(x);
    return `<div class="pj-card ${x.id === curId ? 'on' : ''}"><a class="pj-main" href="#/p/${x.id}" ${x.id === curId ? 'aria-current="page"' : ''}><span class="pj-thumb">${th ? `<img src="${esc(th)}" alt="" loading="lazy">` : ''}<i>${esc((x.title || '?').slice(0, 1))}</i></span>
      <span class="pj-info"><b title="${esc(x.title)}">${esc(x.title)}</b><small>${esc(x.format || 'In This Town')} · ${esc(agoW(x.updatedAt))}${x.mine ? '' : ` · by ${esc(x.ownerName || 'a member')}`}</small><span class="pj-badges"><span class="badge ${sc}">${esc(ss)}</span><span class="badge ${rc}">${esc(rs)}</span></span></span></a>
      ${x.canWrite ? `<span class="pj-acts"><button class="ghost small" data-a="pj-dup" data-id="${x.id}" title="Duplicate" aria-label="Duplicate">⧉</button>${x.mine || ['owner', 'admin'].includes(ME.user.role) ? `<button class="ghost small" data-a="pj-del" data-id="${x.id}" title="Delete" aria-label="Delete">🗑</button>` : ''}</span>` : ''}</div>`; }).join('')
    || `<p class="fine">${list.length ? 'No project matches the search.' : 'No projects yet.'}</p>`;
}
function projectsPanel(list, curId) {
  if (PJ.collapsed) return `<button class="ghost small pj-toggle" data-a="pj-toggle" title="Show the projects list" aria-label="Expand projects">»</button>${ME.user.role === 'viewer' ? '' : '<a class="btn small pj-new" href="#/new" title="New project" aria-label="New project">+</a>'}
    <div class="pj-strip">${pjList(list).map((x) => `<a class="pj-dot ${x.id === curId ? 'on' : ''}" href="#/p/${x.id}" title="${esc(x.title)}">${esc((x.title || '?').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase())}</a>`).join('')}</div>`;
  return `<div class="panel-head">Projects <span class="fine">${list.length}</span><span class="spacer"></span><button class="ghost small" data-a="pj-toggle" title="Collapse the projects list" aria-label="Collapse projects">«</button></div>
    <div class="pj-tools"><input id="pjq" type="search" placeholder="Search projects" value="${esc(PJ.q)}" aria-label="Search projects"><select id="pjsort" aria-label="Sort projects">${[['edited', 'Last edited'], ['created', 'Newest'], ['name', 'Name'], ['status', 'Render status']].map(([k, l]) => `<option value="${k}" ${PJ.sort === k ? 'selected' : ''}>${l}</option>`).join('')}</select>${ME.user.role === 'viewer' ? '' : '<a class="btn small" href="#/new">+ New Project</a>'}</div>
    <div class="panel-body pj-list" id="pjlist">${pjCards(list, curId)}</div>`;
}
function wireProjectsPanel(list, curId) {
  const panel = $('#pjpanel'); if (!panel) return;
  const redraw = () => { panel.innerHTML = projectsPanel(list, curId); panel.classList.toggle('collapsed', PJ.collapsed); panel.parentElement.classList.toggle('proj-collapsed', PJ.collapsed); };
  panel.addEventListener('input', (e) => { if (e.target.id === 'pjq') { PJ.q = e.target.value; $('#pjlist').innerHTML = pjCards(list, curId); } });
  panel.addEventListener('change', (e) => { if (e.target.id === 'pjsort') { PJ.sort = e.target.value; localStorage.setItem('bx.projSort', PJ.sort); $('#pjlist').innerHTML = pjCards(list, curId); } });
  panel.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return;
    e.preventDefault(); e.stopPropagation();
    try {
      if (b.dataset.a === 'pj-toggle') { PJ.collapsed = !PJ.collapsed; localStorage.setItem('bx.projCollapsed', PJ.collapsed ? '1' : '0'); return redraw(); }
      if (b.dataset.a === 'pj-dup') { const np = await api(`/api/projects/${b.dataset.id}/duplicate`, 'POST'); toast('Duplicated: story, settings and skills copied'); location.hash = `#/p/${np.id}`; return; }
      if (b.dataset.a === 'pj-del') {
        const x = list.find((y) => y.id === b.dataset.id);
        if (!confirm(`Delete "${x?.title}" and its videos? This cannot be undone.`)) return;
        await api(`/api/projects/${b.dataset.id}`, 'DELETE'); toast('Project deleted');
        if (b.dataset.id === curId) { location.hash = '#/maker'; return; }
        list.splice(list.indexOf(x), 1); redraw();
      }
    } catch (er) { toast(er.message); }
  });
}
async function projectPage(id) {
  let p, list = [];
  try { [p, list] = await Promise.all([api(`/api/projects/${id}`), api('/api/projects').catch(() => [])]); } catch (e) { return shell('maker', `<p class="callout bad">${esc(e.message)}</p>`); }
  const local = JSON.parse(localStorage.getItem(DKEY(id)) || 'null');
  const unsaved = local && local.base === p.script && local.text !== p.script ? local.text : null; // edits the server has not confirmed
  const steps = [['draft', 'Story'], ['queued_preview', 'Preview'], ['stills_ready', 'Approve stills'], ['rendering', '3D render'], ['done', 'Video']];
  const order = ['draft', 'queued_preview', 'rendering_preview', 'stills_ready', 'queued_final', 'rendering', 'done'];
  const at = order.indexOf(p.status);
  const w = p.writer || {};
  const ed = p.canWrite;
  const prog = p.job?.state === 'running' && p.job.progress ? p.job.progress : null;
  const busyNow = ['queued_preview', 'rendering_preview', 'queued_final', 'rendering'].includes(p.status);
  const words = (p.script || '').split(/\s+/).filter(Boolean).length;
  // pipeline, like the PC app's Generate Full Video panel
  const pipe = [
    ['Story written', words >= 120 ? 'done' : w.state === 'running' ? 'on' : '', words ? `${words} words` : 'write it or use Write with AI'],
    ['Story approved', at >= 1 ? 'done' : '', at >= 1 ? '' : 'press Approve story'],
    ['Preview stills (render PC)', at >= 3 ? 'done' : at === 1 || at === 2 ? 'on' : '', at === 1 && !ME.agent.online ? 'waiting for the render PC' : at === 2 && prog ? esc(prog.step || 'working') : ''],
    ['Stills approved', at >= 4 ? 'done' : at === 3 ? 'on' : '', at === 3 ? 'check the stills, then approve' : ''],
    ['3D render, voice, captions, QA (render PC)', at >= 6 ? 'done' : at === 4 || at === 5 ? 'on' : '', at === 4 && !ME.agent.online ? 'waiting for the render PC' : at === 5 && prog ? `${esc(prog.step || 'working')}${prog.frames ? ` · ${prog.frames.done}/${prog.frames.total} ${esc(prog.frames.kind)}` : ''}` : ''],
    ['Video ready to download', at >= 6 ? 'done' : '', ''],
  ];
  if (p.status === 'failed') { const i = pipe.findIndex((x) => x[1] !== 'done'); if (i >= 0) pipe[i] = [pipe[i][0], 'bad', esc(p.lastError?.stage || 'failed')]; }
  const primary = !ed ? '' : p.status === 'stills_ready' ? '<button class="big" data-a="approve-stills">APPROVE STILLS → RENDER VIDEO</button>'
    : busyNow ? '<button class="danger" data-a="cancel-render">Cancel render</button>'
    : `<button class="big" data-a="approve-story" ${['draft', 'failed', 'cancelled', 'stills_ready', 'done'].includes(p.status) ? '' : 'disabled'}>${p.status === 'done' ? 'RENDER AGAIN' : 'APPROVE STORY → MAKE PREVIEW'}</button>`;
  const castNames = (p.castIds || []).map((c) => LIB.characters.find((x) => x.id === c)?.name || c).join(', ') || '—';
  const worldName = LIB.worlds.find((x) => x.id === p.worldId)?.name || p.worldId || '—';
  const vmTab = ['story', 'skills', 'settings', 'export', 'engine'].includes(localStorage.getItem('bx.vmTab')) ? localStorage.getItem('bx.vmTab') : 'story';
  const makeOpen = localStorage.getItem('bx.makeOpen') !== '0';
  const failedJob = p.status === 'failed' && p.lastError;
  const finalFile = p.files['captioned.mp4'];
  const sel = p.skills?.length ? p.skills : ['roblox-reels', 'roblox-in-this-town', 'captions'];
  const tabs = [['story', 'Story'], ['skills', `Production Skills (${sel.length})`], ['settings', 'Characters, World & Settings'], ['export', 'Export'], ['engine', 'Engine']];
  shell('maker', `<div class="card vm-toolbar"><span class="vm-title">${esc(p.title)}</span><span class="badge">${esc(p.format || 'In This Town')}</span>${badge(p.status)}<a class="btn small" href="#/edit/${p.id}" title="Scenes, camera, animation, voice, sound effects, captions and music">🎬 Open Editor</a>
    <div class="stages">${steps.map(([k, l]) => `<span class="${order.indexOf(k) < at ? 'done' : order.indexOf(k) === at || (k === 'queued_preview' && at === 2) || (k === 'rendering' && at === 4) ? 'on' : ''}">${l}</span>`).join('')}</div>
    <span class="spacer"></span>${!ed ? '' : p.musicForced ? '<span class="badge ok">Music: Yes (all videos)</span>' : `<label class="music-pick ${p.musicChoice ? '' : 'need'}"><span>Background music</span><select data-f="music">${p.musicChoice ? '' : '<option value="" selected disabled>Choose…</option>'}<option value="yes" ${p.musicChoice === 'yes' ? 'selected' : ''}>Yes</option><option value="no" ${p.musicChoice === 'no' ? 'selected' : ''}>No</option></select></label>`}${primary}</div>
  <div class="vm-body ${PJ.collapsed ? 'proj-collapsed' : ''}">
    <aside class="panel vm-left ${PJ.collapsed ? 'collapsed' : ''}" aria-label="Projects" id="pjpanel">${projectsPanel(list, p.id)}</aside>
    <div class="vm-center">
      <div class="vm-tabs" role="tablist">${tabs.map(([k, l]) => `<button role="tab" class="${vmTab === k ? 'on' : ''}" data-tab="${k}" aria-selected="${vmTab === k}">${esc(l)}</button>`).join('')}</div>
      <section class="vm-tab" data-panel="story" ${vmTab === 'story' ? '' : 'hidden'}>
      ${failedJob ? `<div class="callout bad"><b>What failed:</b> ${esc(p.lastError.stage)}: ${esc(p.lastError.message)}<br><span class="fine">Your story and settings are unchanged. Fix the story if needed (for length problems use Fit length), then use Retry Failed Stage below.</span></div>` : ''}
      ${p.status === 'stills_ready' && p.files['sheet.jpg'] ? `<div class="card"><div class="story-head"><h3>Preview stills</h3><span class="fine">check the visual direction</span></div><img class="sheet" src="${esc(p.files['sheet.jpg'].url)}" alt="preview stills">
        ${p.durationCheck ? `<p class="fine" style="margin-top:8px">Measured length: ${esc(p.durationCheck.seconds)} s (${p.durationCheck.state === 'pass' ? 'PASS' : 'outside 50-60 s'})</p>` : ''}</div>` : ''}
      <div class="card"><div class="story-head"><h3>Story</h3><span class="badge" id="sv">${unsaved ? 'Unsaved changes' : 'Saved'}</span></div>
        ${w.state === 'running' ? `<div class="callout">AI is writing (${esc(w.route)})… your current script stays until a valid new version arrives. <button class="ghost small" data-a="cancel-write">Cancel</button></div>` : ''}
        ${['failed', 'interrupted'].includes(w.state) ? `<div class="callout bad"><b>Story generation failed.</b> ${esc(w.diagnostic?.cause || 'The writer stopped.')}<br><span class="fine">${esc(w.diagnostic?.details || '')}</span><br><span class="fine">Your idea, settings and script are unchanged.</span>${w.attempts?.length ? `<br><span class="fine">Tried: ${w.attempts.map((x) => `${esc(x.name)} (${esc(x.kind.replace(/_/g, ' '))}${x.skipped ? ', skipped' : ''})`).join(' → ')}</span>` : ''}${w.alternatives?.length ? `<p><b>AI provider unavailable.</b> Choose another available provider:</p><div class="row">${w.alternatives.map((x) => `<button class="small" data-a="write" data-v="${esc(w.action || 'generate')}" data-via="${x.id}">Switch to ${esc(x.name)} (${esc(x.status)}${x.needsOk ? ', may charge' : ''})</button>`).join('')}</div>` : ''}<div class="row"><button class="small" data-a="write" data-v="${esc(w.action || 'generate')}">Retry</button>${w.diagnostic?.kind === 'skills_missing' ? '<button class="ghost small" data-tab="skills">Open Production Skills</button>' : '<a class="btn ghost small" href="#/ai">Connect AI</a>'}</div></div>` : ''}
        ${w.state === 'done' && w.switched ? '<div class="callout">Switched provider automatically: the first one could not be used.</div>' : ''}
        ${w.state === 'done' ? `<div class="callout ok">New version from ${esc(p.storyMeta?.provider || w.route)} (${esc(w.words)} words)${p.skillsUsed?.used ? `, written with ${esc(p.skillsUsed.used.join(', '))}` : ''}. The previous one is under Versions.</div>` : ''}
        <textarea id="script" ${ed ? '' : 'readonly'} placeholder="${ed ? 'Write the narration here, one line per sentence, or press Write with AI.' : ''}">${esc(unsaved ?? p.script ?? '')}</textarea>
        <p class="fine" id="wc" style="margin-top:6px"></p>
        ${ed ? `<div class="row ai-row"><button data-a="write" data-v="generate" ${w.state === 'running' ? 'disabled' : ''}>✦ Write with AI</button><button class="ghost" data-a="write" data-v="rewrite" ${!p.script || w.state === 'running' ? 'disabled' : ''}>Rewrite</button><button class="ghost" data-a="write" data-v="hook" ${!p.script || w.state === 'running' ? 'disabled' : ''}>Improve hook</button><button class="ghost" data-a="write" data-v="fit" ${!p.durationCheck || w.state === 'running' ? 'disabled' : ''}>Fit length</button><button class="ghost" data-a="write" data-v="dialogue" ${!p.script || w.state === 'running' ? 'disabled' : ''}>Generate dialogue</button><button class="ghost" data-a="save-version" ${p.script ? '' : 'disabled'}>Save version</button><label class="row" style="margin:0"><span class="fine">AI</span><select id="via" style="width:auto"><option value="auto">my default (with switching rules)</option></select></label></div>` : ''}
        ${(p.scriptVersions || []).length ? `<details><summary>Versions (${p.scriptVersions.length})</summary>${p.scriptVersions.map((v, i) => ({ v, i })).reverse().map(({ v, i }) => `<div class="version"><div class="row"><b>v${v.n || i + 1}</b><span class="fine">${new Date(v.at).toLocaleString()} · ${esc(v.source || '')}</span><span class="spacer"></span>${ed ? `<button class="ghost small" data-a="restore" data-i="${i}">Restore</button>` : ''}</div><pre class="v">${esc(v.script)}</pre></div>`).join('')}</details>` : ''}
      </div></section>
      <section class="vm-tab" data-panel="skills" ${vmTab === 'skills' ? '' : 'hidden'}><div class="card skills-box" id="skillsbox"><span class="fine">Loading the installed skills…</span></div></section>
      <section class="vm-tab" data-panel="settings" ${vmTab === 'settings' ? '' : 'hidden'}><div class="card">
        <dl class="props"><dt>World</dt><dd>${esc(worldName)}</dd><dt>Cast</dt><dd>${esc(castNames)}</dd><dt>Output</dt><dd>1080×1920 · 9:16 · 30 fps</dd><dt>Owner</dt><dd>${p.mine ? 'You' : esc(p.ownerName || 'a member')}</dd></dl>
        <label><span>Story name</span><input data-f="title" value="${esc(p.title)}" ${ed ? '' : 'disabled'}></label>
        <label><span>Your idea</span><textarea data-f="premise" ${ed ? '' : 'disabled'}>${esc(p.premise)}</textarea></label>
        <label><span>Length (rule: 50-60 s)</span><select data-f="targetSeconds" ${ed ? '' : 'disabled'}>${[50, 52, 55, 57, 60].map((n) => `<option ${n === p.targetSeconds ? 'selected' : ''} value="${n}">${n} seconds</option>`).join('')}</select></label>
        ${p.mine ? `<label><span>Who can see it</span><select data-f="visibility"><option value="private" ${p.visibility === 'private' ? 'selected' : ''}>Only me</option><option value="shared" ${p.visibility === 'shared' ? 'selected' : ''}>Everyone here</option></select></label>` : `<p class="fine">Shared by ${esc(p.ownerName || 'a member')}.</p>`}
        <p class="fine">Characters and worlds are edited on the <a href="#/characters">Characters</a> and <a href="#/worlds">Worlds</a> pages; scene list, camera and animation are made by the render PC from the approved story (see the PC app's Video Maker).</p>
        ${p.mine || ['owner', 'admin'].includes(ME.user.role) ? '<button class="danger small" data-a="delete">Delete project</button>' : ''}</div></section>
      <section class="vm-tab" data-panel="export" ${vmTab === 'export' ? '' : 'hidden'}>${finalFile ? `<div class="card"><div class="story-head"><h3>Your video</h3>${p.video ? `<span class="fine">${p.video.duration ? p.video.duration + ' s' : ''} ${p.video.width ? `· ${p.video.width}×${p.video.height}` : ''}</span>` : ''}</div><video controls preload="metadata" src="${esc(finalFile.url)}"></video>
        <div class="row" style="margin-top:10px">${['captioned.mp4', 'clean.mp4', 'thumbnail.png', 'captions.srt', 'qa.json', 'production-record.json'].filter((n) => p.files[n]).map((n) => `<a class="btn ghost small" href="${esc(p.files[n].download)}">⬇ ${esc(n)}</a>`).join('')}</div><p class="fine" style="margin-top:6px">Download links are private and valid for 1 hour (reload the page for new ones).</p></div>` : '<div class="card"><p class="fine">No finished video yet.</p></div>'}</section>
      <section class="vm-tab" data-panel="engine" ${vmTab === 'engine' ? '' : 'hidden'}><div class="card" id="engbox">
        <dl class="props"><dt>Renderer</dt><dd>roblox-reels: three.js + React Three Fiber + Remotion + FFmpeg (always, whatever skills are selected)</dd><dt>Template</dt><dd>hat-town</dd><dt>Roblox Studio</dt><dd>never used</dd><dt>Style</dt><dd>Classic Roblox Story Cinematic · no character outlines</dd><dt>Length</dt><dd>50-60 s (default 55)</dd></dl>
        <h3 style="margin-top:14px">Skill usage report</h3>
        ${p.skillsUsed ? `<p class="fine">Last story (${esc(new Date(p.skillsUsed.at).toLocaleString())}): selected ${esc((p.skillsUsed.selected || []).join(', '))}; instructions from ${esc((p.skillsUsed.used || p.skillsUsed.selected || []).join(', '))}; files ${esc((p.skillsUsed.files || []).join(', '))}${(p.skillsUsed.detail || []).some((d) => d.truncated || d.omitted) ? `; shortened to fit the AI: ${esc(p.skillsUsed.detail.filter((d) => d.truncated || d.omitted).map((d) => d.file).join(', '))}` : ''}${(p.skillsUsed.skipped || []).length ? `; ${esc(p.skillsUsed.skipped.map((x) => `${x.name} ${x.why}`).join('; '))}` : ''}.</p>` : '<p class="fine">No AI story written on the website yet.</p>'}
        <div id="recbox">${p.files['production-record.json'] ? '<p class="fine">Loading the render PC\'s record…</p>' : '<p class="fine">The render PC\'s record arrives with the finished video.</p>'}</div></div></section>
      <div class="card vm-make ${makeOpen ? '' : 'closed'}"><div class="row"><span class="eyebrow">Make the Video</span><span class="fine">${esc(pipe.find((x) => x[1] !== 'done')?.[0] || 'Finished')}</span><span class="spacer"></span><button class="ghost small" data-a="make-toggle" aria-expanded="${makeOpen}">${makeOpen ? 'Collapse' : 'Expand'}</button></div>
        ${makeOpen ? `<ul class="steps-list">${pipe.map(([l, c, d], i) => `<li class="${c}"><b>${c === 'done' ? '✓' : c === 'bad' ? '✕' : c === 'on' ? '●' : '○'}</b><span>${i + 1}. ${esc(l)}${d ? ` <small>· ${d}</small>` : ''}</span></li>`).join('')}</ul>
        ${prog?.frames ? `<div class="bar"><i style="width:${Math.round((100 * prog.frames.done) / prog.frames.total)}%"></i></div>` : ''}
        <p class="fine">Skills: ${esc(sel.join(', '))} · renderer roblox-reels${p.job ? ` · job ${esc(p.job.kind)} ${esc(p.job.state)}${prog?.step ? ` (${esc(prog.step)})` : ''}` : ''}</p>
        ${failedJob ? `<p class="callout bad">${esc(p.lastError.stage)}: ${esc(p.lastError.message)}</p>` : ''}
        ${['queued_preview', 'queued_final'].includes(p.status) && !ME.agent.online ? '<p class="callout">Queued. The render PC is offline; it starts automatically when the owner\'s PC is on.</p>' : ''}
        ${ed ? `<div class="row">
          <button class="small" data-a="approve-story" ${['draft', 'failed', 'cancelled', 'done'].includes(p.status) && words >= 120 ? '' : 'disabled'}>${p.status === 'done' ? 'Render Again (new preview)' : 'Approve Story → Generate Preview'}</button>
          <button class="small" data-a="approve-stills" ${p.status === 'stills_ready' ? '' : 'disabled'}>Approve Stills → Start 3D Render</button>
          <button class="danger small" data-a="cancel-render" ${busyNow ? '' : 'disabled'}>Cancel Render</button>
          ${failedJob ? '<button class="small" data-a="retry">Retry Failed Stage</button>' : ''}
          ${finalFile ? `<a class="btn ghost small" href="${esc(finalFile.url)}" target="_blank" rel="noopener">Open Final Video</a><a class="btn small" href="${esc(finalFile.download)}">Download</a>` : ''}
          <button class="ghost small" data-a="duplicate">Duplicate</button></div>
        <p class="fine">Pause and Resume of a running render are on the render PC (PC app Video Maker); here you can cancel and retry.</p>` : ''}` : ''}</div>
    </div>
  </div>`, [p.title, 'Video Maker · story, preview stills, 3D render on the render PC, download.']);
  // tabs: every panel stays in the page (typing and autosave keep working), only the chosen one is shown
  app.querySelectorAll('[data-tab]').forEach((t) => t.addEventListener('click', () => { const k = t.dataset.tab; localStorage.setItem('bx.vmTab', k); app.querySelectorAll('.vm-tab').forEach((s) => { s.hidden = s.dataset.panel !== k; }); app.querySelectorAll('.vm-tabs [data-tab]').forEach((x) => { x.classList.toggle('on', x.dataset.tab === k); x.setAttribute('aria-selected', x.dataset.tab === k); }); }));
  wireProjectsPanel(list, p.id);
  // the picker lists only providers this member has; after a failure, offer the others by name
  if (ed) api('/api/router').then((rt) => { const sel = $('#via'); if (!sel) return; for (const [pid, v] of Object.entries(rt.providers)) if (v.configured && !v.disabledByOwner) sel.add(new Option(`${v.name} · ${v.status}`, pid, false, localStorage.getItem('bx.via') === pid)); }).catch(() => {});
  if (p.files['production-record.json']) fetch(p.files['production-record.json'].url).then((r) => r.json()).then((r) => { const box = $('#recbox'); if (!box) return;
    box.innerHTML = `<p class="fine">From the render PC (${esc(new Date(r.updatedAt || Date.now()).toLocaleString())}): engine <b>${esc(r.engine)}</b> · renderer ${esc(r.renderEngine || r.renderer)} · template ${esc(r.templateUsed || r.template || '')}</p><table class="mini"><tr><th>Skill</th><th>Selected</th><th>Loaded</th><th>Used for</th><th>Version</th></tr>${(r.skills || []).map((s) => `<tr><td>${esc(s.name)}${s.engine ? ' (renderer)' : ''}</td><td>${s.selected ? 'yes' : 'no'}</td><td>${s.loaded ? 'yes' : 'no'}</td><td>${esc((s.uses || []).map((u) => u.what).join(', ') || '—')}</td><td>${esc(String(r.skillVersions?.[s.name] || s.version || '').slice(0, 12))}</td></tr>`).join('')}</table>
      <p class="fine">Scripts run: ${esc([...new Set((r.scriptsExecuted || []).map((x) => String(x.script || x).split(/[\\/]/).pop()))].join(', ') || 'none recorded')}</p>`; }).catch(() => { const box = $('#recbox'); if (box) box.innerHTML = '<p class="fine">The record could not be loaded.</p>'; });
  // Production Skills: every installed skill (website + render PC); at least one; Save Skills stores it on THIS project
  api(`/api/skills?project=${encodeURIComponent(p.id)}`).then((sk) => {
    const box = $('#skillsbox'); if (!box) return;
    const info = (n) => sk.server.find((s) => s.name === n) || (sk.installed || []).find((s) => s.name === n) || (sk.pc || []).find((s) => s.name === n) || null;
    const saved = p.skills?.length ? [...p.skills] : [...sk.defaults];
    let cur = [...saved];
    const draw = () => {
      const missing = cur.filter((n) => !sk.selectable.includes(n)), dirty = cur.join() !== saved.join() || !p.skills?.length;
      box.innerHTML = `<div class="story-head"><h3>Production Skills</h3>${dirty ? '<span class="badge warn">not saved</span>' : '<span class="badge ok">Saved</span>'}</div>
      <p class="fine">Select the skills used to create this video. Selected: <b>${cur.length}</b> · minimum 1 · no maximum. The order is the priority when instructions disagree.</p>
      <p class="callout">The renderer is always <b>roblox-reels</b> (three.js + React Three Fiber + Remotion + FFmpeg). Story skills guide the writer; <b>captions</b> burns word-synced captions only when selected. Roblox Studio is never used.</p>
      ${missing.length ? `<p class="callout bad">Not installed: <b>${esc(missing.join(', '))}</b>. Writing and rendering stop before they start while it is selected; your story is kept. ${ed ? '<button class="small" data-a="sk-rmmissing">Remove missing skill</button>' : ''}</p>` : ''}
      ${!p.skills?.length ? '<p class="fine">This project was made before skill selection; it used the three default skills. Save Skills stores that on it.</p>' : ''}
      ${[...sk.selectable, ...missing].map((n) => { const s = info(n), on = cur.includes(n), here = sk.server.some((x) => x.name === n && x.available) || (sk.installed || []).some((x) => x.name === n);
        return `<label class="skill-card ${on ? 'on' : ''}"><input type="checkbox" data-sk="${esc(n)}" ${on ? 'checked' : ''} ${ed ? '' : 'disabled'}><div><b>${esc(s?.title || n)}</b>${sk.defaults.includes(n) ? ' <span class="badge">default</span>' : ''}${n === 'roblox-reels' ? ' <span class="badge ok">renderer</span>' : ''}${on ? ` <span class="badge ok">#${cur.indexOf(n) + 1}</span>` : ''}${!sk.selectable.includes(n) ? ' <span class="badge bad">not installed</span>' : ''}
          <small>${esc((s?.description || '').slice(0, 200))}</small><small class="fine">${s?.version || s?.commit ? `version ${esc(String(s.version || s.commit).slice(0, 12))}` : ''}${s?.repo ? ` · ${esc(s.repo)}` : ''}${s?.license ? ` · ${esc(typeof s.license === 'string' ? s.license : s.license.kind || '')}` : ''} · ${here ? 'on the website and the render PC' : 'on the render PC only (render-time instructions; write the story in the PC app)'}</small></div></label>`; }).join('')}
      ${ed ? `<div class="row"><button class="small" data-a="sk-save">Save Skills</button><button class="ghost small" data-a="sk-all">Select all</button><button class="ghost small" data-a="sk-clear">Clear (keep first)</button><button class="ghost small" data-a="sk-reset">Reset to Default Skills</button><button class="ghost small" data-a="sk-default" title="New projects start with this selection; this project is not changed by it">Use for new projects</button></div>` : ''}
      <p class="fine">Your default for new projects: ${esc(sk.mine.join(', '))}. Install skills on the render PC (PC app → Skills); they appear here once the PC reports them.</p>`; };
    draw();
    box.addEventListener('change', (e) => { const c = e.target.closest('[data-sk]'); if (!c) return; if (!c.checked && cur.length <= 1) { c.checked = true; return toast('At least one skill must stay selected.'); } cur = c.checked ? [...cur, c.dataset.sk] : cur.filter((x) => x !== c.dataset.sk); draw(); });
    box.addEventListener('click', async (e) => { const b = e.target.closest('[data-a]'); if (!b || !b.dataset.a.startsWith('sk-')) return; e.stopPropagation();
      try {
        const a = b.dataset.a;
        if (a === 'sk-all') { cur = [...cur, ...sk.selectable.filter((n) => !cur.includes(n))]; return draw(); }
        if (a === 'sk-clear') { cur = cur.slice(0, 1); return draw(); }
        if (a === 'sk-default') { const r = await api('/api/prefs', 'PUT', { defaultSkills: cur }); sk.mine = r.defaultSkills; toast(`New projects will start with: ${sk.mine.join(', ')} (this project is unchanged)`); return draw(); }
        if (a === 'sk-reset') cur = [...sk.defaults];
        if (a === 'sk-rmmissing') { cur = cur.filter((n) => sk.selectable.includes(n)); if (!cur.length) { draw(); return toast('Every selected skill is missing: pick at least one installed skill.'); } }
        const r = await api(`/api/projects/${id}`, 'PUT', { skills: cur, rev }); rev = r.rev; p.skills = r.skills; saved.splice(0, saved.length, ...r.skills);
        toast(a === 'sk-reset' ? 'Reset to roblox-reels, roblox-in-this-town and captions, and saved' : `Saved for this project: ${r.skills.join(', ')}`); draw();
      } catch (er) { toast(er.message); } }, true);
  }).catch(() => { const box = $('#skillsbox'); if (box) box.innerHTML = '<span class="fine">Skills could not be loaded.</span>'; });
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
    if (a === 'make-toggle') { localStorage.setItem('bx.makeOpen', localStorage.getItem('bx.makeOpen') === '0' ? '1' : '0'); return projectPage(id); }
    if (a.startsWith('sk-') || a.startsWith('pj-')) return; // handled by the skills box and the projects panel
    if (saveT) { clearTimeout(saveT); saveT = 0; if (ed && ta.value !== base) await save({ script: ta.value }); } // save typing before any action
    try {
      if (a === 'delete') { if (!confirm('Delete this project and its videos? This cannot be undone.')) return; await api(`/api/projects/${id}`, 'DELETE'); location.hash = '#/videos'; return; }
      if (a === 'restore') { if (!confirm('Restore this version? The current script is kept as a version.')) return; await api(`/api/projects/${id}/versions/${b.dataset.i}/restore`, 'POST'); }
      else if (a === 'write') { const via = b.dataset.via || $('#via')?.value || 'auto'; if (!b.dataset.via) localStorage.setItem('bx.via', via); await api(`/api/projects/${id}/write`, 'POST', { action: b.dataset.v, via }); }
      else if (a === 'duplicate') { const np = await api(`/api/projects/${id}/duplicate`, 'POST'); toast('Duplicated: story, settings and skills copied'); location.hash = `#/p/${np.id}`; return; }
      else await api(`/api/projects/${id}/${a}`, 'POST');
      toast({ 'approve-story': 'Queued: the render PC makes preview stills next', 'approve-stills': 'Queued: the render PC renders the 3D video next', 'cancel-render': 'Cancelled. Nothing was deleted.', 'cancel-write': 'Cancelled. Nothing was changed.', retry: 'Queued again: the render PC retries the failed stage' }[a] || 'Done');
      projectPage(id);
    } catch (er) { toast(er.message); }
  };
  const busy = w.state === 'running' || ['queued_preview', 'rendering_preview', 'queued_final', 'rendering'].includes(p.status);
  if (busy) timer = setInterval(async () => { if (document.activeElement === ta || saveT) return; const q = await api(`/api/projects/${id}`).catch(() => null); if (q && (q.status !== p.status || q.writer?.state !== w.state || JSON.stringify(q.job?.progress) !== JSON.stringify(p.job?.progress))) projectPage(id); }, 5000);
}

// ---- third-party inference gateway card (settings live on the server; secrets never come back)
const GW_BADGE = { auth: 'Authentication Failed', forbidden: 'Authentication Failed', unreachable: 'Gateway Unreachable', timeout: 'Gateway Unreachable', model_unavailable: 'Model Unavailable', quota_exhausted: 'Quota exhausted', rate_limit: 'Rate limited', invalid_endpoint: 'Configuration Error', invalid_request: 'Configuration Error', configuration: 'Configuration Error', invalid_response: 'Invalid response' };
let GWUI = { diag: false, extra: 0, busy: false };
function gatewayCard(g) {
  if (!g) return ''; // not permitted: nothing is shown at all
  const st = g.status;
  const badgeH = GWUI.busy ? '<span class="badge warn">Connecting…</span>' : st?.state === 'connected' && g.saved ? '<span class="badge ok">Connected</span>' : st?.state === 'failed' && g.saved ? `<span class="badge bad">${esc(GW_BADGE[st.kind] || 'Failed')}</span>` : `<span class="badge">Not Connected${g.saved ? ' (not tested)' : ''}</span>`;
  const head = `<div class="story-head"><h3>⇄ Third-Party Inference Gateway</h3>${badgeH}</div><p class="fine">Connect BloxStash to an external AI inference gateway using a custom endpoint, API key, authentication scheme, and model.</p>`;
  const opts = (obj, cur) => Object.entries(obj).map(([k, v]) => `<option value="${esc(k)}" ${k === cur ? 'selected' : ''}>${esc(v.name || v)}</option>`).join('');
  const headers = [...g.headers, ...Array.from({ length: GWUI.extra }, () => ({ name: '', secret: false, value: '' }))];
  return `<div class="card gw-card">${head}
    <p class="fine"><b>Connection type:</b> Third-Party Inference Gateway (hosted). The website's server calls the gateway, so it needs a public https:// address. A gateway on your own PC (127.0.0.1) can only be used in the PC app.</p>
    <div class="form-2"><label><span>Gateway Base URL</span><input data-g="base" value="${esc(g.base)}" placeholder="https://gateway.example.com"></label><label><span>API Protocol</span><select data-g="protocol">${opts(g.protocols, g.protocol)}</select></label></div>
    <div class="form-2"><label><span>Credential Kind</span><select disabled><option>Static API Key</option></select></label><label><span>Gateway API Key</span><input data-g="key" type="password" autocomplete="off" placeholder="${g.saved ? 'saved, ends in ' + esc(g.keyLast4) : 'Enter Gateway API Key'}"></label></div>
    <div class="form-2"><label><span>Authentication Scheme</span><select data-g="authScheme">${opts(g.authSchemes, g.authScheme)}</select></label><label><span>Custom header name (Custom Header only)</span><input data-g="customHeader" value="${esc(g.customHeader)}"></label></div>
    <div class="form-2"><label><span>Model</span><span class="row" style="flex-wrap:nowrap"><input data-g="model" list="gwModels" value="${esc(g.model)}" placeholder="model name"><datalist id="gwModels"></datalist><button type="button" class="ghost small" data-a="gw-models" ${g.saved ? '' : 'disabled'}>Refresh Models</button></span></label><label><span>Request Path (blank = protocol default)</span><input data-g="path" value="${esc(g.path)}" placeholder="${esc(g.protocols[g.protocol].path)}"></label></div>
    <div class="form-3"><label><span>Maximum output tokens</span><input data-g="maxTokens" type="number" min="16" max="64000" value="${g.maxTokens}"></label><label><span>Temperature (empty = not sent)</span><input data-g="temperature" type="number" min="0" max="2" step="0.1" value="${g.temperature ?? ''}"></label><label><span>Model list path</span><input data-g="modelsPath" value="${esc(g.modelsPath)}" placeholder="/v1/models"></label></div>
    <div class="form-2"><label><span>anthropic-version (Messages only)</span><input data-g="anthropicVersion" value="${esc(g.anthropicVersion)}"></label><label class="row"><input type="checkbox" data-g="stream" ${g.stream ? 'checked' : ''}> My gateway supports streaming</label></div>
    <span class="eyebrow">Custom Inference Headers</span>
    ${headers.map((h) => `<div class="row gw-hdr" style="flex-wrap:nowrap"><input class="gh-n" value="${esc(h.name)}" placeholder="X-Custom-Header"><input class="gh-v" ${h.secret ? `type="password" placeholder="${h.saved ? 'saved (type to replace)' : 'secret value'}"` : `value="${esc(h.value || '')}" placeholder="value"`}><label class="row"><input type="checkbox" class="gh-s" ${h.secret ? 'checked' : ''}> secret</label><button type="button" class="ghost small" data-a="gw-rm">Remove</button></div>`).join('') || '<p class="fine">None.</p>'}
    <button type="button" class="ghost small" data-a="gw-add">ADD HEADER</button>
    <label><span>Connection timeout (seconds, 5-55)</span><input data-g="timeoutSeconds" type="number" min="5" max="55" value="${g.timeoutSeconds}"></label>
    <p class="fine">Only you (and admins you allow in Owner Control) can see or use this gateway. Members never see it.</p>
    <div class="row" style="margin-top:8px"><button class="small" data-a="gw-save">Save</button><button class="ghost small" data-a="gw-test" ${g.saved ? '' : 'disabled'}>Test Connection</button><button class="ghost small" data-a="gw-diag">View Diagnostics</button><button class="danger small" data-a="gw-delkey" ${g.saved ? '' : 'disabled'}>Delete Key</button></div>
    ${st?.detail ? `<p class="fine ${st.state === 'failed' ? 'err' : ''}">${esc(st.detail)}</p>` : ''}
    ${GWUI.diag ? `<pre class="v">Endpoint: ${esc(st?.url || (g.base ? g.base + (g.path || g.protocols[g.protocol].path) : 'not set'))}\nProtocol: ${esc(g.protocols[g.protocol].name)}\nAuthentication: ${esc(g.authScheme)}\nModel: ${esc(g.model || 'not set')}\nLast test: ${st?.at ? esc(new Date(st.at).toLocaleString()) : 'never'}\nResult: ${esc(st?.state || 'not tested')}${st?.kind ? ` (${esc(st.kind)})` : ''}\nHTTP status: ${esc(st?.httpStatus ?? '-')}\nResponse time: ${esc(st?.ms ?? '-')} ms\nLast successful connection: ${g.lastConnected ? esc(new Date(g.lastConnected).toLocaleString()) : 'never'}</pre>` : ''}
  </div>`;
}
function gatewayBody() {
  const q = (k) => $(`.gw-card [data-g="${k}"]`);
  const body = Object.fromEntries(['base', 'protocol', 'authScheme', 'customHeader', 'model', 'path', 'maxTokens', 'temperature', 'modelsPath', 'anthropicVersion', 'timeoutSeconds'].map((k) => [k, q(k).value.trim()]));
  body.stream = q('stream').checked;
  if (q('key').value.trim()) body.key = q('key').value.trim();
  body.headers = [...app.querySelectorAll('.gw-hdr')].map((r) => ({ name: r.querySelector('.gh-n').value.trim(), value: r.querySelector('.gh-v').value, secret: r.querySelector('.gh-s').checked })).filter((h) => h.name);
  return body;
}
async function gatewayAction(a, b) {
  if (a === 'gw-add') { GWUI.extra++; const box = document.createElement('div'); box.className = 'row gw-hdr'; box.style.flexWrap = 'nowrap'; box.innerHTML = '<input class="gh-n" placeholder="X-Custom-Header"><input class="gh-v" placeholder="value"><label class="row"><input type="checkbox" class="gh-s"> secret</label><button type="button" class="ghost small" data-a="gw-rm">Remove</button>'; b.before(box); GWUI.extra--; return; }
  if (a === 'gw-rm') { b.closest('.gw-hdr').remove(); return; }
  if (a === 'gw-diag') { GWUI.diag = !GWUI.diag; return aiPage(); }
  if (a === 'gw-save') { await api('/api/gateway', 'PUT', gatewayBody()); toast('Gateway saved (key encrypted). Now press Test Connection.'); return aiPage(); }
  if (a === 'gw-test') { b.textContent = 'Connecting…'; b.disabled = true; const r = await api('/api/gateway/test', 'POST', { model: $('.gw-card [data-g="model"]').value.trim() || undefined }); toast(r.state === 'connected' ? 'Connected' : r.detail); return aiPage(); }
  if (a === 'gw-models') { b.textContent = 'Loading…'; try { const r = await api('/api/gateway/models'); $('#gwModels').innerHTML = r.models.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join(''); toast(`${r.models.length} models listed: pick one in Model, then Save`); } finally { b.textContent = 'Refresh Models'; } return; }
  if (a === 'gw-delkey') { if (!confirm('Delete the gateway key? Your other providers are not touched.')) return; await api('/api/gateway/key', 'DELETE'); return aiPage(); }
}
const AI_STATUS_CLASS = (s) => (s === 'Connected' ? 'ok' : s === 'Not Connected' || s === 'Saved, not tested' ? '' : 'bad');
function routerCard(rt) {
  const pr = rt.prefs, ids = [...new Set([...pr.order, ...Object.keys(rt.providers)])].filter((id) => rt.providers[id]);
  return `<div class="card" id="routerCard"><div class="story-head"><h3>Automatic AI provider switching</h3><span class="badge ${pr.auto && rt.autoAllowed ? 'ok' : ''}">${pr.auto && rt.autoAllowed ? 'ON' : 'OFF'}</span></div>
    <label class="row"><input type="checkbox" data-r="auto" ${pr.auto ? 'checked' : ''} ${rt.autoAllowed ? '' : 'disabled'}> Switch automatically to another connected AI when one has no quota, rejects its key or is offline (it can use one that charges you)${rt.autoAllowed ? '' : ' (turned off by the owner)'}</label>
    <label><span>Primary provider</span><select data-r="primary"><option value="">First one that has a key</option>${ids.map((id) => `<option value="${id}" ${pr.primary === id ? 'selected' : ''}>${esc(rt.providers[id].name)}</option>`).join('')}</select></label>
    <div class="table-wrap"><table><tr><th>Order</th><th>Provider</th><th>Status</th><th>Use</th><th>Free for me</th></tr>
    ${ids.map((id, i) => { const v = rt.providers[id]; return `<tr data-p="${id}"><td><button type="button" class="ghost small" data-a="rt-up" ${i ? '' : 'disabled'} aria-label="Move up">↑</button> <button type="button" class="ghost small" data-a="rt-down" ${i < ids.length - 1 ? '' : 'disabled'} aria-label="Move down">↓</button></td><td>${esc(v.name)}${v.disabledByOwner ? ' <span class="badge warn">off for this workspace</span>' : ''}</td><td><span class="badge ${AI_STATUS_CLASS(v.status)}">${esc(v.status)}</span>${v.detail && v.status !== 'Connected' ? `<br><small class="fine">${esc(v.detail.slice(0, 120))}</small>` : ''}</td>
      <td><input type="checkbox" data-r="use" ${pr.disabled.includes(id) ? '' : 'checked'}></td><td><input type="checkbox" data-r="free" ${pr.free.includes(id) ? 'checked' : ''}></td></tr>`; }).join('')}</table></div>
    <label class="row"><input type="checkbox" data-r="freeOnly" ${pr.freeOnly ? 'checked' : ''}> Only switch to providers I marked "Free for me"</label>
    <div class="form-3"><label><span>Max requests a day per provider (0 = no limit)</span><input data-r="maxPerDay" type="number" min="0" value="${pr.maxPerDay}"></label><label><span>Max output tokens per request (0 = default)</span><input data-r="maxTokens" type="number" min="0" value="${pr.maxTokens}"></label><label><span>Max reported tokens a month (0 = no limit)</span><input data-r="monthlyTokens" type="number" min="0" value="${pr.monthlyTokens}"></label></div>
    <p class="fine">${esc(rt.quota)} A request that times out or is cut off is never sent again by itself, because the provider may already have charged for it.</p></div>`;
}
function routerPrefsFromPage() {
  const rows = [...app.querySelectorAll('#routerCard tr[data-p]')], on = (k) => rows.filter((r) => r.querySelector(`[data-r="${k}"]`).checked).map((r) => r.dataset.p);
  const v = (k) => $(`#routerCard [data-r="${k}"]`);
  return { auto: v('auto').checked, freeOnly: v('freeOnly').checked, primary: v('primary').value || null, order: rows.map((r) => r.dataset.p), disabled: rows.filter((r) => !r.querySelector('[data-r="use"]').checked).map((r) => r.dataset.p), free: on('free'), maxPerDay: v('maxPerDay').value, maxTokens: v('maxTokens').value, monthlyTokens: v('monthlyTokens').value };
}
async function aiPage() {
  const [d, rt] = await Promise.all([api('/api/keys'), api('/api/router')]);
  const g = rt.gateway ? await api('/api/gateway').catch(() => null) : null;
  const card = ([id, pv]) => {
    const k = d.keys[id] || {}; const st = k.status?.state; const gk = d.getKey?.[id];
    const badgeH = k.sharedByOwner ? '<span class="badge ok">Shared by the owner</span>' : st === 'connected' ? '<span class="badge ok">Connected</span>' : st === 'failed' ? '<span class="badge bad">Failed</span>' : k.saved ? '<span class="badge warn">Saved, not tested</span>' : '<span class="badge">Not connected</span>';
    const ph = k.last4 ? 'saved, ends in ' + esc(k.last4) : 'paste your key';
    return `<div class="card"><div class="story-head"><h3>${esc(pv.name)}</h3>${badgeH}</div>${pv.note ? `<p class="fine">${esc(pv.note)}</p>` : ''}
    ${pv.fields ? `<div class="form-2"><label><span>${esc(pv.fields[0])}</span><input data-k="${id}" type="password" autocomplete="off" placeholder="${k.saved ? 'saved (enter both to replace)' : 'client key'}"></label><label><span>${esc(pv.fields[1])}</span><input data-k2="${id}" type="password" autocomplete="off" placeholder="client secret"></label></div>`
      : `<label><span>${pv.social ? 'Access token' : 'API key'}</span><input data-k="${id}" type="password" autocomplete="off" placeholder="${ph}"></label>`}
    ${pv.text ? `<label><span>Model</span><div class="row" style="flex-wrap:nowrap"><input data-m="${id}" list="ml-${id}" value="${esc(k.model || pv.model)}"><button class="ghost small" data-a="models" data-id="${id}" ${k.saved ? '' : 'disabled'} title="Load the models this key can use">Refresh models</button></div><datalist id="ml-${id}"></datalist></label>` : ''}
    ${d.canShare ? `<label class="row"><input type="checkbox" data-s="${id}" ${k.shared ? 'checked' : ''}> Share with members (they cannot see the key)</label>` : ''}
    ${k.status?.detail ? `<p class="fine">${esc(k.status.detail)}${k.status.ms ? ` · ${esc(k.status.ms)} ms` : ''}${k.status.at ? ` · tested ${esc(new Date(k.status.at).toLocaleString())}` : ''}</p>` : ''}
    <div class="row" style="margin-top:8px"><button class="small" data-a="save" data-id="${id}">Save</button><button class="ghost small" data-a="test" data-id="${id}">Test key</button>${gk ? `<a class="btn ghost small" href="${esc(gk.url)}" target="_blank" rel="noopener noreferrer">Get key ↗</a>` : ''}${k.saved && !k.sharedByOwner ? `<button class="danger small" data-a="del" data-id="${id}">Delete key</button>` : ''}</div>
    ${gk?.steps ? `<details class="getkey"><summary>How to get this key</summary><p class="fine">${esc(gk.steps)}</p></details>` : ''}</div>`;
  };
  const all = Object.entries(d.providers);
  shell('ai', `<div class="card row ca-saveall"><button data-a="saveall">Save all keys</button><span class="fine">Saves every key you typed on this page in one go. Keys are stored encrypted on the server under your account, so signing out and in again never deletes them, and they are never sent back to any browser (the owner's included). "Connected" appears only after a real request to the provider succeeds.${d.canShare ? ' As owner you can share a key so members use it without seeing it.' : ''}</span></div>
  ${routerCard(rt)}
  <span class="eyebrow">Story writing</span><div class="grid">${all.filter(([, v]) => v.text).map(card).join('')}</div>
  ${g ? `<span class="eyebrow" style="margin-top:6px">Owner / admin only</span>${gatewayCard(g)}` : ''}
  <span class="eyebrow" style="margin-top:6px">Voice and Radar</span><div class="grid">${all.filter(([, v]) => !v.text && !v.social).map(card).join('')}</div>
  <span class="eyebrow" style="margin-top:6px">Social data APIs</span><div class="grid">${all.filter(([, v]) => v.social).map(card).join('')}</div>`);
  const typed = (id) => { const k1 = $(`[data-k="${id}"]`)?.value.trim() || '', k2 = $(`[data-k2="${id}"]`); return k2 ? (k1 && k2.value.trim() ? `${k1}:${k2.value.trim()}` : '') : k1; };
  onChange = async (e) => {
    try {
      if (e.target.dataset.r) { await api('/api/router', 'PUT', routerPrefsFromPage()); toast('AI switching settings saved'); return aiPage(); }
    } catch (er) { toast(er.message); }
  };
  const bodyFor = (id) => ({ key: typed(id) || undefined, ...($(`[data-m="${id}"]`) ? { model: $(`[data-m="${id}"]`).value.trim() } : {}), ...($(`[data-s="${id}"]`) ? { shared: $(`[data-s="${id}"]`).checked } : {}) });
  onClick = async (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return; const id = b.dataset.id;
    try {
      if (b.dataset.a.startsWith('gw-')) { e.preventDefault(); return await gatewayAction(b.dataset.a, b); }
      if (b.dataset.a === 'rt-up' || b.dataset.a === 'rt-down') { const tr = b.closest('tr'), other = b.dataset.a === 'rt-up' ? tr.previousElementSibling : tr.nextElementSibling; if (b.dataset.a === 'rt-up') other.before(tr); else other.after(tr); await api('/api/router', 'PUT', routerPrefsFromPage()); return aiPage(); }
      if (b.dataset.a === 'saveall') {
        b.disabled = true; b.textContent = 'Saving…';
        let n = 0; const errs = [];
        for (const [pid] of all) {
          if (d.keys[pid]?.sharedByOwner && !typed(pid)) continue;
          if (!typed(pid) && !d.keys[pid]?.saved) continue; // nothing typed and nothing saved: skip
          try { await api(`/api/keys/${pid}`, 'PUT', bodyFor(pid)); if (typed(pid)) n++; } catch (er) { errs.push(`${d.providers[pid].name}: ${er.message}`); }
        }
        toast(errs.length ? `Not saved: ${errs.join('; ')}` : n ? `Saved ${n} new key${n === 1 ? '' : 's'}. Press Test connection on each.` : 'Everything saved (no new keys were typed).');
        return aiPage();
      }
      if (b.dataset.a === 'models') { b.textContent = 'Loading…'; const r = await api(`/api/keys/${id}/models`); $(`#ml-${id}`).innerHTML = r.models.map((m) => `<option value="${esc(m.id)}">${esc(m.name || m.id)}</option>`).join(''); b.textContent = `${r.models.length} models`; toast(`${r.models.length} models available: pick one in the Model field, then Save`); return; }
      if (b.dataset.a === 'save') { if ($(`[data-k2="${id}"]`) && $(`[data-k="${id}"]`).value.trim() && !typed(id)) return toast('Enter both the client key and the client secret.'); await api(`/api/keys/${id}`, 'PUT', bodyFor(id)); toast('Saved (encrypted). Press Test key to check it.'); }
      if (b.dataset.a === 'test') {
        if (!typed(id) && !d.keys[id]?.saved) return toast('Paste the key first, then press Test key.');
        b.disabled = true; b.textContent = 'Saving and testing…';
        if (typed(id)) await api(`/api/keys/${id}`, 'PUT', bodyFor(id)); // the key just typed is the one tested
        b.textContent = 'Testing…'; const r = await api(`/api/keys/${id}/test`, 'POST'); toast(r.state === 'connected' ? `Connected: ${r.detail}${r.ms ? ` (${r.ms} ms)` : ''}` : `Not connected: ${r.detail}`); }
      if (b.dataset.a === 'del') { if (!confirm('Delete this key?')) return; await api(`/api/keys/${id}`, 'DELETE'); }
      aiPage();
    } catch (er) { toast(er.message); if (b.dataset.a === 'test') aiPage(); if (b.dataset.a === 'gw-test') { b.textContent = 'Test Connection'; b.disabled = false; } if (b.dataset.a === 'models') b.textContent = 'Refresh models'; if (b.dataset.a === 'saveall') { b.disabled = false; b.textContent = 'Save all keys'; } }
  };
}

// ------------------------------------------------------------------ Home (real numbers for this member)
async function homePage() {
  let h; try { h = await api('/api/home'); } catch (e) { return shell('home', `<p class="callout bad">${esc(e.message)}</p>`); }
  const s = h.stats, sys = h.system, ok = (v, t) => `<span class="badge ${v ? 'ok' : 'warn'}">${esc(t || (v ? 'OK' : 'Check'))}</span>`;
  const tile = (n, l) => `<div class="card stat"><b>${esc(n)}</b><span>${esc(l)}</span></div>`;
  const qa = [['#/new', '✦', 'New Story'], ['#/maker', '▤', 'Open Video Maker'], ['#/radar', '◈', 'Open Radar'], ['#/schedule', '▦', 'Schedule'], ['#/autopost', '⇪', 'Auto Post'], ['#/analytics', '▲', 'Analytics']];
  shell('home', `${(h.notices || []).map((n) => `<a class="callout ${n.level === 'bad' ? 'bad' : ''}" href="#/autopost" style="display:block">${esc(n.text)}</a>`).join('')}<div class="hero"><div><span class="eyebrow">${esc(new Date(h.date).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}</span>
      <h2>Welcome back, ${esc(h.user.name)}.</h2><p>BloxStash workspace · ${esc(h.user.role)}. Write a story, let your render PC turn it into a 55-second 3D video, then download it.</p>
      <div class="row">${ME.user.role === 'viewer' ? '' : '<a class="btn" href="#/new">+ New Video</a>'}<a class="btn ghost" href="#/radar">Scan Radar</a></div></div>
      <div class="qa">${qa.map(([hr, i, l]) => `<a class="qa-item" href="${hr}"><span>${i}</span>${esc(l)}</a>`).join('')}</div></div>
    <div class="stats">${tile(s.projects, 'Your projects')}${tile(s.videos, 'Finished videos')}${tile(s.rendering, 'Rendering or queued')}${tile(s.stories, 'Saved stories')}${tile(s.characters, 'Characters')}${tile(s.worlds, 'Worlds')}${tile(s.radarSaved, 'Radar references')}${s.creatorNew ? tile(s.creatorNew, 'New from creators you follow') : ''}${tile(s.providers, 'AI providers ready')}</div>
    <div class="owner-grid">
      <div class="card"><span class="eyebrow">Recent videos</span>${h.recentVideos.length ? `<div class="vgrid">${h.recentVideos.map((v) => `<a class="vcard" href="#/p/${v.id}"><div class="vthumb">${v.thumb ? `<img src="${esc(v.thumb)}" alt="" loading="lazy">` : '<span class="ph">🎬</span>'}</div><div class="vbody"><h4>${esc(v.title)}</h4><span class="fine">${v.duration ? `${esc(v.duration)} s · ` : ''}${esc(new Date(v.at).toLocaleDateString())}</span></div></a>`).join('')}</div>` : '<p class="fine">No finished videos yet.</p>'}
        <span class="eyebrow" style="margin-top:16px">Recent projects</span>${h.recentProjects.map((p) => `<a class="vm-item" href="#/p/${p.id}" style="margin-top:6px">${esc(p.title)}<small>${esc((STATUS[p.status] || [p.status])[0])} · ${esc(p.owner)} · ${esc(new Date(p.updatedAt).toLocaleString())}</small></a>`).join('') || '<p class="fine">No projects yet.</p>'}</div>
      <div class="card"><span class="eyebrow">Upcoming posts</span>${h.upcoming.length ? h.upcoming.map((x) => `<a class="vm-item" href="#/schedule" style="margin-top:6px">${esc(x.title)}<small>${esc(x.platform)} · ${esc(new Date(x.at).toLocaleString(undefined, { timeZone: x.zone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))} (${esc(x.zone)})</small></a>`).join('') : '<p class="fine">Nothing scheduled. <a href="#/schedule">Open Schedule</a></p>'}
        <span class="eyebrow" style="margin-top:16px">System status</span><table>
        <tr><td>Database</td><td>${esc(sys.database.ms)} ms</td><td>${ok(sys.database.ok)}</td></tr>
        <tr><td>Video storage and downloads</td><td>${sys.storage.problem ? esc(sys.storage.problem) : 'ready'}</td><td>${ok(sys.storage.ok)}</td></tr>
        <tr><td>Render PC (3D video)</td><td>${sys.renderPc.online ? esc(sys.renderPc.pcName || 'online') : 'offline: videos wait in the queue'}</td><td>${ok(sys.renderPc.online, sys.renderPc.online ? 'Online' : 'Offline')}</td></tr>
        <tr><td>Story skills</td><td>${sys.skills.ok ? `${esc(sys.skills.files)} skill files loaded (roblox-in-this-town, roblox-reels)` : 'not readable'}</td><td>${ok(sys.skills.ok)}</td></tr>
        ${sys.ai.map((a) => `<tr><td>AI: ${esc(a.name)}</td><td>${esc(a.state)}</td><td>${ok(a.state === 'connected' || a.state === 'shared by owner')}</td></tr>`).join('') || '<tr><td>AI providers</td><td>no key yet: add one in Connect AI</td><td><span class="badge warn">Check</span></td></tr>'}
      </table></div></div>`);
}

// ------------------------------------------------------------------ Radar
let RADAR = { category: 'town', q: '', creator: '', hashtag: '', range: '30d', from: '', to: '', duration: 'short', lang: '', sort: 'popular', minViews: '', maxViews: '', minLikes: '', maxLikes: '', tab: 'search', tokens: [''], page: 1, more: false, creatorId: null, creatorSort: 'newest' };
const num = (n) => (n == null ? 'Unavailable' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n));
const dur = (s) => (s == null ? 'Unavailable' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
function radarCard(v) {
  return `<div class="vcard radar-card" data-id="${v.id}"><a class="vthumb" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">${v.thumb ? `<img src="${esc(v.thumb)}" alt="" loading="lazy">` : '<span class="ph">▶</span>'}${v.score.value != null ? `<span class="badge">Score ${esc(v.score.value)}</span>` : ''}${v.isNew ? '<span class="badge ok new-badge">New</span>' : ''}<span class="dur">${esc(dur(v.durationS))}</span></a>
    <div class="vbody"><h4>${esc(v.title)}</h4><span class="fine">${esc(v.channel)} · ${esc(v.platform)} · published ${v.publishedAt ? esc(new Date(v.publishedAt).toLocaleDateString()) : 'Unavailable'}</span>
      <span class="fine">${num(v.metrics.views.value)} views · ${num(v.metrics.likes.value)} likes · ${num(v.metrics.comments.value)} comments${v.metrics.engagementRate.value != null ? ` · ${esc(v.metrics.engagementRate.value)}% engagement` : ''}${v.metrics.viewsPerDay.value != null ? ` · ${num(v.metrics.viewsPerDay.value)}/day` : ''}</span>
      <span class="fine">Data collected ${v.collectedAt ? esc(new Date(v.collectedAt).toLocaleString()) : 'Unavailable'}${v.saved ? ' · <b>Saved</b>' : ''}${v.analysis ? ' · analysed' : ''}</span>
      <div class="row" style="margin-top:6px"><button class="${v.saved ? 'ghost' : ''} small" data-a="${v.saved ? 'unsave' : 'save'}">${v.saved ? 'Saved ✓' : 'Save'}</button><button class="ghost small" data-a="analyze">${v.analysis ? 'Analysis' : 'Analyze'}</button><a class="btn ghost small" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">Open</a>${ME.user.role === 'viewer' ? '' : '<button class="small" data-a="create">Create My Version</button>'}</div>
      <div class="analysis"></div></div></div>`;
}
function showAnalysis(el, a) { if (!el) return; el.innerHTML = `<dl class="props analysis-box">${[['Hook', a.hook], ['Story idea', a.story_idea], ['Structure', a.structure], ['Characters', (a.character_roles || []).join(', ')], ['Environment', a.environment], ['Scenes', (a.scene_sequence || []).join(' → ')], ['Camera', a.camera_style], ['Narration', a.narration_format], ['Ending', a.ending], ['Your version', a.original_idea]].map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v || 'Unclear')}</dd>`).join('')}</dl><p class="fine">By ${esc(a.by)} from ${esc(a.basis)} · confidence ${esc(a.confidence || '?')}</p>`; }
async function radarPage() {
  const tabs = (newN = 0) => `<div class="row radar-tabs">${[['search', 'Discover'], ['watch', `Creator Watchlist${newN ? ` (${newN} new)` : ''}`], ['saved', 'Saved']].map(([k, l]) => `<button class="${RADAR.tab === k ? '' : 'ghost'} small" data-a="tab" data-v="${k}">${esc(l)}</button>`).join('')}</div>`;
  shell('radar', `${tabs()}<div class="card"><p class="fine">Loading…</p></div>`);
  let res, cats, creators = null;
  try {
    cats = (await api('/api/radar/categories')).categories;
    if (RADAR.tab === 'saved') res = await api('/api/radar/saved');
    else if (RADAR.tab === 'watch') { creators = await api('/api/radar/creators'); res = RADAR.creatorId ? await api(`/api/radar/creators/${RADAR.creatorId}/videos?sort=${RADAR.creatorSort}`) : { items: [] }; }
    else { const P = { category: RADAR.category, q: RADAR.q, creator: RADAR.creator, hashtag: RADAR.hashtag, range: RADAR.range, from: RADAR.from, to: RADAR.to, duration: RADAR.duration, lang: RADAR.lang, sort: RADAR.sort, minViews: RADAR.minViews, maxViews: RADAR.maxViews, minLikes: RADAR.minLikes, maxLikes: RADAR.maxLikes, pageToken: RADAR.tokens[RADAR.page - 1] || '', page: RADAR.page };
      res = await api(`/api/radar/search?${new URLSearchParams(Object.entries(P).filter(([, v]) => v !== '' && v != null))}`); }
  } catch (e) {
    return shell('radar', `${tabs()}<div class="callout bad">${esc(e.message)}</div>${/YouTube Data API key/.test(e.message) ? '<a class="btn" href="#/ai">Open Connect AI</a>' : ''}`);
  }
  const items = res.items || [];
  let top = '';
  if (RADAR.tab === 'search') {
    const sel = (name, list, cur) => `<select name="${name}">${list.map(([v, l]) => `<option value="${v}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    top = `<div class="card radar-filters"><div class="row">${Object.entries(cats).map(([k, l]) => `<button class="${RADAR.category === k && !RADAR.q && !RADAR.creator && !RADAR.hashtag ? '' : 'ghost'} small" data-a="cat" data-v="${k}">${esc(l)}</button>`).join('')}</div>
      <form id="rq"><div class="form-4" style="margin-top:10px"><input name="q" value="${esc(RADAR.q)}" placeholder="Keywords, topic or video title"><input name="creator" value="${esc(RADAR.creator)}" placeholder="Creator name"><input name="hashtag" value="${esc(RADAR.hashtag)}" placeholder="#hashtag">
        ${sel('sort', Object.entries(res.sorts || {}), RADAR.sort)}</div>
      <div class="form-4" style="margin-top:8px">${sel('platform', [['youtube', 'YouTube'], ['tiktok', 'TikTok (no public search API)'], ['instagram', 'Instagram (no public search API)']], 'youtube')}${sel('range', [['24h', 'Last 24 hours'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days'], ['1y', 'Last year'], ['all', 'All time'], ['custom', 'Custom dates']], RADAR.from || RADAR.to ? 'custom' : RADAR.range)}
        ${sel('duration', [['short', 'Shorts (under 4 min)'], ['medium', '4 to 20 min'], ['long', 'Over 20 min'], ['any', 'Any length']], RADAR.duration)}${sel('lang', [['', 'Any language'], ['en', 'English'], ['id', 'Indonesian'], ['es', 'Spanish'], ['pt', 'Portuguese'], ['tl', 'Filipino'], ['fr', 'French'], ['de', 'German'], ['ja', 'Japanese'], ['ko', 'Korean']], RADAR.lang)}</div>
      <details ${RADAR.more ? 'open' : ''} id="more"><summary>More filters (dates, views, likes)</summary><div class="form-4" style="margin-top:8px"><label><span>From</span><input type="date" name="from" value="${esc(RADAR.from)}"></label><label><span>To</span><input type="date" name="to" value="${esc(RADAR.to)}"></label>
        <label><span>Views from / to</span><div class="row" style="flex-wrap:nowrap"><input name="minViews" inputmode="numeric" value="${esc(RADAR.minViews)}" placeholder="min"><input name="maxViews" inputmode="numeric" value="${esc(RADAR.maxViews)}" placeholder="max"></div></label>
        <label><span>Likes from / to</span><div class="row" style="flex-wrap:nowrap"><input name="minLikes" inputmode="numeric" value="${esc(RADAR.minLikes)}" placeholder="min"><input name="maxLikes" inputmode="numeric" value="${esc(RADAR.maxLikes)}" placeholder="max"></div></label></div></details>
      <div class="row" style="margin-top:10px"><button>Search</button><button type="button" class="ghost" data-a="clear">Clear filters</button></div></form>
      ${res.note ? `<p class="fine" style="margin-top:8px">${esc(res.note)}</p>` : ''}</div>`;
  } else if (RADAR.tab === 'watch') {
    const cr = creators.creators;
    top = `<div class="card"><form id="cf" class="row" style="flex-wrap:nowrap"><input name="url" placeholder="YouTube channel link, e.g. youtube.com/@creator, or @handle" required><button>Follow Creator</button></form>
      <p class="fine" style="margin-top:8px">Public YouTube channels only. New uploads are checked when you open this tab (at most every 6 hours) or when you press Check now; TikTok and Instagram have no public API for other people's videos.${creators.checkError ? ` <b>Last check failed:</b> ${esc(creators.checkError)}` : ''}</p>
      ${cr.length ? `<div class="row" style="margin:8px 0"><button class="ghost small" data-a="checknow">Check now</button></div>${cr.map((c) => `<div class="row creator ${RADAR.creatorId === c.id ? 'on' : ''}">${c.thumb ? `<img src="${esc(c.thumb)}" alt="" class="avatar-img">` : ''}<div><b>${esc(c.title)}</b><span class="fine"> ${esc(c.handle || '')} · ${c.subscribers != null ? `${num(c.subscribers)} subscribers` : 'subscribers hidden'} · checked ${c.lastChecked ? esc(new Date(c.lastChecked).toLocaleString()) : 'never'}</span></div><span class="spacer"></span>${c.newCount ? `<span class="badge ok">${c.newCount} new</span>` : ''}<button class="small" data-a="cvids" data-id="${c.id}">View videos</button><a class="btn ghost small" href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">View Creator</a><button class="danger small" data-a="unfollow" data-id="${c.id}">Unfollow</button></div>`).join('')}` : '<p class="fine">You do not follow any creator yet.</p>'}
      ${RADAR.creatorId && res.creator ? `<div class="row" style="margin-top:10px"><b>${esc(res.creator.title)}</b><span class="spacer"></span><select id="csort" style="width:auto">${[['newest', 'Recent posts'], ['views', 'Most views'], ['likes', 'Most likes'], ['popular', 'Most popular']].map(([v, l]) => `<option value="${v}" ${RADAR.creatorSort === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>` : ''}</div>`;
  }
  const pager = RADAR.tab === 'search' && res.page ? `<div class="row pager"><button class="ghost small" data-a="prev" ${RADAR.page > 1 ? '' : 'disabled'}>← Previous</button><span class="fine">Page ${res.page.number} · results ${res.page.last ? `${res.page.first}–${res.page.last}` : 'none'}${res.page.total ? ` of about ${num(res.page.total)}` : ''}</span><button class="ghost small" data-a="next" ${res.page.next ? '' : 'disabled'}>Next →</button></div>` : '';
  const newN = creators ? creators.creators.reduce((a, c) => a + c.newCount, 0) : 0;
  shell('radar', `${tabs(newN)}${top}${pager}${items.length ? `<div class="vgrid radar-grid">${items.map(radarCard).join('')}</div>` : RADAR.tab === 'watch' && !RADAR.creatorId ? '' : `<div class="card empty"><h3>${RADAR.tab === 'saved' ? 'Nothing saved yet' : 'No videos found'}</h3><p>${RADAR.tab === 'saved' ? 'Press Save on a video in Discover.' : 'Try another category, range, filter or words.'}</p></div>`}${pager}
    <p class="fine">Radar reads only public data from the YouTube Data API (title, channel, description, tags, counts). Metrics YouTube does not give are shown as Unavailable, never as zero. Videos are never downloaded. Create My Version writes an original story with your characters; it never copies the source.</p>`);
  for (const v of items) if (v.analysis) showAnalysis($(`[data-id="${v.id}"] .analysis`), v.analysis);
  $('#more')?.addEventListener('toggle', (e) => { RADAR.more = e.target.open; });
  $('#rq')?.addEventListener('submit', (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); if (f.platform !== 'youtube') { toast('Only YouTube has a public search API; TikTok and Instagram cannot be searched.'); return; }
    Object.assign(RADAR, { q: f.q.trim(), creator: f.creator.trim(), hashtag: f.hashtag.trim(), sort: f.sort, range: f.range === 'custom' ? '30d' : f.range, from: f.range === 'custom' || f.from ? f.from : '', to: f.range === 'custom' || f.to ? f.to : '', duration: f.duration, lang: f.lang, minViews: f.minViews, maxViews: f.maxViews, minLikes: f.minLikes, maxLikes: f.maxLikes, tokens: [''], page: 1 }); radarPage(); });
  $('#cf')?.addEventListener('submit', async (e) => { e.preventDefault(); const b = e.submitter; b.disabled = true; try { await api('/api/radar/creators', 'POST', { url: new FormData(e.target).get('url') }); toast('Following: their latest uploads are in View videos'); radarPage(); } catch (er) { toast(er.message); b.disabled = false; } });
  $('#csort')?.addEventListener('change', (e) => { RADAR.creatorSort = e.target.value; radarPage(); });
  onClick = async (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return; const a = b.dataset.a, cardEl = b.closest('[data-id]'), id = cardEl?.dataset.id;
    if (a === 'tab') { RADAR.tab = b.dataset.v; return radarPage(); }
    if (a === 'cat') { Object.assign(RADAR, { category: b.dataset.v, q: '', creator: '', hashtag: '', tokens: [''], page: 1 }); return radarPage(); }
    if (a === 'clear') { Object.assign(RADAR, { q: '', creator: '', hashtag: '', range: '30d', from: '', to: '', duration: 'short', lang: '', sort: 'popular', minViews: '', maxViews: '', minLikes: '', maxLikes: '', tokens: [''], page: 1 }); return radarPage(); }
    if (a === 'next') { RADAR.tokens[RADAR.page] = res.page.next; RADAR.page++; radarPage(); return window.scrollTo({ top: 0, behavior: 'smooth' }); }
    if (a === 'prev') { RADAR.page = Math.max(1, RADAR.page - 1); radarPage(); return window.scrollTo({ top: 0, behavior: 'smooth' }); }
    if (a === 'cvids') { RADAR.creatorId = b.dataset.id; return radarPage(); }
    try {
      if (a === 'checknow') { b.disabled = true; b.textContent = 'Checking…'; const r = await api('/api/radar/creators/check', 'POST'); toast(`${r.newVideos} new video(s) found`); return radarPage(); }
      if (a === 'unfollow') { if (!confirm('Unfollow this creator?')) return; await api(`/api/radar/creators/${b.dataset.id}`, 'DELETE'); if (RADAR.creatorId === b.dataset.id) RADAR.creatorId = null; return radarPage(); }
      if (a === 'save') { await api(`/api/radar/${id}/save`, 'POST', { category: RADAR.category }); b.outerHTML = '<button class="ghost small" data-a="unsave">Saved ✓</button>'; toast('Saved to Radar > Saved'); }
      if (a === 'unsave') { await api(`/api/radar/${id}/save`, 'DELETE'); if (RADAR.tab === 'saved') return radarPage(); b.outerHTML = '<button class="small" data-a="save">Save</button>'; }
      if (a === 'analyze') { b.disabled = true; b.textContent = 'Analysing…'; const r = await api(`/api/radar/${id}/analyze`, 'POST'); showAnalysis(cardEl.querySelector('.analysis'), r.analysis); b.disabled = false; b.textContent = 'Analysis'; }
      if (a === 'create') { b.disabled = true; b.textContent = 'Writing your version…'; const p = await api(`/api/radar/${id}/create`, 'POST', {}); toast('Your own version is in the Video Maker'); location.hash = `#/p/${p.id}`; }
    } catch (er) { toast(er.message); b.disabled = false; if (a === 'analyze') b.textContent = 'Analyze'; if (a === 'create') b.textContent = 'Create My Version'; if (a === 'checknow') b.textContent = 'Check now'; }
  };
}

// ------------------------------------------------------------------ Characters (applied by the render PC to its library)
const fig = (l = {}, s = 1) => `<svg class="fig" viewBox="0 0 60 100" width="${60 * s}" height="${100 * s}" aria-hidden="true">
  <rect x="17" y="6" width="26" height="24" rx="5" fill="${esc(l.skin)}"/><rect x="15" y="2" width="30" height="${l.hairStyle === 'bald' ? 0 : 10}" rx="4" fill="${esc(l.hair)}"/>
  ${['long', 'pony', 'straight', 'curly'].includes(l.hairStyle) ? `<rect x="15" y="8" width="5" height="20" rx="2" fill="${esc(l.hair)}"/><rect x="40" y="8" width="5" height="20" rx="2" fill="${esc(l.hair)}"/>` : ''}
  <circle cx="25" cy="17" r="2" fill="#1a1a22"/><circle cx="35" cy="17" r="2" fill="#1a1a22"/><rect x="26" y="23" width="8" height="2" rx="1" fill="#1a1a22"/>
  <rect x="15" y="32" width="30" height="30" rx="3" fill="${esc(l.shirt)}"/><rect x="5" y="33" width="9" height="27" rx="3" fill="${esc(l.shirt)}"/><rect x="46" y="33" width="9" height="27" rx="3" fill="${esc(l.shirt)}"/>
  <rect x="5" y="56" width="9" height="7" rx="2" fill="${esc(l.skin)}"/><rect x="46" y="56" width="9" height="7" rx="2" fill="${esc(l.skin)}"/>
  <rect x="15" y="63" width="14" height="32" rx="3" fill="${esc(l.pants)}"/><rect x="31" y="63" width="14" height="32" rx="3" fill="${esc(l.pants)}"/></svg>`;
const pendingHTML = (list, kind) => list.filter((c) => c.kind === kind).map((c) => `<div class="callout ${c.state === 'failed' ? 'bad' : ''}"><b>${esc(c.item.name)}</b> · ${c.state === 'failed' ? `not saved: ${esc(c.error || '')}` : ME.agent.online ? 'being saved to the library by the render PC…' : 'waits for the render PC (offline); it is saved as soon as the PC is on'} <button class="ghost small" data-a="dismiss" data-id="${c.id}">${c.state === 'failed' ? 'Dismiss' : 'Cancel'}</button></div>`).join('');
async function charactersPage(editId = null) {
  const L = await api('/api/workspace/library'), ch = L.choices;
  const edit = editId === 'new' ? { role: 'friend', voice: 'af_heart', look: { skin: '#e8b48f', shirt: '#4f7cff', pants: '#3d4352', hair: '#3b2a20', hat: '#a07c5b', hairStyle: 'short', archetype: 'story', top: 'tshirt', bottom: 'pants' } } : L.characters.find((c) => c.id === editId);
  const opt = (list, cur) => list.map((v) => `<option ${v === cur ? 'selected' : ''}>${esc(v)}</option>`).join('');
  const form = edit ? `<div class="card char-form"><div class="row"><h3 style="margin:0">${edit.id ? `Edit ${esc(edit.name)}` : 'New character'}</h3><span class="spacer"></span><button class="ghost small" data-a="close">Close</button></div>
    <form id="cf" class="char-grid"><div class="fig-box" id="figbox">${fig(edit.look, 1.6)}</div><div>
      <div class="form-2"><label><span>Name</span><input name="name" value="${esc(edit.name || '')}" required maxlength="40"></label><label><span>Role</span><select name="role">${opt(ch.role, edit.role)}</select></label></div>
      <label><span>Personality</span><input name="personality" value="${esc(edit.personality || '')}" maxlength="120" placeholder="curious, loyal, a bit dramatic"></label>
      <div class="form-2"><label><span>Voice (Kokoro)</span><select name="voice">${opt(ch.voice, edit.voice)}</select></label><label><span>Style</span><select name="archetype">${opt(ch.archetype, edit.look.archetype)}</select></label></div>
      <div class="colors">${['skin', 'hair', 'shirt', 'pants', 'hat'].map((k) => `<label><span>${k}</span><input type="color" name="${k}" value="${esc(edit.look[k] || '#888888')}"></label>`).join('')}</div>
      <div class="form-3"><label><span>Hair</span><select name="hairStyle">${opt(ch.hairStyle, edit.look.hairStyle)}</select></label><label><span>Top</span><select name="top">${opt(ch.top, edit.look.top || 'tshirt')}</select></label><label><span>Bottom</span><select name="bottom">${opt(ch.bottom, edit.look.bottom || 'pants')}</select></label></div>
      <label class="row"><input type="checkbox" name="shared" ${edit.shared ? 'checked' : ''}> Everyone here can use this character</label>
      <div class="row" style="margin-top:8px"><button>Save character</button></div><p class="fine">Saved by the render PC into the library the 3D renderer uses (this preview is a flat sketch; the real look is 3D).</p></div></form></div>` : '';
  shell('characters', `${pendingHTML(L.pending, 'character')}${form}
    <div class="row"><span class="fine">${L.characters.length} characters${L.at ? ` · library from the render PC, ${esc(new Date(L.at).toLocaleString())}` : ''}</span><span class="spacer"></span>${ME.user.role === 'viewer' ? '' : '<button class="small" data-a="new">+ New character</button>'}</div>
    ${L.characters.length ? `<div class="vgrid">${L.characters.map((c) => `<div class="card char-card">${fig(c.look)}<div><h4>${esc(c.name)}</h4><span class="badge">${esc(c.role)}</span><p class="fine">${esc(c.personality || '')}</p><p class="fine">voice ${esc(c.voice || '—')} · ${esc(c.look?.hairStyle || '')} hair${c.ownerName ? ` · by ${esc(c.ownerName)}` : ''}</p>${c.canEdit ? `<button class="ghost small" data-a="edit" data-id="${esc(c.id)}">Edit</button>` : ''}</div></div>`).join('')}</div>` : '<div class="card empty"><h3>No characters yet</h3><p>The library arrives when the owner\'s render PC connects.</p></div>'}`);
  const f = $('#cf');
  if (f) {
    f.addEventListener('input', () => { const d = Object.fromEntries(new FormData(f)); $('#figbox').innerHTML = fig({ ...edit.look, ...d }, 1.6); });
    f.addEventListener('submit', async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(f)); e.submitter.disabled = true;
      try { await api('/api/characters', 'POST', { id: edit.id, name: d.name, role: d.role, personality: d.personality, voice: d.voice, shared: !!d.shared, look: { skin: d.skin, hair: d.hair, shirt: d.shirt, pants: d.pants, hat: d.hat, hairStyle: d.hairStyle, archetype: d.archetype, top: d.top, bottom: d.bottom } }); toast('Sent to the render PC: it saves the character to the library'); charactersPage(); }
      catch (er) { toast(er.message); e.submitter.disabled = false; } });
  }
  onClick = async (e) => { const b = e.target.closest('[data-a]'); if (!b) return; const a = b.dataset.a;
    if (a === 'new') return charactersPage('new'); if (a === 'edit') return charactersPage(b.dataset.id); if (a === 'close') return charactersPage();
    if (a === 'dismiss') { await api(`/api/library-changes/${b.dataset.id}`, 'DELETE').catch((er) => toast(er.message)); return charactersPage(); } };
  if (L.pending.some((c) => c.state === 'pending' && c.kind === 'character')) timer = setInterval(async () => { const q = await api('/api/workspace/library').catch(() => null); if (q && q.pending.filter((c) => c.state === 'pending').length !== L.pending.filter((c) => c.state === 'pending').length) { clearInterval(timer); charactersPage(); } }, 6000);
}

// ------------------------------------------------------------------ Worlds
async function worldsPage(fromId = null) {
  const L = await api('/api/workspace/library'), from = fromId && L.worlds.find((w) => w.id === fromId);
  const form = from ? `<div class="card"><div class="row"><h3 style="margin:0">New world from ${esc(from.name)}</h3><span class="spacer"></span><button class="ghost small" data-a="close">Close</button></div>
    <form id="wf"><label><span>World name</span><input name="name" required maxlength="40" value="${esc(from.name)} 2"></label><span class="fine">Same streets and buildings; rename the places (their signs):</span>
    <div class="form-3">${(from.locations || []).map((l, i) => `<label><span>Place ${i + 1}</span><input name="p${i}" maxlength="18" value="${esc(l)}"></label>`).join('')}</div>
    <label class="row"><input type="checkbox" name="shared"> Everyone here can use this world</label><button>Create world</button></form></div>` : '';
  shell('worlds', `${pendingHTML(L.pending, 'world')}${form}<p class="fine">Worlds are built in 3D on the render PC. Here you see them and make your own version of one with new place names; new layouts are made in the PC app.</p>
    <div class="vgrid">${L.worlds.map((w) => `<div class="card"><div class="sky" style="background:linear-gradient(${esc(w.sky?.[0] || '#5f9be0')}, ${esc(w.sky?.[1] || '#dbe8f3')})"><span>${esc(w.kind || 'town')}</span></div><h4 style="margin-top:10px">${esc(w.name)}</h4><p class="fine">${esc((w.locations || []).join(' · '))}</p>${ME.user.role === 'viewer' ? '' : `<button class="ghost small" data-a="dup" data-id="${esc(w.id)}" style="margin-top:6px">Make my version</button>`}</div>`).join('')}</div>`);
  $('#wf')?.addEventListener('submit', async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target)); e.submitter.disabled = true;
    try { await api('/api/worlds/duplicate', 'POST', { from: from.id, name: d.name, shared: !!d.shared, places: (from.locations || []).map((_, i) => d[`p${i}`]) }); toast('Sent to the render PC: it saves the world to the library'); worldsPage(); }
    catch (er) { toast(er.message); e.submitter.disabled = false; } });
  onClick = async (e) => { const b = e.target.closest('[data-a]'); if (!b) return;
    if (b.dataset.a === 'dup') return worldsPage(b.dataset.id); if (b.dataset.a === 'close') return worldsPage();
    if (b.dataset.a === 'dismiss') { await api(`/api/library-changes/${b.dataset.id}`, 'DELETE').catch((er) => toast(er.message)); return worldsPage(); } };
}

// ------------------------------------------------------------------ Skills
// a file is sent through this website in small parts (one request cannot carry it all) and joined on the server
const PART = 2.5 * 1024 * 1024;
const b64 = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = () => no(new Error('Could not read the file')); r.readAsDataURL(blob); });
async function sendParts(kind, blob, progress = () => {}) {
  const total = Math.max(1, Math.ceil(blob.size / PART));
  for (let i = 0; i < total; i++) {
    progress(`Uploading ${Math.round((100 * i) / total)}%…`);
    await api(`/api/uploads/${kind}`, 'POST', { index: i, total, data: await b64(blob.slice(i * PART, (i + 1) * PART)) });
  }
}

// ---- background music (server/music-hub.mjs): your own song file, and yes or no for every video
async function musicCard() {
  const box = $('#musicCard'); if (!box) return;
  const m = await api('/api/music');
  box.innerHTML = `<span class="eyebrow">Background music</span>
    <label class="row"><input type="checkbox" id="musicAll" ${m.allVideos ? 'checked' : ''} ${ME.user.role === 'viewer' ? 'disabled' : ''}> <b>Use background music for all my videos</b></label>
    <p class="fine">${m.allVideos ? 'On: every video you make uses the song. It is cut exactly when the video ends.' : 'Off: you choose Yes or No on each video before it renders.'}</p>
    ${m.song ? `<p>Song: <b>${esc(m.song.name)}</b> <span class="fine">(${(m.song.size / 1048576).toFixed(1)} MB, added by ${esc(m.song.by)})</span></p><audio controls preload="none" src="${esc(m.song.url)}" style="width:100%"></audio>`
    : m.pc ? `<p class="fine">Using the song saved in the PC app: <b>${esc(m.pc.title)}</b>. A song uploaded here replaces it.</p>` : '<p class="callout">No song yet. Upload one to use background music.</p>'}
    ${m.canUpload ? `<label><span>${m.song ? 'Replace the song' : 'Upload the song'} (MP3, WAV, M4A, OGG or FLAC, up to ${m.limit / 1048576} MB)</span><input type="file" id="songFile" accept=".mp3,.wav,.m4a,.ogg,.flac,.aac,audio/*"></label>
      <p class="fine">Only upload music you own or are allowed to use. BloxStash does not take audio from YouTube, and YouTube can claim or block videos that use music without permission.</p>
      ${m.song ? '<button class="danger small" id="songDel">Remove the song</button>' : ''}` : '<p class="fine">The owner or an admin uploads the song.</p>'}
    <p class="fine" id="songState"></p>`;
  const say = (t) => { const el = $('#songState'); if (el) el.textContent = t; };
  $('#musicAll').addEventListener('change', async (e) => { try { await api('/api/music/all', 'PUT', { on: e.target.checked }); toast(e.target.checked ? 'Music is on for all your videos' : 'You choose music per video'); musicCard(); } catch (er) { toast(er.message); musicCard(); } });
  $('#songFile')?.addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    if (file.size > m.limit) return say(`That file is ${(file.size / 1048576).toFixed(1)} MB. The limit is ${m.limit / 1048576} MB.`);
    try { e.target.disabled = true; await sendParts('music', file, say); say('Checking the file…'); await api('/api/music', 'PUT', { filename: file.name }); toast('Song saved'); musicCard(); }
    catch (er) { say(`Upload failed: ${er.message}`); e.target.disabled = false; e.target.value = ''; }
  });
  $('#songDel')?.addEventListener('click', async () => { if (!confirm('Remove the song? Videos set to use music will ask for a new one.')) return; await api('/api/music', 'DELETE'); musicCard(); });
}

// ---- imported skills and plugins (server/packages-hub.mjs): install from GitHub or this computer, then manage
const PKG_STATUS = { ready: ['Ready', 'ok'], disabled: ['Disabled', 'warn'], error: ['Error', 'bad'], waiting_pc: ['Waiting for Render PC', 'warn'], installing: ['Installing on Render PC', 'warn'] };
const DEST = { website: 'Website (everyone)', pc: 'Render PC', project: 'One project', personal: 'My account' };
let PKG = null, DLG = null;
const ext = (url, label) => (/^https:\/\/github\.com\//.test(url || '') ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>` : esc(label));
function pkgCard(k) {
  const [label, cls] = PKG_STATUS[k.status] || [k.status, ''], s = k.source || {};
  const btn = (a, t, extra = 'ghost') => `<button class="${extra} small" data-a="${a}" data-id="${k.id}">${t}</button>`;
  return `<div class="card skill"><div class="story-head"><h3>${esc(k.name)}</h3><span class="badge">${k.type === 'plugin' ? 'Plugin' : 'Skill'}</span><span class="badge ${cls}">${esc(label)}</span></div>
    <p class="fine">${esc(k.description || '')}</p>
    <dl class="props" style="margin-top:8px"><dt>Source</dt><dd>${s.type === 'github' ? ext(s.url, s.repo) : `uploaded ${esc(s.file || '')}`}</dd><dt>Commit</dt><dd>${esc(s.commit ? s.commit.slice(0, 7) : '—')}</dd><dt>Version</dt><dd>${esc(k.version || '—')}</dd><dt>Installed to</dt><dd>${esc(DEST[k.destination])}</dd><dt>License</dt><dd>${esc(k.license || 'none found')}</dd><dt>Files</dt><dd>${esc(k.fileCount)}</dd>${k.type === 'plugin' ? `<dt>Skills</dt><dd>${esc(k.skills.join(', '))}</dd>` : ''}<dt>Installed</dt><dd>${esc(new Date(k.installedAt).toLocaleString())} by ${esc(k.installedBy || '?')}</dd></dl>
    ${k.error ? `<p class="fine" style="color:#fca5a5">${esc(k.error)}</p>` : ''}${k.updateAvailable ? `<p class="callout">Update available: ${esc(s.commit.slice(0, 7))} → ${esc(k.latest.slice(0, 7))}</p>` : ''}
    <div class="row">${btn('pk-open', 'Open')}${k.canManage ? `${btn(k.enabled ? 'pk-disable' : 'pk-enable', k.enabled ? 'Disable' : 'Enable')}${s.type === 'github' ? btn(k.updateAvailable ? 'pk-update' : 'pk-check', k.updateAvailable ? 'Update' : 'Check for update', k.updateAvailable ? '' : 'ghost') : ''}${k.hasPrevious ? btn('pk-rollback', 'Roll back') : ''}${btn('pk-reinstall', 'Reinstall')}${btn('pk-uninstall', 'Uninstall', 'danger')}` : ''}</div></div>`;
}
function dialogHTML() {
  const d = DLG, r = d.result, gh = d.tab === 'github';
  const items = r ? [...r.skills, ...r.plugins] : [];
  const item = (i) => { const key = `${i.type}|${i.path}`; return `<label class="skill-card ${d.picks.has(key) ? 'on' : ''}"><input type="checkbox" data-pick="${esc(key)}" ${d.picks.has(key) ? 'checked' : ''} ${i.valid ? '' : 'disabled'}><div><b>${esc(i.name)}</b> <span class="badge">${i.type === 'plugin' ? 'Plugin' : 'Skill'}</span>${i.valid ? '' : ' <span class="badge bad">Cannot install</span>'}
      <small>${esc((i.description || '').slice(0, 240))}</small>
      <small class="fine">folder ${esc(i.path)} · ${i.fileCount} files · ${(i.bytes / 1024).toFixed(0)} KB · version ${esc(i.version || '—')} · author ${esc(i.author || '—')} · license ${esc(i.license || 'none found')}${i.type === 'plugin' ? ` · skills: ${esc(i.skills.map((x) => x.name).join(', ') || 'none')}` : ''}</small>
      <small class="fine">Permissions: ${esc(i.permissions.join(' '))}</small>
      ${i.dependencies.length ? `<small class="fine">Needs (not installed automatically): ${esc(i.dependencies.join(', '))}</small>` : ''}
      ${i.problems.length ? `<small style="color:#fca5a5">${esc(i.problems.join(' · '))}</small>` : ''}</div></label>`; };
  const group = (title, list) => (list.length ? `<span class="eyebrow" style="margin-top:10px">${title} (${list.length})</span>${list.map(item).join('')}` : '');
  const dests = PKG.destinations;
  return `<div class="story-head"><h3>Add GitHub Repo / Skill / Plugin</h3><button class="ghost small" data-a="pk-close" aria-label="Close">✕</button></div>
    <div class="seg"><button class="${gh ? 'on' : ''}" data-a="pk-tab" data-v="github">Install from GitHub</button><button class="${gh ? '' : 'on'}" data-a="pk-tab" data-v="computer">Import from Computer</button></div>
    ${gh ? `<label><span>GitHub repository URL</span><input data-f="url" value="${esc(d.url)}" placeholder="https://github.com/owner/repository"></label>
      <label><span>Folder inside the repository (optional)</span><input data-f="sub" value="${esc(d.sub)}" placeholder="path/to/skill"></label>
      <div class="form-3"><label><span>Branch</span><select data-f="branch"><option value="">Default branch</option>${(d.refs?.branches || []).map((b) => `<option ${d.branch === b ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select></label>
        <label><span>Tag / version</span><select data-f="tag"><option value="">None</option>${(d.refs?.tags || []).map((b) => `<option ${d.tag === b ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select></label>
        <label><span>Commit (optional)</span><input data-f="commit" value="${esc(d.commit)}" placeholder="full or short hash"></label></div>
      <button class="ghost small" data-a="pk-refs">Load branches and tags</button>
      <details><summary>Private repository: connect GitHub</summary>${PKG.github.connected ? `<p class="fine">Connected with a token ending ${esc(PKG.github.last4)}.</p><button class="danger small" data-a="pk-token-del">Disconnect GitHub</button>` : `<p class="fine">Create a fine-grained token on GitHub with read-only "Contents" access to the repositories you choose. It is stored encrypted on the server and never shown again.</p><label><span>GitHub token</span><input type="password" data-f="token" autocomplete="off"></label><button class="ghost small" data-a="pk-token-save">Connect GitHub</button>`}</details>`
    : `<label><span>ZIP file (up to ${Math.round(PKG.uploadLimit / 1048576)} MB)</span><input type="file" data-file="zip" accept=".zip,application/zip"></label>
      <label><span>…or a skill / plugin folder</span><input type="file" data-file="folder" webkitdirectory multiple></label>
      ${d.upload ? `<p class="fine">Chosen: <b>${esc(d.upload.filename)}</b></p>` : '<p class="fine">Nothing chosen yet. If your browser cannot pick folders, zip the folder and use the ZIP field.</p>'}`}
    <div class="row"><button class="small" data-a="pk-inspect" ${d.busy ? 'disabled' : ''}>${gh ? 'Inspect Repository' : 'Inspect Package'}</button><button class="ghost small" data-a="pk-close">Cancel</button>${d.busy ? `<span class="fine">${esc(d.busy)}</span>` : ''}</div>
    ${d.error ? `<p class="callout bad">${esc(d.error)}</p>` : ''}
    ${d.done ? d.done.map((x) => `<p class="callout ${x.ok ? 'ok' : 'bad'}">${esc(x.name || x.path)}: ${x.ok ? (x.waiting ? 'sent to the render PC. It shows Ready once the PC has installed it.' : 'installed and loaded.') : esc(x.error)}</p>`).join('') : ''}
    ${r ? `<p class="fine">${r.source.type === 'github' ? `${esc(r.source.repo)}${r.source.ref ? ` @ ${esc(r.source.ref)}` : ''} · commit ${esc((r.source.commit || '—').slice(0, 7))}` : esc(r.source.file)}</p>
      ${r.note ? `<p class="callout bad">${esc(r.note)}</p>` : ''}${group('Skills', r.skills)}${group('Plugins', r.plugins)}
      ${r.unsupported.length ? `<span class="eyebrow" style="margin-top:10px">Not supported</span>${r.unsupported.map((x) => `<p class="fine"><b>${esc(x.name)}</b> (${esc(x.path)}): ${esc(x.why)}</p>`).join('')}` : ''}
      ${items.length ? `<div class="form-2"><label><span>Install to</span><select data-f="destination">${dests.map((v) => `<option value="${v}" ${d.destination === v ? 'selected' : ''}>${esc(DEST[v])}</option>`).join('')}</select></label>
        ${d.destination === 'project' ? `<label><span>Project</span><select data-f="projectId">${d.projects.map((p) => `<option value="${p.id}" ${d.projectId === p.id ? 'selected' : ''}>${esc(p.title)}</option>`).join('')}</select></label>` : '<span></span>'}</div>
        ${d.destination === 'pc' ? '<p class="callout">The files are copied into the skills folder on your PC. Only install packages you trust: your Claude Code sessions in that folder can also read them.</p>' : ''}
        <button class="big" data-a="pk-install" ${d.picks.size && !d.busy ? '' : 'disabled'}>Install Selected (${d.picks.size})</button>` : ''}` : ''}`;
}
function drawDialog() { const el = $('#pkgDlg'); if (!el || !DLG) return; el.innerHTML = dialogHTML(); if (!el.open) el.showModal(); }
function readDialog() { const el = $('#pkgDlg'); if (!el || !DLG) return; for (const i of el.querySelectorAll('[data-f]')) if (i.dataset.f !== 'token') DLG[i.dataset.f] = i.value.trim(); }
const dialogSource = () => (DLG.tab === 'github'
  ? { type: 'github', url: DLG.url, sub: DLG.sub, ref: DLG.tag || DLG.branch, refType: DLG.tag ? 'tag' : DLG.branch ? 'branch' : '', commit: DLG.commit }
  : DLG.upload && { type: 'stored', filename: DLG.upload.filename });
/** a folder packed as an uncompressed ZIP (names and bytes only: the server reads it, nothing else does) */
async function zipFolder(files) {
  const enc = new TextEncoder(), local = [], central = []; let at = 0;
  const head = (n) => { const b = new DataView(new ArrayBuffer(n)); return b; };
  for (const f of files) {
    const name = enc.encode(f.webkitRelativePath || f.name), data = new Uint8Array(await f.arrayBuffer());
    const l = head(30); l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x800, true); l.setUint32(18, data.length, true); l.setUint32(22, data.length, true); l.setUint16(26, name.length, true);
    const c = head(46); c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x800, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, name.length, true); c.setUint32(42, at, true);
    local.push(l, name, data); central.push(c, name); at += 30 + name.length + data.length;
  }
  const size = central.reduce((n, x) => n + x.byteLength, 0), e = head(22);
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, at, true);
  return new Blob([...local, ...central, e], { type: 'application/zip' });
}
/** the chosen file is uploaded once, then inspect and install read it */
async function sendUpload() {
  if (DLG.tab !== 'computer' || !DLG.upload || DLG.upload.sent) return;
  await sendParts('package', DLG.upload.blob, (t) => { DLG.busy = t; drawDialog(); });
  DLG.upload.sent = true;
}
async function takeFiles(input) {
  const list = [...input.files]; if (!list.length) return;
  const size = list.reduce((n, f) => n + f.size, 0);
  DLG.result = null; DLG.picks = new Set(); DLG.done = null; DLG.error = null; DLG.upload = null;
  if (size > PKG.uploadLimit) DLG.error = `That is ${(size / 1048576).toFixed(1)} MB. The limit is ${PKG.uploadLimit / 1048576} MB.`;
  else if (input.dataset.file === 'zip') DLG.upload = { filename: list[0].name, blob: list[0], sent: false };
  else DLG.upload = { filename: (list[0].webkitRelativePath || list[0].name).split('/')[0], blob: await zipFolder(list.filter((f) => !/(^|\/)(node_modules|\.git)\//.test(f.webkitRelativePath))), sent: false };
  drawDialog();
}
async function dialogAction(a, el) {
  if (a === 'pk-close') { $('#pkgDlg').close(); DLG = null; return skillsPage(); }
  readDialog();
  const work = async (label, fn) => { DLG.busy = label; DLG.error = null; drawDialog(); try { await fn(); } catch (e) { DLG.error = e.message; } if (DLG) { DLG.busy = null; drawDialog(); } };
  if (a === 'pk-tab') { DLG.tab = el.dataset.v; DLG.result = null; DLG.picks = new Set(); DLG.error = null; DLG.done = null; return drawDialog(); }
  if (a === 'pk-refs') return work('Reading GitHub…', async () => { DLG.refs = await api('/api/packages/refs', 'POST', { url: DLG.url }); });
  if (a === 'pk-token-save') { const t = $('#pkgDlg [data-f="token"]').value; return work('Saving…', async () => { PKG.github = await api('/api/packages/github-token', 'PUT', { token: t }); }); }
  if (a === 'pk-token-del') return work('Disconnecting…', async () => { PKG.github = await api('/api/packages/github-token', 'DELETE'); });
  if (a === 'pk-inspect') return work('Inspecting…', async () => {
    const source = dialogSource(); if (!source) throw new Error('Choose a ZIP file or a folder first.');
    DLG.result = null; DLG.done = null; DLG.picks = new Set();
    if (DLG.upload) DLG.upload.sent = false; // send again: an earlier install may have used it up
    await sendUpload();
    DLG.result = await api('/api/packages/inspect', 'POST', { source });
    const valid = [...DLG.result.skills, ...DLG.result.plugins].filter((i) => i.valid);
    if (valid.length === 1) DLG.picks.add(`${valid[0].type}|${valid[0].path}`);
  });
  if (a === 'pk-install') return work('Installing…', async () => {
    const source = { ...dialogSource() }; if (source.type === 'github') source.at = DLG.result.source.commit; // exactly what was previewed
    const r = await api('/api/packages/install', 'POST', { source, picks: [...DLG.picks].map((k) => { const [type, path] = k.split('|'); return { type, path }; }), destination: DLG.destination, projectId: DLG.destination === 'project' ? DLG.projectId : null });
    DLG.done = r.results; PKG = r; DLG.picks = new Set(r.results.filter((x) => !x.ok).length ? DLG.picks : []);
  });
}
async function packageAction(a, id) {
  const k = PKG.packages.find((x) => x.id === id);
  if (a === 'pk-open') {
    const d = await api(`/api/packages/${id}`);
    const el = $('#pkgDlg');
    DLG = null;
    el.innerHTML = `<div class="story-head"><h3>${esc(d.name)}</h3><button class="ghost small" data-a="pk-close">✕</button></div>${d.contents.map((c) => `<span class="eyebrow" style="margin-top:10px">${esc(c.name)} · ${c.files.length} files</span><p class="fine">${esc(c.files.join(', '))}</p><pre class="pk-md">${esc(c.instructions)}</pre>`).join('')}<p class="fine">Permissions: ${esc((d.permissions || []).join(' '))}</p>`;
    return el.showModal();
  }
  if (a === 'pk-uninstall' && !confirm(`Uninstall ${k.name}? ${k.destination === 'pc' ? 'The PC moves its files to the backup folder.' : 'It is removed from the website.'}`)) return;
  try {
    const r = a === 'pk-uninstall' ? await api(`/api/packages/${id}`, 'DELETE') : await api(`/api/packages/${id}/${a.slice(3)}`, 'POST', {});
    if (a === 'pk-check') toast(r.updateAvailable ? 'An update is available' : 'Already up to date');
    else toast(a === 'pk-update' && r.upToDate ? 'Already up to date' : k.destination === 'pc' ? 'Sent to the render PC' : 'Done');
  } catch (e) { toast(e.message); }
  return skillsPage();
}
async function skillsPage() {
  const [s, pk] = await Promise.all([api('/api/skills'), api('/api/packages')]);
  PKG = pk;
  const row = (k, where) => `<div class="card skill"><div class="story-head"><h3>${esc(k.title || k.name)}</h3>${k.mandatory ? '<span class="badge">Required</span>' : ''}${k.available === false || k.valid === false ? '<span class="badge bad">Problem</span>' : k.enabled === false ? '<span class="badge warn">Disabled</span>' : '<span class="badge ok">Ready</span>'}</div>
    <p class="fine">${esc(k.description || '')}</p><dl class="props" style="margin-top:8px">${where === 'server' ? `<dt>Used for</dt><dd>${esc(k.usedFor || '')}</dd><dt>Source</dt><dd><a href="${esc(k.source)}" target="_blank" rel="noopener noreferrer">${esc(String(k.source || '').replace('https://github.com/', ''))}</a></dd><dt>Commit</dt><dd>${esc((k.commit || '—').slice(0, 7))}</dd><dt>License</dt><dd>${esc(k.license || '')}</dd>` : `<dt>Repository</dt><dd>${k.url ? `<a href="${esc(k.url)}" target="_blank" rel="noopener noreferrer">${esc(k.repo || k.url)}</a>` : 'local'}</dd><dt>Version</dt><dd>${esc(k.version || (k.commit ? k.commit.slice(0, 7) : '—'))}</dd><dt>Files</dt><dd>${esc(k.files)}</dd>${k.installedAt ? `<dt>Installed</dt><dd>${esc(new Date(k.installedAt).toLocaleString())}</dd>` : ''}`}</dl>
    ${(k.problems || []).length ? `<p class="fine" style="color:#fca5a5">${esc(k.problems.join(' · '))}</p>` : ''}${k.problem ? `<p class="fine" style="color:#fca5a5">${esc(k.problem)}</p>` : ''}</div>`;
  shell('skills', `${PKG.destinations.length ? '<div class="row"><button class="big" data-a="pk-add">＋ Add GitHub Repo / Skill / Plugin</button></div>' : ''}
    <span class="eyebrow">On the website (story writing for everyone)</span><div class="grid">${s.server.map((k) => row(k, 'server')).join('')}</div>
    <span class="eyebrow" style="margin-top:8px">On the render PC (3D video, voice, captions, QA)</span>${s.pc ? `<p class="fine">${s.pc.length} skills · reported ${esc(new Date(s.pcAt).toLocaleString())}</p><div class="grid">${s.pc.map((k) => row(k, 'pc')).join('')}</div>` : '<p class="fine">The render PC has not reported its skills yet. They appear here once it connects.</p>'}
    <span class="eyebrow" style="margin-top:8px">Added from GitHub or your computer</span>${PKG.packages.length ? `<div class="grid">${PKG.packages.map(pkgCard).join('')}</div>` : '<p class="fine">Nothing added yet.</p>'}
    <p class="fine">The three required skills can never be removed or replaced. Scripts inside imported packages are stored but never run.</p>
    <dialog id="pkgDlg" class="pk-dlg"></dialog>`);
  onClick = async (e) => {
    const el = e.target.closest('[data-a]'); if (!el) return;
    const a = el.dataset.a;
    if (a === 'pk-add') {
      const projects = (await api('/api/projects')).filter((p) => p.canWrite);
      DLG = { tab: 'github', url: '', sub: '', branch: '', tag: '', commit: '', refs: null, upload: null, result: null, picks: new Set(), done: null, destination: PKG.destinations[0], projectId: projects[0]?.id || '', projects };
      return drawDialog();
    }
    if (el.dataset.id) return packageAction(a, el.dataset.id);
    if (a.startsWith('pk-')) return dialogAction(a, el);
  };
  onChange = (e) => {
    if (!DLG) return;
    if (e.target.dataset.file) return takeFiles(e.target);
    if (e.target.dataset.pick) { readDialog(); if (e.target.checked) DLG.picks.add(e.target.dataset.pick); else DLG.picks.delete(e.target.dataset.pick); return drawDialog(); }
    if (e.target.dataset.f === 'destination') { readDialog(); drawDialog(); }
  };
  $('#pkgDlg').addEventListener('close', () => { DLG = null; });
  clearInterval(timer);
  // while the render PC still has something to do, keep the statuses current (not while the dialog is open)
  if (PKG.packages.some((k) => k.status === 'waiting_pc' || k.status === 'installing')) timer = setInterval(() => { if (!$('#pkgDlg')?.open && location.hash === '#/skills') skillsPage(); }, 10000);
}

// ------------------------------------------------------------------ Schedule (Asia/Jakarta by default)
const ZONES = ['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura', 'Asia/Singapore', 'Asia/Manila', 'Asia/Tokyo', 'Europe/London', 'America/New_York', 'America/Los_Angeles', 'UTC'];
let SCHED = { view: 'month', day: null, zone: localStorage.getItem('bx.zone') || 'Asia/Jakarta' };
const zparts = (d, zone) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]));
const zday = (d, zone) => { const p = zparts(d, zone); return `${p.year}-${p.month}-${p.day}`; };
/** wall-clock "YYYY-MM-DDTHH:MM" in a zone -> Date (UTC instant) */
function zonedToUtc(local, zone) { const [d, t] = local.split('T'); const [Y, M, D] = d.split('-').map(Number), [h, mi] = t.split(':').map(Number); let g = Date.UTC(Y, M - 1, D, h, mi); for (let i = 0; i < 2; i++) { const p = zparts(new Date(g), zone); const seen = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute); g += Date.UTC(Y, M - 1, D, h, mi) - seen; } return new Date(g); }
const addDays = (ymd, n) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
async function schedulePage() {
  const z = SCHED.zone, today = zday(new Date(), z); SCHED.day ||= today;
  const d0 = SCHED.view === 'month' ? (() => { const f = `${SCHED.day.slice(0, 7)}-01`; const wd = new Date(`${f}T12:00:00Z`).getUTCDay(); return addDays(f, -((wd + 6) % 7)); })() : SCHED.view === 'week' ? addDays(SCHED.day, -((new Date(`${SCHED.day}T12:00:00Z`).getUTCDay() + 6) % 7)) : SCHED.day;
  const days = SCHED.view === 'month' ? 42 : SCHED.view === 'week' ? 7 : SCHED.view === 'day' ? 1 : 60;
  const start = SCHED.view === 'list' ? today : d0;
  const from = zonedToUtc(`${start}T00:00`, z).toISOString(), to = zonedToUtc(`${addDays(start, days)}T00:00`, z).toISOString();
  const [sched, projects] = await Promise.all([api(`/api/schedule?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`), api('/api/projects')]);
  const { items, platforms } = sched;
  const mine = projects.filter((p) => p.canWrite);
  const time = (iso, zone) => new Date(iso).toLocaleString(undefined, { timeZone: zone, hour: '2-digit', minute: '2-digit' });
  const full = (iso, zone) => new Date(iso).toLocaleString(undefined, { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const mark = (it) => ({ published: '✓ ', scheduled: '⏱ ', waiting: '⇪ ', uploading: '⇪ ', failed: '! ', paused: '! ', held: '! ' }[it.post?.state] || '');
  const chip = (it) => `<button class="sched-chip ${it.state} p-${it.platform}" data-a="open" data-id="${it.id}" title="${esc(it.title)} · ${esc((PSTATE[it.post?.state] || [''])[0])}">${mark(it)}${esc(time(it.at, z))} ${esc(it.title)}</button>`;
  const byDay = {}; for (const it of items) (byDay[zday(new Date(it.at), z)] ||= []).push(it);
  const label = SCHED.view === 'month' ? new Date(`${SCHED.day}T12:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }) : SCHED.view === 'list' ? 'Next 60 days' : SCHED.view === 'day' ? new Date(`${SCHED.day}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }) : `Week of ${new Date(`${d0}T12:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' })}`;
  const head = `<div class="card row sched-head"><div class="seg">${[['month', 'Month'], ['week', 'Week'], ['day', 'Day'], ['list', 'Agenda']].map(([v, l]) => `<button class="${SCHED.view === v ? 'on' : ''}" data-a="view" data-v="${v}">${l}</button>`).join('')}</div>
    ${SCHED.view === 'list' ? '' : '<button class="ghost small" data-a="nav" data-v="-1">←</button><button class="ghost small" data-a="today">Today</button><button class="ghost small" data-a="nav" data-v="1">→</button>'}
    <b>${esc(label)}</b><span class="spacer"></span><select id="zone" style="width:auto">${ZONES.map((x) => `<option ${x === z ? 'selected' : ''}>${x}</option>`).join('')}</select>${ME.user.role === 'viewer' ? '' : '<button class="small" data-a="add">+ Schedule a video</button>'}</div>`;
  let body = '';
  if (SCHED.view === 'month' || SCHED.view === 'week') body = `<div class="cal ${SCHED.view}">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((w) => `<div class="cal-h">${w}</div>`).join('')}${Array.from({ length: days }, (_, i) => { const d = addDays(d0, i); return `<div class="cal-d ${d === today ? 'today' : ''} ${SCHED.view === 'month' && d.slice(0, 7) !== SCHED.day.slice(0, 7) ? 'out' : ''}" data-a="dayview" data-v="${d}"><span>${+d.slice(8)}</span>${(byDay[d] || []).map(chip).join('')}</div>`; }).join('')}</div>`;
  else body = `<div class="card">${items.length ? items.map((it) => `<div class="row sched-row" data-a="open" data-id="${it.id}">${(() => { const th = mine.concat(projects).find((p) => p.id === it.projectId); const u = th && thumbOf(th); return u ? `<img class="agenda-thumb" src="${esc(u)}" alt="">` : ''; })()}<b>${esc(full(it.at, z))}</b><span>${esc(it.title)}</span><span class="fine">${esc(it.platformName)}${it.platform === 'youtube' && sched.youtube ? ` · ${esc(sched.youtube.name)}` : ''}${it.zone !== z ? ` · set in ${esc(it.zone)}` : ''}</span><span class="spacer"></span><span class="badge">${it.post?.approval === 'auto' ? 'Auto Allow' : 'Approved by you'}</span>${it.state === 'cancelled' ? '<span class="badge bad">cancelled</span>' : pbadge(it.post?.state, it.post)}</div>`).join('') : `<p class="fine">Nothing scheduled ${SCHED.view === 'day' ? 'on this day' : 'in the next 60 days'}.</p>`}</div>`;
  shell('schedule', `${head}${body}<div id="sform"></div><p class="fine">Times are shown in ${esc(z)}. Nothing is published unless you allowed it for that post (or turned on mode C in <a href="#/autopost">Auto Post</a>). YouTube posts with a future time are uploaded early as private and YouTube publishes them at their time. Instagram and TikTok posting is not available yet: their entries are reminders.</p>`);
  const form = (it = null) => {
    if (!mine.length) return toast('Make a video first: only your own projects can be scheduled.');
    const local = it ? (() => { const p = zparts(new Date(it.at), z); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; })() : `${SCHED.day}T19:00`;
    $('#sform').innerHTML = `<div class="card"><h3>${it ? 'Edit scheduled post' : 'Schedule a video'}</h3><form id="sf"><div class="form-3"><label><span>Video</span><select name="projectId">${mine.map((p) => `<option value="${p.id}" ${it?.projectId === p.id ? 'selected' : ''}>${esc(p.title)}${p.status === 'done' ? '' : ' (not finished yet)'}</option>`).join('')}</select></label>
      <label><span>Platform</span><select name="platform">${Object.entries(platforms).map(([k, l]) => `<option value="${k}" ${it?.platform === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label><label><span>Date and time (${esc(z)})</span><input type="datetime-local" name="at" value="${local}" required></label></div>
      <label><span>Note for this post</span><textarea name="caption" maxlength="2200" style="min-height:60px">${esc(it?.caption || '')}</textarea></label><div id="postbox"></div>
      <div class="row"><button>${it ? 'Save' : 'Schedule'}</button>${it ? `<button type="button" class="ghost" data-a="state" data-id="${it.id}" data-v="${it.state === 'cancelled' ? 'planned' : 'cancelled'}">${it.state === 'cancelled' ? 'Restore' : 'Cancel post'}</button><button type="button" class="danger" data-a="del" data-id="${it.id}">Delete</button>` : ''}<button type="button" class="ghost" data-a="closeform">Close</button></div></form></div>`;
    $('#sf').addEventListener('submit', async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target));
      try { await api(it ? `/api/schedule/${it.id}` : '/api/schedule', it ? 'PUT' : 'POST', { projectId: d.projectId, platform: d.platform, caption: d.caption, zone: z, at: zonedToUtc(d.at, z).toISOString() }); toast(it ? 'Saved' : 'Scheduled'); schedulePage(); } catch (er) { toast(er.message); } });
    $('#sform').scrollIntoView({ behavior: 'smooth' });
    OPEN = it; if (it) postBox(it);
  };
  let OPEN = null;
  async function postBox(it) {
    const el = $('#postbox'); if (!el) return;
    const ps = it.post || {}, yt = it.platform === 'youtube', live = ['uploading', 'scheduled', 'published'].includes(ps.state);
    const proj = projects.find((p) => p.id === it.projectId), qaFailed = proj?.qa && proj.qa.passed === false, conn = sched.youtube?.status === 'connected';
    let meta = null; if (yt && !live) meta = await api(`/api/projects/${it.projectId}/post-meta/youtube`).catch(() => null);
    el.innerHTML = `<div class="callout"><div class="row">${it.state === 'cancelled' ? '<span class="badge bad">cancelled</span>' : pbadge(ps.state, ps)}<span class="badge">${ps.approval === 'auto' ? `Automatically approved under Auto Allow (mode ${esc(ps.mode)})` : 'Manually approved'}</span><span class="spacer"></span><a class="btn ghost small" href="#/p/${esc(it.projectId)}">View video</a>${ps.url ? `<a class="btn ghost small" href="${esc(ps.url)}" target="_blank" rel="noopener">On YouTube</a>` : ''}${ps.studio ? `<a class="btn ghost small" href="${esc(ps.studio)}" target="_blank" rel="noopener">YouTube Studio</a>` : ''}</div>
      ${ps.error ? `<p class="err">${esc(ps.error)}</p>` : ''}${ps.detail ? `<p class="fine">${esc(ps.detail)}</p>` : ''}
      ${!yt ? `<p class="fine">${esc(sched.platformStatus[it.platform] || '')}</p>` : live ? '<p class="fine">This video is on YouTube. To change its time, text or visibility, or to remove it, use YouTube Studio.</p>' : `
        <h4>YouTube text <small class="fine">${meta?.saved ? `(${meta.meta.source === 'ai' ? `written by AI${meta.meta.by ? ` with ${esc(meta.meta.by)}` : ''}` : meta.meta.source === 'edited' ? 'your edit, kept' : 'from the story'})` : '(not saved yet: AI writes it from the story when it publishes, or write it now)'}</small></h4>
        <label><span>Title</span><input id="mt" maxlength="100" value="${esc(meta?.meta.title || '')}"></label>
        <label><span>Description</span><textarea id="md" maxlength="4500" style="min-height:70px">${esc(meta?.meta.description || '')}</textarea></label>
        <label><span>Hashtags</span><input id="mh" value="${esc((meta?.meta.hashtags || []).join(' '))}"></label>
        <div class="row"><button type="button" class="small ghost" data-a="metasave">Save text</button><button type="button" class="small ghost" data-a="metaai">${meta?.saved ? 'Rewrite with AI' : 'Write with AI'}</button></div>
        <h4>Publishing</h4>${!conn ? '<p class="fine">Connect YouTube in <a href="#/autopost">Auto Post</a> to publish from here.</p>' : `
        <div class="row"><label class="row" style="margin:0"><span>Visibility</span><select id="vis" style="width:auto">${['public', 'unlisted', 'private'].map((v) => `<option ${v === (ps.visibility || 'public') ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        ${qaFailed ? '<label class="row" style="margin:0"><input type="checkbox" id="qaok" style="width:auto"> The quality check failed: I watched it and want it published anyway</label>' : ''}</div>
        <p class="fine">${ps.publishOk ? `Publishing is allowed: ${it.state === 'cancelled' ? 'but the post is cancelled.' : 'BloxStash uploads it to your channel for this time.'}` : 'Publishing is not allowed for this post yet. It stays a calendar reminder until you allow it.'}</p>
        <div class="row"><button type="button" class="small" data-a="allow">${ps.publishOk ? 'Save visibility' : 'Allow publishing at this time'}</button>${ps.publishOk ? '<button type="button" class="small ghost" data-a="withdraw">Stop publishing</button>' : ''}<button type="button" class="small ghost" data-a="pubnow">Publish now</button></div>`}`}
      ${live ? '' : '<div class="row" style="margin-top:8px"><button type="button" class="small ghost" data-a="todraft">Return to draft</button></div>'}</div>`;
    // on YouTube already: only YouTube Studio can change it, so the form offers no Save, Cancel or Delete
    if (live) for (const btn of document.querySelectorAll('#sf > .row button')) if (btn.dataset.a !== 'closeform') btn.hidden = true;
  }
  $('#zone').addEventListener('change', (e) => { SCHED.zone = e.target.value; localStorage.setItem('bx.zone', SCHED.zone); schedulePage(); });
  onClick = async (e) => { const b = e.target.closest('[data-a]'); if (!b) return; const a = b.dataset.a;
    if (a === 'open') { e.stopPropagation(); return form(items.find((x) => x.id === b.dataset.id)); }
    if (a === 'view') { SCHED.view = b.dataset.v; return schedulePage(); }
    if (a === 'today') { SCHED.day = today; return schedulePage(); }
    if (a === 'nav') { const n = +b.dataset.v; SCHED.day = SCHED.view === 'month' ? (() => { const d = new Date(`${SCHED.day.slice(0, 7)}-15T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); })() : addDays(SCHED.day, n * (SCHED.view === 'week' ? 7 : 1)); return schedulePage(); }
    if (a === 'dayview') { SCHED.day = b.dataset.v; SCHED.view = 'day'; return schedulePage(); }
    if (a === 'add') return form();
    if (a === 'closeform') { $('#sform').innerHTML = ''; OPEN = null; return; }
    try {
      const it = OPEN, qaOverride = !!$('#qaok')?.checked, vis = $('#vis')?.value;
      if (a === 'metasave') { await api(`/api/projects/${it.projectId}/post-meta/youtube`, 'PUT', { title: $('#mt').value, description: $('#md').value, hashtags: $('#mh').value }); toast('Text saved'); return postBox(it); }
      if (a === 'metaai') { if ($('#mt').value && !confirm('Replace the text with a new AI version?')) return; b.disabled = true; b.textContent = 'Writing…'; await api(`/api/projects/${it.projectId}/post-meta/youtube/write`, 'POST'); return postBox(it); }
      if (a === 'allow') { if (!it.post?.publishOk && !confirm(`Publish "${it.title}" on YouTube (${vis}) at ${full(it.at, z)}?`)) return; b.disabled = true; await api(`/api/schedule/${it.id}/publishing`, 'POST', { allow: true, visibility: vis, qaOverride }); toast('Publishing allowed'); return schedulePage(); }
      if (a === 'withdraw') { await api(`/api/schedule/${it.id}/publishing`, 'POST', { allow: false, visibility: vis }); toast('Publishing stopped'); return schedulePage(); }
      if (a === 'pubnow') { if (!confirm(`Publish "${it.title}" on YouTube now as ${vis}?`)) return; b.disabled = true; b.textContent = 'Uploading…'; const r = await api(`/api/schedule/${it.id}/publish-now`, 'POST', { visibility: vis, qaOverride }); toast(r.state === 'published' ? 'Uploaded to YouTube' : r.error || (PSTATE[r.state] || [r.state])[0]); return schedulePage(); }
      if (a === 'todraft') { if (!confirm('Take this post off the calendar? The video stays in My Videos.')) return; await api(`/api/schedule/${it.id}/draft`, 'POST'); toast('Returned to draft'); return schedulePage(); }
      if (a === 'state') { await api(`/api/schedule/${b.dataset.id}`, 'PUT', { state: b.dataset.v }); return schedulePage(); }
      if (a === 'del') { if (!confirm('Delete this scheduled post?')) return; await api(`/api/schedule/${b.dataset.id}`, 'DELETE'); return schedulePage(); }
    } catch (er) { toast(er.message); } };
}

async function membersPage() {
  const d = await api('/auth/members');
  shell('members', `<div class="card"><h3>Invite a friend</h3><p class="fine" style="margin-bottom:10px">The link works once and expires.</p><form id="inv" class="form-row"><input name="email" type="email" placeholder="friend@example.com (optional)"><select name="role"><option value="editor">Editor</option><option value="viewer">Viewer</option>${ME.user.role === 'owner' ? '<option value="admin">Admin</option>' : ''}</select><select name="days"><option value="1">1 day</option><option value="7" selected>7 days</option><option value="30">30 days</option></select><button>Create invite link</button></form><div id="out"></div></div>${ME.user.role === 'owner' ? '<div class="card"><h3>Render PC</h3><p class="fine">Videos render on your PC. Put these two lines in <b>.env.local</b> in the BloxStash folder on that PC, then run <b>npm run render-pc</b>. Keep the token private: it lets a PC take render jobs.</p><button class="ghost" data-a="agent">Show PC connection lines</button><div id="agentout"></div></div>' : ''}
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

// ------------------------------------------------------------------ Owner Control (the server checks the owner on every call)
const bytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`);
async function aiManagement() {
  const box = $('#aiMgmt'); if (!box) return;
  const m = await api('/api/router/management');
  const ids = Object.keys(m.providers);
  box.innerHTML = `<span class="eyebrow">AI provider management</span>
    <div class="table-wrap"><table><tr><th>Provider</th><th>Status (your keys)</th><th>Allowed in workspace</th><th>Completed</th><th>Failed</th><th>Reported tokens in / out</th></tr>
    ${ids.map((id) => { const v = m.providers[id], done = m.totals.filter((t) => t.provider === id && t.status === 'completed').reduce((a, t) => ({ n: a.n + t.requests, i: a.i + t.inputTokens, o: a.o + t.outputTokens }), { n: 0, i: 0, o: 0 });
      const failed = m.errors.filter((e) => e.attempts.some((a) => a.provider === id)).length;
      return `<tr><td>${esc(v.name)}${m.prefs.primary === id ? ' <span class="badge ok">your default</span>' : ''}</td><td>${esc(v.status)}</td><td><input type="checkbox" data-ws="${id}" ${m.workspace.disabled.includes(id) ? '' : 'checked'}></td><td>${done.n}</td><td>${failed} in recent history</td><td>${done.i} / ${done.o}</td></tr>`; }).join('')}</table></div>
    <label class="row"><input type="checkbox" id="wsAuto" ${m.workspace.autoAllowed ? 'checked' : ''}> Automatic switching allowed in this workspace (your own setting: ${m.prefs.auto ? 'ON' : 'OFF'}, change it in Connect AI)</label>
    <label><span>Max AI requests a day per member, per provider (0 = no limit)</span><input id="wsMax" type="number" min="0" value="${m.workspace.memberMaxPerDay}" style="max-width:160px"></label>
    <h4>Third-party gateway (owner / permitted admins only)</h4>
    <label class="row"><input type="checkbox" id="gwFallback" ${m.gatewayRules.fallback ? 'checked' : ''}> Enable gateway fallback (for you and permitted admins)</label>
    <div class="form-2"><label><span>Gateway priority in the fallback order</span><select id="gwPriority"><option value="last" ${m.gatewayRules.priority === 'last' ? 'selected' : ''}>After the other providers</option><option value="first" ${m.gatewayRules.priority === 'first' ? 'selected' : ''}>Before the other providers</option></select></label><label><span>Gateway requests a day (0 = no limit)</span><input id="gwMax" type="number" min="0" value="${m.gatewayRules.maxPerDay}"></label></div>
    <p class="fine">Admins who may manage and use the gateway:</p>${m.admins.map((a) => `<label class="row"><input type="checkbox" data-adm="${a.id}" ${a.gateway ? 'checked' : ''}> ${esc(a.name)} (${esc(a.email)})</label>`).join('') || '<p class="fine">No admins yet. Change a member\'s role in Members first.</p>'}
    <div class="row"><button class="small" id="aiSave">Save AI settings</button></div>
    <h4>Recent provider errors and switches</h4>${m.errors.length ? `<div class="table-wrap"><table><tr><th>When</th><th>Who</th><th>Task</th><th>What happened</th><th>Answered by</th></tr>${m.errors.map((e) => `<tr><td>${esc(new Date(e.at).toLocaleString())}</td><td>${esc(e.who)}</td><td>${esc(e.task)}</td><td>${e.attempts.map((a) => `${esc(m.names[a.provider] || a.provider)}: ${esc(String(a.kind).replace(/_/g, ' '))}`).join(' → ')}</td><td>${e.status === 'completed' ? esc(m.names[e.used] || e.used) : esc(e.status)}</td></tr>`).join('')}</table></div>` : '<p class="fine">None.</p>'}`;
  $('#aiSave').addEventListener('click', async () => {
    try {
      await api('/api/router/management', 'PUT', { disabled: [...box.querySelectorAll('[data-ws]')].filter((x) => !x.checked).map((x) => x.dataset.ws), autoAllowed: $('#wsAuto').checked, memberMaxPerDay: $('#wsMax').value,
        gatewayRules: { fallback: $('#gwFallback').checked, priority: $('#gwPriority').value, maxPerDay: $('#gwMax').value }, gatewayAdmins: [...box.querySelectorAll('[data-adm]')].filter((x) => x.checked).map((x) => x.dataset.adm) });
      toast('AI settings saved'); aiManagement();
    } catch (er) { toast(er.message); }
  });
}
async function ownerPage() {
  if (!ME.isOwner) return shell('owner', '<div class="card"><h3>Owner only</h3><p class="fine">This page is only for the owner.</p></div>');
  let o, b, a;
  try { [o, b, a] = await Promise.all([api('/api/owner/overview'), api('/api/owner/backups'), api('/api/owner/audit')]); }
  catch (e) { return shell('owner', `<p class="callout bad">${esc(e.message)}</p>`); }
  const h = o.health, ok = (v) => `<span class="badge ${v ? 'ok' : 'bad'}">${v ? 'OK' : 'Problem'}</span>`;
  const tile = (n, l, sub = '') => `<div class="card stat"><b>${esc(n)}</b><span>${esc(l)}</span>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`;
  const prov = Object.entries(o.providers);
  shell('owner', `<div class="stats">${tile(o.users.total, 'Members', `${o.users.active7d} active in 7 days · ${o.users.disabled} revoked`)}${tile(o.projects.total, 'Projects', `${o.projects.shared} shared`)}${tile(o.videos, 'Finished videos')}${tile(o.jobs.total, 'Render jobs', `${o.jobs.running || 0} running · ${o.jobs.queued || 0} queued · ${o.jobs.failed || 0} failed`)}${tile(bytes(o.storageBytes), 'Video storage used', 'Supabase Free: 1 GB')}</div>
  <div class="owner-grid">
    <div class="card"><span class="eyebrow">System status</span><table>
      <tr><td>Database</td><td>${esc(h.database.kind)} · ${esc(h.database.ms)} ms</td><td>${ok(h.database.ok)}</td></tr>
      <tr><td>File storage</td><td>${esc(h.storage.kind)}${h.storage.ms != null ? ` · ${esc(h.storage.ms)} ms` : ''}${h.storage.error ? ` · ${esc(h.storage.error)}` : ''}</td><td>${ok(h.storage.ok)}</td></tr>
      <tr><td>Render PC</td><td>${h.worker.online ? `${esc(h.worker.pcName || 'online')}` : `offline${h.worker.lastSeen ? `, last seen ${esc(new Date(h.worker.lastSeen).toLocaleString())}` : ', never connected'}`}</td><td>${ok(h.worker.online)}</td></tr>
      <tr><td>Google sign-in</td><td>${h.auth.google ? 'set up' : 'not set up (GOOGLE_CLIENT_ID / SECRET)'} · owner email ${h.auth.ownerEmailSet ? 'set' : 'not set'}</td><td>${ok(h.auth.google && h.auth.ownerEmailSet)}</td></tr>
      ${prov.map(([k, v]) => `<tr><td>AI: ${esc(k)}</td><td>${v.keys} key(s) · ${v.connected} connected · ${v.failed} failed · ${v.untested} untested${v.shared ? ' · shared' : ''}</td><td>${ok(v.connected > 0)}</td></tr>`).join('') || '<tr><td>AI providers</td><td>no keys saved yet</td><td><span class="badge">—</span></td></tr>'}
    </table></div>
    <div class="card"><span class="eyebrow">Version</span><dl class="props"><dt>Current</dt><dd><b>${esc(o.version.version)}</b></dd><dt>Commit</dt><dd>${esc((o.version.commit || 'local').slice(0, 7))}</dd><dt>Where</dt><dd>${esc(o.version.environment)}</dd></dl>
      <div class="row" style="margin-top:12px"><button class="small" data-a="updates">Check for updates</button></div><div id="upd"></div>
      <p class="fine" style="margin-top:8px">Updating and rolling back from here arrive in phase 4 (Vercel + GitHub releases).</p></div>
  </div>
  <div class="owner-grid">
    <div class="card"><span class="eyebrow">Database backups</span><p class="fine">A full copy of accounts, projects, keys (still encrypted), jobs and history, saved privately in your Supabase storage. One is made automatically before every database change.</p>
      <div class="row" style="margin:10px 0"><button class="small" data-a="backup">Back up now</button></div>
      ${b.backups.map((x) => `<div class="row backup"><span>${esc(new Date(x.at).toLocaleString())}</span><span class="fine">${esc(x.reason)} · ${esc(x.rows)} rows · ${bytes(x.size)}${x.by_name ? ` · ${esc(x.by_name)}` : ''}</span><span class="spacer"></span><a class="btn ghost small" href="${esc(x.download)}">⬇ Download</a></div>`).join('') || '<p class="fine">No backups yet.</p>'}</div>
    <div class="card"><span class="eyebrow">Members</span><p class="fine">${Object.entries(o.users.byRole).map(([r, n]) => `${n} ${esc(r)}`).join(' · ')}</p><div class="row" style="margin-top:10px"><a class="btn small" href="#/members">Manage members and invites</a></div>
      ${o.failedJobs.length ? `<span class="eyebrow" style="margin-top:16px">Recent failed renders</span>${o.failedJobs.map((j) => `<p class="fine"><b>${esc(j.title)}</b> (${esc(j.kind)}) · ${esc(new Date(j.at).toLocaleString())}<br>${esc(j.error || '')}</p>`).join('')}` : ''}</div>
  </div>
  <div class="card"><span class="eyebrow">Audit log</span><table><tr><th>When</th><th>Who</th><th>What</th><th>Detail</th></tr>${a.audit.slice(0, 40).map((x) => `<tr><td>${esc(new Date(x.at).toLocaleString())}</td><td>${esc(x.email || '—')}</td><td>${esc(x.action)}</td><td class="fine">${esc(x.detail || '')}</td></tr>`).join('')}</table></div>`);
  $('#page').insertAdjacentHTML('beforeend', '<div class="card" id="aiMgmt"><p class="fine">Loading AI provider management…</p></div>');
  aiManagement().catch((er) => { const x = $('#aiMgmt'); if (x) x.innerHTML = `<p class="callout bad">${esc(er.message)}</p>`; });
  onClick = async (e) => {
    const btn = e.target.closest('[data-a]'); if (!btn) return;
    try {
      if (btn.dataset.a === 'backup') { btn.textContent = 'Backing up…'; btn.disabled = true; const r = await api('/api/owner/backups', 'POST'); toast(`Backup saved: ${r.rows} rows`); return ownerPage(); }
      if (btn.dataset.a === 'updates') {
        btn.textContent = 'Checking…'; const u = await api('/api/owner/updates'); btn.textContent = 'Check for updates';
        $('#upd').innerHTML = `<div class="callout ${u.updateAvailable ? 'ok' : ''}">${u.latest ? `Latest on GitHub: <b>${esc(u.latest.version)}</b>${u.latest.date ? ` (${esc(u.latest.date)})` : ''} · ${u.updateAvailable ? 'an update is available' : 'you are up to date'}` : 'No releases tagged on GitHub yet.'}
          ${u.latest?.notes ? `<pre class="v">${esc(u.latest.notes)}</pre>` : ''}</div>
          ${u.versions.length ? `<table><tr><th>Version</th><th>Commit</th><th></th></tr>${u.versions.map((v) => `<tr><td>${esc(v.version)}</td><td>${esc(v.commit.slice(0, 7))}</td><td>${v.current ? '<span class="badge ok">current</span>' : ''}</td></tr>`).join('')}</table>` : ''}<p class="fine">Checked ${esc(new Date(u.checkedAt).toLocaleString())} · ${esc(u.repo)}</p>`;
      }
    } catch (er) { toast(er.message); btn.disabled = false; btn.textContent = btn.dataset.a === 'backup' ? 'Back up now' : 'Check for updates'; }
  };
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
boot();

// ------------------------------------------------------------------ Auto Post (connected accounts, approval modes, history)
const MODE_HELP = {
  A: 'Default. When a video is finished, BloxStash asks you first. Nothing goes on the calendar without your yes.',
  B: 'Finished videos go on the calendar by themselves, at a free time from your rules below. Publishing each one still needs your yes.',
  C: 'Finished videos that passed the quality check go on the calendar and are published at their time on accounts you connected. Videos that fail the check are never posted automatically.',
};
const ACTION = { asked: 'Asked you', approved: 'Manually approved', 'auto-added': 'Automatically approved under Auto Allow', 'kept-as-draft': 'Kept as draft', 'publishing-allowed': 'Publishing allowed', 'publishing-withdrawn': 'Publishing withdrawn', 'publish-now': 'Publish now', 'uploaded-scheduled': 'Uploaded; YouTube publishes it at its time', published: 'Published', 'publish-failed': 'Publishing failed', cancelled: 'Cancelled', restored: 'Restored', 'returned-to-draft': 'Returned to draft', 'mode-changed': 'Approval mode changed', 'no-free-slot': 'No free time slot' };
const PSTATE = { calendar: ['On calendar · not publishing', ''], waiting: ['Publishing allowed · waiting', 'warn'], uploading: ['Uploading to YouTube', 'warn'], scheduled: ['Scheduled on YouTube', 'ok'], published: ['Published', 'ok'], failed: ['Publishing failed', 'bad'], paused: ['Paused: reconnect', 'bad'], held: ['Held: quality check failed', 'bad'], cancelled: ['Cancelled', 'bad'] };
const pbadge = (s, post) => {
  let [t, c] = PSTATE[s] || [s, ''];
  if (s === 'published' && post) { if (/kept it private/.test(post.detail || '')) [t, c] = ['Uploaded, kept private by YouTube', 'warn']; else if (post.visibility && post.visibility !== 'public') t = `Uploaded (${post.visibility})`; }
  return `<span class="badge ${c}">${esc(t)}</span>`;
};
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const when = (iso, zone) => (iso ? new Date(iso).toLocaleString(undefined, { timeZone: zone || undefined, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const localInput = (iso, zone) => { const p = zparts(new Date(iso), zone); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; };

async function autopostPage(sub, arg) {
  let d; try { d = await api('/api/autopost'); } catch (e) { return shell('autopost', `<p class="callout bad">${esc(e.message)}</p>`); }
  if (sub) history.replaceState(null, '', '#/autopost');
  const yt = d.youtube, r = d.rules;
  const flash = sub === 'connected' ? '<p class="callout ok">YouTube is connected. BloxStash checked it with YouTube.</p>' : sub === 'error' ? `<p class="callout bad">${esc(decodeURIComponent(arg || ''))}</p>` : '';
  const perm = (ok, l) => `<span class="badge ${ok ? 'ok' : 'warn'}">${ok ? '✓' : '✗'} ${esc(l)}</span>`;
  const ytBody = !d.googleReady ? '<p class="callout">Google is not switched on for this website yet. The owner adds GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Vercel once (see docs/youtube-setup.md); then everyone can connect their own channel.</p>'
    : yt ? `<div class="row acct-row">${yt.picture ? `<img class="acct-pic" src="${esc(yt.picture)}" alt="">` : ''}<div><b>${esc(yt.name)}</b><small class="fine"> ${esc(yt.googleEmail || '')}</small><br><small class="fine">Connected ${esc(when(yt.connectedAt))}${yt.syncedAt ? ` · last checked ${esc(when(yt.syncedAt))}` : ''} · connected by you</small></div><span class="spacer"></span><span class="badge ${yt.status === 'connected' ? 'ok' : 'bad'}">${yt.status === 'connected' ? 'Connected' : 'Needs reconnecting'}</span></div>
      <div class="row" style="margin-top:8px">${perm(yt.permissions.upload, 'Upload videos')}${perm(yt.permissions.channel, 'See channel')}${perm(yt.permissions.analytics, 'Analytics')}${perm(yt.permissions.revenue, 'Revenue')}</div>
      ${yt.error ? `<p class="callout bad">${esc(yt.error)}</p>` : ''}
      <div class="row" style="margin-top:10px"><button class="small ghost" data-a="test">Test connection</button><a class="btn small ghost" href="/auth/youtube/start${yt.permissions.revenue ? '?revenue=1' : ''}">Reconnect</a><a class="btn small ghost" href="/auth/youtube/start?revenue=1">Refresh permissions (with revenue)</a><button class="small danger" data-a="disconnect">Disconnect</button></div><p class="fine" id="testres"></p>`
      : `<p class="fine">Connect the channel BloxStash may post to. Google's screen lists exactly what is allowed: upload videos, see the channel, read analytics (and revenue if you tick it below). BloxStash never sees your password and never gets full control of your account.</p>
      <label class="row"><input type="checkbox" id="rev" style="width:auto"> Also read revenue (only works for monetised channels)</label><div class="row" style="margin-top:8px"><button data-a="connect">Connect YouTube</button></div>`;
  const accounts = `<div class="card"><span class="eyebrow">Connected accounts</span>
    <div class="acct"><h3>YouTube</h3>${ytBody}</div>
    ${['instagram', 'tiktok'].map((k) => `<div class="acct"><h3>${esc(d.platforms[k])} <span class="badge warn">Not available yet</span></h3><p class="fine">${esc(d.platformStatus[k])}</p></div>`).join('')}</div>`;
  const offer = (o) => `<div class="callout offer" data-id="${o.id}"><div class="row" style="align-items:flex-start;flex-wrap:nowrap">${o.thumb ? `<img class="offer-thumb" src="${esc(o.thumb)}" alt="">` : '<span class="offer-thumb ph">🎬</span>'}
      <div style="flex:1"><b>Would you like to add this video to your publishing calendar?</b><h4 style="margin:6px 0">${esc(o.title)}</h4>
      <dl class="props"><dt>Platforms</dt><dd>${esc(o.platforms.map((p) => d.platforms[p]).join(', '))}</dd><dt>Suggested</dt><dd>${o.suggestedAt ? esc(when(o.suggestedAt, o.zone)) + ` (${esc(o.zone)})` : 'no free time in your rules: pick one'}</dd>
      <dt>Caption</dt><dd>${o.meta.youtube ? `${esc(o.meta.youtube.title)} · ${esc((o.meta.youtube.hashtags || []).join(' '))}` : 'written with AI from the story when it is published (you can edit it on the Schedule page first)'}</dd><dt>Account</dt><dd>${o.account ? `YouTube: ${esc(o.account)}` : 'YouTube not connected'}</dd>
      ${o.qa && o.qa.passed === false ? '<dt>Quality</dt><dd><span class="badge bad">quality check failed</span></dd>' : ''}</dl>
      <div class="offer-edit" hidden><div class="form-3"><label><span>Date and time (${esc(o.zone)})</span><input type="datetime-local" name="at" value="${o.suggestedAt ? localInput(o.suggestedAt, o.zone) : ''}"></label>
        <label><span>Platforms</span>${Object.entries(d.platforms).map(([k, l]) => `<span class="row"><input type="checkbox" name="pf" value="${k}" style="width:auto" ${o.platforms.includes(k) ? 'checked' : ''}> ${esc(l)}</span>`).join('')}</label>
        <label><span>YouTube visibility</span><select name="vis">${['public', 'unlisted', 'private'].map((v) => `<option ${v === r.visibility ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
        <label class="row"><input type="checkbox" name="publish" style="width:auto" ${yt?.status === 'connected' ? '' : 'disabled'}> Also publish it on YouTube at that time ${yt?.status === 'connected' ? '' : '(connect YouTube first)'}</label></div>
      <div class="row"><button class="small" data-a="offer-add">Yes, add to calendar</button><button class="small ghost" data-a="offer-draft">No, keep as draft</button><button class="small ghost" data-a="offer-edit">Edit schedule</button></div></div></div></div>`;
  const offers = `<div class="card"><span class="eyebrow">Waiting for your answer</span>${d.offers.length ? d.offers.map(offer).join('') : `<p class="fine">Nothing waiting. ${r.mode === 'A' ? 'When the render PC finishes a video, it shows up here first.' : 'Auto Allow is on: finished videos go straight to the calendar.'}</p>`}</div>`;
  const mode = `<div class="card"><span class="eyebrow">Calendar approval</span>
    ${Object.entries(d.modes).map(([k, l]) => `<label class="mode-opt ${r.mode === k ? 'on' : ''}"><input type="radio" name="mode" value="${k}" ${r.mode === k ? 'checked' : ''} style="width:auto"><div><b>${k}. ${esc(l)}${k === 'A' ? ' <span class="badge ok">Default</span>' : ''}</b><small>${esc(MODE_HELP[k])}</small></div></label>`).join('')}
    ${r.mode !== 'A' ? '<div class="row"><button class="danger small" data-a="off">Turn Auto Allow off now</button></div>' : ''}
    <h3 style="margin-top:16px">Posting rules</h3><p class="fine">Used for suggested times and by Auto Allow. Connecting an account never means permission to publish everything: publishing needs mode C or your yes per post.</p>
    <form id="rules"><div class="form-3">
      <label><span>Platforms</span>${Object.entries(d.platforms).map(([k, l]) => `<span class="row"><input type="checkbox" name="platforms" value="${k}" style="width:auto" ${r.platforms.includes(k) ? 'checked' : ''}> ${esc(l)}</span>`).join('')}</label>
      <label><span>Posting days</span><span class="row">${[1, 2, 3, 4, 5, 6, 0].map((i) => `<span class="row" style="gap:3px"><input type="checkbox" name="days" value="${i}" style="width:auto" ${r.days.includes(i) ? 'checked' : ''}>${WD[i]}</span>`).join('')}</span></label>
      <label><span>Posting times (24h, comma between)</span><input name="times" value="${esc(r.times.join(', '))}"></label>
      <label><span>Maximum posts per day (per platform)</span><input name="maxPerDay" type="number" min="1" max="10" value="${r.maxPerDay}"></label>
      <label><span>Minimum minutes between posts</span><input name="spacingMin" type="number" min="0" max="1440" value="${r.spacingMin}"></label>
      <label><span>Time zone</span><select name="zone">${[...new Set([r.zone, ...ZONES])].map((x) => `<option ${x === r.zone ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      <label><span>Start date (optional)</span><input type="date" name="startDate" value="${esc(r.startDate)}"></label><label><span>End date (optional)</span><input type="date" name="endDate" value="${esc(r.endDate)}"></label>
      <label><span>YouTube visibility for automatic posts</span><select name="visibility">${['public', 'unlisted', 'private'].map((v) => `<option ${v === r.visibility ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    </div><div class="row"><button>Save rules</button></div></form></div>`;
  const hist = `<div class="card"><span class="eyebrow">Approval history</span>${d.history.length ? `<div class="table-wrap"><table><tr><th>When</th><th>Video</th><th>Platform</th><th>Scheduled for</th><th>Mode</th><th>What happened</th><th>Publishing</th><th>By</th></tr>
    ${d.history.map((h) => `<tr><td>${esc(when(h.at))}</td><td>${h.projectId ? `<a href="#/p/${esc(h.projectId)}">${esc(h.title || h.projectId)}</a>` : '—'}${h.videoKey ? `<br><small class="fine">${esc(h.videoKey.split('@')[1] || '')}</small>` : ''}</td><td>${esc((h.platform || '').split(',').map((p) => d.platforms[p] || p).join(', ') || '—')}</td><td>${esc(when(h.scheduledAt))}</td><td>${esc(h.mode)}</td><td>${esc(ACTION[h.action] || h.action)}${h.note ? `<br><small class="fine">${esc(h.note)}</small>` : ''}</td><td>${h.publishOk ? 'allowed' : '—'}</td><td>${h.byYou ? 'you' : 'automation'}${h.jobId ? `<br><small class="fine">job ${esc(h.jobId.slice(0, 8))}</small>` : ''}</td></tr>`).join('')}</table></div>` : '<p class="fine">No decisions yet.</p>'}</div>`;
  shell('autopost', `${flash}${d.notices.map((n) => `<p class="callout ${n.level === 'bad' ? 'bad' : ''}">${esc(n.text)}</p>`).join('')}<div class="owner-grid">${accounts}${offers}</div><div class="owner-grid">${mode}${hist}</div>
    <p class="fine">Publishing uses the official YouTube Data API. A post with a future time is uploaded early as private and YouTube itself makes it public at that time, so it does not depend on this page or on the render PC being on. ${d.agent.online ? 'The render PC is online and checks for due posts every minute.' : 'The render PC is offline: posts waiting for permission or for their video are handled when it is back (or once a day by the website).'}</p>`);
  $('#page').insertAdjacentHTML('afterbegin', '<div class="card" id="musicCard"><p class="fine">Loading background music…</p></div>');
  musicCard().catch((er) => { const x = $('#musicCard'); if (x) x.innerHTML = `<p class="callout bad">${esc(er.message)}</p>`; });
  const rulesBody = () => { const f = new FormData($('#rules')); return { platforms: f.getAll('platforms'), days: f.getAll('days').map(Number), times: String(f.get('times')).split(/[,\s]+/).filter(Boolean), maxPerDay: f.get('maxPerDay'), spacingMin: f.get('spacingMin'), zone: f.get('zone'), startDate: f.get('startDate'), endDate: f.get('endDate'), visibility: f.get('visibility') }; };
  $('#rules').addEventListener('submit', async (e) => { e.preventDefault(); try { await api('/api/autopost/rules', 'PUT', rulesBody()); toast('Rules saved'); autopostPage(); } catch (er) { toast(er.message); } });
  onChange = async (e) => {
    if (e.target.name !== 'mode') return;
    const m = e.target.value;
    if (m !== 'A' && !confirm(m === 'B' ? 'Turn on Auto Allow?\n\nFinished videos will be added to your calendar without asking you each time. Publishing still needs your yes per post.' : 'Turn on Auto Allow + approved publishing?\n\nFinished videos that pass the quality check will be put on your calendar AND published at their time on the accounts you connected, without asking you each time.')) { e.target.checked = false; $(`input[name=mode][value=${r.mode}]`).checked = true; return; }
    try { await api('/api/autopost/rules', 'PUT', { ...rulesBody(), mode: m, confirm: true }); toast(m === 'A' ? 'Manual approval is on' : 'Auto Allow is on'); autopostPage(); } catch (er) { toast(er.message); autopostPage(); }
  };
  onClick = async (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return; const a = b.dataset.a, card = b.closest('.offer');
    try {
      if (a === 'connect') { location.href = `/auth/youtube/start${$('#rev')?.checked ? '?revenue=1' : ''}`; return; }
      if (a === 'test') { b.disabled = true; const t = await api('/api/autopost/youtube/test', 'POST'); $('#testres').textContent = `Works: ${t.channel}, ${t.subscribers == null ? 'subscriber count hidden by the channel' : `${t.subscribers} subscribers`} (${t.ms} ms).`; b.disabled = false; return; }
      if (a === 'disconnect') { if (!confirm('Disconnect YouTube? BloxStash removes its access at Google too. Posts waiting to publish are paused.')) return; await api('/api/autopost/youtube', 'DELETE'); toast('Disconnected'); return autopostPage(); }
      if (a === 'off') { await api('/api/autopost/rules', 'PUT', { ...rulesBody(), mode: 'A' }); toast('Auto Allow is off'); return autopostPage(); }
      if (a === 'offer-edit') { card.querySelector('.offer-edit').hidden = false; return; }
      if (a === 'offer-draft') { await api(`/api/autopost/offers/${card.dataset.id}`, 'POST', { action: 'draft' }); toast('Kept as draft'); return autopostPage(); }
      if (a === 'offer-add') {
        const ed = card.querySelector('.offer-edit'), o = d.offers.find((x) => x.id === card.dataset.id), body = { action: 'add', zone: o.zone };
        if (!ed.hidden) { const at = ed.querySelector('[name=at]').value; if (at) body.at = zonedToUtc(at, o.zone).toISOString(); body.platforms = [...ed.querySelectorAll('[name=pf]:checked')].map((x) => x.value); body.publish = ed.querySelector('[name=publish]').checked; body.visibility = ed.querySelector('[name=vis]').value; }
        if (body.publish && !confirm(`Publish "${o.title}" on YouTube (${body.visibility}) at that time?`)) return;
        b.disabled = true; await api(`/api/autopost/offers/${card.dataset.id}`, 'POST', body); toast('Added to your calendar'); return autopostPage();
      }
    } catch (er) { b.disabled = false; toast(er.message); }
  };
}

// ------------------------------------------------------------------ Analytics (real API numbers only)
let ANA = { period: '28d', from: '', to: '', platform: 'all', sort: 'views' };
const NA = 'Not available through the connected platform API.';
const n0 = (v) => (v == null || Number.isNaN(v) ? null : Number(v));
const fmtN = (v) => (n0(v) == null ? NA : Number(v).toLocaleString());
const money = (v, c = 'USD') => (n0(v) == null ? NA : Number(v).toLocaleString(undefined, { style: 'currency', currency: c, maximumFractionDigits: 2 }));
/** a small line chart of real values (no smoothing, no made-up points) */
function lineChart(points, { label = '', fmt = (v) => v } = {}) {
  if (!points.length) return '<p class="fine">No data points for this period.</p>';
  const W = 640, H = 150, P = 28, vals = points.map((p) => p.v), lo = Math.min(0, ...vals), hi = Math.max(...vals, lo + 1);
  const x = (i) => P + (points.length === 1 ? (W - 2 * P) / 2 : (i * (W - 2 * P)) / (points.length - 1)), y = (v) => H - P - ((v - lo) * (H - 2 * P)) / (hi - lo);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}"><line x1="${P}" y1="${H - P}" x2="${W - P}" y2="${H - P}" class="axis"/>
    <polyline points="${points.map((p, i) => `${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ')}" class="line"/>${points.length <= 60 ? points.map((p, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(p.v).toFixed(1)}" r="2.5" class="dot"><title>${esc(p.t)}: ${esc(fmt(p.v))}</title></circle>`).join('') : ''}
    <text x="${P}" y="14" class="lbl">${esc(fmt(hi))}</text><text x="${P}" y="${H - 8}" class="lbl">${esc(points[0].t)}</text><text x="${W - P}" y="${H - 8}" class="lbl" text-anchor="end">${esc(points.at(-1).t)}</text></svg>`;
}
async function analyticsPage(sub, vid) {
  if (sub === 'video' && vid) return analyticsVideo(vid);
  const q = new URLSearchParams({ period: ANA.period, ...(ANA.period === 'custom' ? { from: ANA.from, to: ANA.to } : {}) });
  shell('analytics', '<div class="card"><p class="fine">Asking YouTube for your numbers…</p></div>');
  let d; try { d = await api(`/api/analytics?${q}${ANA.refresh ? '&refresh=1' : ''}`); } catch (e) { ANA.refresh = false; return shell('analytics', `${anaHead()}<p class="callout bad">${esc(e.message)}</p>`), anaWire(); }
  ANA.refresh = false;
  const y = d.youtube, showYT = ANA.platform === 'all' || ANA.platform === 'youtube';
  const others = ['instagram', 'tiktok'].filter((k) => ANA.platform === 'all' || ANA.platform === k).map((k) => `<p class="callout"><b>${k === 'tiktok' ? 'TikTok' : 'Instagram'}:</b> not connected. ${esc(d.platforms[k].note)}</p>`).join('');
  if (!showYT || !y) return shell('analytics', `${anaHead()}${showYT ? `<p class="callout">${d.platforms.youtube.account ? 'YouTube needs reconnecting in Auto Post before BloxStash can read its numbers.' : 'Connect your YouTube channel in <a href="#/autopost">Auto Post</a> to see its real views, subscribers and (for monetised channels) revenue.'}</p>` : ''}${others}${revenueBlock(d, null)}`), anaWire(d);
  const t = y.totals?.available ? y.totals : null, net = t ? Number(t.subscribersGained || 0) - Number(t.subscribersLost || 0) : null;
  const tile = (v, l, s = '') => `<div class="card stat"><b>${v}</b><span>${esc(l)}</span>${s ? `<small>${s}</small>` : ''}</div>`;
  const rows = y.videos?.available ? [...y.videos.rows] : [];
  const eng = (r) => (r.views ? (Number(r.likes || 0) + Number(r.comments || 0) + Number(r.shares || 0)) / r.views : 0);
  const sorts = { views: (a, b) => b.views - a.views, 'views-low': (a, b) => a.views - b.views, likes: (a, b) => b.likes - a.likes, engagement: (a, b) => eng(b) - eng(a), revenue: (a, b) => (b.estimatedRevenue ?? -1) - (a.estimatedRevenue ?? -1), 'revenue-low': (a, b) => (a.estimatedRevenue ?? Infinity) - (b.estimatedRevenue ?? Infinity), newest: (a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)), oldest: (a, b) => String(a.publishedAt).localeCompare(String(b.publishedAt)) };
  rows.sort(sorts[ANA.sort] || sorts.views);
  const top = y.videos?.available ? [...y.videos.rows].sort(sorts.views)[0] : null;
  const ch = y.channel || {};
  const subsHist = d.subscribers.filter((s) => s.subscribers != null);
  shell('analytics', `${anaHead()}
    <p class="fine">YouTube · ${esc(y.start)} to ${esc(y.end)} · fetched ${esc(when(y.cachedAt || y.fetchedAt))}${y.cachedAt ? ' (saved copy, under 30 minutes old)' : ''} · source: ${esc(y.source)}. YouTube Analytics is usually 2-3 days behind.</p>
    ${y.totals?.available === false ? `<p class="callout bad">${esc(y.totals.reason)}</p>` : ''}
    <div class="stats">${tile(t ? fmtN(t.views) : NA, 'Views')}${tile(t ? fmtN(t.likes) : NA, 'Likes')}${tile(t ? fmtN(t.comments) : NA, 'Comments')}${tile(t ? fmtN(t.shares) : NA, 'Shares')}
      ${tile(t ? `${net >= 0 ? '+' : ''}${net.toLocaleString()}` : NA, 'Subscribers (net)', t ? `+${fmtN(t.subscribersGained)} gained · −${fmtN(t.subscribersLost)} lost` : '')}${tile(t ? `${(Number(t.estimatedMinutesWatched || 0) / 60).toFixed(1)} h` : NA, 'Watch time')}
      ${tile(y.revenue?.available ? money(y.revenue.total, y.currency) : 'Not available', 'Estimated revenue (YouTube)', y.revenue?.available ? 'reported by YouTube' : esc(y.revenue?.reason || ''))}
      ${tile(fmtN(ch.videos), 'Videos on the channel', 'all time')}${tile(ch.subscribers == null ? 'Hidden' : fmtN(ch.subscribers), 'Subscribers now', ch.subscribers == null ? 'the channel hides its count' : 'all time')}</div>
    ${top ? `<p class="fine">Top video in this period: <a href="#/analytics/video/${esc(top.video)}">${esc(top.title || top.video)}</a> (${fmtN(top.views)} views)</p>` : ''}
    <div class="owner-grid"><div class="card"><span class="eyebrow">Views per day</span>${y.daily?.available ? lineChart(y.daily.rows.map((r) => ({ t: r.day, v: Number(r.views) })), { label: 'Views per day', fmt: (v) => v.toLocaleString() }) : `<p class="fine">${esc(y.daily?.reason || NA)}</p>`}
      <span class="eyebrow">Subscribers gained minus lost per day</span>${y.daily?.available ? lineChart(y.daily.rows.map((r) => ({ t: r.day, v: Number(r.subscribersGained) - Number(r.subscribersLost) })), { label: 'Net subscribers per day' }) : ''}</div>
      <div class="card"><span class="eyebrow">Subscriber count recorded by BloxStash</span>${subsHist.length ? `${lineChart(subsHist.map((s) => ({ t: s.at.slice(0, 10), v: s.subscribers })), { label: 'Subscribers', fmt: (v) => v.toLocaleString() })}<p class="fine">Recorded each time BloxStash synced with YouTube, starting ${esc(when(subsHist[0].at))}. Older history is not available here: YouTube's API only gives the current count.</p>` : '<p class="fine">No snapshots yet. Each sync saves one.</p>'}</div></div>
    <div class="card"><div class="row"><span class="eyebrow">Videos in this period</span><span class="spacer"></span><select id="sort" style="width:auto">${[['views', 'Highest views'], ['views-low', 'Lowest views'], ['likes', 'Highest likes'], ['engagement', 'Highest engagement'], ['revenue', 'Highest revenue'], ['revenue-low', 'Lowest revenue'], ['newest', 'Newest'], ['oldest', 'Oldest']].map(([k, l]) => `<option value="${k}" ${ANA.sort === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      ${y.videos?.available ? (rows.length ? `<div class="table-wrap"><table class="vtable"><tr><th></th><th>Video</th><th>Published</th><th>Views</th><th>Likes</th><th>Comments</th><th>Shares</th><th>Subs gained</th><th>Revenue</th></tr>${rows.map((r) => `<tr data-a="video" data-id="${esc(r.video)}"><td>${r.thumb ? `<img src="${esc(r.thumb)}" alt="" class="vt">` : ''}</td><td><b>${esc(r.title || r.video)}</b>${r.bloxstash ? ' <span class="badge ok">BloxStash</span>' : ''}<br><small class="fine">YouTube</small></td><td>${esc(r.publishedAt ? new Date(r.publishedAt).toLocaleDateString() : '—')}</td><td>${fmtN(r.views)}</td><td>${fmtN(r.likes)}</td><td>${fmtN(r.comments)}</td><td>${fmtN(r.shares)}</td><td>${fmtN(r.subscribersGained)}</td><td>${r.estimatedRevenue == null ? '<small class="fine">n/a</small>' : money(r.estimatedRevenue, y.currency)}</td></tr>`).join('')}</table></div><p class="fine">Up to 200 videos with views in this period, from YouTube Analytics.</p>` : '<p class="fine">No video had views in this period.</p>') : `<p class="fine">${esc(y.videos?.reason || NA)}</p>`}</div>
    ${others}${revenueBlock(d, y)}`);
  anaWire(d);
}
function anaHead() {
  return `<div class="card row sched-head"><div class="seg">${[['7d', '7 days'], ['28d', '28 days'], ['30d', '30 days'], ['90d', '90 days'], ['all', 'All time'], ['custom', 'Custom']].map(([k, l]) => `<button class="${ANA.period === k ? 'on' : ''}" data-a="period" data-v="${k}">${l}</button>`).join('')}</div>
    ${ANA.period === 'custom' ? `<input type="date" id="from" value="${esc(ANA.from)}" style="width:auto"><input type="date" id="to" value="${esc(ANA.to)}" style="width:auto"><button class="small ghost" data-a="apply">Show</button>` : ''}
    <span class="spacer"></span><select id="plat" style="width:auto">${[['all', 'All platforms'], ['youtube', 'YouTube'], ['instagram', 'Instagram'], ['tiktok', 'TikTok']].map(([k, l]) => `<option value="${k}" ${ANA.platform === k ? 'selected' : ''}>${l}</option>`).join('')}</select><button class="small" data-a="refresh">Sync now</button></div>`;
}
function revenueBlock(d, y) {
  const cur = y?.currency || 'USD', ver = y?.revenue?.available ? y.revenue : null, views = y?.totals?.available ? Number(y.totals.views || 0) : null;
  const manual = d.manual || [], byCur = {}; for (const m of manual) byCur[m.currency] = (byCur[m.currency] || 0) + m.amount;
  const rpm = d.rpm, est = rpm && views != null ? (views / 1000) * rpm.youtube : null;
  const topEarn = ver && ver.byVideo.length ? ver.byVideo[0] : null, topTitle = topEarn && (y.videos?.rows || []).find((r) => r.video === topEarn.video)?.title;
  return `<div class="card"><span class="eyebrow">Revenue</span><div class="stats">
    <div class="card stat"><b>${ver ? money(ver.total, cur) : 'Not available'}</b><span>Verified: from YouTube's API</span><small>${ver ? 'YouTube calls this estimated revenue until it is final in AdSense' : esc(y?.revenue?.reason || 'Connect YouTube with revenue to see it.')}</small></div>
    <div class="card stat"><b>${Object.keys(byCur).length ? Object.entries(byCur).map(([c, v]) => money(v, c)).join(' + ') : '—'}</b><span>Reported by you (not API-verified)</span><small>${manual.length} entr${manual.length === 1 ? 'y' : 'ies'}, all time</small></div>
    <div class="card stat"><b>${est == null ? '—' : money(est, rpm.currency)}</b><span>ESTIMATED REVENUE: NOT ACTUAL PLATFORM REVENUE</span><small>${rpm ? `your RPM ${money(rpm.youtube, rpm.currency)} × YouTube views in this period` : 'set an RPM below to see an estimate'}</small></div></div>
    ${ver ? `<p class="fine">By platform: YouTube ${money(ver.total, cur)} (verified). Instagram and TikTok: ${NA}${topEarn ? ` · Top earning video: <a href="#/analytics/video/${esc(topEarn.video)}">${esc(topTitle || topEarn.video)}</a> ${money(topEarn.estimatedRevenue, cur)}` : ''}</p>${lineChart(ver.daily.map((r) => ({ t: r.day, v: Number(r.estimatedRevenue) })), { label: 'Revenue per day', fmt: (v) => money(v, cur) })}` : ''}
    <div class="owner-grid"><form id="manual" class="card"><h4>Add revenue you were paid (shown as user-provided)</h4><div class="form-3"><label><span>Platform</span><select name="platform"><option value="youtube">YouTube</option><option value="tiktok">TikTok</option><option value="instagram">Instagram</option></select></label><label><span>Amount</span><input name="amount" type="number" step="0.01" min="0" required></label><label><span>Currency</span><input name="currency" value="USD" maxlength="3" required></label><label><span>From</span><input type="date" name="periodStart"></label><label><span>To</span><input type="date" name="periodEnd"></label><label><span>Note</span><input name="note" maxlength="300"></label></div><button class="small">Add</button>
      ${manual.length ? `<table>${manual.map((m) => `<tr><td>${esc(m.platform)}</td><td>${money(m.amount, m.currency)}</td><td>${esc(m.periodStart || '')}${m.periodEnd ? ` to ${esc(m.periodEnd)}` : ''}</td><td>${esc(m.note || '')}</td><td><button type="button" class="ghost small" data-a="delrev" data-id="${m.id}">Delete</button></td></tr>`).join('')}</table>` : ''}</form>
    <form id="rpm" class="card"><h4>RPM for an estimate (optional)</h4><p class="fine">Money per 1,000 views that you expect. Only used for the clearly labelled estimate, never mixed with real revenue.</p><div class="form-3"><label><span>YouTube RPM</span><input name="youtube" type="number" step="0.01" min="0" value="${rpm ? rpm.youtube : ''}"></label><label><span>Currency</span><input name="currency" maxlength="3" value="${esc(rpm?.currency || 'USD')}"></label></div><div class="row"><button class="small">Save RPM</button>${rpm ? '<button type="button" class="ghost small" data-a="clearrpm">Remove</button>' : ''}</div></form></div></div>`;
}
function anaWire() {
  $('#plat')?.addEventListener('change', (e) => { ANA.platform = e.target.value; analyticsPage(); });
  $('#sort')?.addEventListener('change', (e) => { ANA.sort = e.target.value; analyticsPage(); });
  $('#manual')?.addEventListener('submit', async (e) => { e.preventDefault(); try { await api('/api/revenue/manual', 'POST', Object.fromEntries(new FormData(e.target))); toast('Added'); analyticsPage(); } catch (er) { toast(er.message); } });
  $('#rpm')?.addEventListener('submit', async (e) => { e.preventDefault(); try { await api('/api/revenue/rpm', 'PUT', Object.fromEntries(new FormData(e.target))); toast('RPM saved'); analyticsPage(); } catch (er) { toast(er.message); } });
  onClick = async (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return; const a = b.dataset.a;
    if (a === 'period') { ANA.period = b.dataset.v; if (ANA.period !== 'custom') return analyticsPage(); return shell('analytics', anaHead()), anaWire(); }
    if (a === 'apply') { ANA.from = $('#from').value; ANA.to = $('#to').value; return analyticsPage(); }
    if (a === 'refresh') { ANA.refresh = true; return analyticsPage(); }
    if (a === 'video') { location.hash = `#/analytics/video/${b.dataset.id}`; return; }
    try {
      if (a === 'delrev') { if (!confirm('Delete this revenue entry?')) return; await api(`/api/revenue/manual/${b.dataset.id}`, 'DELETE'); return analyticsPage(); }
      if (a === 'clearrpm') { await api('/api/revenue/rpm', 'PUT', { youtube: null }); return analyticsPage(); }
    } catch (er) { toast(er.message); }
  };
}
async function analyticsVideo(vid) {
  shell('analytics', '<div class="card"><p class="fine">Asking YouTube…</p></div>');
  const q = new URLSearchParams({ period: ANA.period === 'custom' ? '28d' : ANA.period });
  let v; try { v = await api(`/api/analytics/video/${encodeURIComponent(vid)}?${q}`); } catch (e) { return shell('analytics', `<p class="callout bad">${esc(e.message)}</p><a class="btn ghost" href="#/analytics">Back</a>`); }
  const sum = (k) => (v.daily.available ? v.daily.rows.reduce((s, r) => s + Number(r[k] || 0), 0) : null);
  const rev = v.revenue.available ? v.revenue.rows.reduce((s, r) => s + Number(r.estimatedRevenue || 0), 0) : null;
  shell('analytics', `<div class="row"><a class="btn ghost small" href="#/analytics">← Analytics</a>${v.projectId ? `<a class="btn ghost small" href="#/p/${esc(v.projectId)}">Open the BloxStash project</a>` : ''}<a class="btn ghost small" href="${esc(v.url)}" target="_blank" rel="noopener">Open on YouTube</a></div>
    <div class="owner-grid"><div class="card">${v.thumb ? `<img src="${esc(v.thumb)}" alt="" style="width:100%;border-radius:12px">` : ''}<h2>${esc(v.title)}</h2>
      <dl class="props"><dt>Published</dt><dd>${esc(when(v.publishedAt))} (${esc(v.privacy)})</dd><dt>Account</dt><dd>${esc(v.account)}</dd><dt>Reporting</dt><dd>${esc(v.start)} to ${esc(v.end)} (daily numbers)</dd><dt>Fresh as of</dt><dd>${esc(when(v.fetchedAt))}</dd><dt>Source</dt><dd>${esc(v.source)}</dd><dt>Currency</dt><dd>${esc(v.currency)}</dd></dl></div>
    <div class="card"><div class="stats"><div class="card stat"><b>${fmtN(v.lifetime.views)}</b><span>Total views</span><small>all time</small></div><div class="card stat"><b>${fmtN(v.lifetime.likes)}</b><span>Total likes</span><small>all time</small></div><div class="card stat"><b>${fmtN(v.lifetime.comments)}</b><span>Comments</span><small>all time</small></div>
      <div class="card stat"><b>${v.daily.available ? fmtN(sum('subscribersGained')) : NA}</b><span>Subscribers gained</span><small>in the period</small></div><div class="card stat"><b>${rev == null ? 'Not available' : money(rev, v.currency)}</b><span>Estimated revenue (YouTube)</span><small>${rev == null ? esc(v.revenue.reason) : 'in the period, reported by YouTube'}</small></div></div>
      <span class="eyebrow">Views per day</span>${v.daily.available ? lineChart(v.daily.rows.map((r) => ({ t: r.day, v: Number(r.views) })), { label: 'Views per day', fmt: (x) => x.toLocaleString() }) : `<p class="fine">${esc(v.daily.reason)}</p>`}
      ${v.snapshots.length > 1 ? `<span class="eyebrow">Total views recorded by BloxStash</span>${lineChart(v.snapshots.map((s) => ({ t: s.at.slice(0, 10), v: s.views })), { label: 'Total views' })}` : ''}</div></div>`);
}

// ------------------------------------------------------------------ video editor (#/edit/<project id>)
// Shows what the render PC really used for the latest preview or video (scenes, camera, animation, voice lines,
// sound effects, captions, music) and saves edits. Edits are applied by the render PC on the next render.
const fmtT = (s) => (s == null ? '—' : `${Math.floor(s / 60)}:${String((s % 60).toFixed(1)).padStart(4, '0')}`);
async function editorPage(id) {
  let d, p;
  try { [d, p] = await Promise.all([api(`/api/projects/${id}/editor`), api(`/api/projects/${id}`)]); } catch (e) { toast(e.message); location.hash = '#/videos'; return; }
  const E = d.editor, ed = p.canWrite, S = { edits: JSON.parse(JSON.stringify(d.saved.edits || {})), sel: 0, tab: localStorage.getItem('bx.edTab') || 'scenes', dirty: false };
  if (!S.edits.shots) S.edits.shots = {};
  if (E && !S.edits.stickers) S.edits.stickersShown = true;
  const cap = { maxWords: 3, case: 'upper', y: 0.715, size: 0.032, maxWidth: 0.64, keys: '', ...(E?.captions?.settings || {}), ...(d.saved.captions || {}) };
  const voice = { voice: 'am_puck', speed: 1.3, ...(E?.voice || {}), ...(d.saved.voice || {}) };
  const audio = { voiceGain: 1, musicGain: 0.55, sfxGain: 0.5, fade: 1.3, ...(E?.audio || {}), ...(d.saved.audio || {}) };
  const stickers = S.edits.stickers ? S.edits.stickers.slice() : (E?.stickers || []).map((s) => ({ text: s.text, at: s.at, dur: s.dur, color: s.color }));
  const kicks = S.edits.kicks ? S.edits.kicks.slice() : (E?.kicks || []).slice();
  let flash = 'flash' in S.edits ? S.edits.flash : E?.flash ?? null, quiet = 'quiet' in S.edits ? S.edits.quiet : E?.quiet ?? null;
  const lines = (d.saved.script || '').split('\n').filter((l) => l.trim());
  const video = p.files['captioned.mp4']?.url || p.files['clean.mp4']?.url || null;
  const total = E?.seconds || 60;
  const pct = (s) => `${Math.max(0, Math.min(100, (s / total) * 100)).toFixed(2)}%`;
  const block = (s0, s1, label, cls, attr = '') => `<button type="button" class="tl-b ${cls}" style="left:${pct(s0)};width:calc(${pct(Math.max(0.15, s1 - s0))} - 2px)" title="${esc(`${fmtT(s0)}–${fmtT(s1)} ${label}`)}" ${attr}>${esc(label)}</button>`;
  const mark = (s, label, cls) => `<span class="tl-m ${cls}" style="left:${pct(s)}" title="${esc(`${fmtT(s)} ${label}`)}"></span>`;
  const shotEdit = (sc) => (sc.n != null ? S.edits.shots[sc.n] || {} : {});
  const opt = (list, cur, lab = (x) => x) => list.map((x) => { const [v, t] = Array.isArray(x) ? x : [x, lab(x)]; return `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(t)}</option>`; }).join('');

  function lanes() {
    if (!E) return '';
    return `<div class="tl"><div class="tl-ruler">${Array.from({ length: Math.floor(total / 5) + 1 }, (_, i) => `<span style="left:${pct(i * 5)}">${i * 5}s</span>`).join('')}</div>
      <div class="tl-row"><b>Scenes / camera</b><div class="tl-lane"><span class="tl-head" id="tlHead"></span>${E.scenes.map((sc, i) => block(sc.start, sc.end, `${sc.n ?? '★'} ${(shotEdit(sc).camera ? E.options.cameras.find((c) => c[0] === shotEdit(sc).camera)?.[1] : sc.camera)}`, `cam ${i === S.sel ? 'sel' : ''} ${shotEdit(sc).camera || shotEdit(sc).pose || shotEdit(sc).expr ? 'edited' : ''}`, `data-a="ed-sel" data-i="${i}"`)).join('')}</div></div>
      <div class="tl-row"><b>Voice / dialogue</b><div class="tl-lane">${E.lines.filter((l) => l.start != null).map((l) => block(l.start, l.end, l.text, `voice ${/["“]/.test(l.text) ? 'quote' : ''}`, `data-a="ed-seek" data-t="${l.start}"`)).join('')}</div></div>
      <div class="tl-row"><b>Animation</b><div class="tl-lane">${E.animation.map((a) => block(a.start, a.end, `${a.who}: ${a.pose}`, 'anim', `data-a="ed-seek" data-t="${a.start}"`)).join('') || '<i class="fine">everyone stands still (no action in the story)</i>'}</div></div>
      <div class="tl-row"><b>Sound effects</b><div class="tl-lane">${stickers.map((s) => mark(s.at, `pop "${s.text}"`, 'pop')).join('')}${kicks.map((k) => mark(k, 'thump', 'thump')).join('')}${flash != null ? mark(flash, 'reveal impact + flash', 'impact') : ''}${quiet ? block(quiet[0], quiet[1], 'quiet', 'quiet') : ''}</div></div>
      <div class="tl-row"><b>Captions</b><div class="tl-lane">${E.captions.items.map((c) => block(c.in, c.out, c.text, 'capt', `data-a="ed-seek" data-t="${c.in}"`)).join('') || '<i class="fine">made with the final video</i>'}</div></div>
      <div class="tl-row"><b>Music</b><div class="tl-lane">${E.music.enabled ? block(0, total, `${E.music.title || 'song'}${E.music.start != null ? ` (from ${fmtT(E.music.start)})` : ''}`, 'music') : '<i class="fine">no background music in this render</i>'}</div></div>
      </div>`;
  }
  function inspector() {
    if (!E) return '';
    const sc = E.scenes[S.sel] || E.scenes[0], e = shotEdit(sc), dis = !ed || !sc.editable ? 'disabled' : '';
    return `<div class="card ed-insp"><div class="story-head"><h3>Scene ${sc.n ?? '(creature reveal)'} · ${fmtT(sc.start)}–${fmtT(sc.end)}</h3><span class="badge">${esc(sc.subject || '—')}</span></div>
      <p class="ed-words">“${esc(sc.words || '…')}”</p><p class="fine">${esc(sc.why)}${sc.speaking ? ' · speaking (lip sync)' : ''}</p>
      <div class="form-3"><label><span>Camera</span><select data-e="camera" ${dis}><option value="">${esc(sc.camera)} (planned)</option>${opt(E.options.cameras, e.camera)}</select></label>
      <label><span>Animation (${esc(sc.subject || 'subject')})</span><select data-e="pose" ${dis}><option value="">${esc(sc.pose)} (planned)</option>${opt(E.options.poses, e.pose)}</select></label>
      <label><span>Face</span><select data-e="expr" ${dis}><option value="">${esc(sc.expr)} (planned)</option>${opt(E.options.exprs, e.expr)}</select></label></div>
      <p class="fine">Lens ${sc.fov}° · ${sc.distance} m from the subject · ${esc(sc.move)}${sc.editable ? '' : ' · this kind of shot (dialogue over the shoulder, a place or a reveal) follows the story and cannot be changed here'}</p>
      <div class="row"><button class="ghost small" data-a="ed-prev" ${S.sel ? '' : 'disabled'}>← Previous scene</button><button class="ghost small" data-a="ed-next" ${S.sel < E.scenes.length - 1 ? '' : 'disabled'}>Next scene →</button>${video ? `<button class="ghost small" data-a="ed-seek" data-t="${sc.start}">▶ Play from here</button>` : ''}</div></div>`;
  }
  function panel() {
    const dis = ed ? '' : 'disabled';
    if (S.tab === 'scenes') return E ? `<div class="table-wrap"><table class="ed-table"><tr><th>#</th><th>Time</th><th>Words</th><th>Who</th><th>Camera</th><th>Animation</th><th>Face</th></tr>${E.scenes.map((sc, i) => { const e = shotEdit(sc); return `<tr class="${i === S.sel ? 'sel' : ''}" data-a="ed-sel" data-i="${i}"><td>${sc.n ?? '★'}</td><td>${fmtT(sc.start)}</td><td>${esc(sc.words)}</td><td>${esc(sc.subject)}</td><td>${esc(e.camera ? `${E.options.cameras.find((c) => c[0] === e.camera)[1]} ✎` : sc.camera)}</td><td>${esc(e.pose ? `${e.pose} ✎` : sc.pose)}</td><td>${esc(e.expr ? `${e.expr} ✎` : sc.expr)}</td></tr>`; }).join('')}</table></div>` : '';
    if (S.tab === 'voice') return `<p class="fine">Every line is spoken by the narrator voice; lines in "quotes" are dialogue (the speaking character's mouth moves). Changing a line changes the voice, timing and scenes of the next render.</p>
      <div class="form-3"><label><span>Voice</span><select data-v="voice" ${dis}>${opt([['am_puck', 'Puck (male, playful)'], ['am_adam', 'Adam (male)'], ['am_michael', 'Michael (male)'], ['am_eric', 'Eric (male)'], ['af_heart', 'Heart (female)'], ['af_bella', 'Bella (female)'], ['af_nicole', 'Nicole (female, soft)'], ['bf_emma', 'Emma (British female)'], ['bm_george', 'George (British male)']], voice.voice)}</select></label>
      <label><span>Speed (${voice.speed}×)</span><input type="range" min="0.8" max="1.6" step="0.05" value="${voice.speed}" data-v="speed" ${dis}></label><label><span>Voice volume (${audio.voiceGain})</span><input type="range" min="0" max="2" step="0.05" value="${audio.voiceGain}" data-au="voiceGain" ${dis}></label></div>
      <div class="ed-lines">${lines.map((l, i) => { const t = E?.lines?.[i]; return `<label class="ed-line"><span>${t?.start != null ? `${fmtT(t.start)}–${fmtT(t.end)}` : `line ${i + 1}`}${/["“]/.test(l) ? ' · dialogue' : ''}</span><input data-line="${i}" value="${esc(l)}" ${dis}></label>`; }).join('')}</div>`;
    if (S.tab === 'sfx') return `<p class="fine">Sound effects come from on-screen stickers (a pop on each), impacts (a thump) and the reveal flash. The quiet moment lowers the music.</p>
      <h4>Stickers + pop sounds</h4><div class="ed-list">${stickers.map((s, i) => `<div class="row ed-sticker"><input data-st="${i}" data-k="text" value="${esc(s.text)}" maxlength="12" ${dis}><input type="number" step="0.1" min="0" max="${total}" data-st="${i}" data-k="at" value="${s.at}" ${dis}><span class="fine">s</span><input type="color" data-st="${i}" data-k="color" value="${esc(s.color || '#ffffff')}" ${dis}><button class="ghost small" data-a="ed-st-del" data-i="${i}" ${dis}>Remove</button></div>`).join('') || '<p class="fine">No stickers.</p>'}</div>
      <button class="ghost small" data-a="ed-st-add" ${dis}>＋ Add sticker</button>
      <h4>Impacts (thump)</h4><div class="row">${kicks.map((k, i) => `<span class="chip">${fmtT(k)} <button class="ghost small" data-a="ed-kick-del" data-i="${i}" ${dis}>×</button></span>`).join('') || '<span class="fine">none</span>'}<input type="number" step="0.1" min="0" max="${total}" id="kickAt" placeholder="seconds" style="width:110px" ${dis}><button class="ghost small" data-a="ed-kick-add" ${dis}>＋ Add impact</button></div>
      <div class="form-3"><label><span>Reveal flash + impact at (s, empty = none)</span><input type="number" step="0.1" min="0" max="${total}" data-fx="flash" value="${flash ?? ''}" ${dis}></label><label><span>Quiet moment from (s)</span><input type="number" step="0.1" data-fx="q0" value="${quiet?.[0] ?? ''}" ${dis}></label><label><span>to (s)</span><input type="number" step="0.1" data-fx="q1" value="${quiet?.[1] ?? ''}" ${dis}></label></div>
      <label><span>Sound effects volume (${audio.sfxGain})</span><input type="range" min="0" max="1.5" step="0.05" value="${audio.sfxGain}" data-au="sfxGain" ${dis}></label>`;
    if (S.tab === 'captions') return `<div class="form-3"><label><span>Words at a time</span><select data-c="maxWords" ${dis}>${opt([[1, '1'], [2, '2'], [3, '3']].map(([v, t]) => [String(v), t]), String(cap.maxWords))}</select></label><label><span>Letters</span><select data-c="case" ${dis}>${opt([['upper', 'UPPERCASE'], ['lower', 'lowercase']], cap.case)}</select></label><label><span>Highlight words (comma separated)</span><input data-c="keys" value="${esc(cap.keys || '')}" ${dis}></label></div>
      <div class="form-3"><label><span>Height on screen (${cap.y})</span><input type="range" min="0.5" max="0.8" step="0.005" data-c="y" value="${cap.y}" ${dis}></label><label><span>Text size (${cap.size})</span><input type="range" min="0.02" max="0.05" step="0.001" data-c="size" value="${cap.size}" ${dis}></label><label><span>Max width (${cap.maxWidth})</span><input type="range" min="0.4" max="0.68" step="0.01" data-c="maxWidth" value="${cap.maxWidth}" ${dis}></label></div>
      <div class="ed-caps">${(E?.captions.items || []).map((c) => `<button class="ghost small" data-a="ed-seek" data-t="${c.in}">${fmtT(c.in)} ${esc(c.text)}</button>`).join('') || '<p class="fine">The caption list appears after the final video is rendered.</p>'}</div>`;
    if (S.tab === 'music') return `<div class="form-3"><label><span>Background music for this video</span><select data-m="music" ${dis}>${opt([['', 'Choose…'], ['yes', 'Yes'], ['no', 'No']], d.saved.music || '')}</select></label><label><span>Music volume (${audio.musicGain})</span><input type="range" min="0" max="1.5" step="0.05" value="${audio.musicGain}" data-au="musicGain" ${dis}></label><label><span>Fade out (${audio.fade} s)</span><input type="range" min="0" max="5" step="0.1" value="${audio.fade}" data-au="fade" ${dis}></label></div>
      <p class="fine">${E?.music?.enabled ? `Last render used "${esc(E.music.title || 'the song')}"${E.music.start != null ? ` from ${fmtT(E.music.start)} for ${E.music.usedSeconds ?? '?'} s` : ''}, cut exactly where the video ends.` : 'The last render had no background music.'} The song itself is chosen on the Auto Post page.</p>`;
    return '';
  }
  const TABS = [['scenes', 'Scenes & camera'], ['voice', 'Voice & dialogue'], ['sfx', 'Sound effects'], ['captions', 'Captions'], ['music', 'Music']];
  function draw() {
    shell('maker', `<div class="card vm-toolbar"><a class="btn ghost small" href="#/p/${p.id}">← Project</a><span class="vm-title">${esc(p.title)}</span>${badge(p.status)}<span class="spacer"></span>
      <span class="fine" id="edState">${S.dirty ? 'Unsaved changes' : 'Saved'}</span>${ed ? `<button class="ghost" data-a="ed-save">Save edits</button><button data-a="ed-render" ${['draft', 'failed', 'cancelled', 'stills_ready', 'done'].includes(p.status) ? '' : 'disabled'}>Save & re-render</button>` : ''}</div>
      ${E ? `<p class="fine">${E.scenes.length} scenes · ${fmtT(E.seconds)} · world: ${esc(E.world.name)} · cast: ${esc(E.cast.map((c) => `${c.name} (${c.role})`).join(', '))} · from the render PC's last ${p.files['captioned.mp4'] ? 'video' : 'preview'}${E.receivedAt ? `, ${esc(new Date(E.receivedAt).toLocaleString())}` : ''}</p>`
        : `<div class="callout">The scene timeline appears after the render PC makes this project's preview (press Approve Story on the project page)${d.pcOnline ? '' : '. The render PC is offline right now'}. You can already edit the dialogue, voice, captions and music below.</div>`}
      <div class="ed-top">${video ? `<video id="edVid" src="${esc(video)}" controls playsinline preload="metadata"></video>` : p.files['sheet.jpg'] ? `<img class="ed-sheet" src="${esc(p.files['sheet.jpg'].url)}" alt="Preview stills">` : '<div class="ed-empty fine">No video yet</div>'}${inspector()}</div>
      ${lanes()}
      <div class="card"><div class="vm-tabs">${TABS.map(([k, t]) => `<button class="${S.tab === k ? 'on' : ''}" data-a="ed-tab" data-v="${k}">${t}</button>`).join('')}</div><div class="ed-panel">${panel()}</div></div>
      <p class="fine">Edits are saved on the website and used by the render PC the next time this video is rendered (Save & re-render makes a new preview first). Nothing already rendered is changed.</p>`, ['Video Editor', 'Scenes, camera, animation, voice, sound, captions and music']);
    const v = $('#edVid');
    if (v && E) v.addEventListener('timeupdate', () => { const h = $('#tlHead'); if (h) h.style.left = pct(v.currentTime); const i = E.scenes.findIndex((s) => v.currentTime >= s.start && v.currentTime < s.end); if (i >= 0 && i !== S.sel && !v.paused) { S.sel = i; const box = $('.ed-insp'); if (box) box.outerHTML = inspector(); app.querySelectorAll('.tl-b.cam').forEach((b, k) => b.classList.toggle('sel', k === i)); } });
    onClick = async (e) => {
      const b = e.target.closest('[data-a]'); if (!b) return;
      const a = b.dataset.a;
      if (a === 'ed-sel') { S.sel = Number(b.dataset.i); return draw(); }
      if (a === 'ed-prev' || a === 'ed-next') { S.sel += a === 'ed-next' ? 1 : -1; return draw(); }
      if (a === 'ed-seek') { const vv = $('#edVid'); if (vv) { vv.currentTime = Number(b.dataset.t) || 0; vv.play().catch(() => {}); } return; }
      if (a === 'ed-tab') { S.tab = b.dataset.v; localStorage.setItem('bx.edTab', S.tab); return draw(); }
      if (a === 'ed-st-add') { stickers.push({ text: '!!!', at: E?.scenes[S.sel]?.start ?? 1, dur: 0.8, color: '#ffd21f' }); S.edits.stickers = stickers; return dirty(true); }
      if (a === 'ed-st-del') { stickers.splice(Number(b.dataset.i), 1); S.edits.stickers = stickers; return dirty(true); }
      if (a === 'ed-kick-add') { const t = Number($('#kickAt').value); if (!Number.isFinite(t) || $('#kickAt').value === '') return toast('Type the time in seconds first.'); kicks.push(t); kicks.sort((x, y) => x - y); S.edits.kicks = kicks; return dirty(true); }
      if (a === 'ed-kick-del') { kicks.splice(Number(b.dataset.i), 1); S.edits.kicks = kicks; return dirty(true); }
      if (a === 'ed-save' || a === 'ed-render') {
        try {
          await save();
          if (a === 'ed-render') { await api(`/api/projects/${id}/approve-story`, 'POST'); toast('Saved. The render PC makes a new preview with your edits.'); location.hash = `#/p/${id}`; return; }
          toast('Edits saved'); return editorPage(id);
        } catch (er) { toast(er.message); }
      }
    };
    onChange = (e) => {
      const t = e.target;
      if (t.dataset.e) { const sc = E.scenes[S.sel]; const cur = { ...(S.edits.shots[sc.n] || {}) }; if (t.value) cur[t.dataset.e] = t.value; else delete cur[t.dataset.e]; if (Object.keys(cur).length) S.edits.shots[sc.n] = cur; else delete S.edits.shots[sc.n]; return dirty(true); }
      if (t.dataset.v) { voice[t.dataset.v] = t.dataset.v === 'speed' ? Number(t.value) : t.value; S.voiceDirty = true; return dirty(true); }
      if (t.dataset.au) { audio[t.dataset.au] = Number(t.value); S.audioDirty = true; return dirty(true); }
      if (t.dataset.c) { cap[t.dataset.c] = ['y', 'size', 'maxWidth', 'maxWords'].includes(t.dataset.c) ? Number(t.value) : t.value; S.capDirty = true; return dirty(true); }
      if (t.dataset.m) { S.music = t.value; return dirty(false); }
      if (t.dataset.line != null) { lines[Number(t.dataset.line)] = t.value; S.scriptDirty = true; return dirty(false); }
      if (t.dataset.st != null) { const s = stickers[Number(t.dataset.st)]; s[t.dataset.k] = t.dataset.k === 'at' ? Number(t.value) : t.value; S.edits.stickers = stickers; return dirty(false); }
      if (t.dataset.fx) { if (t.dataset.fx === 'flash') { flash = t.value === '' ? null : Number(t.value); S.edits.flash = flash; } else { const q0 = $('[data-fx="q0"]').value, q1 = $('[data-fx="q1"]').value; quiet = q0 !== '' && q1 !== '' ? [Number(q0), Number(q1)] : null; S.edits.quiet = quiet; } return dirty(false); }
    };
  }
  function dirty(redraw) { S.dirty = true; if (redraw) draw(); else { const s = $('#edState'); if (s) s.textContent = 'Unsaved changes'; } }
  async function save() {
    const body = { edits: { shots: S.edits.shots, ...(S.edits.stickers ? { stickers } : {}), ...(S.edits.kicks ? { kicks } : {}), ...('flash' in S.edits ? { flash } : {}), ...('quiet' in S.edits ? { quiet } : {}) } };
    if (S.capDirty) body.captions = cap;
    if (S.voiceDirty) body.voice = voice;
    if (S.audioDirty) body.audio = audio;
    if (S.music) body.music = S.music;
    if (S.scriptDirty) body.script = lines.join('\n');
    await api(`/api/projects/${id}`, 'PUT', body);
    S.dirty = false;
  }
  draw();
}

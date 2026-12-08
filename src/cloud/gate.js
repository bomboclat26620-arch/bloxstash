// Online (cloud) mode gate. The app asks the server who is signed in before it starts:
//   - local dev (Vite + worker on this PC): /auth/me is not a JSON route -> the app starts as before, no login
//   - online: not signed in -> sign-in / first owner setup / invite / password-reset screens; signed in -> app starts
// Sessions are http-only cookies set by the server; nothing secret is kept in browser storage.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function call(path, method = 'GET', body) {
  const res = await fetch(path, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-BloxStash': '1' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status, data });
  return data;
}

export async function cloudGate() {
  let res;
  try { res = await fetch('/auth/me', { credentials: 'same-origin' }); } catch { return { mode: 'local' }; }
  if (!(res.headers.get('content-type') || '').includes('application/json')) return { mode: 'local' };
  window.BX_CLOUD = true;
  const hash = location.hash;
  const inv = hash.match(/^#\/invite\/([\w-]{20,80})/), rst = hash.match(/^#\/reset\/([\w-]{20,80})/);
  if (inv) { await screenInvite(inv[1]); return gateWait(); }
  if (rst) { await screenReset(rst[1]); return gateWait(); }
  if (res.ok) { const me = await res.json(); window.BX_USER = me.user; window.BX_WORKSPACE = me.workspace; installGuards(); return { mode: 'cloud', user: me.user }; }
  const st = await call('/auth/status');
  if (st.setupNeeded) screenSetup(st); else screenLogin(st);
  return gateWait();
}
const gateWait = () => new Promise(() => {}); // the screens reload the page after a successful sign-in

// any API call that comes back 401 (session expired / revoked) sends the user back to sign in
function installGuards() {
  const orig = window.fetch;
  window.fetch = async (...a) => { const r = await orig(...a); if (r.status === 401 && String(a[0]).startsWith('/api/')) { location.hash = '#/home'; location.reload(); } return r; };
}
export async function signOut() { await call('/auth/logout', 'POST').catch(() => {}); location.hash = '#/home'; location.reload(); }

function shell(title, inner, sub = '') {
  document.body.classList.add('auth-mode');
  document.getElementById('app').innerHTML = `<div class="auth-wrap"><div class="card auth-card">
    <div class="auth-brand"><span class="auth-logo">BV</span><div><b>${esc(window.BX_WORKSPACE || 'BloxStash')}</b><small>Roblox story videos</small></div></div>
    <h2>${esc(title)}</h2>${sub ? `<p class="fine">${sub}</p>` : ''}${inner}<p class="auth-err" id="authErr" role="alert"></p></div></div>`;
}
function form(fields, button) {
  return `<form id="authForm" class="auth-form">${fields.map(([n, l, t = 'text', extra = '']) => `<label class="field"><span>${esc(l)}</span><input name="${n}" type="${t}" ${extra} required></label>`).join('')}<button class="btn" type="submit">${esc(button)}</button></form>`;
}
function onSubmit(fn) {
  const f = document.getElementById('authForm');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = f.querySelector('button'); b.disabled = true;
    const data = Object.fromEntries(new FormData(f).entries());
    try { await fn(data); } catch (err) { document.getElementById('authErr').textContent = err.message; b.disabled = false; }
  });
}
function screenLogin(st) {
  window.BX_WORKSPACE = st.workspace;
  shell('Sign in', form([['email', 'Email', 'email', 'autocomplete="username"'], ['password', 'Password', 'password', 'autocomplete="current-password"']], 'Sign in'), 'Members only. New here? Ask the owner for an invite link.');
  onSubmit(async (d) => { await call('/auth/login', 'POST', d); location.reload(); });
}
function screenSetup(st) {
  window.BX_WORKSPACE = st.workspace;
  shell('Set up the owner account', form([['code', 'Setup code (file OWNER-SETUP-CODE.txt on the server)'], ['name', 'Your name'], ['email', 'Email', 'email', 'autocomplete="username"'], ['password', 'Password (10+ characters)', 'password', 'autocomplete="new-password" minlength="10"']], 'Create owner account'),
    'This runs once. The setup code proves you have access to the server; after this, new people join only with your invite links.');
  onSubmit(async (d) => { await call('/auth/setup', 'POST', d); location.hash = '#/home'; location.reload(); });
}
async function screenInvite(token) {
  let info;
  try { info = await call(`/auth/invite/${token}`); } catch (e) { shell('Invite link', `<p>${esc(e.message)}</p><a class="btn" href="/#/home">Go to sign in</a>`); return; }
  shell('Join BloxStash', form([...(info.email ? [] : [['email', 'Email', 'email', 'autocomplete="username"']]), ['name', 'Your name'], ['password', 'Choose a password (10+ characters)', 'password', 'autocomplete="new-password" minlength="10"']], 'Create my account'),
    `You were invited as <b>${esc(info.role)}</b>${info.email ? ` for ${esc(info.email)}` : ''}. The link works once and expires ${new Date(info.expiresAt).toLocaleDateString()}.`);
  onSubmit(async (d) => { await call(`/auth/invite/${token}`, 'POST', { ...d, email: info.email || d.email }); location.hash = '#/home'; location.reload(); });
}
async function screenReset(token) {
  shell('Choose a new password', form([['password', 'New password (10+ characters)', 'password', 'autocomplete="new-password" minlength="10"']], 'Save password'), 'This link was created by the owner and works once.');
  onSubmit(async (d) => { await call(`/auth/reset/${token}`, 'POST', d); location.hash = '#/home'; location.reload(); });
}

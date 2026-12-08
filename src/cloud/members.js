// Settings > Members & Access (online mode, admin and owner). Invite links are single-use and expire; revoking a
// member signs them out everywhere; reset links let the owner help someone back in without an email service.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function call(path, method = 'GET', body) {
  const res = await fetch(path, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-BloxStash': '1' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
export async function mountMembers(root, ui) {
  const me = window.BX_USER;
  if (!root || !me) return;
  if (!['owner', 'admin'].includes(me.role)) { root.innerHTML = `<h3>Members & Access</h3><p>You are signed in as <b>${esc(me.email)}</b> (${esc(me.role)}). Only the owner and admins manage members.</p>`; return; }
  let data, audit = [];
  try { data = await call('/auth/members'); audit = (await call('/auth/audit')).audit; } catch (e) { root.innerHTML = `<p class="bad-t">${esc(e.message)}</p>`; return; }
  const live = data.invites.filter((i) => !i.used_at && !i.revoked_at && i.expires_at > new Date().toISOString());
  root.innerHTML = `<h3>Members & Access</h3>
  <div class="row wrap"><input id="invEmail" type="email" placeholder="friend@example.com (optional)"><select id="invRole"><option value="editor">Editor</option><option value="viewer">Viewer</option>${me.role === 'owner' ? '<option value="admin">Admin</option>' : ''}</select>
    <select id="invDays"><option value="1">1 day</option><option value="7" selected>7 days</option><option value="30">30 days</option></select><button class="btn small" data-m="invite">Create invite link</button></div>
  <div id="invOut"></div>
  <h4>Members</h4><table class="ap-table"><tr><th>Name</th><th>Email</th><th>Role</th><th>Last sign-in</th><th></th></tr>
  ${data.members.map((u) => `<tr><td>${esc(u.name)}</td><td>${esc(u.email)}</td><td>${u.role === 'owner' ? 'Owner' : `<select data-role="${u.id}">${['admin', 'editor', 'viewer'].map((r) => `<option ${u.role === r ? 'selected' : ''} value="${r}">${r}</option>`).join('')}</select>`}</td><td>${u.lastLogin ? new Date(u.lastLogin).toLocaleString() : '—'}</td>
    <td>${u.role === 'owner' ? '' : `<button class="btn tiny ghost" data-m="reset" data-id="${u.id}">Reset link</button> <button class="btn tiny ${u.disabled ? '' : 'danger'}" data-m="${u.disabled ? 'restore' : 'revoke'}" data-id="${u.id}">${u.disabled ? 'Restore access' : 'Revoke access'}</button>`}</td></tr>`).join('')}</table>
  <h4>Open invites</h4>${live.length ? `<ul>${live.map((i) => `<li>${esc(i.email || 'any email')} as ${esc(i.role)}, expires ${new Date(i.expires_at).toLocaleString()} <button class="btn tiny ghost" data-m="cancel" data-id="${i.id}">Cancel</button></li>`).join('')}</ul>` : '<p class="fine">None.</p>'}
  <details><summary>Activity (last ${audit.length})</summary><ul class="fine">${audit.map((a) => `<li>${new Date(a.at).toLocaleString()} · ${esc(a.email || '—')} · ${esc(a.action)} ${esc(a.detail || '')}</li>`).join('')}</ul></details>`;
  root.onclick = async (e) => {
    const b = e.target.closest('[data-m]'); if (!b) return;
    try {
      if (b.dataset.m === 'invite') {
        const r = await call('/auth/invites', 'POST', { email: root.querySelector('#invEmail').value.trim() || undefined, role: root.querySelector('#invRole').value, days: Number(root.querySelector('#invDays').value) });
        root.querySelector('#invOut').innerHTML = `<p class="callout ok">Send this link to your friend (it works once): <input readonly value="${esc(r.link)}" onclick="this.select()" style="width:100%"></p>`;
        return;
      }
      if (b.dataset.m === 'reset') { const r = await call(`/auth/members/${b.dataset.id}/reset`, 'POST'); root.querySelector('#invOut').innerHTML = `<p class="callout ok">Password reset link (works once, 2 days): <input readonly value="${esc(r.link)}" onclick="this.select()" style="width:100%"></p>`; return; }
      if (b.dataset.m === 'revoke' && !confirm('Revoke this member? They are signed out at once and cannot sign in until you restore access.')) return;
      if (b.dataset.m === 'revoke' || b.dataset.m === 'restore') await call(`/auth/members/${b.dataset.id}`, 'PATCH', { disabled: b.dataset.m === 'revoke' });
      if (b.dataset.m === 'cancel') await call(`/auth/invites/${b.dataset.id}`, 'DELETE');
      await mountMembers(root, ui);
    } catch (err) { ui.toast(err.message); }
  };
  root.onchange = async (e) => { const s = e.target.closest('[data-role]'); if (!s) return; try { await call(`/auth/members/${s.dataset.role}`, 'PATCH', { role: s.value }); ui.toast('Role changed'); } catch (err) { ui.toast(err.message); await mountMembers(root, ui); } };
}

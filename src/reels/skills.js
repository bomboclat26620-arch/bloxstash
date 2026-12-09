// Skills page = the real project skills in .claude/skills, through the worker (skill-hub.js + skill-factory.js).
// Remove / install / update are STAGED and applied by Save; Reset to Default Skills restores the three original
// BlockViral skills from the local factory copy (works offline). Find Skills searches GitHub for real repositories.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function api(path, method = 'GET', body) {
  const res = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-BloxStash': '1' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
let S = null;
export function unmountSkills() { S = null; }
export function skillsPage() { return '<div id="skRoot" class="rx"><div class="card">Reading installed skills…</div></div>'; }

export async function mountSkills(root, ui) {
  S = { root, ui, saveState: null, disc: null, repo: '', branch: '', branches: null, busy: null, result: null };
  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'skFindQ') doSearch(); if (e.key === 'Enter' && e.target.id === 'skRepo') inspect(); });
  await load();
}
async function load() {
  try { S.st = await api('/api/skills-hub/status'); } catch (e) { S.root.innerHTML = `<div class="card error-card"><h2>Video worker not reachable</h2><p>${esc(e.message)}</p></div>`; return; }
  draw();
}
const chip = (ok, label) => `<span class="badge ${ok ? 'ok' : 'bad'}">${ok ? '✓' : '✕'} ${label}</span>`;
function draw() {
  if (!S?.st) return;
  const st = S.st, p = st.pending.ops, unsaved = p.length > 0;
  const saveLabel = S.saveState === 'saving' ? 'Saving…' : unsaved ? `Save (${p.length})` : S.saveState === 'saved' ? 'Saved ✓' : 'Save';
  S.root.innerHTML = `
  <div class="card sk-toolbar">
    <div><span class="sk-count">${st.count.discoverable}</span> <span>skill${st.count.discoverable === 1 ? '' : 's'} active</span>
      <span class="fine">${st.count.installed} installed · ${st.count.installed - st.count.enabled} disabled · ${st.count.invalid} invalid${st.productionReady ? '' : ' · <b class="bad-t">video production needs all three factory skills: Reset to restore them</b>'}</span></div>
    <span class="vm-spacer"></span>
    ${unsaved ? '<span class="badge warn">Unsaved changes</span>' : S.saveState === 'failed' ? '<span class="badge bad">Save failed</span>' : S.saveState === 'saved' ? '<span class="badge ok">Saved</span>' : ''}
    <button class="btn small" data-k="find">Find Skills</button>
    <button class="btn small ghost" data-k="importfocus">Import Repository</button>
    <button class="btn small" data-k="save" ${unsaved && S.saveState !== 'saving' ? '' : 'disabled'}>${saveLabel}</button>
    <button class="btn small danger" data-k="reset">Reset to Default Skills</button>
    <button class="btn small ghost" data-k="check">Check for Updates</button>
    <button class="btn small ghost" data-k="refresh">Refresh Skill Detection</button>
  </div>
  ${S.result ? `<div class="card ${S.result.ok ? '' : 'error-card'}">${S.result.html}</div>` : ''}
  ${unsaved ? `<div class="card"><h3>Pending changes (not applied until you press Save)</h3>${p.map((o) => `<div class="sk-row"><span>•</span><div>${o.op === 'remove' ? `Remove <b>${esc(o.name)}</b>${st.factory.skills.includes(o.name) ? ' <span class="fine">(factory skill: the original stays in factory-skills/ and Reset brings it back)</span>' : ''}` : o.op === 'install' ? `Install ${o.paths.length} skill(s) from <b>${esc(o.repo)}</b>${o.branch ? ` (${esc(o.branch)})` : ''}: <span class="fine">${o.paths.map(esc).join(', ')}</span>` : `Update <b>${esc(o.name)}</b>`}</div><button class="btn tiny ghost" data-k="unstage" data-id="${o.id}">Undo</button></div>`).join('')}
    <div class="row"><button class="btn tiny ghost" data-k="discard">Discard all</button></div></div>` : ''}
  <div class="card sk-hub"><h3>Installed skills</h3>
    ${st.skills.map((x) => `<div class="sk-row ${x.pendingRemove ? 'sk-pending' : ''}"><span>${x.claude.available ? '✓' : x.enabled ? '!' : '–'}</span>
      <div><b>${esc(x.name)}</b> <span class="badge ${x.origin === 'factory' ? 'ok' : ''}">${x.origin === 'factory' ? 'Factory built-in' : x.origin === 'github' ? 'GitHub imported' : 'Local'}</span>
        ${x.factoryState === 'modified locally' || x.modified ? '<span class="badge warn">modified locally</span>' : ''} ${x.updateAvailable ? '<span class="badge warn">update available</span>' : ''} ${!x.enabled ? '<span class="badge warn">disabled</span>' : ''} ${x.pendingRemove ? '<span class="badge warn">will be removed on Save</span>' : ''}
        <div class="fine">${esc(x.description.slice(0, 220))}</div>
        <div class="row wrap">${chip(true, 'Installed')}${chip(x.valid, 'Validated')}${chip(x.claude.available, 'Available to Claude')}</div>
        <div class="fine">${x.source ? `${esc(x.source.repo)}${x.source.path ? ' · ' + esc(x.source.path) : ''}` : 'local folder'}${x.version ? ' · version ' + esc(x.version) : ''}${x.updatedAt || x.installedAt ? ' · updated ' + new Date(x.updatedAt || x.installedAt).toLocaleDateString() : ''} · <code>${esc(x.path)}</code></div></div>
      <div class="row wrap"><button class="btn tiny ghost" data-k="open" data-n="${esc(x.name)}" ${x.enabled ? '' : 'disabled'}>Open</button><button class="btn tiny ghost" data-k="details" data-n="${esc(x.name)}">View Details</button>
        <button class="btn tiny ghost" data-k="update" data-n="${esc(x.name)}" ${x.source || x.factory ? '' : 'disabled'}>Update</button>
        <button class="btn tiny danger" data-k="remove" data-n="${esc(x.name)}" ${x.pendingRemove ? 'disabled' : ''}>Remove</button></div></div>`).join('') || '<p>No skills are active. Reset to Default Skills restores the three originals.</p>'}
    <p class="fine">Factory copy of the originals: <code>${esc(st.factory.location)}</code> (version ${esc(st.factory.version || '?')}; ${st.factory.present.map((f) => `${f.name}: ${f.active ? (f.original ? 'active, original' : 'active, edited') : 'not active'}`).join(' · ')}). Claude Code loads the skills in <code>.claude/skills</code> when a session starts: open a new Claude Code session after changes.</p>
  </div>
  <div class="card sk-hub" id="skImport"><h3>Import Repository</h3>
    <div class="row wrap"><input id="skRepo" placeholder="https://github.com/owner/repository (or .../tree/branch/folder)" value="${esc(S.repo)}" style="flex:1;min-width:280px">
      <select id="skBranch">${S.branches ? ['', ...S.branches].map((b) => `<option value="${esc(b)}" ${b === S.branch ? 'selected' : ''}>${b || 'default branch'}</option>`).join('') : `<option value="${esc(S.branch)}">${esc(S.branch || 'default branch')}</option>`}</select>
      <button class="btn small ghost" data-k="branches">Load branches</button><button class="btn small" data-k="inspect">${S.busy === 'inspect' ? 'Reading repository…' : 'Import Repository'}</button></div>
    <p class="fine">Only github.com repositories. Public ones work as they are; private ones through this computer's own git sign-in. Files are only copied, never run.</p>
    ${S.disc ? discHTML(S.disc) : ''}
  </div>`;
}
function discHTML(d) {
  return `<p class="fine"><a href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">${esc(d.repo)}</a> · branch ${esc(d.branch)} · commit ${esc(d.commit.slice(0, 7))} · ${d.skills.length} skill folder(s)${d.note ? ' · ' + esc(d.note) : ''}</p>
    ${d.skills.map((x) => `<div class="sk-row"><input type="checkbox" data-pick="${esc(x.path)}" ${x.valid && !x.conflict ? 'checked' : ''} ${x.valid ? '' : 'disabled'}>
      <div><b>${esc(x.name)}</b> <span class="fine"><code>${esc(x.path)}</code> · ${x.files} files${x.version ? ' · v' + esc(x.version) : ''}${x.update ? ' · installed already: this updates it' : ''}</span><div class="fine">${esc(x.description.slice(0, 220))}</div>
        ${x.valid ? '' : `<div class="bad-t fine">Invalid, will not be installed: ${esc(x.problems.join('; '))}</div>`}
        ${x.conflict ? `<div class="sk-conflict fine">Name conflict with the installed "${esc(x.conflict.with)}" (${esc(x.conflict.source)}). <label><input type="radio" name="c-${esc(x.path)}" value="skip" data-choice="${esc(x.path)}" checked> skip</label> <label><input type="radio" name="c-${esc(x.path)}" value="rename" data-choice="${esc(x.path)}"> install as a renamed copy</label> ${x.conflict.mandatory ? '' : `<label><input type="radio" name="c-${esc(x.path)}" value="replace" data-choice="${esc(x.path)}"> replace (the current one is backed up)</label>`}</div>` : ''}</div>
      <span class="badge ${x.valid ? 'ok' : 'bad'}">${x.valid ? 'valid' : 'invalid'}</span></div>`).join('')}
    ${d.skills.length ? '<div class="row wrap"><button class="btn small" data-k="stageinstall">Install Selected</button><button class="btn small ghost" data-k="stageall">Install all valid</button><span class="fine">Adds them to the pending changes; Save installs them.</span></div>' : ''}`;
}

async function inspect() {
  S.repo = S.root.querySelector('#skRepo').value.trim(); S.branch = S.root.querySelector('#skBranch').value;
  if (!S.repo) return S.ui.toast('Paste a GitHub repository URL');
  S.busy = 'inspect'; S.disc = null; draw();
  try { S.disc = await api('/api/skills-hub/discover', 'POST', { repo: S.repo, branch: S.branch }); } catch (e) { S.result = { ok: false, html: `<b>Import failed:</b> ${esc(e.message)}` }; }
  S.busy = null; draw();
}
async function doSearch(page = 1) {
  const q = document.getElementById('skFindQ')?.value.trim(); const out = document.getElementById('skFindOut');
  if (!q || !out) return;
  out.innerHTML = '<p class="fine">Searching GitHub…</p>';
  try {
    const r = await api(`/api/skills-hub/github/search?q=${encodeURIComponent(q)}&page=${page}`);
    out.innerHTML = `<p class="fine">${r.total.toLocaleString()} repositories on GitHub for "${esc(r.query)}"${r.rate?.remaining != null ? ` · ${r.rate.remaining} of ${r.rate.limit} searches left this minute` : ''}</p>` + (r.items.map((x) => `<div class="sk-row"><span>★</span><div><b>${esc(x.fullName)}</b> <span class="fine">${x.stars} stars · branch ${esc(x.branch)} · updated ${new Date(x.updatedAt).toLocaleDateString()}${x.private ? ' · private' : ' · public'}</span><div class="fine">${esc(x.description || '')}</div></div>
      <div class="row wrap"><a class="btn tiny ghost" href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">Open on GitHub</a><button class="btn tiny" data-gh="${esc(x.url)}">Import Repository</button></div></div>`).join('') || '<p>No repositories found.</p>')
      + `<div class="row">${page > 1 ? `<button class="btn tiny ghost" data-ghpage="${page - 1}">◀ Previous</button>` : ''}<span class="fine">page ${page}</span>${r.items.length === 20 ? `<button class="btn tiny ghost" data-ghpage="${page + 1}">Next ▶</button>` : ''}</div>`;
  } catch (e) { out.innerHTML = `<p class="bad-t">${esc(e.message)}</p>`; }
}
function openFind() {
  S.ui.openModal(`<div class="modal-head"><h2>Find Skills on GitHub</h2><button class="icon-btn" onclick="BV.closeModal()">✕</button></div>
    <div class="row wrap"><input id="skFindQ" placeholder="roblox, remotion, captions, storytelling, three.js…" style="flex:1;min-width:260px"><button class="btn" id="skFindGo">Search</button></div>
    <p class="fine">Real GitHub repository search (public repositories; 10 searches a minute without a GitHub sign-in). "Import Repository" reads the repository here and lists its skills before anything is installed.</p>
    <div id="skFindOut"></div>`, 'wide');
  const m = document.getElementById('modal') || document.body;
  document.getElementById('skFindGo').onclick = () => doSearch();
  document.getElementById('skFindQ').onkeydown = (e) => { if (e.key === 'Enter') doSearch(); };
  m.onclick = (e) => {
    const gh = e.target.closest('[data-gh]'); if (gh) { S.ui.closeModal(); S.repo = gh.dataset.gh; S.branch = ''; S.branches = null; draw(); S.root.querySelector('#skImport')?.scrollIntoView({ behavior: 'smooth' }); return inspect(); }
    const pg = e.target.closest('[data-ghpage]'); if (pg) doSearch(Number(pg.dataset.ghpage));
  };
}
function confirmReset() {
  S.ui.openModal(`<div class="modal-head"><h2>Reset to Default Skills</h2><button class="icon-btn" onclick="BV.closeModal()">✕</button></div>
    <p>This will restore the three original BlockViral skills: <b>captions</b>, <b>roblox-in-this-town</b>, and <b>roblox-reels</b>. Additional installed skills will be removed from the active installation.</p>
    <p class="fine">They are moved to <code>.claude/skills-backup</code> (not deleted) and stay listed in the registry as inactive. The originals come from the local factory copy, so this works without internet.${S.st.pending.ops.length ? ' Your unsaved changes are discarded.' : ''}</p>
    <div class="row"><button class="btn ghost" id="skResetNo">Cancel</button><button class="btn danger" id="skResetYes">Confirm Reset</button></div>`);
  document.getElementById('skResetNo').onclick = () => S.ui.closeModal();
  document.getElementById('skResetYes').onclick = async (ev) => {
    ev.currentTarget.disabled = true; ev.currentTarget.textContent = 'Resetting…';
    try {
      const r = await api('/api/skills-hub/reset', 'POST', { confirm: true });
      S.ui.closeModal(); S.st = r;
      S.result = { ok: r.ok, html: `<h3>${r.ok ? 'Reset complete' : 'Reset finished with problems'}</h3><p>${r.checks.filter((c) => c.active && c.original).length} factory skills restored · ${r.extraActive} additional active skills${r.removed.length ? ` · moved to backup: ${r.removed.map((x) => esc(x.name)).join(', ')}` : ''}</p>
        <div>${r.checks.map((c) => `<div class="row wrap"><b style="min-width:170px">${esc(c.name)}</b>${chip(c.active, 'active')}${chip(c.original, 'original files')}${chip(c.validated, 'validated')}${chip(c.availableToClaude, 'available to Claude')}</div>`).join('')}</div>
        <p class="fine">${r.restored.length ? `Restored from the factory copy: ${r.restored.join(', ')}. ` : ''}${r.kept.length ? `Already original: ${r.kept.join(', ')}. ` : ''}Saved: the configuration is on disk. Open a new Claude Code session to load it.</p>` };
      S.saveState = r.ok ? 'saved' : 'failed'; draw();
    } catch (e) { S.ui.closeModal(); S.result = { ok: false, html: `<b>Reset failed, nothing was changed:</b> ${esc(e.message)}` }; draw(); }
  };
}

async function onClick(e) {
  const b = e.target.closest('[data-k]');
  if (!b || !S) return;
  const k = b.dataset.k, n = b.dataset.n;
  try {
    if (k === 'find') return openFind();
    if (k === 'importfocus') { S.root.querySelector('#skImport')?.scrollIntoView({ behavior: 'smooth' }); return S.root.querySelector('#skRepo')?.focus(); }
    if (k === 'inspect') return inspect();
    if (k === 'branches') { S.repo = S.root.querySelector('#skRepo').value.trim(); const r = await api(`/api/skills-hub/github/branches?repo=${encodeURIComponent(S.repo)}`); S.branches = r.branches; S.ui.toast(`${r.branches.length} branches`); return draw(); }
    if (k === 'reset') return confirmReset();
    if (k === 'refresh') { S.result = null; await load(); return S.ui.toast(`Detection refreshed: ${S.st.count.discoverable} skills available to Claude`); }
    if (k === 'check') { const r = await api('/api/skills-hub/check-updates', 'POST'); S.ui.toast(r.checked.length ? `${r.checked.filter((x) => x.update).length} update(s) available` : 'No imported skills to check'); return load(); }
    if (k === 'open' || k === 'details') {
      const x = S.st.skills.find((s) => s.name === n);
      const d = await api(`/api/skills/${n}/doc`).catch(() => ({ text: '(SKILL.md is not readable: the skill is disabled or invalid)' }));
      return S.ui.openModal(`<div class="modal-head"><h2>${esc(n)}</h2><button class="icon-btn" onclick="BV.closeModal()">✕</button></div>
        ${k === 'details' ? `<dl class="rx-meta"><dt>Description</dt><dd>${esc(x.description)}</dd><dt>Source</dt><dd>${x.factory ? 'Factory built-in (original BlockViral skill)' : x.source ? 'GitHub' : 'local'}${x.source?.repo ? ` · <a href="https://github.com/${esc(x.source.repo)}" target="_blank" rel="noopener noreferrer">${esc(x.source.repo)}</a>` : ''}</dd>
          <dt>Directory</dt><dd><code>${esc(x.path)}</code> · ${x.files} files</dd><dt>Installed</dt><dd>${x.installedAt ? new Date(x.installedAt).toLocaleString() : 'with BlockViral'}</dd><dt>Version</dt><dd>${esc(x.version || x.source?.commit?.slice(0, 7) || '—')}</dd>
          <dt>Status</dt><dd>${chip(true, 'Installed')}${chip(x.valid, 'Validated')}${chip(x.claude.available, 'Available to Claude')}<div class="fine">${esc(x.claude.note)}</div></dd></dl>` : ''}
        <h4>SKILL.md</h4><pre class="vm-log">${esc(d.text)}</pre>`, 'wide');
    }
    if (k === 'remove') {
      const x = S.st.skills.find((s) => s.name === n);
      const jobs = S.st.activeJobs;
      const warn = x.factory ? `\n\n${n} is one of the three production skills: video generation stops until it is back (Reset to Default Skills restores it from the factory copy).` : '';
      if (!confirm(`Remove ${n}? It is added to the pending changes and removed when you press Save (moved to .claude/skills-backup, not deleted).${warn}${jobs.running ? `\n\nA video job is running now (${jobs.active || 'render'}): removing a production skill can stop it.` : ''}`)) return;
      S.st = { ...S.st, pending: await api('/api/skills-hub/stage', 'POST', { op: 'remove', name: n }) }; S.saveState = null; return load();
    }
    if (k === 'update') { S.st = { ...S.st, pending: await api('/api/skills-hub/stage', 'POST', { op: 'update', name: n }) }; S.saveState = null; S.ui.toast(`Update of ${n} added to the pending changes`); return load(); }
    if (k === 'unstage') { await api(`/api/skills-hub/stage/${b.dataset.id}`, 'DELETE'); return load(); }
    if (k === 'discard') { if (!confirm('Discard all unsaved skill changes?')) return; await api('/api/skills-hub/stage', 'DELETE'); return load(); }
    if (k === 'stageinstall' || k === 'stageall') {
      const paths = k === 'stageall' ? S.disc.skills.filter((x) => x.valid).map((x) => x.path) : [...S.root.querySelectorAll('[data-pick]:checked')].map((x) => x.dataset.pick);
      if (!paths.length) throw new Error('Select at least one skill');
      const choices = {}; S.root.querySelectorAll('[data-choice]:checked').forEach((x) => { choices[x.dataset.choice] = x.value; });
      await api('/api/skills-hub/stage', 'POST', { op: 'install', repo: S.disc.repo, branch: S.branch, paths, choices });
      S.saveState = null; S.ui.toast(`${paths.length} skill(s) added to the pending changes: press Save to install`); return load();
    }
    if (k === 'save') {
      S.saveState = 'saving'; draw();
      let r;
      try { r = await api('/api/skills-hub/save', 'POST', {}); }
      catch (err) {
        if (/running/.test(err.message) && confirm(`${err.message}\n\nSave anyway?`)) r = await api('/api/skills-hub/save', 'POST', { force: true });
        else throw err;
      }
      S.st = r; S.saveState = r.saved ? 'saved' : 'failed';
      S.result = { ok: r.saved, html: r.saved ? `<b>Saved.</b> ${r.applied.map((a) => (a.op === 'remove' ? `Removed ${esc(a.name)}` : a.op === 'install' ? `Installed from ${esc(a.repo)}: ${a.results.map((x) => `${x.ok ? '✓' : '✕'} ${esc(x.name || x.path)}${x.error ? ' (' + esc(x.error) + ')' : ''}`).join(', ')}` : `Updated ${esc(a.name)}`)).join(' · ')}<div class="fine">Verified on disk: ${(r.verify || []).map((v) => `${v.ok ? '✓' : '✕'} ${esc(v.what)}`).join(' · ')}. Open a new Claude Code session to load the change.</div>` : `<b>Save failed:</b> ${esc(r.error || 'verification failed')}` };
      return draw();
    }
  } catch (err) { S.saveState = S.saveState === 'saving' ? 'failed' : S.saveState; S.result = { ok: false, html: esc(err.message) }; S.ui.toast(err.message); draw(); }
}
function onChange(e) { if (e.target.id === 'skBranch') S.branch = e.target.value; }

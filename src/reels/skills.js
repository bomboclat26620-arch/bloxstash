// Skills page: the real project skills in .claude/skills, read through the local worker (/api/skills).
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
  S = { root, ui, open: null };
  root.addEventListener('click', onClick);
  await draw();
}

async function draw() {
  if (!S) return;
  let list;
  try { list = await api('/api/skills'); } catch (e) {
    S.root.innerHTML = `<div class="card error-card"><h2>Video worker not reachable</h2><p>${esc(e.message)}</p><pre>npm run worker</pre></div>`;
    return;
  }
  const icon = { 'roblox-reels': '▶', 'roblox-in-this-town': '✎', captions: 'Aa' };
  S.root.innerHTML = `
  <div class="card toolbar"><span class="pill">${list.filter((s) => s.installed).length}/${list.length} installed</span>
    <span class="fine">Project skills in <code>.claude/skills</code>, from github.com/playlikemen/roblox-reels-skill. Claude Code loads them in new sessions in this folder.</span>
    <button class="btn small ghost" data-k="check">Check for updates</button>
    <button class="btn small" data-k="install">Install / repair all</button></div>
  <div class="rx-skill-grid">${list.map((s) => `
    <article class="card rx-skill">
      <div class="rx-skill-head"><div class="rx-icon"><b>${icon[s.name] || '✦'}</b></div>
        <div><h3>${esc(s.title)}</h3><p class="fine"><code>${esc(s.name)}</code>${s.primary ? ' · main engine' : ''}</p></div>
        <span class="badge ${s.status === 'Installed' ? 'ok' : s.status === 'Not Installed' ? 'bad' : 'warn'}">${esc(s.status)}</span></div>
      <p>${esc(s.description)}</p>
      <div class="row wrap">
        <button class="btn tiny" data-k="open" data-n="${s.name}" ${s.installed ? '' : 'disabled'}>Open</button>
        ${s.enabled ? '<span class="badge ok" title="Every BloxStash video uses this skill">Mandatory · always on</span>' : `<button class="btn tiny" data-k="enable" data-n="${s.name}" ${s.installed ? '' : 'disabled'}>Enable (required)</button>`}
        <button class="btn tiny ghost" data-k="update" data-n="${s.name}">Update</button>
        <button class="btn tiny ghost" data-k="details" data-n="${s.name}">View details</button>
      </div>
      ${S.open === s.name ? `<dl class="rx-meta">
        <dt>Skill name</dt><dd>${esc(s.skillName || '—')}</dd>
        <dt>Version</dt><dd>${esc(s.version || '—')} ${s.latest ? `(latest ${esc(s.latest.commit.slice(0, 7))}, checked ${esc(new Date(s.checkedAt).toLocaleString())})` : ''}</dd>
        <dt>Installed at</dt><dd><code>${esc(s.path)}</code> · ${s.files} files</dd>
        <dt>Repository</dt><dd><a href="${esc(s.repository)}" target="_blank" rel="noopener">${esc(s.repository)}</a></dd>
        <dt>Origin</dt><dd>${esc(s.thirdParty)}</dd>
        <dt>License</dt><dd>${esc(s.license)}</dd>
        <dt>Enabled</dt><dd>${s.enabled ? 'yes' : 'no: production is stopped until it is enabled (mandatory skill)'}</dd>
        <dt>Dependencies</dt><dd>${s.name === 'roblox-reels' ? 'Node 20+, ffmpeg, Python 3.10+ with kokoro, faster-whisper, soundfile, numpy, scipy, pillow (see Video Maker → Engine)' : s.name === 'captions' ? 'Python + Pillow + ffmpeg (ProRes 4444 for alpha)' : 'knowledge only (no runtime dependencies)'}</dd>
        <dt>Description</dt><dd class="fine">${esc(s.description_skill || '')}</dd>
      </dl>` : ''}
    </article>`).join('')}</div>`;
}

async function onClick(e) {
  const b = e.target.closest('[data-k]');
  if (!b || !S) return;
  const k = b.dataset.k, n = b.dataset.n;
  try {
    b.disabled = true;
    if (k === 'details') S.open = S.open === n ? null : n;
    else if (k === 'enable' || k === 'disable') { await api(`/api/skills/${n}/${k}`, 'POST'); S.ui.toast(`${n} ${k}d`); }
    else if (k === 'install') { await api('/api/skills/install', 'POST', {}); S.ui.toast('Skills installed from the local source clone'); }
    else if (k === 'check') { const l = await api('/api/skills/check-update', 'POST'); S.ui.toast(`Latest on GitHub: ${l.commit.slice(0, 7)}`); }
    else if (k === 'update') {
      if (!confirm(`Update ${n} from GitHub? A locally modified folder is backed up to .claude/skills-backup first.`)) return;
      await api('/api/skills/install', 'POST', { names: [n], update: true }); S.ui.toast(`${n} updated`);
    } else if (k === 'open') {
      const d = await api(`/api/skills/${n}/doc`);
      S.ui.openModal(`<div class="modal-head"><h2>${esc(n)} · SKILL.md</h2><button class="icon-btn" onclick="BV.closeModal()">✕</button></div><pre class="vm-log">${esc(d.text)}</pre>`, 'wide');
    }
    await draw();
  } catch (err) { S.ui.toast(err.message); }
  finally { if (b.isConnected) b.disabled = false; }
}

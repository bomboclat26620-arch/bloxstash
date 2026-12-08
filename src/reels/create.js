// Create: the front door of the one BloxStash video engine (roblox-reels + roblox-in-this-town + captions,
// rendered with three.js in Remotion by the local worker). Remake, Radar and Feed hand their idea to this page.
// It never renders anything itself: it starts a production in the worker and opens it in Video Maker.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const opt = (list, cur) => list.map((x) => { const [v, l] = Array.isArray(x) ? x : [x, x]; return `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(l)}</option>`; }).join('');
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-BloxStash': '1' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
let C = null;
export const createPage = () => '<div id="crRoot" class="rx"><div class="card">Checking the video engine and its skills…</div></div>';
export function unmountCreate() { C = null; }

export async function mountCreate(root, ui, handoff = {}) {
  // the form is kept in this browser while you type, so leaving the page or a failed request never loses your idea
  let saved = {}; try { saved = JSON.parse(localStorage.getItem('create.form') || '{}') || {}; } catch { saved = {}; }
  C = { root, ui, handoff: handoff.source ? handoff : { ...saved, source: saved.source || '' }, saved: handoff.source ? {} : saved };
  root.addEventListener('click', onClick);
  root.addEventListener('input', keepForm);
  root.addEventListener('change', keepForm);
  try {
    const [eng, lib, ai] = await Promise.all([api('/api/engine/settings'), api('/api/library'), api('/api/ai/providers').catch(() => null)]);
    Object.assign(C, { eng, lib, routes: ai?.routes || null });
  } catch (e) {
    root.innerHTML = `<div class="card error-card"><h2>Video worker not reachable</h2><p>${esc(e.message)}</p><p>Start it in the project folder:</p><pre>npm run worker</pre><p class="fine">Videos are made only by the local Roblox Reels engine; nothing else is used while it is down.</p></div>`;
    return;
  }
  draw();
}

function draw() {
  if (!C) return;
  const { eng, lib, handoff } = C;
  const s = eng.settings, sk = eng.skills, cli = eng.claude;
  const okSkills = sk.ok;
  const routes = C.routes;
  C.root.innerHTML = `
  <div class="card">
    <h2>Create a Roblox story video</h2>
    <p class="fine">Every video is produced by <b>${esc(s.videoEngine)}</b> (${esc(s.renderer)}), story and directing from <b>${esc(s.storySkill)}</b>, captions from <b>${esc(s.captionSkill)}</b>. Roblox Studio: ${esc(s.robloxStudio)}. ${s.minSeconds}-${s.maxSeconds} s, ${s.fps} fps, ${esc(s.aspect)}, style ${esc(s.visualStyle)}.</p>
    <div class="row wrap">${sk.skills.map((x) => `<span class="badge ${x.ok ? 'ok' : 'bad'}" title="${esc(x.path)}">${esc(x.name)} ${x.ok ? 'ready' : '— ' + esc(x.problems.join(', '))}</span>`).join(' ')}
      <span class="badge ${routes?.cli?.ready ? 'ok' : 'warn'}">${routes?.cli?.ready ? 'Claude Code skills ready' : 'Claude Code skills not available'}</span>
      ${(routes?.providers || []).filter((x) => x.saved).map((x) => `<span class="badge ${x.status === 'connected' ? 'ok' : 'warn'}">${esc(x.name)} ${x.status === 'connected' ? 'connected' : 'not tested'}</span>`).join(' ')}</div>
    ${routes && !routes.cli.ready && !(routes.providers || []).some((x) => x.saved) ? `<p class="callout bad"><b>Story writer setup required.</b> ${esc(routes.cli.problem)} Or add a text provider in <a href="#/connect">Connect AI</a>. You can still create the project and write the script yourself.</p>` : ''}
    ${okSkills ? '' : '<p class="callout bad">A required skill is not usable, so no video can be made. Open Skills and press "Install / repair all".</p>'}
  </div>
  <div class="card">
    ${handoff.source && !C.saved.title ? `<p class="callout ok">Idea from ${esc(handoff.source)}: it becomes your premise below.</p>` : ''}
    <label class="field"><span>Story name</span><input id="crTitle" value="${esc(handoff.title || '')}" placeholder="In this town, nobody can lie"></label>
    <label class="field"><span>Your idea / premise (kept, never replaced)</span><textarea id="crPremise" rows="4" placeholder="In this town, every lie turns your hair green…">${esc(handoff.prompt || '')}</textarea></label>
    <div class="field-pair"><label class="field"><span>Format</span><select id="crFormat">${opt([['town', 'Roblox In This Town'], ['world', 'Roblox In This World']], handoff.format || 'town')}</select></label>
      <label class="field"><span>World</span><select id="crWorld">${opt(lib.worlds.map((w) => [w.id, w.name]), handoff.world || lib.worlds[0]?.id)}</select></label></div>
    <div class="field-pair"><label class="field"><span>Main character (from your library)</span><select id="crHero">${opt(lib.characters.map((c) => [c.id, c.name]), handoff.hero || lib.characters.find((c) => c.role === 'hero')?.id || lib.characters[0]?.id)}</select></label>
      <label class="field"><span>Supporting character</span><select id="crFriend">${opt([['', '— none —'], ...lib.characters.map((c) => [c.id, c.name])], handoff.friend ?? (lib.characters.find((c) => c.role === 'friend')?.id || ''))}</select></label></div>
    <div class="field-pair"><label class="field"><span>Length (rule ${s.minSeconds}-${s.maxSeconds} s)</span><select id="crLen">${opt([50, 52, 55, 57, 60].map((n) => [n, n + ' seconds']), handoff.len || s.defaultSeconds)}</select></label>
      <label class="field"><span>Output</span><select id="crPreset">${opt([['1080x1920', '1080 × 1920 · 9:16'], ['1440x2560', '1440 × 2560 · 9:16'], ['720x1280', '720 × 1280 · 9:16']], s.defaultResolution)}</select></label></div>
    <div class="row wrap">
      <button class="btn" data-a="produce" data-w="1" ${okSkills && (routes?.cli?.ready || (routes?.providers || []).some((x) => x.saved)) ? '' : 'disabled'}>Write the story with the skills →</button>
      <button class="btn ghost" data-a="produce" data-w="0" ${okSkills ? '' : 'disabled'}>Create project, I write the script</button>
    </div>
    <p class="fine">Next, in Video Maker: approve the story → voice, word timing, shot plan and still previews → approve the stills → 3D render, captions and QA → Download Center. The story writer runs Claude Code headless with your own Claude Code login; it uses your plan's usage.</p>
  </div>`;
}

function keepForm() {
  if (!C) return;
  const v = (id) => C.root.querySelector('#' + id)?.value || '';
  localStorage.setItem('create.form', JSON.stringify({ title: v('crTitle'), prompt: v('crPremise'), format: v('crFormat'), world: v('crWorld'), hero: v('crHero'), friend: v('crFriend'), len: v('crLen'), preset: v('crPreset'), source: C.handoff.source || '' }));
}
async function onClick(e) {
  const b = e.target.closest('[data-a]');
  if (!b || !C) return;
  const val = (id) => C.root.querySelector('#' + id)?.value || '';
  if (b.dataset.a !== 'produce') return;
  const premise = val('crPremise').trim(), title = val('crTitle').trim() || premise.slice(0, 60);
  if (!premise && !title) return C.ui.toast('Write your idea first');
  b.disabled = true;
  try {
    const r = await api('/api/engine/produce', { method: 'POST', body: { title, premise, format: val('crFormat'), worldId: val('crWorld'), castIds: [val('crHero'), val('crFriend')].filter(Boolean), targetSeconds: Number(val('crLen')), preset: val('crPreset'), source: C.handoff.source || 'create', writeStory: b.dataset.w === '1' } });
    localStorage.setItem('vm.project', r.project.id);
    localStorage.removeItem('create.form'); // the idea now lives in the saved project
    localStorage.setItem('vm.tab', 'story');
    C.ui.toast(r.writer?.state === 'running' ? 'Project saved: the story writer is working…' : r.writer?.state === 'failed' ? 'Project saved. The story writer needs setup (details in the Story tab); your idea is kept.' : r.writerError ? `Project saved, story writer not started: ${r.writerError}` : 'Project saved: write the script, then approve it');
    C.ui.go('#/reels');
  } catch (err) { C.ui.toast(err.message); b.disabled = false; }
}

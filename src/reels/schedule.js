// Schedule: content calendar. Default view = 30 consecutive days (Previous 30 / Today / Next 30); also Month, Week,
// Day and Agenda. Shows the calendar's own entries (worker: /api/schedule) and Auto Post posts (live, they publish
// for real). Every date is computed in the chosen IANA time zone (default Asia/Jakarta) from the saved UTC instant,
// so nothing shifts to another day. Day arithmetic uses UTC calendar dates (no DST or month-length mistakes).
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function api(path, method = 'GET', body) {
  const res = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-BloxStash': '1' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
const VIEWS = [['30', '30 Days'], ['month', 'Month'], ['week', 'Week'], ['day', 'Day'], ['agenda', 'Agenda']];
const AP_PL = { instagram: 'Instagram Reels', tiktok: 'TikTok', youtube: 'YouTube Shorts' };
const TZS = ['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura', 'Asia/Singapore', 'Asia/Tokyo', 'Europe/London', 'Europe/Amsterdam', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'UTC'];

// ---- pure date helpers (exported for tests)
export const ymd = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.toISOString().slice(0, 10); };
export const addDays = (key, n) => { const [y, m, d] = key.split('-').map(Number); return ymd(y, m, d + n); };
export const weekday = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
export function zoned(iso, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
export const todayIn = (tz) => zoned(new Date().toISOString(), tz).day;
/** the days a view shows: 30 consecutive days from `start`; month grid (Monday first); week from Monday; one day */
export function viewDays(view, anchor) {
  if (view === '30') return Array.from({ length: 30 }, (_, i) => addDays(anchor, i));
  if (view === 'week') { const back = (weekday(anchor) + 6) % 7; const mon = addDays(anchor, -back); return Array.from({ length: 7 }, (_, i) => addDays(mon, i)); }
  if (view === 'day') return [anchor];
  if (view === 'month') { const [y, m] = anchor.split('-').map(Number); const first = ymd(y, m, 1); const back = (weekday(first) + 6) % 7; const start = addDays(first, -back); const last = ymd(y, m + 1, 0); const span = Math.ceil((back + Number(last.slice(8))) / 7) * 7; return Array.from({ length: span }, (_, i) => addDays(start, i)); }
  return [];
}
const label = (key, opts) => new Date(key + 'T12:00:00Z').toLocaleDateString(undefined, { timeZone: 'UTC', ...opts });

let S = null;
export const schedulePage2 = () => '<div id="scRoot" class="rx sc"><div class="card">Loading the calendar…</div></div>';
export function unmountSchedule() { if (S?.timer) clearInterval(S.timer); S = null; }

export async function mountSchedule(root, ui) {
  S = { root, ui, view: '30', showCancelled: false };
  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  // one-time move of the old browser-only reminders into the worker (they are kept in the browser until imported)
  try {
    const old = JSON.parse(localStorage.getItem('bvt.schedules') || localStorage.getItem('schedules') || '[]');
    if (Array.isArray(old) && old.length && !localStorage.getItem('sched.imported')) { const r = await api('/api/schedule/import-legacy', 'POST', { items: old }); localStorage.setItem('sched.imported', '1'); if (r.imported) ui.toast(`Moved ${r.imported} old reminder(s) into the calendar`); }
  } catch { /* nothing to import */ }
  await load();
  S.anchor = S.anchor || todayIn(S.tz);
  draw();
  S.timer = setInterval(async () => { if (!S || document.hidden || document.querySelector('#modal.open')) return; await load(); draw(); }, 30000); // status changes (posted / failed) appear without a reload
}
async function load() {
  const [c, ap] = await Promise.all([api('/api/schedule'), api('/api/auto-post/posts').catch(() => [])]);
  if (!S) return;
  S.data = c; S.tz = S.tz || c.settings.timeZone || 'Asia/Jakarta';
  const own = c.entries.map((e) => ({ src: 'cal', id: e.id, title: e.title, at: e.at, tz: e.timeZone, platform: c.platforms[e.platform] || e.platform, platformKey: e.platform, status: e.status, caption: e.caption, thumb: e.thumb || thumbOf(e), projectId: e.projectId, ref: e.ref, history: e.history }));
  const posts = (Array.isArray(ap) ? ap : []).flatMap((p) => {
    const pub = Object.values(p.platforms || {}).map((x) => x.publishedAt).filter(Boolean)[0];
    const when = p.scheduledAt || pub;
    if (!when) return [];
    const pls = Object.entries(p.platforms || {}).filter(([, x]) => x.enabled);
    const failed = pls.some(([, x]) => /fail|error/.test(x.status)), done = pls.length && pls.every(([, x]) => /published|posted|scheduled-on-platform/.test(x.status));
    return [{ src: 'ap', id: p.id, title: p.title, at: when, tz: 'Asia/Jakarta', platform: pls.map(([k]) => AP_PL[k] || k).join(', ') || 'no platform', status: p.state === 'cancelled' ? 'cancelled' : failed ? 'failed' : done && pub ? 'posted' : p.state === 'scheduled' ? 'scheduled' : p.state === 'draft' ? 'draft' : p.state, caption: Object.values(p.platforms || {}).map((x) => x.meta?.caption || x.meta?.description || x.meta?.title).find(Boolean) || '', thumb: p.thumbnail, projectId: p.projectId, raw: p }];
  });
  S.events = [...own, ...posts].sort((a, b) => a.at.localeCompare(b.at));
}
const thumbOf = (e) => (S.videos || []).find((v) => v.ref === e.ref)?.thumb || null;
const visible = () => S.events.filter((e) => S.showCancelled || e.status !== 'cancelled');
const byDay = () => { const m = new Map(); for (const e of visible()) { const k = zoned(e.at, S.tz).day; if (!m.has(k)) m.set(k, []); m.get(k).push(e); } return m; };

function draw() {
  if (!S) return;
  const days = viewDays(S.view, S.anchor), today = todayIn(S.tz), map = byDay();
  const range = S.view === 'day' ? label(days[0], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) : S.view === 'month' ? label(S.anchor, { month: 'long', year: 'numeric' }) : S.view === 'agenda' ? 'Upcoming and recent' : `${label(days[0], { month: 'long', day: 'numeric' })} – ${label(days[days.length - 1], { month: 'long', day: 'numeric', year: days[0].slice(0, 4) !== days[days.length - 1].slice(0, 4) ? 'numeric' : undefined })}`;
  const step = { '30': 'Previous 30 Days|Next 30 Days', month: 'Previous month|Next month', week: 'Previous week|Next week', day: 'Previous day|Next day', agenda: '|' }[S.view].split('|');
  const count = visible().filter((e) => e.status === 'scheduled').length;
  S.root.innerHTML = `
  <div class="card sc-bar">
    <div class="seg">${VIEWS.map(([v, l]) => `<button class="${S.view === v ? 'active' : ''}" data-a="view" data-v="${v}">${l}</button>`).join('')}</div>
    ${S.view !== 'agenda' ? `<button class="btn small ghost" data-a="prev">◀ ${step[0]}</button><button class="btn small ghost" data-a="today">Today</button><button class="btn small ghost" data-a="next">${step[1]} ▶</button>` : ''}
    <span class="sc-range">${esc(range)}</span>
    <span class="pill">${count} scheduled</span>
    <label class="field" style="margin:0 0 0 auto;min-width:170px"><span>Time zone</span><select data-a="tz">${[...new Set([S.tz, Intl.DateTimeFormat().resolvedOptions().timeZone, ...TZS])].map((t) => `<option ${t === S.tz ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
    <label class="chk"><input type="checkbox" data-a="cancelled" ${S.showCancelled ? 'checked' : ''}> Show cancelled</label>
    <button class="btn" data-a="new">+ Schedule Video</button>
  </div>
  <div class="sc-legend"><span><i style="background:var(--purple)"></i>Scheduled</span><span><i style="background:#22c55e"></i>Posted</span><span><i style="background:#ef4444"></i>Failed</span><span><i style="background:#6b7280"></i>Draft</span><span class="fine">Times shown in ${esc(S.tz)}. Calendar entries plan and track; Auto Post entries publish for real.</span></div>
  ${S.view === 'agenda' ? agenda() : S.view === 'day' ? dayView(days[0], map, today) : `
    ${S.view === 'month' || S.view === 'week' ? `<div class="sc-month">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<div class="sc-wd">${d}</div>`).join('')}</div>` : ''}
    <div class="${S.view === '30' ? 'sc-grid' : S.view === 'week' ? 'sc-week' : 'sc-month'}">${days.map((k) => dayCell(k, map.get(k) || [], today)).join('')}</div>`}`;
}
function dayCell(k, list, today) {
  const out = S.view === 'month' && k.slice(0, 7) !== S.anchor.slice(0, 7);
  return `<div class="sc-day ${k === today ? 'today' : ''} ${k < today ? 'past' : ''} ${out ? 'out' : ''}" data-a="day" data-day="${k}">
    <div class="sc-dh"><span>${label(k, { weekday: 'short' })}${S.view === '30' ? ' · ' + label(k, { month: 'short' }) : ''}</span>${k === today ? '<span class="sc-today">TODAY</span>' : ''}<b>${Number(k.slice(8))}</b></div>
    ${list.map(evHTML).join('')}</div>`;
}
function evHTML(e) {
  return `<div class="sc-ev st-${esc(e.status)}" data-a="ev" data-src="${e.src}" data-id="${esc(e.id)}">
    ${e.thumb ? `<img src="${esc(e.thumb)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'sc-noimg',textContent:'no thumbnail'}))">` : '<div class="sc-noimg">no thumbnail</div>'}
    <div><b>${zoned(e.at, S.tz).time}</b> <span class="sc-st st-${esc(e.status)}">${esc(e.status)}</span><span>${esc(e.title)}</span><small>${esc(e.platform)}${e.src === 'ap' ? ' · Auto Post' : ''}</small></div></div>`;
}
function dayView(k, map, today) {
  const list = map.get(k) || [];
  return `<div class="card"><h3>${label(k, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })} ${k === today ? '<span class="badge ok">Today</span>' : ''}</h3>
    <div class="sc-dayview">${list.map(evHTML).join('') || '<p class="fine">Nothing scheduled on this day.</p>'}</div>
    <button class="btn small" data-a="new" data-day="${k}">+ Schedule on this day</button></div>`;
}
function agenda() {
  const list = visible().filter((e) => Date.parse(e.at) > Date.now() - 7 * 864e5);
  if (!list.length) return '<div class="card"><p>No scheduled videos from the last 7 days onward.</p></div>';
  let cur = '';
  return `<div class="card sc-agenda">${list.map((e) => { const d = zoned(e.at, S.tz).day; const head = d !== cur ? `<div class="sc-ag-day">${label(d, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</div>` : ''; cur = d; return head + evHTML(e); }).join('')}</div>`;
}

// ------------------------------------------------------------------ modals
async function videos() { if (!S.videos) S.videos = (await api('/api/schedule/videos')).items; return S.videos; }
async function openForm(e = null, day = null) {
  const vids = await videos();
  const tz = e?.tz || S.tz;
  const local = e ? zonedLocal(e.at, tz) : `${day || addDays(todayIn(tz), 1)}T19:00`;
  S.ui.openModal(`<div class="modal-head"><h2>${e ? 'Edit scheduled video' : 'Schedule a video'}</h2><button class="icon-btn" onclick="BV.closeModal()">✕</button></div>
    <div class="sc-form">
      ${e ? `<p><b>${esc(e.title)}</b></p>` : `<label class="field"><span>Video or project</span><select id="scRef">${vids.map((v) => `<option value="${esc(v.ref)}">${esc(v.title)} · ${v.kind === 'video' ? `final v${v.version}${v.seconds ? ', ' + Math.round(v.seconds) + ' s' : ''}` : 'project (no final video yet)'}</option>`).join('') || '<option value="">No videos or projects yet</option>'}</select></label>`}
      <label class="field"><span>Platform</span><select id="scPl">${Object.entries(S.data.platforms).map(([k, l]) => `<option value="${k}" ${e?.platformKey === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <div class="field-pair"><label class="field"><span>Date</span><input id="scDate" type="date" value="${local.slice(0, 10)}"></label><label class="field"><span>Time</span><input id="scTime" type="time" value="${local.slice(11, 16)}"></label></div>
      <label class="field"><span>Time zone</span><select id="scTz">${[...new Set([tz, ...TZS])].map((t) => `<option ${t === tz ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
      <label class="field"><span>Caption / description</span><textarea id="scCap" rows="3">${esc(e?.caption || '')}</textarea></label>
      <label class="field"><span>Status</span><select id="scSt">${S.data.statuses.filter((s) => s !== 'cancelled' || e).map((s) => `<option ${(e?.status || 'scheduled') === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
      <p class="fine">A calendar entry plans the post and tracks its status; it does not publish by itself. To publish automatically, use Auto Post.</p>
      <div class="row"><button class="btn" id="scSave">${e ? 'Save changes' : 'Save'}</button><button class="btn ghost" onclick="BV.closeModal()">Cancel</button></div>
    </div>`);
  document.getElementById('scSave').onclick = async (ev) => {
    const btn = ev.currentTarget; if (btn.disabled) return; btn.disabled = true;
    const body = { platform: val('scPl'), local: `${val('scDate')}T${val('scTime')}`, timeZone: val('scTz'), caption: val('scCap'), status: val('scSt') };
    try {
      if (e) await api(`/api/schedule/${e.id}`, 'PATCH', body);
      else { if (!val('scRef')) throw new Error('Pick a video or project'); const r = await api('/api/schedule', 'POST', { ...body, ref: val('scRef') }); if (r.duplicate) S.ui.toast('That video is already scheduled on this platform at this time'); }
      S.ui.closeModal(); await load(); S.anchor = S.view === '30' && !e ? S.anchor : S.anchor; draw();
      S.ui.toast(`${e ? 'Updated' : 'Scheduled'}: ${body.local.replace('T', ' ')} ${body.timeZone}`);
    } catch (err) { btn.disabled = false; S.ui.toast(err.message); }
  };
}
const val = (id) => document.getElementById(id)?.value?.trim() || '';
const zonedLocal = (iso, tz) => { const z = zoned(iso, tz); return `${z.day}T${z.time}`; };

function openEvent(e) {
  const z = zoned(e.at, S.tz);
  const proj = e.projectId ? `<button class="btn small ghost" data-x="open">Open project in Video Maker</button>` : '';
  S.ui.openModal(`<div class="modal-head"><div><h2>${esc(e.title)}</h2><p class="fine">${e.src === 'ap' ? 'Auto Post (publishes for real)' : 'Calendar entry (plans and tracks)'}</p></div><button class="icon-btn" onclick="BV.closeModal()">✕</button></div>
    <div class="sc-detail">${e.thumb ? `<img src="${esc(e.thumb)}" alt="">` : '<div class="callout">This video has no thumbnail yet.</div>'}
    <table class="rx-table"><tr><td>Platform</td><td>${esc(e.platform)}</td></tr><tr><td>Date</td><td>${label(z.day, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</td></tr><tr><td>Time</td><td><b>${z.time}</b> ${esc(S.tz)}${e.tz !== S.tz ? ` (entered as ${zoned(e.at, e.tz).time} ${esc(e.tz)})` : ''}</td></tr>
      <tr><td>Saved instant (UTC)</td><td class="fine">${esc(e.at)}</td></tr><tr><td>Status</td><td><span class="sc-st st-${esc(e.status)}">${esc(e.status)}</span></td></tr>${e.projectId ? `<tr><td>Project</td><td>${esc(e.projectId)}</td></tr>` : ''}${e.caption ? `<tr><td>Caption</td><td>${esc(e.caption)}</td></tr>` : ''}</table>
    <div class="row wrap">${e.src === 'cal' ? `<button class="btn small" data-x="edit">Edit / reschedule</button>${e.status !== 'posted' ? '<button class="btn small ghost" data-x="posted">Mark as posted</button>' : ''}${e.status !== 'failed' ? '<button class="btn small ghost" data-x="failed">Mark as failed</button>' : ''}${e.status !== 'cancelled' ? '<button class="btn small danger" data-x="cancel">Cancel scheduled post</button>' : '<button class="btn small ghost" data-x="restore">Restore</button><button class="btn small danger" data-x="delete">Delete</button>'}`
      : `<button class="btn small" data-x="apedit">Open in Auto Post</button>${e.status === 'scheduled' ? '<button class="btn small ghost" data-x="apresched">Reschedule</button><button class="btn small danger" data-x="apcancel">Cancel scheduled post</button>' : ''}`}${proj}</div></div>`);
  document.querySelector('.sc-detail').onclick = async (ev) => {
    const x = ev.target.dataset.x; if (!x) return;
    try {
      if (x === 'edit') return openForm(e);
      if (x === 'open') { S.ui.closeModal(); localStorage.setItem('vm.project', e.projectId); return S.ui.go('#/reels'); }
      if (['posted', 'failed', 'cancel', 'restore'].includes(x)) await api(`/api/schedule/${e.id}`, 'PATCH', { status: { posted: 'posted', failed: 'failed', cancel: 'cancelled', restore: 'scheduled' }[x] });
      if (x === 'delete') { if (!confirm('Delete this calendar entry? (It never published anything.)')) return; await api(`/api/schedule/${e.id}`, 'DELETE'); }
      if (x === 'apedit') { S.ui.closeModal(); localStorage.setItem('ap.edit', e.id); return S.ui.go('#/autopost'); }
      if (x === 'apcancel') { if (!confirm('Cancel this Auto Post scheduled post?')) return; await api(`/api/auto-post/posts/${e.id}/cancel`, 'POST'); }
      if (x === 'apresched') {
        const cur = zoned(e.at, 'Asia/Jakarta'); const nv = prompt('New date and time in Asia/Jakarta (YYYY-MM-DD HH:MM). Auto Post will publish at this time.', `${cur.day} ${cur.time}`);
        if (!nv) return; if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(nv.trim())) throw new Error('Use the form 2026-12-24 19:00');
        if (!confirm(`Publish "${e.title}" at ${nv} Asia/Jakarta on ${e.platform}?`)) return;
        await api(`/api/auto-post/posts/${e.id}/schedule`, 'POST', { confirm: true, local: nv.trim().replace(' ', 'T') });
      }
      S.ui.closeModal(); await load(); draw(); S.ui.toast('Calendar updated');
    } catch (err) { S.ui.toast(err.message); }
  };
}

async function onClick(ev) {
  if (!S) return;
  const b = ev.target.closest('[data-a]'); if (!b) return;
  const a = b.dataset.a;
  try {
    if (a === 'view') { S.view = b.dataset.v; return draw(); }
    if (a === 'today') { S.anchor = todayIn(S.tz); return draw(); }
    if (a === 'prev' || a === 'next') {
      const k = a === 'next' ? 1 : -1;
      if (S.view === '30') S.anchor = addDays(S.anchor, 30 * k);
      else if (S.view === 'week') S.anchor = addDays(S.anchor, 7 * k);
      else if (S.view === 'day') S.anchor = addDays(S.anchor, k);
      else if (S.view === 'month') { const [y, m] = S.anchor.split('-').map(Number); S.anchor = ymd(y, m + k, 1); }
      return draw();
    }
    if (a === 'new') { ev.stopPropagation(); return openForm(null, b.dataset.day); }
    if (a === 'ev') { ev.stopPropagation(); const e = S.events.find((x) => x.id === b.dataset.id && x.src === b.dataset.src); if (e) await videos(); return e && openEvent(e); }
    if (a === 'day') { S.view = 'day'; S.anchor = b.dataset.day; return draw(); }
  } catch (err) { S.ui.toast(err.message); }
}
async function onChange(ev) {
  if (!S) return;
  const a = ev.target.dataset.a;
  if (a === 'tz') { S.tz = ev.target.value; S.anchor = todayIn(S.tz); await api('/api/schedule/settings', 'PUT', { timeZone: S.tz }).catch(() => {}); draw(); }
  if (a === 'cancelled') { S.showCancelled = ev.target.checked; draw(); }
}

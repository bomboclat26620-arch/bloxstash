// Radar: real viral-video research (YouTube Data API through the local worker; key never in the browser).
// Every number shows where it comes from: provided by YouTube, calculated by BlockViral, or BlockViral-observed
// (snapshots). No history is drawn from a lifetime total; with fewer than two observations the graph says so.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-BloxStash': '1' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || res.statusText); e.status = res.status; throw e; }
  return data;
}
const n = (v) => (v === null || v === undefined ? '—' : v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e4 ? (v / 1e3).toFixed(1) + 'K' : Number(v).toLocaleString('en-US'));
const dt = (s) => (s ? new Date(s).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—');
const dtt = (s) => (s ? new Date(s).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const dur = (s) => (s == null ? '' : s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
const RANGES = [['24h', 'Last 24 hours'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days'], ['6m', 'Last 6 months'], ['1y', 'Last year'], ['all', 'All Time'], ['custom', 'Custom range']];
const TOPICS = ['roblox story', 'roblox in this town', 'roblox rich vs poor', 'roblox horror story', 'roblox funny story', 'roblox school story', 'roblox brookhaven story', 'roblox love story'];
const GRAPH_RANGES = [['1', '24h'], ['7', '7d'], ['30', '30d'], ['90', '90d'], ['182', '6m'], ['365', '1y'], ['0', 'All']];
const COLORS = ['#a78bfa', '#38bdf8', '#f59e0b', '#34d399', '#f472b6'];

let R = null;
export const radarPage2 = () => '<div id="rdRoot" class="rx rd"><div class="card">Loading Radar…</div></div>';
export function unmountRadar() { R = null; }

export async function mountRadar(root, ui) {
  R = { root, ui, items: [], page: null, pages: [''], idx: 0, sel: null, detail: null, graph: { days: '0', metric: 'views' }, cmp: [], cmpData: [], busy: false, err: null };
  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'rdQ') { R.pages = ['']; R.idx = 0; runSearch(); } });
  try { R.status = await api('/api/radar/status'); } catch (e) { root.innerHTML = `<div class="card error-card"><h2>Radar unavailable</h2><p>${esc(e.message)}</p></div>`; return; }
  const st = R.status.state || {};
  R.f = { q: '', range: '30d', sort: 'views', from: '', to: '', duration: 'any', ...(st.filters || {}) };
  R.cmp = st.compare || [];
  R.selId = st.selected || null;
  draw();
  if (R.status.configured) await runSearch(true);
}

function draw() {
  if (!R) return;
  const S = R.status, f = R.f;
  if (!S.configured) {
    R.root.innerHTML = `<div class="card"><h2>Radar needs your YouTube Data API key</h2>
      <p>Radar now shows <b>real</b> videos: real thumbnails, publication dates, views, likes, comments and channels from YouTube, and growth that BlockViral measures itself over time. The old Radar cards were generated samples with made-up numbers and are no longer shown as data.</p>
      <ol class="steps"><li>Open Google Cloud Console (free, no billing needed) and create a project.</li><li>Enable <b>YouTube Data API v3</b>.</li><li>Credentials → Create credentials → API key.</li><li>Paste it in <b>Connect AI → YouTube Data API (Radar)</b>, Save, then Test Connection.</li></ol>
      <p class="fine">Free quota: 10,000 units a day (one search page = 100 units). The key stays encrypted on this PC's worker and is never sent to the browser.</p>
      <div class="row"><button class="btn" data-a="connect">Open Connect AI</button><a class="btn ghost" href="https://console.cloud.google.com/apis/library/youtube.googleapis.com" target="_blank" rel="noopener noreferrer">Open Google Cloud</a></div></div>`;
    return;
  }
  const p = R.page;
  R.root.innerHTML = `
  <div class="card rd-top">
    <div class="rd-search"><input id="rdQ" placeholder="Search YouTube (default: ${esc(S.settings.defaultQuery)})" value="${esc(f.q)}"><button class="btn" data-a="search">Search</button></div>
    <div class="row wrap rd-filters">
      <label class="field"><span>Published</span><select data-f="range">${RANGES.map(([v, l]) => `<option value="${v}" ${f.range === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      ${f.range === 'custom' ? `<label class="field"><span>From</span><input type="date" data-f="from" value="${esc(f.from)}"></label><label class="field"><span>To</span><input type="date" data-f="to" value="${esc(f.to)}"></label>` : ''}
      <label class="field"><span>Sort</span><select data-f="sort">${Object.entries(S.sorts).map(([v, l]) => `<option value="${v}" ${f.sort === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <label class="field"><span>Length</span><select data-f="duration">${[['any', 'Any length'], ['short', 'Under 4 min (Shorts)'], ['medium', '4-20 min'], ['long', 'Over 20 min']].map(([v, l]) => `<option value="${v}" ${f.duration === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field"><span>Platform</span><select disabled title="TikTok and Instagram offer no public search API"><option>YouTube (videos + Shorts)</option></select></label>
    </div>
    <div class="rd-topics">${TOPICS.map((t) => `<button class="chip ${f.q === t ? 'on' : ''}" data-a="topic" data-q="${esc(t)}">${esc(t)}</button>`).join('')}</div>
    <p class="fine">${p ? esc(p.coverage) : ''} ${p?.sortNote ? '· ' + esc(p.sortNote) : ''} · API quota today: ${S.quota.used.toLocaleString()} / ${S.quota.limit.toLocaleString()} units${p?.cached ? ` · page from cache (${dtt(p.cached)})` : ''}</p>
  </div>
  ${R.err ? `<div class="card error-card"><b>Radar request failed.</b> <span>${esc(R.err)}</span><p class="fine">Nothing was invented: no results are shown for this request.</p></div>` : ''}
  <div class="rd-layout">
    <div class="rd-main">
      <div class="rd-pager card">${pager()}</div>
      <div class="rd-grid">${R.busy && !R.items.length ? '<div class="card">Searching YouTube…</div>' : R.items.map(card).join('') || (p ? '<div class="card">No videos match these filters.</div>' : '')}</div>
      <div class="rd-pager card">${pager()}</div>
    </div>
    <aside class="rd-side">${detailHTML()}</aside>
  </div>
  ${R.cmp.length ? compareHTML() : ''}`;
}
function pager() {
  const p = R.page;
  const total = p?.page?.totalResults;
  return `<button class="btn small ghost" data-a="prev" ${R.idx > 0 && !R.busy ? '' : 'disabled'}>◀ Previous</button>
    <span class="pill">Page ${R.idx + 1}</span>
    <span class="fine">${R.busy ? 'Loading…' : p ? `${R.items.length} videos on this page${total != null ? ` · about ${Number(total).toLocaleString()} results (YouTube estimate)` : ''}` : ''}</span>
    <button class="btn small ghost" data-a="next" ${p?.page?.next && !R.busy ? '' : 'disabled'}>Next ▶</button>`;
}
function card(v) {
  const on = v.id === R.selId, cmp = R.cmp.includes(v.id);
  return `<article class="rd-card ${on ? 'on' : ''}" data-a="select" data-id="${v.id}">
    <div class="rd-thumb"><img src="${v.thumb}" alt="" loading="lazy"><span class="rd-dur">${dur(v.durationS)}</span>${v.score.value != null ? `<span class="rd-score" title="BlockViral viral score (calculated)">${v.score.value}</span>` : ''}</div>
    <div class="rd-body"><h4 title="${esc(v.title)}">${esc(v.title)}</h4>
      <p class="fine">${esc(v.channel)} · ${dt(v.publishedAt)}</p>
      <p class="rd-stats"><span>▶ ${n(v.metrics.views.value)}</span><span>♥ ${n(v.metrics.likes.value)}</span><span>💬 ${n(v.metrics.comments.value)}</span><span title="views per day since publication (calculated)">${n(v.metrics.viewsPerDay.value)}/day</span></p>
      <div class="row rd-card-actions"><label class="chk" data-stop="1"><input type="checkbox" data-a="cmp" data-id="${v.id}" ${cmp ? 'checked' : ''}> Compare</label><button class="icon-btn ${v.favorite ? 'fav' : ''}" data-a="fav" data-id="${v.id}" title="Favorite">★</button></div>
    </div></article>`;
}

// ------------------------------------------------------------------ details + graph
const ORIGIN = (o) => `<span class="rd-origin">${esc(o)}</span>`;
function detailHTML() {
  const d = R.detail;
  if (!d) return `<div class="card"><h3>Select a video</h3><p class="fine">Click a thumbnail to see its details, analytics and growth graph.</p></div>`;
  const m = d.metrics, sc = d.score, ob = d.observed;
  const parts = R.status.method.components;
  return `<div class="card rd-detail">
    <img class="rd-big" src="${d.thumb}" alt="">
    <h3>${esc(d.title)}</h3>
    <p class="fine">${esc(d.channel)} · published ${dt(d.publishedAt)} · ${dur(d.durationS)} · YouTube</p>
    <div class="row wrap"><button class="btn small" data-a="send" data-id="${d.id}">Send to Video Maker</button><a class="btn small ghost" href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">Open original</a>
      <button class="btn small ghost" data-a="save" data-id="${d.id}">${d.saved ? 'Saved ✓' : 'Save'}</button><button class="btn small ghost ${d.favorite ? 'fav' : ''}" data-a="fav" data-id="${d.id}">${d.favorite ? '★ Favorite' : '☆ Favorite'}</button>
      <button class="btn small ghost" data-a="refresh" data-id="${d.id}">Observe now</button></div>
    <p class="fine"><a href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">${esc(d.url)}</a></p>
    <table class="rx-table rd-metrics">
      ${[['Total views', n(m.views.value), m.views.origin], ['Likes', n(m.likes.value), m.likes.origin], ['Comments', n(m.comments.value), m.comments.origin], ['Shares', '—', m.shares.origin], ['Channel subscribers', n(m.subscribers.value), m.subscribers.origin],
        ['Age', m.ageDays.value == null ? '—' : `${m.ageDays.value} days`, m.ageDays.origin], ['Average views per day', n(m.viewsPerDay.value), m.viewsPerDay.origin], ['Engagement rate', m.engagementRate.value == null ? '—' : m.engagementRate.value + ' %', m.engagementRate.origin], ['Like-to-view ratio', m.likeRatio.value == null ? '—' : m.likeRatio.value + ' %', m.likeRatio.origin]]
        .map(([l, v, o]) => `<tr><td>${l}</td><td><b>${v}</b></td><td>${ORIGIN(o)}</td></tr>`).join('')}
    </table>
    <div class="rd-scorebox"><div class="rd-scorebig">${sc.value ?? '—'}</div><div><b>BlockViral viral score</b> ${ORIGIN('calculated by BlockViral')}
      <ul class="rd-parts">${parts.map((c) => `<li>${sc.used.includes(c.key) ? `<b>${c.key}</b> ${sc.components[c.key]} / ${c.max}` : `<s>${c.key}</s> skipped (no data)`}</li>`).join('')}</ul>
      <details><summary class="fine">How the score is calculated</summary><ul class="fine">${parts.map((c) => `<li><b>${c.key}</b> (max ${c.max}): ${esc(c.text)}</li>`).join('')}</ul><p class="fine">${esc(R.status.method.rule)}</p></details></div></div>
    <h4>Performance over time</h4>
    <div class="row wrap rd-graph-ctl">${GRAPH_RANGES.map(([v, l]) => `<button class="chip ${R.graph.days === v ? 'on' : ''}" data-a="gdays" data-v="${v}">${l}</button>`).join('')}
      <select data-g="metric">${[['views', 'Total views'], ['perDay', 'Views per day between observations'], ['weekly', 'Weekly view growth'], ['monthly', 'Monthly view growth'], ['engagement', 'Engagement rate']].map(([v, l]) => `<option value="${v}" ${R.graph.metric === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div id="rdGraph" class="rd-graph">${graphSVG([d], R.graph)}</div>
    <p class="fine">${ORIGIN('BlockViral-observed')} ${esc(ob.note)} ${ob.count} observation${ob.count === 1 ? '' : 's'}, latest ${dtt(ob.latest)}. YouTube does not publish the day-by-day view history of other people's videos; this graph uses only real BlockViral observations.</p>
    ${ob.growth ? `<div class="rd-growth"><div><span>Observed growth</span><b>+${n(ob.growth.views)}</b><small>${ob.growth.pct != null ? ob.growth.pct + ' %' : ''} since ${dtt(ob.growth.since)}</small></div><div><span>Average between observations</span><b>${n(ob.averagePerDay)}/day</b></div>${ob.best ? `<div><span>Best interval</span><b>${n(ob.best.perDay)}/day</b><small>${dtt(ob.best.from)} → ${dtt(ob.best.to)}</small></div>` : ''}</div>` : ''}
    ${ob.patterns.length ? `<ul class="rd-patterns">${ob.patterns.map((p) => `<li>${esc(p.text)}</li>`).join('')}</ul>` : `<p class="fine">${ob.count < 3 ? 'Growth patterns (spikes, slowdowns, steady growth) are shown once there are at least three observations.' : 'No unusual growth pattern in the observed intervals.'}</p>`}
  </div>`;
}

/** series points for a metric from real observations only */
function series(d, metric, days) {
  const from = Number(days) ? Date.now() - Number(days) * 864e5 : -Infinity;
  const obs = (d.observations || []);
  if (metric === 'views') return obs.filter((o) => o.views != null).map((o) => ({ t: Date.parse(o.observed_at), y: o.views })).filter((p) => p.t >= from);
  if (metric === 'engagement') return obs.filter((o) => o.views && o.likes != null && o.comments != null).map((o) => ({ t: Date.parse(o.observed_at), y: +(((o.likes + o.comments) / o.views) * 100).toFixed(3) })).filter((p) => p.t >= from);
  const steps = d.observed.steps.map((s) => ({ t: Date.parse(s.to), y: s.perDay, from: Date.parse(s.from), views: s.views }));
  if (metric === 'perDay') return steps.filter((p) => p.t >= from);
  // weekly / monthly: real view gains between the observations that fall in each calendar week / month
  const size = metric === 'weekly' ? 7 * 864e5 : 30 * 864e5, buckets = new Map();
  for (const s of steps) { if (s.t < from) continue; const k = Math.floor(s.t / size); buckets.set(k, (buckets.get(k) || 0) + s.views); }
  return [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([k, y]) => ({ t: (k + 1) * size, y }));
}
function graphSVG(list, g) {
  const all = list.map((d, i) => ({ d, i, pts: series(d, g.metric, g.days) }));
  const pts = all.flatMap((s) => s.pts);
  const need = g.metric === 'views' || g.metric === 'engagement' ? 1 : 1;
  if (pts.length < need || (g.metric === 'views' && all.every((s) => s.pts.length < 2) && list.length === 1)) {
    const only = all[0]?.pts?.[0];
    return `<div class="rd-nograph"><b>Not enough history yet.</b><p class="fine">${g.metric === 'views' ? (only ? `One observation: ${n(only.y)} views on ${dtt(new Date(only.t).toISOString())}. ` : '') + 'A line needs two BlockViral observations at least 1 hour apart. Use "Observe now" later, or favorite / save the video so Radar re-reads it every monitoring interval.' : 'Growth needs at least two observations at least 1 hour apart in the selected period.'}</p></div>`;
  }
  const W = 560, H = 220, L = 54, Bt = 26, T = 10, Rr = 10;
  const t0 = Math.min(...pts.map((p) => p.from ?? p.t)), t1 = Math.max(...pts.map((p) => p.t));
  const y0 = g.metric === 'views' ? Math.min(...pts.map((p) => p.y)) * 0.98 : 0, y1 = Math.max(...pts.map((p) => p.y)) * 1.04 || 1;
  const X = (t) => L + ((t - t0) / Math.max(1, t1 - t0)) * (W - L - Rr), Y = (y) => H - Bt - ((y - y0) / Math.max(1e-9, y1 - y0)) * (H - Bt - T);
  const ticks = [0, 0.5, 1].map((k) => y0 + (y1 - y0) * k);
  const fmtY = (y) => (g.metric === 'engagement' ? y.toFixed(2) + '%' : n(Math.round(y)));
  const lines = all.map(({ pts: p, i }) => {
    const c = COLORS[i % COLORS.length];
    if (g.metric === 'perDay' || g.metric === 'weekly' || g.metric === 'monthly') return p.map((q) => `<rect x="${X(q.from ?? q.t - 3600e3) .toFixed(1)}" y="${Y(q.y).toFixed(1)}" width="${Math.max(3, X(q.t) - X(q.from ?? q.t - 3600e3)).toFixed(1)}" height="${(H - Bt - Y(q.y)).toFixed(1)}" fill="${c}" opacity="0.55"><title>${n(q.y)} ${g.metric === 'perDay' ? 'views/day' : 'views'} · ${new Date(q.t).toLocaleString()}</title></rect>`).join('');
    return `<polyline fill="none" stroke="${c}" stroke-width="2.5" points="${p.map((q) => `${X(q.t).toFixed(1)},${Y(q.y).toFixed(1)}`).join(' ')}"/>` + p.map((q) => `<circle cx="${X(q.t).toFixed(1)}" cy="${Y(q.y).toFixed(1)}" r="4" fill="${c}"><title>${fmtY(q.y)} · ${new Date(q.t).toLocaleString()}</title></circle>`).join('');
  }).join('');
  const spikes = list.length === 1 && g.metric === 'perDay' ? (list[0].observed.spikes || []).map((s) => `<text x="${X(Date.parse(s.at)).toFixed(1)}" y="${(Y(s.perDay) - 6).toFixed(1)}" fill="#fbbf24" font-size="11" text-anchor="middle">spike</text>`).join('') : '';
  return `<svg viewBox="0 0 ${W} ${H}" class="rd-svg" role="img">
    ${ticks.map((y) => `<line x1="${L}" x2="${W - Rr}" y1="${Y(y).toFixed(1)}" y2="${Y(y).toFixed(1)}" stroke="rgba(255,255,255,.08)"/><text x="${L - 6}" y="${(Y(y) + 4).toFixed(1)}" fill="#9a93ad" font-size="11" text-anchor="end">${fmtY(y)}</text>`).join('')}
    <text x="${L}" y="${H - 6}" fill="#9a93ad" font-size="11">${new Date(t0).toLocaleDateString()}</text><text x="${W - Rr}" y="${H - 6}" fill="#9a93ad" font-size="11" text-anchor="end">${new Date(t1).toLocaleDateString()}</text>
    ${lines}${spikes}</svg>`;
}

// ------------------------------------------------------------------ compare
function compareHTML() {
  const list = R.cmpData;
  return `<div class="card rd-compare"><div class="row wrap"><h3>Compare (${R.cmp.length}/5)</h3><button class="btn tiny ghost" data-a="cmpclear">Clear</button>
    <select data-g="cmetric">${[['views', 'Total views'], ['perDay', 'Views per day (observed)'], ['engagement', 'Engagement rate']].map(([v, l]) => `<option value="${v}" ${(R.graph.cmetric || 'views') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="rd-cmp-table"><table class="rx-table"><tr><th></th>${list.map((d, i) => `<th><span class="rd-dot" style="background:${COLORS[i]}"></span><img src="${d.thumb}" alt=""><div class="fine">${esc(d.title.slice(0, 60))}</div></th>`).join('')}</tr>
      ${[['Views', (d) => n(d.metrics.views.value)], ['Likes', (d) => n(d.metrics.likes.value)], ['Comments', (d) => n(d.metrics.comments.value)], ['Published', (d) => dt(d.publishedAt)], ['Views / day (lifetime avg)', (d) => n(d.metrics.viewsPerDay.value)],
        ['Engagement', (d) => (d.metrics.engagementRate.value == null ? 'n/a' : d.metrics.engagementRate.value + ' %')], ['Viral score', (d) => (d.score.value ?? 'n/a') + ` <span class="fine">(${d.score.used.length}/4 parts)</span>`], ['Observations', (d) => d.observed.count], ['Observed growth', (d) => (d.observed.growth ? '+' + n(d.observed.growth.views) : 'not enough observations')]]
        .map(([l, f]) => `<tr><td>${l}</td>${list.map((d) => `<td>${f(d)}</td>`).join('')}</tr>`).join('')}</table></div>
    <div class="rd-graph">${list.length ? graphSVG(list, { days: '0', metric: R.graph.cmetric || 'views' }) : ''}</div>
    <p class="fine">Missing values are shown as n/a, never as zero. Graph lines use only BlockViral observations of each video.</p></div>`;
}

// ------------------------------------------------------------------ actions
async function runSearch(initial = false) {
  if (!R) return;
  R.busy = true; R.err = null; draw();
  const f = R.f, token = R.pages[R.idx] || '';
  const qs = new URLSearchParams({ q: f.q, range: f.range === 'custom' ? 'custom' : f.range, sort: f.sort, duration: f.duration, ...(f.range === 'custom' ? { from: f.from, to: f.to } : {}), ...(token ? { pageToken: token } : {}) });
  try {
    const r = await api('/api/radar/search?' + qs);
    if (!R) return;
    R.page = r; R.items = r.items; R.status.quota = r.quota;
    if (r.page.next && !R.pages[R.idx + 1]) R.pages[R.idx + 1] = r.page.next;
    if (!initial || !R.selId || !R.items.some((x) => x.id === R.selId)) { if (!initial || !R.selId) R.selId = R.items[0]?.id || R.selId; }
  } catch (e) { if (R) { R.err = e.message; R.items = []; } }
  if (!R) return;
  R.busy = false;
  api('/api/radar/state', { method: 'PUT', body: { filters: R.f } }).catch(() => {});
  await loadDetail(R.selId, false);
  await loadCompare();
  draw();
}
async function loadDetail(id, redraw = true) {
  if (!R || !id) return;
  R.selId = id;
  try { const d = await api(`/api/radar/videos/${id}`); const full = await fullObs(d); if (R && R.selId === id) R.detail = full; } catch (e) { if (R && R.selId === id) R.detail = null; }
  api('/api/radar/state', { method: 'PUT', body: { selected: id } }).catch(() => {});
  if (redraw) draw();
}
// observations list for graphs (the analytics object carries the computed steps; raw points come from compare)
async function fullObs(d) { const c = await api(`/api/radar/compare?ids=${d.id}&obs=1`).catch(() => ({ items: [] })); return { ...d, observations: c.items[0]?.observations || [] }; }
async function loadCompare() { if (!R) return; if (!R.cmp.length) { R.cmpData = []; return; } const c = await api(`/api/radar/compare?ids=${R.cmp.join(',')}&obs=1`).catch(() => ({ items: [] })); R.cmpData = c.items; }

async function onClick(e) {
  if (!R) return;
  const b = e.target.closest('[data-a]');
  if (!b) return;
  const a = b.dataset.a;
  if (a === 'cmp' || e.target.closest('[data-stop]')) { if (a !== 'cmp') return; }
  try {
    if (a === 'connect') return R.ui.go('#/connect');
    if (a === 'search') { R.f.q = R.root.querySelector('#rdQ').value.trim(); R.pages = ['']; R.idx = 0; return runSearch(); }
    if (a === 'topic') { R.f.q = b.dataset.q; R.pages = ['']; R.idx = 0; return runSearch(); }
    if (a === 'next') { if (!R.page?.page?.next) return; R.pages[R.idx + 1] = R.page.page.next; R.idx++; return runSearch(); }
    if (a === 'prev') { if (R.idx === 0) return; R.idx--; return runSearch(); }
    if (a === 'select') { if (e.target.closest('[data-a="fav"],[data-a="cmp"],label')) return; R.detail = null; R.selId = b.dataset.id; draw(); return loadDetail(b.dataset.id); }
    if (a === 'gdays') { R.graph.days = b.dataset.v; return draw(); }
    if (a === 'cmp') {
      const id = b.dataset.id, on = b.checked;
      if (on && R.cmp.length >= 5) { b.checked = false; return R.ui.toast('Compare up to five videos'); }
      R.cmp = on ? [...new Set([...R.cmp, id])] : R.cmp.filter((x) => x !== id);
      await api('/api/radar/state', { method: 'PUT', body: { compare: R.cmp } });
      await loadCompare(); return draw();
    }
    if (a === 'cmpclear') { R.cmp = []; await api('/api/radar/state', { method: 'PUT', body: { compare: [] } }); await loadCompare(); return draw(); }
    if (a === 'fav' || a === 'save') {
      const st = await api('/api/radar/state');
      const key = a === 'fav' ? 'favorites' : 'saved', id = b.dataset.id;
      const list = st[key].includes(id) ? st[key].filter((x) => x !== id) : [id, ...st[key]];
      await api('/api/radar/state', { method: 'PUT', body: { [key]: list } });
      R.items = R.items.map((x) => (x.id === id ? { ...x, [a === 'fav' ? 'favorite' : 'saved']: list.includes(id) } : x));
      if (R.detail?.id === id) R.detail = { ...R.detail, [a === 'fav' ? 'favorite' : 'saved']: list.includes(id) };
      R.ui.toast(list.includes(id) ? (a === 'fav' ? 'Added to favorites: Radar observes it every monitoring interval' : 'Saved') : 'Removed');
      return draw();
    }
    if (a === 'refresh') { b.disabled = true; b.textContent = 'Observing…'; const d = await api(`/api/radar/videos/${b.dataset.id}/refresh`, { method: 'POST' }); R.detail = await fullObs(d); R.ui.toast(`Observed: ${d.observed.count} observation(s) so far`); return draw(); }
    if (a === 'send') {
      if (b.disabled) return;
      b.disabled = true; b.textContent = 'Creating project…';
      const r = await api(`/api/radar/videos/${b.dataset.id}/send`, { method: 'POST', body: {} });
      R.ui.toast(r.duplicate ? 'This video was just sent: opening the same project (no duplicate)' : r.writer?.state === 'running' ? 'Project created; your AI provider is writing an original story now' : r.writerError ? `Project created and filled; story not started: ${r.writerError}` : 'Project created and filled');
      localStorage.setItem('vm.project', r.project.id);
      return R.ui.go('#/reels');
    }
  } catch (err) { R.ui.toast(err.message); if (b.dataset.a === 'send') { b.disabled = false; b.textContent = 'Send to Video Maker'; } draw(); }
}
function onChange(e) {
  if (!R) return;
  const el = e.target;
  if (el.dataset.f) { R.f[el.dataset.f] = el.value; if (el.dataset.f === 'range' && el.value === 'custom') return draw(); if (el.dataset.f === 'range' || el.dataset.f === 'sort' || el.dataset.f === 'duration' || ((el.dataset.f === 'from' || el.dataset.f === 'to') && R.f.from && R.f.to)) { R.pages = ['']; R.idx = 0; runSearch(); } }
  if (el.dataset.g === 'metric') { R.graph.metric = el.value; draw(); }
  if (el.dataset.g === 'cmetric') { R.graph.cmetric = el.value; draw(); }
}

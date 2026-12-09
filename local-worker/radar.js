// Radar: real viral-video research on YouTube (Data API v3, the user's own free key, stored encrypted like the AI keys).
// What is real and where it comes from:
//   - search results, publication dates, titles, channels, thumbnails, durations, views, likes, comments, subscriber
//     counts: YouTube Data API ("provided" in the UI);
//   - views per day, engagement rate, like ratio, viral score: computed here from those numbers ("calculated");
//   - growth over time: ONLY from BlockViral's own observations (snapshots) of a video. YouTube does not publish the
//     daily view history of other people's videos, so no history is invented from a lifetime total.
// Storage: video-engine/radar/radar.db (node:sqlite, built into Node; indexed by video and time). Thumbnails are cached
// to video-engine/radar/thumbs. API quota (10,000 units/day free) is counted: search = 100 units, details = 1 per 50 videos.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ENGINE, httpErr, now, str } from './projects.js';
import { getSecret } from './secrets.js';

// BX_RADAR_TEST_DIR / BX_RADAR_TEST_API: only for the automated tests (a temporary database and a local fixture
// server), so test data never touches the real Radar database. Unset in normal use.
const DIR = process.env.BX_RADAR_TEST_DIR || path.join(ENGINE, 'radar');
const THUMBS = path.join(DIR, 'thumbs');
fs.mkdirSync(THUMBS, { recursive: true });
const API = process.env.BX_RADAR_TEST_API || 'https://www.googleapis.com/youtube/v3';
export const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

let db = null;
function DB() {
  if (db) return db;
  db = new DatabaseSync(path.join(DIR, 'radar.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS videos (
      id TEXT PRIMARY KEY, platform TEXT NOT NULL DEFAULT 'youtube', title TEXT, description TEXT, channel_id TEXT, channel TEXT,
      published_at TEXT, duration_s INTEGER, thumb_url TEXT, tags TEXT, category_id TEXT, url TEXT,
      first_seen TEXT, last_seen TEXT);
    CREATE TABLE IF NOT EXISTS observations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, video_id TEXT NOT NULL, platform TEXT NOT NULL DEFAULT 'youtube', observed_at TEXT NOT NULL,
      views INTEGER, likes INTEGER, comments INTEGER, shares INTEGER, subscribers INTEGER, source TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS obs_video_time ON observations (video_id, observed_at);
    CREATE INDEX IF NOT EXISTS videos_published ON videos (published_at);
    CREATE TABLE IF NOT EXISTS channels (id TEXT PRIMARY KEY, title TEXT, subscribers INTEGER, hidden INTEGER, checked_at TEXT);
    CREATE TABLE IF NOT EXISTS search_cache (k TEXT PRIMARY KEY, at TEXT NOT NULL, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  `);
  return db;
}
const kvGet = (k, d) => { const r = DB().prepare('SELECT v FROM kv WHERE k = ?').get(k); try { return r ? JSON.parse(r.v) : d; } catch { return d; } };
const kvSet = (k, v) => DB().prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v));

// ------------------------------------------------------------------ settings + quota
export const RADAR_DEFAULTS = { monitorHours: 6, monitorEnabled: true, minGapMinutes: 30, cacheMinutes: 30, defaultQuery: 'roblox story', region: '' };
export const radarSettings = () => ({ ...RADAR_DEFAULTS, ...kvGet('settings', {}) });
export function saveRadarSettings(b = {}) {
  const s = radarSettings();
  const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
  const next = {
    monitorHours: num(b.monitorHours, s.monitorHours, 1, 168), monitorEnabled: b.monitorEnabled === undefined ? s.monitorEnabled : !!b.monitorEnabled,
    minGapMinutes: num(b.minGapMinutes, s.minGapMinutes, 5, 1440), cacheMinutes: num(b.cacheMinutes, s.cacheMinutes, 0, 1440),
    defaultQuery: b.defaultQuery === undefined ? s.defaultQuery : str(b.defaultQuery, 120), region: b.region === undefined ? s.region : (/^[A-Z]{2}$/.test(b.region) ? b.region : ''),
  };
  kvSet('settings', next);
  return next;
}
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date()); // YouTube quota day (Pacific time)
function useQuota(units) { const q = kvGet('quota', { day: today(), units: 0 }); const cur = q.day === today() ? q : { day: today(), units: 0 }; cur.units += units; kvSet('quota', cur); }
export const quota = () => { const q = kvGet('quota', { day: today(), units: 0 }); return { day: today(), used: q.day === today() ? q.units : 0, limit: 10000, note: 'YouTube Data API free quota: 10,000 units per day (search 100, details 1 per 50 videos). Resets at midnight Pacific time.' }; };

// ------------------------------------------------------------------ YouTube calls (key in a header, never in a URL or log)
class RadarError extends Error { constructor(kind, msg, status) { super(msg); this.kind = kind; this.status = status; } }
async function yt(endpoint, params, units) {
  const key = process.env.BX_RADAR_TEST_API ? 'test-key' : getSecret('youtube');
  if (!key) throw new RadarError('not_configured', 'Radar needs a YouTube Data API key (free). Add it in Connect AI → YouTube Data API, then press Test Connection.', 409);
  const u = new URL(`${API}/${endpoint}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  let res;
  try { res = await fetch(u, { headers: { 'X-goog-api-key': key, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) }); }
  catch (e) { throw new RadarError('unreachable', `YouTube is not reachable from this PC (${e.cause?.code || e.name}). Nothing was changed.`, 502); }
  const body = await res.json().catch(() => ({}));
  useQuota(units);
  if (!res.ok) {
    const reason = body?.error?.errors?.[0]?.reason || '';
    const msg = String(body?.error?.message || res.statusText).replace(/AIza[\w-]{20,}/g, '[key]').slice(0, 200);
    if (/quotaExceeded|dailyLimitExceeded/i.test(reason)) throw new RadarError('quota', `YouTube API daily quota is used up (${msg}). It resets at midnight Pacific time; cached results and saved analytics still work.`, 429);
    if (res.status === 400 && /API key not valid|keyInvalid/i.test(msg + reason)) throw new RadarError('auth', 'The YouTube API key is not valid. Create a new key and save it in Connect AI.', 401);
    if (res.status === 403) throw new RadarError('forbidden', `YouTube refused the request: ${msg}. Check that "YouTube Data API v3" is enabled for this key's Google Cloud project.`, 403);
    throw new RadarError('provider_error', `YouTube API error ${res.status}: ${msg}`, 502);
  }
  return body;
}
export async function testYouTubeKey(key) {
  const res = await fetch(`${API}/videoCategories?part=snippet&regionCode=US`, { headers: { 'X-goog-api-key': key }, signal: AbortSignal.timeout(15000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) { const m = String(body?.error?.message || res.statusText).replace(/AIza[\w-]{20,}/g, '[key]'); const e = new Error(`HTTP ${res.status}: ${m}`.slice(0, 220)); e.kind = res.status === 400 || res.status === 401 ? 'auth' : res.status === 403 ? 'forbidden' : 'provider_error'; throw e; }
  useQuota(1);
  return `YouTube Data API reachable (${(body.items || []).length} categories)`;
}

const isoDur = (d) => { const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(d || ''); return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : null; };
const intOrNull = (v) => (v === undefined || v === null || v === '' ? null : Number(v));

/** stores the video record and an observation (deduplicated); returns the stored observation or null when skipped */
function store(v, sub, source) {
  const d = DB(), t = now(), s = v.statistics || {}, sn = v.snippet || {};
  d.prepare(`INSERT INTO videos (id, platform, title, description, channel_id, channel, published_at, duration_s, thumb_url, tags, category_id, url, first_seen, last_seen)
    VALUES (?, 'youtube', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET title = excluded.title, description = excluded.description, channel = excluded.channel, duration_s = excluded.duration_s,
      thumb_url = excluded.thumb_url, tags = excluded.tags, last_seen = excluded.last_seen`)
    .run(v.id, str(sn.title, 300), str(sn.description, 2000), sn.channelId || null, str(sn.channelTitle, 200), sn.publishedAt || null, isoDur(v.contentDetails?.duration),
      sn.thumbnails?.high?.url || sn.thumbnails?.medium?.url || sn.thumbnails?.default?.url || null, JSON.stringify((sn.tags || []).slice(0, 30)), sn.categoryId || null, `https://www.youtube.com/watch?v=${v.id}`, t, t);
  const obs = { views: intOrNull(s.viewCount), likes: intOrNull(s.likeCount), comments: intOrNull(s.commentCount), subscribers: sub ?? null };
  const last = d.prepare('SELECT * FROM observations WHERE video_id = ? ORDER BY observed_at DESC LIMIT 1').get(v.id);
  const set = radarSettings();
  if (last) {
    const ageMin = (Date.parse(t) - Date.parse(last.observed_at)) / 60000;
    const same = last.views === obs.views && last.likes === obs.likes && last.comments === obs.comments;
    if (ageMin < set.minGapMinutes || (same && ageMin < set.monitorHours * 60)) return null; // duplicate within the monitoring interval
  }
  d.prepare('INSERT INTO observations (video_id, platform, observed_at, views, likes, comments, shares, subscribers, source) VALUES (?, \'youtube\', ?, ?, ?, ?, NULL, ?, ?)')
    .run(v.id, t, obs.views, obs.likes, obs.comments, obs.subscribers, source);
  return { observed_at: t, ...obs };
}

async function channelSubs(ids) {
  const d = DB(), out = {}, need = [];
  for (const id of [...new Set(ids.filter(Boolean))]) {
    const c = d.prepare('SELECT * FROM channels WHERE id = ?').get(id);
    if (c && Date.now() - Date.parse(c.checked_at) < 24 * 3600e3) out[id] = c.hidden ? null : c.subscribers; else need.push(id);
  }
  for (let i = 0; i < need.length; i += 50) {
    const r = await yt('channels', { part: 'statistics,snippet', id: need.slice(i, i + 50).join(','), maxResults: 50 }, 1);
    for (const c of r.items || []) {
      const hidden = c.statistics?.hiddenSubscriberCount ? 1 : 0, subs = hidden ? null : intOrNull(c.statistics?.subscriberCount);
      d.prepare('INSERT INTO channels (id, title, subscribers, hidden, checked_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET title = excluded.title, subscribers = excluded.subscribers, hidden = excluded.hidden, checked_at = excluded.checked_at')
        .run(c.id, str(c.snippet?.title, 200), subs, hidden, now());
      out[c.id] = subs;
    }
  }
  return out;
}

/** fetch fresh statistics for up to 50 ids per call and record observations */
async function refreshIds(ids, source) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const r = await yt('videos', { part: 'snippet,statistics,contentDetails', id: ids.slice(i, i + 50).join(','), maxResults: 50 }, 1);
    const subs = await channelSubs((r.items || []).map((v) => v.snippet?.channelId));
    for (const v of r.items || []) { store(v, subs[v.snippet?.channelId] ?? null, source); out.push(v.id); }
  }
  return out;
}

// ------------------------------------------------------------------ analytics
const DAY = 86400e3;
export const SCORE_METHOD = {
  name: 'BlockViral viral score v1 (calculated by BlockViral, not a YouTube metric)',
  components: [
    { key: 'velocity', max: 40, text: 'Views per day since publication (lifetime average), on a log scale: 1 view/day = 0, 200,000 views/day or more = 40. Accounts for publication age, so an old video with many total views does not win automatically.' },
    { key: 'engagement', max: 25, text: '(likes + comments) / views. 8 % or more = 25. Skipped when YouTube hides likes or comments.' },
    { key: 'momentum', max: 20, text: 'Views per day measured between BlockViral\'s two latest observations, compared with the lifetime average: 2x the average or more = 20 (accelerating). Needs 2 observations at least 1 hour apart; skipped otherwise.' },
    { key: 'outperformance', max: 15, text: 'Views relative to the channel\'s subscribers (log scale): 100x subscribers or more = 15. Skipped when the channel hides its subscriber count.' },
  ],
  rule: 'score = (sum of the available components) / (sum of their maximums) x 100. Missing data is skipped, never counted as zero; the UI shows which parts were used.',
};
const clamp01 = (x) => Math.max(0, Math.min(1, x));
function analyze(v, obs) {
  const last = obs[obs.length - 1] || {};
  const ageDays = v.published_at ? Math.max(1 / 24, (Date.now() - Date.parse(v.published_at)) / DAY) : null;
  const views = last.views ?? null, likes = last.likes ?? null, comments = last.comments ?? null, subs = last.subscribers ?? null;
  const vpd = views !== null && ageDays ? views / ageDays : null;
  const er = views && likes !== null && comments !== null ? (likes + comments) / views : null;
  // observed growth between consecutive observations (>= 1 h apart)
  const steps = [];
  for (let i = 1; i < obs.length; i++) {
    const a = obs[i - 1], b = obs[i];
    const hrs = (Date.parse(b.observed_at) - Date.parse(a.observed_at)) / 3600e3;
    if (hrs < 1 || a.views === null || b.views === null) continue;
    steps.push({ from: a.observed_at, to: b.observed_at, hours: +hrs.toFixed(2), views: b.views - a.views, perDay: Math.round((b.views - a.views) / (hrs / 24)), likes: a.likes !== null && b.likes !== null ? b.likes - a.likes : null, comments: a.comments !== null && b.comments !== null ? b.comments - a.comments : null });
  }
  const lastStep = steps[steps.length - 1] || null;
  const comp = {};
  if (vpd !== null) comp.velocity = 40 * clamp01(Math.log10(Math.max(1, vpd)) / Math.log10(200000));
  if (er !== null) comp.engagement = 25 * clamp01(er / 0.08);
  if (lastStep && vpd) comp.momentum = 20 * clamp01(lastStep.perDay / vpd / 2);
  if (subs && views !== null) comp.outperformance = 15 * clamp01(Math.log10(views / subs + 1) / Math.log10(101));
  const maxes = { velocity: 40, engagement: 25, momentum: 20, outperformance: 15 };
  const avail = Object.keys(comp), maxSum = avail.reduce((s, k) => s + maxes[k], 0);
  const score = maxSum ? Math.round((avail.reduce((s, k) => s + comp[k], 0) / maxSum) * 100) : null;
  // patterns: only with enough observations
  const patterns = [];
  if (steps.length >= 2) {
    const rates = steps.map((s) => s.perDay), avg = rates.slice(0, -1).reduce((a, b) => a + b, 0) / (rates.length - 1), lastR = rates[rates.length - 1];
    if (avg > 0 && lastR > avg * 2) patterns.push({ kind: 'spike', text: `Sudden increase: ${fmt(lastR)} views/day in the latest interval vs ${fmt(avg)} before (BlockViral observations).` });
    else if (avg > 0 && lastR < avg * 0.4) patterns.push({ kind: 'slowdown', text: `Significant slowdown: ${fmt(lastR)} views/day vs ${fmt(avg)} before.` });
    if (steps.length >= 3 && rates.every((r) => r > 0) && Math.max(...rates) / Math.max(1, Math.min(...rates)) < 1.6) patterns.push({ kind: 'steady', text: 'Consistent growth across the observed intervals.' });
    if (steps.length >= 3 && rates[rates.length - 3] > rates[rates.length - 2] * 1.5 && lastR > rates[rates.length - 2] * 1.5) patterns.push({ kind: 'renewed', text: 'Renewed activity after a quieter interval.' });
  }
  const spikes = steps.length >= 2 ? (() => { const m = steps.reduce((s, x) => s + x.perDay, 0) / steps.length; return steps.filter((s) => s.perDay > m * 1.8).map((s) => ({ at: s.to, perDay: s.perDay })); })() : [];
  const best = steps.length ? steps.reduce((a, b) => (b.perDay > a.perDay ? b : a)) : null;
  const firstObs = obs[0], growth = obs.length >= 2 && firstObs.views !== null && views !== null ? { views: views - firstObs.views, pct: firstObs.views ? +(((views - firstObs.views) / firstObs.views) * 100).toFixed(2) : null, since: firstObs.observed_at } : null;
  return {
    metrics: {
      views: { value: views, origin: 'provided' }, likes: { value: likes, origin: likes === null ? 'hidden' : 'provided' }, comments: { value: comments, origin: comments === null ? 'hidden or off' : 'provided' },
      shares: { value: null, origin: 'not available (YouTube API does not report shares)' }, subscribers: { value: subs, origin: subs === null ? 'hidden or unknown' : 'provided' },
      ageDays: { value: ageDays === null ? null : +ageDays.toFixed(2), origin: 'calculated' }, viewsPerDay: { value: vpd === null ? null : Math.round(vpd), origin: 'calculated (lifetime average)' },
      engagementRate: { value: er === null ? null : +(er * 100).toFixed(2), origin: 'calculated ((likes + comments) / views, %)' },
      likeRatio: { value: views && likes !== null ? +((likes / views) * 100).toFixed(2) : null, origin: 'calculated (likes / views, %)' },
    },
    score: { value: score, components: Object.fromEntries(avail.map((k) => [k, +comp[k].toFixed(1)])), used: avail, skipped: Object.keys(maxes).filter((k) => !avail.includes(k)) },
    observed: { count: obs.length, steps, growth, averagePerDay: steps.length ? Math.round(steps.reduce((s, x) => s + x.perDay, 0) / steps.length) : null, spikes, best, latest: last.observed_at || null, patterns,
      note: obs.length < 2 ? 'Only one BlockViral observation so far: growth needs at least two observations at least 1 hour apart. Radar records one each time it reads this video and every monitoring interval for favorites and saved videos.' : 'BlockViral-observed growth between observation times (not a verified day-by-day history: views between two observations are not split by day).' },
  };
}
const fmt = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(Math.round(n)));

function row(id) {
  const v = DB().prepare('SELECT * FROM videos WHERE id = ?').get(id);
  if (!v) return null;
  const obs = DB().prepare('SELECT observed_at, views, likes, comments, shares, subscribers, source FROM observations WHERE video_id = ? ORDER BY observed_at').all(id);
  const st = state();
  return {
    id: v.id, platform: v.platform, title: v.title, channel: v.channel, channelId: v.channel_id, publishedAt: v.published_at, durationS: v.duration_s,
    url: v.url, thumb: `/api/radar/thumb/${v.id}`, description: v.description, tags: JSON.parse(v.tags || '[]'), firstSeen: v.first_seen,
    favorite: st.favorites.includes(v.id), saved: st.saved.includes(v.id), observations: obs, ...analyze(v, obs),
  };
}

// ------------------------------------------------------------------ search
const RANGES = { '24h': 1, '7d': 7, '30d': 30, '90d': 90, '6m': 182, '1y': 365, all: null };
export const SORTS = {
  views: { label: 'Most views', api: 'viewCount' }, recent: { label: 'Most recent', api: 'date' }, oldest: { label: 'Oldest', api: 'date', local: true },
  growth: { label: 'Fastest growth', api: 'viewCount', local: true }, engagement: { label: 'Highest engagement', api: 'viewCount', local: true },
  score: { label: 'Highest viral score', api: 'viewCount', local: true }, best: { label: 'Best performing (views per day)', api: 'viewCount', local: true },
};
export async function search(q0 = {}) {
  const set = radarSettings();
  const q = str(q0.q, 120).trim() || set.defaultQuery;
  const range = RANGES[q0.range] !== undefined ? q0.range : '30d';
  const sort = SORTS[q0.sort] ? q0.sort : 'views';
  let after = null, before = null;
  if (range === 'custom' || q0.from || q0.to) {
    if (q0.from && !/^\d{4}-\d{2}-\d{2}$/.test(q0.from)) throw httpErr(400, 'from must be YYYY-MM-DD');
    if (q0.to && !/^\d{4}-\d{2}-\d{2}$/.test(q0.to)) throw httpErr(400, 'to must be YYYY-MM-DD');
    if (q0.from) after = new Date(q0.from + 'T00:00:00Z').toISOString();
    if (q0.to) before = new Date(Date.parse(q0.to + 'T00:00:00Z') + DAY).toISOString();
    if (after && before && after >= before) throw httpErr(400, 'The start date must be before the end date.');
  } else if (RANGES[range]) after = new Date(Date.now() - RANGES[range] * DAY).toISOString();
  const duration = ['short', 'medium', 'long', 'any'].includes(q0.duration) ? q0.duration : 'any';
  const pageToken = /^[\w-]{0,60}$/.test(q0.pageToken || '') ? q0.pageToken || '' : '';
  const params = { part: 'snippet', type: 'video', q, order: SORTS[sort].api, maxResults: 24, publishedAfter: after, publishedBefore: before, videoDuration: duration === 'any' ? undefined : duration, regionCode: set.region || undefined, pageToken, safeSearch: 'moderate' };
  const key = JSON.stringify(params);
  const c = DB().prepare('SELECT at, body FROM search_cache WHERE k = ?').get(key);
  let res, cached = false;
  if (c && Date.now() - Date.parse(c.at) < set.cacheMinutes * 60000) { res = JSON.parse(c.body); cached = c.at; }
  else {
    res = await yt('search', params, 100);
    DB().prepare('INSERT INTO search_cache (k, at, body) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at, body = excluded.body').run(key, now(), JSON.stringify(res));
  }
  const ids = (res.items || []).map((x) => x.id?.videoId).filter((x) => VIDEO_ID.test(x || ''));
  // details: refresh unless every video was observed within the cache window (keeps quota and avoids duplicate snapshots)
  const fresh = ids.filter((id) => { const o = DB().prepare('SELECT observed_at FROM observations WHERE video_id = ? ORDER BY observed_at DESC LIMIT 1').get(id); return !o || Date.now() - Date.parse(o.observed_at) > set.cacheMinutes * 60000; });
  if (fresh.length) await refreshIds(fresh, 'radar search');
  let items = ids.map(row).filter(Boolean);
  const local = SORTS[sort].local;
  if (local) {
    const val = (x) => (sort === 'oldest' ? -Date.parse(x.publishedAt || 0) : sort === 'growth' ? (x.observed.steps.at(-1)?.perDay ?? x.metrics.viewsPerDay.value ?? -1) : sort === 'engagement' ? (x.metrics.engagementRate.value ?? -1) : sort === 'score' ? (x.score.value ?? -1) : (x.metrics.viewsPerDay.value ?? -1));
    items = items.sort((a, b) => val(b) - val(a));
  }
  return {
    items, query: { q, range, sort, from: q0.from || null, to: q0.to || null, duration, publishedAfter: after, publishedBefore: before },
    page: { token: pageToken, next: res.nextPageToken || null, prev: res.prevPageToken || null, perPage: 24, totalResults: res.pageInfo?.totalResults ?? null },
    cached, sortNote: local ? `"${SORTS[sort].label}" is computed by BlockViral and orders the videos on this page; YouTube returns the page by ${SORTS[sort].api === 'date' ? 'date' : 'view count'}.` : null,
    coverage: range === 'all' && !after && !before ? 'All Time: YouTube search over every publication date, ordered by YouTube. YouTube caps how deep any search can page (about 500 results) and reports totalResults as an estimate.' : 'YouTube search limited to the selected publication dates. totalResults is YouTube\'s estimate.',
    quota: quota(),
  };
}

// ------------------------------------------------------------------ one video, refresh, state
export function video(id) {
  if (!VIDEO_ID.test(id)) throw httpErr(400, 'bad video id');
  const r = row(id);
  if (!r) throw httpErr(404, 'This video is not in Radar yet. Search for it first.');
  touch(id);
  return r;
}
export async function refreshVideo(id) {
  if (!VIDEO_ID.test(id)) throw httpErr(400, 'bad video id');
  await refreshIds([id], 'manual refresh');
  return video(id);
}
export function state() { return { favorites: [], saved: [], compare: [], filters: null, selected: null, recent: [], ...kvGet('state', {}) }; }
export function saveState(b = {}) {
  const s = state();
  const ids = (a) => (Array.isArray(a) ? [...new Set(a.filter((x) => VIDEO_ID.test(String(x))))] : null);
  if (ids(b.favorites)) s.favorites = ids(b.favorites).slice(0, 500);
  if (ids(b.saved)) s.saved = ids(b.saved).slice(0, 500);
  if (ids(b.compare)) s.compare = ids(b.compare).slice(0, 5);
  if (b.selected === null || VIDEO_ID.test(String(b.selected || ''))) s.selected = b.selected || null;
  if (b.filters && typeof b.filters === 'object') s.filters = { q: str(b.filters.q, 120), range: String(b.filters.range || '30d').slice(0, 8), sort: String(b.filters.sort || 'views').slice(0, 12), from: str(b.filters.from, 10), to: str(b.filters.to, 10), duration: String(b.filters.duration || 'any').slice(0, 8) };
  kvSet('state', s);
  return s;
}
function touch(id) { const s = state(); s.recent = [id, ...s.recent.filter((x) => x !== id)].slice(0, 50); kvSet('state', s); }
export function compare(ids) { return ids.filter((id) => VIDEO_ID.test(id)).slice(0, 5).map(row).filter(Boolean); }

// thumbnails: cached once per video from YouTube's image host (only an 11-character video id reaches the URL)
export async function thumbFile(id) {
  if (!VIDEO_ID.test(id)) throw httpErr(400, 'bad video id');
  const f = path.join(THUMBS, `${id}.jpg`);
  if (fs.existsSync(f) && fs.statSync(f).size > 1000) return f;
  for (const name of ['maxresdefault', 'hqdefault', 'mqdefault']) {
    try {
      const r = await fetch(`https://i.ytimg.com/vi/${id}/${name}.jpg`, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < 2000) continue; // YouTube's grey "no thumbnail" placeholder is tiny
      fs.writeFileSync(f, buf);
      return f;
    } catch { /* try the next size */ }
  }
  throw httpErr(404, 'YouTube has no thumbnail for this video');
}

// ------------------------------------------------------------------ monitoring: favorites, saved, compared and recently opened videos
let monitorTimer = null;
export function startMonitor(log = () => {}) {
  if (monitorTimer) return;
  const tick = async () => {
    const set = radarSettings();
    if (!set.monitorEnabled || !getSecret('youtube')) return;
    const s = state();
    const watch = [...new Set([...s.favorites, ...s.saved, ...s.compare, ...s.recent.slice(0, 20)])];
    const due = watch.filter((id) => { const o = DB().prepare('SELECT observed_at FROM observations WHERE video_id = ? ORDER BY observed_at DESC LIMIT 1').get(id); return !o || Date.now() - Date.parse(o.observed_at) >= set.monitorHours * 3600e3; }).slice(0, 200);
    if (!due.length) return;
    try { await refreshIds(due, 'monitoring'); log(`radar monitoring: observed ${due.length} video(s)`); } catch (e) { log(`radar monitoring skipped: ${e.message}`); }
  };
  monitorTimer = setInterval(tick, 15 * 60000); // checks every 15 min; each video is read at most once per monitoring interval
  setTimeout(tick, 60000);
}
export const radarError = (e) => (e instanceof RadarError ? Object.assign(httpErr(e.status || 502, e.message), { kind: e.kind }) : e);
export const radarSummary = (id) => { try { return row(id); } catch { return null; } };

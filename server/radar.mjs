// Online Radar: Roblox story inspiration from YouTube (Data API v3 with the member's own key, or the key the owner
// shares). Only public data the API returns is used: title, channel, description, tags, duration, views, likes,
// comments. Nothing is downloaded or ripped. Scores and growth: local-worker/radar-score.js (same maths as the PC).
// Saved references and AI analyses are private to each member. Search results are cached for 30 minutes (quota).
import crypto from 'node:crypto';
import { isoDur, intOrNull, analyze, SCORE_METHOD } from '../local-worker/radar-score.js';

export const RADAR_SCHEMA = `
CREATE TABLE IF NOT EXISTS radar_videos (id TEXT PRIMARY KEY, title TEXT, description TEXT, channel_id TEXT, channel TEXT, published_at TEXT, duration_s INTEGER,
  thumb_url TEXT, tags TEXT, url TEXT, first_seen TEXT, last_seen TEXT);
CREATE TABLE IF NOT EXISTS radar_obs (id TEXT PRIMARY KEY, video_id TEXT NOT NULL, observed_at TEXT NOT NULL, views INTEGER, likes INTEGER, comments INTEGER, subscribers INTEGER, source TEXT);
CREATE INDEX IF NOT EXISTS radar_obs_video ON radar_obs(video_id, observed_at);
CREATE TABLE IF NOT EXISTS radar_saved (user_id TEXT NOT NULL, video_id TEXT NOT NULL, category TEXT, note TEXT, analysis TEXT, saved_at TEXT NOT NULL, PRIMARY KEY (user_id, video_id));
CREATE TABLE IF NOT EXISTS radar_cache (k TEXT PRIMARY KEY, at TEXT NOT NULL, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS radar_creators (user_id TEXT NOT NULL, channel_id TEXT NOT NULL, title TEXT, handle TEXT, thumb TEXT, url TEXT, subscribers INTEGER, uploads TEXT,
  added_at TEXT NOT NULL, last_checked TEXT, seen_at TEXT, PRIMARY KEY (user_id, channel_id))`;

export const CATEGORIES = {
  town: { label: 'In This Town', q: 'roblox "in this town" story' },
  world: { label: 'In This World', q: 'roblox "in this world" story' },
  school: { label: 'School Stories', q: 'roblox school story' },
  family: { label: 'Family Stories', q: 'roblox family story' },
  horror: { label: 'Horror and Suspense', q: 'roblox horror story' },
  mystery: { label: 'Mystery Stories', q: 'roblox mystery story' },
  comedy: { label: 'Comedy', q: 'roblox funny story' },
  roleplay: { label: 'Roleplay Stories', q: 'roblox roleplay story' },
  survival: { label: 'Survival Stories', q: 'roblox survival story' },
};
const RANGES = { '24h': 1, '7d': 7, '30d': 30, '90d': 90, '1y': 365, all: null };
// how YouTube is asked for the page, and how BloxStash then orders that page. YouTube's search can order only by
// views, date, rating or relevance, so "least", "fewest", "oldest" and the engagement sorts order the current page.
export const SORTS = {
  popular: { label: 'Most popular (viral score)', api: 'viewCount', key: (x) => x.score.value, dir: -1 },
  least: { label: 'Least popular (viral score)', api: 'relevance', key: (x) => x.score.value, dir: 1 },
  views: { label: 'Most views', api: 'viewCount', key: (x) => x.metrics.views.value, dir: -1 },
  fewest_views: { label: 'Fewest views', api: 'relevance', key: (x) => x.metrics.views.value, dir: 1 },
  likes: { label: 'Most likes', api: 'viewCount', key: (x) => x.metrics.likes.value, dir: -1 },
  fewest_likes: { label: 'Fewest likes', api: 'relevance', key: (x) => x.metrics.likes.value, dir: 1 },
  comments: { label: 'Most comments', api: 'viewCount', key: (x) => x.metrics.comments.value, dir: -1 },
  engagement: { label: 'Highest engagement', api: 'viewCount', key: (x) => x.metrics.engagementRate.value, dir: -1 },
  trending: { label: 'Trending (views per day)', api: 'viewCount', key: (x) => x.metrics.viewsPerDay.value, dir: -1 },
  newest: { label: 'Newest', api: 'date', key: (x) => Date.parse(x.publishedAt || 0), dir: -1 },
  oldest: { label: 'Oldest', api: 'date', key: (x) => Date.parse(x.publishedAt || 0), dir: 1 },
  growing: { label: 'Recently growing (BloxStash observations)', api: 'viewCount', key: (x) => x.observed.steps.at(-1)?.perDay ?? null, dir: -1 },
};
const LEGACY = { recent: 'newest', score: 'popular' };
const sortPage = (items, sort) => { const S = SORTS[sort]; return [...items].sort((a, b) => { const x = S.key(a), y = S.key(b); if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1; return (x - y) * S.dir; }); };
const LANGS = ['en', 'id', 'es', 'pt', 'fr', 'de', 'tl', 'ja', 'ko'];
export const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const API = process.env.BX_RADAR_TEST_API || 'https://www.googleapis.com/youtube/v3';
const now = () => new Date().toISOString();
const err = (code, message) => Object.assign(new Error(message), { code });
const str = (v, n) => String(v ?? '').slice(0, n);

export function makeRadar({ db, keyFor, chatFor }) {
  async function yt(u, endpoint, params) {
    const k = await keyFor(u, 'youtube');
    if (!k) throw err(409, 'Radar needs a YouTube Data API key (free). Add it in Connect AI > YouTube Data API, or ask the owner to share one.');
    const url = new URL(`${API}/${endpoint}`);
    for (const [a, b] of Object.entries(params)) if (b !== undefined && b !== null && b !== '') url.searchParams.set(a, String(b));
    let r;
    try { r = await fetch(url, { headers: { 'X-goog-api-key': k.key, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) }); }
    catch (e) { throw err(502, `YouTube could not be reached (${e.cause?.code || e.name}). Nothing was changed.`); }
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      const reason = body?.error?.errors?.[0]?.reason || '', msg = String(body?.error?.message || r.statusText).replace(/AIza[\w-]{20,}/g, '[key]').slice(0, 200);
      if (/quotaExceeded|dailyLimitExceeded/i.test(reason)) throw err(429, `The YouTube key's daily quota is used up (${msg}). It resets at midnight Pacific time; saved references still work.`);
      if (r.status === 400 && /API key not valid|keyInvalid/i.test(msg + reason)) throw err(401, 'The YouTube API key is not valid. Save a working key in Connect AI.');
      if (r.status === 403) throw err(403, `YouTube refused the request: ${msg}. Check that "YouTube Data API v3" is enabled for the key's Google Cloud project.`);
      throw err(502, `YouTube API error ${r.status}: ${msg}`);
    }
    return body;
  }

  async function storeVideo(v, source) {
    const sn = v.snippet || {}, s = v.statistics || {}, t = now();
    const exists = await db.one('SELECT id FROM radar_videos WHERE id=$1', [v.id]);
    const vals = [str(sn.title, 300), str(sn.description, 2000), sn.channelId || null, str(sn.channelTitle, 200), sn.publishedAt || null, isoDur(v.contentDetails?.duration),
      sn.thumbnails?.high?.url || sn.thumbnails?.medium?.url || sn.thumbnails?.default?.url || null, JSON.stringify((sn.tags || []).slice(0, 30)), `https://www.youtube.com/watch?v=${v.id}`];
    if (exists) await db.q('UPDATE radar_videos SET title=$1, description=$2, channel_id=$3, channel=$4, published_at=$5, duration_s=$6, thumb_url=$7, tags=$8, url=$9, last_seen=$10 WHERE id=$11', [...vals, t, v.id]);
    else await db.q('INSERT INTO radar_videos(id,title,description,channel_id,channel,published_at,duration_s,thumb_url,tags,url,first_seen,last_seen) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [v.id, ...vals, t, t]);
    const last = await db.one('SELECT observed_at FROM radar_obs WHERE video_id=$1 ORDER BY observed_at DESC LIMIT 1', [v.id]);
    if (!last || Date.now() - Date.parse(last.observed_at) > 30 * 60000) // one observation per 30 minutes at most (real growth only)
      await db.q('INSERT INTO radar_obs(id,video_id,observed_at,views,likes,comments,subscribers,source) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [crypto.randomUUID(), v.id, t, intOrNull(s.viewCount), intOrNull(s.likeCount), intOrNull(s.commentCount), null, source]);
  }

  async function row(u, id) {
    const v = await db.one('SELECT * FROM radar_videos WHERE id=$1', [id]);
    if (!v) return null;
    const obs = await db.q('SELECT observed_at, views, likes, comments, subscribers FROM radar_obs WHERE video_id=$1 ORDER BY observed_at', [id]);
    const saved = await db.one('SELECT category, note, analysis, saved_at FROM radar_saved WHERE user_id=$1 AND video_id=$2', [u.id, id]);
    return { id: v.id, platform: 'YouTube', title: v.title, channel: v.channel, publishedAt: v.published_at, durationS: v.duration_s, url: v.url, thumb: v.thumb_url,
      description: v.description, tags: JSON.parse(v.tags || '[]'), firstSeen: v.first_seen, saved: !!saved, savedAt: saved?.saved_at || null, category: saved?.category || null,
      analysis: saved?.analysis ? JSON.parse(saved.analysis) : null, collectedAt: obs.at(-1)?.observed_at || null, channelId: v.channel_id, ...analyze(v, obs) };
  }

  async function search(u, q0 = {}) {
    const cat = CATEGORIES[q0.category] ? q0.category : null;
    const words = [str(q0.q, 120).trim(), str(q0.creator, 60).trim(), str(q0.hashtag, 40).trim().replace(/^#?(.+)$/, '#$1')].filter((x) => x && x !== '#').join(' ');
    const q = words || CATEGORIES[cat || 'town'].q;
    const range = RANGES[q0.range] !== undefined ? q0.range : '30d', sort = SORTS[LEGACY[q0.sort] || q0.sort] ? LEGACY[q0.sort] || q0.sort : 'popular';
    const pageToken = /^[\w-]{0,60}$/.test(q0.pageToken || '') ? q0.pageToken || '' : '';
    const page = Math.max(1, Math.min(50, Number(q0.page) || 1));
    const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null);
    const from = day(q0.from), to = day(q0.to);
    if (from && to && from > to) throw err(400, 'The start date must be before the end date.');
    const params = { part: 'snippet', type: 'video', q, order: SORTS[sort].api, maxResults: 24, pageToken, safeSearch: 'moderate',
      videoDuration: ['short', 'medium', 'long'].includes(q0.duration) ? q0.duration : q0.duration === 'any' ? undefined : 'short',
      relevanceLanguage: LANGS.includes(q0.lang) ? q0.lang : undefined,
      publishedAfter: from ? `${from}T00:00:00Z` : RANGES[range] ? new Date(Date.now() - RANGES[range] * 86400e3).toISOString().slice(0, 13) + ':00:00Z' : undefined,
      publishedBefore: to ? `${to}T23:59:59Z` : undefined };
    const key = JSON.stringify(params);
    const c = await db.one('SELECT at, body FROM radar_cache WHERE k=$1', [key]);
    let res, cached = null;
    if (c && Date.now() - Date.parse(c.at) < 30 * 60000) { res = JSON.parse(c.body); cached = c.at; }
    else {
      res = await yt(u, 'search', params);
      await db.q('INSERT INTO radar_cache(k,at,body) VALUES($1,$2,$3) ON CONFLICT (k) DO UPDATE SET at=excluded.at, body=excluded.body', [key, now(), JSON.stringify(res)]);
    }
    const ids = (res.items || []).map((x) => x.id?.videoId).filter((x) => VIDEO_ID.test(x || ''));
    if (ids.length && !cached) { const d = await yt(u, 'videos', { part: 'snippet,statistics,contentDetails', id: ids.join(','), maxResults: 50 }); for (const v of d.items || []) await storeVideo(v, 'radar search'); }
    let items = (await Promise.all(ids.map((id) => row(u, id)))).filter(Boolean);
    // ranges the API cannot filter: applied to this page, and said so
    const num = (v) => (v === '' || v == null || isNaN(Number(v)) ? null : Number(v));
    const lim = { minViews: num(q0.minViews), maxViews: num(q0.maxViews), minLikes: num(q0.minLikes), maxLikes: num(q0.maxLikes) };
    const before = items.length;
    items = items.filter((x) => { const v = x.metrics.views.value, l = x.metrics.likes.value;
      return (lim.minViews == null || (v != null && v >= lim.minViews)) && (lim.maxViews == null || (v != null && v <= lim.maxViews)) && (lim.minLikes == null || (l != null && l >= lim.minLikes)) && (lim.maxLikes == null || (l != null && l <= lim.maxLikes)); });
    items = sortPage(items, sort);
    const notes = [];
    if (cached) notes.push(`Cached results from ${new Date(cached).toLocaleString()} (refreshed every 30 minutes to save YouTube quota).`);
    if (SORTS[sort].api !== 'viewCount' || ['least', 'fewest_views', 'fewest_likes', 'oldest', 'engagement', 'comments', 'growing', 'trending', 'likes', 'popular'].includes(sort))
      notes.push(`"${SORTS[sort].label}" orders the ${ids.length} videos on this page; YouTube returned the page ordered by ${SORTS[sort].api === 'date' ? 'date' : SORTS[sort].api === 'relevance' ? 'relevance' : 'view count'}${SORTS[sort].dir === 1 && sort !== 'oldest' ? ' (its search cannot return the least-viewed videos of all YouTube)' : ''}.`);
    if (before !== items.length) notes.push(`${before - items.length} videos on this page are outside your view or like range.`);
    if (sort === 'engagement') notes.push('Engagement = (likes + comments) / views x 100. Shares are not available from the YouTube API; videos with hidden likes or comments are left out of this order, not counted as zero.');
    return { items, query: { q, category: cat, range, sort, from, to, duration: params.videoDuration || 'any', lang: params.relevanceLanguage || null },
      page: { number: page, next: res.nextPageToken || null, prev: res.prevPageToken || null, first: (page - 1) * 24 + 1, last: (page - 1) * 24 + ids.length, total: res.pageInfo?.totalResults ?? null },
      cached, note: notes.join(' ') || null, sorts: Object.fromEntries(Object.entries(SORTS).map(([k, v]) => [k, v.label])), scoreMethod: SCORE_METHOD.name, platforms: { youtube: 'available', tiktok: 'not available (no public search API)', instagram: 'not available (no public search API)' } };
  }

  // ---------------------------------------------------------------- Creator Watchlist (public channels only)
  function parseCreator(input) {
    const t = str(input, 200).trim();
    let m;
    if ((m = t.match(/youtube\.com\/channel\/(UC[\w-]{22})/i)) || (m = t.match(/^(UC[\w-]{22})$/))) return { id: m[1] };
    if ((m = t.match(/youtube\.com\/@([\w.-]{3,30})/i)) || (m = t.match(/^@([\w.-]{3,30})$/))) return { forHandle: `@${m[1]}` };
    if ((m = t.match(/youtube\.com\/(?:user|c)\/([\w.-]{2,40})/i))) return { forUsername: m[1] };
    if (/tiktok\.com|instagram\.com/i.test(t)) throw err(400, 'TikTok and Instagram creators cannot be followed: those platforms have no public API for other people\'s videos. YouTube channels work.');
    throw err(400, 'Paste a YouTube channel link (youtube.com/@name or youtube.com/channel/UC...) or a @handle.');
  }
  async function follow(u, input) {
    const r = await yt(u, 'channels', { part: 'snippet,statistics,contentDetails', ...parseCreator(input) });
    const c = r.items?.[0]; if (!c) throw err(404, 'YouTube has no public channel with that link or handle.');
    const sn = c.snippet || {};
    await db.q('INSERT INTO radar_creators(user_id,channel_id,title,handle,thumb,url,subscribers,uploads,added_at,seen_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (user_id,channel_id) DO UPDATE SET title=excluded.title, thumb=excluded.thumb, subscribers=excluded.subscribers',
      [u.id, c.id, str(sn.title, 120), str(sn.customUrl, 60) || null, sn.thumbnails?.default?.url || null, `https://www.youtube.com/channel/${c.id}`, c.statistics?.hiddenSubscriberCount ? null : intOrNull(c.statistics?.subscriberCount), c.contentDetails?.relatedPlaylists?.uploads || null, now(), now()]);
    await check(u, c.id, true);
    await db.q('UPDATE radar_creators SET seen_at=$1 WHERE user_id=$2 AND channel_id=$3', [now(), u.id, c.id]); // what exists at follow time is not "new"
    return creators(u);
  }
  const unfollow = (u, id) => db.q('DELETE FROM radar_creators WHERE user_id=$1 AND channel_id=$2', [u.id, str(id, 40)]);
  /** newest uploads of followed channels (uploads playlist: 1 quota unit each); stale channels only unless forced */
  async function check(u, only = null, force = false) {
    const list = await db.q('SELECT * FROM radar_creators WHERE user_id=$1' + (only ? ' AND channel_id=$2' : ''), only ? [u.id, only] : [u.id]);
    let added = 0;
    for (const c of list) {
      if (!force && c.last_checked && Date.now() - Date.parse(c.last_checked) < 6 * 3600e3) continue;
      if (!c.uploads) continue;
      const pl = await yt(u, 'playlistItems', { part: 'contentDetails', playlistId: c.uploads, maxResults: 12 });
      const ids = (pl.items || []).map((x) => x.contentDetails?.videoId).filter((x) => VIDEO_ID.test(x || ''));
      if (ids.length) { const known = new Set((await db.q(`SELECT id FROM radar_videos WHERE id IN (${ids.map((_, i) => `$${i + 1}`).join(',')})`, ids)).map((x) => x.id)); added += ids.filter((x) => !known.has(x)).length;
        const d = await yt(u, 'videos', { part: 'snippet,statistics,contentDetails', id: ids.join(','), maxResults: 50 }); for (const v of d.items || []) await storeVideo(v, 'creator watchlist'); }
      await db.q('UPDATE radar_creators SET last_checked=$1 WHERE user_id=$2 AND channel_id=$3', [now(), u.id, c.channel_id]);
    }
    return { checked: list.length, newVideos: added };
  }
  async function creators(u) {
    const list = await db.q('SELECT * FROM radar_creators WHERE user_id=$1 ORDER BY added_at', [u.id]);
    return Promise.all(list.map(async (c) => ({ id: c.channel_id, title: c.title, handle: c.handle, thumb: c.thumb, url: c.url, subscribers: c.subscribers, addedAt: c.added_at, lastChecked: c.last_checked,
      newCount: Number((await db.one('SELECT COUNT(*) AS n FROM radar_videos WHERE channel_id=$1 AND first_seen > $2', [c.channel_id, c.seen_at || c.added_at])).n) })));
  }
  async function creatorVideos(u, id, sort = 'newest') {
    const c = await db.one('SELECT * FROM radar_creators WHERE user_id=$1 AND channel_id=$2', [u.id, str(id, 40)]);
    if (!c) throw err(404, 'You do not follow this creator.');
    const vids = await db.q('SELECT id, first_seen FROM radar_videos WHERE channel_id=$1 ORDER BY published_at DESC LIMIT 50', [c.channel_id]);
    const fresh = new Set(vids.filter((v) => v.first_seen > (c.seen_at || c.added_at)).map((v) => v.id));
    const items = (await Promise.all(vids.map((v) => row(u, v.id)))).filter(Boolean).map((x) => ({ ...x, isNew: fresh.has(x.id) }));
    await db.q('UPDATE radar_creators SET seen_at=$1 WHERE user_id=$2 AND channel_id=$3', [now(), u.id, c.channel_id]);
    return { creator: { id: c.channel_id, title: c.title, url: c.url, lastChecked: c.last_checked }, items: sortPage(items, SORTS[sort] ? sort : 'newest') };
  }
  async function newCount(u) { const r = await creators(u); return r.reduce((a, c) => a + c.newCount, 0); }

  async function saved(u) { const r = await db.q('SELECT video_id FROM radar_saved WHERE user_id=$1 ORDER BY saved_at DESC LIMIT 200', [u.id]); return (await Promise.all(r.map((x) => row(u, x.video_id)))).filter(Boolean); }
  async function save(u, id, b = {}) {
    if (!VIDEO_ID.test(id) || !(await db.one('SELECT id FROM radar_videos WHERE id=$1', [id]))) throw err(404, 'Search for the video first, then save it.');
    const cur = await db.one('SELECT * FROM radar_saved WHERE user_id=$1 AND video_id=$2', [u.id, id]);
    if (cur) await db.q('UPDATE radar_saved SET category=$1, note=$2 WHERE user_id=$3 AND video_id=$4', [str(b.category ?? cur.category, 30) || null, str(b.note ?? cur.note, 600) || null, u.id, id]);
    else await db.q('INSERT INTO radar_saved(user_id,video_id,category,note,saved_at) VALUES($1,$2,$3,$4,$5)', [u.id, id, str(b.category, 30) || null, str(b.note, 600) || null, now()]);
    return row(u, id);
  }
  const unsave = (u, id) => db.q('DELETE FROM radar_saved WHERE user_id=$1 AND video_id=$2', [u.id, id]);

  /** AI reading of the video's public metadata; saved with the reference (private to this member) */
  async function analyzeVideo(u, id) {
    const r = await row(u, id);
    if (!r) throw err(404, 'Search for the video first.');
    const system = 'You analyse the public metadata (title, description, tags, numbers) of a Roblox story short to learn its storytelling pattern. You never invent what you cannot infer: say "unclear" instead. Then you propose an ORIGINAL story idea in the same format that does not copy its script, characters, names, title or exact twist. Reply with JSON only.';
    const user = `Video metadata from the YouTube Data API (the video itself was not watched or downloaded):
Title: ${r.title}
Channel: ${r.channel}
Published: ${r.publishedAt}; length: ${r.durationS ?? 'unknown'} s; views: ${r.metrics.views.value ?? 'unknown'}; likes: ${r.metrics.likes.value ?? 'hidden'}; comments: ${r.metrics.comments.value ?? 'hidden'}
Tags: ${r.tags.join(', ') || 'none'}
Description: ${String(r.description || '').slice(0, 1500)}

Return {"hook": string, "story_idea": string, "structure": string, "character_roles": [string], "environment": string, "scene_sequence": [string], "camera_style": string, "narration_format": string, "ending": string, "confidence": "low"|"medium"|"high", "original_title": string, "original_idea": string}. original_idea: 2-4 sentences, a new "In this town/world" style premise for my own blocky characters, clearly different from the source.`;
    const { text, route } = await chatFor(u, { system, user });
    let j; try { j = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch { throw err(502, 'The AI answer was not usable JSON. Try Analyze again.'); }
    const analysis = { ...j, by: route, at: now(), basis: 'public title, description, tags and counts from the YouTube Data API' };
    await save(u, id, {});
    await db.q('UPDATE radar_saved SET analysis=$1 WHERE user_id=$2 AND video_id=$3', [JSON.stringify(analysis), u.id, id]);
    return row(u, id);
  }
  return { search, saved, save, unsave, analyzeVideo, row, CATEGORIES, follow, unfollow, check, creators, creatorVideos, newCount };
}

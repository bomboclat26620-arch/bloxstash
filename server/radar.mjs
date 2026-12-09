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
CREATE TABLE IF NOT EXISTS radar_cache (k TEXT PRIMARY KEY, at TEXT NOT NULL, body TEXT NOT NULL)`;

export const CATEGORIES = {
  town: { label: 'In This Town', q: 'roblox "in this town" story' },
  world: { label: 'In This World', q: 'roblox "in this world" story' },
  school: { label: 'School Stories', q: 'roblox school story' },
  family: { label: 'Family Stories', q: 'roblox family story' },
  horror: { label: 'Horror Stories', q: 'roblox horror story' },
  mystery: { label: 'Mystery Stories', q: 'roblox mystery story' },
  comedy: { label: 'Comedy Stories', q: 'roblox funny story' },
};
const RANGES = { '24h': 1, '7d': 7, '30d': 30, '90d': 90, '1y': 365, all: null };
const SORTS = { views: 'viewCount', recent: 'date', score: 'viewCount' };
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
      analysis: saved?.analysis ? JSON.parse(saved.analysis) : null, ...analyze(v, obs) };
  }

  async function search(u, q0 = {}) {
    const cat = CATEGORIES[q0.category] ? q0.category : null;
    const q = str(q0.q, 120).trim() || CATEGORIES[cat || 'town'].q;
    const range = RANGES[q0.range] !== undefined ? q0.range : '30d', sort = SORTS[q0.sort] ? q0.sort : 'views';
    const pageToken = /^[\w-]{0,60}$/.test(q0.pageToken || '') ? q0.pageToken || '' : '';
    const params = { part: 'snippet', type: 'video', q, order: SORTS[sort], maxResults: 24, videoDuration: q0.duration === 'any' ? undefined : 'short', pageToken, safeSearch: 'moderate',
      publishedAfter: RANGES[range] ? new Date(Date.now() - RANGES[range] * 86400e3).toISOString().slice(0, 13) + ':00:00Z' : undefined };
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
    if (sort === 'score') items = items.sort((a, b) => (b.score.value ?? -1) - (a.score.value ?? -1));
    return { items, query: { q, category: cat, range, sort }, page: { next: res.nextPageToken || null, prev: res.prevPageToken || null }, cached,
      note: cached ? `Cached results from ${new Date(cached).toLocaleString()} (refreshed every 30 minutes to save YouTube quota).` : null, scoreMethod: SCORE_METHOD.name };
  }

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
  return { search, saved, save, unsave, analyzeVideo, row, CATEGORIES };
}

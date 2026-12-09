// Auto Post (calendar approval + publishing) and Analytics for the online hub. YouTube first:
// - each member connects their own channel with Google OAuth (offline access); tokens are encrypted on the server and
//   never sent to the browser; minimum scopes: upload, read-only channel, read-only analytics (+ revenue if asked for)
// - calendar approval modes: A manual (default), B Auto Allow (entries made automatically, publishing still needs a
//   yes per post), C Auto Allow + approved publishing; every decision goes to approval_history
// - publishing with the official YouTube Data API v3 (resumable upload). A post with a future time is uploaded as
//   private with status.publishAt, so YouTube itself publishes it at that time (no browser timers, and it does not
//   need the render PC to be on at that moment)
// - analytics from the YouTube Analytics API v2 and channel statistics only; anything the API does not return is
//   reported as not available, never estimated (except the clearly labelled RPM estimate the member sets up)
// Instagram and TikTok need their own developer apps (not set up yet): the API says so instead of pretending.
import crypto from 'node:crypto';
import { PLATFORMS } from './workspace.mjs';

export const SOCIAL_SCHEMA = `
CREATE TABLE IF NOT EXISTS social_accounts (user_id TEXT NOT NULL, platform TEXT NOT NULL, account_id TEXT, account_name TEXT, picture TEXT, google_email TEXT, scopes TEXT,
  token TEXT NOT NULL, status TEXT NOT NULL, error TEXT, connected_at TEXT NOT NULL, synced_at TEXT, PRIMARY KEY (user_id, platform));
CREATE TABLE IF NOT EXISTS posts (schedule_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, approval TEXT NOT NULL, mode TEXT NOT NULL, approved_at TEXT, publish_ok INTEGER NOT NULL DEFAULT 0,
  visibility TEXT NOT NULL DEFAULT 'public', state TEXT NOT NULL, external_id TEXT, url TEXT, error TEXT, detail TEXT, attempts INTEGER NOT NULL DEFAULT 0, lease_until TEXT,
  published_at TEXT, video_key TEXT, qa_override INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS posts_state ON posts(state, publish_ok);
CREATE TABLE IF NOT EXISTS post_offers (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, project_id TEXT NOT NULL, video_key TEXT NOT NULL, platforms TEXT NOT NULL, suggested_at TEXT,
  zone TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL, decided_at TEXT, UNIQUE (project_id, video_key));
CREATE TABLE IF NOT EXISTS approval_history (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, project_id TEXT, video_key TEXT, schedule_id TEXT, platform TEXT, scheduled_at TEXT,
  mode TEXT NOT NULL, action TEXT NOT NULL, publish_ok INTEGER NOT NULL DEFAULT 0, job_id TEXT, by_user TEXT, note TEXT, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS approval_history_user ON approval_history(user_id, at);
CREATE TABLE IF NOT EXISTS analytics_snapshots (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, platform TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT, data TEXT NOT NULL, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS analytics_snapshots_k ON analytics_snapshots(user_id, platform, kind, at);
CREATE TABLE IF NOT EXISTS revenue_manual (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, platform TEXT NOT NULL, project_id TEXT, video_ref TEXT, amount REAL NOT NULL, currency TEXT NOT NULL,
  period_start TEXT, period_end TEXT, note TEXT, at TEXT NOT NULL)`;

export const YT_SCOPES = { upload: 'https://www.googleapis.com/auth/youtube.upload', read: 'https://www.googleapis.com/auth/youtube.readonly', analytics: 'https://www.googleapis.com/auth/yt-analytics.readonly', money: 'https://www.googleapis.com/auth/yt-analytics-monetary.readonly' };
export const MODES = { A: 'Manual approval', B: 'Auto Allow', C: 'Auto Allow + approved publishing' };
export const DEFAULT_RULES = { mode: 'A', platforms: ['youtube'], days: [0, 1, 2, 3, 4, 5, 6], times: ['19:00'], maxPerDay: 1, spacingMin: 120, zone: 'Asia/Jakarta', startDate: '', endDate: '', visibility: 'public' };
export const PLATFORM_STATUS = {
  instagram: 'Not available yet: Instagram publishing needs a Meta developer app with Instagram Login (instagram_business_content_publish) and an Instagram professional account. Calendar entries work; posting is by hand.',
  tiktok: 'Not available yet: TikTok publishing needs a TikTok developer app with the Content Posting API. Until TikTok audits that app, it may only post privately (SELF_ONLY). Calendar entries work; posting is by hand.',
};
const VIS = ['public', 'unlisted', 'private'];
const LIVE = ['uploading', 'scheduled', 'published']; // already on (or going to) YouTube
const now = () => new Date().toISOString();
const err = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });
const str = (v, n) => String(v ?? '').trim().slice(0, n);
const num = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const zoneOk = (z) => { if (typeof z !== 'string' || !z) return false; try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; } };
// ---- time zones (same maths as the website's calendar)
const zparts = (d, zone) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]));
export const zday = (d, zone) => { const p = zparts(d, zone); return `${p.year}-${p.month}-${p.day}`; };
export const addDays = (ymd, n) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export function zonedToUtc(ymd, hm, zone) { const [Y, M, D] = ymd.split('-').map(Number), [h, mi] = hm.split(':').map(Number); const want = Date.UTC(Y, M - 1, D, h, mi); let g = want; for (let i = 0; i < 2; i++) { const p = zparts(new Date(g), zone); g += want - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute); } return g; }

export function cleanRules(r = {}, base = DEFAULT_RULES) {
  const o = { ...DEFAULT_RULES, ...base };
  if (MODES[r.mode]) o.mode = r.mode;
  if (Array.isArray(r.platforms)) o.platforms = [...new Set(r.platforms.filter((p) => PLATFORMS[p]))];
  if (Array.isArray(r.days)) { const d = [...new Set(r.days.map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6))]; if (d.length) o.days = d.sort(); }
  if (Array.isArray(r.times)) { const t = [...new Set(r.times.map(String).filter((x) => /^([01]\d|2[0-3]):[0-5]\d$/.test(x)))].sort().slice(0, 12); if (t.length) o.times = t; }
  if ('maxPerDay' in r) o.maxPerDay = num(r.maxPerDay, 1, 10, o.maxPerDay);
  if ('spacingMin' in r) o.spacingMin = num(r.spacingMin, 0, 1440, o.spacingMin);
  if (r.zone && zoneOk(r.zone)) o.zone = r.zone;
  for (const k of ['startDate', 'endDate']) if (k in r) o[k] = /^\d{4}-\d{2}-\d{2}$/.test(r[k]) ? r[k] : '';
  if (VIS.includes(r.visibility)) o.visibility = r.visibility;
  return o;
}

export function makeSocial({ db, enc, dec, store, google, chatFor, prefsGet, testBase = null }) {
  const Y = testBase ? { api: `${testBase}/youtube/v3`, upload: `${testBase}/upload/youtube/v3`, analytics: `${testBase}/v2` }
    : { api: 'https://www.googleapis.com/youtube/v3', upload: 'https://www.googleapis.com/upload/youtube/v3', analytics: 'https://youtubeanalytics.googleapis.com/v2' };
  const id = () => crypto.randomUUID();
  const rulesOf = async (userId) => cleanRules((await prefsGet({ id: userId })).autopost || {});
  async function history(h) {
    await db.q('INSERT INTO approval_history(id,user_id,project_id,video_key,schedule_id,platform,scheduled_at,mode,action,publish_ok,job_id,by_user,note,at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
      [id(), h.userId, h.projectId || null, h.videoKey || null, h.scheduleId || null, h.platform || null, h.at || null, h.mode || 'A', h.action, h.publishOk ? 1 : 0, h.jobId || null, h.by || null, h.note ? str(h.note, 400) : null, now()]);
  }

  // ---------------------------------------------------------------- YouTube API calls
  async function yt(token, url, opt = {}) {
    const r = await fetch(url, { ...opt, headers: { Authorization: `Bearer ${token}`, ...(opt.headers || {}) }, signal: opt.signal || AbortSignal.timeout(opt.timeout || 20000) });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* not JSON */ }
    if (!r.ok) { const e = j?.error; throw err(r.status === 401 ? 'auth' : 502, `YouTube: ${str(e?.message || t || `HTTP ${r.status}`, 300)}`, { status: r.status, reason: e?.errors?.[0]?.reason || e?.status || '' }); }
    return { body: j, headers: r.headers };
  }
  const account = (userId, platform = 'youtube') => db.one('SELECT * FROM social_accounts WHERE user_id=$1 AND platform=$2', [userId, platform]);
  const scopesOf = (a) => String(a?.scopes || '').split(/\s+/).filter(Boolean);
  function accountView(a) {
    if (!a) return null;
    const s = scopesOf(a);
    return { platform: a.platform, accountId: a.account_id, name: a.account_name, picture: a.picture, googleEmail: a.google_email, status: a.status, error: a.error, connectedAt: a.connected_at, syncedAt: a.synced_at,
      permissions: { upload: s.includes(YT_SCOPES.upload), channel: s.includes(YT_SCOPES.read), analytics: s.includes(YT_SCOPES.analytics), revenue: s.includes(YT_SCOPES.money) } };
  }
  /** marks the connection expired and pauses that member's YouTube posts that were waiting to go out */
  async function expire(userId, why) {
    await db.q("UPDATE social_accounts SET status='expired', error=$1 WHERE user_id=$2 AND platform='youtube'", [str(why, 300), userId]);
    await db.q("UPDATE posts SET state='paused', error='YouTube needs reconnecting (Auto Post > Connected accounts).', updated_at=$1 WHERE user_id=$2 AND state IN ('waiting','failed') AND schedule_id IN (SELECT id FROM schedule WHERE user_id=$2 AND platform='youtube')", [now(), userId]);
  }
  async function accessToken(userId, force = false) {
    const a = await account(userId);
    if (!a) throw err(409, 'Connect your YouTube channel first (Auto Post > Connected accounts).');
    if (a.status !== 'connected') throw err(409, 'YouTube permission expired or was removed. Reconnect YouTube in Auto Post; your YouTube posts are paused until then.');
    const t = JSON.parse(dec(a.token));
    if (!force && t.access && t.exp > Date.now() + 60000) return t.access;
    try { const n = await google.refresh(t.refresh); Object.assign(t, { access: n.access, exp: n.exp }); await db.q("UPDATE social_accounts SET token=$1 WHERE user_id=$2 AND platform='youtube'", [enc(JSON.stringify(t)), userId]); return t.access; }
    catch (e) { if (e.code === 401) { await expire(userId, e.message); throw err(409, 'YouTube permission expired or was removed. Reconnect YouTube in Auto Post; your YouTube posts are paused until then.'); } throw e; }
  }
  /** a YouTube call with the member's token; a 401 from YouTube marks the connection expired */
  async function ytFor(userId, url, opt) {
    try { return await yt(await accessToken(userId), url, opt); } catch (e) {
      if (e.code !== 'auth') throw e;
      // the access token was refused: get a fresh one once; if that is refused too, the connection is gone
      try { return await yt(await accessToken(userId, true), url, opt); } catch (e2) { if (e2.code === 'auth') { await expire(userId, e2.message); throw err(409, 'YouTube no longer accepts this connection. Reconnect YouTube in Auto Post.'); } throw e2; }
    }
  }

  // ---------------------------------------------------------------- connected accounts
  async function connectYouTube(userId, who) {
    const t = who.tokens, scopes = String(t.scope || '').split(/\s+/);
    if (!scopes.includes(YT_SCOPES.upload) && !scopes.includes(YT_SCOPES.read)) throw err(400, 'Nothing was connected: the YouTube permissions were not ticked on Google\'s screen. Try again and tick them.');
    if (!t.refresh) throw err(400, 'Google did not give BloxStash lasting access. Remove BloxStash at myaccount.google.com/permissions, then connect again.');
    let ch;
    try { ch = (await yt(t.access, `${Y.api}/channels?part=snippet,statistics&mine=true`)).body?.items?.[0]; }
    catch (e) { throw err(502, `Connected to Google, but YouTube did not answer: ${e.message}`); }
    if (!ch) throw err(400, 'This Google account has no YouTube channel. Create one on YouTube, or connect with the Google account that owns your channel.');
    const tok = enc(JSON.stringify({ access: t.access, refresh: t.refresh, exp: t.exp }));
    await db.q(`INSERT INTO social_accounts(user_id,platform,account_id,account_name,picture,google_email,scopes,token,status,error,connected_at,synced_at) VALUES($1,'youtube',$2,$3,$4,$5,$6,$7,'connected',NULL,$8,$8)
      ON CONFLICT (user_id,platform) DO UPDATE SET account_id=excluded.account_id, account_name=excluded.account_name, picture=excluded.picture, google_email=excluded.google_email, scopes=excluded.scopes, token=excluded.token, status='connected', error=NULL, connected_at=excluded.connected_at, synced_at=excluded.synced_at`,
    [userId, ch.id, str(ch.snippet?.title, 120), str(ch.snippet?.thumbnails?.default?.url, 400) || null, who.email, scopes.join(' '), tok, now()]);
    // the same channel again: posts paused by an expired connection go back to waiting
    await db.q("UPDATE posts SET state='waiting', error=NULL, updated_at=$1 WHERE user_id=$2 AND state='paused'", [now(), userId]);
    await snapshot(userId, 'channel', ch.id, channelNumbers(ch));
    return accountView(await account(userId));
  }
  async function testConnection(userId) {
    const t0 = Date.now(); const ch = (await ytFor(userId, `${Y.api}/channels?part=snippet,statistics&mine=true`)).body?.items?.[0];
    if (!ch) throw err(409, 'YouTube answered, but this account no longer has a channel.');
    await db.q("UPDATE social_accounts SET synced_at=$1, account_name=$2, error=NULL WHERE user_id=$3 AND platform='youtube'", [now(), str(ch.snippet?.title, 120), userId]);
    await snapshot(userId, 'channel', ch.id, channelNumbers(ch));
    return { ok: true, ms: Date.now() - t0, channel: ch.snippet?.title, subscribers: channelNumbers(ch).subscribers };
  }
  async function disconnect(userId) {
    const a = await account(userId); if (!a) return { ok: true };
    try { const t = JSON.parse(dec(a.token)); await google.revoke(t.refresh || t.access); } catch { /* removed here either way */ }
    await db.q("DELETE FROM social_accounts WHERE user_id=$1 AND platform='youtube'", [userId]);
    await db.q("UPDATE posts SET state='paused', error='YouTube was disconnected.', updated_at=$1 WHERE user_id=$2 AND state IN ('waiting','failed') AND schedule_id IN (SELECT id FROM schedule WHERE user_id=$2 AND platform='youtube')", [now(), userId]);
    return { ok: true };
  }

  // ---------------------------------------------------------------- post text per platform (Part 19)
  function defaultMeta(p) {
    const lines = String(p.data.script || '').split('\n').map((l) => l.trim()).filter(Boolean);
    return { title: str(p.data.title, 100), description: str(lines.slice(0, 2).join(' '), 400), hashtags: ['#shorts', '#roblox', '#robloxstory'], source: 'default', at: now() };
  }
  const GUIDE = { youtube: 'a YouTube Shorts title (max 90 characters) and a description', tiktok: 'a TikTok caption (no separate title: put a short hook line first)', instagram: 'an Instagram Reels caption (no separate title: put a short hook line first)' };
  async function writeMeta(u, p, platform) {
    if (!String(p.data.script || '').trim()) throw err(409, 'This project has no story yet.');
    const system = `You write ${PLATFORMS[platform]} post text for an original Roblox-style 3D story short. Write ${GUIDE[platform]}. Natural and honest: no clickbait, no promises the video does not keep, no fake urgency, no spoiling the twist, at most one emoji. Reply with JSON only: {"title": string, "description": string, "hashtags": [3 to 6 strings starting with #]}`;
    const user = `Story title: ${p.data.title}\nFormat: ${p.data.format || ''}\nTone: ${p.data.tone || ''}\nNarration:\n${String(p.data.script).slice(0, 4000)}`;
    const { text, route } = await chatFor(u, { system, user });
    let j; try { j = JSON.parse(String(text).match(/\{[\s\S]*\}/)[0]); } catch { throw err(502, 'The AI did not return post text in the expected form. Try again.'); }
    const tags = (Array.isArray(j.hashtags) ? j.hashtags : []).map((h) => `#${String(h).replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '')}`).filter((h) => h.length > 1).slice(0, 8);
    return { title: str(j.title, 100) || str(p.data.title, 100), description: str(j.description, 2000), hashtags: tags, source: 'ai', by: route, at: now() };
  }
  function cleanMeta(b, old) {
    const tags = (Array.isArray(b.hashtags) ? b.hashtags : String(b.hashtags || '').split(/[\s,]+/)).map((h) => `#${String(h).replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '')}`).filter((h) => h.length > 1).slice(0, 15);
    return { ...(old || {}), title: str(b.title ?? old?.title, 100), description: str(b.description ?? old?.description, 4500), hashtags: tags, source: 'edited', at: now() };
  }

  // ---------------------------------------------------------------- calendar slots (Part 14)
  async function findSlot(userId, platform, rules, after = Date.now() + 30 * 60000, extra = []) {
    const taken = (await db.q("SELECT at_utc FROM schedule WHERE user_id=$1 AND platform=$2 AND state='planned' AND at_utc >= $3", [userId, platform, new Date(after - 2 * 86400e3).toISOString()])).map((r) => Date.parse(r.at_utc)).concat(extra);
    let day = zday(new Date(after), rules.zone);
    for (let i = 0; i < 120; i++, day = addDays(day, 1)) {
      if (rules.endDate && day > rules.endDate) return null;
      if (rules.startDate && day < rules.startDate) continue;
      if (!rules.days.includes(new Date(`${day}T12:00:00Z`).getUTCDay())) continue;
      const d0 = zonedToUtc(day, '00:00', rules.zone), d1 = zonedToUtc(addDays(day, 1), '00:00', rules.zone);
      if (taken.filter((t) => t >= d0 && t < d1).length >= rules.maxPerDay) continue;
      for (const t of rules.times) { const at = zonedToUtc(day, t, rules.zone); if (at >= after && !taken.some((x) => Math.abs(x - at) < Math.max(1, rules.spacingMin) * 60000)) return new Date(at).toISOString(); }
    }
    return null;
  }
  const finalFile = (projectId) => db.one("SELECT * FROM files WHERE project_id=$1 AND name='captioned.mp4' ORDER BY version DESC LIMIT 1", [projectId]);
  async function duplicate(userId, projectId, platform) { return db.one("SELECT s.id FROM schedule s LEFT JOIN posts p ON p.schedule_id=s.id WHERE s.user_id=$1 AND s.project_id=$2 AND s.platform=$3 AND s.state='planned' AND COALESCE(p.state,'calendar') <> 'cancelled'", [userId, projectId, platform]); }
  async function addEntry({ userId, projectId, platform, at, zone, approval, mode, publishOk, visibility, videoKey, by, jobId, note }) {
    if (await duplicate(userId, projectId, platform)) throw err(409, `This video is already on your calendar for ${PLATFORMS[platform]}.`);
    const sid = id();
    await db.q("INSERT INTO schedule(id,user_id,project_id,platform,caption,at_utc,zone,state,created_at,updated_at) VALUES($1,$2,$3,$4,'',$5,$6,'planned',$7,$7)", [sid, userId, projectId, platform, at, zone, now()]);
    const can = publishOk && platform === 'youtube';
    await db.q('INSERT INTO posts(schedule_id,user_id,approval,mode,approved_at,publish_ok,visibility,state,video_key,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$5)', [sid, userId, approval, mode, now(), can ? 1 : 0, VIS.includes(visibility) ? visibility : 'public', can ? 'waiting' : 'calendar', videoKey || null]);
    await history({ userId, projectId, videoKey, scheduleId: sid, platform, at, mode, action: approval === 'auto' ? 'auto-added' : 'approved', publishOk: can, by, jobId, note });
    return sid;
  }
  /** a schedule entry made on the Schedule page by hand gets its post row (manually approved, no publishing yet) */
  async function ensurePost(userId, sid) {
    if (await db.one('SELECT 1 AS x FROM posts WHERE schedule_id=$1', [sid])) return;
    await db.q("INSERT INTO posts(schedule_id,user_id,approval,mode,approved_at,publish_ok,visibility,state,updated_at) VALUES($1,$2,'manual','A',$3,0,'public','calendar',$3)", [sid, userId, now()]);
    const s = await db.one('SELECT * FROM schedule WHERE id=$1', [sid]);
    await history({ userId, projectId: s.project_id, scheduleId: sid, platform: s.platform, at: s.at_utc, mode: 'A', action: 'approved', by: userId, note: 'added on the Schedule page' });
  }

  /** the render PC finished a final video: follow the owner's approval mode (Part 13) */
  async function videoReady(pr, version, jobId) {
    const userId = pr.owner_id, videoKey = `${pr.id}@v${version}`, rules = await rulesOf(userId);
    // a batch can name its own platforms for its videos
    if (Array.isArray(pr.data.postPlatforms) && pr.data.postPlatforms.length) rules.platforms = pr.data.postPlatforms.filter((x) => PLATFORMS[x]);
    if (!rules.platforms.length) return;
    if (await db.one('SELECT 1 AS x FROM post_offers WHERE project_id=$1 AND video_key=$2', [pr.id, videoKey])) return;
    if (rules.mode === 'A') {
      const at = await findSlot(userId, rules.platforms[0], rules);
      await db.q("INSERT INTO post_offers(id,user_id,project_id,video_key,platforms,suggested_at,zone,state,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,'waiting',$8)", [id(), userId, pr.id, videoKey, JSON.stringify(rules.platforms), at, rules.zone, now()]);
      await history({ userId, projectId: pr.id, videoKey, platform: rules.platforms.join(','), at, mode: 'A', action: 'asked', jobId, note: 'waiting for your yes or no' });
      return;
    }
    await db.q("INSERT INTO post_offers(id,user_id,project_id,video_key,platforms,suggested_at,zone,state,created_at,decided_at) VALUES($1,$2,$3,$4,$5,NULL,$6,'auto',$7,$7)", [id(), userId, pr.id, videoKey, JSON.stringify(rules.platforms), rules.zone, now()]);
    const qaFailed = pr.data.qa && pr.data.qa.passed === false;
    for (const platform of rules.platforms) {
      if (await duplicate(userId, pr.id, platform)) continue;
      const at = await findSlot(userId, platform, rules);
      if (!at) { await history({ userId, projectId: pr.id, videoKey, platform, mode: rules.mode, action: 'no-free-slot', jobId, note: 'no time left that fits your posting rules' }); continue; }
      const acc = platform === 'youtube' ? await account(userId) : null;
      const publishOk = rules.mode === 'C' && platform === 'youtube' && acc?.status === 'connected' && !qaFailed;
      const note = rules.mode !== 'C' ? 'Auto Allow: on the calendar, publishing needs your yes' : platform !== 'youtube' ? 'publishing on this platform is not available yet' : qaFailed ? 'quality check failed: not published automatically' : acc?.status !== 'connected' ? 'YouTube not connected: not published' : 'will be published at this time';
      await addEntry({ userId, projectId: pr.id, platform, at, zone: rules.zone, approval: 'auto', mode: rules.mode, publishOk, visibility: rules.visibility, videoKey, jobId, note });
    }
  }
  async function offers(userId) {
    const rows = await db.q("SELECT o.*, p.data FROM post_offers o JOIN projects p ON p.id=o.project_id WHERE o.user_id=$1 AND o.state='waiting' ORDER BY o.created_at DESC LIMIT 50", [userId]);
    const acc = await account(userId);
    return Promise.all(rows.map(async (r) => {
      const d = JSON.parse(r.data), th = await db.one("SELECT path FROM files WHERE project_id=$1 AND name='thumbnail.png' ORDER BY version DESC LIMIT 1", [r.project_id]);
      return { id: r.id, projectId: r.project_id, videoKey: r.video_key, title: d.title, thumb: th ? await store.downloadUrl(th.path, null, 3600).catch(() => null) : null, platforms: JSON.parse(r.platforms), suggestedAt: r.suggested_at, zone: r.zone,
        meta: d.postMeta || {}, qa: d.qa || null, account: acc?.status === 'connected' ? acc.account_name : null, createdAt: r.created_at };
    }));
  }
  async function decideOffer(u, offerId, b) {
    const o = await db.one('SELECT * FROM post_offers WHERE id=$1 AND user_id=$2', [offerId, u.id]);
    if (!o) throw err(404, 'No such request.');
    if (o.state !== 'waiting') throw err(409, 'You already answered this one.');
    if (b.action === 'draft') {
      await db.q("UPDATE post_offers SET state='draft', decided_at=$1 WHERE id=$2", [now(), o.id]);
      await history({ userId: u.id, projectId: o.project_id, videoKey: o.video_key, mode: 'A', action: 'kept-as-draft', by: u.id });
      return { ok: true };
    }
    if (b.action !== 'add') throw err(400, 'Answer add or draft.');
    const platforms = (Array.isArray(b.platforms) ? b.platforms : JSON.parse(o.platforms)).filter((p) => PLATFORMS[p]);
    if (!platforms.length) throw err(400, 'Pick at least one platform.');
    const at = b.at ? new Date(b.at) : o.suggested_at ? new Date(o.suggested_at) : null;
    if (!at || isNaN(at)) throw err(400, 'Pick a date and time.');
    const zone = zoneOk(b.zone) ? b.zone : o.zone;
    const made = [];
    for (const platform of platforms) made.push(await addEntry({ userId: u.id, projectId: o.project_id, platform, at: at.toISOString(), zone, approval: 'manual', mode: 'A', publishOk: !!b.publish, visibility: b.visibility, videoKey: o.video_key, by: u.id }));
    await db.q("UPDATE post_offers SET state='added', decided_at=$1 WHERE id=$2", [now(), o.id]);
    if (b.publish) await runDue(1, u.id).catch(() => {});
    return { ok: true, scheduleIds: made };
  }

  // ---------------------------------------------------------------- per-entry actions on the Schedule page
  async function own(u, sid) {
    const s = await db.one('SELECT * FROM schedule WHERE id=$1 AND user_id=$2', [sid, u.id]); if (!s) throw err(404, 'No such scheduled post.');
    await ensurePost(u.id, sid);
    return { s, post: await db.one('SELECT * FROM posts WHERE schedule_id=$1', [sid]) };
  }
  const studio = (post) => `https://studio.youtube.com/video/${post.external_id}/edit`;
  /** called before the Schedule page edits or deletes an entry: once it is on YouTube, YouTube Studio is the place */
  async function guardEdit(u, sid) {
    const p = await db.one('SELECT * FROM posts WHERE schedule_id=$1 AND user_id=$2', [sid, u.id]);
    if (p && LIVE.includes(p.state)) throw err(409, p.state === 'uploading' ? 'This post is uploading to YouTube right now.' : `This video is already on YouTube (${p.state === 'scheduled' ? 'scheduled there' : 'published'}). Change or remove it in YouTube Studio: ${studio(p)}`);
  }
  async function setPublish(u, sid, b) {
    const { s, post } = await own(u, sid);
    if (LIVE.includes(post.state)) throw err(409, 'This post is already on YouTube.');
    if (b.allow && s.platform !== 'youtube') throw err(409, PLATFORM_STATUS[s.platform]);
    const vis = VIS.includes(b.visibility) ? b.visibility : post.visibility;
    if (b.allow) {
      const acc = await account(u.id); if (acc?.status !== 'connected') throw err(409, 'Connect your YouTube channel first (Auto Post > Connected accounts).');
      await db.q("UPDATE posts SET publish_ok=1, visibility=$1, state='waiting', error=NULL, attempts=0, qa_override=$2, updated_at=$3 WHERE schedule_id=$4", [vis, b.qaOverride ? 1 : 0, now(), sid]);
    } else await db.q("UPDATE posts SET publish_ok=0, visibility=$1, state='calendar', error=NULL, updated_at=$2 WHERE schedule_id=$3", [vis, now(), sid]);
    await history({ userId: u.id, projectId: s.project_id, scheduleId: sid, platform: s.platform, at: s.at_utc, mode: post.mode, action: b.allow ? 'publishing-allowed' : 'publishing-withdrawn', publishOk: !!b.allow, by: u.id, note: b.allow ? `visibility ${vis}${b.qaOverride ? ', quality check warning accepted' : ''}` : null });
    if (b.allow) await runDue(1, u.id, sid).catch(() => {});
    return postView(await db.one('SELECT * FROM posts WHERE schedule_id=$1', [sid]));
  }
  async function publishNow(u, sid, b) {
    const { s, post } = await own(u, sid);
    if (LIVE.includes(post.state)) throw err(409, 'This post is already on YouTube.');
    if (s.platform !== 'youtube') throw err(409, PLATFORM_STATUS[s.platform]);
    if (!(await finalFile(s.project_id))) throw err(409, 'The finished video is not ready yet.');
    await db.q('UPDATE schedule SET at_utc=$1, updated_at=$1 WHERE id=$2', [now(), sid]);
    await setPublish(u, sid, { allow: true, visibility: b.visibility, qaOverride: b.qaOverride });
    await history({ userId: u.id, projectId: s.project_id, scheduleId: sid, platform: s.platform, at: now(), mode: post.mode, action: 'publish-now', publishOk: true, by: u.id });
    return postView(await db.one('SELECT * FROM posts WHERE schedule_id=$1', [sid]));
  }
  async function toDraft(u, sid) {
    const { s, post } = await own(u, sid);
    if (LIVE.includes(post.state)) throw err(409, `This video is already on YouTube. Remove it in YouTube Studio: ${studio(post)}`);
    await db.q('DELETE FROM posts WHERE schedule_id=$1', [sid]); await db.q('DELETE FROM schedule WHERE id=$1', [sid]);
    await history({ userId: u.id, projectId: s.project_id, scheduleId: sid, platform: s.platform, at: s.at_utc, mode: post.mode, action: 'returned-to-draft', by: u.id });
    return { ok: true };
  }
  async function cancelled(u, sid, state) { // the Schedule page cancelled or restored an entry
    const post = await db.one('SELECT * FROM posts WHERE schedule_id=$1', [sid]); if (!post) return;
    const s = await db.one('SELECT * FROM schedule WHERE id=$1', [sid]);
    if (state === 'cancelled') await db.q("UPDATE posts SET state='cancelled', updated_at=$1 WHERE schedule_id=$2", [now(), sid]);
    else await db.q('UPDATE posts SET state=$1, updated_at=$2 WHERE schedule_id=$3', [post.publish_ok ? 'waiting' : 'calendar', now(), sid]);
    await history({ userId: u.id, projectId: s.project_id, scheduleId: sid, platform: s.platform, at: s.at_utc, mode: post.mode, action: state === 'cancelled' ? 'cancelled' : 'restored', publishOk: !!post.publish_ok, by: u.id });
  }
  function postView(p) {
    if (!p) return { approval: 'manual', mode: 'A', publishOk: false, state: 'calendar' };
    return { approval: p.approval, mode: p.mode, approvedAt: p.approved_at, publishOk: !!p.publish_ok, visibility: p.visibility, state: p.state, externalId: p.external_id, url: p.url, error: p.error, detail: p.detail, publishedAt: p.published_at, studio: p.external_id ? studio(p) : null };
  }
  async function postsFor(ids) {
    if (!ids.length) return {};
    const rows = await db.q(`SELECT * FROM posts WHERE schedule_id IN (${ids.map((_, i) => `$${i + 1}`).join(',')})`, ids);
    return Object.fromEntries(ids.map((x) => [x, postView(rows.find((r) => r.schedule_id === x))]));
  }

  // ---------------------------------------------------------------- publishing (Part 15, YouTube adapter)
  async function publishYouTube(row) {
    const pr = await db.one('SELECT * FROM projects WHERE id=$1', [row.project_id]); const p = { ...pr, data: JSON.parse(pr.data) };
    const f = await finalFile(row.project_id); if (!f) return { wait: 'Waiting for the finished video.' };
    if (p.data.qa?.passed === false && !Number(row.qa_override)) return { hold: 'The quality check failed, so it is not posted automatically. Re-render it, or press Publish Now and accept the warning.' };
    const at = Date.parse(row.at_utc), soon = at - Date.now() < 10 * 60000;
    if (!soon && row.visibility !== 'public') return { wait: `Uploads at ${new Date(at).toISOString()} (YouTube can only schedule public videos ahead of time).` };
    let meta = p.data.postMeta?.youtube;
    if (!meta) { try { meta = await writeMeta({ id: row.user_id }, p, 'youtube'); } catch { meta = defaultMeta(p); } p.data.postMeta = { ...(p.data.postMeta || {}), youtube: meta }; await db.q('UPDATE projects SET data=$1 WHERE id=$2', [JSON.stringify(p.data), p.id]); }
    const status = soon ? { privacyStatus: row.visibility } : { privacyStatus: 'private', publishAt: new Date(at).toISOString() };
    const desc = [meta.description, (meta.hashtags || []).join(' ')].filter(Boolean).join('\n\n');
    const resource = { snippet: { title: meta.title || p.data.title, description: desc.slice(0, 5000), tags: (meta.hashtags || []).map((h) => h.replace(/^#/, '')).slice(0, 30), categoryId: '20' }, status: { ...status, selfDeclaredMadeForKids: false } };
    const dl = await fetch(await store.downloadUrl(f.path, null, 600), { signal: AbortSignal.timeout(30000) });
    if (!dl.ok) throw err(502, `Could not read the finished video from storage (HTTP ${dl.status}).`);
    const video = Buffer.from(await dl.arrayBuffer());
    const init = await ytFor(row.user_id, `${Y.upload}/videos?uploadType=resumable&part=snippet,status`, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Length': String(video.length), 'X-Upload-Content-Type': 'video/mp4' }, body: JSON.stringify(resource) });
    const session = init.headers.get('location'); if (!session) throw err(502, 'YouTube did not open an upload session.');
    const up = await ytFor(row.user_id, session, { method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, body: video, timeout: 50000 });
    const v = up.body; if (!v?.id) throw err(502, 'YouTube finished the upload without a video id.');
    const notes = [];
    const th = await db.one("SELECT * FROM files WHERE project_id=$1 AND name='thumbnail.png' ORDER BY version DESC LIMIT 1", [row.project_id]);
    if (th) {
      try { const img = Buffer.from(await (await fetch(await store.downloadUrl(th.path, null, 600))).arrayBuffer()); await ytFor(row.user_id, `${Y.upload}/thumbnails/set?videoId=${v.id}`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: img }); notes.push('thumbnail set'); }
      catch (e) { notes.push(`thumbnail not set (${str(e.message, 160)})`); }
    }
    const got = v.status?.privacyStatus;
    if (soon && row.visibility !== 'private' && got === 'private') notes.push('YouTube kept it private: Google locks uploads from API projects that have not passed the YouTube API audit');
    return { externalId: v.id, url: `https://www.youtube.com/shorts/${v.id}`, state: soon ? 'published' : 'scheduled', detail: [soon ? `uploaded as ${got || row.visibility}` : 'YouTube publishes it at the scheduled time', ...notes].join('; ') };
  }
  /** due work: uploads that have permission and a finished video; checks scheduled ones after their time. Called by
   *  the render PC every minute, by Publish Now, and once a day by Vercel Cron as a backstop. */
  async function runDue(limit = 2, userId = null, onlySid = null) {
    const t = now(), soon = new Date(Date.now() + 10 * 60000).toISOString(), retryAfter = new Date(Date.now() - 5 * 60000).toISOString();
    // an upload that stopped half-way is never retried on its own (it might be on YouTube already): it is marked for a look
    await db.q("UPDATE posts SET state='failed', attempts=3, error='The upload was interrupted. Check YouTube Studio before trying again, so the video is not posted twice.', updated_at=$1 WHERE state='uploading' AND lease_until < $1", [t]);
    const args = [soon, retryAfter, limit]; let extra = '';
    if (userId) { args.push(userId); extra += ` AND p.user_id=$${args.length}`; }
    if (onlySid) { args.push(onlySid); extra += ` AND p.schedule_id=$${args.length}`; }
    const rows = await db.q(`SELECT p.*, s.project_id, s.platform, s.at_utc FROM posts p JOIN schedule s ON s.id=p.schedule_id
      WHERE p.publish_ok=1 AND s.state='planned' AND s.platform='youtube' AND (p.state='waiting' OR (p.state='failed' AND p.attempts < 3 AND p.updated_at < $2))
      AND (p.visibility='public' OR s.at_utc <= $1) AND EXISTS (SELECT 1 FROM files f WHERE f.project_id=s.project_id AND f.name='captioned.mp4')${extra} ORDER BY s.at_utc LIMIT $3`, args);
    const out = [];
    for (const row of rows) {
      const lease = await db.q("UPDATE posts SET state='uploading', lease_until=$1, attempts=attempts+1, updated_at=$2 WHERE schedule_id=$3 AND state IN ('waiting','failed') RETURNING schedule_id", [new Date(Date.now() + 5 * 60000).toISOString(), t, row.schedule_id]);
      if (!lease.length) continue;
      try {
        const r = await publishYouTube(row);
        if (r.wait || r.hold) await db.q('UPDATE posts SET state=$1, attempts=attempts-1, error=$2, lease_until=NULL, updated_at=$3 WHERE schedule_id=$4', [r.hold ? 'held' : 'waiting', r.wait || r.hold, now(), row.schedule_id]);
        else {
          await db.q('UPDATE posts SET state=$1, external_id=$2, url=$3, detail=$4, error=NULL, lease_until=NULL, published_at=$5, updated_at=$5 WHERE schedule_id=$6', [r.state, r.externalId, r.url, str(r.detail, 600), now(), row.schedule_id]);
          await history({ userId: row.user_id, projectId: row.project_id, videoKey: row.video_key, scheduleId: row.schedule_id, platform: 'youtube', at: row.at_utc, mode: row.mode, action: r.state === 'scheduled' ? 'uploaded-scheduled' : 'published', publishOk: true, note: `${r.externalId}: ${r.detail}` });
        }
        out.push({ id: row.schedule_id, ...r });
      } catch (e) {
        const paused = /reconnect|Connect your YouTube/i.test(e.message);
        await db.q('UPDATE posts SET state=$1, error=$2, lease_until=NULL, updated_at=$3 WHERE schedule_id=$4', [paused ? 'paused' : 'failed', str(e.message, 600), now(), row.schedule_id]);
        await history({ userId: row.user_id, projectId: row.project_id, scheduleId: row.schedule_id, platform: 'youtube', at: row.at_utc, mode: row.mode, action: 'publish-failed', publishOk: true, note: e.message });
        out.push({ id: row.schedule_id, error: e.message });
      }
    }
    return out;
  }
  /** scheduled uploads whose time has passed: ask YouTube whether they went public (1 quota unit per 50 videos) */
  async function checkScheduled() {
    const rows = await db.q("SELECT p.*, s.at_utc FROM posts p JOIN schedule s ON s.id=p.schedule_id WHERE p.state='scheduled' AND s.at_utc < $1 LIMIT 50", [now()]);
    const byUser = {}; for (const r of rows) (byUser[r.user_id] ||= []).push(r);
    for (const [userId, list] of Object.entries(byUser)) {
      try {
        const items = (await ytFor(userId, `${Y.api}/videos?part=status&id=${list.map((r) => r.external_id).join(',')}`)).body?.items || [];
        for (const r of list) {
          const v = items.find((x) => x.id === r.external_id);
          if (!v) await db.q("UPDATE posts SET state='failed', error='YouTube no longer has this video (removed in YouTube Studio?).', updated_at=$1 WHERE schedule_id=$2", [now(), r.schedule_id]);
          else if (v.status?.privacyStatus === 'public') await db.q("UPDATE posts SET state='published', detail=$1, updated_at=$2 WHERE schedule_id=$3", [`${r.detail || ''}; went public on YouTube`.replace(/^; /, ''), now(), r.schedule_id]);
          else if (['rejected', 'failed'].includes(v.status?.uploadStatus)) await db.q("UPDATE posts SET state='failed', error=$1, updated_at=$2 WHERE schedule_id=$3", [`YouTube ${v.status.uploadStatus} the video: ${v.status.rejectionReason || v.status.failureReason || ''}`, now(), r.schedule_id]);
        }
      } catch { /* the next tick asks again */ }
    }
  }
  async function tick() { const done = await runDue(2); await checkScheduled(); return { ran: done.length }; }

  // ---------------------------------------------------------------- Auto Post page data
  async function notices(userId) {
    const out = [];
    const a = await account(userId);
    if (a && a.status !== 'connected') out.push({ level: 'bad', text: 'YouTube needs reconnecting. Your YouTube posts are paused until then.' });
    const n = await db.q("SELECT state, COUNT(*) AS n FROM posts WHERE user_id=$1 AND state IN ('paused','failed','held') GROUP BY state", [userId]);
    for (const r of n) out.push({ level: 'bad', text: `${r.n} post${Number(r.n) === 1 ? '' : 's'} ${r.state === 'paused' ? 'paused' : r.state === 'held' ? 'held back by a failed quality check' : 'failed to publish'}: see Schedule.` });
    const w = Number((await db.one("SELECT COUNT(*) AS n FROM post_offers WHERE user_id=$1 AND state='waiting'", [userId])).n);
    if (w) out.push({ level: 'warn', text: `${w} finished video${w === 1 ? ' is' : 's are'} waiting for your yes or no in Auto Post.` });
    return out;
  }
  async function historyList(userId, limit = 200) {
    const rows = await db.q('SELECT h.*, p.data FROM approval_history h LEFT JOIN projects p ON p.id=h.project_id WHERE h.user_id=$1 ORDER BY h.at DESC LIMIT $2', [userId, limit]);
    return rows.map((r) => ({ at: r.at, action: r.action, mode: r.mode, modeName: MODES[r.mode], platform: r.platform, scheduledAt: r.scheduled_at, publishOk: !!r.publish_ok, title: r.data ? JSON.parse(r.data).title : null, projectId: r.project_id, videoKey: r.video_key, scheduleId: r.schedule_id, jobId: r.job_id, byYou: !!r.by_user, note: r.note }));
  }

  // ---------------------------------------------------------------- analytics (Parts 16-18)
  function channelNumbers(ch) { const s = ch.statistics || {}; return { subscribers: s.hiddenSubscriberCount ? null : s.subscriberCount != null ? Number(s.subscriberCount) : null, views: s.viewCount != null ? Number(s.viewCount) : null, videos: s.videoCount != null ? Number(s.videoCount) : null, title: ch.snippet?.title || null }; }
  /** keeps one snapshot per item per hour (a newer sync in the same hour replaces it) */
  async function snapshot(userId, kind, ref, data) {
    const hour = now().slice(0, 13);
    const last = await db.one('SELECT id, at FROM analytics_snapshots WHERE user_id=$1 AND platform=$2 AND kind=$3 AND ref=$4 ORDER BY at DESC LIMIT 1', [userId, 'youtube', kind, ref]);
    if (last && last.at.slice(0, 13) === hour) await db.q('UPDATE analytics_snapshots SET data=$1, at=$2 WHERE id=$3', [JSON.stringify(data), now(), last.id]);
    else await db.q('INSERT INTO analytics_snapshots(id,user_id,platform,kind,ref,data,at) VALUES($1,$2,$3,$4,$5,$6,$7)', [id(), userId, 'youtube', kind, ref, JSON.stringify(data), now()]);
  }
  const rowsOf = (rep) => (rep?.rows || []).map((r) => Object.fromEntries((rep.columnHeaders || []).map((h, i) => [h.name, r[i]])));
  async function report(userId, params) { return (await ytFor(userId, `${Y.analytics}/reports?${new URLSearchParams({ ids: 'channel==MINE', ...params })}`)).body; }
  const METRICS = 'views,likes,comments,shares,estimatedMinutesWatched,subscribersGained,subscribersLost';
  const VMETRICS = 'views,likes,comments,shares,estimatedMinutesWatched,subscribersGained';
  const unavailable = (e) => ({ available: false, reason: e.code === 409 ? e.message : e.status === 403 ? 'YouTube did not allow this report for this channel or connection.' : str(e.message, 240) });
  async function range(userId, period, from, to) {
    const end = new Date().toISOString().slice(0, 10);
    if (period === 'custom') { if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw err(400, 'Pick a start and an end date.'); return { start: from, end: to }; }
    const days = { '7d': 7, '28d': 28, '30d': 30, '90d': 90 }[period];
    if (days) return { start: addDays(end, -(days - 1)), end };
    const a = await account(userId); const ch = (await ytFor(userId, `${Y.api}/channels?part=snippet&mine=true`)).body?.items?.[0];
    return { start: (ch?.snippet?.publishedAt || a?.connected_at || '2005-04-23').slice(0, 10), end };
  }
  async function overview(userId, { period = '28d', from, to, refresh = false } = {}) {
    const a = await account(userId);
    const platforms = { youtube: a ? { connected: a.status === 'connected', account: accountView(a) } : { connected: false }, instagram: { connected: false, note: PLATFORM_STATUS.instagram }, tiktok: { connected: false, note: PLATFORM_STATUS.tiktok } };
    if (!a || a.status !== 'connected') return { platforms, youtube: null };
    const { start, end } = await range(userId, period, from, to);
    const ref = `report:${start}:${end}`;
    if (!refresh) { const c = await db.one("SELECT data, at FROM analytics_snapshots WHERE user_id=$1 AND platform='youtube' AND kind='report' AND ref=$2 ORDER BY at DESC LIMIT 1", [userId, ref]); if (c && Date.now() - Date.parse(c.at) < 30 * 60000) return { platforms, youtube: { ...JSON.parse(c.data), cachedAt: c.at } }; }
    const perms = accountView(a).permissions;
    const ch = (await ytFor(userId, `${Y.api}/channels?part=snippet,statistics&mine=true`)).body?.items?.[0];
    const channel = ch ? channelNumbers(ch) : null;
    if (ch) await snapshot(userId, 'channel', ch.id, channel);
    const out = { start, end, fetchedAt: now(), source: 'YouTube Analytics API v2 + YouTube Data API v3', currency: 'USD', channel, totals: null, daily: null, videos: null, revenue: null };
    if (!perms.analytics) out.totals = out.daily = out.videos = { available: false, reason: 'The YouTube Analytics permission was not granted. Use Refresh permissions in Auto Post.' };
    else {
      try { out.totals = { available: true, ...(rowsOf(await report(userId, { startDate: start, endDate: end, metrics: METRICS }))[0] || {}) }; } catch (e) { out.totals = unavailable(e); }
      try { out.daily = { available: true, rows: rowsOf(await report(userId, { startDate: start, endDate: end, metrics: 'views,likes,subscribersGained,subscribersLost', dimensions: 'day', sort: 'day' })) }; } catch (e) { out.daily = unavailable(e); }
      try {
        const rows = rowsOf(await report(userId, { startDate: start, endDate: end, metrics: VMETRICS, dimensions: 'video', sort: '-views', maxResults: '200' }));
        out.videos = { available: true, rows };
      } catch (e) { out.videos = unavailable(e); }
    }
    if (!perms.revenue) out.revenue = { available: false, reason: 'Revenue was not requested. Use Refresh permissions in Auto Post and tick "Include revenue" (YouTube only returns it for monetised channels).' };
    else {
      try {
        const total = rowsOf(await report(userId, { startDate: start, endDate: end, metrics: 'estimatedRevenue', currency: 'USD' }))[0] || {};
        const daily = rowsOf(await report(userId, { startDate: start, endDate: end, metrics: 'estimatedRevenue', dimensions: 'day', sort: 'day', currency: 'USD' }));
        const byVideo = rowsOf(await report(userId, { startDate: start, endDate: end, metrics: 'estimatedRevenue', dimensions: 'video', sort: '-estimatedRevenue', maxResults: '200', currency: 'USD' }));
        out.revenue = { available: true, total: total.estimatedRevenue ?? null, daily, byVideo };
      } catch (e) { out.revenue = { ...unavailable(e), reason: e.status === 403 ? 'YouTube did not return revenue: the channel is probably not in the YouTube Partner Program, or this Google account may not see its revenue.' : unavailable(e).reason }; }
    }
    // titles and thumbnails of the top videos, and which ones BloxStash posted
    if (out.videos?.available && out.videos.rows.length) {
      const ids = out.videos.rows.slice(0, 50).map((r) => r.video);
      try {
        const items = (await ytFor(userId, `${Y.api}/videos?part=snippet,statistics&id=${ids.join(',')}`)).body?.items || [];
        const ours = await db.q("SELECT external_id, schedule_id FROM posts WHERE user_id=$1 AND external_id IS NOT NULL", [userId]);
        const sched = ours.length ? await db.q(`SELECT id, project_id FROM schedule WHERE id IN (${ours.map((_, i) => `$${i + 1}`).join(',')})`, ours.map((o) => o.schedule_id)) : [];
        for (const r of out.videos.rows) {
          const v = items.find((x) => x.id === r.video); const o = ours.find((x) => x.external_id === r.video);
          Object.assign(r, { title: v?.snippet?.title || null, thumb: v?.snippet?.thumbnails?.medium?.url || v?.snippet?.thumbnails?.default?.url || null, publishedAt: v?.snippet?.publishedAt || null, lifetime: v?.statistics ? { views: Number(v.statistics.viewCount ?? NaN), likes: v.statistics.likeCount != null ? Number(v.statistics.likeCount) : null, comments: v.statistics.commentCount != null ? Number(v.statistics.commentCount) : null } : null, bloxstash: o ? sched.find((s) => s.id === o.schedule_id)?.project_id || true : null });
          if (o && v?.statistics) await snapshot(userId, 'video', r.video, r.lifetime);
          const rv = out.revenue?.available ? out.revenue.byVideo.find((x) => x.video === r.video) : null;
          r.estimatedRevenue = out.revenue?.available ? (rv ? rv.estimatedRevenue : 0) : null;
        }
      } catch { /* the numbers above stay; titles are missing */ }
    }
    await db.q("UPDATE social_accounts SET synced_at=$1 WHERE user_id=$2 AND platform='youtube'", [now(), userId]);
    await snapshot(userId, 'report', ref, out);
    return { platforms, youtube: out };
  }
  async function subscriberHistory(userId) {
    const rows = await db.q("SELECT data, at FROM analytics_snapshots WHERE user_id=$1 AND platform='youtube' AND kind='channel' ORDER BY at", [userId]);
    return rows.map((r) => ({ at: r.at, ...JSON.parse(r.data) }));
  }
  async function videoDetail(userId, videoId, { period = '28d', from, to } = {}) {
    if (!/^[\w-]{6,20}$/.test(videoId)) throw err(400, 'Bad video id.');
    const a = await account(userId); if (!a || a.status !== 'connected') throw err(409, 'Connect YouTube first.');
    const v = (await ytFor(userId, `${Y.api}/videos?part=snippet,statistics,status&id=${videoId}`)).body?.items?.[0];
    if (!v || v.snippet?.channelId !== a.account_id) throw err(404, 'This video is not on your connected channel.');
    const { start, end } = await range(userId, period, from, to);
    const perms = accountView(a).permissions;
    let daily, revenue;
    try { daily = { available: true, rows: rowsOf(await report(userId, { startDate: start, endDate: end, metrics: VMETRICS, dimensions: 'day', sort: 'day', filters: `video==${videoId}` })) }; } catch (e) { daily = unavailable(e); }
    if (!perms.revenue) revenue = { available: false, reason: 'Revenue was not requested for this connection.' };
    else { try { revenue = { available: true, rows: rowsOf(await report(userId, { startDate: start, endDate: end, metrics: 'estimatedRevenue', dimensions: 'day', sort: 'day', filters: `video==${videoId}`, currency: 'USD' })) }; } catch (e) { revenue = { ...unavailable(e), reason: e.status === 403 ? 'YouTube did not return revenue for this video (channel not monetised, or no access).' : unavailable(e).reason }; } }
    const s = v.statistics || {};
    const snaps = (await db.q("SELECT data, at FROM analytics_snapshots WHERE user_id=$1 AND platform='youtube' AND kind='video' AND ref=$2 ORDER BY at", [userId, videoId])).map((r) => ({ at: r.at, ...JSON.parse(r.data) }));
    const post = await db.one('SELECT schedule_id FROM posts WHERE user_id=$1 AND external_id=$2', [userId, videoId]);
    const proj = post ? (await db.one('SELECT project_id FROM schedule WHERE id=$1', [post.schedule_id]))?.project_id : null;
    return { id: videoId, title: v.snippet?.title, thumb: v.snippet?.thumbnails?.high?.url || v.snippet?.thumbnails?.default?.url || null, publishedAt: v.snippet?.publishedAt, privacy: v.status?.privacyStatus,
      lifetime: { views: s.viewCount != null ? Number(s.viewCount) : null, likes: s.likeCount != null ? Number(s.likeCount) : null, comments: s.commentCount != null ? Number(s.commentCount) : null },
      start, end, daily, revenue, currency: 'USD', snapshots: snaps, account: a.account_name, source: 'YouTube Data API v3 (lifetime counts) + YouTube Analytics API v2 (daily)', fetchedAt: now(), projectId: proj, url: `https://www.youtube.com/watch?v=${videoId}` };
  }
  // ---- revenue the member enters by hand (never mixed with API numbers)
  async function manualList(userId) { return (await db.q('SELECT * FROM revenue_manual WHERE user_id=$1 ORDER BY COALESCE(period_end, at) DESC', [userId])).map((r) => ({ id: r.id, platform: r.platform, projectId: r.project_id, videoRef: r.video_ref, amount: Number(r.amount), currency: r.currency, periodStart: r.period_start, periodEnd: r.period_end, note: r.note, at: r.at })); }
  async function manualAdd(userId, b) {
    const amount = Number(b.amount); if (!Number.isFinite(amount) || amount < 0 || amount > 1e9) throw err(400, 'Enter the amount as a number.');
    const currency = str(b.currency, 3).toUpperCase(); if (!/^[A-Z]{3}$/.test(currency)) throw err(400, 'Currency is a 3-letter code, like USD or IDR.');
    if (!PLATFORMS[b.platform]) throw err(400, 'Pick a platform.');
    const d = (x) => (/^\d{4}-\d{2}-\d{2}$/.test(x || '') ? x : null);
    await db.q('INSERT INTO revenue_manual(id,user_id,platform,project_id,video_ref,amount,currency,period_start,period_end,note,at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [id(), userId, b.platform, str(b.projectId, 60) || null, str(b.videoRef, 200) || null, amount, currency, d(b.periodStart), d(b.periodEnd), str(b.note, 300) || null, now()]);
    return manualList(userId);
  }
  const manualDelete = (userId, rid) => db.q('DELETE FROM revenue_manual WHERE id=$1 AND user_id=$2', [rid, userId]);

  return { duplicate, accountView, account, connectYouTube, testConnection, disconnect, writeMeta, cleanMeta, defaultMeta, findSlot, videoReady, offers, decideOffer, ensurePost, guardEdit, setPublish, publishNow, toDraft, cancelled, postsFor, runDue, tick, notices, historyList, overview, subscriberHistory, videoDetail, manualList, manualAdd, manualDelete, rulesOf };
}

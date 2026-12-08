// Auto Post: accounts, posts (drafts / scheduled / published), publishing jobs, history, settings and the scheduler.
// The scheduler runs inside this local worker: it only publishes while the worker process runs on this computer.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cfg, load, save, settings, DEFAULT_SETTINGS, jakartaToUtc, TZ } from './config.js';
import { PLATFORMS, startAuth, finishAuth, verify, disconnect, accounts, accessToken } from './oauth.js';
import { publishYouTube, publishTikTok, publishInstagram, tiktokCreatorInfo } from './publishers.js';
import { getDownload } from '../downloads.js';
import { projectDir, now, httpErr, readJSON, ENGINE } from '../projects.js';

const posts = () => load('posts', []);
const savePosts = (p) => save('posts', p);
const history = () => load('history', []);
const notify = (msg, kind = 'info') => { const n = load('notifications', []); n.unshift({ at: now(), msg, kind }); save('notifications', n.slice(0, 100)); };
const running = new Set(); // `${postId}:${platform}` currently publishing in this process
let lastTick = null;

const DONE = (s) => /^(published|scheduled-on-platform|uploaded|posted privately|processing at TikTok)/.test(s || '');

function getPost(id) { const p = posts().find((x) => x.id === id); if (!p) throw httpErr(404, 'post not found'); return p; }
function updatePost(id, fn) { const all = posts(); const i = all.findIndex((x) => x.id === id); if (i < 0) throw httpErr(404, 'post not found'); fn(all[i]); all[i].updatedAt = now(); all[i].state = overall(all[i]); savePosts(all); return all[i]; }
function overall(p) {
  if (p.state === 'cancelled') return 'cancelled';
  const en = Object.entries(p.platforms).filter(([, x]) => x.enabled);
  if (!en.length) return 'draft';
  const st = en.map(([, x]) => x.status || 'ready');
  if (st.some((s) => s === 'publishing')) return 'publishing';
  if (st.every((s) => DONE(s))) return 'published';
  if (st.some((s) => s === 'failed' || s === 'interrupted')) return st.some((s) => DONE(s)) ? 'partial' : 'failed';
  if (p.scheduledAt && p.approved) return 'scheduled';
  return p.state === 'draft' || !p.approved ? 'draft' : 'ready';
}

const CLEAN = {
  youtube: (m = {}) => ({ title: String(m.title || '').slice(0, 100), description: String(m.description || '').slice(0, 5000), tags: (Array.isArray(m.tags) ? m.tags : String(m.tags || '').split(',')).map((t) => String(t).trim().replace(/^#/, '')).filter(Boolean).slice(0, 30), visibility: ['private', 'unlisted', 'public'].includes(m.visibility) ? m.visibility : 'private', thumbnail: m.thumbnail !== false }),
  tiktok: (m = {}) => ({ title: String(m.title || '').slice(0, 2200), privacy: ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'].includes(m.privacy) ? m.privacy : 'SELF_ONLY', disableComment: !!m.disableComment, disableDuet: !!m.disableDuet, disableStitch: !!m.disableStitch }),
  instagram: (m = {}) => ({ caption: String(m.caption || '').slice(0, 2200), shareToFeed: m.shareToFeed !== false }),
};

function validateVideo(p) {
  let d;
  try { d = getDownload(p.downloadId); } catch { throw httpErr(409, 'The selected video is no longer in the Download library.'); }
  if (!d.qa?.passed) throw httpErr(409, 'The selected video did not pass quality checks.');
  const f = d.files.captioned;
  if (!f) throw httpErr(409, 'The final MP4 file is missing.');
  return { d, file: path.join(projectDir(d.projectId), f.rel), thumb: d.files.thumbnail ? path.join(projectDir(d.projectId), d.files.thumbnail.rel) : null };
}
function validateMeta(platform, m, d) {
  if (platform === 'youtube' && !m.title.trim()) throw httpErr(400, 'YouTube needs a title.');
  if (platform === 'youtube' && d.duration > 180) throw httpErr(400, 'YouTube Shorts must be 3 minutes or shorter.');
  if (platform === 'tiktok' && d.duration > 600) throw httpErr(400, 'TikTok API uploads are limited to 10 minutes.');
  if (platform === 'instagram' && (m.caption.match(/#\w+/g) || []).length > 30) throw httpErr(400, 'Instagram allows at most 30 hashtags.');
  if (platform === 'instagram' && d.duration > 900) throw httpErr(400, 'Instagram Reels via the API are limited to 15 minutes.');
}

async function preflight(p, platforms) {
  const { d } = validateVideo(p);
  const acc = Object.fromEntries(accounts().map((a) => [a.platform, a]));
  for (const pl of platforms) {
    if (acc[pl]?.status !== 'Connected') throw httpErr(409, `${pl} is ${acc[pl]?.status || 'Not Connected'}: connect it (with publishing permission) first.`);
    await accessToken(pl); // fails loudly when the token cannot be refreshed
    validateMeta(pl, p.platforms[pl].meta, d);
  }
  const s = settings();
  const since = Date.now() - 24 * 3600000;
  const today = history().filter((h) => h.ok && Date.parse(h.at) > since).length;
  if (today >= s.maxPostsPerDay) throw httpErr(429, `Daily limit reached (${s.maxPostsPerDay} posts in 24 hours, see Auto Post settings).`);
}

async function runPlatform(postId, platform, { publishAt } = {}) {
  const key = `${postId}:${platform}`;
  if (running.has(key)) return;
  const p0 = getPost(postId);
  const pl0 = p0.platforms[platform];
  if (DONE(pl0.status) || pl0.externalId) return; // idempotency: never repost a confirmed result
  running.add(key);
  const step = (status, detail) => updatePost(postId, (p) => { Object.assign(p.platforms[platform], { status: status === 'published' ? 'publishing' : 'publishing', detail, progressAt: now() }); });
  updatePost(postId, (p) => { Object.assign(p.platforms[platform], { status: 'publishing', detail: 'starting', attempts: (p.platforms[platform].attempts || 0) + 1, startedAt: now() }); });
  try {
    const p = getPost(postId);
    const { file, thumb } = validateVideo(p);
    const meta = p.platforms[platform].meta;
    let r;
    if (platform === 'youtube') r = await publishYouTube({ file, meta: { ...meta, publishAt }, thumbnail: meta.thumbnail ? thumb : null, step });
    else if (platform === 'tiktok') r = await publishTikTok({ file, meta, step });
    else r = await publishInstagram({ downloadId: p.downloadId, meta, step });
    updatePost(postId, (x) => Object.assign(x.platforms[platform], { status: r.state, externalId: r.externalId, url: r.url || null, detail: r.detail || '', publishedAt: now(), lastError: null }));
    const h = history(); h.unshift({ id: crypto.randomUUID(), at: now(), postId, title: p.title, platform, account: accounts().find((a) => a.platform === platform)?.info?.name || '', ok: true, result: r.state, externalId: r.externalId, url: r.url || null }); save('history', h);
    notify(`${p.title}: ${platform} ${r.state}`, 'ok');
  } catch (e) {
    const retryable = e.retryable !== false && !e.externalId && (e.retryable === true || e.status >= 500 || e.status === 429);
    updatePost(postId, (x) => Object.assign(x.platforms[platform], { status: 'failed', lastError: e.message, retryable, externalId: e.externalId || x.platforms[platform].externalId || null, failedAt: now() }));
    const h = history(); h.unshift({ id: crypto.randomUUID(), at: now(), postId, title: getPost(postId).title, platform, ok: false, result: 'failed', error: e.message, externalId: e.externalId || null }); save('history', h);
    notify(`${getPost(postId).title}: ${platform} failed: ${e.message}`, 'error');
  } finally { running.delete(key); }
}

function startPlatforms(postId, platforms, opts) {
  (async () => { for (const pl of platforms) await runPlatform(postId, pl, opts); })(); // sequential, in the background
}

// ------------------------------------------------------------------ scheduler (local worker)
export function startScheduler() {
  // Uploads interrupted by a worker restart are never retried automatically (they may have reached the platform).
  const all = posts();
  let changed = false;
  for (const p of all) for (const pl of Object.values(p.platforms)) if (pl.status === 'publishing') { pl.status = 'interrupted'; pl.lastError = 'The worker stopped during this upload. Check the platform before retrying, so the video is not posted twice.'; pl.retryable = false; changed = true; }
  if (changed) savePosts(all);
  setInterval(tick, 30000).unref?.();
}
async function tick() {
  lastTick = now();
  const s = settings();
  if (s.paused || s.emergencyStop) return;
  // Approved autopilot (explicitly enabled): each new QA-passed video gets a DRAFT for the default platforms.
  // Drafts are never published until the user publishes or schedules them.
  if (s.mode === 'autopilot' && s.defaultPlatforms.length) {
    const have = new Set(posts().map((p) => p.downloadId));
    const fresh = readJSON(path.join(ENGINE, 'downloads.json'), []).filter((d) => d.qa?.passed && !have.has(d.id));
    if (fresh.length) {
      const all = posts();
      for (const d of fresh) {
        const p = { id: crypto.randomUUID(), downloadId: d.id, projectId: d.projectId, title: d.title, thumbnail: `/api/downloads/${d.id}/file/thumbnail?inline=1`, createdAt: now(), updatedAt: now(), state: 'draft', approved: false, scheduledAt: null, scheduledLocal: null, platforms: {}, autopilot: true };
        for (const pl of PLATFORMS) p.platforms[pl] = { enabled: s.defaultPlatforms.includes(pl), meta: CLEAN[pl]({ title: d.title, privacy: 'SELF_ONLY', visibility: 'private' }), status: 'ready' };
        all.unshift(p);
        notify(`Autopilot prepared a draft for "${d.title}" (not published).`);
      }
      savePosts(all);
    }
  }
  if (!s.schedulingEnabled || s.mode === 'manual') return;
  for (const p of posts()) {
    if (p.state !== 'scheduled' || !p.approved || !p.scheduledAt || Date.parse(p.scheduledAt) > Date.now()) continue;
    const due = Object.entries(p.platforms).filter(([pl, x]) => x.enabled && pl !== 'youtube' && !DONE(x.status) && x.status !== 'failed' && x.status !== 'interrupted').map(([pl]) => pl);
    if (!due.length) continue;
    try { await preflight(p, due); startPlatforms(p.id, due); }
    catch (e) { updatePost(p.id, (x) => due.forEach((pl) => Object.assign(x.platforms[pl], { status: 'failed', lastError: `Scheduled publish could not start: ${e.message}`, retryable: true }))); notify(`${p.title}: scheduled publish could not start: ${e.message}`, 'error'); }
  }
}

// ------------------------------------------------------------------ routes
export function autoPostRoutes(route, { json }) {
  route('GET', /^\/api\/auto-post\/status$/, () => {
    const c = cfg();
    const s = settings();
    const all = posts();
    return {
      tz: TZ, lastTick, workerLocal: c.base.includes('127.0.0.1') || c.base.includes('localhost'),
      config: {
        instagram: { configured: !!(c.meta.id && c.meta.secret), redirect: c.redirect('instagram'), httpsRedirect: c.base.startsWith('https://'), publicMedia: c.publicMedia || null, apiVersion: c.igVersion, scopes: 'instagram_business_basic, instagram_business_content_publish' },
        tiktok: { configured: !!(c.tiktok.id && c.tiktok.secret), redirect: c.redirect('tiktok'), httpsRedirect: c.base.startsWith('https://'), audited: c.tiktok.audited, scopes: 'user.info.basic, video.publish, video.upload' },
        youtube: { configured: !!(c.google.id && c.google.secret), redirect: c.redirect('youtube'), scopes: 'youtube.upload, youtube.readonly' },
        encryption: c.encryption,
      },
      stats: {
        connected: accounts().filter((a) => a.status === 'Connected').length,
        scheduled: all.filter((p) => p.state === 'scheduled').length,
        published: history().filter((h) => h.ok).length,
        failed: all.filter((p) => ['failed', 'partial'].includes(p.state)).length,
      },
      settings: s, notifications: load('notifications', []).slice(0, 20),
    };
  });
  route('GET', /^\/api\/auto-post\/accounts$/, () => accounts());
  route('GET', /^\/api\/auto-post\/accounts\/(instagram|tiktok|youtube)$/, (req, m) => accounts().find((a) => a.platform === m[1]));
  route('POST', /^\/api\/auto-post\/accounts\/connect$/, async (req) => { const b = await json(req); return startAuth(b.platform); });
  route('POST', /^\/api\/auto-post\/accounts\/disconnect$/, async (req) => { const b = await json(req); if (!PLATFORMS.includes(b.platform)) throw httpErr(400, 'unknown platform'); return disconnect(b.platform); });
  route('POST', /^\/api\/auto-post\/accounts\/(instagram|tiktok|youtube)\/test$/, async (req, m) => verify(m[1]));
  route('GET', /^\/api\/auto-post\/tiktok\/creator-info$/, () => tiktokCreatorInfo());
  route('GET', /^\/api\/auto-post\/oauth\/(instagram|tiktok|youtube)\/callback$/, async (req, m, q, res) => {
    let ok = true, msg;
    try { const a = await finishAuth(m[1], q); msg = `${m[1]} connected as ${a.info?.name || 'account'} (${a.status}).`; } catch (e) { ok = false; msg = e.message; }
    res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(`<!doctype html><meta charset="utf-8"><title>BloxStash</title><body style="font-family:system-ui;background:#0a0a0f;color:#fff;padding:40px"><h2>${ok ? 'Connected' : 'Connection failed'}</h2><p>${msg.replace(/</g, '&lt;')}</p><p><a style="color:#a78bfa" href="/#/autopost">Back to Auto Post</a></p><script>setTimeout(()=>{location.href='/#/autopost'},${ok ? 1500 : 8000})</script></body>`);
    return undefined;
  });
  // Public, expiring media URL for Instagram (Meta fetches the MP4 from here through PUBLIC_MEDIA_BASE_URL).
  route('GET', /^\/api\/auto-post\/media\/([a-f0-9]{48})\.mp4$/, (req, m, q, res) => {
    const t = load('media-tokens', {})[m[1]];
    if (!t || t.exp < Date.now()) throw httpErr(404, 'expired');
    const d = getDownload(t.downloadId);
    const f = path.join(projectDir(d.projectId), d.files.captioned.rel);
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': fs.statSync(f).size });
    fs.createReadStream(f).pipe(res);
    return undefined;
  });

  route('GET', /^\/api\/auto-post\/posts$/, () => posts());
  route('GET', /^\/api\/auto-post\/posts\/([\w-]+)$/, (req, m) => getPost(m[1]));
  route('POST', /^\/api\/auto-post\/posts$/, async (req) => {
    const b = await json(req);
    const d = getDownload(String(b.downloadId || ''));
    if (!d.qa?.passed || !d.files.captioned || d.status !== 'completed') throw httpErr(409, 'Only completed videos that passed QA and the 50-60 s length check can be posted.');
    const p = { id: crypto.randomUUID(), downloadId: d.id, projectId: d.projectId, title: d.title, thumbnail: `/api/downloads/${d.id}/file/thumbnail?inline=1`, createdAt: now(), updatedAt: now(), state: 'draft', approved: false, scheduledAt: null, scheduledLocal: null, platforms: {} };
    for (const pl of PLATFORMS) p.platforms[pl] = { enabled: !!b.platforms?.[pl]?.enabled, meta: CLEAN[pl](b.platforms?.[pl]?.meta), status: 'ready' };
    const all = posts(); all.unshift(p); savePosts(all);
    return p;
  });
  route('PATCH', /^\/api\/auto-post\/posts\/([\w-]+)$/, async (req, m) => {
    const b = await json(req);
    return updatePost(m[1], (p) => {
      if (Object.values(p.platforms).some((x) => x.status === 'publishing')) throw httpErr(409, 'Publishing is in progress.');
      for (const pl of PLATFORMS) if (b.platforms?.[pl]) {
        const cur = p.platforms[pl];
        if (DONE(cur.status) && b.platforms[pl].meta) continue; // a published platform's metadata is history
        p.platforms[pl] = { ...cur, enabled: 'enabled' in b.platforms[pl] ? !!b.platforms[pl].enabled : cur.enabled, meta: b.platforms[pl].meta ? CLEAN[pl]({ ...cur.meta, ...b.platforms[pl].meta }) : cur.meta };
      }
    });
  });
  route('DELETE', /^\/api\/auto-post\/posts\/([\w-]+)$/, (req, m) => {
    const p = getPost(m[1]);
    if (Object.values(p.platforms).some((x) => x.status === 'publishing')) throw httpErr(409, 'Publishing is in progress.');
    savePosts(posts().filter((x) => x.id !== m[1]));
    return { deleted: m[1], note: Object.values(p.platforms).some((x) => x.externalId) ? 'Removed from BloxStash only; published posts stay on the platforms.' : '' };
  });
  route('POST', /^\/api\/auto-post\/posts\/([\w-]+)\/duplicate$/, (req, m) => {
    const src = getPost(m[1]);
    const p = { ...JSON.parse(JSON.stringify(src)), id: crypto.randomUUID(), createdAt: now(), updatedAt: now(), state: 'draft', approved: false, scheduledAt: null, scheduledLocal: null };
    for (const pl of PLATFORMS) p.platforms[pl] = { enabled: src.platforms[pl].enabled, meta: src.platforms[pl].meta, status: 'ready' };
    const all = posts(); all.unshift(p); savePosts(all);
    return p;
  });
  route('POST', /^\/api\/auto-post\/posts\/([\w-]+)\/publish$/, async (req, m) => {
    const b = await json(req);
    if (b.confirm !== true) throw httpErr(400, 'Publishing needs your explicit confirmation.');
    if (settings().emergencyStop) throw httpErr(423, 'Emergency stop is on (Auto Post settings).');
    const p = getPost(m[1]);
    const targets = Object.entries(p.platforms).filter(([, x]) => x.enabled && !DONE(x.status) && x.status !== 'publishing').map(([pl]) => pl);
    if (!targets.length) throw httpErr(409, 'Nothing to publish: choose a platform, or it is already published.');
    await preflight(p, targets);
    updatePost(p.id, (x) => { x.approved = true; x.scheduledAt = null; });
    startPlatforms(p.id, targets);
    return getPost(p.id);
  });
  route('POST', /^\/api\/auto-post\/posts\/([\w-]+)\/schedule$/, async (req, m) => {
    const b = await json(req);
    if (b.confirm !== true) throw httpErr(400, 'Scheduling needs your explicit confirmation.');
    const at = jakartaToUtc(b.local);
    if (Date.parse(at) < Date.now() + 60000) throw httpErr(400, 'Pick a time at least one minute in the future (Asia/Jakarta).');
    const s = settings();
    const p = getPost(m[1]);
    const targets = Object.entries(p.platforms).filter(([, x]) => x.enabled && !DONE(x.status)).map(([pl]) => pl);
    if (!targets.length) throw httpErr(409, 'Choose at least one platform.');
    if (targets.some((t) => t !== 'youtube') && (s.mode === 'manual' || !s.schedulingEnabled)) throw httpErr(409, 'Scheduled publishing is off (Auto Post settings: mode Manual). Switch to Scheduled to let the worker publish at the chosen time.');
    await preflight(p, targets);
    updatePost(p.id, (x) => { x.scheduledAt = at; x.scheduledLocal = b.local; x.approved = true; x.state = 'scheduled'; });
    // YouTube schedules natively: upload now as private with status.publishAt; YouTube publishes it at that time.
    if (targets.includes('youtube')) startPlatforms(p.id, ['youtube'], { publishAt: at });
    return getPost(p.id);
  });
  route('POST', /^\/api\/auto-post\/posts\/([\w-]+)\/cancel$/, (req, m) => updatePost(m[1], (p) => {
    if (Object.values(p.platforms).some((x) => x.status === 'publishing')) throw httpErr(409, 'An upload is running; wait for it to finish.');
    p.scheduledAt = null; p.approved = false; p.state = 'cancelled';
    p.cancelNote = Object.values(p.platforms).some((x) => x.status === 'scheduled-on-platform') ? 'The YouTube video is already uploaded and scheduled on YouTube; unschedule or delete it in YouTube Studio.' : '';
  }));
  route('POST', /^\/api\/auto-post\/posts\/([\w-]+)\/retry$/, async (req, m) => {
    const b = await json(req);
    const p = getPost(m[1]);
    const targets = Object.entries(p.platforms).filter(([, x]) => x.enabled && x.status === 'failed' && x.retryable && !x.externalId).map(([pl]) => pl);
    const unsafe = Object.entries(p.platforms).filter(([, x]) => x.enabled && (x.status === 'interrupted' || (x.status === 'failed' && (!x.retryable || x.externalId)))).map(([pl]) => pl);
    if (b.force && unsafe.length && b.confirmChecked === true) targets.push(...unsafe.filter((pl) => !p.platforms[pl].externalId));
    if (!targets.length) throw httpErr(409, unsafe.length ? `Retry is not safe automatically for ${unsafe.join(', ')}: the upload may have reached the platform. Check it there first.` : 'Nothing to retry.');
    if (settings().retry.maxAttempts <= Math.max(...targets.map((pl) => p.platforms[pl].attempts || 0))) throw httpErr(409, `Retry limit (${settings().retry.maxAttempts}) reached.`);
    await preflight(p, targets);
    updatePost(p.id, (x) => targets.forEach((pl) => Object.assign(x.platforms[pl], { status: 'ready', lastError: null })));
    startPlatforms(p.id, targets);
    return getPost(p.id);
  });
  route('GET', /^\/api\/auto-post\/history$/, () => history());
  route('GET', /^\/api\/auto-post\/settings$/, () => settings());
  route('PUT', /^\/api\/auto-post\/settings$/, async (req) => {
    const b = await json(req);
    const s = settings();
    if (['manual', 'scheduled', 'autopilot'].includes(b.mode)) {
      if (b.mode === 'autopilot' && b.confirmAutopilot !== true) throw httpErr(400, 'Approved autopilot must be enabled explicitly.');
      s.mode = b.mode;
    }
    for (const k of ['schedulingEnabled', 'paused', 'requireApproval', 'notifications']) if (k in b) s[k] = !!b[k];
    if ('emergencyStop' in b) { s.emergencyStop = !!b.emergencyStop; if (s.emergencyStop) s.paused = true; }
    if ('maxPostsPerDay' in b) s.maxPostsPerDay = Math.max(1, Math.min(50, Number(b.maxPostsPerDay) || 3));
    if (/^\d{2}:\d{2}$/.test(b.defaultTime || '')) s.defaultTime = b.defaultTime;
    if (Array.isArray(b.defaultPlatforms)) s.defaultPlatforms = b.defaultPlatforms.filter((x) => PLATFORMS.includes(x));
    if (b.retry) s.retry = { maxAttempts: Math.max(1, Math.min(5, Number(b.retry.maxAttempts) || 3)), backoffMinutes: Math.max(1, Math.min(60, Number(b.retry.backoffMinutes) || 5)) };
    s.timezone = TZ;
    save('settings', s);
    return s;
  });
}
export { DEFAULT_SETTINGS };

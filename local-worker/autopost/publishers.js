// Publishing with the official APIs. Each function reports progress through `step(status, detail)` with real
// provider states only, and returns { externalId, url?, state } once the provider confirms.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { cfg, load, save } from './config.js';
import { accessToken, call } from './oauth.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ YouTube (videos.insert, resumable upload)
export async function publishYouTube({ file, meta, thumbnail, step, signal }) {
  const { token } = await accessToken('youtube');
  const size = fs.statSync(file).size;
  const status = { privacyStatus: meta.visibility || 'private', selfDeclaredMadeForKids: false };
  if (meta.publishAt) { status.privacyStatus = 'private'; status.publishAt = meta.publishAt; } // native scheduling: private + publishAt
  const body = { snippet: { title: meta.title.slice(0, 100), description: (meta.description || '').slice(0, 5000), tags: (meta.tags || []).slice(0, 30), categoryId: '20' }, status };
  step('uploading', 'Starting resumable upload');
  const init = await call('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Length': String(size), 'X-Upload-Content-Type': 'video/mp4' }, body: JSON.stringify(body),
  }, 'YouTube upload session');
  const session = init.headers.get('location');
  if (!session) throw new Error('YouTube did not return an upload session URL.');
  step('uploading', `Uploading ${(size / 1048576).toFixed(1)} MB`);
  const up = await call(session, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'video/mp4', 'Content-Length': String(size) }, body: fs.createReadStream(file), duplex: 'half', signal }, 'YouTube upload');
  const id = up.body.id;
  if (!id) throw new Error('YouTube upload finished without a video id.');
  step('processing', `Uploaded as ${id}; waiting for YouTube processing`);
  let proc = null;
  for (let i = 0; i < 30; i++) {
    const { body: v } = await call(`https://www.googleapis.com/youtube/v3/videos?part=status,processingDetails&id=${id}`, { headers: { Authorization: `Bearer ${token}` } }, 'YouTube status');
    proc = v.items?.[0];
    const ps = proc?.processingDetails?.processingStatus;
    if (ps === 'succeeded' || proc?.status?.uploadStatus === 'processed') break;
    if (ps === 'failed' || ['failed', 'rejected', 'deleted'].includes(proc?.status?.uploadStatus)) throw Object.assign(new Error(`YouTube rejected the video: ${proc.status.failureReason || proc.status.rejectionReason || ps}`), { retryable: false, externalId: id });
    await sleep(10000);
  }
  let thumbNote = '';
  if (thumbnail && fs.existsSync(thumbnail)) {
    try {
      await call(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${id}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/png' }, body: fs.readFileSync(thumbnail) }, 'YouTube thumbnail');
      thumbNote = 'thumbnail set';
    } catch (e) { thumbNote = `thumbnail not set: ${e.message}`; }
  }
  return { externalId: id, url: `https://www.youtube.com/watch?v=${id}`, state: meta.publishAt ? 'scheduled-on-platform' : status.privacyStatus === 'public' ? 'published' : `uploaded (${status.privacyStatus})`, detail: [proc?.status?.uploadStatus, thumbNote].filter(Boolean).join('; ') };
}

// ------------------------------------------------------------------ TikTok (Content Posting API, Direct Post, FILE_UPLOAD)
export async function tiktokCreatorInfo() {
  const { token } = await accessToken('tiktok');
  const { body } = await call('https://open.tiktokapis.com/v2/post/publish/creator_info/query/', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8' } }, 'TikTok creator info');
  return body.data;
}
export async function publishTikTok({ file, meta, step }) {
  const { token } = await accessToken('tiktok');
  const info = await tiktokCreatorInfo();
  if (!info?.privacy_level_options?.includes(meta.privacy)) throw Object.assign(new Error(`TikTok privacy "${meta.privacy}" is not offered for this creator (options: ${(info?.privacy_level_options || []).join(', ')}).`), { retryable: false });
  if (!cfg().tiktok.audited && meta.privacy !== 'SELF_ONLY') throw Object.assign(new Error('This TikTok app is not audited: TikTok only allows private (SELF_ONLY) posts until the Content Posting API audit is passed.'), { retryable: false });
  const size = fs.statSync(file).size;
  const MB = 1048576;
  const chunk = size < 5 * MB ? size : 10 * MB;
  const count = size < 5 * MB ? 1 : Math.floor(size / chunk);
  step('initializing', 'Direct Post init');
  const { body } = await call('https://open.tiktokapis.com/v2/post/publish/video/init/', {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ post_info: { title: (meta.title || '').slice(0, 2200), privacy_level: meta.privacy, disable_comment: !!meta.disableComment, disable_duet: !!meta.disableDuet, disable_stitch: !!meta.disableStitch, is_aigc: true }, source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: chunk, total_chunk_count: count } }),
  }, 'TikTok post init');
  const { publish_id: publishId, upload_url: uploadUrl } = body.data;
  const fd = fs.openSync(file, 'r');
  try {
    for (let i = 0; i < count; i++) {
      const first = i * chunk;
      const last = i === count - 1 ? size - 1 : first + chunk - 1;
      const buf = Buffer.alloc(last - first + 1);
      fs.readSync(fd, buf, 0, buf.length, first);
      step('uploading', `Chunk ${i + 1} of ${count}`);
      const res = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(buf.length), 'Content-Range': `bytes ${first}-${last}/${size}` }, body: buf });
      if (![200, 201, 206].includes(res.status)) throw Object.assign(new Error(`TikTok chunk ${i + 1} upload failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`), { retryable: res.status >= 500, externalId: publishId });
    }
  } finally { fs.closeSync(fd); }
  step('processing', `Uploaded; TikTok publish id ${publishId}`);
  for (let i = 0; i < 60; i++) {
    const { body: s } = await call('https://open.tiktokapis.com/v2/post/publish/status/fetch/', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify({ publish_id: publishId }) }, 'TikTok status');
    const st = s.data?.status;
    step(st === 'PUBLISH_COMPLETE' ? 'published' : 'processing', `TikTok: ${st}`);
    if (st === 'FAILED') throw Object.assign(new Error(`TikTok publishing failed: ${s.data.fail_reason}`), { retryable: false, externalId: publishId });
    if (st === 'PUBLISH_COMPLETE') {
      const postId = s.data.publicaly_available_post_id?.[0];
      return { externalId: postId ? String(postId) : publishId, state: meta.privacy === 'SELF_ONLY' ? 'posted privately (SELF_ONLY)' : postId ? 'published' : 'published, awaiting moderation', url: postId && info.creator_username ? `https://www.tiktok.com/@${info.creator_username}/video/${postId}` : null, detail: `publish_id ${publishId}` };
    }
    await sleep(10000);
  }
  return { externalId: publishId, state: 'processing at TikTok (check later)', url: null, detail: 'status still processing after 10 minutes' };
}

// ------------------------------------------------------------------ Instagram (Reels via public video_url)
/** A signed, expiring URL that lets Meta fetch the MP4 through the app's public base URL. */
export function signedMediaUrl(downloadId) {
  const c = cfg();
  if (!c.publicMedia.startsWith('https://')) throw Object.assign(new Error('Instagram needs the video at a public https URL. Set PUBLIC_MEDIA_BASE_URL in .env.local to the https address that reaches this app (a tunnel or your deployed domain). localhost is never sent to Meta.'), { retryable: false });
  const tokens = load('media-tokens', {});
  for (const [k, v] of Object.entries(tokens)) if (v.exp < Date.now()) delete tokens[k];
  const t = crypto.randomBytes(24).toString('hex');
  tokens[t] = { downloadId, exp: Date.now() + 2 * 3600000 };
  save('media-tokens', tokens);
  return `${c.publicMedia}/api/auto-post/media/${t}.mp4`;
}
export async function publishInstagram({ downloadId, meta, step }) {
  const { token, meta: tk } = await accessToken('instagram');
  const c = cfg();
  const acc = load('accounts', {}).instagram;
  const igId = acc?.info?.id || tk.userId;
  const videoUrl = signedMediaUrl(downloadId);
  step('container', 'Creating Reels container');
  const { body } = await call(`https://graph.instagram.com/${c.igVersion}/${igId}/media`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ media_type: 'REELS', video_url: videoUrl, caption: (meta.caption || '').slice(0, 2200), share_to_feed: meta.shareToFeed !== false }) }, 'Instagram container');
  const container = body.id;
  for (let i = 0; i < 10; i++) {
    await sleep(30000);
    const { body: s } = await call(`https://graph.instagram.com/${c.igVersion}/${container}?fields=status_code`, { headers: { Authorization: `Bearer ${token}` } }, 'Instagram container status');
    step('processing', `Instagram container: ${s.status_code}`);
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw Object.assign(new Error(`Instagram could not process the video (${s.status_code}).`), { retryable: false });
    if (s.status_code === 'FINISHED') {
      const { body: pub } = await call(`https://graph.instagram.com/${c.igVersion}/${igId}/media_publish`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ creation_id: container }) }, 'Instagram publish');
      let url = null;
      try { const { body: m } = await call(`https://graph.instagram.com/${c.igVersion}/${pub.id}?fields=permalink`, { headers: { Authorization: `Bearer ${token}` } }, 'Instagram permalink'); url = m.permalink || null; } catch { /* only show a URL Meta returns */ }
      return { externalId: pub.id, url, state: 'published', detail: `container ${container}` };
    }
  }
  throw Object.assign(new Error('Instagram processing did not finish within 5 minutes (container kept; retry publishes the same container).'), { retryable: true, container });
}

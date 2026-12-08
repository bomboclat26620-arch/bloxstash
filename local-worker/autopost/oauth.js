// OAuth for Instagram (Instagram API with Instagram Login), TikTok (Login Kit) and YouTube (Google OAuth 2.0).
// State is random, single-use and expires after 10 minutes; PKCE (S256) is used where the provider supports it.
// An account is stored as Connected only after the token exchange AND a profile call to the provider succeed.
import crypto from 'node:crypto';
import { cfg, encrypt, decrypt, load, save } from './config.js';
import { httpErr, now } from '../projects.js';

export const PLATFORMS = ['instagram', 'tiktok', 'youtube'];
const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const form = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null && v !== '')).toString();

async function call(url, opts = {}, label = 'request') {
  let res;
  try { res = await fetch(url, opts); } catch (e) { throw Object.assign(new Error(`${label}: network error (${e.message})`), { retryable: true }); }
  const text = await res.text();
  let body; try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text.slice(0, 300) }; }
  if (!res.ok || body.error?.code && body.error.code !== 'ok' || (body.error && typeof body.error === 'string')) {
    const e = body.error || {};
    const msg = typeof e === 'string' ? `${e}: ${body.error_description || ''}` : `${e.code || res.status} ${e.message || e.error_user_msg || body.error_description || text.slice(0, 200)}`;
    const err = new Error(`${label} failed (HTTP ${res.status}): ${msg}`.trim());
    err.status = res.status; err.provider = body; err.retryable = res.status === 429 || res.status >= 500;
    throw err;
  }
  return { body, headers: res.headers, status: res.status };
}

export function requireConfig(platform) {
  const c = cfg();
  const miss = { instagram: !c.meta.id || !c.meta.secret ? 'META_APP_ID and META_APP_SECRET' : '', tiktok: !c.tiktok.id || !c.tiktok.secret ? 'TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET' : '', youtube: !c.google.id || !c.google.secret ? 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET' : '' }[platform];
  if (miss) throw httpErr(503, `${platform}: set ${miss} in .env.local (server side), then restart the worker. Register this redirect URI with the provider: ${c.redirect(platform)}`);
  if (!c.encryption) throw httpErr(503, 'APP_ENCRYPTION_KEY is not set in .env.local: tokens cannot be stored encrypted, so connecting is disabled.');
  if (platform !== 'youtube' && !c.base.startsWith('https://')) throw httpErr(503, `${platform} only accepts https redirect URIs. Set OAUTH_BASE_URL to an https address that reaches this app (for example a tunnel or your deployed domain), register ${c.redirect(platform)} with the provider, and restart the worker.`);
}

export function startAuth(platform) {
  if (!PLATFORMS.includes(platform)) throw httpErr(400, 'unknown platform');
  requireConfig(platform);
  const c = cfg();
  const state = b64url(crypto.randomBytes(24));
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const states = load('oauth-states', {}).constructor === Object ? load('oauth-states', {}) : {};
  for (const [k, v] of Object.entries(states)) if (Date.now() - v.at > 600000) delete states[k];
  states[state] = { platform, verifier, at: Date.now() };
  save('oauth-states', states);
  const redirect = c.redirect(platform);
  let url;
  if (platform === 'youtube') {
    url = 'https://accounts.google.com/o/oauth2/v2/auth?' + form({ client_id: c.google.id, redirect_uri: redirect, response_type: 'code', scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly', access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state, code_challenge: challenge, code_challenge_method: 'S256' });
  } else if (platform === 'tiktok') {
    url = 'https://www.tiktok.com/v2/auth/authorize/?' + form({ client_key: c.tiktok.id, scope: 'user.info.basic,video.publish,video.upload', response_type: 'code', redirect_uri: redirect, state });
  } else {
    url = 'https://www.instagram.com/oauth/authorize?' + form({ client_id: c.meta.id, redirect_uri: redirect, response_type: 'code', scope: 'instagram_business_basic,instagram_business_content_publish', state });
  }
  const acc = load('accounts', {});
  acc[platform] = { ...(acc[platform] || {}), status: acc[platform]?.token ? acc[platform].status : 'Connecting', connectingAt: now() };
  save('accounts', acc);
  return { platform, authUrl: url, redirectUri: redirect };
}

export async function finishAuth(platform, q) {
  const states = load('oauth-states', {});
  const st = states[q.get('state') || ''];
  delete states[q.get('state') || ''];
  save('oauth-states', states);
  const acc = load('accounts', {});
  const fail = (msg) => { acc[platform] = { ...(acc[platform] || {}), status: 'Connection Failed', error: msg, checkedAt: now() }; delete acc[platform].token; save('accounts', acc); throw httpErr(400, msg); };
  // An invalid state is rejected without touching any stored account (it may be a forged request).
  if (!st || st.platform !== platform || Date.now() - st.at > 600000) throw httpErr(400, 'OAuth state is missing, expired or reused. Start the connection again.');
  if (q.get('error')) fail(`${platform} authorization was not granted: ${q.get('error')} ${q.get('error_description') || ''}`.trim());
  const code = (q.get('code') || '').replace(/#_$/, '');
  if (!code) fail('No authorization code returned.');
  const c = cfg();
  const redirect = c.redirect(platform);
  let token;
  try {
    if (platform === 'youtube') {
      const { body } = await call('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ client_id: c.google.id, client_secret: c.google.secret, code, code_verifier: st.verifier, grant_type: 'authorization_code', redirect_uri: redirect }) }, 'Google token exchange');
      token = { access: body.access_token, refresh: body.refresh_token, expiresAt: Date.now() + body.expires_in * 1000, scope: body.scope };
    } else if (platform === 'tiktok') {
      const { body } = await call('https://open.tiktokapis.com/v2/oauth/token/', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ client_key: c.tiktok.id, client_secret: c.tiktok.secret, code: decodeURIComponent(code), grant_type: 'authorization_code', redirect_uri: redirect }) }, 'TikTok token exchange');
      token = { access: body.access_token, refresh: body.refresh_token, expiresAt: Date.now() + body.expires_in * 1000, refreshExpiresAt: Date.now() + body.refresh_expires_in * 1000, scope: body.scope, openId: body.open_id };
    } else {
      const { body } = await call('https://api.instagram.com/oauth/access_token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ client_id: c.meta.id, client_secret: c.meta.secret, grant_type: 'authorization_code', redirect_uri: redirect, code }) }, 'Instagram token exchange');
      const short = body.data?.[0] || body;
      const { body: long } = await call(`https://graph.instagram.com/access_token?${form({ grant_type: 'ig_exchange_token', client_secret: c.meta.secret, access_token: short.access_token })}`, {}, 'Instagram long-lived token');
      token = { access: long.access_token, expiresAt: Date.now() + long.expires_in * 1000, scope: Array.isArray(short.permissions) ? short.permissions.join(',') : short.permissions, userId: String(short.user_id || ''), issuedAt: Date.now() };
    }
  } catch (e) { fail(e.message); }
  acc[platform] = { status: 'Connecting', token: encrypt(token), connectedAt: now() };
  save('accounts', acc);
  return verify(platform);
}

/** Valid access token (refreshed when needed). Updates stored status on failure. */
export async function accessToken(platform) {
  const acc = load('accounts', {});
  const a = acc[platform];
  if (!a?.token) throw httpErr(409, `${platform} is not connected.`);
  const t = decrypt(a.token);
  const c = cfg();
  const soon = t.expiresAt - Date.now() < 5 * 60000;
  try {
    if (soon && platform === 'youtube' && t.refresh) {
      const { body } = await call('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ client_id: c.google.id, client_secret: c.google.secret, refresh_token: t.refresh, grant_type: 'refresh_token' }) }, 'Google token refresh');
      Object.assign(t, { access: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 });
    } else if (soon && platform === 'tiktok' && t.refresh) {
      const { body } = await call('https://open.tiktokapis.com/v2/oauth/token/', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ client_key: c.tiktok.id, client_secret: c.tiktok.secret, grant_type: 'refresh_token', refresh_token: t.refresh }) }, 'TikTok token refresh');
      Object.assign(t, { access: body.access_token, refresh: body.refresh_token, expiresAt: Date.now() + body.expires_in * 1000, refreshExpiresAt: Date.now() + body.refresh_expires_in * 1000 });
    } else if (platform === 'instagram' && Date.now() - (t.issuedAt || 0) > 24 * 3600000 && t.expiresAt - Date.now() < 7 * 24 * 3600000) {
      const { body } = await call(`https://graph.instagram.com/refresh_access_token?${form({ grant_type: 'ig_refresh_token', access_token: t.access })}`, {}, 'Instagram token refresh');
      Object.assign(t, { access: body.access_token, expiresAt: Date.now() + body.expires_in * 1000, issuedAt: Date.now() });
    } else if (t.expiresAt < Date.now()) throw new Error('token expired');
  } catch (e) {
    acc[platform] = { ...a, status: 'Token Expired', error: e.message, checkedAt: now() };
    save('accounts', acc);
    throw httpErr(401, `${platform}: the access token expired and could not be refreshed. Reconnect the account. (${e.message})`);
  }
  acc[platform] = { ...a, token: encrypt(t) };
  save('accounts', acc);
  return { token: t.access, meta: t };
}

/** Call the provider's profile endpoint and record what it returns (the only way an account becomes Connected). */
export async function verify(platform) {
  const acc = load('accounts', {});
  try {
    const { token, meta } = await accessToken(platform);
    const c = cfg();
    let info;
    if (platform === 'youtube') {
      const { body } = await call('https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true', { headers: { Authorization: `Bearer ${token}` } }, 'YouTube channel lookup');
      const ch = body.items?.[0];
      if (!ch) throw new Error('This Google account has no YouTube channel.');
      const canUpload = /youtube\.upload/.test(meta.scope || '');
      info = { name: ch.snippet.title, id: ch.id, avatar: ch.snippet.thumbnails?.default?.url, subscribers: ch.statistics?.hiddenSubscriberCount ? 'hidden' : ch.statistics?.subscriberCount, permissions: meta.scope, canPublish: canUpload };
    } else if (platform === 'tiktok') {
      const { body } = await call('https://open.tiktokapis.com/v2/user/info/?fields=open_id,avatar_url,display_name', { headers: { Authorization: `Bearer ${token}` } }, 'TikTok user info');
      const u = body.data?.user || {};
      const scopes = String(meta.scope || '');
      info = { name: u.display_name, id: u.open_id, avatar: u.avatar_url, permissions: scopes, canPublish: scopes.includes('video.publish'), audited: cfg().tiktok.audited };
    } else {
      const { body } = await call(`https://graph.instagram.com/${c.igVersion}/me?fields=user_id,username,name,account_type,profile_picture_url`, { headers: { Authorization: `Bearer ${token}` } }, 'Instagram profile');
      const scopes = String(meta.scope || '');
      info = { name: body.username, displayName: body.name, id: body.user_id || meta.userId, accountType: body.account_type, avatar: body.profile_picture_url, permissions: scopes, canPublish: scopes.includes('instagram_business_content_publish') };
    }
    const status = info.canPublish ? 'Connected' : 'Permissions Missing';
    const fresh = load('accounts', {});
    fresh[platform] = { ...fresh[platform], status, info, error: null, checkedAt: now(), syncedAt: now() };
    save('accounts', fresh);
    return publicAccount(platform, fresh[platform]);
  } catch (e) {
    const fresh = load('accounts', {});
    if (fresh[platform]?.token && !['Token Expired'].includes(fresh[platform].status)) { fresh[platform].status = 'Connection Failed'; fresh[platform].error = e.message; fresh[platform].checkedAt = now(); save('accounts', fresh); }
    throw e;
  }
}

export async function disconnect(platform) {
  const acc = load('accounts', {});
  const a = acc[platform];
  let revoked = 'not connected';
  if (a?.token) {
    try {
      const t = decrypt(a.token);
      const c = cfg();
      if (platform === 'youtube') { await call(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(t.refresh || t.access)}`, { method: 'POST' }, 'Google revoke'); revoked = 'revoked at Google'; }
      else if (platform === 'tiktok') { await call('https://open.tiktokapis.com/v2/oauth/revoke/', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ client_key: c.tiktok.id, client_secret: c.tiktok.secret, token: t.access }) }, 'TikTok revoke'); revoked = 'revoked at TikTok'; }
      else revoked = 'token deleted (remove BloxStash in Instagram settings > Apps and websites to revoke it there)';
    } catch (e) { revoked = `deleted locally; provider revoke failed: ${e.message}`; }
  }
  delete acc[platform];
  save('accounts', acc);
  return { platform, status: 'Not Connected', revoked };
}

export function publicAccount(platform, a) {
  if (!a) return { platform, status: 'Not Connected' };
  const { token, ...rest } = a;
  return { platform, ...rest, hasToken: !!token };
}
export const accounts = () => { const acc = load('accounts', {}); return PLATFORMS.map((p) => publicAccount(p, acc[p])); };
export { call, form };

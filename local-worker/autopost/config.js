// Auto Post configuration, token encryption and persistent storage (local JSON files in video-engine/autopost/).
// Secrets come only from environment variables / .env.local on this machine; they never reach the browser.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ENGINE, readJSON, writeJSON, httpErr } from '../projects.js';
import { envKey } from '../pipeline.js';

export const DIR = path.join(ENGINE, 'autopost');
fs.mkdirSync(DIR, { recursive: true });
export const TZ = 'Asia/Jakarta';

export function cfg() {
  const base = (envKey('OAUTH_BASE_URL') || 'http://127.0.0.1:5177').replace(/\/$/, '');
  return {
    base,
    publicMedia: (envKey('PUBLIC_MEDIA_BASE_URL') || '').replace(/\/$/, ''),
    igVersion: envKey('INSTAGRAM_API_VERSION') || 'v27.0',
    meta: { id: envKey('META_APP_ID'), secret: envKey('META_APP_SECRET') },
    tiktok: { id: envKey('TIKTOK_CLIENT_KEY'), secret: envKey('TIKTOK_CLIENT_SECRET'), audited: envKey('TIKTOK_APP_AUDITED') === 'true' },
    google: { id: envKey('GOOGLE_CLIENT_ID'), secret: envKey('GOOGLE_CLIENT_SECRET') },
    encryption: !!envKey('APP_ENCRYPTION_KEY'),
    redirect: (platform) => `${base}/api/auto-post/oauth/${platform}/callback`,
  };
}

const key = () => {
  const k = envKey('APP_ENCRYPTION_KEY');
  if (!k) throw httpErr(503, 'APP_ENCRYPTION_KEY is not set in .env.local: social tokens cannot be stored safely, so connecting is disabled.');
  return crypto.createHash('sha256').update(k).digest();
};
export function encrypt(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return { v: 1, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}
export function decrypt(box) {
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(box.iv, 'base64'));
  d.setAuthTag(Buffer.from(box.tag, 'base64'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8'));
}

const file = (n) => path.join(DIR, `${n}.json`);
export const load = (n, d) => readJSON(file(n), d);
export const save = (n, v) => writeJSON(file(n), v);

export const DEFAULT_SETTINGS = {
  mode: 'manual', // manual | scheduled | autopilot (autopilot only when explicitly enabled by the user)
  schedulingEnabled: true, paused: false, emergencyStop: false, requireApproval: true,
  maxPostsPerDay: 3, defaultTime: '19:00', defaultPlatforms: [], defaultAccounts: {}, timezone: TZ,
  retry: { maxAttempts: 3, backoffMinutes: 5 }, notifications: true,
  autopilot: { platforms: [], privacy: 'private', onlyQaPassed: true },
};
export const settings = () => ({ ...DEFAULT_SETTINGS, ...load('settings', {}) });

/** Jakarta local "YYYY-MM-DDTHH:MM" -> UTC ISO. Asia/Jakarta is UTC+7 with no daylight saving time. */
export function jakartaToUtc(local) {
  const m = String(local).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!m) throw httpErr(400, 'Use a date and time like 2026-12-09T19:00 (Asia/Jakarta).');
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 7, +m[5])).toISOString();
}

// Background music profile ("Reference Track"). The YouTube link is only a reference: BloxStash never downloads or
// rips audio from YouTube. The actual audio is a file the user uploads (one they own or have a license for). Without
// that file the song cannot be used, and nothing else is substituted.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ENGINE, readJSON, writeJSON, now, httpErr, str } from './projects.js';

const DIR = path.join(ENGINE, 'music');
const META = path.join(DIR, 'profile.json');
export const REFERENCE_URL = 'https://www.youtube.com/watch?v=ecvbCDTcAco';
const DEFAULT = { id: 'reference-track', title: 'Reference Track', artist: '', source: REFERENCE_URL, license: '', file: null, duration: null, uploadedAt: null, allVideos: false };

export function musicProfile() {
  const m = { ...DEFAULT, ...readJSON(META, {}) };
  const f = m.file ? path.join(DIR, m.file) : null;
  const has = !!(f && fs.existsSync(f));
  return { ...m, hasAudio: has, status: has ? 'ready' : 'Audio file required. Upload an authorized version of the selected song.' };
}
export const musicFilePath = () => { const m = musicProfile(); return m.hasAudio ? path.join(DIR, m.file) : null; };

export function saveMusicMeta(b) {
  const m = musicProfile();
  const out = { ...m, title: str(b.title ?? m.title, 120) || 'Reference Track', artist: str(b.artist ?? m.artist, 120), license: str(b.license ?? m.license, 300), source: REFERENCE_URL };
  fs.mkdirSync(DIR, { recursive: true });
  if ('allVideos' in b) { if (b.allVideos && !m.hasAudio) throw httpErr(409, 'Upload the song first, then turn this on.'); out.allVideos = !!b.allVideos; }
  writeJSON(META, { id: out.id, title: out.title, artist: out.artist, source: out.source, license: out.license, file: out.file, duration: out.duration, uploadedAt: out.uploadedAt, allVideos: out.allVideos });
  return musicProfile();
}

const TYPES = { 'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/wave': '.wav', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/aac': '.m4a', 'audio/ogg': '.ogg', 'audio/flac': '.flac' };
/** the uploaded bytes must really be audio (ffprobe), at least 1 s long; otherwise nothing is kept */
export function saveMusicFile(buf, type, filename = '') {
  const named = /\.(mp3|wav|m4a|ogg|flac|aac|opus|wma|mp4|webm)$/i.exec(String(filename));
  const ext = TYPES[String(type || '').split(';')[0]] || (named ? named[0].toLowerCase() : '.audio'); // ffprobe below decides
  fs.mkdirSync(DIR, { recursive: true });
  const tmp = path.join(DIR, `upload-${Date.now()}${ext}`);
  fs.writeFileSync(tmp, buf);
  const pr = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name,sample_rate,channels:format=duration', '-of', 'json', tmp], { encoding: 'utf8', timeout: 60000 });
  let j = {}; try { j = JSON.parse(pr.stdout || '{}'); } catch { /* checked */ }
  const dur = Number(j.format?.duration);
  if (!j.streams?.length || !(dur > 1)) { fs.rmSync(tmp, { force: true }); throw httpErr(400, 'That file has no playable audio (checked with ffprobe). Nothing was saved.'); }
  const m = musicProfile();
  if (m.file) fs.rmSync(path.join(DIR, m.file), { force: true });
  const name = `reference-track${ext}`;
  fs.renameSync(tmp, path.join(DIR, name));
  writeJSON(META, { id: m.id, title: m.title, artist: m.artist, source: REFERENCE_URL, license: m.license, file: name, duration: +dur.toFixed(3), codec: j.streams[0].codec_name, sampleRate: Number(j.streams[0].sample_rate), channels: j.streams[0].channels, uploadedAt: now(), allVideos: m.allVideos });
  return musicProfile();
}
export function deleteMusicFile() {
  const m = musicProfile();
  if (m.file) fs.rmSync(path.join(DIR, m.file), { force: true });
  writeJSON(META, { id: m.id, title: m.title, artist: m.artist, source: REFERENCE_URL, license: m.license, file: null, duration: null, uploadedAt: null, allVideos: false });
  return musicProfile();
}

/** per-project choice, validated; NO music unless the user chose YES for this video */
export const MUSIC_DEFAULT = { enabled: false, decided: false, start: 0, volume: 0.55, fadeIn: 0, fadeOut: 0.3, short: 'ask' };
export function cleanMusic(b = {}, old = MUSIC_DEFAULT) {
  const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  return {
    enabled: 'enabled' in b ? !!b.enabled : !!old.enabled,
    decided: 'enabled' in b ? true : !!old.decided,
    start: num(b.start ?? old.start, 0, 0, 3600), volume: num(b.volume ?? old.volume, 0.55, 0, 1.5),
    fadeIn: num(b.fadeIn ?? old.fadeIn, 0, 0, 10), fadeOut: num(b.fadeOut ?? old.fadeOut, 0.3, 0.05, 10),
    short: ['ask', 'loop', 'silence'].includes(b.short ?? old.short) ? (b.short ?? old.short) : 'ask',
  };
}

/**
 * Before a video is made: "all videos" turns music on; otherwise the video needs its own Yes or No.
 * Returns the project's music settings to save (or null when nothing changes). Projects from before the choice existed
 * (no p.music) keep working as they did.
 */
export function musicRule(p) {
  if (!p.music) return null;
  const prof = musicProfile();
  const next = prof.allVideos ? { ...p.music, enabled: true, decided: true, short: p.music.short === 'ask' ? 'loop' : p.music.short } : p.music;
  if (!next.decided) throw httpErr(409, 'Choose background music for this video first: YES or NO (Video Maker > Audio), or turn on "all videos" on the Auto Post page.');
  if (next.enabled && !prof.hasAudio) throw httpErr(409, 'Background music is YES, but no song is uploaded. Upload it in Video Maker > Audio, or choose NO.');
  return next === p.music ? null : next;
}

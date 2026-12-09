// Download Center: every render that passes QA is verified and registered here automatically (pipeline.js calls
// registerVersion after the QA step). Files are referenced in place (persistent paths), never duplicated, unless the
// user configured an output folder, in which case a copy is written there and its location is recorded.
import { DURATION, checkSeconds } from './duration.js';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { ENGINE, projectDir, getProject, readJSON, writeJSON, now, httpErr } from './projects.js';

const REG = path.join(ENGINE, 'downloads.json');
const SETTINGS = path.join(ENGINE, 'download-settings.json');
const registry = () => readJSON(REG, []);
const saveRegistry = (r) => writeJSON(REG, r);
export const downloadSettings = () => ({ outputDir: '', copyOnRegister: false, ...readJSON(SETTINGS, {}) });

export function saveDownloadSettings(b) {
  const s = downloadSettings();
  if ('outputDir' in b) {
    const dir = String(b.outputDir || '').trim().replace(/^"|"$/g, '');
    if (dir) {
      if (!path.isAbsolute(dir)) throw httpErr(400, 'Use an absolute folder path, e.g. C:\\Users\\you\\Videos\\BloxStash');
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw httpErr(400, 'That folder does not exist.');
      try { fs.accessSync(dir, fs.constants.W_OK); } catch { throw httpErr(400, 'BloxStash cannot write to that folder.'); }
    }
    s.outputDir = dir;
  }
  if ('copyOnRegister' in b) s.copyOnRegister = !!b.copyOnRegister && !!s.outputDir;
  writeJSON(SETTINGS, s);
  return s;
}

const probe = (f) => JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,profile,width,height,r_frame_rate,nb_frames,sample_rate,channels:format=format_name,duration,size', '-of', 'json', f], { encoding: 'utf8', timeout: 60000 }).stdout || '{}');

/** Files that make up one finished version, relative to the project folder (only those that exist are offered). */
export function versionFiles(projectId, v) {
  const d = projectDir(projectId);
  const vd = `out/final/v${v}`;
  const cand = {
    captioned: [`${vd}/captioned.mp4`, 'video/final-captioned.mp4'],
    clean: [`${vd}/clean.mp4`, 'video/clean-video.mp4'],
    noMusic: [`${vd}/nomusic.mp4`, 'video/final-without-music.mp4'],
    musicMeta: [`${vd}/music.json`, 'audio/music-metadata.json'],
    narration: ['story/voice/voice_t.wav', 'audio/narration.wav'],
    mix: ['audio/mix.wav', 'audio/audio-mix.wav'],
    captionsJson: [`${vd}/captions.json`, 'captions/captions.json'],
    words: ['story/voice/words.json', 'captions/word-timings.json'],
    srt: [`${vd}/captions.srt`, 'captions/subtitles.srt'],
    captionsGreen: [`${vd}/captions_green.mp4`, 'captions/captions-greenscreen.mp4'],
    captionsAlpha: [`${vd}/captions_alpha.mov`, 'captions/captions-alpha-prores4444.mov'],
    thumbnail: [`${vd}/thumbnail.png`, 'thumbnail/thumbnail.png'],
    thumbnailJpg: [`${vd}/thumbs/best.jpg`, 'thumbnail/thumbnail-best.jpg'],
    thumbnailClean: [`${vd}/thumbs/vertical.png`, 'thumbnail/thumbnail-clean-1080x1920.png'],
    thumbnailText: [`${vd}/thumbs/vertical-text.png`, 'thumbnail/thumbnail-text-1080x1920.png'],
    thumbnailSquare: [`${vd}/thumbs/square.png`, 'thumbnail/thumbnail-1080x1080.png'],
    thumbnailLandscape: [`${vd}/thumbs/landscape.png`, 'thumbnail/thumbnail-1280x720.png'],
    thumbnailMeta: [`${vd}/thumbs/thumbnail.json`, 'thumbnail/thumbnail-metadata.json'],
    qa: [`${vd}/qa.json`, 'reports/quality-report.json'],
    qaText: [`${vd}/qa-report.md`, 'reports/quality-report.md'],
    project: ['project.json', 'project/project.json'],
    script: ['story/script.txt', 'project/script.txt'],
  };
  // the other candidate frames of the best-moment analysis
  try { for (const f of fs.readdirSync(path.join(d, vd, 'thumbs')).filter((x) => /^cand-f\d+\.jpg$/.test(x))) cand[`cand${f.match(/\d+/)[0]}`] = [`${vd}/thumbs/${f}`, `thumbnail/candidates/frame-${f.match(/\d+/)[0]}.jpg`]; } catch { /* no thumbs yet */ }
  const out = {};
  for (const [k, [rel, zipName]] of Object.entries(cand)) {
    const f = path.join(d, rel);
    if (fs.existsSync(f)) out[k] = { rel, zipName, size: fs.statSync(f).size };
  }
  return out;
}

function srtFromCaptions(caps) {
  const ts = (t) => { const ms = Math.round(t * 1000); return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };
  return caps.map((c, i) => `${i + 1}\n${ts(c.in)} --> ${ts(c.out)}\n${c.text}\n`).join('\n');
}

/**
 * Verify a finished version and register it. Throws (and registers nothing) when any check fails, so the Download
 * page never shows a button for a file that does not exist or did not pass QA.
 */
export function registerVersion(projectId, v) {
  const p = getProject(projectId);
  const d = projectDir(projectId);
  const vd = path.join(d, 'out', 'final', `v${v}`);
  const mp4 = path.join(vd, 'captioned.mp4');
  const fail = (m) => { throw new Error(`Not registered for download: ${m}`); };
  if (!fs.existsSync(mp4)) fail('captioned.mp4 does not exist');
  const qa = readJSON(path.join(vd, 'qa.json'), null);
  if (!qa) fail('no quality report');
  if (!qa.passed) fail('quality checks failed');
  const pr = probe(mp4);
  const vs = (pr.streams || []).find((s) => s.codec_type === 'video');
  const as = (pr.streams || []).find((s) => s.codec_type === 'audio');
  if (!/mp4/.test(pr.format?.format_name || '')) fail(`not an MP4 container (${pr.format?.format_name})`);
  if (vs?.codec_name !== 'h264') fail(`video codec ${vs?.codec_name}, expected h264`);
  if (as?.codec_name !== 'aac') fail(`audio codec ${as?.codec_name || 'none'}, expected aac`);
  const version = (p.versions || []).find((x) => x.v === Number(v));
  const [ew, eh] = String(version?.preset || '1080x1920').split('x').map(Number);
  if (vs.width !== ew || vs.height !== eh) fail(`resolution ${vs.width}x${vs.height}, expected ${ew}x${eh}`);
  const duration = Number(pr.format.duration);
  if (version?.seconds && Math.abs(duration - version.seconds) > 0.2) fail(`duration ${duration}s, expected ${version.seconds}s`);
  if (!checkSeconds(duration).ok) fail(`length ${duration.toFixed(2)} s is outside the ${DURATION.min}-${DURATION.max} s rule`);
  const nbv = Number(vs.nb_frames), nba = Number(pr.format.duration);
  const expFrames = Math.round(duration * 30);
  if (Number.isFinite(nbv) && Math.abs(nbv - expFrames) > 2) fail(`video has ${nbv} frames, expected about ${expFrames}`);
  void nba;
  // playable: decode every frame; any decoder error blocks registration
  const dec = spawnSync('ffmpeg', ['-v', 'error', '-i', mp4, '-f', 'null', '-'], { encoding: 'utf8', timeout: 600000 });
  if (dec.status !== 0 || (dec.stderr || '').trim()) fail(`decode check failed: ${(dec.stderr || '').trim().slice(0, 200)}`);
  // thumbnail (PNG) from the hook, and an SRT next to captions.json
  // the thumbnail is made by the best-moment analysis (thumbnail.js) right after registration, never from a fixed second
  const caps = readJSON(path.join(vd, 'captions.json'), null);
  if (caps) fs.writeFileSync(path.join(vd, 'captions.srt'), srtFromCaptions(caps));
  const [n, dn] = String(vs.r_frame_rate).split('/').map(Number);
  const entry = {
    id: `${projectId}--v${v}`, projectId, version: Number(v), title: p.title, project: p.title, format: 'MP4 (H.264 + AAC)',
    createdAt: version?.at || now(), registeredAt: now(), duration: +duration.toFixed(2), width: vs.width, height: vs.height, fps: +(n / (dn || 1)).toFixed(2),
    captionsBurned: version?.captionsBurned !== false, skills: version?.skills || null,
    size: Number(pr.format.size), target: p.targetSeconds || null, frames: Number(vs.nb_frames) || null, length: { ...checkSeconds(duration), state: 'pass' }, audio: `${as.codec_name} ${as.sample_rate} Hz ${as.channels}ch`, status: 'completed',
    qa: { passed: true, fails: 0, warnings: qa.checks.filter((c) => c.status === 'warn').length, checks: qa.checks.length },
    verified: { exists: true, container: pr.format.format_name, video: `${vs.codec_name} ${vs.profile}`, audio: as.codec_name, resolution: `${vs.width}x${vs.height}`, duration, decoded: true },
    files: versionFiles(projectId, v), savedTo: null,
  };
  const s = downloadSettings();
  if (s.copyOnRegister && s.outputDir) entry.savedTo = copyOut(entry, s.outputDir);
  const reg = registry().filter((x) => x.id !== entry.id);
  reg.unshift(entry);
  saveRegistry(reg);
  return entry;
}

function copyOut(entry, outDir) {
  const base = path.join(outDir, safeName(entry.title), `v${entry.version}`);
  for (const f of Object.values(entry.files)) {
    const dst = path.join(base, f.zipName);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(projectDir(entry.projectId), f.rel), dst);
  }
  return base;
}
const safeName = (t) => String(t || 'video').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'video';

/** Download list: registered (completed) versions plus projects that are rendering or failed (no download buttons). */
export function listDownloads(listProjects) {
  const reg = registry().map((e) => {
    const length = { ...checkSeconds(e.duration), state: checkSeconds(e.duration).ok ? 'pass' : 'fail' };
    const x = { ...e, length, files: versionFiles(e.projectId, e.version), missing: !fs.existsSync(path.join(projectDir(e.projectId), `out/final/v${e.version}/captioned.mp4`)) };
    // made before the 50-60 s rule (or otherwise outside it): never shown as completed
    if (!length.ok) Object.assign(x, { status: 'failed', lengthFail: true, error: `Length ${e.duration} s is outside the ${DURATION.min}-${DURATION.max} s rule` });
    return x;
  });
  const extra = [];
  for (const p of listProjects()) {
    const jobs = readJSON(path.join(projectDir(p.id), 'logs', 'jobs.json'), []);
    const j = jobs[0];
    if (j && ['queued', 'running'].includes(j.state) && j.steps.includes('frames')) extra.push({ id: `${p.id}--job-${j.id}`, projectId: p.id, title: p.title, project: p.title, status: 'rendering', createdAt: j.createdAt, step: j.step, frames: j.frames, files: {} });
    for (const v of p.versions || []) if (!v.passed) extra.push({ id: `${p.id}--v${v.v}`, projectId: p.id, version: v.v, title: p.title, project: p.title, status: 'failed', createdAt: v.at, duration: v.seconds, error: 'Quality checks failed', files: {} });
    if (j && j.state === 'failed' && j.steps.includes('frames')) extra.push({ id: `${p.id}--job-${j.id}`, projectId: p.id, title: p.title, project: p.title, status: 'failed', createdAt: j.createdAt, error: j.errors?.at(-1)?.message || 'render failed', files: {} });
  }
  return [...reg, ...extra];
}

export function deleteDownload(id, { deleteFiles }) {
  const reg = registry();
  const e = reg.find((x) => x.id === id);
  if (!e) throw httpErr(404, 'not in the download library');
  saveRegistry(reg.filter((x) => x.id !== id));
  if (deleteFiles) {
    fs.rmSync(path.join(projectDir(e.projectId), 'out', 'final', `v${e.version}`), { recursive: true, force: true });
    const p = getProject(e.projectId);
    p.versions = (p.versions || []).filter((x) => x.v !== e.version);
    writeJSON(path.join(projectDir(e.projectId), 'project.json'), p);
  }
  return { deleted: id, filesDeleted: !!deleteFiles };
}

export const getDownload = (id) => { const e = registry().find((x) => x.id === id); if (!e) throw httpErr(404, 'not in the download library'); const ok = checkSeconds(e.duration).ok; return { ...e, ...(ok ? {} : { status: 'failed', lengthFail: true }), length: { ...checkSeconds(e.duration), state: ok ? 'pass' : 'fail' }, files: versionFiles(e.projectId, e.version) }; };

// ------------------------------------------------------------------ ZIP (stored entries; MP4/WAV/MOV are already compressed)
export async function streamZip(res, entry, keys) {
  const files = Object.entries(entry.files).filter(([k]) => !keys?.length || keys.includes(k));
  if (!files.length) throw httpErr(400, 'no files selected');
  const root = safeName(entry.title) + (entry.version > 1 ? `-v${entry.version}` : '');
  const dir = projectDir(entry.projectId);
  const central = [];
  let offset = 0;
  const write = (buf) => new Promise((ok) => { offset += buf.length; if (!res.write(buf)) res.once('drain', ok); else ok(); });
  const dosTime = (d) => ({ time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() });
  const totalSize = files.reduce((a, [, f]) => a + f.size, 0);
  if (totalSize > 3.9e9) throw httpErr(413, 'The selected files exceed 4 GB; download them separately.');
  res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${root}.zip"`, 'Cache-Control': 'no-store' });
  for (const [, f] of files) {
    const abs = path.join(dir, f.rel);
    let crc = 0;
    for await (const chunk of fs.createReadStream(abs)) crc = zlib.crc32(chunk, crc);
    const name = Buffer.from(`${root}/${f.zipName}`, 'utf8');
    const { time, date } = dosTime(fs.statSync(abs).mtime);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(0, 8);
    h.writeUInt16LE(time, 10); h.writeUInt16LE(date, 12); h.writeUInt32LE(crc >>> 0, 14); h.writeUInt32LE(f.size, 18); h.writeUInt32LE(f.size, 22);
    h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
    const at = offset;
    await write(h); await write(name);
    for await (const chunk of fs.createReadStream(abs)) await write(chunk);
    central.push({ name, crc, size: f.size, at, time, date });
  }
  const cdStart = offset;
  for (const c of central) {
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(20, 6); h.writeUInt16LE(0x0800, 8); h.writeUInt16LE(0, 10);
    h.writeUInt16LE(c.time, 12); h.writeUInt16LE(c.date, 14); h.writeUInt32LE(c.crc >>> 0, 16); h.writeUInt32LE(c.size, 20); h.writeUInt32LE(c.size, 24);
    h.writeUInt16LE(c.name.length, 28); h.writeUInt32LE(c.at, 42);
    await write(h); await write(c.name);
  }
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(central.length, 8); e.writeUInt16LE(central.length, 10);
  e.writeUInt32LE(offset - cdStart, 12); e.writeUInt32LE(cdStart, 16);
  await write(e);
  res.end();
}

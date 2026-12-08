// Local backend for the 3D studio, mounted into the Vite dev/preview server.
//   /api/health             what the backend can do (FFmpeg present, ElevenLabs key set)
//   /api/tts, /api/tts/voices  ElevenLabs proxy — the key comes from ELEVENLABS_API_KEY
//                           in .env.local and never reaches the browser
//   /api/render/*           FFmpeg encoder: receives rendered JPEG frames + a WAV mix,
//                           produces an H.264/AAC MP4 in ./renders/
// FFmpeg only encodes; every frame is rendered by the Three.js engine in the page.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SIZES = new Set(['1080x1920', '720x1280', '1920x1080', '1080x1080']);
const jobs = new Map();

function ffmpegInfo() {
  try {
    const r = spawnSync('ffmpeg', ['-hide_banner', '-version'], { encoding: 'utf8', timeout: 8000 });
    if (r.status === 0) return { ok: true, version: (r.stdout.split('\n')[0] || '').slice(0, 80) };
  } catch {
    /* not installed */
  }
  return { ok: false, version: '' };
}

function send(res, status, body, type = 'application/json') {
  res.statusCode = status;
  res.setHeader('Content-Type', type);
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req, limit = 50 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('Request body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function probe(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size:stream=codec_type,codec_name,width,height,r_frame_rate', '-of', 'json', file], { encoding: 'utf8', timeout: 20000 });
  if (r.status !== 0) return { ok: false, error: r.stderr };
  const j = JSON.parse(r.stdout);
  const v = j.streams.find((s) => s.codec_type === 'video');
  const a = j.streams.find((s) => s.codec_type === 'audio');
  const duration = Number(j.format.duration);
  return {
    ok: true,
    duration,
    width: v?.width,
    height: v?.height,
    video: v?.codec_name,
    audio: a?.codec_name || null,
    fps: v?.r_frame_rate,
    summary: `${v?.codec_name} ${v?.width}x${v?.height} @ ${v?.r_frame_rate}, ${a ? a.codec_name + ' audio' : 'no audio'}, ${duration.toFixed(2)}s`,
  };
}

export function studioServer() {
  let root = process.cwd();
  let env = {};
  let ff = null;
  const rendersDir = () => path.join(root, 'renders');

  // Renders interrupted by a server restart leave truncated files; remove
  // anything too small to be a valid MP4 and stale temp audio.
  function sweepBrokenRenders() {
    try {
      const dir = rendersDir();
      if (!fs.existsSync(dir)) return;
      for (const name of fs.readdirSync(dir)) {
        const file = path.join(dir, name);
        if (name.endsWith('.mp4') && fs.statSync(file).size < 1024) fs.rmSync(file, { force: true });
      }
      fs.rmSync(path.join(dir, '.work'), { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }

  async function handle(req, res, next) {
    const url = new URL(req.url, 'http://local');
    const p = url.pathname;
    if (!p.startsWith('/api/') && !p.startsWith('/renders/')) return next();
    try {
      if (p === '/api/health') {
        ff = ff || ffmpegInfo();
        return send(res, 200, { ok: true, ffmpeg: ff.ok, ffmpegVersion: ff.version, elevenlabs: !!env.ELEVENLABS_API_KEY });
      }

      // ---------------------------------------------------------- ElevenLabs proxy
      if (p === '/api/tts/voices') {
        if (!env.ELEVENLABS_API_KEY) return send(res, 400, { error: 'ELEVENLABS_API_KEY is not set in .env.local' });
        const r = await fetch('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': env.ELEVENLABS_API_KEY } });
        return send(res, r.status, Buffer.from(await r.arrayBuffer()), 'application/json');
      }
      if (p === '/api/tts' && req.method === 'POST') {
        if (!env.ELEVENLABS_API_KEY) return send(res, 400, { error: 'ELEVENLABS_API_KEY is not set in .env.local' });
        const body = JSON.parse((await readBody(req, 200000)).toString('utf8') || '{}');
        const voiceId = String(body.voiceId || '').replace(/[^A-Za-z0-9]/g, '');
        const text = String(body.text || '').slice(0, 2500);
        if (!voiceId || !text) return send(res, 400, { error: 'voiceId and text are required' });
        const r = await fetch('https://api.elevenlabs.io/v1/text-to-speech/' + voiceId, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'xi-api-key': env.ELEVENLABS_API_KEY, Accept: 'audio/mpeg' },
          body: JSON.stringify({ text, model_id: body.model_id || 'eleven_multilingual_v2', voice_settings: body.voice_settings }),
        });
        return send(res, r.status, Buffer.from(await r.arrayBuffer()), r.headers.get('content-type') || 'application/octet-stream');
      }

      // ---------------------------------------------------------- snapshots (thumbnails)
      if (p === '/api/snapshot' && req.method === 'POST') {
        const name = String(url.searchParams.get('name') || 'thumb').toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 60) || 'thumb';
        const data = await readBody(req, 30 * 1024 * 1024);
        if (data.length < 8 || data.readUInt32BE(0) !== 0x89504e47) return send(res, 400, { error: 'Expected a PNG image' });
        const dir = path.join(rendersDir(), 'thumbnails');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, name + '.png');
        fs.writeFileSync(file, data);
        return send(res, 200, { path: file, url: '/renders/thumbnails/' + name + '.png' });
      }

      // ---------------------------------------------------------- FFmpeg render jobs
      if (p === '/api/render/start' && req.method === 'POST') {
        ff = ff || ffmpegInfo();
        if (!ff.ok) return send(res, 503, { error: 'FFmpeg is not installed or not on PATH.' });
        const b = JSON.parse((await readBody(req, 20000)).toString('utf8') || '{}');
        const size = `${b.width}x${b.height}`;
        if (!SIZES.has(size)) return send(res, 400, { error: 'Unsupported size ' + size });
        const fps = [24, 30, 60].includes(Number(b.fps)) ? Number(b.fps) : 30;
        const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        fs.mkdirSync(path.join(rendersDir(), '.work'), { recursive: true });
        const slug = String(b.title || 'video').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'video';
        jobs.set(id, { id, width: b.width, height: b.height, fps, input: b.input === 'rgba' ? 'rgba' : 'jpeg', frames: 0, expected: Number(b.frames) || 0, out: path.join(rendersDir(), `${slug}-${id}.mp4`), wav: path.join(rendersDir(), '.work', `${id}.wav`), proc: null, log: '' });
        return send(res, 200, { id });
      }
      const m = p.match(/^\/api\/render\/([a-z0-9]+)\/(audio|begin|frames|finish|abort)$/);
      if (m && req.method === 'POST') {
        const job = jobs.get(m[1]);
        if (!job) return send(res, 404, { error: 'Unknown render job' });
        const action = m[2];
        if (action === 'audio') {
          fs.writeFileSync(job.wav, await readBody(req, 400 * 1024 * 1024));
          return send(res, 200, { ok: true });
        }
        if (action === 'begin') {
          const args = job.input === 'rgba'
            ? ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${job.width}x${job.height}`, '-framerate', String(job.fps), '-i', 'pipe:0']
            : ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(job.fps), '-c:v', 'mjpeg', '-i', 'pipe:0'];
          if (fs.existsSync(job.wav)) args.push('-i', job.wav);
          args.push('-map', '0:v:0');
          if (fs.existsSync(job.wav)) args.push('-map', '1:a:0', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000');
          if (job.input === 'rgba') args.push('-vf', 'vflip'); // WebGL rows are bottom-up
          args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-r', String(job.fps), '-movflags', '+faststart', '-shortest', job.out);
          job.proc = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] });
          job.proc.stderr.on('data', (d) => (job.log = (job.log + d.toString()).slice(-4000)));
          job.exit = new Promise((resolve) => job.proc.on('close', resolve));
          job.proc.stdin.on('error', (e) => (job.log += '\nstdin: ' + e.message));
          return send(res, 200, { ok: true });
        }
        if (action === 'frames') {
          if (!job.proc) return send(res, 409, { error: 'Encoder not started' });
          const data = await readBody(req, 200 * 1024 * 1024);
          if (job.input === 'rgba' && data.length % (job.width * job.height * 4) !== 0) return send(res, 400, { error: 'Frame batch size does not match ' + job.width + 'x' + job.height + ' RGBA' });
          if (job.proc.exitCode !== null) return send(res, 500, { error: 'FFmpeg exited: ' + job.log });
          if (!job.proc.stdin.write(data)) await new Promise((r) => job.proc.stdin.once('drain', r));
          job.frames++;
          return send(res, 200, { ok: true });
        }
        if (action === 'finish') {
          if (!job.proc) return send(res, 409, { error: 'Encoder not started' });
          job.proc.stdin.end();
          const code = await job.exit;
          fs.rmSync(job.wav, { force: true });
          jobs.delete(job.id);
          if (code !== 0 || !fs.existsSync(job.out)) {
            fs.rmSync(job.out, { force: true });
            jobs.delete(job.id);
            return send(res, 500, { error: `FFmpeg exited with code ${code}: ${job.log.trim()}` });
          }
          const info = probe(job.out);
          if (!info.ok) return send(res, 500, { error: 'FFprobe could not read the output: ' + info.error });
          return send(res, 200, { url: '/renders/' + path.basename(job.out), path: job.out, probe: info });
        }
        if (action === 'abort') {
          try {
            job.proc?.kill('SIGKILL');
          } catch {
            /* already gone */
          }
          fs.rmSync(job.wav, { force: true });
          fs.rmSync(job.out, { force: true });
          jobs.delete(job.id);
          return send(res, 200, { ok: true });
        }
      }
      if (p.startsWith('/renders/thumbnails/')) {
        const name = path.basename(decodeURIComponent(p));
        const file = path.join(rendersDir(), 'thumbnails', name);
        if (!/\.png$/i.test(name) || !fs.existsSync(file)) return send(res, 404, { error: 'Not found' });
        res.setHeader('Content-Type', 'image/png');
        return fs.createReadStream(file).pipe(res);
      }
      if (p.startsWith('/renders/')) {
        const name = path.basename(decodeURIComponent(p));
        const file = path.join(rendersDir(), name);
        if (!/\.mp4$/i.test(name) || !fs.existsSync(file)) return send(res, 404, { error: 'Not found' });
        const stat = fs.statSync(file);
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Content-Length', stat.size);
        res.setHeader('Accept-Ranges', 'bytes');
        return fs.createReadStream(file).pipe(res);
      }
      return next();
    } catch (error) {
      return send(res, 500, { error: error.message || String(error) });
    }
  }

  return {
    name: 'blockviral-studio-server',
    configResolved(config) {
      root = config.root;
      env = config.env && config.env.ELEVENLABS_API_KEY !== undefined ? config.env : {};
    },
    configureServer(server) {
      sweepBrokenRenders();
      server.middlewares.use(handle);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handle);
    },
    setEnv(e) {
      env = e;
    },
  };
}

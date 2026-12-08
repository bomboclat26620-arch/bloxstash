import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import { projectDuration } from '../engine/timeline.js';
import { renderSoundtrack, audioBufferToWav } from './soundtrack.js';
import { drawOverlay } from './overlay.js';
import { serverHealth } from './voice.js';

// Real MP4 export. Every frame is rendered by the 3D engine at the export
// resolution with the director camera, captions are composited, and frames
// are encoded to H.264 with an AAC soundtrack:
//   • primary: local FFmpeg via the dev-server render endpoint (libx264 + AAC,
//     file also written to ./renders/), or
//   • fallback: WebCodecs VideoEncoder/AudioEncoder + mp4-muxer in the browser.

export class ExportCancelled extends Error {}

export async function exportMp4({ engine, project, width, height, fps = 30, clips = {}, names = {}, onProgress, signal, prefer }) {
  const duration = projectDuration(project);
  if (!(duration > 0)) throw new Error('The project has no scenes to render.');
  const frames = Math.ceil(duration * fps);
  const report = (stage, k, msg) => onProgress?.({ stage, k: Math.max(0, Math.min(1, k)), message: msg });
  const warnings = [];

  report('audio', 0, 'Mixing soundtrack (music, SFX, voice)…');
  const audio = await renderSoundtrack(project, clips, 48000);
  if (signal?.aborted) throw new ExportCancelled('Export cancelled');

  const health = await serverHealth(true);
  let backend = prefer || (health.ffmpeg ? 'ffmpeg' : 'webcodecs');
  if (backend === 'webcodecs' && !(await webcodecsSupport(width, height, fps))) {
    if (health.ffmpeg) backend = 'ffmpeg';
    else throw new Error('This browser cannot encode H.264 (WebCodecs) and the local FFmpeg render server is not running. Start the app with "npm run dev" so FFmpeg can encode the MP4.');
  }

  const comp = document.createElement('canvas');
  comp.width = width;
  comp.height = height;
  const g = comp.getContext('2d');
  const overlay = document.createElement('canvas');
  overlay.width = width;
  overlay.height = height;
  const og = overlay.getContext('2d');

  const renderFrame = (i) => {
    const t = Math.min(duration - 0.0001, i / fps);
    const glCanvas = engine.renderExportFrame(t, width, height);
    g.drawImage(glCanvas, 0, 0, width, height);
    drawOverlay(og, width, height, project, t, names);
    g.drawImage(overlay, 0, 0);
    return t;
  };

  const started = performance.now();
  const eta = (i) => {
    const el = (performance.now() - started) / 1000;
    const rate = i / Math.max(0.001, el);
    return rate > 0 ? Math.round((frames - i) / rate) : 0;
  };

  let result;
  try {
    if (backend === 'ffmpeg') result = await encodeWithServer();
    else result = await encodeWithWebCodecs();
  } finally {
    engine.endExport();
  }
  report('verify', 0.98, 'Verifying the MP4…');
  let check = await verifyMp4(result.blob);
  if (!check.ok && check.reason !== 'missing MP4 ftyp header' && result.probe?.duration > 0) {
    // The browser itself may lack an H.264 decoder; FFprobe already parsed the file.
    warnings.push(`This browser could not play the MP4 (${check.reason}), but FFprobe verified it: ${result.probe.summary}.`);
    check = { ok: true, duration: result.probe.duration, width: result.probe.width, height: result.probe.height, viaProbe: true };
  }
  if (!check.ok) throw new Error('The encoded file failed verification: ' + check.reason);
  report('done', 1, `Done — ${frames} frames, ${(result.blob.size / 1048576).toFixed(1)} MB`);
  return { ...result, frames, duration, backend, warnings, check };

  // ----------------------------------------------------------- FFmpeg (server)
  async function encodeWithServer() {
    report('encode', 0, 'Starting FFmpeg encoder…');
    const start = await fetch('/api/render/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ width, height, fps, frames, title: project.title, hasAudio: true, input: 'rgba' }),
    });
    if (!start.ok) throw new Error('FFmpeg start failed: ' + (await start.text()));
    const { id } = await start.json();
    try {
      const wav = audioBufferToWav(audio);
      const up = await fetch(`/api/render/${id}/audio`, { method: 'POST', body: wav });
      if (!up.ok) throw new Error('Audio upload failed: ' + (await up.text()));
      const go = await fetch(`/api/render/${id}/begin`, { method: 'POST' });
      if (!go.ok) throw new Error('FFmpeg failed to start: ' + (await go.text()));
      // Raw RGBA frames (read straight from WebGL, captions composited on the
      // GPU) are streamed to FFmpeg; one upload is in flight while the next
      // batch renders.
      const frameBytes = width * height * 4;
      const BATCH = Math.max(1, Math.min(8, Math.floor((48 * 1024 * 1024) / frameBytes)));
      let buf = new Uint8Array(frameBytes * BATCH);
      let n = 0;
      let inflight = null;
      const upload = async (bytes) => {
        const r = await fetch(`/api/render/${id}/frames`, { method: 'POST', body: bytes });
        if (!r.ok) throw new Error('FFmpeg rejected frames: ' + (await r.text()));
      };
      for (let i = 0; i < frames; i++) {
        if (signal?.aborted) throw new ExportCancelled('Export cancelled');
        const t = Math.min(duration - 0.0001, i / fps);
        drawOverlay(og, width, height, project, t, names);
        engine.renderExportPixels(t, width, height, overlay, buf.subarray(n * frameBytes, (n + 1) * frameBytes));
        n++;
        if (n === BATCH || i === frames - 1) {
          if (inflight) await inflight;
          inflight = upload(buf.subarray(0, n * frameBytes));
          buf = new Uint8Array(frameBytes * BATCH);
          n = 0;
          report('encode', (i + 1) / frames * 0.95, `Rendering frame ${i + 1}/${frames} · ~${eta(i + 1)}s left`);
        }
      }
      if (inflight) await inflight;
      report('encode', 0.96, 'FFmpeg is finishing the MP4…');
      const fin = await fetch(`/api/render/${id}/finish`, { method: 'POST' });
      const info = await fin.json().catch(() => ({}));
      if (!fin.ok) throw new Error('FFmpeg failed: ' + (info.error || fin.statusText));
      const file = await fetch(info.url);
      if (!file.ok) throw new Error('Could not download the rendered file.');
      const blob = await file.blob();
      return { blob: new Blob([blob], { type: 'video/mp4' }), serverUrl: info.url, serverPath: info.path, probe: info.probe };
    } catch (error) {
      fetch(`/api/render/${id}/abort`, { method: 'POST' }).catch(() => {});
      throw error;
    }
  }

  // ----------------------------------------------------------- WebCodecs (browser)
  async function encodeWithWebCodecs() {
    const codec = await pickAvc(width, height, fps);
    const muxer = new Muxer({
      target: new ArrayBufferTarget(),
      video: { codec: 'avc', width, height, frameRate: fps },
      audio: (await aacSupported()) ? { codec: 'aac', numberOfChannels: 2, sampleRate: 48000 } : undefined,
      fastStart: 'in-memory',
    });
    let failure = null;
    const venc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => (failure = e) });
    venc.configure({ codec, width, height, bitrate: width * height * fps * 0.12, framerate: fps, latencyMode: 'quality', avc: { format: 'avc' } });
    for (let i = 0; i < frames; i++) {
      if (signal?.aborted) throw new ExportCancelled('Export cancelled');
      if (failure) throw new Error('H.264 encoder error: ' + failure.message);
      renderFrame(i);
      const frame = new VideoFrame(comp, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
      venc.encode(frame, { keyFrame: i % (fps * 2) === 0 });
      frame.close();
      while (venc.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 2));
      if (i % 5 === 0) {
        report('encode', (i + 1) / frames * 0.9, `Rendering frame ${i + 1}/${frames} · ~${eta(i + 1)}s left`);
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    await venc.flush();
    venc.close();
    if (await aacSupported()) {
      report('encode', 0.93, 'Encoding AAC audio…');
      const aenc = new AudioEncoder({ output: (chunk, meta) => muxer.addAudioChunk(chunk, meta), error: (e) => (failure = e) });
      aenc.configure({ codec: 'mp4a.40.2', numberOfChannels: 2, sampleRate: 48000, bitrate: 160000 });
      const L = audio.getChannelData(0);
      const R = audio.getChannelData(1);
      const N = 4800;
      for (let i = 0; i < audio.length; i += N) {
        const n = Math.min(N, audio.length - i);
        const planar = new Float32Array(n * 2);
        planar.set(L.subarray(i, i + n), 0);
        planar.set(R.subarray(i, i + n), n);
        const data = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((i / 48000) * 1e6), data: planar });
        aenc.encode(data);
        data.close();
      }
      await aenc.flush();
      aenc.close();
    } else warnings.push('This browser cannot encode AAC, so the MP4 has no audio track.');
    if (failure) throw new Error('Encoder error: ' + failure.message);
    muxer.finalize();
    return { blob: new Blob([muxer.target.buffer], { type: 'video/mp4' }) };
  }
}

async function pickAvc(width, height, fps) {
  for (const codec of ['avc1.640033', 'avc1.640028', 'avc1.4d0033', 'avc1.42003e']) {
    try {
      const s = await VideoEncoder.isConfigSupported({ codec, width, height, framerate: fps, bitrate: 8e6 });
      if (s.supported) return codec;
    } catch {
      /* try next */
    }
  }
  throw new Error('No H.264 profile is supported by this browser at ' + width + 'x' + height);
}
export async function webcodecsSupport(width = 1080, height = 1920, fps = 30) {
  if (typeof VideoEncoder === 'undefined') return false;
  try {
    await pickAvc(width, height, fps);
    return true;
  } catch {
    return false;
  }
}
async function aacSupported() {
  if (typeof AudioEncoder === 'undefined') return false;
  try {
    return (await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', numberOfChannels: 2, sampleRate: 48000, bitrate: 160000 })).supported;
  } catch {
    return false;
  }
}

/** Check the container signature and that a <video> element can read it. */
export async function verifyMp4(blob) {
  if (!blob || blob.size < 1000) return { ok: false, reason: 'file is empty' };
  const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const ftyp = String.fromCharCode(...head.slice(4, 8));
  if (ftyp !== 'ftyp') return { ok: false, reason: 'missing MP4 ftyp header' };
  const url = URL.createObjectURL(blob);
  try {
    const meta = await new Promise((resolve, reject) => {
      const v = document.createElement('video');
      v.muted = true;
      v.preload = 'metadata';
      const timer = setTimeout(() => reject(new Error('timed out reading metadata')), 15000);
      v.onloadedmetadata = () => {
        clearTimeout(timer);
        resolve({ duration: v.duration, width: v.videoWidth, height: v.videoHeight });
      };
      v.onerror = () => {
        clearTimeout(timer);
        reject(new Error(v.error?.message || 'the browser could not decode it'));
      };
      v.src = url;
    });
    return { ok: true, ...meta };
  } catch (e) {
    return { ok: false, reason: e.message };
  } finally {
    URL.revokeObjectURL(url);
  }
}

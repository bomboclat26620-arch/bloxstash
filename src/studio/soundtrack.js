// Timeline audio. The same scheduling code drives live preview (AudioContext)
// and export (OfflineAudioContext), so the MP4 soundtrack matches the preview:
// original synthesized score + SFX + ElevenLabs voice clips at their timeline
// positions.

import { audioEvents, projectDuration } from '../engine/timeline.js';

function tone(ctx, dest, freq, when, len, type, gain) {
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type || 'sine';
  o.frequency.setValueAtTime(freq, when);
  g.gain.setValueAtTime(0.0001, when);
  g.gain.exponentialRampToValueAtTime(Math.max(0.001, gain), when + 0.03);
  g.gain.exponentialRampToValueAtTime(0.0001, when + len);
  o.connect(g);
  g.connect(dest);
  o.start(when);
  o.stop(when + len + 0.05);
}

function noise(ctx, dest, when, len, gain, freq, type) {
  const n = Math.max(1, Math.floor(ctx.sampleRate * len));
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const f = ctx.createBiquadFilter();
  f.type = type || 'lowpass';
  f.frequency.value = freq || 400;
  const g = ctx.createGain();
  g.gain.value = gain;
  src.connect(f);
  f.connect(g);
  g.connect(dest);
  src.start(when);
}

export const MUSIC = ['Suspense', 'Piano', 'Upbeat', 'Horror', 'Christmas', 'No Music'];

/** Schedule the original score between `from` and `to` (context seconds). */
export function scheduleMusic(ctx, dest, style, from, to) {
  if (style === 'No Music') return;
  const bar = style === 'Upbeat' ? 0.8 : 1.6;
  for (let t = from; t < to; t += bar) {
    const n = t;
    if (style === 'Suspense') {
      tone(ctx, dest, 55, n, 2.6, 'sine', 0.16);
      tone(ctx, dest, 110, n + 0.02, 2.2, 'sine', 0.04);
      tone(ctx, dest, 57.7, n + 1.3, 1.6, 'sine', 0.04);
    } else if (style === 'Piano') {
      const chord = [[220, 261.63, 329.63], [174.61, 220, 261.63], [196, 246.94, 293.66], [164.81, 207.65, 246.94]][Math.floor((t - from) / bar) % 4];
      chord.forEach((f, i) => tone(ctx, dest, f, n + i * 0.18, 1.5, 'triangle', 0.07));
    } else if (style === 'Upbeat') {
      [392, 523.25, 659.25, 523.25].forEach((f, i) => tone(ctx, dest, f, n + i * 0.18, 0.22, 'square', 0.03));
      tone(ctx, dest, 98, n, 0.16, 'triangle', 0.09);
      noise(ctx, dest, n + 0.4, 0.05, 0.05, 6000, 'highpass');
    } else if (style === 'Horror') {
      tone(ctx, dest, 46, n, 1.4, 'sawtooth', 0.04);
      tone(ctx, dest, 49, n + 0.1, 1.2, 'sawtooth', 0.035);
      tone(ctx, dest, 52, n + 0.62, 0.5, 'sine', 0.1);
    } else if (style === 'Christmas') {
      [1046.5, 1318.5, 1568, 1046.5].forEach((f, i) => tone(ctx, dest, f, n + i * 0.34, 0.5, 'sine', 0.045));
      tone(ctx, dest, 261.63, n, 0.7, 'triangle', 0.04);
    }
  }
}

export function scheduleSfx(ctx, dest, name, when) {
  const o = () => ctx.createOscillator();
  if (name === 'Door') {
    const a = o();
    const g = ctx.createGain();
    a.type = 'sawtooth';
    a.frequency.setValueAtTime(200, when);
    a.frequency.exponentialRampToValueAtTime(80, when + 1);
    g.gain.setValueAtTime(0.16, when);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 1.05);
    a.connect(g);
    g.connect(dest);
    a.start(when);
    a.stop(when + 1.1);
  } else if (name === 'Footsteps') [0, 0.3, 0.6, 0.9].forEach((t) => noise(ctx, dest, when + t, 0.09, 0.25, 900));
  else if (name === 'Phone') [0, 0.28, 1.2, 1.48].forEach((t) => tone(ctx, dest, 1500, when + t, 0.2, 'square', 0.05));
  else if (name === 'Heartbeat') [0, 0.18, 0.9, 1.08].forEach((t) => tone(ctx, dest, 55, when + t, 0.18, 'sine', 0.3));
  else if (name === 'Thunder') {
    noise(ctx, dest, when, 1.6, 0.4, 220);
    tone(ctx, dest, 42, when, 1.4, 'sine', 0.15);
  } else if (name === 'Slam') {
    noise(ctx, dest, when, 0.25, 0.4, 320);
    tone(ctx, dest, 48, when, 0.3, 'sine', 0.25);
  } else if (name === 'Whoosh') noise(ctx, dest, when, 0.5, 0.2, 1400, 'bandpass');
  else if (name === 'Glass') {
    noise(ctx, dest, when, 0.2, 0.3, 2600, 'highpass');
    tone(ctx, dest, 1800, when, 0.15, 'triangle', 0.06);
  } else if (name === 'Bell') {
    tone(ctx, dest, 800, when, 1.2, 'sine', 0.14);
    tone(ctx, dest, 1600, when + 0.01, 0.6, 'sine', 0.05);
  } else if (name === 'Scream') {
    const a = o();
    const g = ctx.createGain();
    a.type = 'sawtooth';
    a.frequency.setValueAtTime(700, when);
    a.frequency.exponentialRampToValueAtTime(220, when + 0.8);
    g.gain.setValueAtTime(0.08, when);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.85);
    a.connect(g);
    g.connect(dest);
    a.start(when);
    a.stop(when + 0.9);
  }
}

/**
 * Render the full soundtrack offline. `clips` maps voice event key →
 * AudioBuffer (decoded ElevenLabs audio). Returns an AudioBuffer.
 */
export async function renderSoundtrack(project, clips, sampleRate = 48000) {
  const total = Math.max(0.5, projectDuration(project));
  const ctx = new OfflineAudioContext(2, Math.ceil(total * sampleRate), sampleRate);
  const master = ctx.createDynamicsCompressor();
  master.connect(ctx.destination);
  const music = ctx.createGain();
  music.gain.value = project.musicVol ?? 0.25;
  music.connect(master);
  const sfx = ctx.createGain();
  sfx.gain.value = project.sfxVol ?? 0.6;
  sfx.connect(master);
  const voice = ctx.createGain();
  voice.gain.value = project.voiceVol ?? 1;
  voice.connect(master);
  scheduleMusic(ctx, music, project.music || 'Suspense', 0, total);
  for (const ev of audioEvents(project)) {
    if (ev.type === 'sfx') scheduleSfx(ctx, sfx, ev.name, ev.at);
    else if (clips[ev.key]) {
      const src = ctx.createBufferSource();
      src.buffer = clips[ev.key];
      src.connect(voice);
      src.start(ev.at);
      // Duck the music while someone speaks.
      music.gain.setTargetAtTime((project.musicVol ?? 0.25) * 0.4, ev.at, 0.08);
      music.gain.setTargetAtTime(project.musicVol ?? 0.25, ev.at + clips[ev.key].duration, 0.3);
    }
  }
  return ctx.startRendering();
}

/** Per-frame loudness envelope (0..1) of a voice clip, used to drive mouths. */
export function envelope(buffer, fps = 60) {
  const data = buffer.getChannelData(0);
  const step = Math.floor(buffer.sampleRate / fps);
  const out = new Float32Array(Math.ceil(data.length / step));
  let peak = 0.0001;
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (let j = i * step; j < Math.min(data.length, (i + 1) * step); j++) sum += data[j] * data[j];
    out[i] = Math.sqrt(sum / step);
    peak = Math.max(peak, out[i]);
  }
  for (let i = 0; i < out.length; i++) out[i] = Math.min(1, out[i] / (peak * 0.7));
  return { fps, values: out };
}

/** 16-bit PCM WAV encoding (used to send the mix to the FFmpeg encoder). */
export function audioBufferToWav(buffer) {
  const ch = buffer.numberOfChannels;
  const len = buffer.length;
  const out = new DataView(new ArrayBuffer(44 + len * ch * 2));
  const w = (o, s) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF');
  out.setUint32(4, 36 + len * ch * 2, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, ch, true);
  out.setUint32(24, buffer.sampleRate, true);
  out.setUint32(28, buffer.sampleRate * ch * 2, true);
  out.setUint16(32, ch * 2, true);
  out.setUint16(34, 16, true);
  w(36, 'data');
  out.setUint32(40, len * ch * 2, true);
  const chans = [...Array(ch)].map((_, i) => buffer.getChannelData(i));
  let o = 44;
  for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++) {
    const s = Math.max(-1, Math.min(1, chans[c][i]));
    out.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    o += 2;
  }
  return new Blob([out], { type: 'audio/wav' });
}

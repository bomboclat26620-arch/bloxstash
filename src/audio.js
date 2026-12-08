// Original Web Audio score + synthesized SFX + browser speech voices.
// Nothing here loads third-party audio. No keys are required.

import { VOICES } from './data.js';

let ctx = null;
let master = null;
let musicGain = null;
let sfxGain = null;
let compressor = null;
let timer = null;
let drone = null;
let musicStyle = 'Suspense';
let volume = 0.2;
let muted = false;

function ensure() {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  if (!ctx) {
    ctx = new Ctor();
    compressor = ctx.createDynamicsCompressor();
    master = ctx.createGain();
    musicGain = ctx.createGain();
    sfxGain = ctx.createGain();
    musicGain.gain.value = volume;
    sfxGain.gain.value = 0.4;
    master.gain.value = muted ? 0 : 1;
    musicGain.connect(master);
    sfxGain.connect(master);
    master.connect(compressor);
    compressor.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

function note(freq, when, length, type, gainValue, destination) {
  if (!ctx) return;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, when);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.001, gainValue), when + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + length);
    osc.connect(gain);
    gain.connect(destination || musicGain);
    osc.start(when);
    osc.stop(when + length + 0.05);
  } catch {
    /* a single bad note never stops the score */
  }
}

function noise(when, length, gainValue, filterFreq, type) {
  if (!ctx) return;
  try {
    const buffer = ctx.createBuffer(1, Math.max(1, Math.floor(ctx.sampleRate * length)), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = type || 'lowpass';
    filter.frequency.value = filterFreq || 400;
    const gain = ctx.createGain();
    gain.gain.value = gainValue;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(sfxGain);
    src.start(when);
  } catch {
    /* ignore */
  }
}

function playPattern(style) {
  if (!ctx) return;
  const now = ctx.currentTime + 0.02;
  if (style === 'Suspense') {
    note(55, now, 2.6, 'sine', 0.16);
    note(110, now + 0.02, 2.2, 'sine', 0.04);
    note(57.7, now + 1.3, 1.6, 'sine', 0.04);
  } else if (style === 'Piano') {
    [220, 174.61, 261.63, 329.63].forEach((f, i) => note(f, now + i * 0.7, 1.6, 'triangle', 0.09));
  } else if (style === 'Upbeat') {
    [392, 523.25, 659.25, 523.25].forEach((f, i) => note(f, now + i * 0.18, 0.22, 'square', 0.035));
    note(98, now, 0.16, 'triangle', 0.08);
  } else if (style === 'Horror') {
    note(46, now, 1.4, 'sawtooth', 0.05);
    note(49, now + 0.1, 1.2, 'sawtooth', 0.04);
    note(52, now + 0.62, 0.5, 'sine', 0.12);
    note(40, now + 1.4, 0.4, 'sine', 0.15);
  } else if (style === 'Christmas') {
    [1046.5, 1318.5, 1568, 1046.5].forEach((f, i) => note(f, now + i * 0.34, 0.5, 'sine', 0.05));
    note(261.63, now, 0.7, 'triangle', 0.045);
  }
}

export const music = {
  ensure,
  start(style = musicStyle) {
    if (!ensure()) return false;
    musicStyle = style === 'No Music' ? 'No Music' : style;
    this.stop();
    if (musicStyle === 'No Music') return false;
    if (musicStyle === 'Suspense') {
      try {
        drone = ctx.createOscillator();
        const gain = ctx.createGain();
        drone.type = 'sine';
        drone.frequency.value = 55;
        gain.gain.value = 0.05;
        drone.connect(gain);
        gain.connect(musicGain);
        drone.start();
      } catch {
        drone = null;
      }
    }
    playPattern(musicStyle);
    timer = setInterval(() => playPattern(musicStyle), musicStyle === 'Upbeat' ? 800 : 1600);
    return true;
  },
  stop() {
    if (timer) clearInterval(timer);
    timer = null;
    try {
      drone?.stop();
    } catch {
      /* ignore */
    }
    drone = null;
  },
  setStyle(style) {
    musicStyle = style;
    if (timer) this.start(style);
  },
  setVolume(next) {
    volume = Math.max(0, Math.min(1, Number(next) || 0));
    if (musicGain && ctx) musicGain.gain.setTargetAtTime(volume, ctx.currentTime, 0.05);
  },
  setMuted(value) {
    muted = !!value;
    if (master && ctx) master.gain.setTargetAtTime(muted ? 0 : 1, ctx.currentTime, 0.05);
  },
  isMuted: () => muted,
  test(style) {
    this.start(style);
    setTimeout(() => this.stop(), 5000);
    return true;
  },
};

export function playSfx(name) {
  if (!ensure()) return false;
  const now = ctx.currentTime + 0.01;
  try {
    if (name === 'Door') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(200, now);
      osc.frequency.exponentialRampToValueAtTime(80, now + 1);
      gain.gain.setValueAtTime(0.16, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.05);
      osc.connect(gain);
      gain.connect(sfxGain);
      osc.start(now);
      osc.stop(now + 1.1);
    } else if (name === 'Footsteps') {
      [0, 0.22, 0.44].forEach((t) => noise(now + t, 0.09, 0.2, 900));
    } else if (name === 'Phone') {
      [0, 0.28].forEach((t) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'square';
        osc.frequency.value = 150;
        gain.gain.setValueAtTime(0.12, now + t);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + t + 0.2);
        osc.connect(gain);
        gain.connect(sfxGain);
        osc.start(now + t);
        osc.stop(now + t + 0.22);
      });
    } else if (name === 'Heartbeat') {
      [0, 0.18].forEach((t) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(58, now + t);
        osc.frequency.exponentialRampToValueAtTime(40, now + t + 0.16);
        gain.gain.setValueAtTime(0.22, now + t);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + t + 0.18);
        osc.connect(gain);
        gain.connect(sfxGain);
        osc.start(now + t);
        osc.stop(now + t + 0.2);
      });
    } else if (name === 'Thunder') {
      noise(now, 0.9, 0.3, 220);
      note(42, now, 1.1, 'sine', 0.12, sfxGain);
    } else if (name === 'Slam') {
      noise(now, 0.25, 0.32, 320);
      note(48, now, 0.3, 'sine', 0.22, sfxGain);
    } else if (name === 'Whoosh') {
      noise(now, 0.4, 0.16, 1400, 'bandpass');
    } else if (name === 'Glass') {
      noise(now, 0.12, 0.24, 2600, 'highpass');
      note(1800, now, 0.12, 'triangle', 0.06, sfxGain);
    } else if (name === 'Bell') {
      note(800, now, 0.9, 'sine', 0.12, sfxGain);
      note(1600, now + 0.01, 0.4, 'sine', 0.04, sfxGain);
    } else if (name === 'Scream') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(700, now);
      osc.frequency.exponentialRampToValueAtTime(220, now + 0.7);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.75);
      osc.connect(gain);
      gain.connect(sfxGain);
      osc.start(now);
      osc.stop(now + 0.8);
    }
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ speech
let voices = [];
function loadVoices() {
  try {
    voices = window.speechSynthesis ? window.speechSynthesis.getVoices() || [] : [];
  } catch {
    voices = [];
  }
}
if (typeof window !== 'undefined' && window.speechSynthesis) {
  loadVoices();
  try {
    window.speechSynthesis.addEventListener('voiceschanged', loadVoices);
  } catch {
    /* older engines */
  }
}

function pickVoice(voiceId) {
  if (!voices.length) return null;
  const wantFemale = /female|kid|whisper/.test(voiceId);
  const matchers = wantFemale
    ? [/google us english/i, /aria/i, /samantha/i, /zira/i, /female/i, /jenny/i]
    : [/google us english/i, /guy/i, /alex/i, /david/i, /daniel/i, /male/i];
  for (const re of matchers) {
    const found = voices.find((v) => re.test(v.name || ''));
    if (found) return found;
  }
  return voices.find((v) => /en[-_]/i.test(v.lang || '')) || voices[0];
}

export const voice = {
  supported: typeof window !== 'undefined' && 'speechSynthesis' in window,
  presets: VOICES,
  muted: false,
  speak(text, { voiceId = 'calm-male', rate, pitch, onstart, onend, onboundary } = {}) {
    if (!this.supported || this.muted || voiceId === 'none') {
      onend?.();
      return false;
    }
    const preset = VOICES.find((v) => v.id === voiceId) || VOICES[0];
    const value = String(text || '').replace(/\s+/g, ' ').trim();
    if (!value) {
      onend?.();
      return false;
    }
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(value.replace(/\.\s/g, '... '));
      utterance.rate = Math.max(0.6, Math.min(1.4, Number(rate) || preset.rate));
      utterance.pitch = Math.max(0.6, Math.min(1.4, Number(pitch) || preset.pitch));
      utterance.volume = 1;
      const found = pickVoice(voiceId);
      if (found) utterance.voice = found;
      utterance.onstart = () => onstart?.();
      utterance.onend = () => onend?.();
      utterance.onerror = () => onend?.();
      if (onboundary) utterance.onboundary = onboundary;
      window.speechSynthesis.speak(utterance);
      return true;
    } catch {
      onend?.();
      return false;
    }
  },
  cancel() {
    try {
      window.speechSynthesis?.cancel();
    } catch {
      /* ignore */
    }
  },
  test(voiceId) {
    return this.speak('I got sent to the Backrooms... and no one was there.', { voiceId });
  },
  list: () => voices,
};

export function getAudioContext() {
  return ensure();
}

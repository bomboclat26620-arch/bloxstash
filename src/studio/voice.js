import { getKeys } from '../ai.js';
import { media } from './store.js';
import { audioEvents } from '../engine/timeline.js';
import { envelope } from './soundtrack.js';

// ElevenLabs narration + dialogue. Preferred path: the local dev server
// proxy (/api/tts) which reads ELEVENLABS_API_KEY from .env.local, so the key
// never reaches the browser. Fallback: the key the user saved in Connect AI
// (the app's existing browser-only setup). No key → browser speech in preview
// only, and the exporter says clearly that the MP4 will have no voice.

export const DEFAULT_VOICE = '21m00Tcm4TlvDq8ikWAM';
let health = null;

export async function serverHealth(force = false) {
  if (health && !force) return health;
  try {
    const r = await fetch('/api/health', { cache: 'no-store' });
    health = r.ok ? await r.json() : { ok: false };
  } catch {
    health = { ok: false };
  }
  return health;
}

export async function voiceMode() {
  const h = await serverHealth();
  if (h.elevenlabs) return 'server';
  if (getKeys().elevenlabs) return 'browser-key';
  return 'none';
}

async function errorText(r) {
  try {
    const j = await r.json();
    return j?.detail?.message || j?.detail?.status || j?.error || JSON.stringify(j).slice(0, 160);
  } catch {
    return r.statusText;
  }
}

export async function listVoices() {
  const mode = await voiceMode();
  if (mode === 'none') return [];
  const r = mode === 'server'
    ? await fetch('/api/tts/voices')
    : await fetch('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': getKeys().elevenlabs } });
  if (!r.ok) throw new Error(`ElevenLabs voices failed (${r.status}): ${await errorText(r)}`);
  const data = await r.json();
  return (data.voices || []).map((v) => ({ id: v.voice_id, name: v.name, preview: v.preview_url, labels: v.labels || {} }));
}

export async function synthesize(text, voiceId, speed = 1) {
  const mode = await voiceMode();
  if (mode === 'none') throw new Error('No ElevenLabs key. Add ELEVENLABS_API_KEY to .env.local (recommended) or save a key in Connect AI.');
  const body = { text, model_id: 'eleven_multilingual_v2', voice_settings: { stability: 0.45, similarity_boost: 0.75, style: 0.3, use_speaker_boost: true, speed } };
  const r = mode === 'server'
    ? await fetch('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, voiceId }) })
    : await fetch('https://api.elevenlabs.io/v1/text-to-speech/' + encodeURIComponent(voiceId), { method: 'POST', headers: { 'Content-Type': 'application/json', 'xi-api-key': getKeys().elevenlabs, Accept: 'audio/mpeg' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`ElevenLabs failed (${r.status}): ${await errorText(r)}`);
  const blob = await r.blob();
  if (!blob.size) throw new Error('ElevenLabs returned an empty audio file.');
  return blob;
}

function clipKey(text, voiceId, speed) {
  let h = 2166136261;
  for (const c of `${voiceId}|${speed}|${text}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return 'tts-' + (h >>> 0).toString(36);
}

export function voiceFor(project, ev, characters) {
  if (ev.line?.voiceId) return ev.line.voiceId;
  if (ev.narration) return project.narratorVoice || DEFAULT_VOICE;
  const castEntry = project.cast?.find((c) => c.characterId === ev.characterId);
  if (castEntry?.voiceId) return castEntry.voiceId;
  const ch = characters.find((c) => c.id === ev.characterId);
  return ch?.voiceId || project.narratorVoice || DEFAULT_VOICE;
}

/**
 * Make sure every dialogue/narration line has an ElevenLabs clip.
 * Cached clips are reused; `regenerate` forces new requests.
 * Line durations are updated to the real clip lengths (timeline sync).
 */
export async function prepareVoices(project, characters, { regenerate = false, onProgress, audioCtx } = {}) {
  const events = audioEvents(project).filter((e) => e.type === 'voice');
  const ctx = audioCtx || new (window.OfflineAudioContext)(1, 1, 48000);
  const clips = {};
  const envelopes = {};
  const failed = [];
  let generated = 0;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const voiceId = voiceFor(project, ev, characters);
    const key = clipKey(ev.text, voiceId, project.voiceSpeed || 1);
    onProgress?.(i / events.length, `Voice ${i + 1}/${events.length}`);
    try {
      let blob = regenerate ? null : await media.getAudio(key).catch(() => null);
      if (!blob) {
        blob = await synthesize(ev.text, voiceId, project.voiceSpeed || 1);
        await media.putAudio(key, blob);
        generated++;
      }
      const buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
      clips[ev.key] = buffer;
      envelopes[ev.key] = { ...envelope(buffer), at: ev.at, characterId: ev.characterId, duration: buffer.duration };
      ev.line.duration = +Math.max(0.5, buffer.duration).toFixed(2);
      ev.line.clip = key;
    } catch (error) {
      failed.push({ text: ev.text, message: error.message });
      if (/401|403|key/i.test(error.message)) break;
    }
  }
  onProgress?.(1, 'Voices ready');
  return { clips, envelopes, failed, generated, total: events.length };
}

// Optional external AI. Keys live only in this browser's localStorage and are
// sent directly to the provider the user chose. There is no BlockViral server.

import { scenesForPrompt, cleanCaption, worldForPrompt, EMOTIONS } from './data.js';

const KEY = 'aiKeys';
const STATUS_KEY = 'aiStatus';
const DEFAULTS = { openai: '', elevenlabs: '', gemini: '', groq: '', suno: '', replicate: '', runway: '' };

export const PROVIDERS = [
  {
    id: 'openai', name: 'OpenAI', icon: '◎',
    does: 'GPT-4o / GPT-5 for scripts, titles, hooks and captions.',
    placeholder: 'sk-...', url: 'https://platform.openai.com/api-keys', docs: 'Get OpenAI key',
  },
  {
    id: 'elevenlabs', name: 'ElevenLabs', icon: '◉',
    does: 'Natural narration. One request per scene, emotional settings.',
    placeholder: 'xi-...', url: 'https://elevenlabs.io/app/settings/api-keys', docs: 'Get ElevenLabs key',
  },
  {
    id: 'gemini', name: 'Google Gemini', icon: '✦',
    does: 'Fast free-tier script writing with Gemini.',
    placeholder: 'AIza...', url: 'https://aistudio.google.com/app/apikey', docs: 'Get Gemini key',
  },
  {
    id: 'groq', name: 'Groq', icon: '⚡',
    does: 'Very fast script drafts on open models.',
    placeholder: 'gsk_...', url: 'https://console.groq.com/keys', docs: 'Get Groq key',
  },
  {
    id: 'suno', name: 'Suno / Udio', icon: '♪',
    does: 'Optional generated music. Without it, original Web Audio music is used.',
    placeholder: 'API key', url: 'https://suno.com', docs: 'Open Suno',
  },
  {
    id: 'replicate', name: 'Stability / Replicate', icon: '▣',
    does: 'Optional images and thumbnails. Without it, original local posters are used.',
    placeholder: 'r8_...', url: 'https://replicate.com/account/api-tokens', docs: 'Get Replicate token',
  },
  {
    id: 'runway', name: 'Runway / Pika / Kling', icon: '▶',
    does: 'Optional external video generation. The built-in 3D engine always works.',
    placeholder: 'API key', url: 'https://dev.runwayml.com', docs: 'Open Runway',
  },
];

export function getKeys() {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { ...DEFAULTS, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveKeys(next) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...DEFAULTS, ...(next || {}) }));
    return true;
  } catch {
    return false;
  }
}

export function saveKey(id, value) {
  const keys = getKeys();
  keys[id] = String(value || '').trim();
  return saveKeys(keys);
}

export function deleteKey(id) {
  const keys = getKeys();
  keys[id] = '';
  saveKeys(keys);
  const status = getStatuses();
  delete status[id];
  saveStatuses(status);
}

export function maskKey(key) {
  const value = String(key || '');
  if (!value) return '';
  if (value.length <= 8) return '••••' + value.slice(-2);
  return value.slice(0, 3) + '...****' + value.slice(-4);
}

export function getStatuses() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STATUS_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveStatuses(next) {
  try {
    localStorage.setItem(STATUS_KEY, JSON.stringify(next || {}));
  } catch {
    /* ignore */
  }
}

async function request(url, options = {}, timeout = 5000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    return response;
  } finally {
    clearTimeout(id);
  }
}

export async function testProvider(id) {
  const keys = getKeys();
  const key = keys[id];
  if (!key) return { ok: false, message: 'Add a key first.' };
  try {
    let response = null;
    if (id === 'openai') {
      response = await request('https://api.openai.com/v1/models', { headers: { Authorization: 'Bearer ' + key } });
    } else if (id === 'elevenlabs') {
      response = await request('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': key } });
    } else if (id === 'gemini') {
      response = await request('https://generativelanguage.googleapis.com/v1beta/models?key=' + encodeURIComponent(key));
    } else if (id === 'groq') {
      response = await request('https://api.groq.com/openai/v1/models', { headers: { Authorization: 'Bearer ' + key } });
    } else if (id === 'replicate') {
      response = await request('https://api.replicate.com/v1/account', { headers: { Authorization: 'Token ' + key } });
    } else {
      return { ok: false, message: 'No public test endpoint. The key stays saved locally.' };
    }
    if (response.ok) return { ok: true, message: 'Connected' };
    if (response.status === 401 || response.status === 403) return { ok: false, message: 'Wrong key (' + response.status + ')' };
    return { ok: false, message: 'Failed (' + response.status + ')' };
  } catch (error) {
    return { ok: false, message: 'Failed (network or CORS)' };
  }
}

const SYSTEM_PROMPT =
  'You are a viral Shorts script writer for blocky 3D story videos. Write 8 scenes, each 7.5s, hook in 1s, twist in scene 8, captions 2-4 words with 1 highlighted word, original, not copying any channel. Output JSON: {title, hook, scenes:[{text, caption, highlight, emotion, world}], caption, hashtags}';

function parseJson(text) {
  const raw = String(text || '').trim();
  const cleaned = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function normalizeScript(payload, prompt, style, duration) {
  const fallback = scenesForPrompt(prompt, style, duration);
  if (!payload || typeof payload !== 'object') return { scenes: fallback, title: prompt, hook: fallback[0].caption, caption: fallback[0].caption, hashtags: '#fyp #viral #blocky', provider: 'Simulated' };
  const scenes = (Array.isArray(payload.scenes) ? payload.scenes : [])
    .slice(0, 12)
    .map((scene, i) => ({
      id: i,
      text: String(scene?.text || scene?.caption || fallback[i % fallback.length].text).slice(0, 160),
      caption: cleanCaption(payload.title || prompt, scene?.caption || scene?.text || ''),
      highlight: String(scene?.highlight || fallback[i % fallback.length].highlight).replace(/[^A-Za-z]/g, '').slice(0, 18),
      emotion: EMOTIONS.includes(scene?.emotion) ? scene.emotion : fallback[i % fallback.length].emotion,
      world: scene?.world || worldForPrompt(scene?.text || prompt),
      sfx: fallback[i % fallback.length].sfx,
      voiceText: cleanCaption(payload.title || prompt, scene?.caption || scene?.text || ''),
      duration: (Number(duration) || 60) / Math.max(4, Math.min(12, payload.scenes.length || fallback.length)),
    }));
  return {
    title: String(payload.title || prompt).slice(0, 90),
    hook: String(payload.hook || scenes[0]?.caption || '').slice(0, 120),
    scenes: scenes.length >= 4 ? scenes : fallback,
    caption: String(payload.caption || scenes[0]?.caption || '').slice(0, 160),
    hashtags: String(payload.hashtags || '#fyp #viral #blocky').slice(0, 160),
    provider: 'External AI',
  };
}

export function resolveProvider(choice) {
  const keys = getKeys();
  if (choice && choice !== 'auto' && choice !== 'simulated') return choice;
  if (choice === 'simulated') return 'simulated';
  if (keys.openai) return 'openai';
  if (keys.gemini) return 'gemini';
  if (keys.groq) return 'groq';
  return 'simulated';
}

export async function generateScript({ provider = 'auto', prompt, style = 'Horror', duration = 60 } = {}) {
  const chosen = resolveProvider(provider);
  if (chosen === 'simulated') return { ...normalizeScript(null, prompt, style, duration), provider: 'Simulated (Free)' };
  const keys = getKeys();
  const key = keys[chosen];
  if (!key) return { ...normalizeScript(null, prompt, style, duration), provider: 'Simulated (Free)' };
  const userPrompt = `Topic: ${prompt}\nStyle: ${style}\nDuration: ${duration}s. Return only JSON.`;
  try {
    let content = '';
    if (chosen === 'openai' || chosen === 'groq') {
      const base = chosen === 'openai' ? 'https://api.openai.com/v1/chat/completions' : 'https://api.groq.com/openai/v1/chat/completions';
      const model = chosen === 'openai' ? 'gpt-4o-mini' : 'llama-3.3-70b-versatile';
      const response = await request(base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify({
          model,
          temperature: 0.9,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: userPrompt },
          ],
        }),
      }, 25000);
      if (!response.ok) throw new Error('AI request failed (' + response.status + ')');
      const data = await response.json();
      content = data?.choices?.[0]?.message?.content || '';
    } else if (chosen === 'gemini') {
      const response = await request(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=' + encodeURIComponent(key),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.9 },
          }),
        },
        25000
      );
      if (!response.ok) throw new Error('AI request failed (' + response.status + ')');
      const data = await response.json();
      content = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    } else {
      throw new Error('This provider does not return text scripts.');
    }
    const parsed = parseJson(content);
    if (!parsed) throw new Error('AI returned an unreadable script.');
    return { ...normalizeScript(parsed, prompt, style, duration), provider: chosen };
  } catch (error) {
    return { ...normalizeScript(null, prompt, style, duration), provider: 'Simulated fallback', warning: error.message };
  }
}

/**
 * Ask the connected text AI (same keys as Connect AI) for structured JSON.
 * Throws a readable error instead of silently falling back, so the 3D
 * director can show what happened and use its local director on purpose.
 */
export async function generateStructuredJson({ provider = 'auto', system, user }) {
  const chosen = resolveProvider(provider);
  if (chosen === 'simulated') throw new Error('No text AI key saved in Connect AI.');
  const key = getKeys()[chosen];
  if (!key) throw new Error(`No ${chosen} key saved in Connect AI.`);
  let content = '';
  if (chosen === 'openai' || chosen === 'groq') {
    const base = chosen === 'openai' ? 'https://api.openai.com/v1/chat/completions' : 'https://api.groq.com/openai/v1/chat/completions';
    const model = chosen === 'openai' ? 'gpt-4o-mini' : 'llama-3.3-70b-versatile';
    const response = await request(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({ model, temperature: 0.7, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
    }, 60000);
    if (!response.ok) throw new Error(`${chosen} request failed (${response.status})`);
    const data = await response.json();
    content = data?.choices?.[0]?.message?.content || '';
  } else if (chosen === 'gemini') {
    const response = await request(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=' + encodeURIComponent(key),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0.7 } }),
      },
      60000
    );
    if (!response.ok) throw new Error(`Gemini request failed (${response.status})`);
    const data = await response.json();
    content = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  } else {
    throw new Error(`${chosen} does not write text.`);
  }
  const parsed = parseJson(content);
  if (!parsed) throw new Error('The AI answer was not valid JSON.');
  return { json: parsed, provider: chosen };
}

export async function generateElevenLabsSpeech(text, voiceId = '21m00Tcm4TlvDq8ikWAM') {
  const key = getKeys().elevenlabs;
  if (!key) throw new Error('No ElevenLabs key.');
  const response = await request(
    'https://api.elevenlabs.io/v1/text-to-speech/' + encodeURIComponent(voiceId),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'xi-api-key': key },
      body: JSON.stringify({
        text,
        model_id: 'eleven_multilingual_v2',
        voice_settings: { stability: 0.45, similarity_boost: 0.75, style: 0.3, use_speaker_boost: true },
      }),
    },
    30000
  );
  if (!response.ok) throw new Error('Voice request failed (' + response.status + ')');
  return response.blob();
}

export async function listElevenLabsVoices() {
  const key = getKeys().elevenlabs;
  if (!key) return [];
  try {
    const response = await request('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': key } });
    if (!response.ok) return [];
    const data = await response.json();
    return (Array.isArray(data?.voices) ? data.voices : []).slice(0, 40).map((v) => ({ id: v.voice_id, name: v.name }));
  } catch {
    return [];
  }
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { plan, route, cleanPrefs } from '../local-worker/ai-router-core.js';

const quota = () => { throw Object.assign(new Error('HTTP 429: insufficient_quota'), { kind: 'quota_exhausted' }); };
const available = ['groq', 'gemini', 'openai'];

test('switching ON uses every connected provider, with nothing else to tick', () => {
  const p = plan({ prefs: cleanPrefs({ auto: true }), available });
  assert.deepEqual([p.first, ...p.fallbacks], available);
  // settings saved by the old card (confirmPaid, empty fallback list) switch too
  assert.equal(plan({ prefs: { ...cleanPrefs({ auto: true }), confirmPaid: true, fallback: [] }, available }).fallbacks.length, 2);
  assert.deepEqual(plan({ prefs: cleanPrefs({ auto: true, disabled: ['gemini'] }, undefined, available), available }).fallbacks, ['openai']);
  assert.deepEqual(plan({ prefs: cleanPrefs({ auto: true, freeOnly: true, free: ['openai'] }, undefined, available), available }).fallbacks, ['openai']);
  assert.deepEqual(plan({ prefs: cleanPrefs({}), available }).fallbacks, []);
});

test('a provider that just failed is asked last, not given up on', async () => {
  const called = [];
  const isBlocked = async (id) => (id === 'groq' ? { kind: 'quota_exhausted', message: 'Skipped' } : null);
  const out = await route({ first: 'groq', fallbacks: ['gemini'], isBlocked, call: async (id) => { called.push(id); return {}; } });
  assert.deepEqual([out.provider, called], ['gemini', ['gemini']]);
  // everyone else out of quota: the skipped one is really asked and may have recovered
  called.length = 0;
  const back = await route({ first: 'groq', fallbacks: ['gemini'], isBlocked, call: async (id) => { called.push(id); return id === 'gemini' ? quota() : {}; } });
  assert.deepEqual([back.provider, called], ['groq', ['gemini', 'groq']]);
  const only = await route({ first: 'groq', isBlocked, call: async () => ({}) });
  assert.equal(only.provider, 'groq');
});

test('when none can answer the message names each one', async () => {
  await assert.rejects(route({ first: 'groq', fallbacks: ['gemini'], call: quota }), /No AI could answer\. groq: Quota Exhausted, gemini: Quota Exhausted\./);
});

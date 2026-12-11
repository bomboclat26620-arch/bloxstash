// The OpenAI-compatible adapter against a real local HTTP server that speaks the chat API (not a mock of the code under
// test): the right path, the Bearer key, the model, the JSON answer and the token counts come back through chatFull.
//   node --test tests/openai-compatible.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chatFull, OPENAI_COMPATIBLE, TEXT_PROVIDERS } from '../local-worker/ai-providers.js';

test('every OpenAI-compatible provider has a base URL and a default model', () => {
  for (const [id, p] of Object.entries(OPENAI_COMPATIBLE)) {
    if (p.custom) continue;
    assert.ok(/^https?:\/\//.test(p.base), `${id} base`);
    assert.ok(p.model, `${id} model`);
    assert.equal(TEXT_PROVIDERS[id].name, p.name);
  }
});

test('chatFull sends the request in the OpenAI chat format and reads the answer', async () => {
  let seen = null;
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => {
      seen = { url: req.url, auth: req.headers.authorization, body: JSON.parse(body || '{}') };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: 'deepseek-chat', choices: [{ message: { content: '{"title":"Test","script":"Hello"}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 7 } }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const r = await chatFull('deepseek', { system: 'sys', user: 'hi', key: 'test-key-123', base: `http://127.0.0.1:${port}/v1`, model: 'deepseek-chat', json: true, timeoutMs: 10000 });
    assert.equal(seen.url, '/v1/chat/completions');
    assert.equal(seen.auth, 'Bearer test-key-123');
    assert.equal(seen.body.model, 'deepseek-chat');
    assert.equal(seen.body.messages[0].role, 'system');
    assert.match(r.text, /"script":"Hello"/);
    assert.equal(r.usage.input, 12);
    assert.equal(r.usage.output, 7);
  } finally { server.close(); }
});

test('an unreachable endpoint is reported as a real connection problem', async () => {
  await assert.rejects(
    chatFull('ollama', { system: 's', user: 'u', key: 'local', base: 'http://127.0.0.1:9/v1', timeoutMs: 3000 }),
    (e) => e.kind === 'unreachable' || e.kind === 'timeout',
  );
});

test('Test key: a public model list does not make a bad key look connected; a real request decides', async () => {
  const { testProvider } = await import('../local-worker/ai-providers.js');
  const server = http.createServer((req, res) => {
    const reply = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url.endsWith('/models')) return reply(200, { data: [{ id: 'openrouter/auto' }] }); // public, like some real providers
    if (req.headers.authorization !== 'Bearer good-key') return reply(401, { error: { message: 'No auth credentials found' } });
    reply(200, { model: 'openrouter/auto', choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  try {
    const bad = await testProvider('openrouter', undefined, null, 'wrong-key', base);
    assert.equal(bad.state, 'failed'); assert.equal(bad.kind, 'auth'); assert.ok(!JSON.stringify(bad).includes('wrong-key'));
    const good = await testProvider('openrouter', undefined, null, 'good-key', base);
    assert.equal(good.state, 'connected', good.detail);
  } finally { server.close(); }
});

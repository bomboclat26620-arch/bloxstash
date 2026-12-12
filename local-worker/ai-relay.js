// The render PC's side of the AI relay: the website hands over requests for servers that only run on this PC
// (FreeLLMAPI, Ollama, LM Studio on 127.0.0.1); this calls them here and sends the answer back. Keys are used for the
// one request and never stored here.
import { chatFull, TEXT_PROVIDERS } from './ai-providers.js';
import { publicProviders } from './secrets.js';

/** AI requests the website hands to this PC: servers that only run here (FreeLLMAPI, Ollama, LM Studio on 127.0.0.1) */
export async function serveRelayed(hub, log = () => {}) {
  {
    for (let i = 0; i < 6; i++) {
      const x = await hub('/agent/ai-next');
      if (!x.id) break;
      const P = TEXT_PROVIDERS[x.provider], mine = publicProviders(null).providers[x.provider] || {};
      const base = (mine.base || P?.base || '').replace(/\/$/, '');
      let out;
      try {
        if (!P?.local) throw Object.assign(new Error('not a local provider'), { kind: 'not_found' });
        const r = await chatFull(x.provider, { key: x.key, base, model: x.model || mine.model || P.model, system: x.system, user: x.user, json: x.json !== false, maxTokens: x.maxTokens || 16000, timeoutMs: x.test ? 30000 : 45000 });
        out = { ok: true, text: r.text, model: r.model, usage: r.usage, base };
      } catch (e) { out = { ok: false, kind: e.kind || 'provider_error', message: `${e.message}${e.kind === 'unreachable' ? ` (nothing answered at ${base} on the render PC: is ${P?.name || x.provider} running?)` : ''}` }; }
      await hub('/agent/ai-result', { id: x.id, ...out });
      log(`${P?.name || x.provider} request from the website: ${out.ok ? 'answered' : `failed (${out.kind})`}`);
    }
  }
}


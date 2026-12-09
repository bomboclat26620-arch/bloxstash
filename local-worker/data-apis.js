// Social data APIs saved in Connect AI (PC app and website use this same file):
//   instagram: an Instagram API access token (Instagram Login, from the member's own Meta app)
//   tiktok:    the member's TikTok app "client_key:client_secret" (client-credentials token, e.g. Research API apps)
// Tests make one real request each; "connected" only when the platform accepts the credential. No disk writes.
// Plus GET_KEY: where each key or token is created, with the short steps shown in Connect AI.

export const GET_KEY = {
  openai: { url: 'https://platform.openai.com/api-keys', steps: 'Sign in → API keys → Create new secret key → copy it here. Needs a paid OpenAI API balance.' },
  groq: { url: 'https://console.groq.com/keys', steps: 'Sign in → API Keys → Create API Key → copy it here. Free tier available.' },
  gemini: { url: 'https://aistudio.google.com/app/apikey', steps: 'Sign in with Google → Create API key → copy it here. Free tier available.' },
  anthropic: { url: 'https://console.anthropic.com/settings/keys', steps: 'Sign in to the Claude Console → API keys → Create Key → copy it here. A Claude.ai subscription does not work here.' },
  elevenlabs: { url: 'https://elevenlabs.io/app/settings/api-keys', steps: 'Sign in → Settings → API Keys → Create API key → copy it here.' },
  youtube: { url: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', steps: 'Google Cloud → pick or create a project → Enable "YouTube Data API v3" → APIs & Services → Credentials → Create credentials → API key → copy it here. Free: 10,000 units a day.' },
  instagram: { url: 'https://developers.facebook.com/apps/', steps: 'Meta for Developers → Create app (use case: "Manage messaging & content on Instagram") → Instagram → API setup with Instagram login → add your Instagram professional account → Generate token → copy it here. Tokens last 60 days.' },
  tiktok: { url: 'https://developers.tiktok.com/apps/', steps: 'TikTok for Developers → Manage apps → your app (create one if needed) → copy the Client key and Client secret here. Data such as Research API needs TikTok\'s approval for that product.' },
};
export const DATA_APIS = {
  instagram: { name: 'Instagram Data API', note: 'Your Instagram professional account: profile, followers and media numbers for Analytics.', placeholder: 'IGAA... access token' },
  tiktok: { name: 'TikTok Data API', note: 'Your TikTok developer app (client key and secret) for TikTok data APIs such as the Research API.', placeholder: 'client key', fields: ['Client key', 'Client secret'] },
};
const scrub = (t) => String(t || '').replace(/(access_token=|client_secret=)[^&\s"]+/gi, '$1[hidden]').slice(0, 240);
const fail = (kind, detail) => Object.assign(new Error(detail), { kind });

/** one real request with the token; returns a short description of what the platform answered */
export async function testInstagram(token, base = 'https://graph.instagram.com') {
  const t0 = Date.now();
  const q = new URLSearchParams({ fields: 'user_id,username,account_type,followers_count,media_count', access_token: token });
  const r = await fetch(`${base}/me?${q}`, { signal: AbortSignal.timeout(15000) }).catch((e) => { throw fail('unreachable', `Instagram not reachable (${e.cause?.code || e.name})`); });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) {
    const e = j.error || {};
    throw fail(r.status === 400 || r.status === 401 || e.code === 190 ? 'auth' : r.status === 403 ? 'forbidden' : r.status === 429 ? 'rate_limit' : 'provider_error', `Instagram said: ${scrub(e.message || `HTTP ${r.status}`)}${e.code === 190 ? ' (the token is invalid or expired: generate a new one)' : ''}`);
  }
  return { detail: `@${j.username || '?'} (${j.account_type || 'account'})${j.followers_count != null ? ` · ${j.followers_count} followers` : ''}${j.media_count != null ? ` · ${j.media_count} posts` : ''}`, ms: Date.now() - t0 };
}
/** TikTok client credentials: the platform issues an app token only for a valid key + secret */
export async function testTikTok(pair, base = 'https://open.tiktokapis.com') {
  const t0 = Date.now();
  const i = String(pair).indexOf(':');
  const key = i > 0 ? pair.slice(0, i).trim() : '', secret = i > 0 ? pair.slice(i + 1).trim() : '';
  if (!key || !secret) throw fail('auth', 'Enter both the TikTok Client key and Client secret.');
  const r = await fetch(`${base}/v2/oauth/token/`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Cache-Control': 'no-cache' }, body: new URLSearchParams({ client_key: key, client_secret: secret, grant_type: 'client_credentials' }), signal: AbortSignal.timeout(15000) })
    .catch((e) => { throw fail('unreachable', `TikTok not reachable (${e.cause?.code || e.name})`); });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error || !j.access_token) throw fail(/invalid_client|client_key|unauthorized/i.test(`${j.error} ${j.error_description}`) ? 'auth' : r.status === 429 ? 'rate_limit' : 'provider_error', `TikTok said: ${scrub(j.error_description || j.error || `HTTP ${r.status}`)}`);
  return { detail: `TikTok accepted the client key and secret (app token valid ${Math.round((Number(j.expires_in) || 0) / 3600)} h)`, ms: Date.now() - t0 };
}

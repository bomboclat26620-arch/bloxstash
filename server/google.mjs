// "Sign in with Google" for the online hub (OpenID Connect, authorization-code flow with PKCE).
// The id_token comes straight from Google's token endpoint over TLS in exchange for our client secret, so per OIDC
// Core 3.1.3.7 its claims are trusted without re-checking the signature; we still check iss, aud, exp and that Google
// says the email is verified. The short-lived state cookie (HMAC-signed) binds the callback to this browser.
// Env: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET (server only). Redirect URI to register: <site>/auth/google/callback
import crypto from 'node:crypto';

const b64 = (s) => Buffer.from(s).toString('base64url');
const err = (code, message) => Object.assign(new Error(message), { code });

export function makeGoogle({ clientId = process.env.GOOGLE_CLIENT_ID, clientSecret = process.env.GOOGLE_CLIENT_SECRET, origin, secret, testUrls = null }) {
  const authUrl = testUrls?.auth || 'https://accounts.google.com/o/oauth2/v2/auth';
  const tokenUrl = testUrls?.token || 'https://oauth2.googleapis.com/token';
  const redirectUri = `${origin}/auth/google/callback`;
  const sign = (v) => crypto.createHmac('sha256', secret).update(`google-state:${v}`).digest('base64url');
  const enabled = !!(clientId && clientSecret);

  /** returns { location, cookie } for the redirect to Google. With purpose (e.g. 'youtube') it asks for extra scopes
   *  for a signed-in member (offline access, so posting can run later) and the callback returns the tokens. */
  function start({ invite = null, purpose = null, uid = null, scopes = [] } = {}) {
    if (!enabled) throw err(503, 'Google sign-in is not set up yet (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Vercel).');
    const state = crypto.randomBytes(24).toString('base64url'), verifier = crypto.randomBytes(48).toString('base64url');
    const payload = b64(JSON.stringify({ state, verifier, invite: invite && /^[\w-]{20,80}$/.test(invite) ? invite : null, purpose, uid, exp: Date.now() + 10 * 60000 }));
    const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: ['openid email profile', ...scopes].join(' '), state,
      prompt: purpose ? 'consent select_account' : 'select_account', ...(purpose ? { access_type: 'offline', include_granted_scopes: 'false' } : {}),
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
    return { location: `${authUrl}?${q}`, cookie: `${payload}.${sign(payload)}` };
  }

  /** checks the callback and returns { email, sub, name, invite } of a Google-verified email */
  async function callback(url, cookie) {
    const [payload, mac] = String(cookie || '').split('.');
    if (!payload || !mac || mac.length !== sign(payload).length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(sign(payload)))) throw err(400, 'Sign-in expired or started in another browser. Try again.');
    const st = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (st.exp < Date.now()) throw err(400, 'Sign-in took too long. Try again.');
    if (url.searchParams.get('error')) throw err(400, url.searchParams.get('error') === 'access_denied' ? 'Google sign-in was cancelled.' : `Google said: ${url.searchParams.get('error')}`);
    if (url.searchParams.get('state') !== st.state) throw err(400, 'Sign-in check failed (state). Try again.');
    const code = url.searchParams.get('code');
    if (!code) throw err(400, 'Google did not return a sign-in code.');
    const r = await fetch(tokenUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: st.verifier }) });
    const tok = await r.json().catch(() => ({}));
    if (!r.ok || !tok.id_token) throw err(502, `Google sign-in failed (${tok.error_description || tok.error || r.status}). Check the redirect URI and client in Google Cloud.`);
    const claims = JSON.parse(Buffer.from(tok.id_token.split('.')[1], 'base64url').toString('utf8'));
    if (!['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss) || claims.aud !== clientId || claims.exp * 1000 < Date.now()) throw err(400, 'Google sign-in token was not valid for this site.');
    if (claims.email_verified !== true && claims.email_verified !== 'true') throw err(403, 'Google has not verified this email address, so it cannot sign in.');
    const who = { email: String(claims.email || '').toLowerCase(), sub: String(claims.sub), name: String(claims.name || claims.given_name || '').slice(0, 60), invite: st.invite };
    if (!st.purpose) return who;
    // a connection (not a sign-in): the tokens stay on the server, encrypted by the caller
    return { ...who, purpose: st.purpose, uid: st.uid, tokens: { access: tok.access_token, refresh: tok.refresh_token || null, exp: Date.now() + (Number(tok.expires_in) || 3600) * 1000, scope: String(tok.scope || '') } };
  }
  /** a fresh access token from a refresh token; an invalid_grant (revoked or expired) is reported as code 401 */
  async function refresh(refreshToken) {
    const r = await fetch(tokenUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }) });
    const tok = await r.json().catch(() => ({}));
    if (!r.ok || !tok.access_token) throw err(tok.error === 'invalid_grant' ? 401 : 502, tok.error === 'invalid_grant' ? 'Google says the permission was removed or has expired.' : `Google token refresh failed (${tok.error_description || tok.error || r.status}).`);
    return { access: tok.access_token, exp: Date.now() + (Number(tok.expires_in) || 3600) * 1000, scope: tok.scope ? String(tok.scope) : null };
  }
  async function revoke(t) { await fetch(testUrls?.revoke || 'https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: t }) }).catch(() => {}); }
  return { enabled, start, callback, refresh, revoke, redirectUri };
}

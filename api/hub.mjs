// Vercel serverless entry: every /api/*, /auth/*, /agent/* and /healthz request (see vercel.json) runs the hub's handler.
// The site's pages are the static files in online/. Videos never pass through here: the PC uploads to Supabase Storage
// with one-time signed links and people download from Supabase with short-lived signed links.
// The hub is loaded on the first request so a load error is answered with its cause instead of a bare crash.
let hub = null;
export default async function bloxstash(req, res) {
  try { hub ||= await import('../server/hub.mjs'); } catch (e) {
    hub = null;
    console.error('BloxStash hub failed to load:', e);
    res.statusCode = 500; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store');
    return res.end(JSON.stringify({ ok: false, error: 'The server code failed to load.', cause: String(e && e.message || e).slice(0, 300) }));
  }
  return hub.handler(req, res);
}

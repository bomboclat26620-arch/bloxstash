// Vercel serverless entry: every /api/*, /auth/*, /agent/* and /healthz request (see vercel.json) runs the hub's handler.
// The site's pages are the static files in online/. Videos never pass through here: the PC uploads to Supabase Storage
// with one-time signed links and people download from Supabase with short-lived signed links.
import { handler } from '../server/hub.mjs';

export default handler;

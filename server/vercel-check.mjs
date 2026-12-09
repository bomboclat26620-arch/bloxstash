// Vercel build step: there is nothing to compile (the site is online/, the server is api/hub.mjs). This only checks that
// the files the hub needs are in the deployment, so a broken deploy fails at build time with a clear message.
import fs from 'node:fs';
const need = ['online/index.html', 'online/app.js', 'api/hub.mjs', 'server/hub.mjs',
  '.claude/skills/roblox-reels/SKILL.md', '.claude/skills/roblox-in-this-town/SKILL.md', '.claude/skills/captions/SKILL.md'];
const missing = need.filter((f) => !fs.existsSync(f));
if (missing.length) { console.error('BloxStash: missing from the repository:', missing.join(', ')); process.exit(1); }
const env = ['DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].filter((k) => !process.env[k]);
console.log(env.length ? `BloxStash: build OK. Still to add in Settings > Environment Variables: ${env.join(', ')} (then Redeploy).` : 'BloxStash: build OK, all 3 settings present.');

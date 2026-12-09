# BloxStash online for $0 (Vercel Hobby + Supabase Free + your PC)

We do not use Render (it now asks for a card even on Free). Vercel Hobby and Supabase Free need no card.

## How it works (and the honest limits)
- **Website, sign-in, stories, queue:** Vercel Hobby (free). The pages are the static files in `online/`; every
  `/api`, `/auth`, `/agent` and `/healthz` request runs the hub as a serverless function (`api/hub.mjs` ->
  `server/hub.mjs`, rules in `vercel.json`). No sleeping server: the first request after a quiet spell takes
  1-2 seconds.
- **Accounts, projects, videos:** Supabase Free (Postgres 500 MB, file storage 1 GB = about 15 finished videos,
  5 GB of downloads per month). Videos never pass through Vercel: your PC uploads to Supabase with one-time signed
  links, and people download from Supabase with links that expire after 1 hour. A Supabase project with no activity
  for 1 week is paused; reopen it from the Supabase dashboard (one click).
- **AI story writing** runs inside the request (a function stops after it answers), up to 60 seconds. Groq,
  OpenAI and Gemini answer well within that.
- **3D rendering:** your PC (`npm run render-pc`), as before. Friends can write stories and queue videos any time;
  videos render when your PC is on with `render-pc` running.
- **Cost:** $0. Never add a card to Vercel or Supabase. Vercel Hobby is for personal, non-commercial use.
- Your full Video Maker stays on your PC at http://127.0.0.1:5177 as before.

## Settings
Vercel > your project > **Settings > Environment Variables**, environment **Production** (and Preview if you use it):

| Name | Where it comes from (Supabase) |
|---|---|
| `DATABASE_URL` | **Connect** > **Transaction pooler** connection string (port 6543), with `[YOUR-PASSWORD]` replaced |
| `SUPABASE_URL` | **Project Settings > API Keys** (or Data API): the Project URL, `https://xxxx.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | **Project Settings > API Keys**: a **secret** key (`sb_secret_...`) or the legacy `service_role` key |

The other three secrets (encryption key for saved AI keys, PC renderer token, owner setup code) are derived from
`SUPABASE_SERVICE_ROLE_KEY` on the server, so there is nothing else to set. If you ever rotate that Supabase key,
they change too: re-enter your AI keys and update `AGENT_TOKEN` on your PC. (Optional overrides with the same
names: `APP_ENCRYPTION_KEY`, `AGENT_TOKEN`, `OWNER_SETUP_CODE`.)

### Sign in with Google and the owner (v1.1.0)
| Name | Value |
|---|---|
| `OWNER_EMAIL` | the owner's Google email (only this verified email gets Owner Control) |
| `OWNER_DISPLAY_NAME` | the owner's display name, e.g. `Ducky` |
| `GOOGLE_CLIENT_ID` | Google Cloud > APIs & Services > Credentials > your OAuth client (Web application) |
| `GOOGLE_CLIENT_SECRET` | same OAuth client (server only) |

In the OAuth client, set **Authorized JavaScript origins** to `https://<your-address>` and **Authorized redirect URIs**
to `https://<your-address>/auth/google/callback`. With both Google values and `OWNER_EMAIL` set, the owner must use
Google (the password sign-in is refused for that email); remove `OWNER_EMAIL` to fall back to the password.

## Step 1 - Supabase
1. supabase.com > **Start your project** > sign in with GitHub. **Free** plan; no card.
2. **New project**: name `bloxstash`, make up a database password (save it in your password manager), pick the
   region closest to you.
3. Copy the 3 values in the table above. The storage bucket and tables are created automatically on first use.

## Step 2 - Vercel
1. vercel.com > **Sign Up** > **Hobby** > **Continue with GitHub**. No card.
2. **Add New... > Project** > **Import** `bomboclat26620-arch/bloxstash` (if it is not listed: **Adjust GitHub App
   Permissions** and allow that repository).
3. On the **Configure Project** screen leave Framework, Root Directory and the build settings as they are
   (`vercel.json` sets them). Open **Environment Variables** and add the 3 settings above.
4. Click **Deploy**. When it says Congratulations, your address is `https://<project-name>.vercel.app`
   (for example `https://bloxstash.vercel.app`, or with a suffix if that name is taken). Find it under
   **Project > Domains**.
5. Check it: open `https://<your-address>/healthz` - it shows `"ok":true` and `"db":"postgres"`,
   `"storage":"supabase"`.
   If you added the settings after the first deploy: **Deployments** > the latest > **...** > **Redeploy**.

## Step 3 - Become the owner
1. Open your address. It asks for the **setup code**.
2. In Vercel: your project > **Logs**, find the line `BloxStash owner setup code: ...` (reload the site once if the
   list is empty). Copy only the code.
3. Enter the code, your name, email and a password. Setup then closes for good.

## Step 4 - Your PC (the renderer)
1. On the site: **Members** > **Render PC** > **Show PC connection lines** (owner only).
2. Paste both lines into `.env.local` in the BloxStash folder on your PC (create it if missing):
   ```
   HUB_URL=https://<your-address>
   AGENT_TOKEN=<the token shown>
   ```
3. Start rendering (keep the window open; close it to stop):
   ```powershell
   npm run render-pc
   ```
   The website then shows **Render PC online**.

## Step 5 - Use it
1. **Connect AI**: add an OpenAI, Groq or Gemini key and press Test connection. Tick **Share with members** if your
   friends may use it (they never see the key).
2. **Members > Create invite link** and send it to a friend (works once, expires).
3. **New video** > idea > **Create and write the story with AI** > **Approve story** > preview stills >
   **Approve stills** > the video appears with download buttons.

Every push to `main` on GitHub redeploys automatically.

## Tested on this PC before deploying (2026-12-09)
A copy holding only the files Vercel receives (`.vercelignore`), with `npm install --omit=dev` and the build check,
served by a local stand-in for Vercel (static `online/`, the `vercel.json` rewrites, the `api/hub.mjs` function, in
serverless mode): owner setup (wrong code refused, setup closes after), invite (works once), friend joins, private
project hidden, shared visible, owner-only PC token, AI writer finishes inside the request, approve story -> PC
claims -> uploads to the storage link -> preview -> approve stills -> final -> download returns the same bytes,
bad agent token and cross-site requests refused, a restart keeps session, project and video, and the real
`local-worker/agent.js` connected and synced the library. Missing settings answer with a clear 503 naming them.
**Not tested yet (needs your accounts):** Vercel's own build and runtime, Supabase Postgres and Storage, HTTPS, and
a real render through the live site.

> **Update (2026-12-09):** Oracle was dropped as too complicated, and Render now asks for a card even on Free. The
> current $0 setup is Vercel Hobby + Supabase Free + your PC as the renderer: see `docs/vercel-setup.md`.

# BloxStash online at $0/month: what is really possible (checked 2026-12-08)

Every figure below was read from the provider's own page on 2026-12-08. Nothing has been created or deployed.

## What the renderer needs
Headless Chrome with software WebGL (Remotion + three.js), FFmpeg, Python 3.12 with Kokoro (voice) and
faster-whisper (word timing): about 2+ CPU cores, 4-8 GB RAM, ~5 GB of models and tools, and minutes to hours
of CPU per video (this PC, 4 cores: about 12 minutes for a 59 s video with GPU help).

## Comparison of free options

| Service | Free allowance | CPU / RAM | GPU | Storage | Time limits | Background jobs | Can it render? | Possible charges |
|---|---|---|---|---|---|---|---|---|
| **Oracle Cloud Always Free (Ampere A1)** | 1,500 OCPU-hours + 9,000 GB-hours/month = **2 Arm cores + 12 GB RAM**, for the life of the account | 2 cores / 12 GB | none | 200 GB block volume, 20 GB object storage | none (always on) | yes, it is a full VM | **Yes**: Remotion supports Linux Arm64 (glibc 2.35+, Ubuntu 22.04/24.04) | $0 while you stay on Always Free; charges only if you upgrade the account to paid. Card needed at sign-up (authorization hold, not a charge; no prepaid/virtual cards) |
| Render Free | 750 instance-hours/month | 0.1 CPU / 512 MB | none | ephemeral disk | spins down after 15 min idle | no free background workers | No (far too small) | Postgres Free is deleted after 30 days + 14 days grace |
| Hugging Face Spaces | Static Spaces only are free | (2 CPU / 16 GB on paid plans) | none free | 50 GB not persistent | sleeps when unused | — | No: Docker Spaces now require a paid plan to create | PRO plan |
| GitHub Actions | free minutes for CI | 2-4 cores | none | none persistent | per job | — | Not allowed: the terms forbid using Actions to provide an application or service, or for work unrelated to building the repo | — |
| Google Cloud Free Tier | 1 e2-micro VM | shared core / 1 GB | none | 30 GB disk | always on | yes | No: 1 GB RAM cannot hold Chrome + Kokoro + Whisper | — |
| Free GPU notebooks (Colab, Kaggle) | sessions | varies | yes | none persistent | sessions end | no permanent worker | Not as a 24/7 production worker | — |

**Conclusion.** Only Oracle Cloud Always Free can run the real BloxStash pipeline 24/7 at $0. It works with your
PC turned off, with these real limits:
1. **Speed.** 2 Arm cores with software WebGL. A 55 s video will take roughly 1-3 hours (estimate; measured on
   the first render). One render at a time; other requests wait in the queue.
2. **Capacity.** Oracle can answer "out of host capacity" for free Arm servers in your home region; creating the
   server may need retries over several days.
3. **Idle reclamation.** Oracle may reclaim a free server that is idle for 7 days (CPU 95th percentile, network
   and memory all under 20 %). With regular use this is unlikely, but it is possible; the plan keeps daily backups
   of projects and videos inside the free 200 GB. We will not run fake load to avoid it.
4. **The sign-up needs a credit card** (authorization hold only). Only you can create the account.
5. Free-trial credits (30 days) must not be used: anything created with them is reclaimed after the trial.

## The closest working $0 architecture (one Oracle Always Free server)

```
friends' browsers / phones (HTTPS, installable PWA)
        |
  Caddy (free Let's Encrypt HTTPS, free hostname e.g. a DuckDNS name)
        |
  BloxStash server (Node): the existing app (built), API, accounts, workspaces, invites
        |-- SQLite database on the server disk (users, roles, projects, queue, history)
        |-- encrypted per-user AI keys (each friend brings their own OpenAI/Groq/Gemini/ElevenLabs key)
        |-- job queue (persistent, one render at a time, per-user limits, retry, resume)
        |-- render worker: the same roblox-reels pipeline (Remotion + three.js + FFmpeg + Kokoro + Whisper)
        |-- storage on the 200 GB block volume: projects, renders, thumbnails, ZIPs (signed download links)
        |-- skills: roblox-reels, roblox-in-this-town, captions copied to the server; the story writer sends
            the skill files to each user's own AI provider (no Claude Code needed)
```

Why not Supabase / Cloudflare R2 / Render: they add accounts and limits (Supabase free projects pause, R2 needs a
payment method, Render's free tier cannot render) and the server already has the disk, CPU and memory.

Accounts without paid email: invite-only. The owner creates invite links (single-use, expiring); password resets are
owner-issued links, because free transactional email would need yet another account. Passwords hashed with scrypt
(Node's built-in KDF), secure http-only session cookies, CSRF checks, per-user data isolation on every request.

## What you would do (only you can)
1. Create an Oracle Cloud Free Tier account (card verification). Choose a home region near you; it cannot be changed.
2. Create one Always Free VM: shape VM.Standard.A1.Flex, 2 OCPU, 12 GB, Ubuntu 24.04, boot volume ~150 GB, and
   add your SSH public key. If it says "out of host capacity", try again later.
3. Tell me the public IP. Optionally create a free DuckDNS name for it.

## What I would do
Build the multi-user layer (accounts, invites, roles, private/shared projects, per-user keys, queue) and test it on
this PC first; then write the server setup script (Ubuntu Arm64 packages, Node, Python venv, Remotion browser,
Caddy, systemd services, backups), deploy over SSH, benchmark a real render on the server, and run your tests 1-14
from a second account, with your PC turned off for the last ones.

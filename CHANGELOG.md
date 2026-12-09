# BloxStash changelog

Versions follow semantic versioning (vMAJOR.MINOR.PATCH). Each version is a git tag on GitHub; Owner Control reads
the newest tag and its section here. Release steps: docs/releasing.md.

## v1.3.0 - 2026-12-09
- Characters on the website: the cast with a quick sketch of each look; create and edit (name, role, personality,
  Kokoro voice, style, skin/hair/shirt/pants/hat colours, hair, top, bottom, shared or private). The render PC saves
  each edit into the library the 3D renderer uses; the page shows "waiting for the PC", then the result.
- Worlds: every 3D town with its places; "Make my version" copies a world with a new name and new place signs.
- Skills: the three production skills on the website (source, commit, license, what they are used for) and every
  skill installed on the render PC (repository, version, files, status), reported by the PC.
- Schedule: Month, Week, Day and List views with exact times in Asia/Jakarta by default (other zones selectable);
  plan, move, cancel, restore and delete posts of your own videos. Home shows upcoming posts.

## v1.2.0 - 2026-12-09
- Home: real numbers for each member (projects, finished videos, rendering, stories, characters, worlds, Radar
  references, AI providers ready), recent videos and projects, system status (database, storage, render PC, story
  skills, each AI key) and quick actions. Signing in opens Home.
- Radar on the website: In This Town, In This World, School, Family, Horror, Mystery and Comedy stories from the
  YouTube Data API (own key or the owner's shared key), viral score and views per day (same maths as the PC Radar),
  Save (private per member), Analyze (hook, idea, structure, roles, environment, scenes, camera, narration, ending,
  from public metadata only) and Create My Version (an original story with your characters, written with the
  skills, opened in the Video Maker). Searches are cached 30 minutes to save quota.
- Connect AI: ElevenLabs and YouTube Data API cards, Refresh models from the provider, latency of each real test.

## v1.1.2 - 2026-12-09
- Fix: the private storage bucket could never be created, because it asked for a 200 MB file limit and Supabase Free
  allows 50 MB per file. It now uses 50 MB, so uploads, downloads and backups work; the waiting database update
  (with its backup first) runs on the next start. The PC says clearly if a file is over 50 MB.

## v1.1.1 - 2026-12-09
- The site keeps running when the storage bucket cannot be made or a backup cannot be saved; the database change
  then waits, and /healthz and Owner Control name the exact problem (for example the wrong Supabase key type).
- Storage start-up no longer hides errors: it checks the bucket, creates it if missing, and reports failures.

## v1.1.0 - 2026-12-09
- Sign in with Google. The owner (OWNER_EMAIL, shown as OWNER_DISPLAY_NAME) signs in only with a Google-verified
  email; the account made earlier with the setup code is linked to it, so projects are kept.
- Friends join with Google through an invite (locked to the invited email) or keep email and password.
- Owner Control (owner only, checked on the server): members, projects, finished videos, render jobs and storage
  from the database; health of database, storage, render PC, Google sign-in and AI providers; audit log.
- Database backups to private Supabase storage: "Back up now", and automatically before every database change.
- Version check against GitHub release tags with release notes from this file.
- Website restyled like the PC app (sidebar, Video Maker layout); Anthropic keys in Connect AI.

## v1.0.0 - 2026-12-09
- First online version on Vercel Hobby + Supabase Free with the PC as renderer: accounts and invites, private and
  shared projects, AI story writing with the roblox-in-this-town and roblox-reels skill files, preview stills and
  3D render on the PC, signed downloads.

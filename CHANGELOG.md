# BloxStash changelog

Versions follow semantic versioning (vMAJOR.MINOR.PATCH). Each version is a git tag on GitHub; Owner Control reads
the newest tag and its section here. Release steps: docs/releasing.md.

## v1.14.1 - 2026-12-11
- "Test key" works for every AI provider (the website failed with "no such action" for the 14 added in 1.11). It saves a
  typed key first, and uses a tiny real request where a model list alone would accept a wrong key.

## v1.14.0 - 2026-12-11
- Background music on the website and PC: every video needs Yes or No before it renders. "Use background music for all
  videos" on Auto Post turns it on for all of them. The song is a file you upload (MP3, WAV, M4A, OGG, FLAC, up to
  50 MB); nothing is taken from YouTube. It is cut at the last frame and loops if it is shorter than the video.
- Upload fixes: files are now sent through the website in small parts instead of straight to storage; the PC app no
  longer refuses a good audio file because Windows reports no file type.

## v1.13.0 - 2026-12-11
- Skill and plugin limit raised to 50 MB (uploads, one package, GitHub downloads). Uploads go straight to storage and
  large render-PC installs are fetched from there; the database keeps only the text files.

## v1.12.0 - 2026-12-11
- Skills page: "Add GitHub Repo / Skill / Plugin". Install from a GitHub link (branch, tag, commit, folder; private repos
  with your own token) or from a ZIP or folder on your computer. Inspect first, tick what you want, then install.
- Destinations: My account, one project, the whole website (owner/admin), or the render PC (owner; it waits while the
  PC is offline and shows Ready only after the PC installed it).
- Installed skills are really used by the website story writer and appear in the Video Maker skill selector.
- Manage: open, enable, disable, check for updates, update (the old version is kept if the new one is bad), roll back,
  reinstall, uninstall. The three required skills cannot be replaced.
- Plugins = Claude Code plugins; their skills are installed. Commands, agents, hooks, MCP servers and other code are
  listed as not loaded: BloxStash never runs imported code. Dependencies are listed, not installed.
- Limits: uploads 3 MB; GitHub downloads 40 MB and must finish within the 60-second web request.

## v1.11.0 - 2026-12-10
- Story-based environments: each new video reads its approved story and picks its world (one floating block, school,
  house, town or city). Several places in one story get one environment each and a return home reuses the first one.
  Current limit: one world per video (a story that moves between places uses its main place).
- The floating block is a real 3D slab (grass top, dirt sides, sky around it); people stand on it; no city or town props.
- Story props: the existing prop list (phone, umbrella, book, door, table, chair, backpack, food, key and more) is built in 3D.
- Story creatures: a giant monster, dragon, slime, ghost or alien is added only when the story names one; one creature ID
  per kind for the whole story; a giant creature is taller than the house. Creature shapes are procedural 3D geometry.
- Background people are saved in the character library with permanent IDs and their own look; they come back unchanged.
  Role rules: a character marked background-only cannot be cast as main or side.
- Connect AI: 14 more OpenAI-compatible providers (DeepSeek, OpenRouter, Mistral, Cerebras, Together AI, Fireworks, xAI,
  Perplexity, NVIDIA NIM, GitHub Models, Ollama, LM Studio, FreeLLMAPI gateway, custom OpenAI-compatible endpoint).
- Fixes: a second worker that could not start no longer marks the running render as interrupted; a timed-out health check
  no longer starts a second worker; a Windows file-lock on a save is retried.

## v1.10.0 - 2026-12-10
- Smart AI provider switching (website and PC), in one shared router: choose a primary provider, order, which ones may
  be used as fallback, which are free for you, and limits. Switching is OFF until you turn it on, and a provider that
  may charge money is not used without your OK. With it off, a failure lists the other providers to switch to.
- Errors are read properly: a temporary rate limit waits and retries; no quota, billing, bad key or bad model is not
  retried; a timeout, cut stream or unreadable answer is never re-sent (it may already be billed). Your story is kept.
- The third-party gateway is now Owner only, plus admins the owner grants in Owner Control. Members cannot see it and
  its routes answer 403. Member sharing and personal member gateways were removed. New connection timeout setting.
- Owner Control: AI provider management (workspace on/off per provider, switching, member daily limit, gateway
  fallback, priority and limit, admin grants, totals and error history).

## v1.9.0 - 2026-12-10
- Third-party inference gateway on the website too: Connect AI card (base URL, static API key, x-api-key / Bearer /
  custom header, secret custom headers, protocol, model with Refresh Models, request path, tokens, temperature,
  streaming), Save, Test Connection (a real request), View Diagnostics, Delete Key. Keys are AES-256-GCM encrypted.
- Website security: only public https addresses (checked again at connect time, so DNS cannot point inside), no
  redirects; the owner sets up gateways and may share one or allow members to add their own; members never see a
  shared gateway's address or key; changing the address requires typing the key again.
- New protocol: OpenAI Responses. Streaming for all three protocols (the PC app shows the text arriving; an
  interrupted stream is never saved).
- Fix: a gateway base URL with its own path (for example /api/gateway) was cut to the host name.
- Default text provider on the website, a provider choice next to Write with AI, and Generate dialogue. A chosen
  provider is never silently replaced by another (PC post text now follows the default too).

## v1.8.1 - 2026-12-10
- Fix: "1 caption(s) outside the Shorts safe zone: CREATING A VIBRANT". The line-break layout measured text at normal
  size while the check looks at the largest size of the caption pop (plus outline and shadow), so a 3-word line could
  pass layout and still fail the check. The layout now measures at the pop's largest size, stays inside the safe
  window, moves a caption that is too low or too high back into the safe band, and lays a caption out again with a
  narrower width if it still does not fit. Project copy: local-worker/py/captions_project.py (the skill's captions.py is
  unchanged).
- Fix: HTTP 429 was one generic "rate limit". Now: quota exhausted ("no credits left": no automatic retries, the
  project keeps its story, the other connected providers are offered), billing restriction, and a temporary rate limit
  (Retry-After is reported). No provider is switched silently.

## v1.8.0 - 2026-12-10
- Connect AI: Third-party inference gateway. Gateway base URL (local or hosted), protocol (Anthropic Messages or
  OpenAI Chat Completions; each implemented from its published format), API path, authentication scheme (x-api-key by
  default, Authorization: Bearer, or a custom header), model with Refresh models, maximum output tokens, and additional
  headers (secret values stored encrypted and never shown again).
- The gateway key and secret headers use the existing encrypted store (AES-256-GCM); the browser sees only "saved" and
  the last 4 characters. Validation refuses unsafe headers (Authorization, Host, Cookie...), line breaks, credentials
  in the URL, and a hosted gateway over plain http.
- TEST GATEWAY CONNECTION sends a real text request and shows Connected only when it answers with text. Offline,
  Authentication Failed, Model Unavailable, Rate limit and Unsupported protocol are reported separately.
- The gateway is a text provider in Video Maker's story writer, rewrite, hook, fit and scene plan; each story records
  the provider and model used. Not on the website yet (local worker only).

## v1.7.4 - 2026-12-10
- Fix: "Story writer failed: ... Connection refused (ECONNREFUSED)" while Groq was connected. Video Maker kept a writer
  choice from earlier ("Claude Code") in the browser after that option had gone (the Claude Code CLI's local gateway
  on port 31415 is not running), so requests still went to the CLI. The choice is now reset to Auto when it is no
  longer offered, and the worker uses the connected Connect AI provider instead of a broken CLI, saying so on the page.
- Fix: work that looked deleted. Reading a project file while Windows was replacing it could fail for a moment; the
  project then dropped out of one list read and Video Maker switched to another project. Files being saved are now
  read again, and Video Maker only lets go of a project after a real "not found".
- The "New video project" form in Video Maker is kept in this browser while you type and restored after a reload,
  leaving the page or any redraw; it is cleared only once the project is created.
- The preview player stops when no project plan is open (it threw errors in the console).

## v1.7.3 - 2026-12-10
- Fix: voice generation failed with "python.exe exited with 103: No Python at ...cpython-3.12.16...". The engine's
  Python 3.12.16 had been installed into a sandboxed tool's private file layer, so it was missing from the real disk;
  it is now installed for real with `uv python install 3.12.16` (the environment and its packages were unchanged).
- One Python service for every step (local-worker/python.js): the interpreter is run, not just found; a job checks it
  before starting and repairs a missing base Python once with uv, or stops with the reason.
- Video Maker > Engine > Python status: version, 64-bit, executable, environment, base interpreter, uv, dependencies,
  Kokoro and faster-whisper; Detect, Repair, Install Missing Dependencies, Test Voice Generation (a real short
  narration, checked as audio), View Python Logs. Owner and admins only when members use the app.
- Retry Failed Stage continues the failed job from the step that failed (also after a worker restart) while the story
  is unchanged; if that is not possible the stage starts fresh instead of leaving the website's job waiting.
- tools/python-check.ps1 and tools/voice-test.ps1: the same checks from a normal terminal.

## v1.7.2 - 2026-12-10
- Fix: Radar "Create My Version" (and other AI calls on the website) failed with "EROFS: read-only file system ...
  .secrets-key": an AI call that brings the member's own key no longer touches the PC app's local key store. The
  website test suite now also runs with the deployed folder read-only, like Vercel.

## v1.7.1 - 2026-12-10
- The website's server runs in Sydney (syd1), next to the Supabase database (Washington cost 210 ms per query).

## v1.7.0 - 2026-12-10
- Connect AI (PC app and website): "Save all keys" saves every typed key in one go; a Get key button and short steps
  for every provider; keys stay saved per member (encrypted on the server / PC worker), so signing out and in again
  never deletes them.
- New: Instagram Data API (access token from your Meta app, checked against Instagram) and TikTok Data API (client
  key + secret, checked with TikTok's client-credentials token).
- Faster website: one database round trip for the signed-in user instead of two, parallel reads for Home and the
  account check, table checks skipped on start-up unless the schema changed, pages no longer wait for an extra
  account request; the health check reports database time and regions. PC Video Maker loads its settings in parallel.

## v1.6.0 - 2026-12-10
- Production Skills per project (PC app and website): every installed skill is listed (including ones installed from
  GitHub), at least one, no maximum, order = priority; Save Skills (this project, with each skill's version), Select
  all, Clear, Reset to Default Skills, and "Use for new projects" (changing the default never changes open projects).
- The selected skills are really used: the story writer gets the SKILL.md and task-fitting references of exactly the
  selected skills (cuts made to fit a provider's size limit are recorded); captions are burned in only when the
  captions skill is selected (labelled "no captions" otherwise); roblox-reels always renders. A selected skill that is
  missing or disabled stops writing and rendering before they start; the project is kept; Retry / Remove missing skill.
- Skill usage report per project: selected and loaded skills, versions, what each skill was used for, scripts run,
  engine roblox-reels, renderer remotion-threejs, template hat-town; uploaded with each finished video to the website.
- Video Maker layout (PC app and website): a Projects panel with its own scroll, search, sort, thumbnails, story and
  render status, duplicate and delete, collapsible to a slim strip (remembered); tabs for the editor; a collapsible
  Make the Video panel with the six real stages, current job, selected skills, errors and actions (Generate Preview,
  Approve Stills, Start 3D Render, Pause/Resume on the PC, Cancel, Retry Failed Stage, Open, Download). Tablet drawer
  and phone layout without horizontal scrolling.
- PC app: deleting a project moves its folder to video-engine/trash (recoverable). Website: Duplicate and Retry Failed
  Stage for projects.

## v1.5.0 - 2026-12-10
- Auto Post (YouTube): each member connects their own channel with Google (upload, channel, analytics, optional
  revenue permissions); tokens encrypted on the server, never in the browser; Test connection, Reconnect, Refresh
  permissions, Disconnect (also removes the access at Google). Expired or removed permission pauses that member's
  YouTube posts and shows a notice; reconnecting resumes them.
- Calendar approval: A manual (default: a finished video asks first), B Auto Allow (calendar entries made from your
  posting rules; publishing still needs a yes), C Auto Allow + approved publishing (only videos that passed the quality
  check). B and C need a confirmation and turn off at once. Posting rules: platforms, days, times, maximum per day,
  minimum spacing, time zone, start and end dates, visibility. Full approval history (manual or automatic, mode,
  publishing permission, job).
- Publishing with the official YouTube Data API: future posts are uploaded early as private with a publish time
  (YouTube publishes them on time), Publish now, thumbnail, visibility; no duplicates; an interrupted upload is never
  re-uploaded on its own; uploads that YouTube keeps private (unverified API project) are labelled as such.
- Post text per platform: AI writes the YouTube title, description and hashtags from the story; edits are kept.
- Schedule: Agenda view, approval and publishing state on every entry, Allow publishing, Publish now, Return to draft,
  View video, links to YouTube and YouTube Studio.
- Analytics: views, likes, comments, shares, watch time, subscribers gained and lost, revenue (YouTube Partner
  channels) for 7/28/30/90 days, all time or custom dates; per-video table with 8 sort orders and a detail page;
  subscriber snapshots recorded by BloxStash; anything the API does not return is shown as not available.
- Revenue: verified (YouTube API), reported by you, and an RPM estimate labelled as not actual revenue, kept apart.
- The render PC checks for due posts every minute; Vercel Cron runs the same check once a day as a backstop.
- Setup: docs/youtube-setup.md.

## v1.4.0 - 2026-12-09
- Radar: Roleplay and Survival stories added (9 types); 12 orders (most/least popular, most/fewest views, most/fewest
  likes, most comments, highest engagement, trending, newest, oldest, recently growing) with a note when an order is
  applied to the page YouTube returned; real Previous/Next with page number and result range; search by keywords,
  creator, hashtag; filters for upload dates, length, language, views and likes; duration and data-collection time on
  every card; missing YouTube metrics shown as Unavailable, never zero; engagement formula shown.
- Creator Watchlist: follow public YouTube channels by link or @handle, view their videos (recent, most views, most
  likes), new uploads detected when the list is opened (at most every 6 hours) or with Check now, "new" counts on
  Radar and Home, last checked time; private per member. TikTok and Instagram have no public API for this.
- Video Maker: Active video skills (at least one; default roblox-reels, roblox-in-this-town, captions), Save skills
  and Reset to default skills; only the selected skills' files go to the story AI and each story records which skills
  and files it used. Groq now gets the smaller skill pack its free tier needs (as on the PC).
- Light and dark mode, saved per member (dark stays the default).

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

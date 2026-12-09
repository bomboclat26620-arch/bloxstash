# BloxStash

Vite app on http://127.0.0.1:5177 (`npm run dev`, or double-click `start-bloxstash.bat`; `stop-bloxstash.bat` stops it).
`npm run dev` also starts and watches the local video worker on 127.0.0.1:5200 (`server/worker-supervisor.js`: one worker,
restart with backoff, no restart loop on startup errors, logs in `video-engine/logs/worker.log`, health at `/health`).
Video engine docs: `video-engine/README.md`. Skill installation report: `docs/skills-report.md`.

# MANDATORY BLOXSTASH VIDEO PRODUCTION SKILLS

Whenever a video-generation, video-remaking, story-to-video, or Roblox cinematic production request is received,
you MUST load and use all applicable installed skills:

1. `roblox-reels`: mandatory primary production skill (`.claude/skills/roblox-reels/`).
2. `roblox-in-this-town`: mandatory story and directing skill (`.claude/skills/roblox-in-this-town/`).
3. `captions`: mandatory caption production skill (`.claude/skills/captions/`).

Invoke them with the Skill tool by these exact names (they are project skills, discovered by Claude Code in this
folder). Then read the references the step needs (roblox-in-this-town: `references/story.md`, `viral_patterns.md`,
`directing.md`, `camera_and_shots.md`, `characters_and_faces.md`, `world_and_light.md`, `troubleshooting.md`;
roblox-reels: `references/direction.md`).

- Do not assume a skill was used because its folder exists. Do not skip loading because a request looks simple.
- Do not skip captions because the narration is short. Do not skip the story skill because the user supplied a story.
- When a new video project starts, record which skills were loaded and which production scripts ran
  (the worker writes `video-engine/projects/<id>/out/production-record.json` from actual execution; never fill it by hand).
- **Never use Roblox Studio or Roblox Studio MCP.** roblox-in-this-town contains a Studio/MCP workflow: use its story,
  directing, shot, character, world, lighting and troubleshooting knowledge only, translated to the three.js engine.
- Never switch to another video generator (image generators, slideshows, zoomed stills, 2D pipelines, AI video services).
  If the engine fails: stop, keep the project, keep the logs, name the failing stage, allow a safe retry.

## PERMANENT SKILL ROUTING

| Production task | Required skill |
|---|---|
| Story and video planning | roblox-in-this-town |
| Main 3D video production | roblox-reels |
| Character and world direction | roblox-in-this-town + roblox-reels |
| Shot planning | roblox-in-this-town + roblox-reels |
| 3D animation | roblox-reels |
| Voice and word timing | roblox-reels |
| Sound mixing | roblox-reels |
| Captions | captions |
| Final rendering | roblox-reels |
| Video quality check | roblox-reels |
| Final export | roblox-reels + captions |

Do not create a second video-generation architecture.

## How the runtime uses the skills (one engine)
- Every entry point (Create, Video Maker, Remake, Radar "create my version", Feed "create similar") calls the worker:
  `POST /api/engine/produce` or `POST /api/video-projects` (`local-worker/server.js` -> `newProduction`).
  The old in-browser studio (`src/studio/`) no longer makes videos.
- Production Skills per project (v1.6): each project stores `skills` (installed skill names, at least one, no maximum,
  order = priority) with their versions; new projects take the saved default (`video-engine/skill-defaults.json`, the
  three skills unless changed). `local-worker/skill-select.js` lists/validates selectable skills;
  `local-worker/skill-pack.js` builds the instructions for one task (story / scenes / fit) from exactly the selected
  skills within a size budget (Groq 16k chars; cuts and omissions are recorded); the website uses the same builder.
  roblox-reels is always the renderer whatever is selected; `captions.py` runs only when `captions` is selected.
- `local-worker/production.js` (RobloxReelsProductionEngine): `requireSkills(p)` checks the renderer's files plus every
  skill the project selected before any project, story or job (a missing one stops it, the project is kept);
  `engineSettings()` holds the persistent settings; the production record (`selectedSkills`, `loadedSkills`,
  `skillVersions`, per-skill uses, `scriptsExecuted`, `engine`, `renderEngine`, `templateUsed`).
- `local-worker/story-writer.js`: story writing with a Connect AI provider or the Claude Code CLI headless (`claude -p`)
  in this folder with the Skill and Read tools; the CLI's event stream is the evidence of which skills and references
  were loaded. A CLI answer without evidence of every selected story skill is rejected.
- `local-worker/pipeline.js`: the roblox-reels `scripts/build.sh` chain as worker steps
  (voice -> words -> plan -> stills -> sound -> frames -> encode -> captions -> QA -> Download Center -> automatic
  best-moment thumbnail from the clean MP4, `local-worker/thumbnail.js` + `py/thumbs.py`; a thumbnail failure never
  touches the video). Optional background music (`local-worker/music.js`): a file the user uploads, chosen YES/NO per
  video (default NO), cut at the video's last sample by `py/mix_project.py`; a no-music MP4 is offered too.
- AI providers (`local-worker/ai-providers.js`, `anthropic-provider.js`): OpenAI, Groq, Gemini, Anthropic API with the
  user's own keys; Claude Code is only an optional developer route, never required by the app.
  `captions.py` and `short_qa.py` run unchanged from `.claude/skills/roblox-reels/scripts/`; tts, words, mix and sheet
  run as Windows-safe project versions in `local-worker/py/` (see the README for each difference).
- Template: `video-engine/templates/bloxstash-town/` (hat-town's machinery; visual preset Classic Roblox Story Cinematic).

## V2 features (worker modules, all local; data in video-engine/)
- Character look: `templates/bloxstash-town/src/bx/kit.ts` `surface()`/`toon()` = polished MeshStandardMaterial and NO ink
  outlines by default (style `material: polished`, `outline: 0`; old toon + outlines = material `toon`, outline > 0).
  `local-worker/style.js` `cleanStyle()` moves old snapshots (no `material`) to the new defaults. Preview and render share chars.ts.
- Radar: `local-worker/radar.js` (YouTube Data API v3 with the user's key saved as provider `youtube` in Connect AI;
  node:sqlite `video-engine/radar/radar.db`: videos, observations (BlockViral snapshots, deduplicated), channels,
  search cache; monitoring of favorites/saved/compared). Growth only from real observations; score method in `SCORE_METHOD`.
  `radar-brief.js` maps one video onto Video Maker fields with origins (source/inferred/default/edited). Tests:
  BX_RADAR_TEST_DIR / BX_RADAR_TEST_API point it at a temp DB and a fixture server (never the real DB).
- Schedule: `local-worker/schedule.js` (`video-engine/schedule.json`, UTC instant + IANA zone, default Asia/Jakarta);
  `src/reels/schedule.js` (30-day default, Month/Week/Day/Agenda; Auto Post posts read live).
- Home feed: `local-worker/home.js` (real project thumbnails: final > extracted once > still preview > none).
- Remake: `local-worker/remake.js` + `py/remake_frames.py` (best frame from real frames, cached; manual choice kept;
  spoken hook via faster-whisper small.en); data in `video-engine/remake/`.
- Character from image: `local-worker/chargen.js` + `py/char_from_image.py` (vision provider if one can see images,
  else pixel measurement) -> a Look for the same CharacterFactory; images in `video-engine/char-images/`.
- Skills hub: `local-worker/skill-hub.js` (any number of skills from GitHub via git, partial + sparse clone, validated
  against Claude Code's SKILL.md rules; conflicts never overwrite; uninstall/replace move folders to .claude/skills-backup;
  the three production skills can't be replaced, disabled or uninstalled).

## Permanent production settings
Engine roblox-reels · story skill roblox-in-this-town · caption skill captions · Roblox Studio disabled ·
style Classic Roblox Story Cinematic · 50-60 s (default 55) · 30 fps · 9:16 · 1080x1920 default ·
Remotion + three.js + FFmpeg. Enforced in the worker (`duration.js`, `style.js`, `production.js`), not only in the UI.
trigger redeploy

# BloxStash video engine (Roblox Reels skill)

Roblox-style 3D story reels rendered locally: three.js inside Remotion, Kokoro voice, faster-whisper word timing,
synthesized SFX, word-synced captions, frame QA. Based on https://github.com/playlikemen/roblox-reels-skill (MIT).

## Run (Windows, PowerShell, from the project folder)
```powershell
npm run worker      # local video worker on 127.0.0.1:5200 (jobs, projects, skills)
npm run dev         # BloxStash on http://127.0.0.1:5177  ->  Video Maker, Skills
```

## Setup once
```powershell
git clone --depth 1 https://github.com/playlikemen/roblox-reels-skill .cache/roblox-reels-source
node local-worker/install-skills.mjs roblox-reels roblox-in-this-town captions   # Windows-safe install.sh (backs up modified skills)
cd video-engine; npm install
uv venv --python 3.12 .venv            # kokoro does not install on Python 3.13
uv pip install --python .venv\Scripts\python.exe kokoro faster-whisper soundfile numpy scipy pillow
```
First runs download Remotion's headless Chrome (~131 MB), the Kokoro-82M model (~330 MB) and faster-whisper small.en (~480 MB).

## Layout
| Path | What |
|---|---|
| `templates/hat-town/` | The repository's worked example, unchanged |
| `templates/bloxstash-town/` | BloxStash template: hat-town's `kit.ts` and `chars.ts` unchanged, plus a data-driven `world.ts`, `director.ts`, `BxStory.tsx` reading `src/bx/plan.json` |
| `projects/<name>/` | One folder per video: `project.json`, `story/`, `story/voice/`, `audio/`, `src/`, `out/{stills,frames,captions,qa,final/vN}`, `logs/` |
| `preview/mount.tsx` | Live preview of the same composition in `@remotion/player` |
| `library.json` | Reusable characters and worlds |
| `../local-worker/` | Worker: `server.js` (API), `pipeline.js` (build chain), `planner.js` (shot planner), `projects.js`, `skill-manager.js`, `py/` (project versions of tts.py, words.py, mix.py, sheet.sh) |

## Pipeline (the skill's build.sh, as worker steps)
voice (Kokoro or ElevenLabs) -> word times (faster-whisper, aligned to the script) -> plan -> stills + contact sheet ->
**user approves** -> sound (synth SFX, optional user music ducked, -14 LUFS) -> frames (`remotion render --sequence`,
`--gl=angle`, software `--gl=swangle` fallback) -> encode (x264 crf 16 + AAC) -> captions (`captions.py`, original) ->
QA (`short_qa.py`, original). Frame count = ceil((voice seconds + 0.6) * fps); never hard-coded.
Each render is a new version in `out/final/vN/`; earlier versions are kept.

## Length rule: every video is 50-60 s (default 55 s, 30 fps)
Enforced by the worker (`local-worker/duration.js`), not only by the UI:
- Projects only take 50, 52, 55, 57 or 60 s as target (Video Maker selector; the API clamps anything else).
- voice step: the narration is generated, trimmed and **measured**; video length = ceil((voice + 0.6 s) * 30) / 30.
  Outside 50-60 s: a small miss is corrected with a natural Kokoro pace (1.15-1.42, at most 6 % change; measured
  on this engine, length ~ pace^-3); otherwise the job fails with "expand/shorten by about N words" and Video Maker
  shows Length FAIL plus a **Fit length** button (rewrites through your Connect AI text provider, then you approve).
  No silence padding, no stretching.
- plan step refuses a narration outside the rule; QA has a "Length 50-60 s" check; Download registration re-checks
  the MP4 (duration, frame count) and rejects anything outside 50-60 s.
- Download Center shows Length PASS/FAIL. Older videos outside the rule are shown as failed (file kept, not
  completed, not available to Auto Post).
- 3D Studio (Create / Remake / Radar) uses the same 50-60 s range: 8 scenes, 50/52/55/57/60 s.

## Visual preset: CLASSIC ROBLOX STORY CINEMATIC (default)
Implemented in the 3D template itself (`templates/bloxstash-town/src/bx/`):
- `kit.ts`: matte 4-step toon ramp, thin dark inverted-hull outlines (`ink`) on characters, building edges, doors,
  windows and props; preset knobs (`STYLE`) from `plan.style`.
- `chars.ts`: classic blocky proportions (cuboid head, 2x2x1 torso, separate arms/legs), small simple faces,
  hair styles (short, pony, bob, long, spiky, curly, messy, bald), accessories (cap, glasses, backpack,
  headphones, tie, jacket, shoes), builds (classic, slim, broad), soft contact shadow under each character.
- `world.ts`: peach / terracotta / sand buildings with plinth, corner pilasters, cornice, framed warm-lit windows
  set into the facade, wooden doors on steps, slate-blue roofs; a town hall with columns, pediment and clock
  tower; a real instanced cobblestone plaza (stones over a mortar bed); warm low side sun with strong 4096 px
  shadows; soft sky/ground fill.
- `BxStory.tsx`: slight warm grade; `director.ts`: field of view knob.
- Animations (`director.ts` POSES): idle, walk, run, jump, sit (on a block stool), wave, point, arms up, cheer, shrug,
  facepalm, cross, think, talking mouth flaps and blinks. The planner picks run / jump / sit from the story's verbs
  (ran, chased, jumped, sat, bench ...); a runner comes toward the lens, and a run that continues into the next
  shot continues from where it got to with the camera travelling along. Every shot's beats last until the next
  shot starts, so no character ever snaps back to its home spot between shots.
Settings (Video Maker > Style): outline thickness, shadow strength, lighting temperature, saturation, head size,
environment complexity, camera FOV. Saved globally in `style.json` (`/api/engine/style`); every project keeps a
snapshot so re-renders keep their approved look. Saved worlds were moved once to the new palette (only colours
still equal to the old defaults changed). Test scene: `style-test/` (`node make-plan.mjs <characterId>` then
`node stills.mjs out/s_ 0,1,2 1 angle`): wide, medium and close-up of a library hero, 5 NPCs, the town hall.

## Characters: BLOXSTASH ROBLOX AVATAR STYLE V1 (CharacterFactory, `templates/bloxstash-town/src/bx/chars.ts`)
- Archetypes: Roblox Story Character (default), Modern, Classic (the old six-block look), Creature.
- Jointed R15-style rig: shoulder > elbow > hand, hip > knee > foot, chest and neck; rounded block parts.
- Clothing as geometry layers: t-shirt, shirt, hoodie, jacket, suit, sweater, dress, uniform, armor; pants, jeans,
  shorts, skirt; sneakers or boots; UV-mapped patterns (stripes, plaid, floral, knit).
- Hair: short, swept, spiky, messy, curly, afro, long, straight, bob, pony, bun, bald. Five head shapes.
- Faces: 22 expressions. Accessories on their joints: cap, top hat, glasses, headphones, mask, backpack, necklace, watch.
- Every generated NPC uses the style (varied heads, outfits, hair, heights). Saved library characters were kept
  exactly (archetype "classic" + `lookOriginal`); convert them on the Characters page (restorable).
- Characters page = this library, with a live 3D preview from the same factory (`preview/character.ts`), GLB export.
- Profile: `local-worker/style.js` CHARACTER_STYLE_V1, overrides in `character-style.json`.

## Story writer and Connect AI (2026-12-08)
- Routes: Claude Code CLI headless with the project skills, or a Connect AI text provider (OpenAI, Groq, Gemini)
  called by the worker with the skill files in the prompt. No fake fallback.
- Keys live in the worker (`secrets.json`, AES-256-GCM, key from APP_ENCRYPTION_KEY or `.secrets-key`), never in
  the browser; Test connection makes a real request; errors are classified (unreachable, timeout, 401, 403, 404,
  429, 5xx, invalid response) and scrubbed of key fragments.
- Safety: each run has its own id; Cancel stops only the request; the script is replaced only after a valid answer,
  and the previous one is kept as a version. Video Maker autosaves every edit (and mirrors unsaved edits in the
  browser), so redraws, refreshes, navigation and worker restarts never lose typing.

## Download Center and Auto Post
- `local-worker/downloads.js`: after QA passes, each version is verified (MP4, H.264 + AAC, resolution, 50-60 s,
  frame count, full decode), gets a PNG thumbnail and SRT, and is registered in `downloads.json`. Sizes:
  1080x1920 (default), 1440x2560, 720x1280, 1920x1080, 1080x1080. ZIP downloads are organised in folders.
- `local-worker/autopost/`: Instagram Reels, TikTok and YouTube Shorts through the official APIs (OAuth with
  state/PKCE, tokens AES-256-GCM encrypted at rest, never sent to the browser). Configure in `.env.local`
  (see `.env.example`). Nothing is published without an explicit confirmation; autopilot only makes drafts.

## Adapted for Windows (originals kept in `.claude/skills/roblox-reels/scripts/`)
- `build.sh` -> `local-worker/pipeline.js` (Node, no bash).
- `tts.py` -> `py/tts_project.py`: long pauses after the project's own twist line instead of hat-town's lines 10/16; UTF-8 script.
- `words.py` -> `py/words_project.py`: recogniser hint from the project's names; audio decoded with ffmpeg (faster-whisper's
  own decoder fails with the installed PyAV: `open() got an unexpected keyword argument 'metadata_errors'`).
- `mix.py` -> `py/mix_project.py`: same synth SFX and ducking, cues from the plan; music only from a file the user supplies.
- `sheet.sh` -> `py/sheet.py` (Pillow, Windows font).
- `captions.py` and `short_qa.py` run unchanged (font passed as `--font C:/Windows/Fonts/arialbd.ttf`).

## Measured on this PC (i5-8265U, Intel UHD 620, 16 GB)
- Hat Town, 1260 frames at 1080x1920: 3.6 min with `--gl=angle` (software GL: ~1.55 s per frame).
- "Everyone Is Rich Except Me" (29.7 s, 890 frames): preview job (voice, timing, plan, 34 stills) ~4 min after the
  first-run model downloads; final job (sound, frames, encode, captions, QA) 9 min.

## Licenses
Skills: MIT (playlikemen; roblox-in-this-town: the roblox-in-this-town contributors; captions: Fahni). See
`.cache/roblox-reels-source/THIRD_PARTY_NOTICES.md`. The bundled audio tracks have no license statement and are not used.
Remotion is free for individuals and small teams; companies need a company license (remotion.dev/license).

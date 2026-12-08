# Skill installation report (checked 2026-12-08)

Installed as project skills in `.claude/skills/` by `local-worker/install-skills.mjs` (the Windows-safe version of the
repository's `install.sh`, which keeps a backup of any locally modified skill folder). Source clone:
`.cache/roblox-reels-source`, https://github.com/playlikemen/roblox-reels-skill at commit `fd5397d` (2026-12-01),
installed 2026-12-07. No duplicate copy exists at user level (`~/.claude/skills` has no roblox skills) or as a plugin.
The repository's other documented method (`/plugin marketplace add playlikemen/roblox-reels-skill`,
`/plugin install roblox-reels@roblox-reels`) was not used, to avoid two copies of the same skills.

Discovery: `claude -p` started in this folder lists `captions`, `roblox-in-this-town` and `roblox-reels` among its
skills (init event, checked 2026-12-08).

| Skill | Version | Location | Files | Scripts / templates | Health |
|---|---|---|---|---|---|
| roblox-reels | fd5397d | `.claude/skills/roblox-reels/` | 29 | scripts: build.sh, tts.py, words.py, mix.py, captions.py, sheet.sh, short_qa.py; templates: hat-town, reels-site; references/direction.md; assets/audio (3 mp3, no license statement: not used) | OK |
| roblox-in-this-town | fd5397d (bundled copy from playlikemen; original https://github.com/laSenu/roblox-in-this-town) | `.claude/skills/roblox-in-this-town/` | 14 | references: styles, viral_patterns, story, directing, camera_and_shots, world_and_light, characters_and_faces, animation_and_effects, pipeline, troubleshooting, craft; LICENSE (MIT) | OK; its Roblox Studio/MCP workflow is never executed |
| captions | fd5397d | `.claude/skills/captions/` | 2 | SKILL.md + LICENSE (MIT, Fahni); its script is `roblox-reels/scripts/captions.py` | OK |

## Dependencies (checked 2026-12-08)
- Node v26.13.1; `video-engine/package.json`: remotion 4, @remotion/three, three 0.170, @react-three/fiber 8, react 18.
- ffmpeg 9.1 (gyan.dev full build).
- Python 3.12 venv `video-engine/.venv`: kokoro 0.9.4, faster-whisper 1.2.1, soundfile, numpy, scipy, pillow.
- Claude Code CLI 2.1.334 (used headless by the story writer). Your global Claude Code settings route the CLI
  through `ANTHROPIC_BASE_URL=http://127.0.0.1:31415`; when that gateway is not running, the CLI cannot reach the API
  and the story writer reports the connection error.

## How each skill is used at runtime
See `CLAUDE.md` (routing table) and each project's `out/production-record.json` (filled from actual execution).

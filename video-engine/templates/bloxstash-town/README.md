# bloxstash-town (BloxStash template, derived from roblox-reels `templates/hat-town`)

Same render method as hat-town (three.js in Remotion via @remotion/three, toon shading, ink hulls, drawn faces,
stickers, smootherstep camera glides). `src/bx/kit.ts` and `src/bx/chars.ts` are copied unchanged from hat-town
(MIT, (c) 2026 playlikemen). Instead of a hand-written `story.ts`, `src/bx/director.ts` poses the world from
`src/bx/plan.json`, which BloxStash's local worker writes from the script, the word times, the cast and the world.

Per project: `story/script.txt`, `story/voice/voice.wav` + `words.json`, `audio/mix.wav`, `src/bx/plan.json`, `out/`.

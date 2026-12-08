// one bundle, many stills (adapted from roblox-reels hat-town/stills.mjs; composition BxStory, plan from src/bx/plan.json):
//   node stills.mjs <outprefix> <f1,f2,...> [scale] [gl]
import { bundle } from "@remotion/bundler";
import { renderStill, selectComposition } from "@remotion/renderer";
import fs from "fs";
import path from "path";
const [pre, list, scale = "0.5", gl = "angle"] = process.argv.slice(2);
const plan = JSON.parse(fs.readFileSync(path.resolve("src/bx/plan.json"), "utf8"));
const serveUrl = await bundle({ entryPoint: path.resolve("src/index.ts") });
const opts = { serveUrl, id: "BxStory", inputProps: { plan }, chromiumOptions: { gl } };
const composition = await selectComposition(opts);
const frames = list.split(",").map(Number).filter((f) => f >= 0 && f < composition.durationInFrames);
fs.mkdirSync(path.dirname(path.resolve(pre)), { recursive: true });
const t0 = Date.now();
for (let i = 0; i < frames.length; i += 4) {
  await Promise.all(frames.slice(i, i + 4).map((frame) => renderStill({ ...opts, composition, frame, output: `${pre}${String(frame).padStart(4, "0")}.jpg`, imageFormat: "jpeg", jpegQuality: 85, scale: Number(scale) })));
  console.log(`stills ${Math.min(frames.length, i + 4)}/${frames.length}`);
}
console.log("done", frames.length, "stills", (Date.now() - t0) / 1000, "s");

// RobloxReelsProductionEngine: the one video production service behind every BloxStash entry point
// (Create, Video Maker, Remake, Radar / Feed "create my version"). It does not replace the worker pipeline
// (pipeline.js = the roblox-reels build.sh chain); it guards it and records what really happened:
//   - verifyRequiredSkills(): the three mandatory skills must be installed, readable and enabled, or no job starts
//   - engineSettings(): the persistent production settings (engine, skills, length rule, fps, aspect, resolution, style)
//   - the per-project skill usage record (out/production-record.json), filled from actual execution only
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT, ENGINE, projectDir, readJSON, writeJSON, now, httpErr } from './projects.js';
import { DURATION } from './duration.js';
import { savedStyle, PRESETS as STYLE_PRESETS } from './style.js';

const SKILLS = path.join(ROOT, '.claude', 'skills');
export const REQUIRED = ['roblox-reels', 'roblox-in-this-town', 'captions'];
// files each skill must have for the production chain to work
const NEEDS = {
  'roblox-reels': ['SKILL.md', 'scripts/build.sh', 'scripts/captions.py', 'scripts/short_qa.py', 'scripts/tts.py', 'scripts/words.py', 'scripts/mix.py', 'scripts/sheet.sh', 'templates/hat-town', 'references/direction.md'],
  'roblox-in-this-town': ['SKILL.md', 'references/story.md', 'references/viral_patterns.md', 'references/directing.md', 'references/camera_and_shots.md', 'references/world_and_light.md', 'references/characters_and_faces.md', 'references/animation_and_effects.md', 'references/troubleshooting.md', 'references/styles.md', 'references/pipeline.md', 'references/craft.md'],
  captions: ['SKILL.md'],
};
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 12);
const front = (t) => { const m = t.replace(/\r/g, '').match(/^---\n([\s\S]*?)\n---/); const o = {}; if (m) for (const l of m[1].split('\n')) { const k = l.match(/^(\w+):\s*(.*)$/); if (k) o[k[1]] = k[2]; } return o; };

/** reads every required skill from disk now; never assumes a folder means a usable skill */
export function verifyRequiredSkills() {
  const state = readJSON(path.join(ENGINE, 'skills-state.json'), { enabled: {} });
  const src = readJSON(path.join(SKILLS, '.roblox-reels-source.json'), {});
  const out = REQUIRED.map((name) => {
    const dir = path.join(SKILLS, name);
    const missing = NEEDS[name].filter((f) => !fs.existsSync(path.join(dir, f)));
    let fm = {}, hash = null;
    if (!missing.includes('SKILL.md')) { const t = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'); fm = front(t); hash = sha(path.join(dir, 'SKILL.md')); }
    const enabled = state.enabled?.[name] !== false;
    const problems = [...missing.map((f) => `missing ${f}`), ...(fm.name && fm.name !== name ? [`SKILL.md names "${fm.name}"`] : []), ...(enabled ? [] : ['disabled on the Skills page'])];
    return { name, path: dir.replace(/\\/g, '/'), version: src.commit ? src.commit.slice(0, 7) : null, skillMdSha: hash, files: NEEDS[name].length - missing.length, problems, ok: problems.length === 0 };
  });
  return { ok: out.every((s) => s.ok), skills: out, at: now() };
}
export function requireSkills() {
  const v = verifyRequiredSkills();
  if (!v.ok) {
    const bad = v.skills.filter((s) => !s.ok).map((s) => `${s.name}: ${s.problems.join(', ')}`).join('; ');
    throw httpErr(409, `Production stopped: a required skill is not usable (${bad}). Restore it on the Skills page with "Reset to Default Skills" (works offline); no other video engine is used.`);
  }
  return v;
}

// ---------------------------------------------------------------- persistent production settings
const SETTINGS = path.join(ENGINE, 'engine-settings.json');
const FIXED = {
  videoEngine: 'roblox-reels', storySkill: 'roblox-in-this-town', captionSkill: 'captions', robloxStudio: 'disabled (never required)',
  renderer: 'Remotion + Three.js (React Three Fiber via @remotion/three) + FFmpeg', template: 'video-engine/templates/bloxstash-town (from roblox-reels templates/hat-town)',
  minSeconds: DURATION.min, defaultSeconds: DURATION.def, maxSeconds: DURATION.max, fps: DURATION.fps, aspect: '9:16',
};
export function engineSettings() {
  const s = readJSON(SETTINGS, {});
  return { ...FIXED, defaultResolution: ['1080x1920', '1440x2560', '720x1280'].includes(s.defaultResolution) ? s.defaultResolution : '1080x1920', visualStyle: STYLE_PRESETS[savedStyle().preset].name, style: savedStyle(), storyWriter: s.storyWriter === 'connect-ai' ? 'connect-ai' : 'claude-code' };
}
export function saveEngineSettings(b = {}) {
  const cur = readJSON(SETTINGS, {});
  if (b.defaultResolution) cur.defaultResolution = String(b.defaultResolution);
  if (b.storyWriter) cur.storyWriter = b.storyWriter === 'connect-ai' ? 'connect-ai' : 'claude-code';
  writeJSON(SETTINGS, cur);
  if (!fs.existsSync(SETTINGS)) throw httpErr(500, 'settings not saved');
  return engineSettings();
}

// ---------------------------------------------------------------- skill usage record (from execution only)
const recFile = (id) => path.join(projectDir(id), 'out', 'production-record.json');
export function readRecord(id) {
  return readJSON(recFile(id), { projectId: id, engine: 'roblox-reels', renderer: 'remotion-threejs', robloxStudioUsed: false, skills: REQUIRED.map((name) => ({ name, required: true, loaded: false, used: false, uses: [] })), scriptsExecuted: [], jobs: [], errors: [], warnings: [] });
}
export function updateRecord(id, fn) {
  const r = readRecord(id);
  fn(r);
  r.updatedAt = now();
  writeJSON(recFile(id), r);
  return r;
}
/** a skill is "loaded" only when its files were read from disk for this project, "used" only when an action that applies it ran */
export function markLoaded(r, verify) {
  for (const v of verify.skills) {
    const s = r.skills.find((x) => x.name === v.name);
    Object.assign(s, { loaded: v.ok, path: v.path, version: v.version, skillMdSha: v.skillMdSha, loadedAt: verify.at });
  }
}
export function markUsed(r, name, use) {
  const s = r.skills.find((x) => x.name === name);
  s.used = true;
  if (!s.uses.some((u) => u.what === use.what)) s.uses.push({ at: now(), ...use }); else s.uses = s.uses.map((u) => (u.what === use.what ? { at: now(), ...use } : u));
}

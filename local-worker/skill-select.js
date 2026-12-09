// Production skills per project. A project names the installed skills it is made with (at least one, no upper limit);
// this module lists the selectable skills, checks a selection against what is really installed, and builds the
// instructions for one production task from exactly those skills.
//
// The rendering engine is roblox-reels (three.js + React Three Fiber via @remotion/three + Remotion + FFmpeg). It is
// not a selectable choice: it renders every video. Selecting a skill decides whose INSTRUCTIONS are used:
//   - story / scene / length tasks: the selected skills' SKILL.md and the references that fit the task
//   - captions stage: captions.py runs only when the "captions" skill is selected
//   - no skill can switch the renderer; parts of a skill about another engine (Roblox Studio, MCP, Blender, AI video
//     services...) are reported as conflicts and ignored.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT, ENGINE, readJSON, writeJSON, now, httpErr } from './projects.js';
import { list as hubList, validateDir } from './skill-hub.js';

const SK = path.join(ROOT, '.claude', 'skills');
import { DEFAULT_SKILLS, conflictsIn, instructionPack } from './skill-pack.js';
export { DEFAULT_SKILLS, instructionPack };
const DEF_FILE = path.join(ENGINE, 'skill-defaults.json');
const ROLE = {
  'roblox-reels': 'Main 3D production instructions (the renderer itself always runs)',
  'roblox-in-this-town': 'Story structure and cinematic directing (its Roblox Studio steps are never used)',
  captions: 'Word-synchronized captions burned into the video',
};
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex').slice(0, 12);
const okName = (x) => typeof x === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(x);

function sourceOf(name, s) {
  if (s?.source?.commit) return { repo: s.source.repo, commit: s.source.commit, url: s.source.url };
  const r = readJSON(path.join(SK, '.roblox-reels-source.json'), {});
  return DEFAULT_SKILLS.includes(name) && r.commit ? { repo: r.repo || 'playlikemen/roblox-reels-skill', commit: r.commit, url: r.url || null } : s?.source ? { repo: s.source.repo, commit: null, url: s.source.url } : null;
}
function licenseOf(dir) {
  for (const f of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license.md']) if (fs.existsSync(path.join(dir, f))) { const t = fs.readFileSync(path.join(dir, f), 'utf8'); return { file: f, kind: (t.match(/MIT License|Apache License|GNU GENERAL PUBLIC|BSD|Creative Commons|Mozilla Public/i) || ['see file'])[0] }; }
  return null;
}


/** every installed skill with what Video Maker needs to show and check it */
export function selectable() {
  return hubList().skills.map((s) => {
    const dir = path.join(ROOT, s.path), md = s.valid ? fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8') : '';
    const ignored = s.name === 'roblox-reels' ? [] : conflictsIn(md); // the engine skill itself says it uses no other engine
    const src = sourceOf(s.name, s);
    return { name: s.name, title: s.title, description: s.description, role: ROLE[s.name] || 'Additional production instructions', default: DEFAULT_SKILLS.includes(s.name), engine: s.name === 'roblox-reels',
      enabled: s.enabled, valid: s.valid, problems: s.problems, version: s.version || (src?.commit ? src.commit.slice(0, 7) : null), commit: src?.commit || null, repo: src?.repo || null, url: src?.url || null,
      license: licenseOf(dir), skillMdSha: md ? sha(md) : null, files: s.files,
      compatible: s.enabled && s.valid, notes: [...(ignored.length ? [`ignored here: ${ignored.join(', ')} (BloxStash always renders with roblox-reels)`] : []), ...(!s.enabled ? ['disabled on the Skills page'] : []), ...(!s.valid ? s.problems : [])] };
  });
}
export function cleanSelection(list) {
  return [...new Set((Array.isArray(list) ? list : []).filter(okName))];
}
export function defaults() {
  const d = cleanSelection(readJSON(DEF_FILE, {}).skills);
  return d.length ? d : [...DEFAULT_SKILLS];
}
export function saveDefaults(list) {
  const sel = cleanSelection(list);
  if (!sel.length) throw httpErr(400, 'Select at least one skill.');
  const bad = check(sel).filter((s) => !s.ok);
  if (bad.length) throw httpErr(409, `Not usable: ${bad.map((b) => `${b.name} (${b.problems.join(', ')})`).join('; ')}`);
  writeJSON(DEF_FILE, { skills: sel, savedAt: now() });
  return defaults();
}
/** what a project is made with: its own saved selection; projects from before selection existed used the three defaults */
export const projectSkills = (p) => (cleanSelection(p.skills).length ? cleanSelection(p.skills) : [...DEFAULT_SKILLS]);

/** reads each selected skill from disk now */
export function check(selected) {
  const all = selectable();
  return selected.map((name) => {
    const s = all.find((x) => x.name === name);
    if (!s) return { name, ok: false, problems: ['not installed'] };
    const problems = [...(s.enabled ? [] : ['disabled on the Skills page']), ...(s.valid ? [] : s.problems)];
    return { name, ok: !problems.length, problems, version: s.version, commit: s.commit, skillMdSha: s.skillMdSha, repo: s.repo };
  });
}
/** stops before any production step when a selected skill is not usable; nothing about the project changes */
export function requireSelection(p) {
  const sel = projectSkills(p);
  if (!sel.length) throw Object.assign(httpErr(409, 'Select at least one production skill first.'), { kind: 'skills_none' });
  const res = check(sel), bad = res.filter((s) => !s.ok);
  if (bad.length) throw Object.assign(httpErr(409, `Production stopped before it began: selected skill${bad.length > 1 ? 's' : ''} ${bad.map((b) => `"${b.name}" (${b.problems.join(', ')})`).join(', ')} ${bad.length > 1 ? 'are' : 'is'} not available. Your story and project are kept. Reinstall or enable it, or remove it from this project's Production Skills, then retry.`), { kind: 'skills_missing', missing: bad.map((b) => b.name) });
  return res;
}


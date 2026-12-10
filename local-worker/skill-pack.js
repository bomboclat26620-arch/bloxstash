// Instructions for one production task from a list of selected skills (no disk writes, no other app modules), so the
// PC worker and the website (Vercel, read-only disk) build them the same way. See skill-select.js for the rules.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.claude', 'skills');
export const DEFAULT_SKILLS = ['roblox-reels', 'roblox-in-this-town', 'captions'];
// references that fit each task, for the skills whose layout is known; other skills: references whose file name fits
const KNOWN_REFS = {
  'roblox-in-this-town': { story: ['references/story.md', 'references/viral_patterns.md', 'references/directing.md'], scenes: ['references/directing.md', 'references/camera_and_shots.md'], fit: ['references/story.md'] },
  'roblox-reels': { story: [], scenes: ['references/direction.md'], fit: [] },
  captions: { story: [], scenes: [], fit: [] },
};
const TASK_WORDS = { story: /story|script|narrat|hook|viral|plot|writ|dialog|character/i, scenes: /scene|shot|camera|direct|staging|light|animat|world/i, fit: /story|script|pac|length|narrat/i };
// tasks a skill does not apply to (its instructions are applied at another stage)
export const STAGE_ONLY = { captions: 'captions' };
export const OTHER_ENGINE = [[/roblox studio|\bmcp\b|luau/i, 'Roblox Studio / MCP steps'], [/\bblender\b|\bunity\b|unreal engine/i, 'another 3D engine'], [/\bsora\b|\brunway\b|\bveo\b|\bkling\b|ai video (generator|service)/i, 'an AI video service'], [/slideshow|image generator|ken burns/i, 'slideshows or generated images']];
export const conflictsIn = (text) => OTHER_ENGINE.filter(([re]) => re.test(text)).map(([, what]) => what);

// ---------------------------------------------------------------- instructions for one task
const body = (t) => t.replace(/\r/g, '').replace(/^---[\s\S]*?---\n/, '').trim();
function skillMdFor(name, task, text) {
  // the two engine skills: the parts that apply to writing (same cuts as before), never their tool/render steps
  if (name === 'roblox-reels' && task !== 'scenes' && text.includes('## Workflow')) return text.slice(text.indexOf('## Workflow'), text.includes('## Captions') ? text.indexOf('## Captions') : undefined);
  if (name === 'roblox-in-this-town' && text.includes('## Workflow')) return text.slice(0, text.indexOf('## Workflow'));
  return text;
}
// a skill's files: from .claude/skills on disk, or (extra) from an installed package kept in the database
function reader(name, extra) {
  const held = extra?.[name];
  if (held) return { read: (r) => (held[r] == null ? null : Buffer.from(held[r], 'base64').toString('utf8')), refs: () => Object.keys(held).filter((k) => /^references\/[^/]+$/.test(k)).map((k) => k.slice(11)) };
  const dir = path.join(SK, name), rd = path.join(dir, 'references');
  return { read: (r) => (fs.existsSync(path.join(dir, r)) ? fs.readFileSync(path.join(dir, r), 'utf8') : null), refs: () => (fs.existsSync(rd) ? fs.readdirSync(rd) : []) };
}
function refsFor(name, task, src) {
  if (KNOWN_REFS[name]) return KNOWN_REFS[name][task] || [];
  return src.refs().filter((f) => /\.(md|txt)$/i.test(f) && TASK_WORDS[task].test(f)).sort().slice(0, 4).map((f) => `references/${f}`);
}
/**
 * The instructions for `task` ('story' | 'scenes' | 'fit') from the selected skills, in selection order, within a size
 * budget (small for Groq's free tier). Every selected skill that applies to the task contributes its SKILL.md (shortened
 * only if the budget forces it, and then marked); references are added while room is left. Returns what was really
 * included so the record can say it.
 */
export function instructionPack(selected, task = 'story', route = '', extra = null) {
  const budget = route === 'groq' ? 16000 : 90000; // Groq's free tier: 8,000 tokens a minute for prompt + answer
  const items = [], skipped = [], conflicts = [];
  for (const name of selected) {
    if (STAGE_ONLY[name]) { skipped.push({ name, why: `applied at the ${STAGE_ONLY[name]} stage, not to ${task === 'scenes' ? 'scene planning' : 'story writing'}` }); continue; }
    const src = reader(name, extra), main = src.read('SKILL.md');
    if (main == null) throw new Error(`SKILL.md of ${name} cannot be read`);
    const md = skillMdFor(name, task, body(main));
    const c = conflictsIn(md); if (c.length && !DEFAULT_SKILLS.includes(name)) conflicts.push({ name, ignored: c });
    items.push({ name, file: `${name}/SKILL.md`, text: md, core: true });
    for (const r of refsFor(name, task, src)) { const t = src.read(r); if (t != null) items.push({ name, file: `${name}/${r}`, text: body(t), core: false }); }
  }
  // every selected skill keeps its SKILL.md; when they do not fit, each is cut to an equal share (and marked)
  const cores = items.filter((i) => i.core), coreLen = cores.reduce((n, i) => n + i.text.length, 0);
  const share = Math.max(1500, Math.floor((budget * 0.7) / Math.max(1, cores.length)));
  for (const i of cores) if (coreLen > budget * 0.7 && i.text.length > share) { i.text = `${i.text.slice(0, share)}\n[... shortened to fit: ${i.text.length - share} characters of this file not sent]`; i.truncated = true; }
  let used = cores.reduce((n, i) => n + i.text.length, 0);
  for (const i of items.filter((x) => !x.core)) {
    if (used + i.text.length <= budget) { used += i.text.length; continue; }
    const room = budget - used;
    if (room > 2000) { i.text = `${i.text.slice(0, room)}\n[... shortened to fit]`; i.truncated = true; used = budget; } else { i.omitted = true; }
  }
  const sent = items.filter((i) => !i.omitted);
  const priority = selected.filter((n) => !STAGE_ONLY[n]);
  const header = `PRIORITY when instructions disagree: 1) BloxStash fixed rules (renderer = roblox-reels three.js/Remotion; never Roblox Studio or MCP; ${task === 'scenes' ? 'scenes only from the given script' : '50-60 second videos'}), 2) the skills below in this order: ${priority.join(', ') || 'none'}. Ignore any part of a skill about another video engine or tool.${conflicts.length ? ` Parts to ignore: ${conflicts.map((c) => `${c.name} (${c.ignored.join(', ')})`).join('; ')}.` : ''}`;
  return {
    text: `${header}\n\n${sent.map((i) => `===== ${i.file} =====\n${i.text}`).join('\n\n')}`,
    files: sent.map((i) => i.file), skills: [...new Set(sent.map((i) => i.name))],
    detail: items.map((i) => ({ file: i.file, chars: i.text.length, truncated: !!i.truncated, omitted: !!i.omitted })),
    skipped, conflicts, budget, task,
  };
}

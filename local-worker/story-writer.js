// Skill-backed story writing at runtime. Two real routes, no fake fallback:
//  1. Claude Code CLI headless (`claude -p`) in the BloxStash folder: it loads the project skills itself with the Skill
//     tool; its event stream is the evidence (skills invoked, references read).
//  2. A Connect AI text provider (OpenAI / Groq / Gemini) called by this worker: the worker reads the skill files from
//     .claude/skills (roblox-in-this-town SKILL.md + story.md + viral_patterns.md + directing.md, roblox-reels workflow
//     and rules) and puts them in the prompt; the record says exactly that, not that an agent ran the skill.
// Safety rules (2026-12-08 data-loss fix): every run has its own id; the script is replaced only after a valid answer
// arrived AND the previous script was saved as a version; cancel/failure/timeout never touch the script, premise,
// cast, world or settings; a stale run (cancelled or superseded) can never write.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { ROOT, getProject, saveProject, library, now, httpErr } from './projects.js';
import { DURATION, clampTarget } from './duration.js';
import { requireSkills, updateRecord, markUsed, markLoaded, verifyRequiredSkills } from './production.js';
import { projectSkills, instructionPack } from './skill-select.js';
import { TEXT_PROVIDERS, causeOf } from './ai-providers.js';
import { publicProviders } from './secrets.js';
import { generate } from './ai-router.js';

const SK = path.join(ROOT, '.claude', 'skills');
const active = new Map(); // projectId -> { runId, child?, abort? }
// a worker started from a Claude Code session inherits that session's variables; the CLI must use the user's own config
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|CLAUDE_AGENT_SDK|CLAUDE_PID$|CLAUDE_EFFORT$|USE_LOCAL_OAUTH$|USE_STAGING_OAUTH$)/.test(k)));

// ------------------------------------------------------------------ route readiness (real checks, no guessing)
function cliGateway() {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude', 'settings.json'), 'utf8'));
    const u = s.env?.ANTHROPIC_BASE_URL;
    if (!u) return null;
    const url = new URL(u);
    return { url: u, host: url.hostname, port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)), local: /^(127\.0\.0\.1|localhost|\[::1\])$/.test(url.hostname) };
  } catch { return null; }
}
const probe = (host, port, ms = 1500) => new Promise((resolve) => {
  const s = net.connect({ host, port });
  const done = (ok) => { s.destroy(); resolve(ok); };
  s.setTimeout(ms, () => done(false)); s.on('connect', () => done(true)); s.on('error', () => done(false));
});
export function claudeCli() {
  const r = spawnSync('claude', ['--version'], { encoding: 'utf8', timeout: 20000, windowsHide: true, shell: process.platform === 'win32', env: cleanEnv() });
  return r.status === 0 ? { available: true, version: r.stdout.trim() } : { available: false, error: (r.stderr || r.error?.message || 'claude not found').trim().slice(0, 200) };
}
/** what can write a story right now, checked for real */
export async function writerRoutes(ns = null) {
  // online: every member uses their own (or the owner's shared) AI provider; Claude Code is not used on the server
  if (process.env.BLOXSTASH_CLOUD === '1') {
    const prov = publicProviders(ns).providers;
    return { cli: { available: false, ready: false, problem: 'Online, stories are written with your Connect AI provider (your own key, or one the owner shared).' }, providers: Object.keys(TEXT_PROVIDERS).map((id) => ({ id, name: TEXT_PROVIDERS[id].name, saved: !!prov[id]?.saved, status: prov[id]?.status?.state || 'none', model: prov[id]?.model || TEXT_PROVIDERS[id].model, shared: !!prov[id]?.sharedByOwner })) };
  }
  const cli = claudeCli();
  const gw = cliGateway();
  let cliReady = cli.available, cliProblem = cli.available ? null : `Claude Code CLI not found (${cli.error})`;
  if (cli.available && gw?.local) {
    const up = await probe(gw.host, gw.port);
    if (!up) { cliReady = false; cliProblem = `Your Claude Code settings (~/.claude/settings.json, ANTHROPIC_BASE_URL) send the CLI to a local gateway at ${gw.url}, and nothing is listening there (ECONNREFUSED). Start the app that provides that gateway, or remove ANTHROPIC_BASE_URL and run "claude" then "/login" once.`; }
  }
  const prov = publicProviders().providers;
  const texts = Object.keys(TEXT_PROVIDERS).map((id) => ({ id, name: TEXT_PROVIDERS[id].name, saved: !!prov[id]?.saved, status: prov[id]?.status?.state || 'none', model: prov[id]?.model || TEXT_PROVIDERS[id].model, isDefault: !!prov[id]?.isDefault }));
  return { cli: { ...cli, ready: cliReady, problem: cliProblem, gateway: gw ? { url: gw.url, local: gw.local } : null }, providers: texts };
}

// ------------------------------------------------------------------ prompt from the installed skills
const read = (rel) => fs.readFileSync(path.join(SK, rel), 'utf8').replace(/\r/g, '');
const PACK_ALL = ['roblox-in-this-town/SKILL.md', 'roblox-in-this-town/references/story.md', 'roblox-in-this-town/references/viral_patterns.md', 'roblox-in-this-town/references/directing.md', 'roblox-reels/SKILL.md'];
// Groq's free tier allows 8,000 tokens per minute (prompt + answer room), less than the full pack plus a script.
// For it each action gets the files it needs: story rules for scripts, directing rules for scene plans.
const PACK_SMALL = {
  script: ['roblox-in-this-town/SKILL.md', 'roblox-in-this-town/references/story.md', 'roblox-in-this-town/references/viral_patterns.md', 'roblox-reels/SKILL.md'],
  scenes: ['roblox-in-this-town/SKILL.md', 'roblox-in-this-town/references/directing.md', 'roblox-reels/SKILL.md'],
  fit: ['roblox-in-this-town/SKILL.md', 'roblox-in-this-town/references/story.md', 'roblox-reels/SKILL.md'], // shortening keeps the existing hook and twist
};
export const packFor = (route, action) => (route === 'groq' ? PACK_SMALL[action === 'scenes' || action === 'fit' ? action : 'script'] : PACK_ALL);
export function skillPack(files = PACK_ALL) {
  const text = files.map((f) => {
    let t = read(f).replace(/^---[\s\S]*?---\n/, '');
    if (f === 'roblox-reels/SKILL.md') t = t.slice(t.indexOf('## Workflow'), t.indexOf('## Captions'));
    if (f === 'roblox-in-this-town/SKILL.md') t = t.slice(0, t.indexOf('## Workflow'));
    return `===== ${f} =====\n${t.trim()}`;
  }).join('\n\n');
  return { files, text };
}
// Fit Length: models follow a line count far better than a word count, so the target is given as lines too.
function fitBrief(p) {
  const goal = p.durationCheck.wordsTarget, lines = p.script.split('\n').filter(Boolean), words = p.script.split(/\s+/).filter(Boolean).length;
  const targetLines = Math.max(8, Math.round(lines.length * goal / words));
  const how = goal < words ? `SHORTEN it by about ${Math.round((1 - goal / words) * 100)} %: drop or merge minor lines and tighten wording` : `LENGTHEN it by about ${Math.round((goal / words - 1) * 100)} % with real story beats (never filler)`;
  return `${p.durationCheck.state === 'stale' ? 'An earlier version' : 'The current script'} measured ${p.durationCheck.seconds} s when voiced (${p.durationCheck.words} words), so the target is ${goal} words. The current script has ${words} words in ${lines.length} lines. ${how}. Write exactly ${targetLines} lines (about ${goal} words, same average line length as now).`;
}
export function brief(p, action, lib = library()) {
  const cast = p.castIds.map((id) => lib.characters.find((c) => c.id === id)).filter(Boolean);
  const world = lib.worlds.find((w) => w.id === p.worldId);
  const target = clampTarget(p.targetSeconds);
  const words = Math.round((target - 0.6) * 3.9);
  return [
    `Format: Roblox "${p.format}" story reel. Language: ${p.language || 'English'}.`,
    `User premise (keep the user's idea, never replace it): ${p.premise || p.title}`,
    `Title: ${p.title}. Tone: ${p.tone}.`,
    'ENDING: decide the conclusion yourself from the premise, characters, genre, tone and the rule-story shape: a proper, satisfying ending (a twist that pays off a planted detail, then a closing line that invites comments, spoken by the narrator or a character). Never stop the story unfinished. Every line is spoken aloud: no stage directions such as "A caption appears", "Scene:" or "(pause)".',
    `Cast (original blocky characters from the user's library; use these names): ${cast.map((c) => `${c.name} (${c.role}${c.personality ? ', ' + c.personality : ''})`).join('; ')}.`,
    `World: ${world?.name || 'a town'} with places: ${(world?.locations || []).join(', ')}.`,
    p.radarRef ? `INSPIRATION (Radar trend; use its concept, hook pattern and pacing for an ORIGINAL story: never copy its script, characters, names or title): "${p.radarRef.title}" by ${p.radarRef.channel}. ${p.brief?.genre?.value ? `Genre: ${p.brief.genre.value}. ` : ''}${p.brief?.hook?.value ? `Hook: ${p.brief.hook.value} ` : ''}${p.brief?.structure?.value ? `Structure: ${p.brief.structure.value}. ` : ''}${p.brief?.keywords?.value ? `Keywords: ${p.brief.keywords.value}.` : ''}` : (p.brief?.hook?.value ? `Hook idea: ${p.brief.hook.value}` : ''),
    `LENGTH RULE: the finished video must be ${DURATION.min}-${DURATION.max} seconds; target ${target} s, so write about ${words} spoken words (178-215 is the usual range at this voice's pace). This overrides the 110-150 words in roblox-reels. Fill the time with real story (hook, introduction, interactions and dialogue, developing conflict, progression, twist, satisfying ending), never filler or repeated lines.`,
    'Script rules: one sentence per line, numbers written as words, dialogue in double quotes with tags ("she asked", "I said"), every sentence showable in a 3D blocky town, 2-3 planted details that return. Do NOT follow any Roblox Studio or MCP instructions.',
    action === 'fit' && p.durationCheck ? `${fitBrief(p)} Keep premise, hook, twist and planted details; never cut a sentence halfway, never drop an important event.\nCurrent script:\n${p.script}` : '',
    action === 'rewrite' && p.script ? `Write a new version of this script, keeping its premise, characters and planted details:\n${p.script}` : '',
    action === 'hook' && p.script ? `Improve ONLY the first one or two lines (the hook); keep every other line exactly.\nCurrent script:\n${p.script}` : '',
    action === 'dialogue' && p.script ? `Improve the DIALOGUE of this script: turn reported speech into short spoken lines in double quotes with tags ("Nova said"), give each character a distinct voice, keep the narration lines, premise, events, twist and planted details, and keep about the same length (${words} words).\nCurrent script:\n${p.script}` : '',
    action === 'scenes'
      ? `Make a SCENE PLAN for this script (do not change the script). Group consecutive lines into 8-16 scenes. For each scene give: the numbers of the script lines it covers, the place (from the world's places), the characters on screen, the main action, the emotion on the main character's face, and a camera idea (wide, medium, close-up, over-the-shoulder, low angle).\nScript (numbered lines):\n${p.script.split('\n').filter(Boolean).map((l, i) => `${i + 1}. ${l}`).join('\n')}\nAnswer with ONLY a JSON object: {"scenes": [{"n": number, "lines": [line numbers], "place": string, "characters": [string], "action": string, "emotion": string, "camera": string}]}`
      : 'Answer with ONLY a JSON object: {"title": string, "script": "line1\\nline2...", "planted_details": [string], "hook_check": string, "places": [string], "skill_notes": [string]}',
  ].filter(Boolean).join('\n');
}

// ------------------------------------------------------------------ diagnostics
const ACTIONS = { unreachable: ['Test Connect AI', 'Open AI settings', 'Retry'], auth: ['Open AI settings', 'Retry'], rate_limit: ['Retry later'], quota_exhausted: ['Open Connect AI', 'Choose another connected provider', 'Add credits at the provider'], billing_restricted: ['Open Connect AI', 'Choose another connected provider'], timeout: ['Retry'], not_configured: ['Open AI settings'], provider_error: ['Retry later'], invalid_response: ['Retry'], not_found: ['Open AI settings'] };
function diagnose(kind, details, route) {
  const possible = {
    unreachable: route === 'claude-code' ? ['The gateway in ~/.claude/settings.json (ANTHROPIC_BASE_URL) is not running', 'Proxy or firewall blocking the connection'] : ['No internet connection', 'Provider endpoint unreachable from this PC', 'Proxy or firewall blocking the connection'],
    auth: route === 'claude-code' ? ['Claude Code is not logged in: run "claude" then "/login"', 'Gateway token expired'] : ['Wrong or revoked API key'],
  }[kind] || [];
  return { kind, cause: causeOf(kind), details: String(details || '').slice(0, 400), possibleCauses: possible, actions: [...(ACTIONS[kind] || ['Retry']), 'Keep draft'] };
}
function classifyCli(text) {
  const t = String(text || '');
  if (/ECONNREFUSED|Connection refused/i.test(t)) return 'unreachable';
  if (/Not logged in|Failed to authenticate|401|Invalid bearer/i.test(t)) return 'auth';
  if (/429|rate limit|usage limit/i.test(t)) return 'rate_limit';
  if (/timed out|ETIMEDOUT/i.test(t)) return 'timeout';
  if (/5\d\d|overloaded|unavailable/i.test(t)) return 'provider_error';
  return 'invalid_response';
}

// ------------------------------------------------------------------ run state
function setWriter(id, runId, patch) {
  const p = getProject(id);
  if (p.storyWriter?.runId && p.storyWriter.runId !== runId) return false; // superseded: never write
  p.storyWriter = { ...(p.storyWriter || {}), ...patch, runId };
  saveProject(p);
  return true;
}
export function storyStatus(id) { return getProject(id).storyWriter || null; }

/** scene plan: saved next to the script (the script itself is not touched) */
function acceptScenes(id, runId, json, meta) {
  const scriptLines = String(getProject(id).script || '').split('\n').filter(Boolean);
  // lines come as line numbers (1-based) or as text; numbers are mapped back to the script's own lines
  const lineOf = (v) => (/^\s*\d+\s*$/.test(String(v)) ? scriptLines[Number(v) - 1] : String(v)) || null;
  const scenes = Array.isArray(json?.scenes) ? json.scenes.map((x) => (x && Array.isArray(x.lines) ? { ...x, lines: x.lines.map(lineOf).filter(Boolean) } : null)).filter((x) => x && x.lines.length).slice(0, 40) : [];
  if (scenes.length < 4) return { ok: false, problem: `The answer is not a usable scene plan (${scenes.length} scenes).` };
  const p = getProject(id);
  if (p.storyWriter?.runId !== runId || p.storyWriter?.state !== 'running') return { ok: false, stale: true };
  p.scenePlanAI = { at: now(), provider: meta.provider, forScript: p.script, scenes: scenes.map((x, i) => ({ n: i + 1, lines: x.lines.map(String), place: String(x.place || ''), characters: (x.characters || []).map(String), action: String(x.action || ''), emotion: String(x.emotion || ''), camera: String(x.camera || '') })) };
  p.storyWriter = { ...p.storyWriter, state: 'done', finishedAt: now(), skillsLoaded: meta.skills, filesRead: meta.files, route: meta.route, scenes: scenes.length };
  saveProject(p);
  return { ok: true, words: null };
}
const accept = (action, ...a) => (action === 'scenes' ? acceptScenes(...a) : acceptScript(...a));

/** validate and save as a NEW version; the previous script is kept in scriptVersions first */
function acceptScript(id, runId, json, meta) {
  const script = String(json?.script || '').split('\n').map((x) => x.trim()).filter(Boolean).join('\n');
  const lines = script.split('\n').filter(Boolean), words = script.split(/\s+/).filter(Boolean).length;
  const problems = [];
  if (lines.length < 8) problems.push(`only ${lines.length} lines`);
  if (words < 120) problems.push(`only ${words} words`);
  if (problems.length) return { ok: false, problem: `The answer is not a usable script (${problems.join(', ')}).` };
  const p = getProject(id);
  if (meta.action === 'fit' && p.durationCheck?.wordsTarget && p.script) {
    const goal = p.durationCheck.wordsTarget, before = p.script.split(/\s+/).filter(Boolean).length;
    if (Math.abs(words - goal) >= Math.abs(before - goal) || Math.abs(words - goal) > goal * 0.12) return { ok: false, problem: `Fit Length asked for about ${goal} words; the provider answered with ${words} (the script had ${before}). Your script was not changed. Retry, or edit it by hand.` };
  }
  if (p.storyWriter?.runId !== runId || p.storyWriter?.state !== 'running') return { ok: false, stale: true };
  const n = (p.scriptVersions || []).length + 1;
  if (p.script) p.scriptVersions = [...(p.scriptVersions || []), { n, at: now(), script: p.script, source: p.storyMeta?.provider ? `before ${meta.action} (${p.storyMeta.provider})` : 'before ' + meta.action }].slice(-30);
  p.script = script; p.scriptSource = 'writer';
  p.scriptVersion = (p.scriptVersion || p.scriptVersions.length) + 1;
  if (p.stages?.script_approved?.state === 'done') p.stages.script_approved = { state: 'pending', at: now(), note: 'new script from the story writer' };
  if (p.durationCheck) p.durationCheck = { ...p.durationCheck, state: 'stale' };
  p.storyMeta = { provider: meta.provider, planted: json.planted_details, hook: json.hook_check, places: json.places, notes: json.skill_notes, words, inRange: words >= 178 && words <= 240 };
  p.storyWriter = { ...p.storyWriter, state: 'done', finishedAt: now(), skillsLoaded: meta.skills, filesRead: meta.files, route: meta.route, words };
  saveProject(p);
  return { ok: true, words };
}

/** starts a writer run in the background; returns at once with its id */
export async function startStoryWriter(id, action = 'generate', via = 'auto', ns = null) {
  const p0 = getProject(id);
  requireSkills(p0); // the renderer plus every skill this project selected, or nothing starts (the project is unchanged)
  if (p0.storyWriter?.state === 'running' && active.has(id)) throw httpErr(409, 'The story writer is already running for this project. Cancel it first or wait.');
  const routes = await writerRoutes(ns);
  let route = via;
  // Connect AI providers come first: BloxStash never needs Claude Code. The CLI is only a developer fallback.
  if (via === 'auto') route = routes.providers.find((x) => x.saved && x.isDefault)?.id || routes.providers.find((x) => x.saved && x.status === 'connected')?.id || routes.providers.find((x) => x.saved)?.id || (routes.cli.ready ? 'claude-code' : null);
  if (['rewrite', 'hook', 'fit', 'dialogue', 'scenes'].includes(action) && !p0.script) throw httpErr(409, 'Write or generate a script first.');
  if (!route) {
    const d = diagnose('not_configured', 'No AI provider is connected. Add a key for OpenAI, Groq, Google Gemini or the Anthropic API in Connect AI and press Test Connection (Claude Code is not needed).', 'none');
    const st = { state: 'failed', action, at: now(), finishedAt: now(), error: d.details, diagnostic: d, runId: crypto.randomUUID() };
    const p = getProject(id); p.storyWriter = st; saveProject(p);
    return st;
  }
  // the Claude Code CLI was chosen earlier but is not usable now: use the connected provider instead, and say so
  let routeNote = null;
  if (route === 'claude-code' && !routes.cli.ready) {
    const alt = routes.providers.find((x) => x.saved && x.isDefault)?.id || routes.providers.find((x) => x.saved && x.status === 'connected')?.id || routes.providers.find((x) => x.saved)?.id;
    if (!alt) throw httpErr(503, routes.cli.problem);
    routeNote = `Claude Code CLI not available (${routes.cli.problem.split('.')[0]}), so ${TEXT_PROVIDERS[alt]?.name || alt} from Connect AI wrote it.`;
    route = alt;
  }
  const runId = crypto.randomUUID();
  const st = { state: 'running', action, route, startedAt: now(), runId, cli: routes.cli.version || null, error: null, diagnostic: null, ...(routeNote ? { note: routeNote } : {}) };
  const p = getProject(id); p.storyWriter = st; saveProject(p);
  const ctl = { runId };
  active.set(id, ctl);
  const finishFail = (kind, details) => { setWriter(id, runId, { state: 'failed', finishedAt: now(), error: details, diagnostic: diagnose(kind, details, route) }); if (active.get(id) === ctl) active.delete(id); };
  // the instructions for this task come from the project's selected skills only (selection order = priority)
  const task = action === 'scenes' ? 'scenes' : action === 'fit' ? 'fit' : 'story';
  let pack = instructionPack(projectSkills(p0), task, route);
  if (!pack.skills.length) {
    const d = diagnose('not_configured', `None of this project's selected skills (${projectSkills(p0).join(', ')}) gives ${task === 'scenes' ? 'scene planning' : 'story writing'} instructions${pack.skipped.length ? ` (${pack.skipped.map((x) => `${x.name}: ${x.why}`).join('; ')})` : ''}. Add a story skill such as roblox-in-this-town in Production Skills.`, route);
    const st = { state: 'failed', action, at: now(), finishedAt: now(), error: d.details, diagnostic: d, runId: crypto.randomUUID() };
    const p = getProject(id); p.storyWriter = st; saveProject(p);
    return st;
  }
  const what = { story: 'story', scenes: 'scene plan', fit: 'length fit' }[task];
  const record = (meta) => updateRecord(id, (r) => {
    markLoaded(r, verifyRequiredSkills(getProject(id)));
    for (const name of meta.skills) markUsed(r, name, { what, how: meta.how, evidence: meta.evidence, files: meta.files.filter((f) => f.startsWith(`${name}/`)) });
    r.instructions = { ...(r.instructions || {}), [task]: { at: now(), route, skills: meta.skills, files: meta.files, detail: pack.detail, skipped: pack.skipped, conflicts: pack.conflicts } };
  });

  if (route === 'claude-code') {
    const refs = pack.files.filter((f) => !f.endsWith('/SKILL.md'));
    const prompt = ['Required workflow, in this order:', ...pack.skills.map((n, i) => `${i + 1}. Use the Skill tool to load the skill "${n}".${refs.some((f) => f.startsWith(`${n}/`)) ? ` Then Read its ${refs.filter((f) => f.startsWith(`${n}/`)).map((f) => f.slice(n.length + 1)).join(', ')}.` : ''}`), pack.text.slice(0, pack.text.indexOf('=====')).trim(), 'Do not create or edit any files.', brief(p, action)].join('\n');
    const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--allowedTools', 'Skill', 'Read', 'Glob', 'Grep', '--disallowedTools', 'Edit', 'Write', 'Bash', 'WebFetch', 'WebSearch', '--no-session-persistence'];
    const child = spawn('claude', args, { cwd: ROOT, env: cleanEnv(), windowsHide: true, shell: false });
    ctl.child = child;
    const ev = { skills: [], reads: [], text: '', result: null, isError: false };
    let buf = '';
    const kill = setTimeout(() => { ctl.timedOut = true; try { child.kill(); } catch { /* gone */ } }, 8 * 60000);
    child.stdout.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let e; try { e = JSON.parse(line); } catch { continue; }
        if (e.type === 'assistant') for (const c of e.message?.content || []) {
          if (c.type === 'tool_use' && c.name === 'Skill') ev.skills.push(String(c.input?.skill || c.input?.command || ''));
          if (c.type === 'tool_use' && c.name === 'Read') ev.reads.push(String(c.input?.file_path || '').replace(/\\/g, '/'));
          if (c.type === 'text') ev.text = c.text;
        }
        if (e.type === 'result') { ev.result = e.result; ev.isError = !!e.is_error || e.subtype !== 'success'; }
      }
    });
    child.on('error', (e) => { ev.result = `could not start claude: ${e.message}`; ev.isError = true; });
    child.on('close', () => {
      clearTimeout(kill);
      if (ctl.cancelled) return; // cancel already recorded; nothing is written
      if (ctl.timedOut) return finishFail('timeout', 'The Claude Code CLI did not finish in 8 minutes.');
      const out = String(ev.result || ev.text || '');
      let json = null; try { json = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)); } catch { /* checked */ }
      if (!(action === 'scenes' ? json?.scenes : json?.script)) return finishFail(classifyCli(out), out.slice(0, 300) || 'no answer');
      const notLoaded = pack.skills.filter((n) => !ev.skills.some((s) => s === n || s.endsWith(`:${n}`)) && !ev.reads.some((f) => f.includes(`/${n}/`)));
      if (notLoaded.length) return finishFail('invalid_response', `The CLI did not load the selected skill${notLoaded.length > 1 ? 's' : ''} ${notLoaded.join(', ')}, so its answer was rejected.`);
      const r = accept(action, id, runId, json, { action, provider: `Claude Code CLI ${st.cli} with project skills`, skills: ev.skills, files: ev.reads, route });
      if (!r.ok && !r.stale) return finishFail('invalid_response', r.problem);
      if (r.ok) record({ skills: pack.skills, files: ev.reads.map((f) => f.slice(f.indexOf('.claude/skills/') + 15)).filter((f) => !f.startsWith('/')), how: 'Claude Code CLI loaded each selected skill with the Skill tool and read its references', evidence: `skills invoked: ${ev.skills.join(', ') || 'none'}; files read: ${ev.reads.map((f) => f.split('/').slice(-2).join('/')).join(', ') || 'none'}` });
      if (active.get(id) === ctl) active.delete(id);
    });
  } else {
    const ac = new AbortController();
    ctl.abort = ac;
    // each provider gets instructions that fit it (Groq's free tier needs the smaller pack)
    const systemFor = (pid) => { pack = instructionPack(projectSkills(p0), task, pid); return `You are the story writer of the BloxStash video engine (three.js in Remotion, not Roblox Studio). Follow these installed skill files exactly where they apply to the STORY and SCRIPT; ignore anything about Roblox Studio, MCP, Luau or rendering.\n\n${pack.text}\n\nReply with JSON only.`; };
    (async () => {
      try {
        // a streaming gateway: keep the text received so far on the project, so Video Maker can show it arriving
        let saved = 0;
        const onDelta = (_, all) => { if (Date.now() - saved < 700 || ctl.cancelled) return; saved = Date.now(); setWriter(id, runId, { partial: all.slice(-6000) }); };
        // switching rules live in the router; text from a provider that failed is dropped before the next one starts
        const requested = routeNote ? route : via === 'auto' ? null : via;
        const reply = await generate({ system: systemFor, user: brief(p, action), task: action, projectId: id, requested, signal: ac.signal, ns, onDelta, onProvider: (pid) => { route = pid; setWriter(id, runId, { route: pid, partial: null }); } });
        const text = reply.text;
        if (ctl.cancelled) return;
        let json = null; try { json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch { /* checked */ }
        if (!(action === 'scenes' ? json?.scenes : json?.script)) return finishFail('invalid_response', `${TEXT_PROVIDERS[route].name} answered without a ${action === 'scenes' ? 'scene plan' : 'script'}.`);
        const r = accept(action, id, runId, json, { action, provider: `${TEXT_PROVIDERS[route].name} (Connect AI), model ${reply.model}, with skill files`, skills: pack.skills, files: pack.files, route });
        if (r.ok) setWriter(id, runId, { model: reply.model, partial: null, switched: reply.switched, requested: reply.requested, attempts: reply.attempts.map((x) => ({ name: TEXT_PROVIDERS[x.provider]?.name || x.provider, kind: x.kind, skipped: !!x.skipped })) });
        if (!r.ok && !r.stale) return finishFail('invalid_response', r.problem);
        if (r.ok) record({ skills: pack.skills, files: pack.files, how: `the worker read ${pack.files.join(', ')} from .claude/skills and gave them to ${TEXT_PROVIDERS[route].name} (model ${reply.model}) as the ${what} rules${pack.detail.some((d) => d.truncated || d.omitted) ? ` (shortened to fit: ${pack.detail.filter((d) => d.truncated || d.omitted).map((d) => `${d.file}${d.omitted ? ' left out' : ' cut'}`).join(', ')})` : ''}`, evidence: action === 'scenes' ? 'scene plan' : `${r.words} words` });
        if (active.get(id) === ctl) active.delete(id);
      } catch (e) {
        if (ctl.cancelled || e.kind === 'cancelled') return;
        finishFail(e.kind || 'invalid_response', e.message);
        setWriter(id, runId, { alternatives: e.alternatives || [], attempts: (e.attempts || []).map((x) => ({ name: TEXT_PROVIDERS[x.provider]?.name || x.provider, kind: x.kind, skipped: !!x.skipped })) });
      }
    })();
  }
  return st;
}

/** stops only the running request; the project, script and settings are untouched */
export function cancelStoryWriter(id) {
  const ctl = active.get(id);
  const p = getProject(id);
  if (!ctl || p.storyWriter?.state !== 'running') return p.storyWriter || { state: 'none' };
  ctl.cancelled = true;
  try { ctl.child?.kill(); } catch { /* gone */ }
  try { ctl.abort?.abort(); } catch { /* gone */ }
  active.delete(id);
  setWriter(id, ctl.runId, { state: 'cancelled', finishedAt: now(), error: null, diagnostic: null });
  return getProject(id).storyWriter;
}

/** after a worker restart nothing is running any more: say so instead of showing a stuck "running" */
export function recoverWriters(list) {
  for (const p of list()) if (p.storyWriter?.state === 'running') { const q = getProject(p.id); q.storyWriter = { ...q.storyWriter, state: 'interrupted', finishedAt: now(), error: 'The worker restarted while the writer was running. Your script and settings are unchanged; press Retry.' }; saveProject(q); }
}

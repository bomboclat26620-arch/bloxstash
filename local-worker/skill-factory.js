// Skills manager, part 2 (on top of skill-hub.js):
//   factory   a trusted local copy of the ORIGINAL three BlockViral skills (factory-skills/, with a SHA-256 manifest of
//             every file), made from the original source clone (.cache/roblox-reels-source, the repository BlockViral
//             was installed from). Reset restores from it offline; it is never deleted by the app.
//   pending   remove / install / update operations are staged (video-engine/skills-pending.json) and applied by Save;
//             a failing step rolls the finished steps back, so the folders and the registry never disagree.
//   reset     exactly captions, roblox-in-this-town and roblox-reels active again; every other active skill moved to
//             .claude/skills-backup (recoverable) and kept in the registry as inactive.
//   github    real GitHub repository search (REST API, no token needed for public repositories) and branch lists.
// Every file operation stays inside .claude/skills, .claude/skills-backup, .claude/skills-disabled and factory-skills.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { ROOT, readJSON, writeJSON, now, httpErr, str } from './projects.js';
import * as hub from './skill-hub.js';
import { queueStats } from './pipeline.js';

const SKILLS = path.join(ROOT, '.claude', 'skills');
const BACKUP = path.join(ROOT, '.claude', 'skills-backup');
const DISABLED = path.join(ROOT, '.claude', 'skills-disabled');
const FACTORY = path.join(ROOT, 'factory-skills');
const SRC = path.join(ROOT, '.cache', 'roblox-reels-source');
const PENDING = path.join(ROOT, 'video-engine', 'skills-pending.json');
export const FACTORY_SKILLS = ['captions', 'roblox-in-this-town', 'roblox-reels'];
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const inside = (base, p) => { const r = path.resolve(p); if (!(r === base || r.startsWith(base + path.sep))) throw httpErr(400, 'path outside the skill folders'); return r; };

const walk = (d, base = d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name), base) : e.isSymbolicLink() ? [] : [path.relative(base, path.join(d, e.name)).split(path.sep).join('/')])) : []);
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const hashDir = (d) => Object.fromEntries(walk(d).sort().map((f) => [f, sha(path.join(d, f))]));

// ------------------------------------------------------------------ factory copy
function git(args, cwd) {
  return new Promise((resolve) => { const c = spawn('git', cwd ? ['-C', cwd, ...args] : args, { windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }); let o = ''; c.stdout.on('data', (d) => { o += d; }); c.on('close', (s) => resolve({ status: s, out: o.trim() })); c.on('error', () => resolve({ status: -1, out: '' })); });
}
/** creates the trusted factory copy once, from the original source clone (or the installed folders as a last resort) */
export async function ensureFactory() {
  const man = readJSON(path.join(FACTORY, 'manifest.json'), null);
  if (man && FACTORY_SKILLS.every((n) => man.skills?.[n] && fs.existsSync(path.join(FACTORY, n, 'SKILL.md')))) return man;
  const commit = fs.existsSync(path.join(SRC, '.git')) ? (await git(['rev-parse', 'HEAD'], SRC)).out : null;
  const out = { version: 1, createdAt: now(), source: commit ? { repo: 'https://github.com/playlikemen/roblox-reels-skill', commit, from: '.cache/roblox-reels-source/skills' } : { from: '.claude/skills (installed copy; the source clone was missing)' }, skills: {} };
  fs.mkdirSync(FACTORY, { recursive: true });
  for (const n of FACTORY_SKILLS) {
    const from = commit && fs.existsSync(path.join(SRC, 'skills', n, 'SKILL.md')) ? path.join(SRC, 'skills', n) : path.join(SKILLS, n);
    if (!fs.existsSync(path.join(from, 'SKILL.md'))) throw httpErr(500, `No original copy of ${n} was found to make the factory backup from.`);
    const to = path.join(FACTORY, n);
    fs.rmSync(to, { recursive: true, force: true });
    fs.cpSync(from, to, { recursive: true, filter: (p) => !p.includes(`${path.sep}.git`) });
    const fm = hub.frontMatter(fs.readFileSync(path.join(to, 'SKILL.md'), 'utf8')) || {};
    out.skills[n] = { id: n, name: fm.name || n, description: fm.description || '', installTo: `.claude/skills/${n}`, files: hashDir(to), factoryVersion: commit ? commit.slice(0, 7) : 'installed copy' };
  }
  writeJSON(path.join(FACTORY, 'manifest.json'), out);
  return out;
}
/** factory copy integrity: every file present with its recorded hash; a damaged copy is rebuilt from the source clone */
export async function verifyFactory() {
  const man = await ensureFactory();
  const problems = [];
  for (const n of FACTORY_SKILLS) {
    const want = man.skills[n].files, have = hashDir(path.join(FACTORY, n));
    for (const [f, h] of Object.entries(want)) if (have[f] !== h) problems.push(`${n}/${f} ${have[f] ? 'changed' : 'missing'}`);
  }
  if (problems.length && fs.existsSync(path.join(SRC, '.git'))) {
    for (const n of FACTORY_SKILLS) { fs.rmSync(path.join(FACTORY, n), { recursive: true, force: true }); fs.cpSync(path.join(SRC, 'skills', n), path.join(FACTORY, n), { recursive: true }); }
    const again = FACTORY_SKILLS.flatMap((n) => Object.entries(man.skills[n].files).filter(([f, h]) => hashDir(path.join(FACTORY, n))[f] !== h).map(([f]) => `${n}/${f}`));
    return { ok: !again.length, repaired: problems, problems: again };
  }
  return { ok: !problems.length, repaired: [], problems };
}
const sameAsFactory = (n, man) => { const d = path.join(SKILLS, n); if (!fs.existsSync(path.join(d, 'SKILL.md'))) return false; const have = hashDir(d), want = man.skills[n].files; return Object.keys(want).length === Object.keys(have).length && Object.entries(want).every(([f, h]) => have[f] === h); };

// ------------------------------------------------------------------ status (what is really installed)
export async function status() {
  const man = await ensureFactory();
  const l = hub.list();
  const pend = pending();
  const jobs = activeJobs();
  const skills = l.skills.map((s) => {
    const factory = FACTORY_SKILLS.includes(s.name);
    const origin = factory ? 'factory' : s.source?.repo ? 'github' : 'local';
    return {
      ...s, origin, factory,
      factoryState: factory ? (sameAsFactory(s.name, man) ? 'original' : 'modified locally') : null,
      claude: { installed: true, validated: s.valid, available: s.discoverable, note: s.discoverable ? 'valid SKILL.md in the project folder .claude/skills: Claude Code loads it (new sessions pick up changes)' : !s.enabled ? 'disabled: moved out of .claude/skills' : `not loadable: ${s.problems.join('; ')}` },
      pendingRemove: pend.ops.some((o) => o.op === 'remove' && o.name === s.name),
    };
  });
  const active = skills.filter((s) => s.enabled).map((s) => s.name);
  return {
    skills, count: l.count, factory: { skills: FACTORY_SKILLS, present: FACTORY_SKILLS.map((n) => ({ name: n, active: active.includes(n), original: sameAsFactory(n, man) })), location: 'factory-skills/', manifest: 'factory-skills/manifest.json', version: man.source?.commit?.slice(0, 7) || null },
    pending: pend, activeJobs: jobs,
    productionReady: FACTORY_SKILLS.every((n) => active.includes(n)),
  };
}
function activeJobs() { try { const q = queueStats(); return { running: q.running, queued: q.queueLength, active: q.active || null }; } catch { return { running: 0, queued: 0 }; } }

// ------------------------------------------------------------------ pending changes + Save
export function pending() { return readJSON(PENDING, { ops: [], updatedAt: null }); }
export function stage(op = {}) {
  const p = pending();
  if (op.op === 'remove') {
    if (!NAME.test(op.name || '')) throw httpErr(400, 'bad skill name');
    if (!fs.existsSync(path.join(SKILLS, op.name)) && !fs.existsSync(path.join(DISABLED, op.name))) throw httpErr(404, `${op.name} is not installed`);
    if (!p.ops.some((o) => o.op === 'remove' && o.name === op.name)) p.ops.push({ id: crypto.randomUUID(), op: 'remove', name: op.name, at: now() });
  } else if (op.op === 'install') {
    const r = hub.parseRepo(op.repo, op.branch);
    const paths = (Array.isArray(op.paths) ? op.paths : []).map((x) => str(x, 300)).filter((x) => !x.includes('..')).slice(0, 200);
    if (!paths.length) throw httpErr(400, 'Select at least one skill to install.');
    p.ops.push({ id: crypto.randomUUID(), op: 'install', repo: `${r.owner}/${r.repo}`, branch: r.branch || '', paths, choices: op.choices || {}, at: now() });
  } else if (op.op === 'update') {
    if (!NAME.test(op.name || '')) throw httpErr(400, 'bad skill name');
    if (!p.ops.some((o) => o.op === 'update' && o.name === op.name)) p.ops.push({ id: crypto.randomUUID(), op: 'update', name: op.name, at: now() });
  } else throw httpErr(400, 'unknown change');
  p.updatedAt = now(); writeJSON(PENDING, p);
  return p;
}
export function unstage(id) { const p = pending(); p.ops = id ? p.ops.filter((o) => o.id !== id) : []; p.updatedAt = now(); writeJSON(PENDING, p); return p; }

const moveToBackup = (name, why) => {
  const from = inside(SKILLS, path.join(SKILLS, name));
  if (!fs.existsSync(from)) return null;
  fs.mkdirSync(BACKUP, { recursive: true });
  const to = inside(BACKUP, path.join(BACKUP, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}-${why}`));
  fs.renameSync(from, to);
  return to;
};
/** applies every staged change in order; on any failure the finished ones are undone (folders moved back) */
export async function save({ force = false } = {}) {
  const p = pending();
  if (!p.ops.length) return { saved: true, applied: [], note: 'Nothing to save.', ...(await status()) };
  const jobs = activeJobs();
  const touchesFactory = p.ops.some((o) => (o.op === 'remove' || o.op === 'update') && FACTORY_SKILLS.includes(o.name));
  if (jobs.running && touchesFactory && !force) throw httpErr(409, `A video job is running (${jobs.active || 'render'}) and uses the production skills. Wait for it to finish, or confirm saving anyway.`);
  // validation before touching anything
  const names = new Set();
  for (const o of p.ops) if (o.op === 'remove' || o.op === 'update') { if (names.has(`${o.op}:${o.name}`)) throw httpErr(409, `Duplicate change for ${o.name}`); names.add(`${o.op}:${o.name}`); }
  const undo = [], applied = [];
  try {
    for (const o of p.ops) {
      if (o.op === 'remove') {
        const moved = moveToBackup(o.name, 'removed') || (fs.existsSync(path.join(DISABLED, o.name)) ? (() => { const to = path.join(BACKUP, `${o.name}-${Date.now()}-removed`); fs.mkdirSync(BACKUP, { recursive: true }); fs.renameSync(path.join(DISABLED, o.name), to); return to; })() : null);
        if (!moved) throw new Error(`${o.name} was not found in the skill folders`);
        if (fs.existsSync(path.join(SKILLS, o.name))) throw new Error(`${o.name} could not be removed (the folder is still there; is a file open in another program?)`);
        undo.push(() => fs.renameSync(moved, path.join(SKILLS, o.name)));
        const R = readJSON(path.join(ROOT, 'video-engine', 'skills-registry.json'), { skills: {} });
        if (R.skills[o.name]) { R.skills[o.name].active = false; R.skills[o.name].removedAt = now(); writeJSON(path.join(ROOT, 'video-engine', 'skills-registry.json'), R); }
        applied.push({ op: 'remove', name: o.name, ok: true, backup: path.relative(ROOT, moved), factoryCopyKept: FACTORY_SKILLS.includes(o.name) });
      } else if (o.op === 'install') {
        const before = new Set(fs.readdirSync(SKILLS));
        const r = await hub.installFrom(o.repo, o.branch, o.paths, o.choices);
        const added = fs.readdirSync(SKILLS).filter((n) => !before.has(n));
        undo.push(() => { for (const n of added) moveToBackup(n, 'rolled-back'); });
        const bad = r.results.filter((x) => !x.ok);
        applied.push({ op: 'install', repo: o.repo, results: r.results });
        if (bad.length && bad.length === r.results.length) throw new Error(`Nothing from ${o.repo} could be installed: ${bad.map((x) => `${x.path}: ${x.error}`).join('; ')}`);
      } else if (o.op === 'update') {
        if (FACTORY_SKILLS.includes(o.name) && !hub.list().skills.find((s) => s.name === o.name)?.source?.commit) {
          const man = await ensureFactory();
          const moved = sameAsFactory(o.name, man) ? null : moveToBackup(o.name, 'before-factory-update');
          if (moved) undo.push(() => { fs.rmSync(path.join(SKILLS, o.name), { recursive: true, force: true }); fs.renameSync(moved, path.join(SKILLS, o.name)); });
          if (!fs.existsSync(path.join(SKILLS, o.name))) fs.cpSync(path.join(FACTORY, o.name), path.join(SKILLS, o.name), { recursive: true });
          applied.push({ op: 'update', name: o.name, ok: true, note: moved ? 'restored the original factory version (your edited copy is in skills-backup)' : 'already the original factory version' });
        } else { const r = await hub.updateSkill(o.name); applied.push({ op: 'update', name: o.name, results: r.results }); }
      }
    }
  } catch (e) {
    for (const u of undo.reverse()) { try { u(); } catch { /* best effort */ } }
    const st = await status();
    return { saved: false, error: `Save failed, nothing was changed (finished steps were undone): ${e.message}`, applied, ...st };
  }
  writeJSON(PENDING, { ops: [], updatedAt: now(), lastSave: { at: now(), applied } });
  const st = await status();
  // verification: every removal really gone, every install really present and valid
  const verify = applied.flatMap((a) => (a.op === 'remove' ? [{ what: `${a.name} removed`, ok: !st.skills.some((s) => s.name === a.name && s.enabled) }] : a.op === 'install' ? a.results.filter((x) => x.ok).map((x) => ({ what: `${x.name} installed`, ok: st.skills.some((s) => s.name === x.name && s.discoverable) })) : [{ what: `${a.name} updated`, ok: st.skills.some((s) => s.name === a.name && s.discoverable) }]));
  return { saved: verify.every((v) => v.ok), applied, verify, ...st };
}

// ------------------------------------------------------------------ factory reset
export async function reset({ confirm = false, force = false } = {}) {
  if (confirm !== true) throw httpErr(400, 'Reset needs confirmation.');
  const jobs = activeJobs();
  if (jobs.running && !force) throw httpErr(409, 'A video job is running and uses the production skills. Wait for it to finish, then reset.');
  const fv = await verifyFactory();
  if (!fv.ok) throw httpErr(500, `The factory copy is damaged and could not be repaired: ${fv.problems.join(', ')}. Nothing was changed.`);
  const man = await ensureFactory();
  const removed = [], restored = [], kept = [];
  fs.mkdirSync(SKILLS, { recursive: true });
  for (const e of fs.readdirSync(SKILLS, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    if (FACTORY_SKILLS.includes(e.name)) continue;
    removed.push({ name: e.name, backup: path.relative(ROOT, moveToBackup(e.name, 'reset')) });
  }
  for (const n of FACTORY_SKILLS) {
    if (fs.existsSync(path.join(DISABLED, n))) { const to = path.join(BACKUP, `${n}-${Date.now()}-disabled-before-reset`); fs.mkdirSync(BACKUP, { recursive: true }); fs.renameSync(path.join(DISABLED, n), to); }
    if (sameAsFactory(n, man)) { kept.push(n); continue; }
    if (fs.existsSync(path.join(SKILLS, n))) moveToBackup(n, 'replaced-by-reset');
    fs.cpSync(path.join(FACTORY, n), path.join(SKILLS, n), { recursive: true });
    restored.push(n);
  }
  // registry: imported skills stay recorded (source kept) but inactive
  const RF = path.join(ROOT, 'video-engine', 'skills-registry.json'), R = readJSON(RF, { skills: {} });
  for (const r of removed) if (R.skills[r.name]) { R.skills[r.name].active = false; R.skills[r.name].removedAt = now(); R.skills[r.name].removedBy = 'reset'; }
  writeJSON(RF, R);
  writeJSON(PENDING, { ops: [], updatedAt: now(), lastReset: { at: now(), removed, restored, kept } });
  const st = await status();
  const activeNames = st.skills.filter((s) => s.enabled).map((s) => s.name).sort();
  const checks = FACTORY_SKILLS.map((n) => ({ name: n, active: activeNames.includes(n), original: sameAsFactory(n, man), validated: st.skills.find((s) => s.name === n)?.valid || false, availableToClaude: st.skills.find((s) => s.name === n)?.discoverable || false }));
  const ok = activeNames.join(',') === [...FACTORY_SKILLS].sort().join(',') && checks.every((c) => c.active && c.original && c.validated && c.availableToClaude);
  return { ok, restored, kept, removed, factoryRepaired: fv.repaired, checks, activeSkills: activeNames, extraActive: activeNames.filter((n) => !FACTORY_SKILLS.includes(n)).length, ...st };
}

// ------------------------------------------------------------------ GitHub discovery (real API, public repositories)
let rate = null;
export async function searchGitHub(q0, page = 1) {
  const q = str(q0, 200).trim();
  if (!q) throw httpErr(400, 'Type what to search for.');
  const query = /SKILL\.md|claude|skill/i.test(q) ? q : `${q} claude skill`;
  const u = new URL('https://api.github.com/search/repositories');
  u.searchParams.set('q', query); u.searchParams.set('sort', 'stars'); u.searchParams.set('order', 'desc'); u.searchParams.set('per_page', '20'); u.searchParams.set('page', String(Math.max(1, Math.min(10, Number(page) || 1))));
  let r;
  try { r = await fetch(u, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'BlockViral-skills', 'X-GitHub-Api-Version': '2022-11-28' }, signal: AbortSignal.timeout(20000) }); }
  catch (e) { throw httpErr(502, `GitHub is not reachable from this computer (${e.cause?.code || e.name}).`); }
  rate = { limit: +r.headers.get('x-ratelimit-limit') || null, remaining: +r.headers.get('x-ratelimit-remaining'), reset: r.headers.get('x-ratelimit-reset') ? new Date(+r.headers.get('x-ratelimit-reset') * 1000).toISOString() : null };
  const body = await r.json().catch(() => ({}));
  if (r.status === 403 || r.status === 429) throw httpErr(429, `GitHub search limit reached (${rate.limit ?? 10} searches per minute without signing in). Try again after ${rate.reset ? new Date(rate.reset).toLocaleTimeString() : 'a minute'}.`);
  if (!r.ok) throw httpErr(502, `GitHub search failed (${r.status}): ${String(body.message || '').slice(0, 160)}`);
  return {
    query, total: body.total_count, incomplete: body.incomplete_results, rate,
    items: (body.items || []).map((x) => ({ fullName: x.full_name, owner: x.owner?.login, name: x.name, description: x.description, url: x.html_url, branch: x.default_branch, updatedAt: x.pushed_at || x.updated_at, private: x.private, stars: x.stargazers_count, skills: null })),
  };
}
export async function branches(repoInput) {
  const r = hub.parseRepo(repoInput);
  const res = await git(['ls-remote', '--heads', '--', r.url]);
  if (res.status !== 0) throw httpErr(502, `GitHub refused ${r.owner}/${r.repo}: it does not exist, or it is private and this computer's git is not signed in to an account with access.`);
  return { repo: `${r.owner}/${r.repo}`, url: `https://github.com/${r.owner}/${r.repo}`, branches: res.out.split('\n').map((l) => l.split('refs/heads/')[1]).filter(Boolean).slice(0, 200) };
}
export const rateInfo = () => rate;
void inside;

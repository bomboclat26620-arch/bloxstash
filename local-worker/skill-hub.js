// Skill hub: install ANY number of Claude Code skills from GitHub into the project's .claude/skills (no limit).
// GitHub access = the same git CLI the skill manager already uses (public repos; private repos through this PC's own
// git credentials, e.g. Git Credential Manager). No new login, no token stored by BloxStash. git never prompts here
// (GIT_TERMINAL_PROMPT=0) and only fixed arguments are passed (no shell).
// Imported repository content is treated as untrusted data: it is only read and copied; nothing from it is executed.
// A skill counts as installed and discoverable only when its folder holds a SKILL.md whose front matter passes Claude
// Code's rules (name: lowercase letters, digits, hyphens, max 64; description present, max 1024 characters).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { ROOT, readJSON, writeJSON, now, httpErr, str } from './projects.js';
import { unpackBundle, safePath, NAME_RE } from './package-core.js';

const SKILLS = path.join(ROOT, '.claude', 'skills');
const DISABLED = path.join(ROOT, '.claude', 'skills-disabled');
const BACKUP = path.join(ROOT, '.claude', 'skills-backup');
const REPOS = path.join(ROOT, '.cache', 'skill-repos');
const REG = path.join(ROOT, 'video-engine', 'skills-registry.json');
export const MANDATORY = ['roblox-reels', 'roblox-in-this-town', 'captions'];
const LIMITS = { files: 400, bytes: 50 * 1024 * 1024, depth: 8 };
try { fs.mkdirSync(REPOS, { recursive: true }); } catch { /* read-only disk (the website on Vercel): repositories are only used on the PC */ }

const reg = () => readJSON(REG, { skills: {} });
const saveReg = (r) => writeJSON(REG, r);
const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '' };
// async: the worker keeps answering (health checks, other pages) while git talks to GitHub
const git = (cwd, args, timeout = 240000) => new Promise((resolve) => {
  const c = spawn('git', cwd ? ['-C', cwd, ...args] : args, { windowsHide: true, env: gitEnv });
  let stdout = '', stderr = '';
  const t = setTimeout(() => { c.kill(); stderr += ' (timed out)'; }, timeout);
  c.stdout.on('data', (d) => { stdout += d; }); c.stderr.on('data', (d) => { stderr += d; });
  c.on('error', (e) => { clearTimeout(t); resolve({ status: -1, stdout, stderr: `git could not start: ${e.message}` }); });
  c.on('close', (status) => { clearTimeout(t); resolve({ status, stdout, stderr }); });
});

/** front matter of a SKILL.md (YAML subset: key: value, quoted values, folded > / | blocks) */
export function frontMatter(text) {
  const t = String(text).replace(/\r/g, '');
  const m = /^---\n([\s\S]*?)\n---/.exec(t);
  if (!m) return null;
  const o = {}, lines = m[1].split('\n');
  for (let i = 0; i < lines.length; i++) {
    const k = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(lines[i]);
    if (!k) continue;
    let v = k[2].trim();
    if (v === '>' || v === '|' || v === '>-' || v === '|-') { const buf = []; while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) buf.push(lines[++i].trim()); v = buf.join(v.startsWith('>') ? ' ' : '\n'); }
    o[k[1]] = v.replace(/^(['"])(.*)\1$/, '$2');
  }
  return o;
}
/** Claude Code's discovery rules applied to one skill folder; returns problems (empty = valid) */
export function validateDir(dir) {
  const problems = [], f = path.join(dir, 'SKILL.md');
  if (!fs.existsSync(f)) return { ok: false, problems: ['no SKILL.md'], fm: null, files: 0, bytes: 0 };
  const fm = frontMatter(fs.readFileSync(f, 'utf8'));
  if (!fm) problems.push('SKILL.md has no front matter (--- name / description ---)');
  else {
    if (!fm.name) problems.push('front matter has no "name"');
    else if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(fm.name)) problems.push(`name "${fm.name}" must be lowercase letters, digits and hyphens (max 64)`);
    if (!fm.description) problems.push('front matter has no "description"');
    else if (fm.description.length > 1024) problems.push('description longer than 1024 characters');
  }
  let files = 0, bytes = 0, bad = null;
  const walk = (d, depth) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git') continue;
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) { bad = `symbolic link ${path.relative(dir, p)} (not allowed)`; continue; }
      if (e.isDirectory()) { if (depth >= LIMITS.depth) { bad = 'folder nesting too deep'; continue; } walk(p, depth + 1); }
      else { files++; bytes += fs.statSync(p).size; }
    }
  };
  walk(dir, 0);
  if (bad) problems.push(bad);
  if (files > LIMITS.files) problems.push(`${files} files (limit ${LIMITS.files})`);
  if (bytes > LIMITS.bytes) problems.push(`${(bytes / 1048576).toFixed(1)} MB (limit 50 MB)`);
  return { ok: !problems.length, problems, fm, files, bytes };
}

// ------------------------------------------------------------------ repositories
export function parseRepo(input, branch0) {
  const s = String(input || '').trim().replace(/\.git$/, '').replace(/\/+$/, '');
  let m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)(?:\/tree\/([\w./-]+))?$/.exec(s) || /^([\w.-]+)\/([\w.-]+)$/.exec(s);
  if (!m) throw httpErr(400, 'Use a GitHub repository URL like https://github.com/owner/repo (or owner/repo).');
  const [, owner, repo] = m;
  // .../tree/<branch>/<sub/folder>: the first segment is the branch, the rest a folder to look in
  const [treeBranch, ...subParts] = String(m[3] || '').split('/');
  const branch = str(branch0 || treeBranch || '', 100);
  const sub = subParts.join('/');
  if ((branch && !/^[\w./-]{1,100}$/.test(branch)) || branch.includes('..') || sub.includes('..')) throw httpErr(400, 'Bad branch or folder name');
  if (owner.startsWith('.') || repo.startsWith('.')) throw httpErr(400, 'Bad repository name');
  return { owner, repo, branch, sub, url: `https://github.com/${owner}/${repo}.git`, key: `${owner}__${repo}__${(branch || 'default').replace(/[^\w-]/g, '_')}` };
}
/** only the skill folders are downloaded: partial clone (no file contents), list the tree, sparse-checkout the folders
 *  that hold a SKILL.md. Large media elsewhere in the repository is never fetched. */
const fetching = new Map();
async function fetchRepo(r) {
  if (fetching.has(r.key)) return fetching.get(r.key);
  const job = (async () => {
    const d = path.join(REPOS, r.key);
    if (fs.existsSync(path.join(d, '.git'))) {
      const f = await git(d, ['fetch', '--depth', '1', '--filter=blob:none', 'origin', ...(r.branch ? [r.branch] : [])]);
      if (f.status !== 0) throw httpErr(502, gitError(f.stderr, r));
      await git(d, ['reset', '--soft', 'FETCH_HEAD']);
    } else {
      fs.rmSync(d, { recursive: true, force: true });
      const c = await git(null, ['clone', '--depth', '1', '--filter=blob:none', '--no-checkout', ...(r.branch ? ['--branch', r.branch] : []), '--', r.url, d]);
      if (c.status !== 0) { fs.rmSync(d, { recursive: true, force: true }); throw httpErr(502, gitError(c.stderr, r)); }
    }
    const tree = await git(d, ['ls-tree', '-r', '--name-only', 'HEAD']);
    const dirs = [...new Set(String(tree.stdout).split(/\r?\n/).filter((p) => /(^|\/)SKILL\.md$/.test(p)).map((p) => p.replace(/\/?SKILL\.md$/, '') || '.'))].slice(0, 300);
    const patterns = dirs.length ? dirs.map((x) => (x === '.' ? '/*' : `/${x}/`)) : ['/SKILL.md'];
    await git(d, ['sparse-checkout', 'init', '--no-cone']);
    await git(d, ['sparse-checkout', 'set', '--no-cone', ...patterns]);
    const co = await git(d, ['checkout', '--force', 'HEAD']);
    if (co.status !== 0) throw httpErr(502, `git checkout failed: ${co.stderr.trim().split(/\r?\n/).pop()?.slice(0, 200)}`);
    return { dir: d, commit: String((await git(d, ['rev-parse', 'HEAD'])).stdout).trim(), branch: String((await git(d, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout).trim() || r.branch || 'default' };
  })();
  fetching.set(r.key, job);
  try { return await job; } finally { fetching.delete(r.key); }
}
function gitError(stderr, r) {
  const e = String(stderr || '');
  if (/could not read Username|Authentication failed|terminal prompts disabled|not found/i.test(e)) return `GitHub refused ${r.owner}/${r.repo}${r.branch ? ` (${r.branch})` : ''}: it does not exist, the branch is wrong, or it is private. For a private repository, sign in to GitHub once in a terminal (git / Git Credential Manager), then retry.`;
  return `git could not fetch ${r.owner}/${r.repo}: ${e.trim().split('\n').pop()?.slice(0, 200)}`;
}
/** every folder in the repository that holds a SKILL.md (any layout: .claude/skills/*, skills/*, root, plugins/...) */
export async function discover(repoInput, branch) {
  const r = parseRepo(repoInput, branch);
  const got = await fetchRepo(r);
  const found = [];
  const walk = (d, depth) => {
    if (depth > 6) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name === '.git' || e.name === 'node_modules') continue;
      const p = path.join(d, e.name);
      if (fs.existsSync(path.join(p, 'SKILL.md'))) found.push(p);
      walk(p, depth + 1);
    }
  };
  if (fs.existsSync(path.join(got.dir, 'SKILL.md'))) found.push(got.dir);
  walk(got.dir, 0);
  if (r.sub) { // a URL with a folder: only the skills inside it
    const subDir = path.resolve(got.dir, r.sub);
    if (!subDir.startsWith(got.dir)) throw httpErr(400, 'Bad folder');
    const keep = found.filter((p) => p === subDir || p.startsWith(subDir + path.sep));
    found.length = 0; found.push(...keep);
  }
  const installed = list().skills;
  const skills = found.map((p) => {
    const v = validateDir(p), rel = path.relative(got.dir, p).replace(/\\/g, '/') || '.';
    const name = v.fm?.name || path.basename(p);
    const have = installed.find((s) => s.name === name);
    const rs = reg().skills[name]?.source; // only a skill the hub installed from this exact folder is an update
    const sameSource = !!rs && rs.repo === `${r.owner}/${r.repo}` && rs.path === rel;
    return { path: rel, name, description: v.fm?.description || '', version: v.fm?.version || null, valid: v.ok, problems: v.problems, files: v.files, bytes: v.bytes, conflict: have && !sameSource ? { with: have.name, source: have.source ? `${have.source.repo}/${have.source.path}` : 'local or original skill', mandatory: MANDATORY.includes(name) } : null, update: !!sameSource };
  });
  return { repo: `${r.owner}/${r.repo}`, branch: got.branch, commit: got.commit, url: `https://github.com/${r.owner}/${r.repo}`, skills, note: skills.length ? null : 'No SKILL.md found in this repository: it contains no Claude Code skills.' };
}

// ------------------------------------------------------------------ install / update / remove
const copyDir = (src, dst) => {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.name === '.git' || e.isSymbolicLink()) continue;
    const a = path.join(src, e.name), b = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(a, b); else fs.copyFileSync(a, b);
  }
};
const hashDir = (d) => { const h = crypto.createHash('sha256'); const walk = (x) => { for (const e of fs.readdirSync(x, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) { const p = path.join(x, e.name); if (e.isDirectory()) walk(p); else { h.update(path.relative(d, p)); h.update(fs.readFileSync(p)); } } }; if (fs.existsSync(d)) walk(d); return h.digest('hex').slice(0, 16); };
const backup = (name, why) => { const src = path.join(SKILLS, name); if (!fs.existsSync(src)) return null; const dst = path.join(BACKUP, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}-${why}`); fs.mkdirSync(BACKUP, { recursive: true }); fs.renameSync(src, dst); return path.relative(ROOT, dst); };

/** install selected skills; conflicts are never overwritten silently: choice per skill = 'rename' | 'replace' (with backup) | skip */
export async function installFrom(repoInput, branch, picks = [], choices = {}) {
  const r = parseRepo(repoInput, branch);
  const got = await fetchRepo(r);
  const R = reg(), out = [];
  for (const rel0 of picks) {
    const rel = String(rel0 || '.').replace(/\\/g, '/');
    if (rel.includes('..') || path.isAbsolute(rel)) { out.push({ path: rel, ok: false, error: 'bad path' }); continue; }
    const src = path.resolve(got.dir, rel);
    if (!src.startsWith(got.dir)) { out.push({ path: rel, ok: false, error: 'bad path' }); continue; }
    const v = validateDir(src);
    if (!v.ok) { out.push({ path: rel, ok: false, error: `not installed: ${v.problems.join('; ')}` }); continue; }
    let name = v.fm.name;
    const existing = fs.existsSync(path.join(SKILLS, name)) || fs.existsSync(path.join(DISABLED, name));
    const same = R.skills[name]?.source?.repo === `${r.owner}/${r.repo}` && R.skills[name]?.source?.path === rel;
    let backedUp = null;
    if (existing && !same) {
      const c = choices[rel];
      if (MANDATORY.includes(name) && c !== 'rename') { out.push({ path: rel, ok: false, conflict: true, error: `"${name}" is a mandatory BlockViral skill and is never replaced by an import. Install it under another name (rename).` }); continue; }
      if (c === 'rename') { name = `${name}-${r.owner.toLowerCase().replace(/[^a-z0-9-]/g, '')}`.slice(0, 64); if (fs.existsSync(path.join(SKILLS, name))) { out.push({ path: rel, ok: false, conflict: true, error: `"${name}" also exists already` }); continue; } }
      else if (c === 'replace') backedUp = backup(name, 'replaced');
      else { out.push({ path: rel, ok: false, conflict: true, error: `A skill named "${name}" is already installed from ${R.skills[name]?.source ? R.skills[name].source.repo : 'another source'}. Choose rename or replace.` }); continue; }
    } else if (existing && same) {
      // update of the same skill: keep local edits as a backup when the folder differs from what was installed
      if (R.skills[name]?.hash && hashDir(path.join(SKILLS, name)) !== R.skills[name].hash) backedUp = backup(name, 'local-edits');
      else fs.rmSync(path.join(SKILLS, name), { recursive: true, force: true });
    }
    const dst = path.join(SKILLS, name);
    copyDir(src, dst);
    if (name !== v.fm.name) { // renamed: the front matter name must match what Claude Code discovers
      const f = path.join(dst, 'SKILL.md');
      fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^(---[\s\S]*?\n)name:\s*.*$/m, `$1name: ${name}`));
    }
    const check = validateDir(dst);
    R.skills[name] = { name, originalName: v.fm.name, source: { repo: `${r.owner}/${r.repo}`, branch: r.branch, resolvedBranch: got.branch, path: rel, commit: got.commit, url: `https://github.com/${r.owner}/${r.repo}/tree/${got.commit}/${rel === '.' ? '' : rel}` }, version: v.fm.version || got.commit.slice(0, 7), installedAt: R.skills[name]?.installedAt || now(), updatedAt: now(), hash: hashDir(dst), valid: check.ok };
    out.push({ path: rel, ok: check.ok, name, backedUp, renamed: name !== v.fm.name ? v.fm.name : null, updated: same });
  }
  saveReg(R);
  return { results: out, ...list() };
}
export async function updateSkill(name) {
  const s = reg().skills[name];
  if (s?.packageId) throw httpErr(409, `${name} was installed from the website: update it on the website's Skills page.`);
  if (!s?.source) throw httpErr(409, `${name} was not installed from a GitHub repository by the skill hub, so it has no source to update from.`);
  return installFrom(s.source.repo, s.source.branch || '', [s.source.path], {});
}
export async function checkUpdates() {
  const R = reg(), out = [];
  const byRepo = {};
  for (const s of Object.values(R.skills)) if (s.source && !s.packageId) (byRepo[`${s.source.repo}@${s.source.branch}`] ||= []).push(s);
  for (const [k, list0] of Object.entries(byRepo)) {
    const [repo, branch] = k.split('@');
    const r = await git(null, ['ls-remote', `https://github.com/${repo}.git`, branch && branch !== 'HEAD' ? `refs/heads/${branch}` : 'HEAD']);
    const latest = (r.stdout || '').split(/\s/)[0] || null;
    for (const s of list0) { s.latest = latest; s.checkedAt = now(); out.push({ name: s.name, current: s.source.commit.slice(0, 7), latest: latest?.slice(0, 7) || null, update: !!latest && latest !== s.source.commit, error: r.status !== 0 ? 'repository not reachable' : null }); }
  }
  saveReg(R);
  return { checked: out };
}
export function setDisabled(name, off) {
  if (MANDATORY.includes(name)) throw httpErr(409, `${name} is a mandatory BlockViral production skill and stays enabled.`);
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw httpErr(400, 'bad skill name');
  const from = path.join(off ? SKILLS : DISABLED, name), to = path.join(off ? DISABLED : SKILLS, name);
  if (!fs.existsSync(from)) throw httpErr(404, `${name} is not ${off ? 'enabled' : 'disabled'}`);
  if (fs.existsSync(to)) throw httpErr(409, `${to} already exists`);
  fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(from, to);
  return list();
}
export function uninstall(name) {
  if (MANDATORY.includes(name)) throw httpErr(409, `${name} is a mandatory BlockViral production skill and cannot be uninstalled.`);
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw httpErr(400, 'bad skill name');
  let moved = backup(name, 'uninstalled');
  if (!moved && fs.existsSync(path.join(DISABLED, name))) { fs.mkdirSync(BACKUP, { recursive: true }); const dst = path.join(BACKUP, `${name}-${Date.now()}-uninstalled`); fs.renameSync(path.join(DISABLED, name), dst); moved = path.relative(ROOT, dst); }
  if (!moved) throw httpErr(404, 'not installed');
  const R = reg(); delete R.skills[name]; saveReg(R);
  return { ...list(), movedTo: moved };
}

/** every skill folder on disk, validated; the count is of valid, enabled skills Claude Code can discover */
export function list() {
  const R = reg(), out = [];
  for (const [base, enabled] of [[SKILLS, true], [DISABLED, false]]) {
    if (!fs.existsSync(base)) continue;
    for (const e of fs.readdirSync(base, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const dir = path.join(base, e.name), v = validateDir(dir), r = R.skills[e.name] || null;
      out.push({ name: e.name, title: v.fm?.name || e.name, description: v.fm?.description || '', version: v.fm?.version || r?.version || null, enabled, mandatory: MANDATORY.includes(e.name), valid: v.ok, problems: v.problems,
        nameMatches: !v.fm?.name || v.fm.name === e.name, discoverable: enabled && v.ok, files: v.files, source: r?.source || (MANDATORY.includes(e.name) ? { repo: 'playlikemen/roblox-reels-skill', path: `skills/${e.name}`, url: 'https://github.com/playlikemen/roblox-reels-skill' } : null),
        installedAt: r?.installedAt || null, updatedAt: r?.updatedAt || null, latest: r?.latest || null, updateAvailable: !!(r?.latest && r.source?.commit && r.latest !== r.source.commit), modified: !!(r?.hash && enabled && hashDir(dir) !== r.hash), path: path.relative(ROOT, dir).replace(/\\/g, '/') });
    }
  }
  out.sort((a, b) => (b.mandatory - a.mandatory) || a.name.localeCompare(b.name));
  return { skills: out, count: { installed: out.length, enabled: out.filter((s) => s.enabled).length, discoverable: out.filter((s) => s.discoverable).length, invalid: out.filter((s) => !s.valid).length }, folder: '.claude/skills' };
}

// ------------------------------------------------------------------ packages sent from the website
const STAGING = path.join(ROOT, '.claude', 'skills-staging');
const folderOf = (name) => [path.join(SKILLS, name), path.join(DISABLED, name)].find((d) => fs.existsSync(d)) || null;
/**
 * One request from the website for one package: install (also update and reinstall), enable, disable or uninstall.
 * An install is written to a staging folder and validated first; the old version is moved aside only when every new
 * skill is valid, and is put back if anything fails. Nothing from a package is ever run.
 */
export function applyPackage({ op, id, bundle, source, enabled = true }) {
  if (!/^[\w-]{36}$/.test(String(id || ''))) throw httpErr(400, 'bad package id');
  const R = reg(), mine = Object.values(R.skills).filter((s) => s.packageId === id).map((s) => s.name);
  if (op === 'enable' || op === 'disable') {
    for (const name of mine) if (fs.existsSync(path.join(op === 'disable' ? SKILLS : DISABLED, name))) setDisabled(name, op === 'disable');
    return { ok: true, skills: mine };
  }
  if (op === 'uninstall') {
    for (const name of mine) if (folderOf(name)) uninstall(name);
    return { ok: true, skills: mine };
  }
  if (op !== 'install') throw httpErr(400, 'unknown package request');
  const { skills } = unpackBundle(bundle);
  const staging = path.join(STAGING, id);
  fs.rmSync(staging, { recursive: true, force: true });
  try {
    for (const s of skills) {
      if (!NAME_RE.test(s.name) || MANDATORY.includes(s.name)) throw httpErr(409, `"${s.name}" cannot be installed (required or invalid name).`);
      if (folderOf(s.name) && R.skills[s.name]?.packageId !== id) throw httpErr(409, `This PC already has a skill called "${s.name}". It was not replaced.`);
      for (const [rel, data] of Object.entries(s.files)) {
        const f = path.join(staging, s.name, safePath(rel));
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, Buffer.from(data, 'base64'));
      }
      const v = validateDir(path.join(staging, s.name));
      if (!v.ok || v.fm.name !== s.name) throw httpErr(400, `${s.name} is not a valid skill: ${v.problems.join('; ') || 'name does not match'}`);
    }
    const moved = [], placed = [];
    try {
      for (const name of [...new Set([...mine, ...skills.map((s) => s.name)])]) {
        const old = folderOf(name);
        if (!old) continue;
        fs.mkdirSync(BACKUP, { recursive: true });
        const to = path.join(BACKUP, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}-package`);
        fs.renameSync(old, to); moved.push([to, old]);
      }
      for (const s of skills) {
        const dst = path.join(enabled ? SKILLS : DISABLED, s.name);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.renameSync(path.join(staging, s.name), dst); placed.push(dst);
      }
    } catch (e) {
      for (const d of placed) fs.rmSync(d, { recursive: true, force: true });
      for (const [from, to] of moved) fs.renameSync(from, to);
      throw e;
    }
    for (const name of mine) delete R.skills[name];
    for (const s of skills) {
      R.skills[s.name] = { name: s.name, originalName: s.name, packageId: id, installedAt: now(), updatedAt: now(), hash: enabled ? hashDir(path.join(SKILLS, s.name)) : null,
        source: { repo: source?.repo || source?.file || 'uploaded', commit: source?.commit || null, url: source?.url || null, branch: source?.ref || '', path: source?.sub || '.' } };
    }
    saveReg(R);
    return { ok: true, skills: skills.map((s) => s.name) };
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}

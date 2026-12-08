// Skill manager: reads the real installed skill folders in .claude/skills and the source clone in
// .cache/roblox-reels-source. Install/update copy with local-worker/install-skills.mjs (backs up modified folders).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, readJSON, writeJSON, now, httpErr } from './projects.js';
import { installSkills, ALLOWED } from './install-skills.mjs';

const SKILLS = path.join(ROOT, '.claude', 'skills');
const SRC = path.join(ROOT, '.cache', 'roblox-reels-source');
const STATE = path.join(ROOT, 'video-engine', 'skills-state.json');
const REPO = 'https://github.com/playlikemen/roblox-reels-skill';
const INFO = {
  'roblox-reels': { title: 'Roblox Reels', description: 'Main 3D Roblox storytelling video production engine (three.js in Remotion, Kokoro voice, word timing, captions, QA).', primary: true },
  'roblox-in-this-town': { title: 'Roblox In This Town', description: 'Storytelling rules, directing, character consistency, camera guidance and world planning.' },
  captions: { title: 'Captions', description: 'Word-synchronized vertical video caption generation with Shorts safe-zone checks.' },
};

const front = (file) => {
  try {
    const t = fs.readFileSync(file, 'utf8').replace(/\r/g, '');
    const m = t.match(/^---\n([\s\S]*?)\n---/);
    const o = {};
    if (m) for (const line of m[1].split('\n')) { const k = line.match(/^(\w+):\s*(.*)$/); if (k) o[k[1]] = k[2]; }
    return o;
  } catch { return {}; }
};
const listFiles = (d, base = d) => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? listFiles(path.join(d, e.name), base) : [path.relative(base, path.join(d, e.name)).replace(/\\/g, '/')]) : [];
const git = (...a) => { const r = spawnSync('git', ['-C', SRC, ...a], { encoding: 'utf8', timeout: 120000, windowsHide: true }); return r.status === 0 ? r.stdout.trim() : null; };

export function skills() {
  const state = readJSON(STATE, { enabled: { 'roblox-reels': true, 'roblox-in-this-town': true, captions: true } });
  const src = readJSON(path.join(SKILLS, '.roblox-reels-source.json'), {});
  const srcCommit = fs.existsSync(path.join(SRC, '.git')) ? git('rev-parse', 'HEAD') : null;
  return ALLOWED.map((name) => {
    const dir = path.join(SKILLS, name);
    const installed = fs.existsSync(path.join(dir, 'SKILL.md'));
    const fm = installed ? front(path.join(dir, 'SKILL.md')) : {};
    const files = listFiles(dir);
    const srcFiles = listFiles(path.join(SRC, 'skills', name));
    const modified = installed && srcFiles.length ? srcFiles.some((f) => !fs.existsSync(path.join(dir, f)) || !fs.readFileSync(path.join(dir, f)).equals(fs.readFileSync(path.join(SRC, 'skills', name, f)))) : false;
    const lic = fs.existsSync(path.join(dir, 'LICENSE')) ? fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8').split('\n').slice(0, 3).join(' ').trim() : 'MIT (repository LICENSE)';
    return {
      name, ...INFO[name], installed, enabled: installed && state.enabled[name] !== false, path: dir, files: files.length,
      skillName: fm.name || null, description_skill: fm.description || null,
      version: src.commit ? src.commit.slice(0, 7) : null, installedAt: src.installedAt || null,
      sourceCommit: srcCommit ? srcCommit.slice(0, 7) : null, latest: state.latest || null, checkedAt: state.checkedAt || null,
      status: !installed ? 'Not Installed' : (state.latest && src.commit && state.latest.commit !== src.commit) ? 'Needs Update' : modified ? 'Modified locally' : 'Installed',
      repository: REPO, license: lic, thirdParty: name === 'roblox-in-this-town' ? 'https://github.com/laSenu/roblox-in-this-town (MIT, the roblox-in-this-town contributors)' : name === 'captions' ? 'https://github.com/fahniazz/claude-shorts-skills (MIT, (c) 2026 Fahni)' : 'playlikemen (MIT); scripts/short_qa.py from claude-animated-shorts (MIT, Mr omi)',
    };
  });
}

export function setEnabled(name, on) {
  if (!ALLOWED.includes(name)) throw httpErr(404, 'unknown skill');
  if (!on && ['roblox-reels', 'roblox-in-this-town', 'captions'].includes(name)) throw httpErr(409, `${name} is a mandatory production skill: every BloxStash video uses it, so it cannot be disabled.`);
  const state = readJSON(STATE, { enabled: {} });
  state.enabled = { ...state.enabled, [name]: !!on };
  writeJSON(STATE, state);
  return skills();
}

export function checkUpdate() {
  if (!fs.existsSync(path.join(SRC, '.git'))) {
    const r = spawnSync('git', ['clone', '--depth', '1', REPO, SRC], { encoding: 'utf8', timeout: 180000, windowsHide: true });
    if (r.status !== 0) throw httpErr(502, 'git clone failed: ' + (r.stderr || '').slice(-200));
  } else if (git('fetch', '--depth', '1', 'origin') === null) throw httpErr(502, 'git fetch failed');
  const latest = git('rev-parse', 'FETCH_HEAD') || git('rev-parse', 'HEAD');
  const state = readJSON(STATE, { enabled: {} });
  state.latest = { commit: latest, date: git('log', '-1', '--format=%ad', latest) };
  state.checkedAt = now();
  writeJSON(STATE, state);
  return state.latest;
}

export function install(names = ALLOWED, update = false) {
  if (update) {
    checkUpdate();
    if (git('merge', '--ff-only', 'FETCH_HEAD') === null) git('reset', '--hard', 'FETCH_HEAD');
  }
  return installSkills(names);
}

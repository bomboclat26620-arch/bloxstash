// Windows-safe equivalent of the repository's install.sh (reviewed): copy selected skills from the local clone in
// .cache/roblox-reels-source into .claude/skills. Unlike install.sh it never deletes a skill folder that differs from
// the source: such a folder is moved to .claude/skills-backup/<name>-<time>/ first. Unrelated skills are untouched.
//   node local-worker/install-skills.mjs roblox-reels roblox-in-this-town captions
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, '.cache', 'roblox-reels-source');
const DEST = path.join(ROOT, '.claude', 'skills');
const BACKUP = path.join(ROOT, '.claude', 'skills-backup');
export const ALLOWED = ['roblox-reels', 'roblox-in-this-town', 'captions'];

const files = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
  const p = path.join(dir, d.name);
  return d.isDirectory() ? files(p, base) : [path.relative(base, p)];
});
const same = (a, b) => {
  if (!fs.existsSync(b)) return true;
  const fa = files(a).sort();
  const fb = files(b).sort();
  if (fa.join('\n') !== fb.join('\n')) return false;
  return fa.every((f) => fs.readFileSync(path.join(a, f)).equals(fs.readFileSync(path.join(b, f))));
};

export function installSkills(names) {
  if (!fs.existsSync(path.join(SRC, '.git'))) throw new Error('Source clone missing: git clone --depth 1 https://github.com/playlikemen/roblox-reels-skill .cache/roblox-reels-source');
  const commit = execFileSync('git', ['-C', SRC, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  fs.mkdirSync(DEST, { recursive: true });
  const out = [];
  for (const name of names) {
    if (!ALLOWED.includes(name)) throw new Error(`Not an allowed skill: ${name}`);
    const from = path.join(SRC, 'skills', name);
    if (!fs.existsSync(path.join(from, 'SKILL.md'))) throw new Error(`unknown skill: ${name}`);
    const to = path.join(DEST, name);
    let backup = null;
    if (fs.existsSync(to) && !same(from, to)) {
      backup = path.join(BACKUP, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
      fs.mkdirSync(BACKUP, { recursive: true });
      fs.renameSync(to, backup);
    } else if (fs.existsSync(to)) fs.rmSync(to, { recursive: true, force: true });
    fs.cpSync(from, to, { recursive: true });
    out.push({ name, path: to, commit, backup, files: files(to).length });
  }
  fs.writeFileSync(path.join(DEST, '.roblox-reels-source.json'), JSON.stringify({ repo: 'https://github.com/playlikemen/roblox-reels-skill', commit, installedAt: new Date().toISOString(), skills: names }, null, 1));
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const names = process.argv.slice(2);
  console.log(JSON.stringify(installSkills(names.length ? names : ALLOWED), null, 1));
}

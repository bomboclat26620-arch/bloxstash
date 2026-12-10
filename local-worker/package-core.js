// Skill / plugin packages: reading an uploaded ZIP, folder or GitHub archive, finding what is in it and packing the parts
// the user picked. Pure (no disk, no network), so the website and the render PC treat a package the same way.
// Everything read here is untrusted data: it is parsed and copied, never executed.
//
// Supported: Claude Code skills (a folder with SKILL.md) and Claude Code plugins (.claude-plugin/plugin.json), of which
// BloxStash loads the skills. A plugin's commands, agents, hooks and MCP servers, and any other kind of code package,
// are reported as not supported: BloxStash has no sandbox that could run third-party code safely.
import zlib from 'node:zlib';
import crypto from 'node:crypto';

export const LIMITS = { files: 400, bytes: 50 * 1024 * 1024, archiveFiles: 20000, depth: 10, path: 240 };
export const REQUIRED_SKILLS = ['roblox-reels', 'roblox-in-this-town', 'captions'];
export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const fail = (message) => Object.assign(new Error(message), { code: 400 });

/** a path that tries to leave the package folder rejects the whole archive */
function archivePath(p) {
  const s = String(p).replace(/\\/g, '/');
  if (!s || s.includes('\0') || s.startsWith('/') || /^[a-zA-Z]:/.test(s) || s.split('/').includes('..')) throw fail(`Unsafe file path in the package: ${String(p).slice(0, 80)}`);
  return s.split('/').filter((x) => x !== '' && x !== '.').join('/');
}
/** why a file cannot be written on every computer, or null (such a file only matters if a picked package contains it) */
function unusable(s) {
  const parts = s.split('/');
  if (s.length > LIMITS.path || parts.some((x) => /[<>:"|?*\x00-\x1f]/.test(x) || /[ .]$/.test(x) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(x))) return `file name not allowed: ${s.slice(0, 80)}`;
  if (parts.length > LIMITS.depth) return `folders nested too deep: ${s.slice(0, 80)}`;
  return null;
}
/** one path inside a package that is about to be written; throws for anything unsafe or unusable */
export function safePath(p) {
  const s = archivePath(p), why = unusable(s);
  if (why) throw fail(`Unsafe file path in the package: ${why}`);
  return s;
}

/** a source = { comment, files: [{ path, size, link, read() }] } */
export function readZip(buf) {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw fail('This is not a ZIP file (or it is damaged).');
  const count = buf.readUInt16LE(end + 10), cdSize = buf.readUInt32LE(end + 12), cdAt = buf.readUInt32LE(end + 16);
  if (count === 0xffff || cdAt === 0xffffffff) throw fail('ZIP64 archives are not supported (the package is too large).');
  if (count > LIMITS.archiveFiles) throw fail(`The archive holds ${count} entries (limit ${LIMITS.archiveFiles}).`);
  if (cdAt + cdSize > buf.length) throw fail('The ZIP file is damaged (bad directory).');
  const comment = buf.subarray(end + 22, end + 22 + buf.readUInt16LE(end + 20)).toString('utf8').trim();
  const files = [];
  let p = cdAt;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw fail('The ZIP file is damaged (bad entry).');
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const mode = buf.readUInt32LE(p + 38) >>> 16, at = buf.readUInt32LE(p + 42);
    const raw = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;
    if (raw.endsWith('/') || raw.endsWith('\\')) continue;
    const name = archivePath(raw);
    files.push({
      path: name, size, link: (mode & 0xf000) === 0xa000, bad: unusable(name.split('/').slice(1).join('/') || name),
      read() {
        if (flags & 1) throw fail(`${name} is encrypted: remove the password and try again.`);
        if (at + 30 > buf.length || buf.readUInt32LE(at) !== 0x04034b50) throw fail('The ZIP file is damaged (bad file header).');
        const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
        const data = buf.subarray(start, start + csize);
        if (method === 0) return Buffer.from(data);
        if (method !== 8) throw fail(`${name} uses an unsupported compression method.`);
        // never inflate more than the archive declared (zip bombs lie about this)
        try { return zlib.inflateRawSync(data, { maxOutputLength: Math.max(1, Math.min(size, LIMITS.bytes)) }); }
        catch { throw fail(`${name} could not be unpacked (damaged, or larger than it says).`); }
      },
    });
  }
  return { comment, files: stripTopFolder(files) };
}

/** files picked in the browser (a folder upload): [{ path, data: base64 }] */
export function readFileList(list) {
  if (!Array.isArray(list) || !list.length) throw fail('No files were received.');
  if (list.length > LIMITS.files) throw fail(`${list.length} files (limit ${LIMITS.files}). Upload one skill or plugin folder, not a whole project.`);
  const files = list.map((f) => { const data = Buffer.from(String(f.data || ''), 'base64'); const name = archivePath(f.path); return { path: name, size: data.length, link: false, bad: unusable(name), read: () => data }; });
  return { comment: '', files: stripTopFolder(files) };
}
// "repo-main/..." and "my-skill/..." wrappers: the single top folder is not part of the package's own paths
function stripTopFolder(files) {
  const tops = new Set(files.map((f) => f.path.split('/')[0]));
  if (tops.size !== 1 || files.some((f) => !f.path.includes('/'))) return files;
  const top = [...tops][0];
  return files.map((f) => Object.assign(f, { path: f.path.slice(top.length + 1), top }));
}

export function parseGitHub(input) {
  const s = String(input || '').trim().replace(/\/+$/, '').replace(/\.git$/, '');
  const m = /^(?:https?:\/\/)?github\.com\/([\w.-]+)\/([\w.-]+)(?:\/(tree|releases|commit)(?:\/([\w./-]+))?)?$/i.exec(s) || /^([\w.-]+)\/([\w.-]+)$/.exec(s);
  if (!m) throw fail('Use a GitHub link like https://github.com/owner/repository (or owner/repository).');
  const [, owner, repoRaw, kind, rest] = m, repo = repoRaw.replace(/\.git$/, '');
  if (owner.startsWith('.') || repo.startsWith('.')) throw fail('Bad repository name.');
  let ref = '', sub = '';
  if (kind === 'tree' && rest) { const parts = rest.split('/'); ref = parts.shift(); sub = parts.join('/'); }
  if (kind === 'commit' && rest) ref = rest;
  if (kind === 'releases' && rest?.startsWith('tag/')) ref = rest.slice(4);
  if (ref.includes('..') || sub.includes('..')) throw fail('Bad branch or folder name.');
  return { owner, repo, ref, sub };
}

export function frontMatter(text) {
  const m = /^---\n([\s\S]*?)\n---/.exec(String(text).replace(/\r/g, '').replace(/^﻿/, ''));
  if (!m) return null;
  const o = {}, lines = m[1].split('\n');
  for (let i = 0; i < lines.length; i++) {
    const k = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(lines[i]);
    if (!k) continue;
    let v = k[2].trim();
    if (/^[>|]-?$/.test(v) || v === '') { const buf = []; while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) buf.push(lines[++i].trim()); v = buf.join(v.startsWith('|') ? '\n' : ' '); }
    o[k[1]] = v.replace(/^(['"])([\s\S]*)\1$/, '$2');
  }
  return o;
}

const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const within = (p, dir) => !dir || p === dir || p.startsWith(`${dir}/`);
const rel = (p, dir) => (dir ? p.slice(dir.length + 1) : p);
const jsonOf = (f) => { try { return JSON.parse(f.read().toString('utf8')); } catch { return null; } };
const SCRIPT_RE = /\.(py|js|mjs|cjs|ts|sh|ps1|bat|cmd|exe|dll|so|rb|pl)$/i;

function licenseFor(files, dir) {
  const pick = (d) => files.find((f) => dirOf(f.path) === d && /^(licen[cs]e|copying)(\.[\w]+)?$/i.test(f.path.slice(d ? d.length + 1 : 0)));
  const f = pick(dir) || pick('');
  if (!f) return null;
  const head = f.read().toString('utf8').split('\n').map((x) => x.trim()).find(Boolean) || 'license file';
  return { name: head.slice(0, 80), file: f };
}
function dependencies(files, dir) {
  const out = [];
  for (const f of files.filter((x) => within(x.path, dir))) {
    const base = f.path.split('/').pop();
    if (base === 'requirements.txt') out.push(...f.read().toString('utf8').split('\n').map((x) => x.trim()).filter((x) => x && !x.startsWith('#')).slice(0, 30).map((x) => `python: ${x}`));
    if (base === 'package.json') out.push(...Object.keys(jsonOf(f)?.dependencies || {}).slice(0, 30).map((x) => `npm: ${x}`));
  }
  return [...new Set(out)];
}

/** one skill folder, with every rule it must pass before it can be installed */
function skillAt(files, dir, wrapper) {
  const mine = files.filter((f) => within(f.path, dir));
  const md = mine.find((f) => f.path === (dir ? `${dir}/SKILL.md` : 'SKILL.md'));
  const problems = [];
  const fm = md ? frontMatter(md.read().toString('utf8')) : null;
  if (!fm) problems.push('SKILL.md has no front matter (--- name / description ---)');
  const name = fm?.name || dir.split('/').pop() || wrapper || 'skill';
  if (fm && !fm.name) problems.push('front matter has no "name"');
  if (fm?.name && !NAME_RE.test(fm.name)) problems.push(`name "${fm.name}" must be lowercase letters, digits and hyphens (max 64)`);
  if (fm && !fm.description) problems.push('front matter has no "description"');
  if (fm?.description && fm.description.length > 1536) problems.push('description longer than 1536 characters');
  const bytes = mine.reduce((n, f) => n + f.size, 0);
  if (mine.some((f) => f.link)) problems.push('contains a symbolic link (not allowed)');
  const odd = mine.find((f) => f.bad); if (odd) problems.push(odd.bad);
  if (mine.length > LIMITS.files) problems.push(`${mine.length} files (limit ${LIMITS.files})`);
  if (bytes > LIMITS.bytes) problems.push(`${(bytes / 1048576).toFixed(1)} MB (limit ${LIMITS.bytes / 1048576} MB)`);
  if (REQUIRED_SKILLS.includes(name)) problems.push(`"${name}" is a required BloxStash skill and is never replaced by an import`);
  const scripts = mine.filter((f) => SCRIPT_RE.test(f.path)).map((f) => rel(f.path, dir));
  const permissions = ['Its instructions are given to the AI that writes your stories.'];
  if (fm?.['allowed-tools']) permissions.push(`Asks for tools: ${String(fm['allowed-tools']).slice(0, 200)} (BloxStash does not grant tools to imported skills).`);
  if (scripts.length) permissions.push(`Contains ${scripts.length} script file(s): stored, never run by BloxStash.`);
  const lic = licenseFor(files, dir);
  return { path: dir || '.', type: 'skill', name, description: (fm?.description || '').slice(0, 600), version: fm?.version || null, author: fm?.author || null, license: lic?.name || fm?.license || null,
    files: mine.map((f) => rel(f.path, dir)).slice(0, LIMITS.files), fileCount: mine.length, bytes, scripts, dependencies: dependencies(files, dir), permissions, valid: !problems.length, problems };
}

function pluginAt(files, dir, manifestFile) {
  const man = jsonOf(manifestFile), problems = [], notLoaded = [];
  if (!man) problems.push('.claude-plugin/plugin.json is not valid JSON');
  const name = man?.name || dir.split('/').pop() || 'plugin';
  if (man && !NAME_RE.test(String(man.name || ''))) problems.push('plugin.json needs a "name" of lowercase letters, digits and hyphens');
  const mine = files.filter((f) => within(f.path, dir));
  const skills = mine.filter((f) => /(^|\/)SKILL\.md$/.test(f.path)).map((f) => skillAt(files, dirOf(f.path)));
  const has = (sub) => mine.some((f) => rel(f.path, dir).startsWith(sub));
  if (has('commands/') || man?.commands) notLoaded.push('slash commands');
  if (has('agents/') || man?.agents) notLoaded.push('agents');
  if (has('hooks/') || man?.hooks) notLoaded.push('hooks (they would run code)');
  if (mine.some((f) => rel(f.path, dir) === '.mcp.json') || man?.mcpServers) notLoaded.push('MCP servers (they would run code)');
  if (!skills.length) problems.push(`this plugin has no skills, and BloxStash cannot run its ${notLoaded.join(', ') || 'contents'}`);
  for (const s of skills) if (!s.valid) problems.push(`skill ${s.name}: ${s.problems.join('; ')}`);
  const permissions = ['Its skills\' instructions are given to the AI that writes your stories.'];
  if (notLoaded.length) permissions.push(`Not loaded: ${notLoaded.join(', ')}.`);
  const lic = licenseFor(files, dir);
  return { path: dir || '.', type: 'plugin', name, description: String(man?.description || '').slice(0, 600), version: man?.version || null, author: typeof man?.author === 'string' ? man.author : man?.author?.name || null,
    license: lic?.name || man?.license || null, files: mine.map((f) => rel(f.path, dir)).slice(0, LIMITS.files), fileCount: mine.length, bytes: mine.reduce((n, f) => n + f.size, 0),
    skills: skills.map((s) => ({ name: s.name, description: s.description, valid: s.valid })), skillPaths: skills.map((s) => s.path), notLoaded, dependencies: dependencies(files, dir), permissions, valid: !problems.length, problems };
}

/** everything installable in a source (optionally only under `sub`), plus what is there but cannot be used */
export function detect(source, sub = '') {
  const only = sub ? archivePath(sub) : '';
  const files = source.files;
  if (only && !files.some((f) => within(f.path, only))) throw fail(`There is no folder "${only}" in this package.`);
  const manifests = files.filter((f) => /(^|\/)\.claude-plugin\/plugin\.json$/.test(f.path) && within(f.path, only));
  const pluginDirs = manifests.map((f) => dirOf(dirOf(f.path)));
  const plugins = manifests.slice(0, 50).map((f) => pluginAt(files, dirOf(dirOf(f.path)), f));
  const wrapper = files[0]?.top;
  const skills = files.filter((f) => /(^|\/)SKILL\.md$/.test(f.path) && within(f.path, only) && !pluginDirs.some((d) => within(f.path, d))).slice(0, 200).map((f) => skillAt(files, dirOf(f.path), wrapper));
  const unsupported = files.filter((f) => /(^|\/)package\.json$/.test(f.path) && within(f.path, only) && !/node_modules\//.test(f.path)
    && !pluginDirs.some((d) => within(f.path, d)) && !skills.some((s) => within(f.path, s.path === '.' ? '' : s.path))).slice(0, 10)
    .map((f) => ({ path: dirOf(f.path) || '.', name: jsonOf(f)?.name || dirOf(f.path) || 'package', why: 'a JavaScript package: BloxStash has no runtime that can run third-party code safely, so it cannot be installed' }));
  const note = skills.length || plugins.length ? null : `Nothing installable here: no SKILL.md and no Claude Code plugin (.claude-plugin/plugin.json).${unsupported.length ? ' It looks like a code package, which BloxStash cannot run.' : ''}`;
  return { skills, plugins, unsupported, note };
}

/** the picked item as data to store: { skills: [{ name, files: { relPath: base64 } }] } */
export function bundle(source, item) {
  const dirs = item.type === 'plugin' ? item.skillPaths : [item.path];
  let bytes = 0, count = 0;
  const skills = dirs.map((d) => {
    const dir = d === '.' ? '' : d, out = {};
    for (const f of source.files.filter((x) => within(x.path, dir))) {
      if (f.link) throw fail('Symbolic links are not allowed.');
      if (f.bad) throw fail(f.bad);
      const data = f.read(); bytes += data.length; count++;
      if (bytes > LIMITS.bytes || count > LIMITS.files) throw fail('The selected package is too large.');
      out[rel(f.path, dir)] = data.toString('base64');
    }
    const md = out['SKILL.md'] && frontMatter(Buffer.from(out['SKILL.md'], 'base64').toString('utf8'));
    if (!md?.name || !NAME_RE.test(md.name) || !md.description) throw fail(`The skill in ${d} has no usable SKILL.md.`);
    return { name: md.name, description: md.description.slice(0, 600), files: out };
  });
  return { skills };
}
/** the part the website needs (the instructions and other text): kept in the database, which is small */
const TEXT_RE = /\.(md|markdown|txt|json|ya?ml|csv)$/i;
export function lighten(b) {
  let total = 0;
  return { skills: b.skills.map((s) => {
    const files = {};
    for (const k of Object.keys(s.files).sort((x, y) => (y === 'SKILL.md') - (x === 'SKILL.md') || x.localeCompare(y))) {
      const size = s.files[k].length * 0.75;
      if (k !== 'SKILL.md' && (!TEXT_RE.test(k) || size > 512 * 1024 || total + size > 3 * 1024 * 1024)) continue;
      if (k === 'SKILL.md' && size > 1024 * 1024) throw fail(`The SKILL.md of ${s.name} is larger than 1 MB.`);
      files[k] = s.files[k]; total += size;
    }
    return { name: s.name, description: s.description, files };
  }) };
}
export const packBundle = (b) => zlib.gzipSync(Buffer.from(JSON.stringify(b))).toString('base64');
export const unpackBundle = (s) => JSON.parse(zlib.gunzipSync(Buffer.from(s, 'base64'), { maxOutputLength: LIMITS.bytes * 2 }).toString('utf8'));
export const bundleHash = (b) => crypto.createHash('sha256').update(JSON.stringify(b.skills.map((s) => [s.name, Object.keys(s.files).sort().map((k) => [k, s.files[k]])]))).digest('hex').slice(0, 16);

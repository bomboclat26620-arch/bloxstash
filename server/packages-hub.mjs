// Imported skills and plugins on the website: inspect a GitHub repository or an upload, install what was picked, keep it
// in the database (the website's disk is read-only), update with the previous version kept, and hand render-PC installs
// to the PC. A package is "ready" only after it was read back and loaded; on the PC only after the PC says so.
//
// Who may install where: personal and project = editors for themselves / projects they can write; the whole website =
// owner and admins; the render PC = the owner only (files land on the owner's computer).
// A private-repository token is the member's own, stored encrypted, sent only to GitHub and never returned.
import crypto from 'node:crypto';
import { readZip, readFileList, detect, bundle, packBundle, unpackBundle, bundleHash, lighten, parseGitHub, REQUIRED_SKILLS, LIMITS } from '../local-worker/package-core.js';
import { instructionPack } from '../local-worker/skill-pack.js';

export const PACKAGES_SCHEMA = `
CREATE TABLE IF NOT EXISTS packages (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, destination TEXT NOT NULL, project_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 1, state TEXT NOT NULL, pending_op TEXT, error TEXT, source TEXT NOT NULL, meta TEXT NOT NULL, bundle TEXT NOT NULL, previous TEXT,
  latest TEXT, installed_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS packages_dest ON packages(destination, user_id)`;

const err = (code, message) => Object.assign(new Error(message), { code });
const now = () => new Date().toISOString();
const ARCHIVE_LIMIT = 50 * 1024 * 1024;
export const UPLOAD_LIMIT = 50 * 1024 * 1024; // free storage's largest file; the browser sends it straight to storage
export const INLINE_LIMIT = 3 * 1024 * 1024; // what one web request itself can carry (Vercel's body limit)
const uploadKey = (u) => `pkg-uploads/${u.id}.zip`; // one waiting upload per member, overwritten by the next
const REF_RE = /^[\w./-]{1,120}$/;

export function makePackagesHub({ db, store, enc, dec, getProject, agentInfo, pcSkills, testBase = null, downloadMs = 50000 }) {
  const CODELOAD = testBase ? `${testBase}/codeload` : 'https://codeload.github.com';
  const API = testBase ? `${testBase}/api` : 'https://api.github.com';
  const admin = (u) => u.role === 'owner' || u.role === 'admin';
  const editor = (u) => { if (u.role === 'viewer') throw err(403, 'Viewers cannot install or change packages.'); };

  // ---------------------------------------------------------------- GitHub
  const tokenOf = async (u) => { const r = await db.one("SELECT secret FROM user_keys WHERE user_id=$1 AND provider='github-repo'", [u.id]); if (!r) return null; try { return dec(r.secret); } catch { return null; } };
  async function saveToken(u, token) {
    editor(u);
    const t = String(token || '').trim();
    if (!/^[\w]{20,255}$/.test(t)) throw err(400, 'That does not look like a GitHub token.');
    await db.q("INSERT INTO user_keys(user_id,provider,secret,last4,model,shared,status,updated_at) VALUES($1,'github-repo',$2,$3,NULL,0,NULL,$4) ON CONFLICT (user_id,provider) DO UPDATE SET secret=excluded.secret, last4=excluded.last4, updated_at=excluded.updated_at", [u.id, enc(t), t.slice(-4), now()]);
    return github(u);
  }
  const removeToken = async (u) => { await db.q("DELETE FROM user_keys WHERE user_id=$1 AND provider='github-repo'", [u.id]); return github(u); };
  const github = async (u) => { const r = await db.one("SELECT last4 FROM user_keys WHERE user_id=$1 AND provider='github-repo'", [u.id]); return { connected: !!r, last4: r?.last4 || null }; };
  const gh = async (url, token, accept, ms = 30000) => {
    try { return await fetch(url, { headers: { 'User-Agent': 'BloxStash', ...(accept ? { Accept: accept } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, signal: AbortSignal.timeout(ms) }); }
    catch { throw err(502, 'GitHub could not be reached. Try again.'); }
  };
  const refused = (r, s, token) => {
    if (r.status === 404) return err(404, `GitHub has no ${s.owner}/${s.repo}${s.ref ? ` at "${s.ref}"` : ''}${token ? ', or your token cannot read it' : ', or it is private (connect GitHub below)'}.`);
    if (r.status === 401) return err(400, 'GitHub rejected your token. Disconnect GitHub and connect it again.');
    if (r.status === 403 || r.status === 429) return err(429, 'GitHub is rate limiting this server. Try again in a few minutes, or connect your GitHub token.');
    return err(502, `GitHub answered ${r.status}.`);
  };
  async function archive(u, s) {
    const token = await tokenOf(u);
    const named = s.refType === 'branch' ? `refs/heads/${s.ref}` : s.refType === 'tag' ? `refs/tags/${s.ref}` : s.ref;
    const url = token ? `${API}/repos/${s.owner}/${s.repo}/zipball/${s.ref || ''}` : `${CODELOAD}/${s.owner}/${s.repo}/zip/${s.ref ? named : 'HEAD'}`;
    const r = await gh(url, token, null, downloadMs); // a big repository takes a while; the web request ends at 60 s
    if (!r.ok) throw refused(r, s, token);
    const parts = []; let n = 0;
    try { for await (const c of r.body) { n += c.length; if (n > ARCHIVE_LIMIT) throw err(413, `The repository download is larger than ${ARCHIVE_LIMIT / 1048576} MB. Download just the skill folder and upload it instead.`); parts.push(c); } }
    catch (e) { if (e.code === 413) throw e; throw err(504, 'The repository took too long to download. Try again, or download just the skill folder and upload it.'); }
    return readZip(Buffer.concat(parts));
  }
  async function refs(u, url) {
    const s = parseGitHub(url), token = await tokenOf(u);
    const list = async (kind) => { const r = await gh(`${API}/repos/${s.owner}/${s.repo}/${kind}?per_page=100`, token, 'application/vnd.github+json'); if (!r.ok) throw refused(r, s, token); return (await r.json()).map((x) => x.name); };
    return { repo: `${s.owner}/${s.repo}`, branches: await list('branches'), tags: await list('tags') };
  }
  async function latestCommit(u, s) {
    const token = await tokenOf(u);
    const r = await gh(`${API}/repos/${s.owner}/${s.repo}/commits/${s.ref || 'HEAD'}`, token, 'application/vnd.github.sha');
    if (r.ok) return (await r.text()).trim();
    const zip = await archive(u, s); // the API's anonymous limit is small: the archive itself names its commit
    return zip.comment || null;
  }

  // ---------------------------------------------------------------- reading a source
  /** where the browser sends a file from the member's computer */
  async function uploadUrl(u, size) {
    editor(u);
    if (!(Number(size) > 0)) throw err(400, 'The file is empty.');
    if (Number(size) > UPLOAD_LIMIT) throw err(413, `The file is larger than ${UPLOAD_LIMIT / 1048576} MB.`);
    await store.remove([uploadKey(u)]).catch(() => {});
    return store.uploadUrl(uploadKey(u));
  }
  async function open(u, source) {
    if (source?.type === 'github') {
      const parsed = parseGitHub(source.url);
      // "at" = the commit that was previewed; ref stays the branch or tag, so updates can follow it
      const ref = String(source.at || source.commit || source.ref || parsed.ref || '').trim();
      if (ref && (!REF_RE.test(ref) || ref.includes('..'))) throw err(400, 'Bad branch, tag or commit.');
      const s = { owner: parsed.owner, repo: parsed.repo, ref, refType: source.at || source.commit ? 'commit' : source.refType || '' };
      const zip = await archive(u, s);
      const sub = String(source.sub || parsed.sub || '').replace(/^\/+|\/+$/g, '');
      const branch = String(source.commit || source.ref || parsed.ref || '');
      return { zip, sub, info: { type: 'github', repo: `${s.owner}/${s.repo}`, url: `https://github.com/${s.owner}/${s.repo}`, ref: branch, refType: source.commit ? 'commit' : source.refType || '', sub, commit: /^[0-9a-f]{40}$/.test(zip.comment) ? zip.comment : null } };
    }
    if (source?.type === 'zip') {
      const buf = Buffer.from(String(source.data || ''), 'base64');
      if (!buf.length) throw err(400, 'No file was received.');
      if (buf.length > INLINE_LIMIT) throw err(413, `The ZIP is larger than ${INLINE_LIMIT / 1048576} MB.`);
      return { zip: readZip(buf), sub: '', info: { type: 'upload', file: String(source.filename || 'upload.zip').slice(0, 120) } };
    }
    if (source?.type === 'files') {
      const z = readFileList(source.files);
      if (z.files.reduce((n, f) => n + f.size, 0) > INLINE_LIMIT) throw err(413, `The folder is larger than ${INLINE_LIMIT / 1048576} MB.`);
      return { zip: z, sub: '', info: { type: 'upload', file: String(source.filename || 'folder').slice(0, 120) } };
    }
    if (source?.type === 'stored') {
      let buf; try { buf = await store.get(uploadKey(u)); } catch { throw err(400, 'The uploaded file is no longer there. Choose it again.'); }
      if (buf.length > UPLOAD_LIMIT) throw err(413, `The file is larger than ${UPLOAD_LIMIT / 1048576} MB.`);
      return { zip: readZip(buf), sub: '', info: { type: 'upload', file: String(source.filename || 'upload.zip').slice(0, 120) } };
    }
    throw err(400, 'Choose a GitHub repository, a ZIP file or a folder.');
  }
  async function inspect(u, source) {
    editor(u);
    const o = await open(u, source);
    return { source: o.info, ...detect(o.zip, o.sub) };
  }

  // ---------------------------------------------------------------- rows
  const row = async (id) => db.one('SELECT * FROM packages WHERE id=$1', [id]);
  const J = (s) => JSON.parse(s || 'null');
  const skillNames = (r) => J(r.meta).skills || [r.name];
  const canSee = async (u, r) => {
    if (r.destination === 'website' || r.destination === 'pc') return true;
    if (r.destination === 'personal') return r.user_id === u.id;
    try { await getProject(u, r.project_id); return true; } catch { return false; }
  };
  const canManage = async (u, r) => {
    if (u.role === 'viewer') return false;
    if (r.destination === 'pc') return u.role === 'owner';
    if (r.destination === 'website') return admin(u);
    if (r.destination === 'personal') return r.user_id === u.id;
    try { await getProject(u, r.project_id, true); return true; } catch { return false; }
  };
  const status = (r, online) => (r.pending_op ? (online ? 'installing' : 'waiting_pc') : r.state === 'error' ? 'error' : Number(r.enabled) ? 'ready' : 'disabled');
  async function view(u, r, online) {
    const m = J(r.meta), s = J(r.source);
    return { id: r.id, type: r.kind, name: r.name, destination: r.destination, projectId: r.project_id, status: status(r, online), pendingOp: r.pending_op, enabled: !!Number(r.enabled), error: r.error,
      description: m.description, version: m.version, author: m.author, license: m.license, fileCount: m.fileCount, skills: m.skills, permissions: m.permissions, dependencies: m.dependencies,
      source: s, installedBy: m.installedBy, installedAt: r.installed_at, updatedAt: r.updated_at, hasPrevious: !!r.previous, previousVersion: r.previous ? J(r.previous).source.commit?.slice(0, 7) || J(r.previous).meta.version : null,
      latest: r.latest, updateAvailable: !!(r.latest && s.commit && r.latest !== s.commit), canManage: await canManage(u, r) };
  }
  async function list(u) {
    const agent = await agentInfo();
    const rows = await db.q('SELECT * FROM packages ORDER BY installed_at DESC');
    const out = [];
    for (const r of rows) if (await canSee(u, r)) out.push(await view(u, r, agent.online));
    const destinations = u.role === 'viewer' ? [] : ['personal', 'project', ...(admin(u) ? ['website'] : []), ...(u.role === 'owner' ? ['pc'] : [])];
    return { packages: out, destinations, github: await github(u), agent, uploadLimit: UPLOAD_LIMIT };
  }

  /** the package really loads: every skill is read back from the database and builds instructions */
  async function verify(id) {
    const r = await row(id);
    const b = unpackBundle(r.bundle);
    for (const s of b.skills) {
      const pack = instructionPack([s.name], 'story', 'openai', { [s.name]: s.files });
      if (!pack.files.includes(`${s.name}/SKILL.md`)) throw new Error(`${s.name} did not load`);
    }
    return b;
  }

  // names must stay unambiguous: nothing required, and nothing that is already visible in the same place
  async function conflict(u, names, destination, projectId, exceptId = null) {
    const required = names.find((n) => REQUIRED_SKILLS.includes(n));
    if (required) return `"${required}" is a required BloxStash skill and is never replaced.`;
    for (const r of await db.q('SELECT id, name, meta, destination, user_id, project_id FROM packages')) {
      if (r.id === exceptId) continue;
      const shared = r.destination === 'website' || r.destination === 'pc' || r.user_id === u.id || (projectId && r.project_id === projectId);
      const hit = shared && names.find((n) => skillNames(r).includes(n));
      if (hit) return `A skill called "${hit}" is already installed (package ${r.name}). Update or uninstall that one first.`;
    }
    if (destination === 'pc') { const have = (await pcSkills()).find((k) => names.includes(k.name)); if (have && !exceptId) return `The render PC already has a skill called "${have.name}".`; }
    return null;
  }

  const metaOf = (item, b, user) => ({ description: item.description, version: item.version, author: item.author, license: item.license, fileCount: item.fileCount, bytes: item.bytes, files: item.files.slice(0, 400),
    permissions: item.permissions, dependencies: item.dependencies, skills: b.skills.map((s) => s.name), contents: b.skills.map((s) => ({ name: s.name, files: Object.keys(s.files).sort() })), itemPath: item.path, hash: bundleHash(b), installedBy: user });

  // the render PC needs every file: the whole package goes to storage (the database keeps only the text)
  async function keepWhole(id, b) {
    const gz = Buffer.from(packBundle(b), 'base64');
    if (gz.length > UPLOAD_LIMIT) throw err(413, `Compressed, this package is still larger than ${UPLOAD_LIMIT / 1048576} MB.`);
    const key = `packages/${id}/${bundleHash(b)}.gz`;
    await store.put(key, gz, 'application/gzip');
    return key;
  }
  const drop = (keys) => store.remove(keys.filter(Boolean)).catch(() => {});

  async function install(u, { source, picks, destination, projectId }) {
    editor(u);
    if (!['website', 'personal', 'project', 'pc'].includes(destination)) throw err(400, 'Choose where to install.');
    if (destination === 'website' && !admin(u)) throw err(403, 'Only the owner or an admin installs for the whole website.');
    if (destination === 'pc' && u.role !== 'owner') throw err(403, 'Only the owner installs on the render PC.');
    if (destination === 'project') { if (!projectId) throw err(400, 'Choose the project.'); await getProject(u, projectId, true); } else projectId = null;
    if (!Array.isArray(picks) || !picks.length) throw err(400, 'Tick at least one package.');
    const o = await open(u, source);
    const found = detect(o.zip, o.sub), results = [];
    for (const pick of picks.slice(0, 40)) {
      const item = [...found.skills, ...found.plugins].find((x) => x.type === pick.type && x.path === pick.path);
      if (!item) { results.push({ path: pick.path, ok: false, error: 'Not found in this package any more. Inspect it again.' }); continue; }
      if (!item.valid) { results.push({ path: item.path, name: item.name, ok: false, error: item.problems.join('; ') }); continue; }
      try {
        const b = bundle(o.zip, item);
        const clash = await conflict(u, b.skills.map((s) => s.name), destination, projectId);
        if (clash) { results.push({ path: item.path, name: item.name, ok: false, error: clash }); continue; }
        const id = crypto.randomUUID();
        const meta = metaOf(item, b, u.name);
        const small = lighten(b);
        if (destination === 'pc') meta.blob = await keepWhole(id, b);
        await db.q('INSERT INTO packages(id,user_id,kind,name,destination,project_id,enabled,state,pending_op,error,source,meta,bundle,previous,latest,installed_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,1,$7,$8,NULL,$9,$10,$11,NULL,NULL,$12,$13)',
          [id, u.id, item.type, item.name, destination, projectId, destination === 'pc' ? 'pending' : 'verifying', destination === 'pc' ? 'install' : null, JSON.stringify(o.info), JSON.stringify(meta), packBundle(small), now(), now()]);
        if (destination !== 'pc') {
          try { await verify(id); await db.q("UPDATE packages SET state='ready' WHERE id=$1", [id]); }
          catch (e) { await db.q('DELETE FROM packages WHERE id=$1', [id]); results.push({ path: item.path, name: item.name, ok: false, error: `It did not load after installing: ${e.message}` }); continue; }
        }
        results.push({ path: item.path, name: item.name, ok: true, id, waiting: destination === 'pc' });
      } catch (e) { results.push({ path: item.path, name: item.name, ok: false, error: e.message }); }
    }
    if (source?.type === 'stored' && results.every((x) => x.ok)) await drop([uploadKey(u)]);
    return { results, ...(await list(u)) };
  }

  // ---------------------------------------------------------------- managing
  async function managed(u, id) {
    const r = await row(id);
    if (!r || !(await canSee(u, r))) throw err(404, 'No such package.');
    if (!(await canManage(u, r))) throw err(403, 'You cannot change this package.');
    return r;
  }
  const set = (id, fields) => { const keys = Object.keys(fields); return db.q(`UPDATE packages SET ${keys.map((k, i) => `${k}=$${i + 1}`).join(', ')}, updated_at=$${keys.length + 1} WHERE id=$${keys.length + 2}`, [...keys.map((k) => fields[k]), now(), id]); };
  const queued = (r) => r.destination === 'pc';

  async function setEnabled(u, id, on) {
    const r = await managed(u, id);
    await set(id, { enabled: on ? 1 : 0, ...(queued(r) && r.pending_op !== 'install' ? { pending_op: on ? 'enable' : 'disable' } : {}) });
    return list(u);
  }
  async function reinstall(u, id) {
    const r = await managed(u, id);
    if (queued(r)) await set(id, { pending_op: 'install', state: 'pending', error: null });
    else { await verify(id); await set(id, { state: 'ready', error: null }); }
    return list(u);
  }
  async function forget(r) { await db.q('DELETE FROM packages WHERE id=$1', [r.id]); await drop([J(r.meta).blob, J(r.previous)?.meta.blob]); }
  async function uninstall(u, id) {
    const r = await managed(u, id);
    // never reached the PC: nothing to remove there
    if (queued(r) && J(r.meta).appliedAt) await set(id, { pending_op: 'uninstall' });
    else await forget(r);
    return list(u);
  }
  async function check(u, id) {
    const r = await managed(u, id), s = J(r.source);
    if (s.type !== 'github') throw err(409, 'This package was uploaded, so there is no repository to check. Upload the new version instead.');
    const [owner, repo] = s.repo.split('/');
    const latest = await latestCommit(u, { owner, repo, ref: s.ref, refType: s.refType });
    await set(id, { latest });
    return { latest, current: s.commit, updateAvailable: !!(latest && s.commit && latest !== s.commit), ...(await list(u)) };
  }
  /** back up, download, validate, install, verify; anything that fails leaves the working version in place */
  async function update(u, id) {
    const r = await managed(u, id), s = J(r.source), m = J(r.meta);
    if (s.type !== 'github') throw err(409, 'This package was uploaded: upload the new version to replace it.');
    const keep = (why) => err(409, `Update not applied: ${why} The installed version is unchanged.`);
    const o = await open(u, { type: 'github', url: s.url, ref: s.ref, refType: s.refType, sub: s.sub });
    if (o.info.commit && o.info.commit === s.commit) return { upToDate: true, ...(await list(u)) };
    const found = detect(o.zip, o.sub);
    const item = [...found.skills, ...found.plugins].find((x) => x.type === r.kind && x.path === m.itemPath);
    if (!item) throw keep(`${m.itemPath} is no longer in the repository.`);
    if (!item.valid) throw keep(`the new version is invalid (${item.problems.join('; ')}).`);
    let b; try { b = bundle(o.zip, item); } catch (e) { throw keep(e.message); }
    const clash = await conflict(u, b.skills.map((x) => x.name), r.destination, r.project_id, id);
    if (clash) throw keep(clash);
    const previous = JSON.stringify({ source: s, meta: m, bundle: r.bundle });
    const meta = { ...metaOf(item, b, m.installedBy), appliedAt: m.appliedAt };
    if (queued(r)) meta.blob = await keepWhole(id, b);
    const stale = J(r.previous)?.meta.blob; // the version before the previous one is no longer reachable
    if (stale && stale !== meta.blob && stale !== m.blob) await drop([stale]);
    await set(id, { source: JSON.stringify(o.info), meta: JSON.stringify(meta), bundle: packBundle(lighten(b)), previous, latest: o.info.commit, error: null, ...(queued(r) ? { pending_op: 'install' } : {}) });
    if (!queued(r)) {
      try { await verify(id); }
      catch (e) { await set(id, { source: r.source, meta: r.meta, bundle: r.bundle, previous: r.previous }); throw keep(`it did not load (${e.message}).`); }
    }
    return { updated: true, ...(await list(u)) };
  }
  async function rollback(u, id) {
    const r = await managed(u, id);
    if (!r.previous) throw err(409, 'There is no earlier version to go back to.');
    const p = J(r.previous);
    await set(id, { source: JSON.stringify(p.source), meta: JSON.stringify(p.meta), bundle: p.bundle, previous: JSON.stringify({ source: J(r.source), meta: J(r.meta), bundle: r.bundle }), error: null, ...(queued(r) ? { pending_op: 'install' } : {}) });
    if (!queued(r)) await verify(id);
    return list(u);
  }
  async function details(u, id) {
    const r = await row(id);
    if (!r || !(await canSee(u, r))) throw err(404, 'No such package.');
    const b = unpackBundle(r.bundle), all = J(r.meta).contents || [];
    return { ...(await view(u, r, (await agentInfo()).online)), contents: b.skills.map((s) => ({ name: s.name, files: all.find((c) => c.name === s.name)?.files || Object.keys(s.files).sort(), instructions: Buffer.from(s.files['SKILL.md'], 'base64').toString('utf8').slice(0, 20000) })) };
  }

  // ---------------------------------------------------------------- what the AI workflows may use
  /** installed, enabled, ready skills for this member (and project): names, descriptions and their files */
  async function skillsFor(u, projectId = null) {
    const rows = await db.q("SELECT * FROM packages WHERE destination <> 'pc' AND enabled=1 AND state='ready'");
    const rank = { website: 0, personal: 1, project: 2 };
    const out = {};
    for (const r of rows.sort((a, b) => rank[a.destination] - rank[b.destination])) {
      if (r.destination === 'personal' && r.user_id !== u.id) continue;
      if (r.destination === 'project' && r.project_id !== projectId) continue;
      for (const s of unpackBundle(r.bundle).skills) out[s.name] = { name: s.name, description: s.description, files: s.files, packageId: r.id, destination: r.destination, version: J(r.source).commit?.slice(0, 12) || J(r.meta).version || J(r.meta).hash };
    }
    return out;
  }

  // ---------------------------------------------------------------- the render PC
  async function agentNext() {
    const r = await db.one("SELECT * FROM packages WHERE destination='pc' AND pending_op IS NOT NULL ORDER BY updated_at LIMIT 1");
    if (!r) return { op: null };
    const blob = r.pending_op === 'install' ? J(r.meta).blob : null; // packages from before 50 MB support have none
    return { op: r.pending_op, id: r.id, name: r.name, enabled: !!Number(r.enabled), stamp: r.updated_at, url: blob ? await store.downloadUrl(blob, 'package.gz', 900) : null, bundle: r.pending_op === 'install' && !blob ? r.bundle : null, skills: skillNames(r), source: J(r.source) };
  }
  async function agentResult({ id, op, ok, error, stamp }) {
    const r = await row(String(id || ''));
    if (!r || r.destination !== 'pc' || r.pending_op !== op || (stamp && r.updated_at !== stamp)) return { ok: true, ignored: true }; // changed while the PC worked: it gets the newer request next
    const msg = String(error || '').slice(0, 300);
    if (op === 'uninstall' && ok) { await forget(r); return { ok: true }; }
    const m = J(r.meta);
    if (ok) { await set(r.id, { pending_op: null, state: 'ready', error: null, meta: JSON.stringify(op === 'install' ? { ...m, appliedAt: now() } : m) }); return { ok: true }; }
    if (op === 'install' && m.appliedAt && r.previous) { // a failed update: the PC kept the old files, so keep the old record
      const p = J(r.previous);
      await set(r.id, { pending_op: null, state: 'ready', source: JSON.stringify(p.source), meta: JSON.stringify(p.meta), bundle: p.bundle, previous: null, error: `Update failed on the render PC, the previous version was kept: ${msg}` });
      return { ok: true, rolledBack: true };
    }
    await set(r.id, { pending_op: null, state: op === 'install' && !m.appliedAt ? 'error' : r.state, error: msg });
    return { ok: true };
  }

  return { list, uploadUrl, refs, inspect, install, setEnabled, reinstall, uninstall, check, update, rollback, details, skillsFor, saveToken, removeToken, agentNext, agentResult, limits: LIMITS };
}

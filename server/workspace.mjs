// Website pages that live next to the PC library: Characters and Worlds (edits are queued and applied by the render
// PC to its real library, the one the 3D renderer uses), the Skills catalog, and the posting Schedule.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const WORKSPACE_SCHEMA = `
CREATE TABLE IF NOT EXISTS library_changes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, item TEXT NOT NULL, state TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS library_changes_state ON library_changes(state, created_at);
CREATE TABLE IF NOT EXISTS schedule (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, project_id TEXT NOT NULL, platform TEXT NOT NULL, caption TEXT, at_utc TEXT NOT NULL, zone TEXT NOT NULL,
  state TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS schedule_user_time ON schedule(user_id, at_utc);
CREATE TABLE IF NOT EXISTS user_prefs (user_id TEXT PRIMARY KEY, prefs TEXT NOT NULL)`;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const now = () => new Date().toISOString();
const err = (code, message) => Object.assign(new Error(message), { code });
const str = (v, n) => String(v ?? '').trim().slice(0, n);
const COLOR = /^#[0-9a-fA-F]{6}$/;
export const CHOICES = {
  role: ['hero', 'friend', 'extra'],
  voice: ['af_heart', 'af_bella', 'af_nicole', 'af_sky', 'am_puck', 'am_adam', 'am_michael', 'bf_emma', 'bm_george'],
  hairStyle: ['short', 'pony', 'messy', 'bald', 'bob', 'spiky', 'long', 'curly', 'swept', 'bun', 'afro', 'straight'],
  archetype: ['story', 'modern', 'classic'], top: ['tshirt', 'shirt', 'hoodie', 'jacket', 'sweater', 'dress', 'uniform', 'suit'], bottom: ['pants', 'jeans', 'shorts', 'skirt'],
};
export const PLATFORMS = { youtube: 'YouTube Shorts', tiktok: 'TikTok', instagram: 'Instagram Reels' };
const slug = (s) => str(s, 40).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item';
const canEdit = (u, item) => u.role !== 'viewer' && (item.ownerId === u.id || (!item.ownerId && ['owner', 'admin'].includes(u.role)));

/** the three production skills shipped with the website (story writing reads them here) */
export function serverSkills() {
  const dir = path.join(ROOT, '.claude', 'skills');
  let src = {}; try { src = JSON.parse(fs.readFileSync(path.join(dir, '.roblox-reels-source.json'), 'utf8')); } catch { /* optional */ }
  return ['roblox-reels', 'roblox-in-this-town', 'captions'].map((name) => {
    try {
      const md = fs.readFileSync(path.join(dir, name, 'SKILL.md'), 'utf8');
      const fm = (md.match(/^---\n([\s\S]*?)\n---/) || [, ''])[1];
      const get = (k) => (fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [, ''])[1].trim().replace(/^["']|["']$/g, '');
      const license = ['LICENSE', 'LICENSE.md', 'LICENSE.txt'].find((f) => fs.existsSync(path.join(dir, name, f)));
      return { name, description: get('description').slice(0, 400), available: true, license: license ? 'included' : 'see repository', mandatory: true,
        source: name === 'roblox-in-this-town' ? 'https://github.com/laSenu/roblox-in-this-town' : 'https://github.com/playlikemen/roblox-reels-skill', commit: src.commit || null,
        usedFor: name === 'captions' ? 'captions on the render PC' : name === 'roblox-reels' ? 'story rules on the website; 3D video, voice, timing, QA on the render PC' : 'story and directing on the website and the render PC' };
    } catch { return { name, available: false, mandatory: true, problem: 'SKILL.md is missing from this deployment' }; }
  });
}

export function makeWorkspace({ db, libSnapshot, metaGet }) {
  // ---------------------------------------------------------------- characters and worlds
  const visible = (u, items) => items.filter((x) => !x.ownerId || x.ownerId === u.id || x.shared);
  async function pending(u) { return (await db.q("SELECT id, kind, item, state, error, created_at, updated_at FROM library_changes WHERE user_id=$1 AND state IN ('pending','failed') ORDER BY created_at DESC LIMIT 50", [u.id])).map((r) => ({ ...r, item: JSON.parse(r.item) })); }
  async function library(u) { const l = await libSnapshot(); return { characters: visible(u, l.characters).map((c) => ({ ...c, canEdit: canEdit(u, c) })), worlds: visible(u, l.worlds).map((w) => ({ id: w.id, name: w.name, kind: w.kind, locations: w.locations, sky: w.plan?.sky, ownerId: w.ownerId || null, canEdit: canEdit(u, w) })), pending: await pending(u), at: l.at || null, choices: CHOICES }; }
  async function queue(u, kind, item) {
    const id = crypto.randomUUID();
    await db.q('INSERT INTO library_changes(id,user_id,kind,item,state,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, u.id, kind, JSON.stringify(item), 'pending', now(), now()]);
    return { id, state: 'pending' };
  }
  async function saveCharacter(u, b) {
    if (u.role === 'viewer') throw err(403, 'Viewers cannot change characters.');
    const l = await libSnapshot(), old = b.id ? l.characters.find((c) => c.id === b.id) : null;
    if (b.id && !old) throw err(404, 'No such character.');
    if (old && !canEdit(u, old)) throw err(403, 'You can edit only your own characters (the owner and admins edit the shared ones).');
    const name = str(b.name, 40); if (!name) throw err(400, 'Give the character a name.');
    const look = { ...(old?.look || {}) };
    for (const k of ['skin', 'shirt', 'pants', 'hair', 'hat']) { const v = b.look?.[k] ?? look[k]; if (!COLOR.test(v || '')) throw err(400, `Pick a colour for ${k}.`); look[k] = v; }
    for (const k of ['hairStyle', 'archetype', 'top', 'bottom']) if (b.look?.[k]) { if (!CHOICES[k].includes(b.look[k])) throw err(400, `Unknown ${k}.`); look[k] = b.look[k]; }
    look.archetype ||= 'story';
    const item = { ...(old || {}), id: old?.id || `${slug(name)}-${crypto.randomBytes(2).toString('hex')}`, name, role: CHOICES.role.includes(b.role) ? b.role : old?.role || 'extra',
      personality: str(b.personality ?? old?.personality, 120), voice: CHOICES.voice.includes(b.voice) ? b.voice : old?.voice || 'af_heart', look,
      ...(old ? {} : { ownerId: u.id, ownerName: u.name }), shared: b.shared === undefined ? !!old?.shared : !!b.shared };
    return queue(u, 'character', item);
  }
  async function duplicateWorld(u, b) {
    if (u.role === 'viewer') throw err(403, 'Viewers cannot change worlds.');
    const l = await libSnapshot(), from = l.worlds.find((w) => w.id === b.from);
    if (!from || !visible(u, [from]).length) throw err(404, 'Pick a world to start from.');
    const name = str(b.name, 40); if (!name) throw err(400, 'Give the world a name.');
    const places = (Array.isArray(b.places) ? b.places : []).map((p) => str(p, 18).toUpperCase());
    const plan = JSON.parse(JSON.stringify(from.plan || {}));
    let i = 0; for (const bl of plan.buildings || []) if (Array.isArray(bl.sign) && places[i] !== undefined) { if (places[i]) bl.sign[0] = places[i]; i++; }
    const id = `${slug(name)}-${crypto.randomBytes(2).toString('hex')}`;
    plan.id = id; plan.name = name;
    const locations = (plan.buildings || []).filter((x) => Array.isArray(x.sign)).map((x) => x.sign[0]);
    return queue(u, 'world', { ...from, id, name, plan, locations, ownerId: u.id, ownerName: u.name, shared: !!b.shared });
  }
  // render PC side: pending edits, then the result of applying them
  const agentPending = () => db.q("SELECT id, kind, item FROM library_changes WHERE state='pending' ORDER BY created_at LIMIT 20").then((r) => r.map((x) => ({ ...x, item: JSON.parse(x.item) })));
  const agentResult = (id, ok, error) => db.q('UPDATE library_changes SET state=$1, error=$2, updated_at=$3 WHERE id=$4', [ok ? 'applied' : 'failed', ok ? null : str(error, 300), now(), id]);
  const dismiss = (u, id) => db.q("DELETE FROM library_changes WHERE id=$1 AND user_id=$2 AND state IN ('pending','failed')", [id, u.id]);

  // ---------------------------------------------------------------- skills
  async function skills() { const pc = await metaGet('pcSkills', null); return { server: serverSkills(), pc: pc?.skills || null, pcAt: pc?.at || null }; }

  // ---------------------------------------------------------------- schedule
  const zoneOk = (z) => { try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; } };
  async function listSchedule(u, from, to) {
    const rows = await db.q('SELECT s.*, p.data FROM schedule s JOIN projects p ON p.id=s.project_id WHERE s.user_id=$1 AND s.at_utc >= $2 AND s.at_utc < $3 ORDER BY s.at_utc', [u.id, from, to]);
    return rows.map((r) => ({ id: r.id, projectId: r.project_id, title: JSON.parse(r.data).title, platform: r.platform, platformName: PLATFORMS[r.platform], caption: r.caption, at: r.at_utc, zone: r.zone, state: r.state }));
  }
  async function saveSchedule(u, b, id = null) {
    if (u.role === 'viewer') throw err(403, 'Viewers cannot schedule posts.');
    const cur = id ? await db.one('SELECT * FROM schedule WHERE id=$1 AND user_id=$2', [id, u.id]) : null;
    if (id && !cur) throw err(404, 'No such scheduled post.');
    const projectId = b.projectId ?? cur?.project_id;
    const p = await db.one('SELECT owner_id, visibility FROM projects WHERE id=$1', [projectId]);
    if (!p || (p.owner_id !== u.id && p.visibility !== 'shared')) throw err(404, 'Pick one of your videos.');
    const platform = b.platform ?? cur?.platform; if (!PLATFORMS[platform]) throw err(400, 'Pick YouTube, TikTok or Instagram.');
    const zone = b.zone ?? cur?.zone ?? 'Asia/Jakarta'; if (!zoneOk(zone)) throw err(400, 'Unknown time zone.');
    const at = b.at ? new Date(b.at) : cur ? new Date(cur.at_utc) : null; if (!at || isNaN(at)) throw err(400, 'Pick a date and time.');
    const state = b.state === 'cancelled' ? 'cancelled' : b.state === 'planned' ? 'planned' : cur?.state || 'planned';
    if (cur) await db.q('UPDATE schedule SET project_id=$1, platform=$2, caption=$3, at_utc=$4, zone=$5, state=$6, updated_at=$7 WHERE id=$8', [projectId, platform, str(b.caption ?? cur.caption, 2200), at.toISOString(), zone, state, now(), id]);
    else { id = crypto.randomUUID(); await db.q('INSERT INTO schedule(id,user_id,project_id,platform,caption,at_utc,zone,state,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [id, u.id, projectId, platform, str(b.caption, 2200), at.toISOString(), zone, state, now(), now()]); }
    return (await listSchedule(u, '0000', '9999')).find((x) => x.id === id);
  }
  const deleteSchedule = (u, id) => db.q('DELETE FROM schedule WHERE id=$1 AND user_id=$2', [id, u.id]);
  const upcoming = (u, n = 5) => db.q("SELECT s.id, s.platform, s.at_utc, s.zone, s.state, p.data FROM schedule s JOIN projects p ON p.id=s.project_id WHERE s.user_id=$1 AND s.at_utc >= $2 AND s.state='planned' ORDER BY s.at_utc LIMIT $3", [u.id, now(), n])
    .then((r) => r.map((x) => ({ id: x.id, platform: PLATFORMS[x.platform], at: x.at_utc, zone: x.zone, state: x.state, title: JSON.parse(x.data).title })));
  return { library, saveCharacter, duplicateWorld, agentPending, agentResult, dismiss, skills, listSchedule, saveSchedule, deleteSchedule, upcoming };
}

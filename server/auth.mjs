// Accounts for the online BloxStash hub: invite-only members, roles, sessions, owner-issued reset links, audit log.
// Passwords: scrypt (N=2^15, r=8, p=1, 64-byte key, per-user salt). Session/invite/reset tokens: random 32 bytes,
// stored only as SHA-256 hashes. The first owner needs the setup code (printed in your
// Vercel Logs, or the hub window on this PC); once an owner exists, setup is closed for good.
import crypto from 'node:crypto';

export const ROLES = ['owner', 'admin', 'editor', 'viewer'];
const RANK = { viewer: 1, editor: 2, admin: 3, owner: 4 };
export const atLeast = (role, need) => (RANK[role] || 0) >= RANK[need];
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const rid = () => crypto.randomBytes(32).toString('base64url');
const now = () => new Date().toISOString();
const err = (code, message) => Object.assign(new Error(message), { code });

export function makeAuth(db, { setupCode, ownerEmail = '', ownerName = '', googleOn = false }) {
  ownerEmail = String(ownerEmail || '').trim().toLowerCase();
  const log = (user, action, detail = '', ip = '') => db.q('INSERT INTO audit(id,at,user_id,action,detail,ip) VALUES($1,$2,$3,$4,$5,$6)', [crypto.randomUUID(), now(), user || null, action, String(detail).slice(0, 300), ip || '']);
  const hashPw = (pw, salt) => new Promise((res, rej) => crypto.scrypt(pw, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? rej(e) : res(k.toString('hex')))));
  const checkPw = (pw) => { if (typeof pw !== 'string' || pw.length < 10) throw err(400, 'Use a password of at least 10 characters.'); if (pw.length > 200) throw err(400, 'Password too long.'); };
  const cleanEmail = (e) => { const s = String(e || '').trim().toLowerCase(); if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/.test(s)) throw err(400, 'Enter a valid email address.'); return s; };
  const pub = (u) => u && { id: u.id, email: u.email, name: u.name, role: u.role, disabled: !!Number(u.disabled), createdAt: u.created_at, lastLogin: u.last_login };
  const hasOwner = async () => !!(await db.one("SELECT 1 AS x FROM users WHERE role='owner'"));

  async function setupOwner({ code, email, name, password }, ip) {
    if (await hasOwner()) throw err(409, 'BloxStash is already set up. Ask the owner for an invite.');
    if (!setupCode || String(code || '').trim() !== setupCode) { await log(null, 'setup.failed', '', ip); throw err(403, 'Wrong setup code. Find the line "BloxStash owner setup code" in Vercel > your project > Logs (reload this page first).'); }
    checkPw(password);
    const id = crypto.randomUUID(), salt = rid();
    await db.q('INSERT INTO users(id,email,name,salt,hash,role,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, cleanEmail(email), String(name || 'Owner').slice(0, 60), salt, await hashPw(password, salt), 'owner', now()]);
    await log(id, 'setup.owner', email, ip);
  }

  const fails = new Map();
  const limited = (k) => { const f = fails.get(k); return f && f.n >= 8 && Date.now() - f.t < 15 * 60000; };
  const fail = (k) => { const f = fails.get(k) || { n: 0, t: Date.now() }; if (Date.now() - f.t > 15 * 60000) { f.n = 0; f.t = Date.now(); } f.n++; fails.set(k, f); };
  async function login({ email, password }, ip, ua) {
    const e = String(email || '').trim().toLowerCase();
    if (limited(`ip:${ip}`) || limited(`em:${e}`)) throw err(429, 'Too many attempts. Wait 15 minutes.');
    if (googleOn && ownerEmail && e === ownerEmail) throw err(403, 'The owner signs in with Google (Continue with Google).');
    const u = await db.one('SELECT * FROM users WHERE email=$1', [e]);
    const h = u ? await hashPw(String(password || ''), u.salt) : await hashPw('x', 'timing-equaliser');
    if (!u || Number(u.disabled) || !crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(u.hash, 'hex'))) { fail(`ip:${ip}`); fail(`em:${e}`); await log(u?.id, 'login.failed', e, ip); throw err(401, u && Number(u.disabled) ? 'This account has been disabled by the owner.' : 'Wrong email or password.'); }
    fails.delete(`em:${e}`);
    return newSession(u.id, ip, ua);
  }
  async function newSession(userId, ip, ua) {
    const token = rid();
    await db.q('INSERT INTO sessions(id_hash,user_id,created_at,expires_at,ip,ua) VALUES($1,$2,$3,$4,$5,$6)', [sha(token), userId, now(), new Date(Date.now() + 30 * 86400000).toISOString(), ip || '', String(ua || '').slice(0, 200)]);
    await db.q('UPDATE users SET last_login=$1 WHERE id=$2', [now(), userId]);
    await log(userId, 'login', '', ip);
    return token;
  }
  async function userFromToken(token) {
    if (!token) return null;
    // one round trip (the database may be far from the server): session and user together
    const u = await db.one('SELECT u.*, s.expires_at AS s_expires FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id_hash=$1', [sha(token)]);
    if (!u || u.s_expires < now()) return null;
    return !Number(u.disabled) ? pub(u) : null;
  }
  const logout = (token) => db.q('DELETE FROM sessions WHERE id_hash=$1', [sha(token || '')]);

  async function createInvite(by, { email, role = 'editor', days = 7 }) {
    if (!['admin', 'editor', 'viewer'].includes(role)) throw err(400, 'Role must be admin, editor or viewer.');
    if (role === 'admin' && by.role !== 'owner') throw err(403, 'Only the owner can invite admins.');
    const token = rid();
    await db.q('INSERT INTO invites(token_hash,email,role,created_by,created_at,expires_at) VALUES($1,$2,$3,$4,$5,$6)', [sha(token), email ? cleanEmail(email) : null, role, by.id, now(), new Date(Date.now() + Math.max(1, Math.min(30, Number(days) || 7)) * 86400000).toISOString()]);
    await log(by.id, 'invite.create', `${email || 'any email'} as ${role}`);
    return token;
  }
  const listInvites = () => db.q('SELECT substr(token_hash,1,12) AS id, email, role, created_at, expires_at, used_at, revoked_at FROM invites ORDER BY created_at DESC LIMIT 100');
  async function revokeInvite(by, id) { await db.q('UPDATE invites SET revoked_at=$1 WHERE substr(token_hash,1,12)=$2 AND used_at IS NULL', [now(), String(id)]); await log(by.id, 'invite.revoke', id); }
  async function inviteInfo(token) {
    const i = await db.one('SELECT * FROM invites WHERE token_hash=$1', [sha(token || '')]);
    if (!i || i.used_at || i.revoked_at || i.expires_at < now()) throw err(410, 'This invite link is invalid, expired, revoked or already used. Ask the owner for a new one.');
    return { email: i.email, role: i.role, expiresAt: i.expires_at };
  }
  async function acceptInvite(token, { email, name, password }, ip, ua) {
    const info = await inviteInfo(token);
    const e = cleanEmail(info.email || email);
    if (await db.one('SELECT 1 AS x FROM users WHERE email=$1', [e])) throw err(409, 'An account with this email already exists. Sign in instead.');
    checkPw(password);
    const id = crypto.randomUUID(), salt = rid();
    const used = await db.q('UPDATE invites SET used_at=$1, used_by=$2 WHERE token_hash=$3 AND used_at IS NULL AND revoked_at IS NULL RETURNING token_hash', [now(), id, sha(token)]);
    if (!used.length) throw err(410, 'This invite was just used.');
    await db.q('INSERT INTO users(id,email,name,salt,hash,role,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, e, String(name || e.split('@')[0]).slice(0, 60), salt, await hashPw(password, salt), info.role, now()]);
    await log(id, 'invite.accept', `${e} as ${info.role}`, ip);
    return newSession(id, ip, ua);
  }
  async function createReset(by, userId) {
    const u = await db.one('SELECT * FROM users WHERE id=$1', [userId]);
    if (!u) throw err(404, 'No such member.');
    if (u.role === 'owner' && by.id !== u.id) throw err(403, 'Only the owner can reset the owner password.');
    const token = rid();
    await db.q('INSERT INTO resets(token_hash,user_id,created_by,expires_at) VALUES($1,$2,$3,$4)', [sha(token), userId, by.id, new Date(Date.now() + 2 * 86400000).toISOString()]);
    await log(by.id, 'reset.create', u.email);
    return token;
  }
  async function useReset(token, password, ip) {
    const r = await db.one('SELECT * FROM resets WHERE token_hash=$1', [sha(token || '')]);
    if (!r || r.used_at || r.expires_at < now()) throw err(410, 'This reset link is invalid, expired or already used.');
    checkPw(password);
    const salt = rid();
    await db.q('UPDATE users SET salt=$1, hash=$2 WHERE id=$3', [salt, await hashPw(password, salt), r.user_id]);
    await db.q('UPDATE resets SET used_at=$1 WHERE token_hash=$2', [now(), sha(token)]);
    await db.q('DELETE FROM sessions WHERE user_id=$1', [r.user_id]);
    await log(r.user_id, 'reset.use', '', ip);
  }
  const members = async () => (await db.q('SELECT * FROM users ORDER BY created_at')).map(pub);
  async function setRole(by, userId, role) {
    if (!ROLES.includes(role) || role === 'owner') throw err(400, 'Ownership is transferred separately.');
    const u = await db.one('SELECT * FROM users WHERE id=$1', [userId]);
    if (!u) throw err(404, 'No such member.');
    if (u.role === 'owner') throw err(403, 'The owner role cannot be changed here.');
    if ((role === 'admin' || u.role === 'admin') && by.role !== 'owner') throw err(403, 'Only the owner can change admins.');
    await db.q('UPDATE users SET role=$1 WHERE id=$2', [role, userId]); await log(by.id, 'member.role', `${u.email} -> ${role}`);
  }
  async function setDisabled(by, userId, disabled) {
    const u = await db.one('SELECT * FROM users WHERE id=$1', [userId]);
    if (!u) throw err(404, 'No such member.');
    if (u.role === 'owner' || (u.role === 'admin' && by.role !== 'owner')) throw err(403, 'You cannot revoke this member.');
    await db.q('UPDATE users SET disabled=$1 WHERE id=$2', [disabled ? 1 : 0, userId]);
    if (disabled) await db.q('DELETE FROM sessions WHERE user_id=$1', [userId]);
    await log(by.id, disabled ? 'member.revoke' : 'member.restore', u.email);
  }
  // ---- Sign in with Google (email already verified by Google)
  // The configured OWNER_EMAIL becomes the one owner: an existing account with that email is promoted; otherwise the
  // owner created with the setup code is linked to it (same projects); otherwise a new owner account is created.
  // Everyone else needs an existing account with that email, or an invite.
  async function googleSignIn({ email, sub, name, invite }, ip, ua) {
    const e = cleanEmail(email);
    let u = await db.one('SELECT * FROM users WHERE google_sub=$1', [sub]) || await db.one('SELECT * FROM users WHERE email=$1', [e]);
    if (ownerEmail && e === ownerEmail) {
      if (!u) {
        const o = await db.one("SELECT * FROM users WHERE role='owner' ORDER BY created_at LIMIT 1");
        if (o) { await db.q('UPDATE users SET email=$1, google_sub=$2 WHERE id=$3', [e, sub, o.id]); await log(o.id, 'owner.google-linked', `${o.email} -> ${e}`, ip); u = { ...o, email: e }; }
        else {
          const id = crypto.randomUUID(), salt = rid();
          await db.q('INSERT INTO users(id,email,name,salt,hash,role,created_at,google_sub) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [id, e, (ownerName || name || 'Owner').slice(0, 60), salt, sha(rid()), 'owner', now(), sub]);
          await log(id, 'owner.created-google', e, ip); u = await db.one('SELECT * FROM users WHERE id=$1', [id]);
        }
      }
      if (u.role !== 'owner') {
        await db.q("UPDATE users SET role='admin' WHERE role='owner' AND id<>$1", [u.id]);
        await db.q("UPDATE users SET role='owner', disabled=0 WHERE id=$1", [u.id]); await log(u.id, 'owner.promoted', e, ip);
      }
      if (ownerName && u.name !== ownerName) await db.q('UPDATE users SET name=$1 WHERE id=$2', [ownerName.slice(0, 60), u.id]);
    } else if (!u) {
      if (!invite) { await log(null, 'google.no-account', e, ip); throw err(403, `There is no BloxStash account for ${e}. Ask the owner for an invite link, then use Join with Google on it.`); }
      const info = await inviteInfo(invite);
      if (info.email && info.email !== e) throw err(403, `This invite is for ${info.email}. Sign in to Google with that address.`);
      const id = crypto.randomUUID(), salt = rid();
      const used = await db.q('UPDATE invites SET used_at=$1, used_by=$2 WHERE token_hash=$3 AND used_at IS NULL AND revoked_at IS NULL RETURNING token_hash', [now(), id, sha(invite)]);
      if (!used.length) throw err(410, 'This invite was just used.');
      await db.q('INSERT INTO users(id,email,name,salt,hash,role,created_at,google_sub) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [id, e, (name || e.split('@')[0]).slice(0, 60), salt, sha(rid()), info.role, now(), sub]);
      await log(id, 'invite.accept-google', `${e} as ${info.role}`, ip); u = await db.one('SELECT * FROM users WHERE id=$1', [id]);
    }
    if (Number(u.disabled)) throw err(403, 'This account has been disabled by the owner.');
    if (!u.google_sub) await db.q('UPDATE users SET google_sub=$1 WHERE id=$2', [sub, u.id]);
    else if (u.google_sub !== sub) throw err(403, 'This account is linked to a different Google account.');
    return newSession(u.id, ip, ua);
  }
  /** the real owner: role owner and, when OWNER_EMAIL is set, exactly that verified email (checked on every request) */
  const isOwner = (u) => !!u && u.role === 'owner' && (!ownerEmail || u.email === ownerEmail);
  const auditLog = () => db.q('SELECT a.at, a.action, a.detail, a.ip, u.email FROM audit a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.at DESC LIMIT 200');
  return { googleSignIn, isOwner, ownerEmail, googleOn, hasOwner, setupOwner, login, logout, userFromToken, createInvite, listInvites, revokeInvite, inviteInfo, acceptInvite, createReset, useReset, members, setRole, setDisabled, auditLog, log };
}

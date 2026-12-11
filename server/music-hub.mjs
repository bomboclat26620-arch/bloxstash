// Uploads in small parts, and the background song with its yes/no rules.
//
// A web request here carries only a few MB, so a file is sent in parts through the website and joined in storage (the
// browser never has to reach the storage service itself). The song is a file the owner or an admin uploads: one they
// own or are licensed to use. BloxStash never takes audio from YouTube or any other site.
// Every video needs a yes or no for background music before it renders; a member can instead say "all my videos".

const err = (code, message) => Object.assign(new Error(message), { code });
const now = () => new Date().toISOString();
export const FILE_LIMIT = 50 * 1024 * 1024;
export const PART_LIMIT = 2.5 * 1024 * 1024;
const TARGET = { package: (u) => `pkg-uploads/${u.id}.zip`, music: (u) => `music/pending-${u.id}` };

/** what kind of audio the bytes are (the render PC checks them properly with ffprobe) */
export function sniffAudio(b) {
  const at = (i, s) => b.subarray(i, i + s.length).toString('latin1') === s;
  if (at(0, 'ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0)) return { ext: 'mp3', type: 'audio/mpeg' };
  if (at(0, 'RIFF') && at(8, 'WAVE')) return { ext: 'wav', type: 'audio/wav' };
  if (at(0, 'OggS')) return { ext: 'ogg', type: 'audio/ogg' };
  if (at(0, 'fLaC')) return { ext: 'flac', type: 'audio/flac' };
  if (at(4, 'ftyp')) return { ext: 'm4a', type: 'audio/mp4' };
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return { ext: 'aac', type: 'audio/aac' };
  return null;
}

export function makeMusicHub({ db, store, metaGet, metaSet, prefsGet, prefsSet }) {
  const admin = (u) => u.role === 'owner' || u.role === 'admin';

  async function part(u, kind, { index, total, data }) {
    if (!TARGET[kind]) throw err(404, 'No such upload.');
    if (u.role === 'viewer') throw err(403, 'Viewers cannot upload.');
    if (kind === 'music' && !admin(u)) throw err(403, 'Only the owner or an admin uploads the song.');
    const i = Number(index), n = Number(total);
    if (!Number.isInteger(i) || !Number.isInteger(n) || n < 1 || n > Math.ceil(FILE_LIMIT / PART_LIMIT) || i < 0 || i >= n) throw err(400, 'Bad upload.');
    const buf = Buffer.from(String(data || ''), 'base64');
    if (!buf.length || buf.length > PART_LIMIT) throw err(413, 'Bad upload part.');
    const name = (k) => `uploads/${u.id}/${kind}-${k}`;
    await store.put(name(i), buf, 'application/octet-stream');
    if (i < n - 1) return { done: false };
    const parts = [];
    let size = 0;
    for (let k = 0; k < n; k++) {
      let p; try { p = await store.get(name(k)); } catch { throw err(409, 'Part of the upload was lost. Send the file again.'); }
      size += p.length; if (size > FILE_LIMIT) throw err(413, `The file is larger than ${FILE_LIMIT / 1048576} MB.`);
      parts.push(p);
    }
    await store.put(TARGET[kind](u), Buffer.concat(parts), 'application/octet-stream');
    await store.remove(Array.from({ length: n }, (_, k) => name(k))).catch(() => {});
    return { done: true, size };
  }

  // ---------------------------------------------------------------- the song
  const song = () => metaGet('musicSong', null);
  const pcSong = () => metaGet('pcMusic', null);
  /** is there any song a video could use: the website's, or one saved in the PC app */
  const available = async () => !!((await song())?.path || (await pcSong())?.hasAudio);
  async function view(u) {
    const s = await song(), pc = await pcSong();
    return { song: s?.path ? { name: s.name, size: s.size, at: s.at, by: s.by, url: await store.downloadUrl(s.path, null, 3600) } : null, pc: pc?.hasAudio ? { title: pc.title } : null,
      allVideos: !!(await prefsGet(u)).musicAll, canUpload: admin(u), limit: FILE_LIMIT, part: PART_LIMIT };
  }
  async function save(u, { filename }) {
    if (!admin(u)) throw err(403, 'Only the owner or an admin uploads the song.');
    let buf; try { buf = await store.get(TARGET.music(u)); } catch { throw err(400, 'Choose the song file again.'); }
    const kind = sniffAudio(buf);
    await store.remove([TARGET.music(u)]).catch(() => {});
    if (!kind) throw err(400, 'That is not an audio file BloxStash can use. Upload an MP3, WAV, M4A, OGG or FLAC.');
    const old = await song(), path = `music/song-${Date.now().toString(36)}.${kind.ext}`;
    await store.put(path, buf, kind.type);
    await metaSet('musicSong', { path, name: String(filename || `song.${kind.ext}`).slice(0, 120), type: kind.type, size: buf.length, at: now(), by: u.name });
    if (old?.path) await store.remove([old.path]).catch(() => {});
    return view(u);
  }
  async function remove(u) {
    if (!admin(u)) throw err(403, 'Only the owner or an admin removes the song.');
    const old = await song();
    await metaSet('musicSong', null);
    if (old?.path) await store.remove([old.path]).catch(() => {});
    return view(u);
  }
  async function setAll(u, on) {
    if (u.role === 'viewer') throw err(403, 'Viewers cannot change this.');
    if (on && !(await available())) throw err(409, 'Upload the song first, then turn this on.');
    await prefsSet(u, { musicAll: !!on });
    return view(u);
  }

  // ---------------------------------------------------------------- per video
  const ownerForces = async (ownerId) => !!(await prefsGet({ id: ownerId })).musicAll;
  /** 'yes', 'no' or null (not chosen yet) for a project row */
  const choice = async (p) => ((await ownerForces(p.owner_id)) ? 'yes' : p.data.music === 'yes' || p.data.music === 'no' ? p.data.music : null);
  async function requireChoice(p) {
    const c = await choice(p);
    if (!c) throw err(409, 'Choose background music first: Yes or No (Video Maker, above the render button).');
    if (c === 'yes' && !(await available())) throw err(409, 'Background music is Yes, but no song is uploaded yet. Add it on the Auto Post page, or choose No.');
    return c;
  }
  /** what the render PC needs for one job */
  async function forJob(p) {
    const c = (await choice(p)) || 'no';
    const s = c === 'yes' ? await song() : null;
    return { enabled: c === 'yes', song: s?.path ? { url: await store.downloadUrl(s.path, null, 3600), at: s.at, type: s.type, name: s.name } : null };
  }
  const fromPc = (m) => metaSet('pcMusic', { hasAudio: !!m?.hasAudio, title: String(m?.title || '').slice(0, 120), at: now() });

  return { part, view, save, remove, setAll, choice, requireChoice, forJob, ownerForces, fromPc };
}

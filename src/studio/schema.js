import { CLIP_NAMES, MOVING_CLIPS } from '../engine/animation.js';
import { CAMERA_PRESETS, CAMERA_MOVES, autoPreset } from '../engine/camera.js';
import { EXPRESSIONS } from '../engine/characters.js';
import { WORLD_TYPES, PROP_KINDS, LIGHTING } from '../engine/worlds.js';
import { actionDuration } from '../engine/timeline.js';
import { DURATIONS, VOICE_RATE, fitDurations, countWords } from './script.js';

// Story → structured 3D scene instructions. The AI (or the local director)
// produces JSON; validateProject() checks and repairs every field before the
// engine runs it. Text never reaches the renderer as "video": only validated
// instructions do.

export const SFX_NAMES = ['Door', 'Footsteps', 'Phone', 'Heartbeat', 'Thunder', 'Slam', 'Whoosh', 'Glass', 'Bell', 'Scream'];
export const TRANSITIONS = ['cut', 'fade'];
export const FORMATS = {
  '1080x1920': { w: 1080, h: 1920, label: '1080 × 1920 (9:16)' },
  '720x1280': { w: 720, h: 1280, label: '720 × 1280 (9:16)' },
  '1920x1080': { w: 1920, h: 1080, label: '1920 × 1080 (16:9)' },
  '1080x1080': { w: 1080, h: 1080, label: '1080 × 1080 (1:1)' },
};

export const uid = (p) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const str = (v, max = 400) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function speechSeconds(text) {
  const words = str(text).split(' ').filter(Boolean).length;
  return words ? Math.max(1.2, words / 2.6 + 0.4) : 0;
}

/**
 * Validate and repair a project. `ctx` = { characters: [appearance], worlds: [world], defaultWorldId }.
 * Returns { project, issues: [string] }. Never throws for bad AI data.
 */
export function validateProject(raw, ctx) {
  const issues = [];
  const p = raw && typeof raw === 'object' ? raw : {};
  const charIds = new Set((ctx.characters || []).map((c) => c.id));
  const byName = new Map((ctx.characters || []).map((c) => [c.name.toLowerCase(), c.id]));
  const worldIds = new Set((ctx.worlds || []).map((w) => w.id));
  const defaultWorld = worldIds.has(p.worldId) ? p.worldId : ctx.defaultWorldId;
  if (p.worldId && !worldIds.has(p.worldId)) issues.push(`Unknown world "${p.worldId}" replaced with the default world.`);

  const resolveChar = (id) => {
    if (charIds.has(id)) return id;
    const n = byName.get(String(id || '').toLowerCase());
    if (n) return n;
    return null;
  };

  const target = DURATIONS.includes(num(p.targetDuration)) ? num(p.targetDuration) : null;
  // Speech estimate before real voice clips exist (replaced by clip length later).
  const estimate = (text) => (target ? Math.max(1, countWords(text) / 2.6 + 0.1) : speechSeconds(text));
  const out = {
    id: str(p.id, 80) || uid('proj'),
    storyId: str(p.storyId, 80) || uid('story'),
    title: str(p.title, 120) || 'Untitled story',
    prompt: str(p.prompt, 2000),
    style: str(p.style, 40) || 'Story',
    worldId: defaultWorld,
    format: FORMATS[p.format] ? p.format : '1080x1920',
    fps: [24, 30, 60].includes(num(p.fps)) ? num(p.fps) : 30,
    cast: [],
    music: str(p.music, 30) || 'Suspense',
    musicVol: clamp(num(p.musicVol, 0.25), 0, 1),
    voiceVol: clamp(num(p.voiceVol, 1), 0, 1.5),
    sfxVol: clamp(num(p.sfxVol, 0.6), 0, 1),
    narratorVoice: str(p.narratorVoice, 80),
    voiceSpeed: clamp(num(p.voiceSpeed, target ? VOICE_RATE : 1), 0.7, 1.2),
    targetDuration: target,
    category: str(p.category, 30),
    status: p.status === 'done' ? 'done' : 'draft',
    captions: p.captions !== false,
    scenes: [],
    createdAt: num(p.createdAt, Date.now()),
    updatedAt: Date.now(),
  };

  (Array.isArray(p.cast) ? p.cast : []).forEach((c) => {
    const id = resolveChar(c?.characterId || c?.id || c);
    if (id && !out.cast.some((x) => x.characterId === id)) out.cast.push({ characterId: id, role: str(c?.role, 30) || 'cast', voiceId: str(c?.voiceId, 80) });
  });

  const scenes = Array.isArray(p.scenes) ? p.scenes.slice(0, 40) : [];
  if (!scenes.length) issues.push('The story had no scenes.');
  scenes.forEach((s, si) => {
    const scene = s && typeof s === 'object' ? s : {};
    const sid = str(scene.id, 60) || uid('scene');
    const env = worldIds.has(scene.environmentId) ? scene.environmentId : defaultWorld;
    if (scene.environmentId && !worldIds.has(scene.environmentId)) issues.push(`Scene ${si + 1}: unknown environment, using the project world.`);

    const characters = [];
    (Array.isArray(scene.characters) ? scene.characters : []).forEach((c) => {
      const id = resolveChar(c?.characterId);
      if (!id) {
        issues.push(`Scene ${si + 1}: character "${c?.characterId}" is not in the cast and was removed.`);
        return;
      }
      if (characters.some((x) => x.characterId === id)) return;
      if (!out.cast.some((x) => x.characterId === id)) out.cast.push({ characterId: id, role: 'cast', voiceId: '' });
      const pos = [clamp(num(c.position?.[0]), -70, 110), clamp(num(c.position?.[1] ?? c.position?.[2]), -70, 70)];
      const actions = [];
      (Array.isArray(c.actions) ? c.actions : []).slice(0, 20).forEach((a) => {
        let clip = String(a?.clip || a?.animation || '').toLowerCase().replace(/[^a-z]/g, '');
        if (clip === 'opendoor' || clip === 'open') clip = 'opendoor';
        if (!CLIP_NAMES.includes(clip)) {
          issues.push(`Scene ${si + 1}: unknown animation "${a?.clip}" replaced with idle.`);
          clip = 'idle';
        }
        const act = { clip, start: clamp(num(a.start), 0, 120) };
        if (a.duration != null) act.duration = clamp(num(a.duration, 2), 0.3, 60);
        if (Array.isArray(a.to)) act.to = [clamp(num(a.to[0]), -70, 110), clamp(num(a.to[1] ?? a.to[2]), -70, 70)];
        if (MOVING_CLIPS.has(clip) && !act.to) {
          issues.push(`Scene ${si + 1}: "${clip}" had no destination; it now walks 4m forward.`);
          act.to = [pos[0], pos[1] + 4];
        }
        if (a.face != null) act.face = num(a.face);
        if (a.angle != null) act.angle = num(a.angle);
        if (Array.isArray(a.lookAt)) act.lookAt = [num(a.lookAt[0]), num(a.lookAt[1] ?? a.lookAt[2])];
        if (a.object) act.object = str(a.object, 60);
        if (a.door) act.door = str(a.door, 60);
        actions.push(act);
      });
      characters.push({
        characterId: id,
        position: pos,
        rotation: num(c.rotation, 180) % 360,
        expression: EXPRESSIONS.includes(c.expression) ? c.expression : 'Neutral',
        hidden: !!c.hidden,
        actions,
      });
    });

    const objects = [];
    (Array.isArray(scene.objects) ? scene.objects : []).slice(0, 30).forEach((o) => {
      const kind = String(o?.kind || o?.type || '').toLowerCase().replace(/\s+/g, '_');
      if (!PROP_KINDS.includes(kind)) {
        issues.push(`Scene ${si + 1}: unknown prop "${o?.kind || o?.type}" skipped.`);
        return;
      }
      objects.push({
        id: str(o.id, 60) || uid('prop'),
        kind,
        name: str(o.name, 40) || kind,
        p: [num(o.p?.[0] ?? o.position?.[0]), num(o.p?.[1] ?? o.y, 0), num(o.p?.[2] ?? o.position?.[1])],
        r: num(o.r ?? o.rotation, 0),
        s: Array.isArray(o.s) ? o.s.map((v) => clamp(num(v, 1), 0.1, 10)) : [1, 1, 1],
        color: o.color || null,
        params: o.params && typeof o.params === 'object' ? o.params : {},
      });
    });
    // Actions that pick up a missing object are downgraded.
    characters.forEach((c) => c.actions.forEach((a) => {
      if (a.clip === 'pickup' && a.object && !objects.some((o) => o.id === a.object)) {
        issues.push(`Scene ${si + 1}: pick-up target "${a.object}" does not exist.`);
        delete a.object;
      }
    }));

    const dialogue = [];
    (Array.isArray(scene.dialogue) ? scene.dialogue : []).slice(0, 12).forEach((d) => {
      const id = resolveChar(d?.characterId);
      const text = str(d?.text, 300);
      if (!text) return;
      if (!id || !characters.some((c) => c.characterId === id)) {
        issues.push(`Scene ${si + 1}: line "${text.slice(0, 30)}…" had no on-screen speaker and became narration.`);
        scene.narration = { text: [scene.narration?.text, text].filter(Boolean).join(' ') };
        return;
      }
      dialogue.push({ characterId: id, text, start: clamp(num(d.start), 0, 120), duration: clamp(num(d.duration, estimate(text)), 0.5, 30), voiceId: str(d.voiceId, 80), clip: str(d.clip, 120) });
    });
    // De-overlap dialogue in order.
    dialogue.sort((a, b) => a.start - b.start);
    for (let i = 1; i < dialogue.length; i++) {
      const prev = dialogue[i - 1];
      if (dialogue[i].start < prev.start + prev.duration + 0.15) dialogue[i].start = +(prev.start + prev.duration + 0.15).toFixed(2);
    }

    let narration = null;
    if (scene.narration && (scene.narration.text || typeof scene.narration === 'string')) {
      const text = str(typeof scene.narration === 'string' ? scene.narration : scene.narration.text, 400);
      if (text) narration = { text, start: clamp(num(scene.narration.start), 0, 120), duration: clamp(num(scene.narration.duration, estimate(text)), 0.5, 40), voiceId: str(scene.narration.voiceId, 80), clip: str(scene.narration.clip, 120) };
    }

    // Scene must be long enough for everything in it.
    let needed = 1.5;
    dialogue.forEach((d) => (needed = Math.max(needed, d.start + d.duration + 0.4)));
    if (narration) needed = Math.max(needed, narration.start + narration.duration + 0.3);
    characters.forEach((c) => {
      let cursor = c.position;
      c.actions.forEach((a) => {
        const end = a.start + actionDuration(a, cursor);
        if (a.to) cursor = a.to;
        if (!['sit', 'idle', 'scared', 'sad', 'angry', 'dance', 'talk'].includes(a.clip) || a.duration) needed = Math.max(needed, end + 0.2);
      });
    });
    let duration = clamp(num(scene.duration, needed), 1, 60);
    if (duration < needed - 0.05 && !target) {
      issues.push(`Scene ${si + 1}: duration extended to ${needed.toFixed(1)}s to fit its dialogue and actions.`);
      duration = needed;
    }

    const cam = scene.camera && typeof scene.camera === 'object' ? scene.camera : {};
    const camera = {
      preset: CAMERA_PRESETS[cam.preset] ? cam.preset : null,
      move: CAMERA_MOVES[cam.move] ? cam.move : 'none',
      subject: resolveChar(cam.subject) || null,
      fov: cam.fov ? clamp(num(cam.fov, 45), 15, 90) : null,
      keyframes: (Array.isArray(cam.keyframes) ? cam.keyframes : [])
        .filter((k) => Array.isArray(k?.position) && Array.isArray(k?.target))
        .map((k) => ({ t: clamp(num(k.t), 0, duration), position: k.position.slice(0, 3).map((v) => num(v)), target: k.target.slice(0, 3).map((v) => num(v)), fov: clamp(num(k.fov, 45), 15, 90) })),
    };
    if (cam.preset && !camera.preset) issues.push(`Scene ${si + 1}: unknown camera preset "${cam.preset}".`);

    const lighting = { time: LIGHTING[scene.lighting?.time] ? scene.lighting.time : null, weather: ['clear', 'snow', 'fog'].includes(scene.lighting?.weather) ? scene.lighting.weather : null };
    const sfx = (Array.isArray(scene.sfx) ? scene.sfx : [])
      .map((x) => ({ name: SFX_NAMES.find((n) => n.toLowerCase() === String(x?.name || x).toLowerCase()), at: clamp(num(x?.at), 0, duration) }))
      .filter((x) => x.name);

    out.scenes.push({
      id: sid,
      duration: +duration.toFixed(2),
      location: str(scene.location, 60),
      environmentId: env,
      characters,
      objects,
      objectsRev: num(scene.objectsRev, 0),
      camera,
      lighting,
      dialogue,
      narration,
      sfx,
      transition: TRANSITIONS.includes(scene.transition) ? scene.transition : 'cut',
      caption: str(scene.caption, 80),
      highlight: str(scene.highlight, 24),
    });
  });
  out.scenes.forEach((s, i) => {
    if (!s.camera.preset && !s.camera.keyframes.length) s.camera.preset = autoPreset(s, i, out.scenes.length);
  });
  if (target) issues.push(...fitDurations(out));
  return { project: out, issues };
}

// ------------------------------------------------------------------ AI prompt

export function aiDirectorPrompt({ title, story, style, cast, world, sceneCount }) {
  return {
    system:
      'You are the director of a blocky 3D animated short (vertical video). Convert the story into STRICT JSON scene instructions for a 3D engine. ' +
      'Return ONLY JSON matching this shape: {"title":string,"scenes":[{"id":string,"duration":number,"location":string,' +
      '"characters":[{"characterId":string,"position":[x,z],"rotation":degrees,"expression":string,"actions":[{"clip":string,"start":seconds,"duration"?:seconds,"to"?:[x,z],"object"?:propId}]}],' +
      '"objects":[{"id":string,"kind":string,"position":[x,z]}],"camera":{"preset":string,"move":string,"subject":characterId},' +
      '"lighting":{"time":string},"dialogue":[{"characterId":string,"text":string,"start":seconds}],"narration":{"text":string,"start":seconds},' +
      '"sfx":[{"name":string,"at":seconds}],"transition":"cut"|"fade","caption":"2-4 word on-screen caption","highlight":"one word from caption"}]}. ' +
      `Allowed clips: ${CLIP_NAMES.join(', ')}. walk/run/enter/exit need "to". ` +
      `Allowed expressions: ${EXPRESSIONS.join(', ')}. Camera presets: ${Object.keys(CAMERA_PRESETS).join(', ')}. Camera moves: ${Object.keys(CAMERA_MOVES).join(', ')}. ` +
      `Lighting time: ${Object.keys(LIGHTING).join(', ')}. Prop kinds: ${PROP_KINDS.join(', ')}. SFX: ${SFX_NAMES.join(', ')}. ` +
      'Positions are meters RELATIVE to the location center (x right, z toward the viewer, keep within -8..8). Rotation 180 faces the viewer. ' +
      'Use ONLY the given characterIds and location names. Hook in the first 2 seconds, a twist at the end. Original story, no real brands or copyrighted characters.',
    user:
      `Title: ${title}\nStyle: ${style}\nTarget scenes: ${sceneCount}\n` +
      `Cast (characterId: name): ${cast.map((c) => `${c.id}: ${c.name}`).join('; ')}\n` +
      `World: ${world.name} (${world.type}). Locations: ${(world.locations || []).map((l) => `${l.name} (${l.kind})`).join('; ')}\n` +
      `Story:\n${story}`,
  };
}

/** AI positions are relative to a location; convert to world coordinates. */
export function anchorToWorld(rawProject, world) {
  const locs = world?.locations || [];
  const find = (name) => locs.find((l) => l.name.toLowerCase() === String(name || '').toLowerCase()) || locs.find((l) => String(name || '').toLowerCase().includes(l.name.toLowerCase().split(' ')[0])) || locs[0] || { x: 0, z: 0, name: 'Center' };
  (rawProject.scenes || []).forEach((s) => {
    const L = find(s.location);
    s.location = L.name;
    const off = (a) => (Array.isArray(a) ? [L.x + (Number(a[0]) || 0), L.z + (Number(a[1] ?? a[2]) || 0)] : a);
    (s.characters || []).forEach((c) => {
      c.position = off(c.position || [0, 0]);
      (c.actions || []).forEach((a) => {
        if (a.to) a.to = off(a.to);
        if (a.lookAt) a.lookAt = off(a.lookAt);
      });
    });
    (s.objects || []).forEach((o) => {
      const xz = off(o.position || [o.p?.[0] || 0, o.p?.[2] || 0]);
      o.p = [xz[0], 0, xz[1]];
      delete o.position;
    });
  });
  return rawProject;
}

// ------------------------------------------------------------------ local director

const VERBS = [
  [/\b(ran|runs|run|running|rushed|sprinted|chased|fled)\b/i, 'run'],
  [/\b(walked|walks|walk|went|goes|go|headed|strolled|followed|came)\b/i, 'walk'],
  [/\b(entered|enter|went inside|walked into|stepped into|into the)\b/i, 'enter'],
  [/\b(left the|exited|came out|stepped out|walked out)\b/i, 'exit'],
  [/\b(opened|open|unlocked)\b.*\bdoor\b|\bdoor\b.*\b(opened|creaked)\b/i, 'opendoor'],
  [/\b(picked up|grabbed|took|found)\b/i, 'pickup'],
  [/\b(sat|sits|sit|seated)\b/i, 'sit'],
  [/\b(stood up|got up)\b/i, 'stand'],
  [/\b(waved|waves|wave|said hi|hello)\b/i, 'wave'],
  [/\b(pointed|points|point)\b/i, 'point'],
  [/\b(looked around|searched|looked|watching|stared)\b/i, 'look'],
  [/\b(jumped|jumps|jump|leapt)\b/i, 'jump'],
  [/\b(turned around|turned)\b/i, 'turn'],
  [/\b(danced|dance|celebrated)\b/i, 'dance'],
];
const EMOTION_WORDS = [
  [/\b(scream|terrified|scared|afraid|horror|monster|ghost|shadow|dark)\b/i, 'Scared', 'scared'],
  [/\b(shocked|suddenly|couldn't believe|gasp|what\?!|twist|!{2,})\b/i, 'Shocked', 'shock'],
  [/\b(happy|laughed|smiled|yay|won|celebrat|best day)\b/i, 'Happy', 'happy'],
  [/\b(sad|cried|crying|alone|lost|nobody|empty)\b/i, 'Sad', 'sad'],
  [/\b(angry|mad|furious|yelled)\b/i, 'Angry', 'angry'],
  [/\b(tired|sleepy|yawn)\b/i, 'Tired', null],
  [/\b(worried|nervous|weird|strange)\b/i, 'Worried', null],
];
const PROP_WORDS = [[/\bphone\b/i, 'phone'], [/\bball\b/i, 'ball'], [/\bbook|note|letter\b/i, 'book'], [/\bkey\b/i, 'key'], [/\bflashlight|torch\b/i, 'flashlight'], [/\bgift|present\b/i, 'gift'], [/\bbox|package\b/i, 'box'], [/\bcup|coffee\b/i, 'cup'], [/\btrophy\b/i, 'trophy'], [/\bportal\b/i, 'portal']];
const SFX_WORDS = [[/\bdoor|knock\b/i, 'Door'], [/\bfootstep|walked|ran\b/i, 'Footsteps'], [/\bphone|rang|text\b/i, 'Phone'], [/\bheart\b/i, 'Heartbeat'], [/\bthunder|storm\b/i, 'Thunder'], [/\bslam|crash|bang\b/i, 'Slam'], [/\bsuddenly|teleport|portal|vanish\b/i, 'Whoosh'], [/\bglass|window broke\b/i, 'Glass'], [/\bbell|school\b/i, 'Bell'], [/\bscream\b/i, 'Scream']];

const SPEAKER_RE = /^([A-Z][a-zA-Z]+)\s*:\s*(.+)$/;

/**
 * Split a story into beats. Consecutive "Name: line" dialogue stays in one
 * beat; merged beats keep their parts on separate lines so the director can
 * still tell speakers and actions apart.
 */
export function storyBeats(story, max = 10) {
  const parts = String(story || '')
    .replace(/\r/g, '')
    .split(/\n+/)
    .flatMap((line) => (SPEAKER_RE.test(line.trim()) ? [line] : line.split(/(?<=[.!?])\s+(?=[A-Z"“])/)))
    .map((l) => l.trim())
    .filter((l) => l.length > 1);
  const beats = [];
  parts.forEach((p) => {
    const prev = beats[beats.length - 1];
    if (prev && SPEAKER_RE.test(p) && SPEAKER_RE.test(prev[prev.length - 1])) prev.push(p);
    else beats.push([p]);
  });
  let groups = beats;
  if (groups.length > max) {
    const per = Math.ceil(groups.length / max);
    groups = [];
    for (let i = 0; i < beats.length; i += per) groups.push(beats.slice(i, i + per).flat());
  }
  return groups.map((g) => g.join('\n'));
}

/**
 * Deterministic director used when no AI provider is connected (and as the
 * repair path when AI output is unusable). Produces the same JSON schema.
 */
export function localDirector({ title, story, style, cast, world, lines }) {
  const beats = Array.isArray(lines) && lines.length ? lines : storyBeats(story || title);
  const locs = world.locations || [{ name: 'Center', x: 0, z: 0 }];
  const hero = cast[0];
  const others = cast.slice(1);
  const firstName = (c) => c.name.toLowerCase().split(' ')[0];
  const scenes = [];
  let locIndex = 0;
  beats.forEach((beat, i) => {
    const raw = String(beat || '').slice(0, 600);
    const text = raw.replace(/\s*\n\s*/g, ' ').trim();
    const lower = text.toLowerCase();
    const named = cast.filter((c) => lower.includes(firstName(c)));
    const present = [hero, ...others.filter((c) => named.includes(c) || (i % 3 === 1 && others.indexOf(c) === 0))].filter(Boolean);
    const locHit = locs.find((l) => lower.includes(l.name.toLowerCase().split(' ')[0].toLowerCase()));
    if (locHit) locIndex = locs.indexOf(locHit);
    else if (/\b(inside|room|class|home|bed|hall)\b/i.test(text)) locIndex = Math.max(0, locs.findIndex((l) => l.kind === 'interior'));
    else if (i > 0 && i % 3 === 0) locIndex = (locIndex + 1) % locs.length;
    const L = locs[locIndex] || locs[0];

    // Parse each line/sentence: dialogue goes to its speaker, actions and
    // emotions go to the character named in that sentence (else the hero).
    const dialogue = [];
    const narrParts = [];
    const verbs = new Map();
    const emotions = new Map();
    let quoteSpeaker = null;
    const sentences = raw.split(/\n+/).flatMap((l) => (SPEAKER_RE.test(l.trim()) ? [l] : l.split(/(?<=[.!?])\s+(?=[A-Z"“])/))).map((l) => l.trim()).filter(Boolean);
    sentences.forEach((sentence) => {
      const sp = sentence.match(SPEAKER_RE);
      if (sp) {
        const who = cast.find((c) => firstName(c).startsWith(sp[1].toLowerCase())) || hero;
        dialogue.push({ characterId: who.id, text: sp[2].replace(/^["“]|["”]$/g, ''), start: 0.4 });
        return;
      }
      const sLower = sentence.toLowerCase();
      const subject = cast.filter((c) => sLower.includes(firstName(c))).sort((x, y) => sLower.indexOf(firstName(x)) - sLower.indexOf(firstName(y)))[0] || hero;
      const quote = sentence.match(/["“]([^"”]+)["”]/);
      if (quote) {
        dialogue.push({ characterId: subject.id, text: quote[1], start: 0.6 });
        quoteSpeaker = subject;
        const rest = sentence.replace(quote[0], '').trim();
        if (rest.length > 8) narrParts.push(rest);
      } else narrParts.push(sentence);
      const verb = VERBS.find(([re]) => re.test(sentence))?.[1];
      if (verb && !verbs.has(subject.id)) verbs.set(subject.id, verb);
      const emo = EMOTION_WORDS.find(([re]) => re.test(sentence));
      if (emo && !emotions.has(subject.id)) emotions.set(subject.id, emo);
    });
    [...dialogue.map((d) => d.characterId), ...verbs.keys()].forEach((id) => {
      const c = cast.find((x) => x.id === id);
      if (c && !present.includes(c)) present.push(c);
    });

    const sceneEmo = EMOTION_WORDS.find(([re]) => re.test(text));
    const prop = PROP_WORDS.find(([re]) => re.test(text))?.[1];
    const characters = present.map((c, ci) => {
      const side = ci === 0 ? -1.4 : 1.4 * ci;
      const emo = emotions.get(c.id) || (ci === 0 ? sceneEmo : null);
      return { characterId: c.id, position: [side, 0], rotation: ci === 0 ? 150 : 210, expression: emo?.[1] || (i === 0 ? 'Worried' : 'Neutral'), actions: [] };
    });
    const lead = characters[0];
    const objects = [];
    if (prop) objects.push({ id: `p${i}-${prop}`, kind: prop, position: [lead.position[0] + 1.6, 1.4] });
    characters.forEach((actor) => {
      const verb = verbs.get(actor.characterId);
      const emo = emotions.get(actor.characterId) || (actor === lead ? sceneEmo : null);
      if (verb === 'walk' || verb === 'run') {
        const end = [...actor.position];
        actor.position = [end[0] - 5, end[1] - 4];
        actor.actions.push({ clip: verb, start: 0.2, to: [end[0], end[1] + 0.5] });
      } else if (verb === 'enter') {
        actor.actions.push({ clip: 'walk', start: 0.2, to: [0, -4] }, { clip: 'enter', start: 2.6, to: [0, -6.5] });
      } else if (verb === 'exit') {
        actor.position = [0, -6.5];
        actor.actions.push({ clip: 'exit', start: 0.2, to: [0, -1] });
      } else if (verb === 'pickup' && objects.length && actor === lead) {
        actor.actions.push({ clip: 'walk', start: 0.2, to: [actor.position[0] + 1.2, 0.9] }, { clip: 'pickup', start: 1.4, object: objects[0].id });
      } else if (verb) {
        actor.actions.push({ clip: verb === 'pickup' ? 'look' : verb, start: 0.6 });
      } else if (actor !== lead && verbs.size) {
        actor.actions.push({ clip: 'look', start: 0.5 });
      }
      if (emo?.[2]) actor.actions.push({ clip: emo[2], start: verb ? 2.6 : 0.4 });
    });
    const narration = narrParts.length ? { text: narrParts.join(' ').slice(0, 300), start: 0.2 } : null;
    if (quoteSpeaker && !characters.some((c) => c.characterId === quoteSpeaker.id)) {
      characters.push({ characterId: quoteSpeaker.id, position: [1.6, 0], rotation: 210, expression: 'Neutral', actions: [] });
    }
    // Speakers face each other.
    if (characters.length >= 2) {
      characters[0].rotation = 120;
      characters[1].rotation = 240;
    }
    const words = text.replace(/["“”]/g, '').split(/\s+/).filter((w) => w.length > 3);
    const highlight = (words.sort((a, b) => b.length - a.length)[0] || '').replace(/[^A-Za-z]/g, '');
    const capWords = text.replace(/["“”]/g, '').split(/\s+/).slice(0, 4).join(' ');
    const sfx = SFX_WORDS.filter(([re]) => re.test(text)).slice(0, 2).map(([, name], k) => ({ name, at: 0.4 + k * 1.2 }));
    const nightish = /\b(night|dark|midnight|moon|haunt|ghost)\b/i.test(text) || style === 'Horror';
    scenes.push({
      id: `s${i + 1}`,
      location: L.name,
      characters,
      objects,
      camera: { preset: null, move: i === 0 ? 'push' : ['none', 'push', 'orbit', 'pan'][i % 4], subject: dialogue[0]?.characterId || lead.characterId },
      lighting: { time: nightish ? 'night' : i === beats.length - 1 && style === 'Story' ? 'sunset' : null },
      dialogue,
      narration,
      sfx,
      transition: i === 0 ? 'cut' : i % 3 === 0 ? 'fade' : 'cut',
      caption: capWords.toUpperCase(),
      highlight,
    });
  });
  return { title, scenes };
}

export function convertLegacyScenes(scenes) {
  return (scenes || []).map((s) => s.text || s.caption || '').filter(Boolean);
}

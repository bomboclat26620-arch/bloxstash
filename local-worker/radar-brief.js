// Radar -> Video Maker: maps ONE Radar video onto the project's own fields. Every field carries its origin:
//   "source"   = taken from the video's real data (title, channel, URL, thumbnail, metrics),
//   "inferred" = BlockViral's reading of that data (genre, hook pattern, structure, tone, cast, world),
//   "default"  = BlockViral's default when nothing could be inferred.
// The brief describes the TREND (concept, hook pattern, pacing) for an ORIGINAL story; the other creator's script,
// characters and title are never copied. The story writer receives it as inspiration only (story-writer.js).
import { DURATION } from './duration.js';

const GENRES = [
  ['Horror', /horror|scary|creepy|ghost|haunted|monster|zombie|night ?shift|backrooms|doors|nightmare/i],
  ['Mystery', /myster|secret|hidden|detective|who (stole|did)|clue|missing|truth/i],
  ['Rich vs poor', /\b(rich|poor|money|millionaire|billionaire|broke|gold|bank|expensive|cheap)\b/i],
  ['School', /school|class|teacher|student|homework|exam|principal/i],
  ['Funny', /funny|prank|troll|meme|lol|comedy|hilarious|noob/i],
  ['Family drama', /\b(mom|dad|family|adopted|sister|brother|parents|baby)\b/i],
  ['Love story', /love|crush|girlfriend|boyfriend|date|romance|wedding/i],
  ['Rule world', /in this (town|world|city)|everyone (is|can|has)|nobody can|if you|rule/i],
  ['Survival', /surviv|escape|trapped|disaster|tsunami|flood|last one/i],
  ['Superpower', /power|superhero|magic|wish|curse|became|turned into/i],
];
const HOOKS = [
  ['Rule world ("In this town…")', /in this (town|world|city)/i, 'Open with the rule of the world in the first line, then show who breaks it.'],
  ['Everyone-but-me contrast', /everyone .* (except|but) me|i('m| am) the only/i, 'Open on the hero being the one exception everyone else notices.'],
  ['Transformation ("I became…")', /\b(i|he|she) (became|turned into|got)/i, 'Open on the moment of change, then explain how it happened.'],
  ['Question hook', /\?$|^(what|why|how|who) /i, 'Open with the question the title asks and answer it only at the twist.'],
  ['POV situation', /^pov|\bpov\b/i, 'Open in the middle of the situation from the hero\'s point of view.'],
  ['Number / challenge', /\b\d+ (days|hours|years|ways)|challenge|for \d+/i, 'Open with the stakes and the countdown.'],
];
const TONE_OF = { Horror: 'Eerie', Mystery: 'Mysterious', Funny: 'Funny', 'Love story': 'Warm', 'Family drama': 'Dramatic', Survival: 'Dramatic' };

const o = (value, origin, note) => ({ value, origin, ...(note ? { note } : {}) });
const words = (t) => (String(t || '').toLowerCase().match(/[a-z][a-z']{2,}/g) || []);
const STOP = new Set('the and for you with this that are was but not his her she him they them from have has had what when who why how roblox video shorts short story stories new part full episode official vs'.split(' '));

export function radarBrief(r, lib, opts = {}) {
  const text = `${r.title} ${(r.tags || []).join(' ')} ${String(r.description || '').slice(0, 400)}`;
  const genre = GENRES.find(([, re]) => re.test(text));
  const hook = HOOKS.find(([, re]) => re.test(r.title || ''));
  const kw = [...new Set([...(r.tags || []).map((t) => String(t).toLowerCase()), ...words(r.title)].filter((w) => w.length > 2 && !STOP.has(w)))].slice(0, 10);
  // cast: hero + friend from the library (the user's own characters), world: the library world whose places match best
  const chars = lib.characters || [];
  const hero = chars.find((c) => c.role === 'hero') || chars[0], friend = chars.find((c) => c.role === 'friend' && c.id !== hero?.id) || chars.find((c) => c.id !== hero?.id);
  const worlds = lib.worlds || [];
  const scored = worlds.map((w) => ({ w, s: (w.locations || []).filter((l) => new RegExp(`\\b${String(l).toLowerCase().replace(/[^a-z ]/g, '')}\\b`, 'i').test(text)).length }));
  const bestWorld = scored.sort((a, b) => b.s - a.s)[0];
  const target = Math.max(DURATION.min, Math.min(DURATION.max, 55));
  const pattern = hook ? hook[0] : 'Story hook';
  const g = genre ? genre[0] : 'Story';
  const views = r.metrics?.views?.value;
  return {
    title: o(`${g === 'Story' ? 'New' : g} story${kw.length ? ': ' + kw.slice(0, 3).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') : ''}`.slice(0, 110), 'inferred', 'A working title for YOUR video built from the trend keywords (the source title is not reused); rename it freely.'),
    premise: o(`An original Roblox story inspired by the trend behind "${r.title}" (${r.channel}). Keep its concept (${g.toLowerCase()}) and ${pattern.toLowerCase()} pattern, with my own characters, events and twist. Do not copy the source video's script, characters or title.`, 'inferred'),
    mainIdea: o(`${g} story built on the "${pattern}" hook${kw.length ? `, around: ${kw.slice(0, 5).join(', ')}` : ''}.`, 'inferred'),
    hook: o(hook ? hook[2] : 'Open with the most surprising fact of the story in the first line (under 2 seconds), then show it.', hook ? 'inferred' : 'default', hook ? `Pattern read from the source title: ${hook[0]}` : 'No known hook pattern in the title.'),
    genre: o(g, genre ? 'inferred' : 'default'),
    tone: o(TONE_OF[g] || 'Rule world with a twist', genre ? 'inferred' : 'default'),
    direction: o(`Set up the situation fast, escalate with 2-3 planted details, end on a twist that pays off an early detail, then a line inviting comments.`, 'default'),
    structure: o('Hook (0-3 s) > setup (3-12 s) > rising conflict with dialogue (12-40 s) > twist (40-50 s) > payoff and comment prompt (50-55 s)', 'default', 'roblox-in-this-town story shape, fitted to the 50-60 s rule'),
    targetSeconds: o(target, 'default', `BlockViral rule: ${DURATION.min}-${DURATION.max} s${r.durationS ? `; source video length ${r.durationS} s` : ''}`),
    keywords: o(kw.join(', '), kw.length ? 'source' : 'default', 'From the source title and tags'),
    castIds: o([hero?.id, friend?.id].filter(Boolean), 'inferred', 'Your library\'s hero and friend; change them in Video Maker'),
    worldId: o(bestWorld?.w?.id || worlds[0]?.id, bestWorld?.s ? 'inferred' : 'default', bestWorld?.s ? 'Its places match words in the source' : 'Your first world'),
    inspiration: o(`Source: ${r.title} by ${r.channel}, published ${String(r.publishedAt || '').slice(0, 10)}${views != null ? `, ${views.toLocaleString('en-US')} views` : ''}${r.score?.value != null ? `, BlockViral viral score ${r.score.value}` : ''}. ${r.url}`, 'source'),
    ...(opts.note ? { note: o(String(opts.note).slice(0, 600), 'edited') } : {}),
  };
}

// Story-based environments (spec: "Automatic story-based map generation").
// analyzeStory(text) reads the approved story and writes an Environment Requirements Plan: every distinct location in
// order, the map type each one needs (one block, school, house, town, city), the props the story names in each one,
// and the environment each location uses. The same location type reuses the same environment ID, so a story that
// returns home gets its original house back. buildEnvironment(id) turns a plan entry into the world the 3D renderer
// draws (video-engine/templates/bloxstash-town). A type the renderer cannot draw yet falls back to the town and says so.
import { OBJECTS } from './interactions.js';
import { DEFAULT_WORLDS } from './library-defaults.js';
import { detectCreatures } from './creatures.js';

// rules in priority order: the first type that matches a sentence names that sentence's location
const RULES = [
  { type: 'one_block', re: /\b(one (small |floating )?block|single block|floating block|one (floating |small )?(platform|island)|on one block|entire world is (a |one )?(block|platform))\b/i },
  { type: 'school', re: /\b(school|classrooms?|teachers?|hallways?|lockers?|blackboards?|cafeteria|playground|principal|library|gym)\b/i },
  { type: 'house', re: /\b(house|home|living room|kitchen|bedroom|apartment|his room|her room|at home)\b/i },
  { type: 'city', re: /\b(city|skyscrapers?|downtown|subway|metro|traffic lights?)\b/i },
  { type: 'fantasy', re: /\b(castles?|kingdoms?|dragons?|wizards?|magical (forest|kingdom|world)|dungeons?|caves?|enchanted)\b/i },
  { type: 'underwater', re: /\b(underwater|under the sea|ocean floor|deep sea)\b/i },
  { type: 'town', re: /\b(town|village|town square|square|shops?|main street|street|market|park|bakery|town hall)\b/i },
];
// what the 3D renderer can draw today; other types fall back to the town and are reported
const RENDERABLE = { one_block: 'block', house: 'block', school: 'square', town: 'square', city: 'street' };
const DEFAULT_TYPE = 'town';

const sentences = (text) => String(text || '').split(/\n+|(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
const typeOf = (s) => { for (const r of RULES) if (r.re.test(s)) return r.type; return null; };
const propsIn = (s) => OBJECTS.filter((o) => o.re.test(s)).map((o) => o.kind);

export function analyzeStory(text) {
  const parts = sentences(text);
  const locations = [];
  let current = null;
  parts.forEach((s, i) => {
    const t = typeOf(s);
    if (t) {
      if (!current || current.type !== t) { current = { type: t, lines: [], props: new Set() }; locations.push(current); }
    } else if (!current) { current = { type: DEFAULT_TYPE, lines: [], props: new Set(), implicit: true }; locations.push(current); }
    current.lines.push(i);
    for (const k of propsIn(s)) current.props.add(k);
  });
  if (!locations.length) locations.push({ type: DEFAULT_TYPE, lines: [], props: new Set(), implicit: true });
  // one environment per map type: returning to a place reuses it
  const envs = new Map();
  const out = locations.map((l, n) => {
    if (!envs.has(l.type)) envs.set(l.type, `env-${l.type.replace('_', '-')}`);
    return { id: `loc-${n + 1}`, environment: envs.get(l.type), type: l.type, lines: l.lines, props: [...l.props], implicit: !!l.implicit };
  });
  const reasons = [];
  const types = [...new Set(out.map((l) => l.type))];
  for (const t of types) {
    const to = RENDERABLE[t];
    if (!to) reasons.push(`${t}: no 3D renderer for this map type yet; the town layout is used and this is reported`);
  }
  const allProps = [...new Set(out.flatMap((l) => l.props))];
  return {
    version: 1,
    locations: out,
    environments: [...envs].map(([type, id]) => ({ id, type, renderer: RENDERABLE[type] || RENDERABLE[DEFAULT_TYPE], fallback: !RENDERABLE[type] })),
    props: allProps,
    reasons,
    dominant: out[0]?.type || DEFAULT_TYPE,
    creatures: detectCreatures(parts),
  };
}

const oneBlockWorld = (id) => ({
  id, name: 'One Floating Block', kind: 'block', locations: ['the block', 'the house'],
  // people stand on the grass in front of the house (the house footprint is z -5.25..0.25, x -3.25..3.25)
  spots: { hero: [0, 3.2], friend: [3.2, 2.6], crowd: [0, 1] },
  vignetteSpots: [[-4.5, 4.5], [4.5, 4.5], [-4, 1.5], [4, 1.5], [0, 5.5], [-5.5, -5.5], [5.5, -5.5]],
  plan: {
    id, name: 'One Floating Block', layout: 'block', sky: ['#5f9be0', '#dbe8f3'], ground: 'grass',
    buildings: [{ x: 0, z: -2.5, w: 6.5, h: 4.6, d: 5.5, wall: '#f3b48c', roof: '#2f3a56', face: 0 }],
    trees: [], lamps: [], benches: [],
    block: { width: 14, depth: 14, thickness: 2.4 },
  },
});
const houseWorld = (id) => ({ ...oneBlockWorld(id), id, name: 'Home on the Block', kind: 'house',
  plan: { ...oneBlockWorld(id).plan, id, name: 'Home on the Block', buildings: [{ x: 0, z: -1.5, w: 8, h: 6, d: 7, wall: '#f3b48c', roof: '#3c4a6b', face: 0 }] } });

/** the world the renderer draws for one environment: a floating block, a school, a town or a city */
export function buildEnvironment(env) {
  if (env.renderer === 'block') return env.type === 'house' ? houseWorld(env.id) : oneBlockWorld(env.id);
  const base = DEFAULT_WORLDS.find((w) => w.id === (env.type === 'school' ? 'school-square' : env.type === 'city' ? 'maple-street' : 'bloxstash-town')) || DEFAULT_WORLDS[0];
  return { ...base, id: env.id, name: `${base.name} (${env.type})` };
}

/** resolves the world for a project: "auto" builds it from the story, any other id is the saved library world */
export function resolveWorld(project, lib, script) {
  if (project.worldId && project.worldId !== 'auto') {
    const w = lib.worlds.find((x) => x.id === project.worldId);
    if (w) return { world: w, environmentPlan: null };
  }
  const plan = analyzeStory(`${project.premise || ''}\n${script || ''}`);
  const env = plan.environments.find((e) => e.type === plan.dominant) || plan.environments[0];
  const world = buildEnvironment(env);
  return { world: { ...world, creatures: plan.creatures }, environmentPlan: plan };
}

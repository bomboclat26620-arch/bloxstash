// Story creatures (spec: "Automatic monster and creature generation"). A creature is added only when the approved story
// names one. The same kind keeps one creature ID for the whole story (continuity: the same model in every scene). Size is
// relative to the places in the story: a giant monster is taller than the house on the block, a small creature stays small.
const KINDS = [
  { kind: 'giant-monster', label: 'Giant Monster', size: 6, color: '#4f8f5a', re: /\b((giant|huge|enormous|massive|towering) (monster|creature|beast|brute)s?|monsters?|beasts?)\b/i, sizeFromWord: true },
  { kind: 'dragon', label: 'Dragon', size: 6, color: '#b8432f', re: /\bdragons?\b/i },
  { kind: 'slime', label: 'Slime Creature', size: 1.6, color: '#5fd16a', re: /\bslimes?\b/i },
  { kind: 'ghost', label: 'Floating Ghost', size: 3, color: '#dfe7ff', re: /\b(ghosts?|spirits?|shadow creatures?|shadow monsters?|dark figures?)\b/i },
  { kind: 'alien', label: 'Alien Visitor', size: 2.4, color: '#7ee0c4', re: /\b(aliens?|extraterrestrials?|ufos?)\b/i },
];
const SIZE_WORDS = [[/\b(tiny|little|small|baby|mini)\b/i, 0.45], [/\b(giant|huge|enormous|massive|towering)\b/i, 1.5]];

/** the creatures a story names, in order of first appearance; one entry per kind */
export function detectCreatures(lines) {
  const found = new Map();
  lines.forEach((s, i) => {
    for (const k of KINDS) {
      if (!k.re.test(s)) continue;
      if (!found.has(k.kind)) {
        let size = k.size;
        for (const [re, f] of SIZE_WORDS) if (re.test(s)) { size = k.size * f; break; }
        found.set(k.kind, { id: `creature-${k.kind}`, kind: k.kind, label: k.label, size: +size.toFixed(2), color: k.color, lines: [] });
      }
      found.get(k.kind).lines.push(i);
    }
  });
  return [...found.values()];
}

/** where a creature stands in the environment: inside the block or the square, never inside a building */
export function creatureHome(worldPlan, index = 0) {
  if (worldPlan?.layout === 'block') return [[5.2, 0, 4.2], [-5.4, 0, 3.8]][index % 2];
  return [[-14 + index * 6, 0, -8], [16, 0, -9]][index % 2];
}

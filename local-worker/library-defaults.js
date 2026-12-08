// Default BloxStash character and world library (original designs; the user edits and extends it).
// Worlds use the hat-town building kit (see video-engine/templates/bloxstash-town/src/bx/world.ts).

// Classic Roblox Story Cinematic palette: warm peach, terracotta, sandy beige and cream walls; slate-blue,
// navy and brown roofs.
export const WALLS = ['#f3b48c', '#e08e6d', '#ecc9a0', '#f6d5b2', '#d98a6c', '#efc39a'];
export const ROOFS = ['#3c4a6b', '#2f3a56', '#4b5a7c', '#6b4a3a'];
export const OLD_WALLS = ['#e7c9a0', '#d9a98a', '#efe0bd', '#c7b48f', '#e6d2b5', '#b9c7a7'];
export const OLD_ROOFS = ['#9c4a3a', '#566a8c', '#7a5a3c', '#a2573f'];

function squareWorld({ id, name, signs, sky = ['#5f9be0', '#dbe8f3'], ground = 'cobble' }) {
  const b = [];
  // north row facing the camera (+z): the places the story names
  signs.forEach((s, i) => {
    const x = (i - (signs.length - 1) / 2) * 17;
    const hall = /HALL/.test(s.text);
    b.push({ x, z: i === Math.floor(signs.length / 2) ? -26 : -23, w: hall ? 15 : 13, h: hall ? 11 : 10 + (i % 2) * 4, d: 12, wall: s.wall || (hall ? '#f3b48c' : WALLS[(i + 1) % 6]), roof: s.roof || (hall ? '#2f3a56' : ROOFS[i % 4]), face: 0, kind: hall ? 'hall' : 'shop', sign: [s.text, s.bg || '#2f3b5c', s.fg || '#f6e7b8'] });
  });
  for (let i = 0; i < 4; i++) {
    b.push({ x: -36, z: -12 + i * 13, w: 12, h: 9 + (i % 2) * 2.5, d: 10, wall: WALLS[i], roof: ROOFS[i % 4], face: Math.PI / 2 });
    b.push({ x: 36, z: -12 + i * 13, w: 12, h: 10 - (i % 2) * 2, d: 10, wall: WALLS[(i + 2) % 6], roof: ROOFS[(i + 1) % 4], face: -Math.PI / 2 });
  }
  for (let i = 0; i < 5; i++) b.push({ x: -28 + i * 14, z: 34, w: 13, h: 9 + (i % 3) * 1.8, d: 10, wall: WALLS[(i + 3) % 6], roof: ROOFS[(i + 2) % 4], face: Math.PI });
  for (let i = 0; i < 6; i++) b.push({ x: -40 + i * 16, z: -48, w: 14, h: 13 + (i % 3) * 3, d: 12, wall: WALLS[i % 6], roof: ROOFS[i % 4], face: 0 });
  return {
    id, name, kind: 'square',
    locations: signs.map((s) => s.text),
    spots: { hero: [0, -4], friend: [4, -3.2], crowd: [0, -10] },
    plan: {
      id, name, layout: 'square', sky, ground, buildings: b,
      trees: [[-27, -10], [27, -10], [-27, 20], [27, 22], [-10, 26], [12, 27]],
      lamps: [[-8, -12], [8, -12], [-14, 10], [14, 10]],
      benches: [[-20, 6, Math.PI / 2], [21, 4, -Math.PI / 2]],
    },
  };
}

function streetWorld({ id, name, signs }) {
  const b = [];
  for (let i = 0; i < 7; i++) {
    const s = signs[i];
    b.push({ x: -45 + i * 15, z: -22, w: 12, h: 9 + (i % 3) * 2, d: 10, wall: WALLS[i % 6], roof: ROOFS[i % 4], face: 0, sign: s ? [s.text, s.bg || '#f6ead0', s.fg || '#8a3b22'] : undefined });
  }
  for (let i = 0; i < 6; i++) b.push({ x: -40 + i * 16, z: -44, w: 14, h: 13 + (i % 3) * 3, d: 12, wall: WALLS[(i + 1) % 6], roof: ROOFS[(i + 2) % 4], face: 0 });
  return {
    id, name, kind: 'street', locations: signs.map((s) => s.text),
    spots: { hero: [0, -6], friend: [4, -5.4], crowd: [0, -12] },
    plan: {
      id, name, layout: 'street', sky: ['#5f9be0', '#dbe8f3'], ground: 'asphalt', buildings: b,
      trees: [[-22, -16], [-7, -16], [8, -16], [23, -16]], lamps: [[-15, -15], [15, -15]], benches: [[-3, -15, 0]],
    },
  };
}

export const DEFAULT_WORLDS = [
  squareWorld({ id: 'bloxstash-town', name: 'BloxStash Town', signs: [{ text: 'BANK', bg: '#f2f2f2', fg: '#1f6b3a' }, { text: 'TOWN HALL' }, { text: 'CAFE', bg: '#f6ead0', fg: '#8a3b22' }] }),
  squareWorld({ id: 'school-square', name: 'School Square', signs: [{ text: 'LIBRARY', bg: '#2e3b33', fg: '#f5f1e6' }, { text: 'SCHOOL', bg: '#c0392b', fg: '#fff3d6' }, { text: 'GYM', bg: '#2f3b5c', fg: '#ffd23f' }], sky: ['#5f9be0', '#dbe8f3'] }),
  squareWorld({ id: 'rich-hill', name: 'Rich Hill', signs: [{ text: 'MANSION', bg: '#1d1d24', fg: '#ffd23f' }, { text: 'GOLD BANK', bg: '#ffd23f', fg: '#3a2a00' }, { text: 'MALL', bg: '#7c3aed', fg: '#ffffff' }], sky: ['#f29a62', '#ffd9b0'] }),
  streetWorld({ id: 'maple-street', name: 'Maple Street', signs: [{ text: 'BAKERY' }, { text: 'HOSPITAL', bg: '#ffffff', fg: '#d33a2c' }, null, { text: 'POLICE', bg: '#1e3a8a', fg: '#ffffff' }, null, { text: 'SHOP' }, null].filter((x) => x !== null).concat([]) }),
];

const L = (o) => ({ skin: '#e8b48f', shirt: '#7d8a99', pants: '#3d4352', hair: '#3b2a20', hat: '#a07c5b', hairStyle: 'short', ...o });
export const DEFAULT_CHARACTERS = [
  { id: 'milo', name: 'Milo', role: 'hero', personality: 'calm, honest, quietly smug', voice: 'am_puck', look: L({ skin: '#b57a52', shirt: '#f2c230', pants: '#2f3a56', hair: '#1e1714', hairStyle: 'short' }) },
  { id: 'nova', name: 'Nova', role: 'friend', personality: 'curious, suspicious, loyal', voice: 'af_heart', look: L({ skin: '#f0c7a2', shirt: '#3fae5a', pants: '#4a3f35', hair: '#d9752b', hairStyle: 'pony' }) },
  { id: 'mayor-bix', name: 'Mayor Bix', role: 'side', personality: 'pompous', voice: 'am_puck', look: L({ skin: '#d9a07c', shirt: '#6a3d8f', pants: '#2b2433', hair: '#9a9a9a', sash: '#e2b33c' }) },
  { id: 'baker-oda', name: 'Baker Oda', role: 'side', personality: 'cheerful', voice: 'af_heart', look: L({ skin: '#e9c09a', shirt: '#f4f1ea', pants: '#6b6f78', hair: '#6b5442', apron: '#ffffff' }) },
  { id: 'rex', name: 'Rex', role: 'side', personality: 'loud show-off', voice: 'am_puck', look: L({ skin: '#8d5a3b', shirt: '#c0392b', pants: '#1e1e28', hair: '#151515', hairStyle: 'messy' }) },
];

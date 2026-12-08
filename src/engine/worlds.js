import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mesh, rng, hashSeed } from './cache.js';

// Procedural blocky worlds. A world is saved as plain JSON: a list of object
// descriptors {id, kind, name, p, r, s, color, params}. The builder turns
// each descriptor into real geometry. Editing a world edits descriptors, so
// the same world can be saved, reloaded and reused across stories.

export const WORLD_TYPES = ['town', 'city', 'school', 'mansion', 'house', 'hospital', 'apartments', 'street', 'park', 'mall', 'police', 'village', 'forest', 'backrooms', 'space'];
export const WORLD_LABELS = {
  town: 'Town', city: 'City', school: 'School', mansion: 'Mansion', house: 'House', hospital: 'Hospital',
  apartments: 'Apartments', street: 'Street', park: 'Park', mall: 'Shopping Mall', police: 'Police Station',
  village: 'Village', forest: 'Forest', backrooms: 'Backrooms', space: 'Space Base',
};

/** Old BlockViral world names map onto the new generators. */
export const LEGACY_WORLD_MAP = {
  'Living Room': ['house', 'day'], School: ['school', 'day'], Bedroom: ['house', 'night'], Street: ['street', 'sunset'],
  Space: ['space', 'night'], Backrooms: ['backrooms', 'day'], Christmas: ['village', 'snow'], 'Haunted House': ['mansion', 'night'],
  Forest: ['forest', 'day'], Office: ['city', 'day'],
};

export const PROP_KINDS = ['box', 'phone', 'ball', 'book', 'cup', 'key', 'flashlight', 'gift', 'backpack', 'chair', 'table', 'bench', 'tree', 'car', 'police_car', 'streetlight', 'sign', 'bin', 'hydrant', 'fence', 'bed', 'sofa', 'tv', 'desk', 'door', 'wall', 'flower_bed', 'trophy', 'portal'];
/** Props a character can pick up and carry in a hand. */
export const HANDHELD = new Set(['phone', 'ball', 'book', 'cup', 'key', 'flashlight', 'gift', 'box', 'trophy', 'backpack']);

const PALETTES = {
  walls: ['#f5e6c8', '#fde68a', '#bfdbfe', '#fecaca', '#d9f99d', '#e9d5ff', '#fed7aa', '#e2e8f0', '#c7d2fe', '#a7f3d0'],
  roofs: ['#b91c1c', '#1d4ed8', '#374151', '#7c2d12', '#065f46', '#6d28d9'],
  cars: ['#ef4444', '#2563eb', '#f59e0b', '#10b981', '#f8fafc', '#111827', '#ec4899', '#8b5cf6'],
};

let idCounter = 0;
const oid = (kind) => `${kind}-${(++idCounter).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

function O(kind, x, z, opts = {}) {
  return {
    id: opts.id || oid(kind),
    kind,
    name: opts.name || defaultName(kind, opts),
    p: [x, opts.y || 0, z],
    r: opts.r || 0,
    s: opts.s || [1, 1, 1],
    color: opts.color || null,
    params: opts.params || {},
  };
}

function defaultName(kind, opts) {
  if (opts.params?.label) return opts.params.label;
  return kind.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

// --------------------------------------------------------------- generators

/**
 * Generate a world description. Deterministic for (type, seed, options).
 * Returns { id, name, type, seed, lighting, sky, ground, objects, locations }.
 */
export function generateWorld(type, seed = Date.now(), opts = {}) {
  const t = WORLD_TYPES.includes(type) ? type : 'town';
  const R = rng(hashSeed(t + ':' + seed));
  const ctx = { R, objects: [], locations: [], snow: opts.weather === 'snow' };
  const add = (o) => (ctx.objects.push(o), o);
  const loc = (name, x, z, kind = 'exterior', facing = 0) => ctx.locations.push({ name, x, z, kind, facing });
  const ground = { town: '#6fae5b', city: '#7c8590', school: '#6fae5b', mansion: '#5fa35a', house: '#6fae5b', hospital: '#7fb069', apartments: '#7c8590', street: '#6fae5b', park: '#5fae4f', mall: '#8a939c', police: '#7c8590', village: '#79b35f', forest: '#4f8f3f', backrooms: '#c9b458', space: '#9a8f86' }[t];
  add(O('ground', 0, 0, { name: 'Baseplate', color: ctx.snow ? '#f8fafc' : ground, params: { w: 140, d: 140 } }));

  GEN[t](ctx, add, loc);

  if (!ctx.locations.length) loc('Center', 0, 0);
  const time = opts.time || { space: 'night', backrooms: 'day' }[t] || 'day';
  return {
    id: opts.id || 'world-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    name: opts.name || WORLD_LABELS[t],
    type: t,
    seed,
    lighting: { time: time === 'snow' ? 'day' : time, weather: ctx.snow ? 'snow' : opts.weather || 'clear' },
    objects: ctx.objects,
    locations: ctx.locations,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

function roadGrid(ctx, add, { xs = [0], zs = [0], len = 120, width = 8 }) {
  xs.forEach((x) => {
    add(O('road', x, 0, { name: 'Road N-S', r: 90, params: { len, width } }));
    add(O('sidewalk', x - width / 2 - 1.2, 0, { r: 90, params: { len, width: 2.4 } }));
    add(O('sidewalk', x + width / 2 + 1.2, 0, { r: 90, params: { len, width: 2.4 } }));
  });
  zs.forEach((z) => {
    add(O('road', 0, z, { name: 'Road E-W', params: { len, width } }));
    add(O('sidewalk', 0, z - width / 2 - 1.2, { params: { len, width: 2.4 } }));
    add(O('sidewalk', 0, z + width / 2 + 1.2, { params: { len, width: 2.4 } }));
  });
  xs.forEach((x) => zs.forEach((z) => add(O('crosswalk', x, z + width / 2 + 0.8, { params: { width } }))));
}

function streetFurniture(ctx, add, { along = 'x', at = 0, from = -50, to = 50, step = 14, side = 1 }) {
  for (let v = from; v <= to; v += step) {
    const x = along === 'x' ? v : at + side * 5.6;
    const z = along === 'x' ? at + side * 5.6 : v;
    add(O('streetlight', x, z, { r: along === 'x' ? (side > 0 ? 180 : 0) : side > 0 ? -90 : 90 }));
    if (ctx.R() < 0.35) add(O(ctx.R() < 0.5 ? 'bin' : 'hydrant', x + 1.4, z + 0.3));
  }
}

function parkedCars(ctx, add, { along = 'x', at = 0, from = -45, to = 45, count = 4 }) {
  for (let i = 0; i < count; i++) {
    const v = ctx.R.range(from, to);
    const side = ctx.R() < 0.5 ? -1 : 1;
    const x = along === 'x' ? v : at + side * 2.2;
    const z = along === 'x' ? at + side * 2.2 : v;
    add(O('car', x, z, { r: along === 'x' ? (side > 0 ? 180 : 0) : side > 0 ? 90 : -90, color: ctx.R.pick(PALETTES.cars) }));
  }
}

function trees(ctx, add, n, area, avoid = () => false) {
  let tries = 0;
  for (let i = 0; i < n && tries < n * 20; tries++) {
    const x = ctx.R.range(area[0], area[1]);
    const z = ctx.R.range(area[2], area[3]);
    if (avoid(x, z)) continue;
    add(O('tree', x, z, { params: { h: ctx.R.range(4, 7), style: ctx.R() < 0.4 ? 'pine' : 'round', snow: ctx.snow } }));
    i++;
  }
}

function houseRow(ctx, add, { z, side, xs, label }) {
  xs.forEach((x, i) => {
    add(O('house', x, z, {
      r: side > 0 ? 180 : 0,
      color: ctx.R.pick(PALETTES.walls),
      name: `${label || 'House'} ${i + 1}`,
      params: { w: ctx.R.range(8, 10), d: 8, roof: ctx.R.pick(PALETTES.roofs), snow: ctx.snow },
    }));
    add(O('fence', x, z - side * 5.5, { r: 0, params: { len: 9 } }));
    if (ctx.R() < 0.6) add(O('tree', x + 6, z - side * 2, { params: { h: 5, style: 'round', snow: ctx.snow } }));
  });
}

function shop(ctx, add, x, z, r, label, color) {
  return add(O('building', x, z, { r, name: label, color, params: { w: 11, d: 9, floors: 1, sign: label.toUpperCase(), awning: ctx.R.pick(['#ef4444', '#2563eb', '#10b981', '#f59e0b']), shopfront: true } }));
}

function interiorSet(ctx, add, loc, x, z, kind) {
  // Cut-away room (open toward +z) placed away from the street grid.
  const label = { living: 'Living Room', bedroom: 'Bedroom', classroom: 'Classroom', ward: 'Hospital Ward', office: 'Office', hall: 'Grand Hall', lobby: 'Police Lobby', mallhall: 'Mall Hall' }[kind];
  const floor = { living: '#b7793f', bedroom: '#a87c52', classroom: '#c9b28a', ward: '#dbe4ea', office: '#94a3b8', hall: '#e8dcc4', lobby: '#cbd5e1', mallhall: '#e5e7eb' }[kind];
  const wall = { living: '#fff3d6', bedroom: '#fbcfe8', classroom: '#bfdbfe', ward: '#f0fdfa', office: '#e0e7ff', hall: '#7f1d1d', lobby: '#dbeafe', mallhall: '#fef3c7' }[kind];
  add(O('floor', x, z, { name: label + ' Floor', color: floor, params: { w: 18, d: 14 } }));
  add(O('wall', x, z - 7, { name: label + ' Back Wall', color: wall, params: { w: 18, h: 6, d: 0.4, window: kind !== 'hall' } }));
  add(O('wall', x - 9, z, { name: label + ' Left Wall', r: 90, color: wall, params: { w: 14, h: 6, d: 0.4 } }));
  add(O('door', x + 9, z - 2, { name: label + ' Door', r: -90, params: { color: '#7c4a1e' } }));
  add(O('wall', x + 9, z - 5.2, { name: label + ' Right Wall', r: 90, color: wall, params: { w: 3.6, h: 6, d: 0.4 } }));
  add(O('wall', x + 9, z + 3.6, { name: label + ' Right Wall 2', r: 90, color: wall, params: { w: 6.8, h: 6, d: 0.4 } }));
  if (kind === 'living') {
    add(O('sofa', x - 3, z - 4.5, { color: '#2e6b7a' }));
    add(O('table', x - 3, z - 1.5, { params: { low: true } }));
    add(O('tv', x - 3, z + 4.8, { r: 180 }));
    add(O('bookshelf', x - 8.2, z - 3, { r: 90 }));
    add(O('lamp', x + 2, z - 5.5));
    add(O('rug', x - 3, z - 1.5, { color: '#ffd23f' }));
  } else if (kind === 'bedroom') {
    add(O('bed', x - 5, z - 4, { color: '#60a5fa' }));
    add(O('desk', x + 4, z - 5.6));
    add(O('chair', x + 4, z - 4.3, { r: 180 }));
    add(O('lamp', x - 1.5, z - 5.8));
    add(O('rug', x - 2, z, { color: '#f472b6' }));
  } else if (kind === 'classroom') {
    add(O('board', x, z - 6.7));
    add(O('desk', x, z - 4.8, { name: "Teacher's Desk", color: '#7c4a1e' }));
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      add(O('desk', x - 5 + c * 5, z - 1 + r * 3, { name: `Student Desk ${r * 3 + c + 1}`, params: { small: true } }));
      add(O('chair', x - 5 + c * 5, z + 0.3 + r * 3, { r: 180 }));
    }
    add(O('clock', x + 4, z - 6.7, { y: 4.4 }));
  } else if (kind === 'ward') {
    for (let i = 0; i < 3; i++) add(O('bed', x - 6 + i * 5, z - 4, { name: `Hospital Bed ${i + 1}`, color: '#e2e8f0', params: { hospital: true } }));
    add(O('desk', x + 5, z + 3, { name: 'Nurse Station', color: '#f8fafc' }));
  } else if (kind === 'office' || kind === 'lobby') {
    for (let i = 0; i < 3; i++) {
      add(O('desk', x - 5 + i * 5, z - 3, { params: { computer: true } }));
      add(O('chair', x - 5 + i * 5, z - 1.7, { r: 180 }));
    }
    if (kind === 'lobby') add(O('cell', x - 6, z + 3.5, { name: 'Holding Cell' }));
    add(O('plant', x + 7.5, z - 6));
  } else if (kind === 'hall') {
    add(O('rug', x, z - 1, { color: '#991b1b', params: { w: 5, d: 12 } }));
    add(O('chandelier', x, z - 1, { y: 5.4 }));
    add(O('sofa', x - 6, z - 4, { color: '#4c1d95' }));
    add(O('bookshelf', x + 7.8, z - 5.5, { r: -90 }));
    add(O('statue', x - 7, z + 4));
  } else if (kind === 'mallhall') {
    ['TOY WORLD', 'GAMES', 'FASHION'].forEach((s, i) => add(O('storefront', x - 6 + i * 6, z - 6.6, { name: s, params: { sign: s, color: ['#ef4444', '#2563eb', '#ec4899'][i] } })));
    add(O('fountain', x, z + 1));
    add(O('bench', x - 6, z + 3));
    add(O('bench', x + 6, z + 3));
  }
  loc(label, x, z - 1, 'interior', 0);
}

const GEN = {
  town(ctx, add, loc) {
    roadGrid(ctx, add, { xs: [0], zs: [0] });
    houseRow(ctx, add, { z: 14, side: 1, xs: [-38, -26, -14], label: 'House' });
    houseRow(ctx, add, { z: -14, side: -1, xs: [14, 26, 38], label: 'House' });
    shop(ctx, add, 14, 14, 180, 'Pizza Place', '#fde68a');
    shop(ctx, add, 27, 14, 180, 'Toy Shop', '#bfdbfe');
    shop(ctx, add, 40, 14, 180, 'Cafe', '#fecaca');
    add(O('building', -26, -16, { name: 'Town Hall', color: '#e2e8f0', params: { w: 16, d: 12, floors: 2, sign: 'TOWN HALL', columns: true } }));
    add(O('fountain', -12, -14));
    streetFurniture(ctx, add, { along: 'x', at: 0, side: 1 });
    streetFurniture(ctx, add, { along: 'x', at: 0, side: -1, from: -43 });
    parkedCars(ctx, add, { along: 'x', at: 0, count: 5 });
    add(O('sign', 6, 6, { name: 'Street Sign', params: { text: 'MAIN ST' } }));
    add(O('sign', -6, -6, { name: 'Stop Sign', params: { stop: true } }));
    trees(ctx, add, 18, [-60, 60, -60, 60], (x, z) => Math.abs(x) < 8 || Math.abs(z) < 8 || (Math.abs(z) < 24 && Math.abs(x) < 48));
    loc('Main Street', 0, 6, 'exterior');
    loc('Town Hall', -26, -6);
    loc('Pizza Place', 14, 6);
    loc('Houses', -26, 6);
    interiorSet(ctx, add, loc, 80, 0, 'living');
  },
  city(ctx, add, loc) {
    roadGrid(ctx, add, { xs: [-24, 24], zs: [0], width: 10 });
    const blocks = [[-48, -18], [0, -18], [48, -18], [-48, 18], [0, 18], [48, 18]];
    blocks.forEach(([bx, bz], i) => {
      for (let k = 0; k < 2; k++) {
        const floors = ctx.R.int(3, 9);
        add(O('building', bx - 8 + k * 16, bz, {
          r: bz > 0 ? 180 : 0,
          name: `Tower ${i * 2 + k + 1}`,
          color: ctx.R.pick(['#94a3b8', '#cbd5e1', '#64748b', '#a5b4fc', '#fcd34d', '#e2e8f0']),
          params: { w: 13, d: 12, floors, glass: ctx.R() < 0.5, sign: k === 0 && i % 2 === 0 ? ctx.R.pick(['BANK', 'HOTEL', 'NEWS', 'OFFICE']) : '' },
        }));
      }
    });
    streetFurniture(ctx, add, { along: 'x', at: 0, side: 1, step: 12 });
    streetFurniture(ctx, add, { along: 'x', at: 0, side: -1, step: 12 });
    parkedCars(ctx, add, { along: 'x', at: 0, count: 8 });
    add(O('bus_stop', 10, 7.2, { r: 180 }));
    add(O('sign', -18, 6.5, { params: { text: '5TH AVE' } }));
    add(O('traffic_light', -18, -6.5));
    add(O('traffic_light', 18, 6.5, { r: 180 }));
    loc('Downtown', 0, 6);
    loc('Bus Stop', 10, 5);
    interiorSet(ctx, add, loc, 80, 0, 'office');
  },
  school(ctx, add, loc) {
    roadGrid(ctx, add, { xs: [], zs: [18] });
    add(O('building', 0, -8, { name: 'School', color: '#fca5a5', params: { w: 34, d: 14, floors: 2, sign: 'BLOCKVILLE SCHOOL', columns: true } }));
    add(O('flagpole', -12, 4));
    add(O('court', 24, -4));
    add(O('playground', -26, -2));
    add(O('bus', 8, 15.6, { r: 0, color: '#facc15' }));
    for (let i = 0; i < 6; i++) add(O('bench', -10 + i * 4, 6, { r: 180 }));
    trees(ctx, add, 14, [-60, 60, -50, 12], (x, z) => (Math.abs(x) < 22 && z > -18 && z < 10) || (x > 12 && x < 36 && z > -14 && z < 6) || (x < -18 && x > -36 && z > -10 && z < 6));
    streetFurniture(ctx, add, { along: 'x', at: 18, side: -1 });
    loc('School Entrance', 0, 4);
    loc('Schoolyard', -10, 8);
    loc('Basketball Court', 24, 0);
    loc('Bus Stop', 8, 12);
    interiorSet(ctx, add, loc, 80, 0, 'classroom');
  },
  mansion(ctx, add, loc) {
    add(O('building', 0, -14, { name: 'Mansion', color: '#f1f5f9', params: { w: 30, d: 16, floors: 3, columns: true, roof: '#334155' } }));
    add(O('fountain', 0, 6, { params: { big: true } }));
    add(O('path', 0, 10, { r: 90, params: { len: 26, width: 4 } }));
    add(O('pool', 22, 4));
    add(O('gate', 0, 24));
    add(O('fence', -16, 24, { params: { len: 26 } }));
    add(O('fence', 16, 24, { params: { len: 26 } }));
    for (let i = 0; i < 8; i++) add(O('hedge', -26 + i * 7.4, -26, {}));
    add(O('car', -12, 12, { color: '#111827', name: 'Limo', params: { limo: true }, r: 90 }));
    trees(ctx, add, 16, [-60, 60, -60, 60], (x, z) => Math.abs(x) < 34 && z > -30 && z < 28);
    loc('Mansion Entrance', 0, -3);
    loc('Fountain', 0, 10);
    loc('Pool', 22, 10);
    loc('Front Gate', 0, 28);
    interiorSet(ctx, add, loc, 80, 0, 'hall');
  },
  house(ctx, add, loc) {
    add(O('house', 0, -6, { name: 'Family House', color: ctx.R.pick(PALETTES.walls), params: { w: 12, d: 10, roof: ctx.R.pick(PALETTES.roofs), garage: true, snow: ctx.snow } }));
    add(O('path', 0, 3, { r: 90, params: { len: 8, width: 2.2 } }));
    add(O('fence', -10, 8, { params: { len: 14 } }));
    add(O('fence', 10, 8, { params: { len: 14 } }));
    add(O('mailbox', 4, 8.5));
    add(O('car', 9, 2, { r: 90, color: ctx.R.pick(PALETTES.cars) }));
    add(O('road', 0, 14, { params: { len: 120, width: 8 } }));
    add(O('sidewalk', 0, 9.6, { params: { len: 120, width: 2.4 } }));
    houseRow(ctx, add, { z: -6, side: -1, xs: [-24, 24], label: 'Neighbour' });
    trees(ctx, add, 12, [-60, 60, -60, 4], (x, z) => Math.abs(x) < 32 && z > -16);
    add(O('flower_bed', -4, 1));
    loc('Front Yard', 0, 4);
    loc('Street', 0, 12);
    interiorSet(ctx, add, loc, 80, 0, 'living');
    interiorSet(ctx, add, loc, 80, 30, 'bedroom');
  },
  hospital(ctx, add, loc) {
    roadGrid(ctx, add, { xs: [], zs: [20] });
    add(O('building', 0, -6, { name: 'Hospital', color: '#f8fafc', params: { w: 30, d: 16, floors: 4, sign: 'HOSPITAL', cross: true } }));
    add(O('helipad', 26, -10));
    add(O('car', -8, 10, { name: 'Ambulance', color: '#f8fafc', params: { ambulance: true } }));
    add(O('car', -18, 10, { color: ctx.R.pick(PALETTES.cars) }));
    add(O('parking', -12, 10));
    trees(ctx, add, 10, [-60, 60, -50, 15], (x, z) => Math.abs(x) < 36 && z > -20 && z < 16);
    streetFurniture(ctx, add, { along: 'x', at: 20, side: -1 });
    loc('Hospital Entrance', 0, 5);
    loc('Ambulance Bay', -8, 13);
    interiorSet(ctx, add, loc, 80, 0, 'ward');
  },
  apartments(ctx, add, loc) {
    roadGrid(ctx, add, { xs: [], zs: [0] });
    [-30, -10, 10, 30].forEach((x, i) => {
      add(O('building', x, -16, { name: `Apartment ${i + 1}`, color: ctx.R.pick(['#fde68a', '#fecaca', '#c7d2fe', '#e2e8f0']), params: { w: 16, d: 12, floors: ctx.R.int(4, 7), balconies: true } }));
      add(O('building', x, 16, { r: 180, name: `Apartment ${i + 5}`, color: ctx.R.pick(['#fde68a', '#fecaca', '#c7d2fe', '#e2e8f0']), params: { w: 16, d: 12, floors: ctx.R.int(4, 7), balconies: true } }));
    });
    streetFurniture(ctx, add, { along: 'x', at: 0, side: 1 });
    streetFurniture(ctx, add, { along: 'x', at: 0, side: -1 });
    parkedCars(ctx, add, { along: 'x', at: 0, count: 6 });
    loc('Apartment Street', 0, 6);
    interiorSet(ctx, add, loc, 80, 0, 'living');
  },
  street(ctx, add, loc) {
    roadGrid(ctx, add, { xs: [], zs: [0] });
    houseRow(ctx, add, { z: 14, side: 1, xs: [-36, -24, -12, 0, 12, 24, 36], label: 'House' });
    shop(ctx, add, -20, -14, 0, 'Corner Store', '#fde68a');
    shop(ctx, add, 0, -14, 0, 'Arcade', '#c4b5fd');
    shop(ctx, add, 20, -14, 0, 'Bakery', '#fecaca');
    streetFurniture(ctx, add, { along: 'x', at: 0, side: 1 });
    streetFurniture(ctx, add, { along: 'x', at: 0, side: -1 });
    parkedCars(ctx, add, { along: 'x', at: 0, count: 5 });
    add(O('bus_stop', 30, -6.8));
    add(O('sign', 8, 6.4, { params: { text: 'MAPLE ST' } }));
    loc('Street', 0, 5);
    loc('Corner Store', -20, -5);
    loc('Arcade', 0, -5);
    interiorSet(ctx, add, loc, 80, 0, 'bedroom');
  },
  park(ctx, add, loc) {
    add(O('path', 0, 0, { params: { len: 80, width: 4 } }));
    add(O('path', 0, 0, { r: 90, params: { len: 80, width: 4 } }));
    add(O('fountain', 0, 0, { params: { big: true } }));
    add(O('pond', 20, 18));
    add(O('playground', -20, -18));
    for (let i = 0; i < 6; i++) add(O('bench', -30 + i * 12, 4, { r: 180 }));
    add(O('ice_cream', 16, -8));
    for (let i = 0; i < 10; i++) add(O('flower_bed', ctx.R.range(-40, 40), ctx.R.range(-40, 40)));
    trees(ctx, add, 40, [-64, 64, -64, 64], (x, z) => Math.abs(x) < 6 || Math.abs(z) < 6 || Math.hypot(x - 20, z - 18) < 10 || Math.hypot(x + 20, z + 18) < 10);
    streetFurniture(ctx, add, { along: 'x', at: 0, side: 1, step: 16 });
    loc('Fountain', 0, 8);
    loc('Playground', -20, -10);
    loc('Pond', 20, 10);
    interiorSet(ctx, add, loc, 80, 0, 'living');
  },
  mall(ctx, add, loc) {
    add(O('building', 0, -14, { name: 'Shopping Mall', color: '#e0e7ff', params: { w: 48, d: 20, floors: 2, sign: 'MEGA MALL', glass: true } }));
    add(O('parking', 0, 12, { params: { w: 50, d: 22 } }));
    for (let i = 0; i < 9; i++) if (ctx.R() < 0.65) add(O('car', -20 + i * 5, ctx.R() < 0.5 ? 8 : 16, { r: 0, color: ctx.R.pick(PALETTES.cars) }));
    add(O('road', 0, 28, { params: { len: 120, width: 8 } }));
    add(O('sign', 20, 24, { params: { text: 'MALL PARKING' } }));
    trees(ctx, add, 12, [-64, 64, -64, 64], (x, z) => Math.abs(x) < 32 && z > -28 && z < 32);
    loc('Mall Entrance', 0, -1);
    loc('Parking Lot', 0, 12);
    interiorSet(ctx, add, loc, 80, 0, 'mallhall');
  },
  police(ctx, add, loc) {
    roadGrid(ctx, add, { xs: [], zs: [16] });
    add(O('building', 0, -6, { name: 'Police Station', color: '#cbd5e1', params: { w: 26, d: 14, floors: 2, sign: 'POLICE', stripe: '#1d4ed8' } }));
    add(O('flagpole', 16, 4));
    for (let i = 0; i < 3; i++) add(O('police_car', -14 + i * 6, 8, { r: 0 }));
    add(O('parking', -8, 8));
    streetFurniture(ctx, add, { along: 'x', at: 16, side: -1 });
    trees(ctx, add, 10, [-60, 60, -50, 10], (x, z) => Math.abs(x) < 30 && z > -18);
    loc('Station Entrance', 0, 4);
    loc('Parking', -8, 12);
    interiorSet(ctx, add, loc, 80, 0, 'lobby');
  },
  village(ctx, add, loc) {
    add(O('path', 0, 0, { params: { len: 90, width: 5, dirt: true } }));
    add(O('path', 0, 0, { r: 90, params: { len: 90, width: 5, dirt: true } }));
    add(O('well', 0, 0));
    const spots = [[-16, -14], [16, -14], [-16, 14], [16, 14], [-34, -12], [34, 12], [-34, 14], [34, -14]];
    spots.forEach(([x, z], i) => add(O('house', x, z, { r: z > 0 ? 180 : 0, name: `Cottage ${i + 1}`, color: ctx.R.pick(['#f5e6c8', '#fde68a', '#fed7aa']), params: { w: 8, d: 7, roof: ctx.R.pick(['#7c2d12', '#065f46', '#b91c1c']), snow: ctx.snow, cottage: true } })));
    add(O('market_stall', 8, 5, { color: '#ef4444' }));
    add(O('market_stall', -8, 5, { color: '#2563eb' }));
    if (ctx.snow) {
      add(O('xmas_tree', 0, -8));
      add(O('gift', 1.6, -6.5, { color: '#ef4444' }));
      add(O('gift', -1.4, -6.4, { color: '#22c55e' }));
    }
    trees(ctx, add, 30, [-64, 64, -64, 64], (x, z) => Math.abs(x) < 7 || Math.abs(z) < 7 || spots.some(([sx, sz]) => Math.hypot(x - sx, z - sz) < 8));
    loc('Village Square', 0, 6);
    loc('Market', 0, 6);
    interiorSet(ctx, add, loc, 80, 0, 'living');
  },
  forest(ctx, add, loc) {
    add(O('path', 0, 0, { r: 90, params: { len: 120, width: 3.5, dirt: true } }));
    add(O('cabin', 10, -12));
    add(O('campfire', 2, -2));
    add(O('log', 4, 1));
    add(O('log', -1, -4, { r: 90 }));
    add(O('pond', -16, 14));
    for (let i = 0; i < 12; i++) add(O('rock', ctx.R.range(-50, 50), ctx.R.range(-50, 50), { params: { size: ctx.R.range(0.6, 2) } }));
    trees(ctx, add, 70, [-66, 66, -66, 66], (x, z) => Math.abs(x) < 4 || Math.hypot(x - 10, z + 12) < 9 || Math.hypot(x - 2, z + 2) < 6 || Math.hypot(x + 16, z - 14) < 9);
    loc('Campfire', 2, 3);
    loc('Cabin', 10, -4);
    loc('Forest Path', 0, 20);
    interiorSet(ctx, add, loc, 80, 0, 'bedroom');
  },
  backrooms(ctx, add, loc) {
    add(O('floor', 0, 0, { name: 'Carpet', color: '#b8a24a', params: { w: 70, d: 70 } }));
    for (let i = 0; i < 26; i++) {
      const horizontal = ctx.R() < 0.5;
      add(O('wall', ctx.R.int(-6, 6) * 5, ctx.R.int(-6, 6) * 5, { r: horizontal ? 0 : 90, color: '#e8d98a', params: { w: ctx.R.pick([5, 10, 15]), h: 5, d: 0.4 } }));
    }
    for (let x = -30; x <= 30; x += 10) for (let z = -30; z <= 30; z += 10) add(O('ceiling_light', x, z, { y: 5 }));
    loc('Hallway', 2, 2);
  },
  space(ctx, add, loc) {
    for (let i = 0; i < 14; i++) add(O('crater', ctx.R.range(-50, 50), ctx.R.range(-50, 50), { params: { r: ctx.R.range(1.5, 4) } }));
    add(O('rocket', 14, -10));
    add(O('dome', -10, -8));
    add(O('dome', -22, -2, { params: { small: true } }));
    add(O('flagpole', 4, 4));
    add(O('planet', -60, -70, { y: 40, params: { r: 18, color: '#f59e0b', ring: true } }));
    loc('Base', -6, 2);
    loc('Rocket Pad', 14, -2);
  },
};

// --------------------------------------------------------------- builder

/** Signs use canvas text textures; keep them per world so they are disposed. */
function textTexture(text, bg, fg, disposables, w = 512, h = 128) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);
  g.fillStyle = fg;
  g.font = `900 ${Math.round(h * 0.55)}px Inter, Arial, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(String(text).slice(0, 22), w / 2, h / 2 + 4, w - 20);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 });
  disposables.push(tex, m);
  return m;
}

/**
 * Build THREE objects for a world description.
 * Returns { group, objects: Map(id → Object3D), doors: [{id, pivot, world:Vector3}], lights: [] , dispose() }
 */
export function buildWorld(world, cache) {
  const group = new THREE.Group();
  group.name = world.name || 'World';
  const objects = new Map();
  const doors = [];
  const lamps = [];
  const disposables = [];
  for (const d of world.objects || []) {
    try {
      const obj = buildObject(d, cache, disposables, doors, lamps);
      group.add(obj);
      objects.set(d.id, obj);
    } catch (error) {
      console.error(`World object ${d.kind} (${d.id}) failed to build:`, error);
    }
  }
  group.updateMatrixWorld(true);
  doors.forEach((door) => door.pivot.getWorldPosition(door.world));
  return {
    group,
    objects,
    doors,
    lamps,
    dispose() {
      group.traverse((o) => {
        if (o.isMesh && o.userData.ownGeometry) o.geometry.dispose();
      });
      disposables.forEach((x) => x.dispose?.());
    },
  };
}

/** Rebuild one object in place after its descriptor changed. */
export function rebuildObject(built, d, cache) {
  const old = built.objects.get(d.id);
  const disposables = [];
  const doors = [];
  const obj = buildObject(d, cache, disposables, doors, built.lamps);
  if (old) {
    old.traverse((o) => o.isMesh && o.userData.ownGeometry && o.geometry.dispose());
    built.group.remove(old);
    built.doors = built.doors.filter((x) => x.id !== d.id);
  }
  built.group.add(obj);
  built.objects.set(d.id, obj);
  obj.updateMatrixWorld(true);
  doors.forEach((door) => {
    door.pivot.getWorldPosition(door.world);
    built.doors.push(door);
  });
  return obj;
}

export function applyTransform(obj, d) {
  obj.position.set(d.p[0], d.p[1] || 0, d.p[2]);
  obj.rotation.set(0, THREE.MathUtils.degToRad(d.r || 0), 0);
  obj.scale.set(d.s?.[0] || 1, d.s?.[1] || 1, d.s?.[2] || 1);
}

function buildObject(d, cache, disposables, doors, lamps) {
  const g = new THREE.Group();
  g.name = d.name || d.kind;
  g.userData.kind = 'worldObject';
  g.userData.descId = d.id;
  g.userData.objKind = d.kind;
  g.userData.paramsKey = JSON.stringify([d.kind, d.color, d.params]);
  const P = d.params || {};
  const M = (c, o) => cache.mat(c, o);
  const B = (w, h, dd, color, p, r, o) => mesh(g, cache.box(w, h, dd), M(color, o), p, r);
  const color = d.color;
  const glow = (c, i = 1.4) => M(c, { emissive: c, emissiveIntensity: i });
  const addDoor = (parent, x, y, z, w, h, col, rotY = 0) => {
    const pivot = new THREE.Group();
    pivot.name = 'DoorPivot';
    pivot.position.set(x - w / 2, y, z);
    pivot.rotation.y = rotY;
    parent.add(pivot);
    mesh(pivot, cache.box(w, h, 0.14), M(col), [w / 2, h / 2, 0]);
    mesh(pivot, cache.box(0.12, 0.12, 0.2), M('#facc15', { metalness: 0.4, roughness: 0.4 }), [w - 0.25, h * 0.48, 0.08]);
    pivot.userData.isDoor = true;
    doors.push({ id: d.id, pivot, world: new THREE.Vector3(), name: d.name });
    return pivot;
  };

  switch (d.kind) {
    case 'ground': {
      const m = B(P.w || 140, 1, P.d || 140, color || '#6fae5b', [0, -0.5, 0]);
      m.castShadow = false;
      break;
    }
    case 'floor':
      B(P.w || 10, 0.2, P.d || 10, color || '#b7793f', [0, 0.1, 0]).castShadow = false;
      break;
    case 'road': {
      const len = P.len || 100;
      const w = P.width || 8;
      B(len, 0.12, w, '#3f4450', [0, 0.06, 0]).castShadow = false;
      for (let x = -len / 2 + 2; x < len / 2; x += 6) B(2.6, 0.02, 0.25, '#facc15', [x, 0.13, 0]).castShadow = false;
      break;
    }
    case 'sidewalk':
      B(P.len || 100, 0.3, P.width || 2.4, '#c8ccd2', [0, 0.15, 0]).castShadow = false;
      break;
    case 'crosswalk':
      for (let i = -3; i < 4; i++) B(0.6, 0.02, 2.2, '#f8fafc', [i * 1.1, 0.14, 0]).castShadow = false;
      break;
    case 'path':
      B(P.len || 20, 0.08, P.width || 3, P.dirt ? '#a47148' : '#d6d3d1', [0, 0.04, 0]).castShadow = false;
      break;
    case 'parking': {
      const w = P.w || 22;
      const dd = P.d || 10;
      B(w, 0.1, dd, '#4b5563', [0, 0.05, 0]).castShadow = false;
      for (let x = -w / 2 + 2.5; x < w / 2; x += 5) B(0.15, 0.02, dd * 0.4, '#f8fafc', [x, 0.11, -dd * 0.2]).castShadow = false;
      break;
    }
    case 'building': {
      const w = P.w || 12;
      const dd = P.d || 10;
      const floors = P.floors || 1;
      const fh = 3.6;
      const h = floors * fh;
      const wallC = color || '#e2e8f0';
      B(w, h, dd, wallC, [0, h / 2, 0]);
      B(w + 0.4, 0.4, dd + 0.4, P.roof || '#475569', [0, h + 0.2, 0]);
      if (P.stripe) B(w + 0.05, 0.5, dd + 0.05, P.stripe, [0, 3.2, 0]);
      const win = P.glass ? glow('#7dd3fc', 0.15) : M('#93c5fd', { roughness: 0.2, metalness: 0.2 });
      const nWin = Math.max(2, Math.floor(w / 3));
      for (let f = 0; f < floors; f++) {
        for (let i = 0; i < nWin; i++) {
          const x = -w / 2 + (i + 0.5) * (w / nWin);
          if (f === 0 && Math.abs(x) < 1.8) continue;
          if (f === 0 && P.shopfront) continue;
          const y = f * fh + 2;
          B(P.glass ? w / nWin - 0.4 : 1.4, 1.6, 0.1, null, [x, y, dd / 2 + 0.02]).material = win;
          B(P.glass ? w / nWin - 0.4 : 1.4, 1.6, 0.1, null, [x, y, -dd / 2 - 0.02]).material = win;
          if (P.balconies && f > 0) B(2.4, 0.2, 1.2, '#64748b', [x, f * fh + 0.9, dd / 2 + 0.6]);
        }
        for (let i = 0; i < Math.max(1, Math.floor(dd / 4)); i++) {
          const z = -dd / 2 + (i + 0.5) * (dd / Math.max(1, Math.floor(dd / 4)));
          B(0.1, 1.6, 1.4, null, [w / 2 + 0.02, f * fh + 2, z]).material = win;
          B(0.1, 1.6, 1.4, null, [-w / 2 - 0.02, f * fh + 2, z]).material = win;
        }
      }
      if (P.shopfront) {
        B(w - 4, 2.2, 0.1, null, [-0.6 - 0.6, 1.6, dd / 2 + 0.03]).material = M('#bae6fd', { roughness: 0.1, metalness: 0.3 });
      }
      if (P.awning) B(w, 0.25, 1.8, P.awning, [0, 3.0, dd / 2 + 0.9], [0.2, 0, 0]);
      if (P.columns) for (let i = -2; i <= 2; i++) if (i) B(0.6, 3.4, 0.6, '#f8fafc', [i * 2.6, 1.7, dd / 2 + 1.2]);
      if (P.columns) B(14, 0.4, 2.6, '#f8fafc', [0, 3.5, dd / 2 + 1.1]);
      B(3.2, 0.25, 1.6, '#9ca3af', [0, 0.12, dd / 2 + 0.8]);
      addDoor(g, 0, 0.25, dd / 2 + 0.08, 1.6, 2.7, P.glass ? '#93c5fd' : '#7c4a1e');
      if (P.sign) {
        const sign = new THREE.Mesh(cache.box(Math.min(w - 1, P.sign.length * 0.9 + 2), 1.2, 0.2), textTexture(P.sign, P.cross ? '#ffffff' : '#111827', P.cross ? '#dc2626' : '#facc15', disposables));
        sign.position.set(0, P.awning ? 3.9 : Math.min(h - 0.8, 4.3), dd / 2 + 0.15);
        g.add(sign);
      }
      if (P.cross) {
        B(0.8, 2.6, 0.2, '#dc2626', [w / 2 - 3, h - 2, dd / 2 + 0.15]);
        B(2.6, 0.8, 0.2, '#dc2626', [w / 2 - 3, h - 2, dd / 2 + 0.15]);
      }
      break;
    }
    case 'house': {
      const w = P.w || 9;
      const dd = P.d || 8;
      const h = P.cottage ? 3.6 : 4.2;
      B(w, h, dd, color || '#fde68a', [0, h / 2, 0]);
      const roofC = P.roof || '#b91c1c';
      const slope = Math.atan2(2.4, dd / 2);
      const len = Math.hypot(2.4, dd / 2) + 0.5;
      B(w + 0.8, 0.3, len, roofC, [0, h + 1.2, dd / 4], [slope, 0, 0]);
      B(w + 0.8, 0.3, len, roofC, [0, h + 1.2, -dd / 4], [-slope, 0, 0]);
      if (P.snow) {
        B(w + 0.9, 0.18, len, '#f8fafc', [0, h + 1.42, dd / 4], [slope, 0, 0]);
        B(w + 0.9, 0.18, len, '#f8fafc', [0, h + 1.42, -dd / 4], [-slope, 0, 0]);
      }
      B(w - 0.2, 2.4, 0.2, color || '#fde68a', [0, h + 0.9, dd / 2 - 0.3]).scale.set(1, 1, 1);
      B(1, 2, 1, '#78350f', [w / 3, h + 2, -1]);
      [-w / 3, w / 3].forEach((x) => {
        B(1.4, 1.3, 0.1, null, [x, 2.4, dd / 2 + 0.03]).material = M('#93c5fd', { roughness: 0.2 });
        B(1.6, 0.15, 0.2, '#f8fafc', [x, 1.7, dd / 2 + 0.08]);
      });
      B(2.6, 0.2, 1.4, '#9ca3af', [0, 0.1, dd / 2 + 0.7]);
      addDoor(g, 0, 0.2, dd / 2 + 0.08, 1.4, 2.5, ['#7c4a1e', '#1d4ed8', '#166534', '#b91c1c'][Math.abs(hashSeed(d.id)) % 4]);
      if (P.garage) {
        B(5, 3.2, dd - 1, color || '#fde68a', [w / 2 + 2.5, 1.6, -0.5]);
        B(4, 2.6, 0.1, '#e5e7eb', [w / 2 + 2.5, 1.3, dd / 2 - 0.95]);
      }
      break;
    }
    case 'tree': {
      const h = P.h || 5;
      B(0.7, h * 0.45, 0.7, '#7c4a1e', [0, h * 0.225, 0]);
      if (P.style === 'pine') {
        mesh(g, cache.cone(2.0, h * 0.5, 6), M(P.snow ? '#e2f0e8' : '#166534'), [0, h * 0.55, 0]);
        mesh(g, cache.cone(1.5, h * 0.42, 6), M(P.snow ? '#f8fafc' : '#15803d'), [0, h * 0.82, 0]);
      } else {
        B(2.8, 2.4, 2.8, P.snow ? '#e2f0e8' : '#22a34a', [0, h * 0.62, 0]);
        B(2.0, 1.6, 2.0, P.snow ? '#f8fafc' : '#16a34a', [0.3, h * 0.62 + 1.6, -0.2]);
      }
      break;
    }
    case 'car': {
      const c = color || '#ef4444';
      const long = P.limo ? 7.2 : 4.4;
      B(long, 1.0, 2.1, c, [0, 0.85, 0], null, { roughness: 0.35, metalness: 0.3 });
      B(long * (P.limo ? 0.7 : 0.55), 0.85, 1.9, c, [-0.2, 1.75, 0], null, { roughness: 0.35, metalness: 0.3 });
      B(long * (P.limo ? 0.68 : 0.53), 0.65, 1.95, null, [-0.2, 1.75, 0]).material = M('#1e293b', { roughness: 0.1, metalness: 0.5 });
      [-1, 1].forEach((sx) => [-1, 1].forEach((sz) => mesh(g, cache.cylinder(0.42, 0.42, 0.35, 12), M('#111827'), [sx * long * 0.32, 0.42, sz * 1.0], [Math.PI / 2, 0, 0])));
      B(0.1, 0.3, 0.5, null, [long / 2 + 0.01, 0.95, 0.65]).material = glow('#fef9c3', 0.6);
      B(0.1, 0.3, 0.5, null, [long / 2 + 0.01, 0.95, -0.65]).material = glow('#fef9c3', 0.6);
      B(0.1, 0.3, 0.5, null, [-long / 2 - 0.01, 0.95, 0.65]).material = glow('#ef4444', 0.5);
      B(0.1, 0.3, 0.5, null, [-long / 2 - 0.01, 0.95, -0.65]).material = glow('#ef4444', 0.5);
      if (P.ambulance) {
        B(2.6, 2.2, 2.1, '#f8fafc', [-1, 1.5, 0]);
        B(1.4, 0.4, 0.05, '#dc2626', [-1, 1.8, 1.06]);
        B(0.4, 1.2, 0.05, '#dc2626', [-1, 1.8, 1.06]);
        B(0.4, 0.2, 1.2, null, [0, 2.7, 0]).material = glow('#ef4444');
      }
      break;
    }
    case 'police_car': {
      B(4.6, 1.0, 2.1, '#f8fafc', [0, 0.85, 0], null, { roughness: 0.35, metalness: 0.2 });
      B(2.6, 0.85, 1.9, '#111827', [-0.2, 1.75, 0]);
      B(4.62, 0.4, 2.12, '#111827', [0, 0.7, 0]);
      B(0.5, 0.25, 0.7, null, [-0.2, 2.3, 0.4]).material = glow('#ef4444');
      B(0.5, 0.25, 0.7, null, [-0.2, 2.3, -0.4]).material = glow('#3b82f6');
      [-1, 1].forEach((sx) => [-1, 1].forEach((sz) => mesh(g, cache.cylinder(0.42, 0.42, 0.35, 12), M('#111827'), [sx * 1.45, 0.42, sz * 1.0], [Math.PI / 2, 0, 0])));
      break;
    }
    case 'bus': {
      B(10, 3, 2.6, color || '#facc15', [0, 2, 0]);
      for (let i = 0; i < 5; i++) B(1.4, 1, 0.1, null, [-3.6 + i * 1.8, 2.6, 1.31]).material = M('#1e293b', { roughness: 0.1 });
      [-3.5, 3.5].forEach((x) => [-1.2, 1.2].forEach((z) => mesh(g, cache.cylinder(0.55, 0.55, 0.4, 12), M('#111827'), [x, 0.55, z], [Math.PI / 2, 0, 0])));
      break;
    }
    case 'streetlight': {
      B(0.25, 5.5, 0.25, '#374151', [0, 2.75, 0]);
      B(0.2, 0.2, 1.6, '#374151', [0, 5.5, 0.7]);
      const lamp = B(0.6, 0.3, 0.6, null, [0, 5.35, 1.4]);
      lamp.material = M('#fef08a', { emissive: '#fde047', emissiveIntensity: 0.3 });
      lamp.userData.lamp = true;
      lamps.push(lamp);
      break;
    }
    case 'traffic_light':
      B(0.25, 4.2, 0.25, '#374151', [0, 2.1, 0]);
      B(0.6, 1.6, 0.5, '#111827', [0, 4.6, 0]);
      B(0.35, 0.35, 0.1, null, [0, 5.1, 0.26]).material = glow('#ef4444');
      B(0.35, 0.35, 0.1, null, [0, 4.6, 0.26]).material = M('#713f12');
      B(0.35, 0.35, 0.1, null, [0, 4.1, 0.26]).material = M('#14532d');
      break;
    case 'sign': {
      B(0.15, 3, 0.15, '#6b7280', [0, 1.5, 0]);
      if (P.stop) {
        mesh(g, cache.cylinder(0.6, 0.6, 0.1, 8), textTexture('STOP', '#dc2626', '#ffffff', disposables, 256, 128), [0, 3.1, 0.05], [Math.PI / 2, 0, 0]);
      } else {
        const s = new THREE.Mesh(cache.box(2.4, 0.6, 0.08), textTexture(P.text || 'MAIN ST', '#15803d', '#ffffff', disposables));
        s.position.set(0, 3.1, 0);
        g.add(s);
      }
      break;
    }
    case 'bench':
      B(2.4, 0.15, 0.8, '#92400e', [0, 0.75, 0]);
      B(2.4, 0.6, 0.12, '#92400e', [0, 1.15, -0.36]);
      B(0.12, 0.75, 0.7, '#374151', [-1, 0.37, 0]);
      B(0.12, 0.75, 0.7, '#374151', [1, 0.37, 0]);
      break;
    case 'fence': {
      const len = P.len || 8;
      for (let x = -len / 2; x <= len / 2; x += 1) B(0.15, 1.1, 0.15, '#f8fafc', [x, 0.55, 0]);
      B(len, 0.12, 0.1, '#f8fafc', [0, 0.85, 0]);
      B(len, 0.12, 0.1, '#f8fafc', [0, 0.45, 0]);
      break;
    }
    case 'hedge':
      B(6, 1.6, 1.4, '#15803d', [0, 0.8, 0]);
      break;
    case 'bin':
      B(0.8, 1.1, 0.8, '#166534', [0, 0.55, 0]);
      B(0.9, 0.12, 0.9, '#14532d', [0, 1.15, 0]);
      break;
    case 'hydrant':
      B(0.5, 0.9, 0.5, '#dc2626', [0, 0.45, 0]);
      B(0.7, 0.15, 0.25, '#dc2626', [0, 0.6, 0]);
      break;
    case 'mailbox':
      B(0.15, 1.1, 0.15, '#6b7280', [0, 0.55, 0]);
      B(0.5, 0.45, 0.8, '#2563eb', [0, 1.3, 0]);
      break;
    case 'bus_stop':
      B(4, 0.15, 1.6, '#64748b', [0, 2.6, 0]);
      B(0.15, 2.6, 0.15, '#64748b', [-1.9, 1.3, -0.7]);
      B(0.15, 2.6, 0.15, '#64748b', [1.9, 1.3, -0.7]);
      B(3.8, 2.0, 0.08, null, [0, 1.4, -0.75]).material = M('#bae6fd', { opacity: 0.5, roughness: 0.1 });
      B(3, 0.15, 0.6, '#92400e', [0, 0.7, -0.4]);
      break;
    case 'flagpole':
      B(0.18, 7, 0.18, '#d1d5db', [0, 3.5, 0]);
      B(2, 1.2, 0.05, color || '#2563eb', [1, 6.3, 0]);
      break;
    case 'fountain': {
      const r = P.big ? 3.2 : 2.2;
      mesh(g, cache.cylinder(r, r, 0.8, 16), M('#cbd5e1'), [0, 0.4, 0]);
      mesh(g, cache.cylinder(r - 0.3, r - 0.3, 0.1, 16), M('#38bdf8', { roughness: 0.1 }), [0, 0.78, 0]);
      B(0.6, 2, 0.6, '#cbd5e1', [0, 1.4, 0]);
      mesh(g, cache.cylinder(0.9, 0.9, 0.3, 12), M('#cbd5e1'), [0, 2.4, 0]);
      break;
    }
    case 'pool':
      B(10, 0.2, 6, '#e2e8f0', [0, 0.1, 0]);
      B(9, 0.05, 5, null, [0, 0.22, 0]).material = M('#22d3ee', { roughness: 0.05 });
      break;
    case 'pond':
      mesh(g, cache.cylinder(6, 6, 0.06, 20), M('#38bdf8', { roughness: 0.05 }), [0, 0.04, 0]).castShadow = false;
      break;
    case 'gate':
      B(0.8, 4, 0.8, '#d1d5db', [-3, 2, 0]);
      B(0.8, 4, 0.8, '#d1d5db', [3, 2, 0]);
      for (let x = -2.4; x <= 2.4; x += 0.6) B(0.1, 3.2, 0.1, '#111827', [x, 1.6, 0]);
      B(6, 0.2, 0.15, '#111827', [0, 3.1, 0]);
      break;
    case 'playground':
      B(0.3, 3, 0.3, '#ef4444', [-2, 1.5, -1]);
      B(0.3, 3, 0.3, '#ef4444', [-2, 1.5, 1]);
      B(2, 0.2, 2.4, '#2563eb', [-2, 3, 0]);
      B(0.8, 0.15, 4, '#facc15', [-0.6, 1.6, 0], [0, 0, 0], {});
      g.children[g.children.length - 1].rotation.z = -0.6;
      B(0.2, 3.2, 0.2, '#22c55e', [3, 1.6, -1.5]);
      B(0.2, 3.2, 0.2, '#22c55e', [3, 1.6, 1.5]);
      B(0.2, 0.2, 3.2, '#22c55e', [3, 3.2, 0]);
      B(0.8, 0.1, 0.5, '#111827', [3, 1, -0.6]);
      B(0.8, 0.1, 0.5, '#111827', [3, 1, 0.6]);
      break;
    case 'court':
      B(16, 0.06, 10, '#ea580c', [0, 0.03, 0]).castShadow = false;
      B(0.2, 3.4, 0.2, '#e5e7eb', [-7.5, 1.7, 0]);
      B(0.1, 1, 1.4, '#f8fafc', [-7.3, 3.4, 0]);
      B(0.2, 3.4, 0.2, '#e5e7eb', [7.5, 1.7, 0]);
      B(0.1, 1, 1.4, '#f8fafc', [7.3, 3.4, 0]);
      break;
    case 'helipad':
      mesh(g, cache.cylinder(5, 5, 0.12, 24), M('#4b5563'), [0, 0.06, 0]).castShadow = false;
      B(0.5, 0.02, 3, '#f8fafc', [-1, 0.14, 0]);
      B(0.5, 0.02, 3, '#f8fafc', [1, 0.14, 0]);
      B(2, 0.02, 0.5, '#f8fafc', [0, 0.14, 0]);
      break;
    case 'ice_cream':
      B(3, 2, 2, '#f9a8d4', [0, 1, 0]);
      B(3.4, 0.3, 2.4, '#f8fafc', [0, 3, 0]);
      B(0.15, 1, 0.15, '#f8fafc', [-1.5, 2.5, 1]);
      B(0.15, 1, 0.15, '#f8fafc', [1.5, 2.5, 1]);
      break;
    case 'flower_bed':
      B(2.2, 0.3, 1.2, '#7c4a1e', [0, 0.15, 0]);
      ['#ef4444', '#facc15', '#ec4899', '#a855f7'].forEach((c, i) => B(0.3, 0.3, 0.3, c, [-0.75 + i * 0.5, 0.45, 0]));
      break;
    case 'well':
      mesh(g, cache.cylinder(1.4, 1.4, 1.2, 12), M('#9ca3af'), [0, 0.6, 0]);
      B(0.2, 2.6, 0.2, '#7c4a1e', [-1.2, 1.3, 0]);
      B(0.2, 2.6, 0.2, '#7c4a1e', [1.2, 1.3, 0]);
      B(3, 0.4, 2, '#b91c1c', [0, 2.7, 0]);
      break;
    case 'market_stall':
      B(3.4, 1, 1.6, '#92400e', [0, 0.5, 0]);
      B(3.8, 0.2, 2.2, color || '#ef4444', [0, 2.8, 0]);
      B(0.15, 2.8, 0.15, '#92400e', [-1.7, 1.4, 0.9]);
      B(0.15, 2.8, 0.15, '#92400e', [1.7, 1.4, 0.9]);
      ['#ef4444', '#facc15', '#22c55e'].forEach((c, i) => B(0.6, 0.4, 0.6, c, [-1 + i, 1.2, 0]));
      break;
    case 'xmas_tree':
      B(0.6, 1, 0.6, '#7c4a1e', [0, 0.5, 0]);
      mesh(g, cache.cone(2.2, 3, 8), M('#166534'), [0, 2.4, 0]);
      mesh(g, cache.cone(1.6, 2.4, 8), M('#15803d'), [0, 3.8, 0]);
      mesh(g, cache.cone(0.3, 0.6, 5), glow('#facc15'), [0, 5.3, 0]);
      for (let i = 0; i < 8; i++) mesh(g, cache.sphere(0.16, 6), glow(i % 2 ? '#ef4444' : '#3b82f6', 0.8), [Math.cos(i) * 1.5, 2 + (i % 4) * 0.6, Math.sin(i) * 1.5]);
      break;
    case 'cabin':
      B(8, 3.6, 6, '#92400e', [0, 1.8, 0]);
      for (let y = 0.4; y < 3.6; y += 0.6) B(8.2, 0.12, 6.2, '#78350f', [0, y, 0]);
      B(9, 0.3, 4.2, '#451a03', [0, 4.5, 1.6], [0.55, 0, 0]);
      B(9, 0.3, 4.2, '#451a03', [0, 4.5, -1.6], [-0.55, 0, 0]);
      addDoor(g, 0, 0, 3.05, 1.4, 2.5, '#451a03');
      break;
    case 'campfire':
      for (let i = 0; i < 4; i++) B(1.4, 0.25, 0.25, '#78350f', [0, 0.15, 0], [0, (i * Math.PI) / 4, 0]);
      mesh(g, cache.cone(0.5, 1.2, 6), glow('#f97316', 1.6), [0, 0.7, 0]);
      mesh(g, cache.cone(0.3, 0.8, 6), glow('#facc15', 1.8), [0, 0.6, 0.1]);
      break;
    case 'log':
      mesh(g, cache.cylinder(0.45, 0.45, 3, 10), M('#78350f'), [0, 0.45, 0], [0, 0, Math.PI / 2]);
      break;
    case 'rock': {
      const s = P.size || 1;
      B(s * 1.4, s, s * 1.2, '#6b7280', [0, s / 2, 0], [0, 0.4, 0]);
      break;
    }
    case 'wall': {
      const w = P.w || 10;
      const h = P.h || 5;
      B(w, h, P.d || 0.4, color || '#e5e7eb', [0, h / 2, 0]);
      if (P.window) B(3, 2, 0.1, null, [0, h * 0.55, (P.d || 0.4) / 2 + 0.02]).material = M('#93c5fd', { roughness: 0.1 });
      B(w, 0.3, (P.d || 0.4) + 0.06, '#f8fafc', [0, 0.15, 0]);
      break;
    }
    case 'door': {
      B(0.3, 3, 0.4, '#e5e7eb', [-0.85, 1.5, 0]);
      B(0.3, 3, 0.4, '#e5e7eb', [0.85, 1.5, 0]);
      B(2, 0.3, 0.4, '#e5e7eb', [0, 3.0, 0]);
      addDoor(g, 0, 0, 0, 1.4, 2.8, P.color || '#7c4a1e');
      break;
    }
    case 'sofa':
      B(4, 0.8, 1.6, color || '#2e6b7a', [0, 0.6, 0]);
      B(4, 1.0, 0.4, color || '#2e6b7a', [0, 1.4, -0.6]);
      B(0.4, 1.0, 1.6, color || '#2e6b7a', [-2, 1.0, 0]);
      B(0.4, 1.0, 1.6, color || '#2e6b7a', [2, 1.0, 0]);
      break;
    case 'table':
      B(P.low ? 2.4 : 2.6, 0.15, 1.4, color || '#92400e', [0, P.low ? 0.7 : 1.4, 0]);
      [-1, 1].forEach((x) => [-1, 1].forEach((z) => B(0.15, P.low ? 0.7 : 1.4, 0.15, color || '#78350f', [x * (P.low ? 1.05 : 1.15), (P.low ? 0.7 : 1.4) / 2, z * 0.55])));
      break;
    case 'chair':
      B(1.0, 0.15, 1.0, color || '#92400e', [0, 0.95, 0]);
      B(1.0, 1.1, 0.15, color || '#92400e', [0, 1.5, -0.45]);
      [-1, 1].forEach((x) => [-1, 1].forEach((z) => B(0.12, 0.95, 0.12, '#78350f', [x * 0.42, 0.47, z * 0.42])));
      break;
    case 'desk':
      B(P.small ? 2 : 3, 0.15, P.small ? 1.2 : 1.6, color || '#b45309', [0, 1.4, 0]);
      B(P.small ? 2 : 3, 1.3, 0.12, color || '#92400e', [0, 0.7, -(P.small ? 0.55 : 0.75)]);
      B(0.12, 1.4, P.small ? 1.2 : 1.6, '#78350f', [-(P.small ? 0.95 : 1.45), 0.7, 0]);
      B(0.12, 1.4, P.small ? 1.2 : 1.6, '#78350f', [P.small ? 0.95 : 1.45, 0.7, 0]);
      if (P.computer) {
        B(1.2, 0.8, 0.1, '#111827', [0, 2, -0.3]);
        B(1.05, 0.65, 0.02, null, [0, 2, -0.24]).material = glow('#38bdf8', 0.6);
      }
      break;
    case 'bed':
      B(2.6, 0.7, 4.4, '#78350f', [0, 0.35, 0]);
      B(2.4, 0.4, 4.2, P.hospital ? '#f8fafc' : '#f1f5f9', [0, 0.9, 0]);
      B(2.42, 0.42, 2.6, color || '#60a5fa', [0, 0.92, 0.7]);
      B(1.8, 0.3, 0.8, '#ffffff', [0, 1.2, -1.6]);
      B(2.6, 1.6, 0.2, '#78350f', [0, 0.8, -2.2]);
      break;
    case 'tv':
      B(3, 1.8, 0.2, '#111827', [0, 2.2, 0]);
      B(2.8, 1.6, 0.02, null, [0, 2.2, 0.11]).material = glow('#60a5fa', 0.5);
      B(2.6, 1.2, 0.8, '#78350f', [0, 0.6, 0]);
      break;
    case 'bookshelf':
      B(3, 4, 1, '#78350f', [0, 2, 0]);
      for (let s = 0; s < 3; s++) for (let i = 0; i < 6; i++) B(0.3, 0.9, 0.7, ['#ef4444', '#2563eb', '#16a34a', '#facc15', '#a855f7'][(i + s) % 5], [-1.1 + i * 0.42, 0.9 + s * 1.2, 0.1]);
      break;
    case 'lamp':
      B(0.15, 2.6, 0.15, '#374151', [0, 1.3, 0]);
      B(0.8, 0.6, 0.8, null, [0, 2.8, 0]).material = glow('#fef3c7', 0.7);
      break;
    case 'rug':
      B(P.w || 4, 0.04, P.d || 3, color || '#ffd23f', [0, 0.22, 0]).castShadow = false;
      break;
    case 'board':
      B(7, 3, 0.15, '#14532d', [0, 3.2, 0.1]);
      B(7.4, 3.4, 0.1, '#92400e', [0, 3.2, 0]);
      break;
    case 'clock':
      mesh(g, cache.cylinder(0.5, 0.5, 0.1, 16), M('#f8fafc'), [0, 0, 0.1], [Math.PI / 2, 0, 0]);
      B(0.06, 0.35, 0.02, '#111827', [0, 0.12, 0.17]);
      break;
    case 'cell':
      for (let x = -2; x <= 2; x += 0.5) B(0.1, 4, 0.1, '#6b7280', [x, 2, 2]);
      B(4.2, 0.2, 0.2, '#6b7280', [0, 4, 2]);
      B(0.2, 4, 4, '#94a3b8', [-2.1, 2, 0]);
      break;
    case 'plant':
      B(0.8, 0.8, 0.8, '#92400e', [0, 0.4, 0]);
      B(1.2, 1.4, 1.2, '#16a34a', [0, 1.5, 0]);
      break;
    case 'chandelier':
      B(2, 0.2, 2, '#facc15', [0, 0, 0], null, { metalness: 0.5, roughness: 0.4 });
      for (let i = 0; i < 6; i++) mesh(g, cache.sphere(0.18, 6), glow('#fef9c3', 1.2), [Math.cos(i) * 0.9, -0.3, Math.sin(i) * 0.9]);
      break;
    case 'statue':
      B(1.4, 1, 1.4, '#e5e7eb', [0, 0.5, 0]);
      B(0.8, 2.2, 0.6, '#d1d5db', [0, 2.1, 0]);
      B(0.7, 0.7, 0.7, '#d1d5db', [0, 3.6, 0]);
      break;
    case 'storefront':
      B(5, 4.5, 0.4, P.color || '#ef4444', [0, 2.25, 0]);
      B(4, 2.4, 0.1, null, [0, 1.6, 0.22]).material = M('#bae6fd', { roughness: 0.1 });
      {
        const s = new THREE.Mesh(cache.box(4.4, 0.8, 0.15), textTexture(P.sign || 'SHOP', '#111827', '#ffffff', disposables));
        s.position.set(0, 3.7, 0.25);
        g.add(s);
      }
      break;
    case 'ceiling_light':
      B(3, 0.1, 1, null, [0, 0, 0]).material = glow('#fefce8', 1.3);
      break;
    case 'crater':
      mesh(g, cache.cylinder(P.r || 2, (P.r || 2) * 0.7, 0.3, 14), M('#6b6460'), [0, 0.05, 0]).castShadow = false;
      break;
    case 'rocket':
      mesh(g, cache.cylinder(1.4, 1.4, 9, 14), M('#e5e7eb', { metalness: 0.3, roughness: 0.4 }), [0, 5.5, 0]);
      mesh(g, cache.cone(1.4, 3, 14), M('#dc2626'), [0, 11.5, 0]);
      [0, 1, 2].forEach((i) => B(0.2, 2.4, 1.6, '#dc2626', [Math.cos((i * 2 * Math.PI) / 3) * 1.4, 1.6, Math.sin((i * 2 * Math.PI) / 3) * 1.4], [0, -(i * 2 * Math.PI) / 3, 0]));
      break;
    case 'dome': {
      const r = P.small ? 3 : 5;
      const dome = mesh(g, new THREE.SphereGeometry(r, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), M('#bae6fd', { opacity: 0.55, roughness: 0.1 }), [0, 0, 0]);
      dome.userData.ownGeometry = true;
      B(r * 2.1, 0.3, r * 2.1, '#94a3b8', [0, 0.15, 0]);
      break;
    }
    case 'planet': {
      const p = mesh(g, cache.sphere(P.r || 14, 24), M(P.color || '#f59e0b'), [0, 0, 0]);
      p.castShadow = false;
      if (P.ring) mesh(g, cache.torus((P.r || 14) * 1.5, 0.6), M('#fde68a'), [0, 0, 0], [1.2, 0.3, 0]).castShadow = false;
      break;
    }
    case 'portal':
      mesh(g, cache.torus(1.6, 0.25), glow('#a855f7', 1.4), [0, 2, 0]);
      B(2.6, 2.6, 0.05, null, [0, 2, 0]).material = glow('#7c3aed', 0.9);
      break;
    // ---- small handheld / scene props
    case 'box':
      B(1, 1, 1, color || '#b45309', [0, 0.5, 0]);
      break;
    case 'gift':
      B(0.9, 0.8, 0.9, color || '#ef4444', [0, 0.4, 0]);
      B(0.95, 0.82, 0.2, '#facc15', [0, 0.41, 0]);
      B(0.2, 0.82, 0.95, '#facc15', [0, 0.41, 0]);
      break;
    case 'phone':
      B(0.35, 0.65, 0.08, '#111827', [0, 0.33, 0]);
      B(0.3, 0.55, 0.02, null, [0, 0.33, 0.05]).material = glow('#38bdf8', 0.7);
      break;
    case 'ball':
      mesh(g, cache.sphere(0.4, 12), M(color || '#f97316'), [0, 0.4, 0]);
      break;
    case 'book':
      B(0.6, 0.15, 0.8, color || '#2563eb', [0, 0.08, 0]);
      break;
    case 'cup':
      mesh(g, cache.cylinder(0.18, 0.15, 0.4, 10), M(color || '#f8fafc'), [0, 0.2, 0]);
      break;
    case 'key':
      mesh(g, cache.torus(0.12, 0.04), M('#facc15', { metalness: 0.6 }), [0, 0.12, 0]);
      B(0.06, 0.4, 0.04, '#facc15', [0, -0.15, 0]);
      break;
    case 'flashlight':
      mesh(g, cache.cylinder(0.1, 0.1, 0.6, 10), M('#111827'), [0, 0.3, 0]);
      mesh(g, cache.cylinder(0.14, 0.14, 0.1, 10), glow('#fef9c3', 1.4), [0, 0.62, 0]);
      break;
    case 'trophy':
      mesh(g, cache.cylinder(0.3, 0.12, 0.5, 10), M('#facc15', { metalness: 0.6, roughness: 0.3 }), [0, 0.65, 0]);
      B(0.5, 0.3, 0.5, '#78350f', [0, 0.15, 0]);
      break;
    case 'backpack':
      B(0.8, 0.9, 0.4, color || '#ef4444', [0, 0.45, 0]);
      break;
    default:
      B(1, 1, 1, color || '#a3a3a3', [0, 0.5, 0]);
  }
  mergeStatic(g);
  applyTransform(g, d);
  return g;
}

/**
 * Merge an object's static meshes by material: a house with 30 boxes becomes
 * a handful of draw calls. Doors and lamps stay separate so they animate.
 */
function mergeStatic(g) {
  const groups = new Map();
  const keep = [];
  g.children.slice().forEach((child) => {
    if (!child.isMesh || child.userData.lamp || child.material.map || child.userData.ownGeometry) {
      keep.push(child);
      return;
    }
    child.updateMatrix();
    const geom = child.geometry.index ? child.geometry.toNonIndexed() : child.geometry.clone();
    geom.applyMatrix4(child.matrix);
    const key = child.material.uuid;
    if (!groups.has(key)) groups.set(key, { material: child.material, list: [], cast: child.castShadow });
    groups.get(key).list.push(geom);
    g.remove(child);
  });
  groups.forEach(({ material, list, cast }) => {
    const merged = list.length === 1 ? list[0] : mergeGeometries(list, false);
    if (list.length > 1) list.forEach((x) => x.dispose());
    const m = new THREE.Mesh(merged, material);
    m.castShadow = cast;
    m.receiveShadow = true;
    m.userData.ownGeometry = true;
    g.add(m);
  });
}

/** Lighting presets for a time of day. */
export const LIGHTING = {
  day: { sky: '#8ec9f5', horizon: '#dff1ff', sun: '#fff7e6', sunI: 2.6, amb: 1.25, ground: '#6b7a5a', fog: 0.0035, lamps: 0.3 },
  sunset: { sky: '#f59e74', horizon: '#ffd6a5', sun: '#ffb070', sunI: 2.0, amb: 0.9, ground: '#5a4a3a', fog: 0.0045, lamps: 0.8 },
  night: { sky: '#0f1b3d', horizon: '#2a3a72', sun: '#b8c8ff', sunI: 1.15, amb: 1.0, ground: '#3a4566', fog: 0.005, lamps: 2.0 },
  indoor: { sky: '#cfd8e3', horizon: '#eef2f7', sun: '#ffffff', sunI: 1.8, amb: 1.4, ground: '#7a7a7a', fog: 0.002, lamps: 0.8 },
  spooky: { sky: '#2e1065', horizon: '#6d28d9', sun: '#d4c8ff', sunI: 1.1, amb: 0.9, ground: '#3b3355', fog: 0.01, lamps: 1.6 },
};

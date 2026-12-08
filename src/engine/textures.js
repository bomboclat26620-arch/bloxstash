import * as THREE from 'three';

// Procedural canvas textures for characters: painted faces (expressions,
// talking mouth shapes, blinks) and clothing (patterns, prints, wear marks).
// Every texture is generated once per unique key and shared by all engines.

export const FACE_STYLES = ['Classic', 'Cute', 'Cool', 'Freckles', 'Goofy', 'Tough'];
export const SHIRT_PATTERNS = ['Plain', 'Stripes', 'Floral', 'Plaid', 'Polka', 'Camo', 'Hearts'];
export const SHIRT_GRAPHICS = ['None', 'Star', 'Heart', 'Lightning', 'Smiley', 'Number', 'Pocket'];
export const PANTS_PATTERNS = ['Plain', 'Denim', 'Plaid', 'Shorts'];
export const WEAR_LEVELS = ['Clean', 'Marks', 'Messy'];

const cache = new Map();
const isBrowser = typeof document !== 'undefined';

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}
function texture(c, repeat = false) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
function memo(key, make) {
  let t = cache.get(key);
  if (!t) {
    t = make();
    cache.set(key, t);
  }
  return t;
}
function rand(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 100000) / 100000;
  };
}
function hash(text) {
  let h = 2166136261;
  for (const ch of String(text)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}
function shade(hex, amount) {
  const c = new THREE.Color(hex);
  const hsl = {};
  c.getHSL(hsl);
  c.setHSL(hsl.h, hsl.s, Math.max(0, Math.min(1, hsl.l + amount)));
  return '#' + c.getHexString();
}

// ------------------------------------------------------------------ faces

/**
 * Face decal for the front of the head. `mouth` is 0 (closed, expression
 * shape) to 3 (wide open, talking); `blink` closes the eyes.
 */
export function faceTexture({ style = 'Classic', eyeColor = '#111111', skin = '#FFD700', expression = 'Neutral', mouth = 0, blink = false }) {
  if (!isBrowser) return null;
  const key = `face:${style}:${eyeColor}:${skin}:${expression}:${mouth}:${blink ? 1 : 0}`;
  return memo(key, () => {
    const c = canvas(256, 256);
    const g = c.getContext('2d');
    drawFace(g, { style, eyeColor, skin, expression, mouth, blink });
    return texture(c);
  });
}

function drawFace(g, { style, eyeColor, skin, expression: e, mouth, blink }) {
  const ink = '#1b1410';
  g.lineCap = 'round';
  g.lineJoin = 'round';
  const eyeY = style === 'Cute' ? 112 : 108;
  const eyeDX = style === 'Cute' ? 50 : 46;

  // Cheeks / freckles / scars
  if (style === 'Cute' || e === 'Happy' || e === 'Shocked') {
    g.fillStyle = 'rgba(255, 105, 120, 0.35)';
    [-1, 1].forEach((s) => {
      g.beginPath();
      g.ellipse(128 + s * 74, 160, 20, 11, 0, 0, Math.PI * 2);
      g.fill();
    });
  }
  if (style === 'Freckles') {
    g.fillStyle = shade(skin, -0.28);
    const r = rand(7);
    [-1, 1].forEach((s) => {
      for (let i = 0; i < 7; i++) {
        g.beginPath();
        g.arc(128 + s * (58 + r() * 30), 148 + r() * 22, 2.6, 0, Math.PI * 2);
        g.fill();
      }
    });
  }
  if (style === 'Tough') {
    g.strokeStyle = shade(skin, -0.3);
    g.lineWidth = 4;
    g.beginPath();
    g.moveTo(178, 84);
    g.lineTo(196, 128);
    g.stroke();
    g.beginPath();
    g.moveTo(181, 100);
    g.lineTo(193, 96);
    g.moveTo(186, 112);
    g.lineTo(198, 108);
    g.stroke();
  }

  // Eyes
  const lidDrop = style === 'Cool' || e === 'Tired' ? 0.45 : 0;
  [-1, 1].forEach((s) => {
    const x = 128 + s * eyeDX;
    if (blink) {
      g.strokeStyle = ink;
      g.lineWidth = 6;
      g.beginPath();
      g.moveTo(x - 16, eyeY + 2);
      g.quadraticCurveTo(x, eyeY + 10, x + 16, eyeY + 2);
      g.stroke();
      return;
    }
    let rx = style === 'Cute' ? 18 : 13;
    let ry = style === 'Cute' ? 22 : 17;
    if (e === 'Shocked' || e === 'Scared') {
      rx += 4;
      ry += 5;
    }
    if (e === 'Happy' && style !== 'Cute') {
      // Happy closed-arc eyes
      g.strokeStyle = ink;
      g.lineWidth = 7;
      g.beginPath();
      g.moveTo(x - 15, eyeY + 6);
      g.quadraticCurveTo(x, eyeY - 14, x + 15, eyeY + 6);
      g.stroke();
      return;
    }
    if (style === 'Cute' || e === 'Shocked' || e === 'Scared') {
      g.fillStyle = '#ffffff';
      g.beginPath();
      g.ellipse(x, eyeY, rx + 5, ry + 5, 0, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = ink;
      g.lineWidth = 3;
      g.stroke();
    }
    g.fillStyle = style === 'Cute' ? eyeColor : ink;
    g.beginPath();
    g.ellipse(x + s * 1, eyeY + 2, rx * (e === 'Scared' ? 0.55 : 0.85), ry * (e === 'Scared' ? 0.55 : 0.9), 0, 0, Math.PI * 2);
    g.fill();
    if (style === 'Cute') {
      g.fillStyle = ink;
      g.beginPath();
      g.ellipse(x, eyeY + 4, rx * 0.45, ry * 0.5, 0, 0, Math.PI * 2);
      g.fill();
    }
    // highlights
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.arc(x - rx * 0.3, eyeY - ry * 0.35, Math.max(3, rx * 0.28), 0, Math.PI * 2);
    g.fill();
    g.beginPath();
    g.arc(x + rx * 0.3, eyeY + ry * 0.3, Math.max(1.5, rx * 0.12), 0, Math.PI * 2);
    g.fill();
    if (lidDrop) {
      g.fillStyle = skin;
      g.fillRect(x - rx - 8, eyeY - ry - 8, rx * 2 + 16, (ry * 2 + 8) * lidDrop);
      g.strokeStyle = ink;
      g.lineWidth = 5;
      g.beginPath();
      g.moveTo(x - rx - 3, eyeY - ry - 8 + (ry * 2 + 8) * lidDrop);
      g.lineTo(x + rx + 3, eyeY - ry - 8 + (ry * 2 + 8) * lidDrop);
      g.stroke();
    }
    if (style === 'Cute') {
      // lashes
      g.strokeStyle = ink;
      g.lineWidth = 4;
      for (let k = 0; k < 3; k++) {
        const a = -Math.PI / 2 + s * (0.55 + k * 0.32);
        g.beginPath();
        g.moveTo(x + Math.cos(a) * (rx + 4), eyeY + Math.sin(a) * (ry + 4));
        g.lineTo(x + Math.cos(a) * (rx + 13), eyeY + Math.sin(a) * (ry + 13));
        g.stroke();
      }
    }
  });

  // Brows
  const browTilt = { Angry: 0.42, Sad: -0.38, Worried: -0.34, Scared: -0.4, Shocked: 0.0, Tired: 0.06, Happy: -0.08, Neutral: 0 }[e] ?? 0;
  const browLift = e === 'Shocked' || e === 'Scared' ? -14 : e === 'Angry' ? 6 : 0;
  g.strokeStyle = ink;
  g.lineWidth = style === 'Tough' ? 11 : style === 'Cute' ? 5 : 8;
  [-1, 1].forEach((s) => {
    const x = 128 + s * eyeDX;
    const y = eyeY - 38 + browLift + (style === 'Goofy' && s > 0 ? -12 : 0);
    const dy = 10 * browTilt;
    g.beginPath();
    g.moveTo(x - 18 * s, y - dy);
    g.quadraticCurveTo(x, y - 6 - (style === 'Cute' ? 3 : 0), x + 18 * s, y + dy);
    g.stroke();
  });

  // Mouth
  const my = 176;
  g.lineWidth = 7;
  g.strokeStyle = ink;
  const openMouth = (w, h, opts = {}) => {
    g.fillStyle = '#5b1414';
    g.beginPath();
    if (opts.grin) {
      g.moveTo(128 - w, my - h * 0.35);
      g.quadraticCurveTo(128, my - h * 0.55, 128 + w, my - h * 0.35);
      g.quadraticCurveTo(128 + w * 0.8, my + h, 128, my + h);
      g.quadraticCurveTo(128 - w * 0.8, my + h, 128 - w, my - h * 0.35);
    } else g.ellipse(128, my, w, h, 0, 0, Math.PI * 2);
    g.fill();
    g.save();
    g.clip();
    if (opts.teeth !== false) {
      g.fillStyle = '#ffffff';
      g.fillRect(128 - w, my - h - 4, w * 2, h * 0.45);
    }
    g.fillStyle = '#ff6b81';
    g.beginPath();
    g.ellipse(128, my + h * 0.75, w * 0.62, h * 0.55, 0, 0, Math.PI * 2);
    g.fill();
    g.restore();
    g.lineWidth = 5;
    g.stroke();
  };
  if (mouth > 0) {
    const sizes = [null, [17, 9], [21, 15], [24, 21]];
    const [w, h] = sizes[Math.min(3, mouth)];
    openMouth(e === 'Happy' ? w + 8 : w, h, { grin: e === 'Happy' });
    return;
  }
  switch (e) {
    case 'Happy':
      openMouth(34, 24, { grin: true });
      break;
    case 'Shocked':
      openMouth(17, 22, { teeth: false });
      break;
    case 'Scared':
      g.fillStyle = '#5b1414';
      g.beginPath();
      g.moveTo(100, my + 6);
      for (let i = 0; i <= 8; i++) g.lineTo(100 + i * 7, my + (i % 2 ? -4 : 6));
      g.lineTo(156, my + 16);
      g.lineTo(100, my + 16);
      g.closePath();
      g.fill();
      g.lineWidth = 4;
      g.stroke();
      break;
    case 'Angry':
      g.fillStyle = '#ffffff';
      g.fillRect(100, my - 8, 56, 18);
      g.lineWidth = 5;
      g.strokeRect(100, my - 8, 56, 18);
      g.beginPath();
      g.moveTo(100, my + 1);
      g.lineTo(156, my + 1);
      [114, 128, 142].forEach((x) => {
        g.moveTo(x, my - 8);
        g.lineTo(x, my + 10);
      });
      g.stroke();
      break;
    case 'Sad':
      g.beginPath();
      g.moveTo(104, my + 10);
      g.quadraticCurveTo(128, my - 10, 152, my + 10);
      g.stroke();
      break;
    case 'Worried':
      g.beginPath();
      g.moveTo(104, my + 4);
      g.bezierCurveTo(114, my - 6, 122, my + 10, 130, my);
      g.bezierCurveTo(138, my - 8, 146, my + 8, 152, my);
      g.stroke();
      break;
    case 'Tired':
      g.beginPath();
      g.moveTo(110, my + 2);
      g.lineTo(146, my + 4);
      g.stroke();
      break;
    default:
      if (style === 'Goofy') {
        openMouth(28, 14, { grin: true });
        g.fillStyle = '#ffffff';
        g.fillRect(122, my - 6, 12, 12);
      } else {
        g.beginPath();
        g.moveTo(104, my - 2);
        g.quadraticCurveTo(128, my + 16, 152, my - 2);
        g.stroke();
      }
  }
}

// ------------------------------------------------------------------ clothing

/** Repeating fabric texture (base colour + pattern + optional wear). */
export function fabricTexture(base, pattern = 'Plain', wear = 'Clean', seed = 1) {
  if (!isBrowser) return null;
  const key = `fab:${base}:${pattern}:${wear}:${wear === 'Clean' ? 0 : seed % 4}`;
  return memo(key, () => {
    const S = 128;
    const c = canvas(S, S);
    const g = c.getContext('2d');
    g.fillStyle = base;
    g.fillRect(0, 0, S, S);
    const dark = shade(base, -0.16);
    const light = shade(base, 0.18);
    const r = rand(hash(base + pattern) + 3);
    switch (pattern) {
      case 'Stripes':
        g.fillStyle = light;
        for (let y = 0; y < S; y += 32) g.fillRect(0, y, S, 14);
        break;
      case 'Plaid':
        g.fillStyle = 'rgba(0,0,0,0.18)';
        for (let i = 0; i < S; i += 32) {
          g.fillRect(i, 0, 12, S);
          g.fillRect(0, i, S, 12);
        }
        g.fillStyle = 'rgba(255,255,255,0.18)';
        for (let i = 16; i < S; i += 32) {
          g.fillRect(i, 0, 3, S);
          g.fillRect(0, i, S, 3);
        }
        break;
      case 'Polka':
        g.fillStyle = light;
        for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
          g.beginPath();
          g.arc(x * 32 + (y % 2) * 16 + 8, y * 32 + 16, 6, 0, Math.PI * 2);
          g.fill();
        }
        break;
      case 'Floral': {
        const petals = ['#f9a8d4', '#fde68a', '#fca5a5', '#c4b5fd', '#ffffff'];
        for (let k = 0; k < 9; k++) {
          const x = r() * S;
          const y = r() * S;
          const col = petals[k % petals.length];
          for (let p = 0; p < 5; p++) {
            const a = (p / 5) * Math.PI * 2;
            g.fillStyle = col;
            g.beginPath();
            g.arc(x + Math.cos(a) * 6, y + Math.sin(a) * 6, 5, 0, Math.PI * 2);
            g.fill();
          }
          g.fillStyle = '#facc15';
          g.beginPath();
          g.arc(x, y, 3.5, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = '#4d7c0f';
          g.fillRect(x + 6, y + 6, 6, 3);
        }
        break;
      }
      case 'Camo': {
        const cols = [dark, light, shade(base, -0.3)];
        for (let k = 0; k < 14; k++) {
          g.fillStyle = cols[k % 3];
          g.beginPath();
          g.ellipse(r() * S, r() * S, 10 + r() * 14, 6 + r() * 9, r() * 3, 0, Math.PI * 2);
          g.fill();
        }
        break;
      }
      case 'Hearts':
        g.fillStyle = light;
        for (let k = 0; k < 6; k++) heart(g, (k % 3) * 44 + 20, Math.floor(k / 3) * 64 + 28 + (k % 2) * 10, 9);
        break;
      case 'Denim':
        g.strokeStyle = 'rgba(255,255,255,0.08)';
        g.lineWidth = 1;
        for (let i = -S; i < S; i += 4) {
          g.beginPath();
          g.moveTo(i, 0);
          g.lineTo(i + S, S);
          g.stroke();
        }
        g.strokeStyle = 'rgba(253, 186, 116, 0.65)';
        g.setLineDash([4, 3]);
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(10, 0);
        g.lineTo(10, S);
        g.moveTo(S - 10, 0);
        g.lineTo(S - 10, S);
        g.stroke();
        g.setLineDash([]);
        break;
      default:
        // Subtle cloth grain so plain shirts are not flat plastic.
        for (let k = 0; k < 300; k++) {
          g.fillStyle = r() > 0.5 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.04)';
          g.fillRect(r() * S, r() * S, 2, 2);
        }
    }
    if (wear !== 'Clean') drawWear(g, S, wear, rand(seed * 31 + 7), base);
    return texture(c, true);
  });
}

function heart(g, x, y, s) {
  g.beginPath();
  g.moveTo(x, y + s * 0.9);
  g.bezierCurveTo(x - s * 1.4, y - s * 0.2, x - s * 0.6, y - s * 1.2, x, y - s * 0.4);
  g.bezierCurveTo(x + s * 0.6, y - s * 1.2, x + s * 1.4, y - s * 0.2, x, y + s * 0.9);
  g.fill();
}

function drawWear(g, S, wear, r, base) {
  const n = wear === 'Messy' ? 7 : 3;
  for (let k = 0; k < n; k++) {
    const x = 10 + r() * (S - 20);
    const y = 10 + r() * (S - 20);
    // smudge / stain
    const grad = g.createRadialGradient(x, y, 1, x, y, 7 + r() * 9);
    grad.addColorStop(0, `rgba(70, 45, 25, ${0.35 + r() * 0.2})`);
    grad.addColorStop(1, 'rgba(70, 45, 25, 0)');
    g.fillStyle = grad;
    g.beginPath();
    g.ellipse(x, y, 9 + r() * 8, 6 + r() * 6, r() * 3, 0, Math.PI * 2);
    g.fill();
  }
  // scuffs and small rips
  g.strokeStyle = shade(base, -0.35);
  g.lineWidth = 1.6;
  for (let k = 0; k < n; k++) {
    const x = r() * S;
    const y = r() * S;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + 5 + r() * 6, y + (r() - 0.5) * 6);
    g.lineTo(x + 9 + r() * 6, y + (r() - 0.5) * 8);
    g.stroke();
  }
}

/** Transparent front print for the torso (graphic + optional chest marks). */
export function printTexture(graphic = 'None', wear = 'Clean', base = '#2E6B7A', seed = 1) {
  if (!isBrowser) return null;
  const key = `print:${graphic}:${wear}:${base}:${seed % 4}`;
  return memo(key, () => {
    const S = 256;
    const c = canvas(S, S);
    const g = c.getContext('2d');
    const light = new THREE.Color(base).getHSL({}).l < 0.55;
    const inkCol = light ? '#ffffff' : '#1f2937';
    g.fillStyle = inkCol;
    g.strokeStyle = inkCol;
    switch (graphic) {
      case 'Star':
        star(g, 128, 120, 54, 24, '#facc15');
        break;
      case 'Heart':
        g.fillStyle = '#ef4444';
        heart(g, 128, 124, 46);
        break;
      case 'Lightning':
        g.fillStyle = '#facc15';
        g.beginPath();
        [[140, 52], [92, 138], [126, 138], [110, 206], [168, 108], [132, 108], [150, 52]].forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
        g.closePath();
        g.fill();
        break;
      case 'Smiley':
        g.fillStyle = '#facc15';
        g.beginPath();
        g.arc(128, 124, 50, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = '#1f2937';
        g.fillRect(108, 102, 9, 18);
        g.fillRect(139, 102, 9, 18);
        g.lineWidth = 7;
        g.strokeStyle = '#1f2937';
        g.beginPath();
        g.arc(128, 128, 28, 0.2, Math.PI - 0.2);
        g.stroke();
        break;
      case 'Number':
        g.font = '900 120px Arial Black, Arial, sans-serif';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(String((seed % 89) + 10), 128, 130);
        break;
      case 'Pocket':
        g.strokeStyle = 'rgba(0,0,0,0.35)';
        g.lineWidth = 5;
        g.strokeRect(150, 70, 52, 56);
        g.beginPath();
        g.moveTo(150, 86);
        g.lineTo(202, 86);
        g.stroke();
        break;
      default:
        break;
    }
    if (wear !== 'Clean') drawWear(g, S, wear, rand(seed * 13 + 1), base);
    const t = texture(c);
    return t;
  });
}

function star(g, x, y, R, r, fill) {
  g.fillStyle = fill;
  g.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rad = i % 2 ? r : R;
    g.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
  }
  g.closePath();
  g.fill();
}

export function seedOf(text) {
  return hash(text);
}

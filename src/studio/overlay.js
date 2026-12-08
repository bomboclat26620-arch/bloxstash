import { sceneAt, activeLines } from '../engine/timeline.js';

// 2D layer drawn over the 3D frame: on-screen caption, subtitles and scene
// transitions. Used by the live preview overlay and baked into exported frames.

export function drawOverlay(g, w, h, project, t, names = {}) {
  g.clearRect(0, 0, w, h);
  const at = sceneAt(project, t);
  if (!at) return;
  const { scene, local, duration, index } = at;
  const s = Math.min(w, h) / 1080;

  // Fade transitions (in from black at scene start, out before a fade scene).
  const next = project.scenes[index + 1];
  let black = 0;
  if (scene.transition === 'fade' && local < 0.45) black = Math.max(black, 1 - local / 0.45);
  if (next?.transition === 'fade' && duration - local < 0.45) black = Math.max(black, 1 - (duration - local) / 0.45);
  if (index === 0 && local < 0.25) black = Math.max(black, 1 - local / 0.25);

  if (project.captions !== false && scene.caption) {
    const words = scene.caption.toUpperCase().split(/\s+/).filter(Boolean);
    const hl = String(scene.highlight || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const size = Math.round(84 * s);
    g.font = `900 ${size}px Inter, Arial, sans-serif`;
    g.textBaseline = 'middle';
    const lines = [];
    let line = [];
    words.forEach((word) => {
      const test = [...line, word].join(' ');
      if (g.measureText(test).width > w * 0.84 && line.length) {
        lines.push(line);
        line = [word];
      } else line.push(word);
    });
    if (line.length) lines.push(line);
    const pop = Math.min(1, local / 0.18);
    const y0 = h * (w > h ? 0.16 : 0.2);
    lines.slice(0, 3).forEach((ln, li) => {
      const total = g.measureText(ln.join(' ')).width;
      let x = w / 2 - total / 2;
      const y = y0 + li * size * 1.1;
      ln.forEach((word) => {
        const ww = g.measureText(word + ' ').width;
        g.save();
        g.translate(x + g.measureText(word).width / 2, y);
        g.scale(0.85 + 0.15 * pop, 0.85 + 0.15 * pop);
        g.lineWidth = Math.max(6, 16 * s);
        g.strokeStyle = '#000';
        g.lineJoin = 'round';
        g.textAlign = 'center';
        g.strokeText(word, 0, 0);
        g.fillStyle = hl && word.replace(/[^A-Z0-9]/g, '') === hl ? '#FFD23F' : '#FFFFFF';
        g.fillText(word, 0, 0);
        g.restore();
        x += ww;
      });
    });
  }

  // Subtitles for whoever is speaking.
  const lines = activeLines(scene, local);
  if (lines.length) {
    const L = lines[0];
    const who = L.narration ? '' : names[L.characterId] || '';
    const size = Math.round(40 * s);
    g.font = `700 ${size}px Inter, Arial, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    const text = L.text;
    const maxW = w * 0.84;
    const wrapped = [];
    let cur = '';
    text.split(/\s+/).forEach((word) => {
      const test = cur ? cur + ' ' + word : word;
      if (g.measureText(test).width > maxW && cur) {
        wrapped.push(cur);
        cur = word;
      } else cur = test;
    });
    if (cur) wrapped.push(cur);
    const shown = wrapped.slice(-3);
    const lh = size * 1.25;
    const boxH = shown.length * lh + (who ? size : 0) + size * 0.9;
    const y = h * 0.84 - boxH;
    g.fillStyle = 'rgba(8,8,14,0.62)';
    roundRect(g, w * 0.06, y, w * 0.88, boxH, 18 * s);
    g.fill();
    let ty = y + size * 1.05;
    if (who) {
      g.font = `800 ${Math.round(size * 0.78)}px Inter, Arial, sans-serif`;
      g.fillStyle = '#FFD23F';
      g.fillText(who.toUpperCase(), w / 2, ty);
      ty += size * 1.0;
      g.font = `700 ${size}px Inter, Arial, sans-serif`;
    }
    g.fillStyle = '#FFFFFF';
    shown.forEach((ln) => {
      g.fillText(ln, w / 2, ty);
      ty += lh;
    });
  }
  if (black > 0) {
    g.fillStyle = `rgba(0,0,0,${black.toFixed(3)})`;
    g.fillRect(0, 0, w, h);
  }
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

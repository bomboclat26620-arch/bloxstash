// Dev-only visual check: renders a lineup of characters (each with a
// different expression / talking frame) and saves it as a PNG through the
// local snapshot endpoint. Run from the console: (await import('/src/dev/lineup.js')).lineup()
import { Engine3D } from '../engine/engine.js';
import { buildCharacter, setExpression, updateFace, EXPRESSIONS } from '../engine/characters.js';
import { listCharacters } from '../studio/store.js';

export async function lineup({ ids, name = 'lineup', width = 1600, height = 900, talk = false, close = false } = {}) {
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:-${width + 50}px;top:0;width:${width}px;height:${height}px`;
  document.body.appendChild(host);
  const engine = new Engine3D(host, { interactive: false, viewMode: 'camera' });
  try {
    const chars = ids ? ids.map((id) => listCharacters().find((c) => c.id === id)).filter(Boolean) : listCharacters().slice(0, 8);
    const n = chars.length;
    chars.forEach((c, i) => {
      const root = buildCharacter(c, engine.cache);
      root.position.set((i - (n - 1) / 2) * 1.9, 0, 0);
      engine.scene.add(root);
      setExpression(root, EXPRESSIONS[i % EXPRESSIONS.length]);
      if (talk) updateFace(root, 1, 0.2 + (i % 3) * 0.3, 0);
    });
    const cam = engine.directorCamera;
    cam.aspect = width / height;
    cam.fov = close ? 22 : 34;
    cam.position.set(0, close ? 3.6 : 3.2, close ? 9 : 14);
    cam.lookAt(0, close ? 3.3 : 1.8, 0);
    cam.updateProjectionMatrix();
    engine.renderer.setPixelRatio(1);
    engine.renderer.setSize(width, height, false);
    engine.renderer.render(engine.scene, cam);
    const blob = await new Promise((r) => engine.canvas.toBlob(r, 'image/png'));
    const res = await fetch('/api/snapshot?name=' + encodeURIComponent(name), { method: 'POST', body: blob });
    return { names: chars.map((c) => c.name), ...(await res.json()) };
  } finally {
    engine.dispose();
    host.remove();
  }
}

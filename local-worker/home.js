// Home "Trending in your feed": the user's REAL BlockViral videos and projects, each with its own thumbnail.
// Thumbnail per project, in order: the final video's thumbnail (automatic best moment, or the frame the user chose)
// -> extracted once from the rendered MP4 when a version has none yet (background job, cached on disk)
// -> the project's first 3D still preview -> none (an honest "no preview yet" card, never a stock image).
import fs from 'node:fs';
import path from 'node:path';
import { projectDir, listProjects, getProject, readJSON } from './projects.js';
import * as thumbs from './thumbnail.js';

const pending = new Set();
function versionThumb(p, v) {
  const dir = path.join(projectDir(p.id), 'out', 'final', `v${v.v}`, 'thumbs');
  const meta = readJSON(path.join(dir, 'thumbnail.json'), null);
  for (const name of ['vertical-text.png', 'vertical.png', 'best.jpg']) {
    if (fs.existsSync(path.join(dir, name)) && (name !== 'vertical-text.png' || meta?.text)) {
      const st = fs.statSync(path.join(dir, name));
      return { url: `/api/video-projects/${p.id}/versions/${v.v}/thumbnail/file/${name}?t=${Math.round(st.mtimeMs)}`, source: meta?.manual ? 'your chosen frame' : 'best moment (automatic)', frame: meta?.selected?.frame ?? null };
    }
  }
  return null;
}
export function thumbForProject(p, { extract = true } = {}) {
  const versions = (p.versions || []).slice().sort((a, b) => b.v - a.v);
  for (const v of versions) {
    const t = versionThumb(p, v);
    if (t) return { ...t, version: v.v };
    const mp4 = path.join(projectDir(p.id), 'out', 'final', `v${v.v}`, 'clean.mp4');
    const any = fs.existsSync(mp4) || fs.existsSync(path.join(projectDir(p.id), 'out', 'final', `v${v.v}`, 'captioned.mp4'));
    if (any && extract) {
      const key = `${p.id}:${v.v}`;
      if (!pending.has(key)) { pending.add(key); thumbs.analyze(p.id, v.v).catch(() => {}).finally(() => pending.delete(key)); }
      return { url: null, source: 'extracting the best frame from the video (refresh in a moment)', version: v.v, pending: true };
    }
  }
  const still = path.join(projectDir(p.id), 'out', 'stills', 's_0000.jpg');
  if (fs.existsSync(still)) return { url: `/api/video-projects/${p.id}/files/out/stills/s_0000.jpg?t=${Math.round(fs.statSync(still).mtimeMs)}`, source: '3D still preview (no final video yet)', version: null };
  const rm = path.join(projectDir(p.id), 'story', 'remake-thumb.jpg');
  if (fs.existsSync(rm)) return { url: `/api/video-projects/${p.id}/files/story/remake-thumb.jpg?t=${Math.round(fs.statSync(rm).mtimeMs)}`, source: 'Remake thumbnail (frame chosen from the source video)', version: null };
  const radar = path.join(projectDir(p.id), 'story', 'radar-source.jpg');
  if (fs.existsSync(radar)) return { url: null, source: 'no preview yet (Radar source image is not your video)', version: null };
  return { url: null, source: 'no preview yet', version: null };
}

export function homeFeed(limit = 12) {
  const items = listProjects().map((p0) => {
    let p; try { p = getProject(p0.id); } catch { return null; }
    const last = (p.versions || []).slice().sort((a, b) => b.v - a.v)[0];
    const status = last ? (last.passed === false ? 'QA failed' : 'Rendered') : p.stages?.stills?.state === 'done' ? 'Preview ready' : p.script ? 'Script' : 'Draft';
    return {
      id: p.id, title: p.title, category: p.brief?.genre?.value || p.format, tone: p.tone, seconds: last?.seconds ?? null, target: p.targetSeconds,
      status, version: last?.v ?? null, updatedAt: p.updatedAt || p.createdAt, thumb: thumbForProject(p),
      radar: p.radarRef ? { title: p.radarRef.title, views: p.radarRef.metrics?.views ?? null } : null,
    };
  }).filter(Boolean);
  items.sort((a, b) => (b.version ? 1 : 0) - (a.version ? 1 : 0) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return { items: items.slice(0, limit), total: items.length };
}

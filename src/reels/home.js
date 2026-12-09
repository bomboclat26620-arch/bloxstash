// Home "Trending in your feed": the user's real BlockViral videos and projects, each with its OWN thumbnail
// (worker /api/home/feed: final-video thumbnail > frame extracted once from the MP4 > 3D still preview > none).
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let cache = null; // the list is small; keep it for 20 s so switching pages does not refetch
export async function mountHomeFeed(el, ui) {
  if (!el) return;
  let data;
  try {
    if (cache && Date.now() - cache.at < 20000) data = cache.data;
    else { const r = await fetch('/api/home/feed?limit=12', { headers: { 'X-BloxStash': '1' } }); data = await r.json(); if (!r.ok) throw new Error(data.error || r.statusText); cache = { at: Date.now(), data }; }
  } catch (e) { el.innerHTML = `<div class="card">Your videos could not be loaded: ${esc(e.message)}</div>`; return; }
  const cnt = document.getElementById('homeProjects'); if (cnt) cnt.textContent = data.total;
  if (!data.items.length) { el.innerHTML = '<div class="card empty"><h3>No videos yet</h3><p>Make your first video in Video Maker; its thumbnail appears here.</p><button class="btn" onclick="BV.go(\'#/reels\')">Open Video Maker</button></div>'; return; }
  el.innerHTML = data.items.map((v) => `<article class="v-card" data-id="${esc(v.id)}" title="${esc(v.thumb.source)}">
    <div class="hv-thumb">${v.thumb.url ? `<img src="${esc(v.thumb.url)}" alt="${esc(v.title)}" loading="lazy">` : `<div class="hv-none">${v.thumb.pending ? 'Picking the best frame…' : 'No preview yet'}</div>`}
      <span class="badge ${v.status === 'Rendered' ? 'rising' : ''}">${esc(v.status.toUpperCase())}</span>
      ${v.thumb.url ? `<span class="hv-src">${esc(v.thumb.source)}</span>` : ''}</div>
    <div class="v-body"><h4>${esc(v.title)}</h4><p>${esc(v.category)} · ${v.seconds ? Math.round(v.seconds) + ' s' : `target ${v.target} s`}${v.version ? ` · v${v.version}` : ''}</p></div>
  </article>`).join('');
  el.onclick = (e) => { const c = e.target.closest('[data-id]'); if (!c) return; localStorage.setItem('vm.project', c.dataset.id); ui.go('#/reels'); };
  if (data.items.some((v) => v.thumb.pending)) setTimeout(() => { cache = null; if (document.body.contains(el)) mountHomeFeed(el, ui); }, 8000);
}

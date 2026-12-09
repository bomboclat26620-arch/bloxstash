// Radar viral score and growth analysis: pure functions shared by the PC Radar (local-worker/radar.js, node:sqlite)
// and the online Radar (server/radar.mjs, Postgres). Same numbers on both; no storage or network here.
export const isoDur = (d) => { const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(d || ''); return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : null; };
export const intOrNull = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
export const DAY = 86400e3;
export const SCORE_METHOD = {
  name: 'BlockViral viral score v1 (calculated by BlockViral, not a YouTube metric)',
  components: [
    { key: 'velocity', max: 40, text: 'Views per day since publication (lifetime average), on a log scale: 1 view/day = 0, 200,000 views/day or more = 40. Accounts for publication age, so an old video with many total views does not win automatically.' },
    { key: 'engagement', max: 25, text: '(likes + comments) / views. 8 % or more = 25. Skipped when YouTube hides likes or comments.' },
    { key: 'momentum', max: 20, text: 'Views per day measured between BlockViral\'s two latest observations, compared with the lifetime average: 2x the average or more = 20 (accelerating). Needs 2 observations at least 1 hour apart; skipped otherwise.' },
    { key: 'outperformance', max: 15, text: 'Views relative to the channel\'s subscribers (log scale): 100x subscribers or more = 15. Skipped when the channel hides its subscriber count.' },
  ],
  rule: 'score = (sum of the available components) / (sum of their maximums) x 100. Missing data is skipped, never counted as zero; the UI shows which parts were used.',
};
const clamp01 = (x) => Math.max(0, Math.min(1, x));
export function analyze(v, obs) {
  const last = obs[obs.length - 1] || {};
  const ageDays = v.published_at ? Math.max(1 / 24, (Date.now() - Date.parse(v.published_at)) / DAY) : null;
  const views = last.views ?? null, likes = last.likes ?? null, comments = last.comments ?? null, subs = last.subscribers ?? null;
  const vpd = views !== null && ageDays ? views / ageDays : null;
  const er = views && likes !== null && comments !== null ? (likes + comments) / views : null;
  // observed growth between consecutive observations (>= 1 h apart)
  const steps = [];
  for (let i = 1; i < obs.length; i++) {
    const a = obs[i - 1], b = obs[i];
    const hrs = (Date.parse(b.observed_at) - Date.parse(a.observed_at)) / 3600e3;
    if (hrs < 1 || a.views === null || b.views === null) continue;
    steps.push({ from: a.observed_at, to: b.observed_at, hours: +hrs.toFixed(2), views: b.views - a.views, perDay: Math.round((b.views - a.views) / (hrs / 24)), likes: a.likes !== null && b.likes !== null ? b.likes - a.likes : null, comments: a.comments !== null && b.comments !== null ? b.comments - a.comments : null });
  }
  const lastStep = steps[steps.length - 1] || null;
  const comp = {};
  if (vpd !== null) comp.velocity = 40 * clamp01(Math.log10(Math.max(1, vpd)) / Math.log10(200000));
  if (er !== null) comp.engagement = 25 * clamp01(er / 0.08);
  if (lastStep && vpd) comp.momentum = 20 * clamp01(lastStep.perDay / vpd / 2);
  if (subs && views !== null) comp.outperformance = 15 * clamp01(Math.log10(views / subs + 1) / Math.log10(101));
  const maxes = { velocity: 40, engagement: 25, momentum: 20, outperformance: 15 };
  const avail = Object.keys(comp), maxSum = avail.reduce((s, k) => s + maxes[k], 0);
  const score = maxSum ? Math.round((avail.reduce((s, k) => s + comp[k], 0) / maxSum) * 100) : null;
  // patterns: only with enough observations
  const patterns = [];
  if (steps.length >= 2) {
    const rates = steps.map((s) => s.perDay), avg = rates.slice(0, -1).reduce((a, b) => a + b, 0) / (rates.length - 1), lastR = rates[rates.length - 1];
    if (avg > 0 && lastR > avg * 2) patterns.push({ kind: 'spike', text: `Sudden increase: ${fmt(lastR)} views/day in the latest interval vs ${fmt(avg)} before (BlockViral observations).` });
    else if (avg > 0 && lastR < avg * 0.4) patterns.push({ kind: 'slowdown', text: `Significant slowdown: ${fmt(lastR)} views/day vs ${fmt(avg)} before.` });
    if (steps.length >= 3 && rates.every((r) => r > 0) && Math.max(...rates) / Math.max(1, Math.min(...rates)) < 1.6) patterns.push({ kind: 'steady', text: 'Consistent growth across the observed intervals.' });
    if (steps.length >= 3 && rates[rates.length - 3] > rates[rates.length - 2] * 1.5 && lastR > rates[rates.length - 2] * 1.5) patterns.push({ kind: 'renewed', text: 'Renewed activity after a quieter interval.' });
  }
  const spikes = steps.length >= 2 ? (() => { const m = steps.reduce((s, x) => s + x.perDay, 0) / steps.length; return steps.filter((s) => s.perDay > m * 1.8).map((s) => ({ at: s.to, perDay: s.perDay })); })() : [];
  const best = steps.length ? steps.reduce((a, b) => (b.perDay > a.perDay ? b : a)) : null;
  const firstObs = obs[0], growth = obs.length >= 2 && firstObs.views !== null && views !== null ? { views: views - firstObs.views, pct: firstObs.views ? +(((views - firstObs.views) / firstObs.views) * 100).toFixed(2) : null, since: firstObs.observed_at } : null;
  return {
    metrics: {
      views: { value: views, origin: 'provided' }, likes: { value: likes, origin: likes === null ? 'hidden' : 'provided' }, comments: { value: comments, origin: comments === null ? 'hidden or off' : 'provided' },
      shares: { value: null, origin: 'not available (YouTube API does not report shares)' }, subscribers: { value: subs, origin: subs === null ? 'hidden or unknown' : 'provided' },
      ageDays: { value: ageDays === null ? null : +ageDays.toFixed(2), origin: 'calculated' }, viewsPerDay: { value: vpd === null ? null : Math.round(vpd), origin: 'calculated (lifetime average)' },
      engagementRate: { value: er === null ? null : +(er * 100).toFixed(2), origin: 'calculated ((likes + comments) / views, %)' },
      likeRatio: { value: views && likes !== null ? +((likes / views) * 100).toFixed(2) : null, origin: 'calculated (likes / views, %)' },
    },
    score: { value: score, components: Object.fromEntries(avail.map((k) => [k, +comp[k].toFixed(1)])), used: avail, skipped: Object.keys(maxes).filter((k) => !avail.includes(k)) },
    observed: { count: obs.length, steps, growth, averagePerDay: steps.length ? Math.round(steps.reduce((s, x) => s + x.perDay, 0) / steps.length) : null, spikes, best, latest: last.observed_at || null, patterns,
      note: obs.length < 2 ? 'Only one BlockViral observation so far: growth needs at least two observations at least 1 hour apart. Radar records one each time it reads this video and every monitoring interval for favorites and saved videos.' : 'BlockViral-observed growth between observation times (not a verified day-by-day history: views between two observations are not split by day).' },
  };
}
export const fmt = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(Math.round(n)));

// Ride Compare, step 2: the samples of a ride, matching them onto a base ride's
// road ("metres along the base route"), smoothing, and looking a value up at a
// position. Pure functions, no DOM. See app-guide ride-compare/Plan_*.md.
import { loadRide, interp, readFit, readGpx } from './reference.js';
import { RollingDfa, filterRR } from './dfa.js';

// ---- the samples of one .fit: parallel arrays, one entry per record (about 1 s)
// t = moving seconds (timer pauses removed), dist = metres (the recorder's own), speed km/h
export function loadSeries(buffer) {
  const { records, tz } = loadRide(buffer);
  const col = f => records.map(f);
  // beat-to-beat intervals (hrv messages, global 78: field 0, up to 5 per message, ms): they carry no clock,
  // so each belongs to the record written just before it
  const rr = new Array(records.length).fill(null);
  let rec = -1, any = false;
  for (const [msg, v] of readFit(buffer, { arrays: true })) {
    if (msg === 20 && 253 in v && 5 in v) rec++;
    else if (msg === 78 && rec >= 0 && rec < rr.length && 0 in v) { (rr[rec] ||= []).push(...(Array.isArray(v[0]) ? v[0] : [v[0]]).map(x => x / 1000)); any = true; }
  }
  const series = {
    tz, n: records.length,
    t: col(r => r.moving), elapsed: col(r => r.elapsed), dist: col(r => r.dist),
    lat: col(r => r.lat), lon: col(r => r.lon), alt: col(r => r.alt),
    speed: col(r => r.speed == null ? null : r.speed * 3.6),
    power: col(r => r.power), hr: col(r => r.hr), cad: col(r => r.cadence), rr: any ? rr : null,
  };
  if (any) series.beat = beatLanes(series);
  return series;
}

// ---- the samples of a .gpx: resampled to one per second (distance from the positions, speed from the distance)
// No heart rate or power in Strava's GPX (unless the file has the Garmin extensions), so those lanes stay empty.
export function loadSeriesGpx(text) {
  const { pts } = readGpx(text), tp = pts.filter(p => p.time != null);
  if (tp.length < 2) throw new Error('This .gpx has no times.');
  const R = 6371000, rad = Math.PI / 180, d = (a, b) => { const dl = (b.lat - a.lat) * rad, dn = (b.lon - a.lon) * rad, h = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dn / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
  const cum = [0]; for (let i = 1; i < tp.length; i++) cum.push(cum[i - 1] + d(tp[i - 1], tp[i]));
  const t0 = tp[0].time, n = Math.max(2, Math.round(tp[tp.length - 1].time - t0) + 1);
  const dist = [], lat = [], lon = [], alt = [], hr = [], power = [], cad = [];
  let k = 0;
  for (let i = 0; i < n; i++) {
    const x = t0 + i; while (k + 2 < tp.length && tp[k + 1].time <= x) k++;
    const a = tp[k], b = tp[k + 1], f = b.time > a.time ? Math.min(1, Math.max(0, (x - a.time) / (b.time - a.time))) : 0, mix = key => a[key] == null || b[key] == null ? null : a[key] + (b[key] - a[key]) * f;
    dist.push(cum[k] + (cum[k + 1] - cum[k]) * f); lat.push(mix('lat')); lon.push(mix('lon')); alt.push(mix('ele')); hr.push(mix('hr')); power.push(mix('power')); cad.push(mix('cad'));
  }
  // speed over +-3 s, moving time: only seconds with some speed count
  const speed = dist.map((_, i) => { const a = Math.max(0, i - 3), b = Math.min(n - 1, i + 3); return (dist[b] - dist[a]) / Math.max(1, b - a) * 3.6; });
  const t = []; let mv = 0; for (let i = 0; i < n; i++) { if (speed[i] > 1) mv++; t.push(mv); }
  return { tz: null, n, t, elapsed: dist.map((_, i) => i), dist, lat, lon, alt, speed, power: power.map(v => v == null ? null : v), hr, cad, rr: null };
}

// ---- base route: the base ride's own positions, thinned to >= 5 m spacing
// { x[], y[], d[] (own distance along the ride), proj }
export function makeRoute(series, proj) {
  const x = [], y = [], d = [];
  for (let i = 0; i < series.n; i++) {
    if (series.lat[i] == null) continue;
    const [px, py] = proj.xy(series.lat[i], series.lon[i]);
    if (x.length && Math.hypot(px - x[x.length - 1], py - y[y.length - 1]) < 5) continue;
    x.push(px); y.push(py); d.push(series.dist[i]);
  }
  return { x, y, d };
}

const ON_ROUTE_M = 35;
// Position of each sample along the route (metres of the base's own distance), or null where
// the ride is not on the base's road (more than 35 m away). Follows the route in order, so a
// road passed twice (a loop) is matched in the right pass.
export function matchToRoute(route, series, proj) {
  const n = route.x.length, out = new Array(series.n).fill(null);
  if (n < 2) return out;
  const near = (px, py, i0, i1) => {
    let best = null;
    for (let i = Math.max(0, i0); i < Math.min(n - 1, i1); i++) {
      const ax = route.x[i], ay = route.y[i], vx = route.x[i + 1] - ax, vy = route.y[i + 1] - ay, L2 = vx * vx + vy * vy;
      const f = L2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / L2)) : 0;
      const off = Math.hypot(px - (ax + f * vx), py - (ay + f * vy));
      if (!best || off < best.off) best = { i, off, d: route.d[i] + f * (route.d[i + 1] - route.d[i]) };
    }
    return best;
  };
  const avg = (route.d[n - 1] - route.d[0]) / (n - 1) || 5;        // metres per route point
  const back = Math.ceil(100 / avg), ahead = Math.ceil(1500 / avg);
  let idx = null, dist = -Infinity;
  for (let k = 0; k < series.n; k++) {
    if (series.lat[k] == null) continue;
    const [px, py] = proj.xy(series.lat[k], series.lon[k]);
    let m;
    if (idx === null) {                                        // first fix: the earliest stretch of road it is on
      m = null;
      for (let i = 0; i < n - 1 && !m; i += Math.ceil(200 / avg)) { const c = near(px, py, i, i + Math.ceil(220 / avg)); if (c && c.off <= ON_ROUTE_M) m = c; }
    } else {
      m = near(px, py, idx - back, idx + ahead);
      if (!m || m.off > ON_ROUTE_M) { const far = near(px, py, idx, n); if (far && far.off <= ON_ROUTE_M && (!m || far.off < m.off)) m = far; }   // lost it: look everywhere ahead
    }
    if (!m || m.off > ON_ROUTE_M) continue;                   // off the base's road: a gap
    idx = m.i;
    if (m.d >= dist || dist - m.d > 30) dist = m.d;            // small backwards jitter is ignored
    out[k] = dist;
  }
  return out;
}

// ---- smoothing: moving average over `win` samples (about seconds), nulls skipped
export function smooth(a, win) {
  if (!win || win < 2) return a.slice();
  const out = new Array(a.length).fill(null), h = win >> 1;
  let sum = 0, cnt = 0;
  const add = (i, s) => { if (a[i] != null) { sum += s * a[i]; cnt += s; } };
  for (let i = 0; i < Math.min(a.length, h); i++) add(i, 1);
  for (let i = 0; i < a.length; i++) {
    if (i + h < a.length) add(i + h, 1);
    if (i - h - 1 >= 0) add(i - h - 1, -1);
    out[i] = a[i] == null || !cnt ? null : sum / cnt;
  }
  return out;
}

// ---- a ride on the shared x axis: xs (null where not matched), values per lane
// Returns { xs, idx: {x: Float64Array, i: Int32Array} } where idx is the matched samples in order.
export function onAxis(xs) {
  const x = [], i = [];
  let run = -Infinity;
  for (let k = 0; k < xs.length; k++) if (xs[k] != null) { run = Math.max(run, xs[k]); x.push(run); i.push(k); }
  return { x: Float64Array.from(x), i: Int32Array.from(i) };
}
// the sample nearest to position px (within maxGap metres), or -1
export function sampleAt(idx, px, maxGap = 100) {
  const n = idx.x.length;
  if (!n) return -1;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (idx.x[m] <= px) lo = m; else hi = m; }
  const k = Math.abs(idx.x[lo] - px) <= Math.abs(idx.x[hi] - px) ? lo : hi;
  return Math.abs(idx.x[k] - px) <= maxGap ? idx.i[k] : -1;
}

// time against the base: seconds this ride is behind (+) or ahead (-) of the base at the same road position
export function timeGap(base, series, xs) {
  const bx = [], bt = [];
  for (let k = 0; k < base.n; k++) if (k === 0 || base.dist[k] > bx[bx.length - 1]) { bx.push(base.dist[k]); bt.push(base.t[k]); }
  return series.t.map((t, k) => xs[k] == null ? null : t - interp(bx, bt, xs[k]));
}

// ---- lanes of the stacked chart
export const LANES = [
  { key: 'alt', label: 'Elevation m', smooth: false },
  { key: 'speed', label: 'Speed km/h' },
  { key: 'power', label: 'Power W' },
  { key: 'hr', label: 'Heart rate' },
  { key: 'cad', label: 'Cadence rpm' },
  { key: 'gap', label: 'Time vs base s', zero: true },
  { key: 'rr', label: 'Beat interval ms' },
  { key: 'alpha', label: 'DFA α1', smooth: false, fixed: [0, 1.5], marks: [[0.75, '#4AE858'], [0.5, '#E8524A']] },
  { key: 'rmssd', label: 'RMSSD ms', smooth: false },
];

// Everything the charts need for one ride, relative to the base ride:
// { series, xs, idx, lanes: { key: smoothed array }, has: { key: bool } }
export function prepareRide(series, base, route, proj, { win = 15, isBase = false, own = false } = {}) {
  const xs = own ? series.dist.slice() : isBase ? series.dist.map((d, k) => series.lat[k] == null ? null : d) : matchToRoute(route, series, proj);
  const lanes = {};
  for (const L of LANES) {
    if (L.key === 'gap') { lanes.gap = timeGap(base, series, xs); continue; }
    if (L.key === 'rr' || L.key === 'alpha' || L.key === 'rmssd') { const b = series.beat?.[L.key]; lanes[L.key] = !b ? series.t.map(() => null) : L.key === 'rr' ? smooth(b, win) : b.slice(); continue; }
    const raw = series[L.key];
    const dead = (L.key === 'power' || L.key === 'cad') && raw.every(z => z == null || z === 0);   // no sensor: all zero
    lanes[L.key] = dead ? raw.map(() => null) : L.smooth === false ? raw.slice() : smooth(raw, win);
  }
  const has = {};
  for (const L of LANES) has[L.key] = lanes[L.key].some(v => v != null);
  let lo = Infinity, hi = -Infinity;
  for (const v of xs) if (v != null) { if (v < lo) lo = v; if (v > hi) hi = v; }
  return { series, xs, idx: onAxis(xs), lanes, has, matchedKm: hi > lo ? (hi - lo) / 1000 : 0 };
}

// ---- step 3: stretches ---------------------------------------------------------
// the position (metres of the base's own distance) of the point of the route nearest to (px, py), and how far off it is
export function snapToRoute(route, px, py) {
  let best = null;
  for (let i = 0; i + 1 < route.x.length; i++) {
    const ax = route.x[i], ay = route.y[i], vx = route.x[i + 1] - ax, vy = route.y[i + 1] - ay, L2 = vx * vx + vy * vy;
    const f = L2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / L2)) : 0;
    const off = Math.hypot(px - (ax + f * vx), py - (ay + f * vy));
    if (!best || off < best.off) best = { off, d: route.d[i] + f * (route.d[i + 1] - route.d[i]) };
  }
  return best;
}

// Numbers for one ride over the stretch [a, b] (metres along the x axis). Uses the recorder's
// own (unsmoothed) values. Heart-rate drift = average heart rate of the second half of the
// stretch (by time) minus that of the first half; "decoupling" = how much power per heartbeat
// changed between the halves (%), the usual aerobic-drift measure. null where there is no data.
export function stretchStats(data, a, b) {
  const S = data.series, ks = [];
  for (let m = 0; m < data.idx.x.length; m++) if (data.idx.x[m] >= a && data.idx.x[m] <= b) ks.push(data.idx.i[m]);
  if (ks.length < 2) return null;
  const mean = (arr, f) => { let s = 0, n = 0; for (const k of arr) { const v = f(k); if (v != null) { s += v; n++; } } return n ? s / n : null; };
  const t0 = S.t[ks[0]], t1 = S.t[ks[ks.length - 1]], mid = (t0 + t1) / 2;
  const h1 = ks.filter(k => S.t[k] <= mid), h2 = ks.filter(k => S.t[k] > mid);
  const pw = k => S.power[k], hr = k => S.hr[k] > 0 ? S.hr[k] : null;
  let work = 0, hasP = false;
  for (let j = 1; j < ks.length; j++) { const p = S.power[ks[j]]; if (p != null) { hasP = true; work += p * Math.max(0, Math.min(5, S.t[ks[j]] - S.t[ks[j - 1]])); } }
  const P1 = mean(h1, pw), P2 = mean(h2, pw), H1 = mean(h1, hr), H2 = mean(h2, hr);
  const maxHr = ks.reduce((m, k) => Math.max(m, hr(k) ?? 0), 0);
  const dist = S.dist[ks[ks.length - 1]] - S.dist[ks[0]];
  const avgP = mean(ks, pw);
  return {
    seconds: t1 - t0, km: dist / 1000, avgSpeed: t1 > t0 ? dist / (t1 - t0) * 3.6 : null,
    avgP: avgP == null || !(avgP > 0) ? null : avgP, kj: hasP && avgP > 0 ? work / 1000 : null,
    avgHr: mean(ks, hr), maxHr: maxHr || null,
    drift: H1 != null && H2 != null ? H2 - H1 : null,
    decoupling: P1 > 0 && P2 > 0 && H1 > 0 && H2 > 0 ? ((P2 / H2) / (P1 / H1) - 1) * 100 : null,
  };
}

// points of "heart rate against power" inside [a, b]: [[power, hr], ...] from the smoothed lanes, every `step`th sample
export function hrPowerPoints(data, a, b, step = 4) {
  const out = [];
  for (let m = 0; m < data.idx.x.length; m += step) {
    if (data.idx.x[m] < a || data.idx.x[m] > b) continue;
    const k = data.idx.i[m], p = data.lanes.power[k], h = data.lanes.hr[k];
    if (p != null && h != null && p > 0 && h > 0) out.push([p, h]);
  }
  return out;
}

// ---- step 5: beat to beat ----------------------------------------------------------
// From the R-R intervals of a ride (series.rr: seconds per record, or null), one value per record:
//   rr    mean beat interval of that second (ms)
//   alpha DFA alpha1 over the last 120 s, refreshed every 5 s as in the live tile; null where it is not
//         reliable (more than 5 % artifacts or fewer than 90 clean beats)
//   rmssd root mean square of successive differences over the last 60 s of clean beats (ms)
//   art   fraction of artifact beats in the alpha1 window
export function beatLanes(series) {
  const n = series.n, nul = () => new Array(n).fill(null);
  const out = { rr: nul(), alpha: nul(), rmssd: nul(), art: nul() };
  const dfa = new RollingDfa(), win = [];                     // win: beats of the last 60 s for RMSSD
  for (let k = 0; k < n; k++) {
    const list = series.rr?.[k], now = series.elapsed[k];
    if (list?.length) {
      out.rr[k] = list.reduce((a, b) => a + b, 0) / list.length * 1000;
      for (const r of list) { dfa.add(r, now); win.push({ t: now, r }); }
    }
    while (win.length && win[0].t < now - 60) win.shift();
    if (dfa.value != null && dfa.reliable && dfa.beats.length) { out.alpha[k] = dfa.value; out.art[k] = dfa.artifact; }
    if (win.length >= 20) {
      const c = filterRR(win.map(b => b.r)).clean;
      if (c.length >= 15) { let s = 0; for (let i = 1; i < c.length; i++) s += (c[i] - c[i - 1]) ** 2; out.rmssd[k] = Math.sqrt(s / (c.length - 1)) * 1000; }
    }
  }
  return out;
}

// Poincaré points (each clean beat interval against the next, ms) of the records k0..k1
export function poincare(series, k0 = 0, k1 = series.n - 1, max = 2000) {
  const rr = [];
  for (let k = Math.max(0, k0); k <= Math.min(series.n - 1, k1); k++) if (series.rr?.[k]) rr.push(...series.rr[k]);
  const c = filterRR(rr).clean, pts = [];
  for (let i = 0; i + 1 < c.length; i++) pts.push([c[i] * 1000, c[i + 1] * 1000]);
  const step = Math.ceil(pts.length / max);
  return step > 1 ? pts.filter((_, i) => i % step === 0) : pts;
}

// alpha1 against power for the ramp test: median alpha1 in 20 W bins (bins with >= 5 samples), over the
// samples of the ride inside [a, b] on the x axis. Returns [[watts, alpha1], ...] sorted by watts.
export function alphaVsPower(data, a = -Infinity, b = Infinity, bin = 20) {
  const S = data.series, P = data.p30 || (data.p30 = smooth(S.power, 30)), bins = new Map();
  for (let m = 0; m < data.idx.x.length; m++) {
    if (data.idx.x[m] < a || data.idx.x[m] > b) continue;
    const k = data.idx.i[m], al = data.lanes.alpha[k], p = P[k];
    if (al == null || !(p > 0)) continue;
    const key = Math.round(p / bin) * bin;
    if (!bins.has(key)) bins.set(key, []);
    bins.get(key).push(al);
  }
  return [...bins].filter(([, v]) => v.length >= 5).map(([w, v]) => [w, v.sort((x, y) => x - y)[v.length >> 1]]).sort((x, y) => x[0] - y[0]);
}
// the watts at which alpha1 first falls below `level` (linear between bins), or null
export function crossing(pts, level = 0.75) {
  for (let i = 1; i < pts.length; i++) {
    const [w0, a0] = pts[i - 1], [w1, a1] = pts[i];
    if (a0 >= level && a1 < level) return w0 + (w1 - w0) * (a0 - level) / (a0 - a1);
  }
  return null;
}

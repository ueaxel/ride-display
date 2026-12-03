// Heart-rate lag at fixed places on a road you ride often. Pure functions, no
// files: hr-lag.mjs reads the rides, tests/check_hrlag.mjs checks the maths.
//   HR(t) = offset + gain * (power delayed by `delay`, first-order filtered with `tau`)
// A "spot" is a place where the power changes (grade change, stop of pedalling).
// All rides through a spot share one delay and tau; each pass has its own offset
// and gain. The result is quoted as delay + tau.

export const TAUS = Array.from({ length: 45 }, (_, i) => 5 * Math.pow(30, i / 44));   // 5..150 s
export const DELAYS = Array.from({ length: 31 }, (_, i) => i);                         // 0..30 s
const G = 9.81, CRR = 0.0055, CDA = 0.32, DRIVETRAIN = 0.97;
const LEAD_IN = 240;   // s of power before the spot, so the filter's start does not matter

const mean = (a, i, j) => { let s = 0, n = 0; for (let k = i; k < j; k++) if (!Number.isNaN(a[k])) { s += a[k]; n++; } return n ? s / n : NaN; };

// samples (times t, values v; null = missing) onto the 1-s grid g; NaN where no sample within gap s
export function grid(t, v, g, gap = 5) {
  const ts = [], vs = [];
  for (let i = 0; i < t.length; i++) if (v[i] != null && !Number.isNaN(v[i])) { ts.push(t[i]); vs.push(v[i]); }
  const out = new Float64Array(g.length).fill(NaN);
  if (ts.length < 2) return out;
  let k = 0;
  for (let i = 0; i < g.length; i++) {
    const x = g[i];
    while (k + 2 < ts.length && ts[k + 1] <= x) k++;
    if (Math.min(Math.abs(x - ts[k]), Math.abs(x - ts[k + 1])) > gap) continue;
    const f = ts[k + 1] > ts[k] ? Math.max(0, Math.min(1, (x - ts[k]) / (ts[k + 1] - ts[k]))) : 0;
    out[i] = vs[k] + (vs[k + 1] - vs[k]) * f;
  }
  return out;
}

// gaps filled by straight lines, ends held
function fill(x) {
  const out = Float64Array.from(x), ok = [];
  for (let i = 0; i < x.length; i++) if (!Number.isNaN(x[i])) ok.push(i);
  if (!ok.length) return out.fill(0);
  let k = 0;
  for (let i = 0; i < x.length; i++) {
    if (!Number.isNaN(x[i])) continue;
    while (k + 1 < ok.length && ok[k + 1] < i) k++;
    const a = ok[k], b = ok[k + 1];
    if (i < ok[0]) out[i] = x[ok[0]];
    else if (b === undefined) out[i] = x[a];
    else out[i] = x[a] + (x[b] - x[a]) * (i - a) / (b - a);
  }
  return out;
}

// centred moving average of odd width, ends held
export function smooth(x, w) {
  const h = w >> 1, n = x.length;
  return Float64Array.from({ length: n }, (_, i) => { let s = 0; for (let k = i - h; k <= i + h; k++) s += x[Math.max(0, Math.min(n - 1, k))]; return s / w; });
}

// 1-Hz power estimate from speed (m/s), altitude (m) and cadence; no wind.
export function estimatePower(speed, alt, cadence, mass) {
  const v = fill(speed), h = fill(alt), n = v.length;
  const s = new Float64Array(n); for (let i = 1; i < n; i++) s[i] = s[i - 1] + (v[i] + v[i - 1]) / 2;
  const vs = smooth(v, 5);
  const raw = Float64Array.from({ length: n }, (_, i) => {
    const a = Math.max(0, i - 7), b = Math.min(n - 1, i + 7), ds = s[b] - s[a];
    const grade = ds > 10 ? (h[b] - h[a]) / ds : 0;
    const acc = n < 2 ? 0 : i === 0 ? vs[1] - vs[0] : i === n - 1 ? vs[n - 1] - vs[n - 2] : (vs[i + 1] - vs[i - 1]) / 2;
    return (mass * G * (grade + CRR) * vs[i] + 0.6 * CDA * vs[i] ** 3 + mass * acc * vs[i]) / DRIVETRAIN;
  });
  const P = smooth(raw, 3).map(p => Math.max(0, Math.min(600, p)));
  let turning = 0; for (const c of cadence) if (c > 0) turning++;
  if (turning > 100) for (let i = 0; i < n; i++) if (cadence[i] < 1) P[i] = 0;
  return P;
}

// metres along the reference road for every second (NaN when off it), followed in order
export function matchRoute(ref, lat, lon) {
  const k = 111000, kx = 111000 * Math.cos(ref[0].lat * Math.PI / 180);
  const out = new Float64Array(lat.length).fill(NaN);
  let last = 0, lo = 0;
  for (let i = 0; i < lat.length; i++) {
    if (Number.isNaN(lat[i])) continue;
    while (lo < ref.length && ref[lo].dist < last - 150) lo++;
    while (lo > 0 && ref[lo - 1].dist >= last - 150) lo--;
    let best = 45, at = -1;
    for (let j = lo; j < ref.length && ref[j].dist < last + 600; j++) {
      const d = Math.hypot((ref[j].lon - lon[i]) * kx, (ref[j].lat - lat[i]) * k);
      if (d < best) { best = d; at = j; }
    }
    if (at >= 0) out[i] = last = ref[at].dist;
  }
  return out;
}

// The second where this pass has its sharpest power change at the spot.
// spot = { km, dir: +1 up / -1 down, pedal: true if pedalled through }
export function findOnset(P, pos, spot, w0, w1) {
  const reach = spot.pedal ? 40 : 75;
  let best = null;
  for (let i = 60; i + 95 < P.length; i++) {
    if (!(Math.abs(pos[i] - spot.km * 1000) <= reach)) continue;
    const step = (mean(P, i, i + 30) - mean(P, i - 30, i)) * spot.dir;
    if (!best || step > best.step) best = { i, step };
  }
  return best && best.step >= 30 && best.i + w0 >= 0 && best.i + w1 < P.length ? best : null;
}

// Squared error for every (delay, tau) of one pass; offset and gain (>= 0) fitted
// to this pass alone. null when more than 10 % of the heart rate is missing.
export function sseGrid(P, hr, i, w0 = -60, w1 = 90) {
  const t = [], y = [];
  for (let s = w0; s <= w1; s++) if (!Number.isNaN(hr[i + s])) { t.push(LEAD_IN + s); y.push(hr[i + s]); }
  if (y.length < 0.9 * (w1 - w0 + 1)) return null;
  const n = LEAD_IN + w1 + 1;
  const p = Float64Array.from({ length: n }, (_, k) => P[Math.max(0, i - LEAD_IN + k)]);
  const ym = y.reduce((a, b) => a + b, 0) / y.length;
  const yr = y.map(v => v - ym), syy = yr.reduce((a, v) => a + v * v, 0);
  const out = new Float64Array(DELAYS.length * TAUS.length);
  const x = new Float64Array(n);
  DELAYS.forEach((delay, di) => {
    let start = 0; for (let k = 0; k < 60; k++) start += p[Math.max(0, k - delay)]; start /= 60;
    TAUS.forEach((tau, ti) => {
      const a = 1 - Math.exp(-1 / tau);
      x[0] = start;
      for (let k = 1; k < n; k++) x[k] = x[k - 1] + a * (p[Math.max(0, k - delay)] - x[k - 1]);
      let sx = 0, sxx = 0, sxy = 0;
      for (let k = 0; k < t.length; k++) { const v = x[t[k]]; sx += v; sxx += v * v; sxy += v * yr[k]; }
      const vx = sxx - sx * sx / t.length;
      const gain = Math.max(0, sxy / Math.max(vx, 1e-9));
      out[di * TAUS.length + ti] = syy - gain * sxy;
    });
  });
  return out;
}

export function bestOf(grids) {
  let bi = 0, bv = Infinity;
  for (let k = 0; k < DELAYS.length * TAUS.length; k++) {
    let s = 0; for (const g of grids) s += g[k];
    if (s < bv) { bv = s; bi = k; }
  }
  const delay = DELAYS[Math.floor(bi / TAUS.length)], tau = TAUS[bi % TAUS.length];
  return { delay, tau, sum: delay + tau };
}

// repeatable random numbers (mulberry32)
export function random(seed = 1) {
  return () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

export function percentile(values, q) {
  const s = [...values].sort((a, b) => a - b), x = (s.length - 1) * q / 100, i = Math.floor(x);
  return i + 1 < s.length ? s[i] + (s[i + 1] - s[i]) * (x - i) : s[i];
}

// 90 % range of delay + tau when `size` rides are drawn (with replacement) from
// those available. passes = [{ ride, grid }]; whole rides are drawn, not passes.
export function bootstrap(passes, size, rand, n = 300) {
  const byRide = new Map();
  for (const p of passes) {
    let sum = byRide.get(p.ride);
    if (!sum) byRide.set(p.ride, sum = new Float64Array(p.grid.length));
    for (let k = 0; k < sum.length; k++) sum[k] += p.grid[k];
  }
  const rides = [...byRide.values()], out = [];
  for (let b = 0; b < n; b++) out.push(bestOf(Array.from({ length: size || rides.length }, () => rides[Math.floor(rand() * rides.length)])).sum);
  return [percentile(out, 5), percentile(out, 95)];
}

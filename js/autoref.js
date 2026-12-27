// When you leave the reference route, find another of your own rides that follows the road you are on,
// in the direction you are riding, and race that one instead. The rides travel inside the road-model file
// (road-model/refs.mjs): every 10 m, x, y (decimetres), moving seconds, height (decimetres), heart rate, watts.
import { buildProfile } from './reference.js';

const M_LAT = 111320, CELL = 50, NEAR = 35, STEP = 10, F = 6;
const TRAIL_M = 150, GAP_M = 15, RETRY_M = 50, MIN_LEFT = 500, HOME = 300;

export class RidePack {
  constructor(data) {
    Object.assign(this, { lat0: data.lat0, lon0: data.lon0 });
    this.mLon = M_LAT * Math.cos(this.lat0 * Math.PI / 180);
    this.rides = data.refs.map(r => {
      const n = r.f.length / F, x = new Float32Array(n), y = new Float32Array(n);
      for (let i = 0; i < n; i++) { x[i] = r.f[i * F] / 10; y[i] = r.f[i * F + 1] / 10; }
      return { name: r.name, start: r.start, f: r.f, n, x, y };
    });
    this.grid = new Map();                                     // square -> rides passing through it
    this.rides.forEach((r, k) => { for (let i = 0; i < r.n; i++) { const key = cell(r.x[i], r.y[i]); let s = this.grid.get(key); if (!s) this.grid.set(key, s = new Set()); s.add(k); } });
  }
  get size() { return this.rides.length; }
  xy(lat, lon) { return [(lon - this.lon0) * this.mLon, (lat - this.lat0) * M_LAT]; }
  find(name) { return this.rides.findIndex(r => r.name === name); }

  // the ride as a reference profile, the same shape as one read from a .fit file
  profile(k) {
    const r = this.rides[k], records = [];
    let speed = 0;
    for (let i = 0; i < r.n; i++) {
      const [x, y, t, a, hr, p] = r.f.slice(i * F, i * F + F);
      const next = i + 1 < r.n ? r.f[(i + 1) * F + 2] : null;
      if (next != null && next > t) speed = STEP / (next - t);
      records.push({ dist: i * STEP, moving: t, hr: hr || null, power: p, alt: a / 10, speed,
        lat: this.lat0 + y / 10 / M_LAT, lon: this.lon0 + x / 10 / this.mLon });
    }
    const prof = buildProfile(records, 5);
    prof.name = r.name; prof.start = r.start; prof.powerEstimated = true;
    return prof;
  }

  // trail: [[lat, lon], ...] oldest first, ending where you are. Rides that came along the same road the same
  // way: [{ k, at }] with `at` the metres along that ride. `finish` [lat, lon]: prefer rides that end there.
  matches(trail, finish = null) {
    const P = trail.map(([a, b]) => this.xy(a, b)), [hx, hy] = P[P.length - 1], home = finish && this.xy(...finish);
    const out = [], cx = Math.floor(hx / CELL), cy = Math.floor(hy / CELL), seen = new Set();
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const k of this.grid.get((cx + a) + ',' + (cy + b)) || []) seen.add(k);
    for (const k of seen) {
      const r = this.rides[k];
      // every pass of this ride by where you are
      let best = null, bestD = NEAR;
      const passes = [];
      for (let i = 0; i <= r.n; i++) {
        const d = i < r.n ? Math.hypot(r.x[i] - hx, r.y[i] - hy) : Infinity;
        if (d <= NEAR) { if (d <= bestD) { bestD = d; best = i; } }
        else if (best != null && d > NEAR * 2) { passes.push(best); best = null; bestD = NEAR; }
      }
      if (best != null) passes.push(best);
      for (const j of passes) {
        if ((r.n - 1 - j) * STEP < MIN_LEFT || !follows(r, j, P)) continue;
        const endsHome = !!home && Math.hypot(r.x[r.n - 1] - home[0], r.y[r.n - 1] - home[1]) <= HOME;
        out.push({ k, at: j * STEP, endsHome, start: r.start });
        break;
      }
    }
    return out.sort((a, b) => (b.endsHome - a.endsHome) || (b.start - a.start));
  }
}
const cell = (x, y) => Math.floor(x / CELL) + ',' + Math.floor(y / CELL);

// walking back from ride point j, is every earlier point of your trail on this ride, further back each time?
function follows(r, j, P) {
  let at = j, walked = 0;
  for (let i = P.length - 2; i >= 0; i--) {
    const [x, y] = P[i], step = Math.hypot(P[i + 1][0] - x, P[i + 1][1] - y);
    walked += step;
    let best = null, bestD = NEAR;
    for (let q = at; q >= Math.max(0, at - Math.ceil((step + 2 * NEAR) / STEP)); q--) {
      const d = Math.hypot(r.x[q] - x, r.y[q] - y);
      if (d < bestD) { bestD = d; best = q; }
    }
    if (best == null) return false;
    at = best;
  }
  return walked > 0 && (j - at) * STEP >= 0.7 * walked;       // it got here the same way round
}

// Decides when to look: off the route for TRAIL_M of riding, then again every RETRY_M.
export class AutoSwitch {
  constructor() { this.reset(); }
  reset() { this.trail = []; this.on = null; this.tried = null; }
  // fix {lat, lon}, odo metres ridden, offRoute. Returns the trail to search with, or null.
  update(fix, odo, offRoute) {
    const last = this.trail[this.trail.length - 1];
    if (!last || odo - last.odo >= GAP_M) {
      this.trail.push({ lat: fix.lat, lon: fix.lon, odo });
      while (this.trail.length > 2 && odo - this.trail[1].odo >= TRAIL_M) this.trail.shift();
    }
    if (this.on == null || !offRoute) { this.on = odo; this.tried = null; return null; }
    if (odo - this.on < TRAIL_M || (this.tried != null && odo - this.tried < RETRY_M)) return null;
    if (odo - this.trail[0].odo < TRAIL_M * 0.8) return null;
    this.tried = odo;
    return [...this.trail.map(p => [p.lat, p.lon]), [fix.lat, fix.lon]];
  }
}

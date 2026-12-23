// Which road, which way, how far along: a probability filter (particle filter, the same idea as
// hidden-Markov map matching) over the route lines. Hundreds of possible "you are here, heading
// there" are each moved by the distance travelled; GPS says how believable each one is. Turning
// round is only likely when slow. The slope is the average over what is still believable, so it
// cannot jump with one bad GPS fix.
export const DEFAULTS = {
  n: 600, sigma: 7, weight: 0.6,          // particles; GPS scatter (m); how much one second's fix counts
  hop: 0.1, spread: 0.02,                 // change to a touching road per step; fresh guesses near the GPS
  flipSlow: 0.04, flipMid: 0.006, flipFast: 0.0001,   // turning round, below 2.5 m/s, below 4 m/s, above
  course: 1.5, sure: 0.75,                // weight of the GPS course; share that must agree on the direction
};

export class PathFilter {
  constructor(opts = {}, seed = 1) {
    this.o = { ...DEFAULTS, ...opts };
    this.p = []; this.trail = []; this.s = 0; this.grade = null; this.sure = 0;
    let a = seed >>> 0;                                        // repeatable randomness
    this.rand = () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  gauss() { return Math.sqrt(-2 * Math.log(this.rand() || 1e-9)) * Math.cos(2 * Math.PI * this.rand()); }
  // fix {lat, lon} or null, ds = metres travelled since the last call (1 s ago).
  // Returns the slope over the metres just covered, or null while unsure.
  update(model, fix, ds = 0) {
    ds = Math.max(0, ds || 0);
    this.s += ds;
    if (ds > 0.3) this.move(model, ds);
    if (fix && ds > 0.3) this.weigh(model, fix);
    return this.read(model, ds);
  }
  guess(model, near) {                                          // a new possibility on a road near the GPS
    const h = near[Math.floor(this.rand() * near.length)];
    return { line: h.line, at: h.at + this.gauss() * 5, dir: this.rand() < 0.5 ? 1 : -1, w: 0 };
  }
  move(model, ds) {
    const o = this.o, flip = ds < 2.5 ? o.flipSlow : ds < 4 ? o.flipMid : o.flipFast;
    for (const q of this.p) {
      if (this.rand() < flip) q.dir = -q.dir;
      q.at += q.dir * ds * (1 + 0.08 * this.gauss()) + 0.7 * this.gauss();
      const end = model.lines[q.line].len - 1, off = q.at < 0 || q.at > end;
      q.at = clamp(q.at, 0, end);
      if (off || this.rand() < o.hop) this.hop(model, q);
    }
  }
  hop(model, q) {                                               // onto another line touching this spot, same way
    const l = model.lines[q.line], i = Math.round(q.at), [ux, uy] = heading(model, q);
    const others = [];
    for (const h of model.near(l.x[i], l.y[i], 10)) {
      if (h.line === q.line) continue;
      for (const dir of [1, -1]) {
        const c = { line: h.line, at: h.at, dir };
        const [vx, vy] = heading(model, c);
        const end = model.lines[h.line].len - 1, ahead = dir > 0 ? end - h.at : h.at;
        if (ux * vx + uy * vy > 0.5 && ahead > 5) others.push(c);
      }
    }
    if (others.length) Object.assign(q, others[Math.floor(this.rand() * others.length)]);
  }
  weigh(model, fix) {
    const o = this.o, [x, y] = model.xy(fix.lat, fix.lon);
    this.trail.push({ s: this.s, x, y });
    while (this.trail.length > 2 && this.s - this.trail[1].s >= 10) this.trail.shift();
    const near = model.near(x, y, 30);
    if (!this.p.length) {
      if (!near.length) return;
      this.p = Array.from({ length: o.n }, () => this.guess(model, near));
    }
    // the way the GPS has moved over the last 10 m or so
    const from = this.trail[0], n = Math.hypot(x - from.x, y - from.y);
    const course = n >= 6 ? [(x - from.x) / n, (y - from.y) / n] : null;
    let total = 0, raw = 0;
    for (const q of this.p) {
      const l = model.lines[q.line], i = Math.round(clamp(q.at, 0, l.len - 1));
      const d = Math.min(60, Math.hypot(l.x[i] - x, l.y[i] - y));
      let L = Math.exp(-o.weight * (d * d) / (2 * o.sigma * o.sigma));
      raw += Math.exp(-(d * d) / (2 * o.sigma * o.sigma));
      if (course) { const [ux, uy] = heading(model, q); L *= Math.exp(o.course * (ux * course[0] + uy * course[1] - 1)); }
      q.w = L + 1e-12; total += q.w;
    }
    // draw the next generation in proportion to how believable each one is
    const next = [], step = total / this.p.length;
    let k = 0, acc = this.p[0].w;
    for (let j = 0, u = this.rand() * step; j < this.p.length; j++, u += step) {
      while (acc < u && k < this.p.length - 1) acc += this.p[++k].w;
      next.push({ ...this.p[k] });
    }
    // a few fresh guesses, many if nothing fits any more (another road, or lost)
    const fresh = raw / this.p.length < 0.05 ? 0.3 : o.spread;
    if (near.length) for (let j = 0; j < next.length; j++) if (this.rand() < fresh) next[j] = this.guess(model, near);
    this.p = next;
  }
  read(model, ds) {
    this.sure = 0;
    const last = this.trail[this.trail.length - 1];
    if (!this.p.length || !last) return this.grade = null;
    const run = Math.max(10, ds);
    let hx = 0, hy = 0, off = 0;
    const all = this.p.map(q => {
      const l = model.lines[q.line], i = Math.round(clamp(q.at, 0, l.len - 1)), h = heading(model, q);
      let a = i - q.dir * run, b = i;                           // the metres just covered
      if (a < 0 || a > l.len - 1) { a = i; b = i + q.dir * run; }
      hx += h[0]; hy += h[1]; off += Math.hypot(l.x[i] - last.x, l.y[i] - last.y);
      return { h, g: (l.z[Math.round(clamp(b, 0, l.len - 1))] - l.z[Math.round(clamp(a, 0, l.len - 1))]) / run };
    });
    const n = Math.hypot(hx, hy) || 1;
    const agree = all.filter(a => (a.h[0] * hx + a.h[1] * hy) / n > 0.3);
    this.sure = agree.length / all.length;
    if (this.sure < this.o.sure || off / all.length > 25 || !agree.length) return this.grade = null;
    return this.grade = agree.reduce((s, a) => s + a.g, 0) / agree.length;
  }
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
function heading(model, q) {
  const l = model.lines[q.line];
  const a = Math.round(clamp(q.at - q.dir * 10, 0, l.len - 1)), b = Math.round(clamp(q.at + q.dir * 10, 0, l.len - 1));
  const dx = l.x[b] - l.x[a], dy = l.y[b] - l.y[a], n = Math.hypot(dx, dy) || 1;
  return [dx / n, dy / n];
}

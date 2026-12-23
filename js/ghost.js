// Outdoor ghost riding: GPS fixes snapped onto the reference route, so your
// distance is "how far along the original route you are" (steadier than GPS
// speed, and the same distance scale the ghost uses).

const M_PER_DEG_LAT = 110540.0;
const M_PER_DEG_LON = 111320.0;
const ON_ROUTE_M = 35;      // farther than this from the route = off route

export class RouteMatcher {
  constructor(ref) {
    this.ref = ref;
    const P = ref.prof;
    this.coslat = Math.cos(P.lat0 * Math.PI / 180);
    this.idx = null;           // last matched segment
    this.dist = 0;
    this.offRoute = false;
    this.last = null;
    this.hist = [];            // recent positions (m), to tell which way you travel along the route
  }
  toXY(lat, lon) {
    const P = this.ref.prof;
    return [(lon - P.lon0) * this.coslat * M_PER_DEG_LON, (lat - P.lat0) * M_PER_DEG_LAT];
  }
  // Nearest point on segments i0..i1; returns {i, dist, off}.
  nearest(x, y, i0, i1) {
    const P = this.ref.prof;
    let best = null;
    for (let i = Math.max(0, i0); i < Math.min(this.ref.n - 1, i1); i++) {
      const ax = P.x[i], ay = P.y[i], bx = P.x[i + 1], by = P.y[i + 1];
      const vx = bx - ax, vy = by - ay, L2 = vx * vx + vy * vy;
      const f = L2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / L2)) : 0;
      const px = ax + f * vx, py = ay + f * vy;
      const off = Math.hypot(x - px, y - py);
      if (!best || off < best.off) best = { i, off, dist: P.d[i] + f * (P.d[i + 1] - P.d[i]) };
    }
    return best;
  }
  // Where are you along the route? Searches near the last match (so a route
  // that passes the same road twice is followed in order).
  update(fix) {
    const [x, y] = this.toXY(fix.lat, fix.lon);
    const n = this.ref.n, step = this.ref.prof.step;
    let m;
    if (this.idx === null) {
      // first fix: the earliest stretch of route you're on (a loop passes the start twice)
      m = null;
      for (let i = 0; i < n - 1 && !m; i += Math.ceil(200 / step)) {
        const c = this.nearest(x, y, i, i + Math.ceil(220 / step));
        if (c && c.off <= ON_ROUTE_M) m = c;
      }
      if (!m) m = this.nearest(x, y, 0, n);
    }
    else {
      m = this.nearest(x, y, this.idx - Math.ceil(100 / step), this.idx + Math.ceil(1500 / step));
      if (m.off > ON_ROUTE_M * 3) {   // lost: look everywhere ahead
        const far = this.nearest(x, y, this.idx, n);
        if (far.off < m.off) m = far;
      }
    }
    const moved = this.last ? Math.hypot(x - this.last[0], y - this.last[1]) : 0;
    this.last = [x, y];
    this.hist.push([x, y]); if (this.hist.length > 60) this.hist.shift();
    if (m.off <= ON_ROUTE_M + Math.min(30, fix.acc || 0)) {
      this.offRoute = false;
      this.matched = m.dist;            // where this fix is, without the holding back below
      this.idx = m.i;
      // small backwards jitter is ignored; real reversals over 30 m are kept
      if (m.dist > this.dist || this.dist - m.dist > 30) this.dist = m.dist;
    } else {
      // off the route: progress = the nearest point of the route ahead of
      // where you left it (a parallel street moves you on; on a loop that comes
      // back to where you left, it comes back with you, so the gap changes
      // smoothly instead of jumping when you rejoin)
      this.offRoute = true;
      const ahead = this.nearest(x, y, this.idx ?? 0, (this.idx ?? 0) + Math.ceil(1500 / step));
      if (ahead && ahead.off < 400) {
        const lim = Math.max(moved, 1);                      // follows you both ways, never faster than you move
        this.dist = Math.max(this.dist - lim, Math.min(this.dist + lim, ahead.dist));
      }
    }
    return this.dist;
  }
  // +1: you travel the way the reference was ridden, -1: the opposite way (a stretch ridden back and forth,
  // or a loop in the other direction), 0: not clear yet. The reference's grade is for its own direction,
  // so against it a climb is a descent.
  travelSense() {
    const H = this.hist, P = this.ref.prof;
    if (this.idx === null || H.length < 2) return 0;
    const [x1, y1] = H[H.length - 1];
    let k = H.length - 2;
    while (k > 0 && Math.hypot(x1 - H[k][0], y1 - H[k][1]) < 20) k--;
    const dx = x1 - H[k][0], dy = y1 - H[k][1], L = Math.hypot(dx, dy);
    if (L < 15) return 0;
    const i = Math.min(this.idx, this.ref.n - 2), tx = P.x[i + 1] - P.x[i], ty = P.y[i + 1] - P.y[i], T = Math.hypot(tx, ty);
    if (T < 0.01) return 0;
    const c = (dx * tx + dy * ty) / (L * T);
    return c > 0.3 ? 1 : c < -0.3 ? -1 : 0;
  }
}

// The slope under you, from the reference ride's altitude. The wheel moves you along the route and GPS
// only says roughly where you are: it pulls the position back 10 % a second (at once if it is far off).
export class RouteSlope {
  constructor() { this.pos = null; this.sense = 1; }
  // turned: metres the wheel counted this second, or null without a wheel sensor.
  // Returns the grade in the direction you ride, or null when off the route (then use altitude).
  update(ref, matcher, turned) {
    if (!ref || !matcher || !ref.hasAlt || matcher.offRoute || matcher.matched == null) { this.pos = null; return null; }
    this.sense = matcher.travelSense() || this.sense;
    const gps = matcher.matched;
    if (this.pos == null || turned == null || Math.abs(gps - this.pos) > 40) this.pos = gps;
    else {
      this.pos += this.sense * turned;
      this.pos += 0.1 * (gps - this.pos);
    }
    this.pos = Math.max(0, Math.min(ref.total, this.pos));
    return ref.gradeFraction(this.pos) * this.sense;
  }
}

// Metres to add to the distance ridden for a new GPS fix, whether or not you are on the reference route
// (the matcher's distance is your position along that route, and stands still when you leave it).
// The wobble of a phone standing still is not counted.
export class GpsOdometer {
  constructor() { this.last = null; }
  reset() { this.last = null; }       // not recording: where you go now is not part of the ride
  step(fix) {
    if (!this.last) { this.last = fix; return 0; }
    const R = 6371000, rad = Math.PI / 180;
    const d = R * Math.hypot((fix.lon - this.last.lon) * rad * Math.cos((fix.lat + this.last.lat) / 2 * rad), (fix.lat - this.last.lat) * rad);
    if (d > Math.min(8, Math.max(2, (fix.acc || 5) * 0.5)) || (fix.speed ?? 0) > 1) { this.last = fix; return d; }
    return 0;
  }
}

// Moving time with auto-pause, like the watch: runs while you move.
export class MovingClock {
  constructor() { this.seconds = 0; this.lastMove = -1e9; this.now = 0; }
  // call once per second with your speed (m/s)
  tick(speed, threshold = 1.0) {
    this.now += 1;
    if (speed >= threshold) this.lastMove = this.now;
    const moving = this.now - this.lastMove <= 3;
    if (moving) this.seconds += 1;
    return moving;
  }
}

// Your own roads as route lines with a height every metre (built by road-model/build.mjs).
// RouteLock finds which line you are on and which way you are going from the last stretch of GPS,
// holds that, moves you along it by the distance travelled, and reads the slope off the line.
const M_LAT = 111320, BUCKET = 25;
const WINDOW = 35, MIN_TRAIL = 20;          // m of GPS trail compared with a line
const LOCK = 15, LOST = 25;                 // mean metres off: good enough to lock / no longer on it
const BETTER = 4, VOTES = 3;                // another road or direction must fit this much better, this often
const TURN_LOOK = 8, TURN_BACK = 12;        // m: GPS heading the other way / come back this far = turned round

export class RoadModel {
  constructor(data) {
    if (!data || data.kind !== 'road-model') throw new Error('This is not a road model file.');
    if (data.version !== 2 || !Array.isArray(data.lines)) throw new Error('This road model is from an older version: load the new file.');
    Object.assign(this, { lat0: data.lat0, lon0: data.lon0, name: data.name || '', rides: data.rides });
    this.mLon = M_LAT * Math.cos(this.lat0 * Math.PI / 180);
    const step = data.step;
    this.lines = data.lines.map(f => {                        // x, y, height (decimetres) every `step` m -> every 1 m
      const n = f.length / 3, len = (n - 1) * step + 1;
      const x = new Float32Array(len), y = new Float32Array(len), z = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        const k = Math.min(n - 2, Math.floor(i / step)), t = i / step - k, a = 3 * k, b = a + 3;
        x[i] = (f[a] + t * (f[b] - f[a])) / 10; y[i] = (f[a + 1] + t * (f[b + 1] - f[a + 1])) / 10; z[i] = (f[a + 2] + t * (f[b + 2] - f[a + 2])) / 10;
      }
      return { x, y, z, len };
    });
    this.grid = new Map();                                    // square -> [line, metre, ...]
    this.lines.forEach((l, n) => {
      for (let i = 0; i < l.len; i += 5) {
        const key = Math.floor(l.x[i] / BUCKET) + ',' + Math.floor(l.y[i] / BUCKET);
        let a = this.grid.get(key); if (!a) this.grid.set(key, a = []);
        a.push(n, i);
      }
    });
  }
  get size() { return this.lines.length; }
  xy(lat, lon) { return [(lon - this.lon0) * this.mLon, (lat - this.lat0) * M_LAT]; }
  // the nearest metre of every line passing within r of a point (one for each pass)
  near(x, y, r = 30) {
    const found = new Map(), cx = Math.floor(x / BUCKET), cy = Math.floor(y / BUCKET), n = Math.ceil(r / BUCKET);
    for (let a = cx - n; a <= cx + n; a++) for (let b = cy - n; b <= cy + n; b++) {
      const list = this.grid.get(a + ',' + b);
      if (!list) continue;
      for (let k = 0; k < list.length; k += 2) {
        const line = list[k], i = list[k + 1], l = this.lines[line], d = Math.hypot(l.x[i] - x, l.y[i] - y);
        if (d > r) continue;
        const key = line + ':' + Math.floor(i / 150), best = found.get(key);
        if (!best || d < best.d) found.set(key, { line, at: i, d });
      }
    }
    return [...found.values()];
  }
}

export class RouteLock {
  constructor() { this.trail = []; this.s = 0; this.state = null; this.votes = 0; this.bad = 0; this.grade = null; this.against = false; }
  // fix {lat, lon} or null, ds = metres travelled since the last call.
  // Returns the slope over the metres just covered, in your direction, or null while unknown.
  update(model, fix, ds = 0) {
    ds = Math.max(0, ds || 0);
    this.s += ds;
    const st = this.state;
    if (st) st.at = clamp(st.at + st.dir * ds, 0, model.lines[st.line].len - 1);
    if (fix && ds > 0) {
      const [x, y] = model.xy(fix.lat, fix.lon);
      this.trail.push({ s: this.s, x, y });
      while (this.trail.length > 2 && this.s - this.trail[1].s >= WINDOW) this.trail.shift();
      this.match(model, x, y);
      this.turnCheck(model, x, y);
    }
    const now = this.state;
    // while the GPS is heading the other way, the direction is in doubt: say nothing
    if (!now || this.against) return this.grade = null;
    const l = model.lines[now.line], run = Math.max(10, ds);
    let a = now.at - now.dir * run, b = now.at;               // the metres just covered
    if (a < 0 || a > l.len - 1) { a = now.at; b = now.at + now.dir * run; }
    const za = l.z[Math.round(clamp(a, 0, l.len - 1))], zb = l.z[Math.round(clamp(b, 0, l.len - 1))];
    return this.grade = (zb - za) / run;
  }
  turnCheck(model, x, y) {
    const st = this.state;
    this.against = false;
    if (!st) return;
    let from = null;
    for (const p of this.trail) if (p.s <= this.s - TURN_LOOK) from = p;
    if (from) {
      const dx = x - from.x, dy = y - from.y, n = Math.hypot(dx, dy), [ux, uy] = heading(model, st);
      this.against = n >= 4 && (dx * ux + dy * uy) / n < -0.3;
    }
    // where the GPS is on this line, and the furthest it has got in our direction
    const l = model.lines[st.line];
    let at = null, d = 30;
    for (let i = Math.max(0, Math.round(st.at) - 60); i < Math.min(l.len, st.at + 60); i++) {
      const e = Math.hypot(l.x[i] - x, l.y[i] - y);
      if (e < d) { d = e; at = i; }
    }
    if (at == null) return;
    st.peak = Math.max(st.peak ?? -Infinity, st.dir * at);
    if (this.against && st.peak - st.dir * at > TURN_BACK) {                  // turned round
      this.state = { line: st.line, at, dir: -st.dir };
      this.trail = this.trail.filter(p => p.s >= this.s - TURN_BACK);
      this.against = false; this.votes = 0; this.bad = 0;
    }
  }
  // how far the trail is from this line, if you are at metre `at` heading `dir`
  cost(model, line, at, dir) {
    const l = model.lines[line];
    let sum = 0;
    for (const p of this.trail) {
      const i = Math.round(clamp(at - dir * (this.s - p.s), 0, l.len - 1));
      sum += Math.hypot(l.x[i] - p.x, l.y[i] - p.y);
    }
    return sum / this.trail.length;
  }
  fit(model, line, at, dir) {
    let best = null;
    for (const o of [-10, -5, 0, 5, 10]) {
      const i = clamp(at + o, 0, model.lines[line].len - 1), c = this.cost(model, line, i, dir);
      if (!best || c < best.c) best = { line, at: i, dir, c };
    }
    return best;
  }
  match(model, x, y) {
    if (this.s - this.trail[0].s < MIN_TRAIL) return;
    let best = null;
    for (const h of model.near(x, y)) for (const dir of [1, -1]) {
      const f = this.fit(model, h.line, h.at, dir);
      if (!best || f.c < best.c) best = f;
    }
    const st = this.state;
    if (!st) { if (best && best.c < LOCK) { this.state = best; this.bad = 0; } return; }
    const cur = this.fit(model, st.line, st.at, st.dir);
    if (best && samePlace(model, best, st)) {                 // same road, same way (perhaps another copy of the line)
      this.votes = 0;
      if (best.line === st.line) st.at += 0.2 * (best.at - st.at);
      else if (best.c + 1 < cur.c) this.state = best;
    } else if (best && best.c < LOCK && best.c + BETTER < cur.c) {
      if (++this.votes >= VOTES) { this.state = best; this.votes = 0; this.bad = 0; return; }
    } else this.votes = 0;
    this.bad = cur.c > LOST && (!best || !samePlace(model, best, this.state) || best.c > LOST) ? this.bad + 1 : 0;
    if (this.bad >= 4) { this.state = null; this.bad = 0; }
  }
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
function heading(model, h) {
  const l = model.lines[h.line], a = Math.round(clamp(h.at - h.dir * 10, 0, l.len - 1)), b = Math.round(clamp(h.at + h.dir * 10, 0, l.len - 1));
  const dx = l.x[b] - l.x[a], dy = l.y[b] - l.y[a], n = Math.hypot(dx, dy) || 1;
  return [dx / n, dy / n];
}
function samePlace(model, a, b) {
  const la = model.lines[a.line], lb = model.lines[b.line], i = Math.round(a.at), j = Math.round(b.at);
  const u = heading(model, a), v = heading(model, b);
  return Math.hypot(la.x[i] - lb.x[j], la.y[i] - lb.y[j]) < 25 && u[0] * v[0] + u[1] * v[1] > 0.7;
}

// ---------------------------------------------------------------- kept on this device only
const db = () => new Promise((res, rej) => {
  const req = indexedDB.open('ride-display-road', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('model');
  req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error);
});
const run = async (mode, f) => {
  const d = await db();
  return new Promise((res, rej) => { const t = d.transaction('model', mode), r = f(t.objectStore('model')); t.oncomplete = () => res(r.result); t.onerror = () => rej(t.error); });
};
export const saveRoadModel = data => run('readwrite', s => s.put(data, 'road'));
export const storedRoadModel = () => run('readonly', s => s.get('road'));
export const removeRoadModel = () => run('readwrite', s => s.delete('road'));

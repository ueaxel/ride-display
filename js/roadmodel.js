// Your own roads as route lines with a height every metre (built by road-model/build.mjs).
// pathfilter.js works out which one you are on and which way you are going.
const M_LAT = 111320, BUCKET = 25;
export class RoadModel {
  constructor(data) {
    if (!data || data.kind !== 'road-model') throw new Error('This is not a road model file.');
    if (data.version !== 2 || !Array.isArray(data.lines)) throw new Error('This road model is from an older version: load the new file.');
    Object.assign(this, { lat0: data.lat0, lon0: data.lon0, name: data.name || '', rides: data.rides });
    this.mLon = M_LAT * Math.cos(this.lat0 * Math.PI / 180);
    const step = data.step;
    this.lines = data.lines.map(raw => {                      // x, y, height (decimetres) every `step` m -> every 1 m
      const f = despike(raw, step);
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

// A road passing over or under another leaves a false dip or bump in the heights: where a line is steeper
// than any road you ride (22 %), draw it straight from 25 m before to 25 m after.
export function despike(line, step, max = 0.22) {
  const f = line.slice(), n = f.length / 3, z = i => f[3 * i + 2] / 10, pad = Math.ceil(25 / step);
  for (let pass = 0; pass < 4; pass++) {
    const steep = [];
    for (let i = 0; i + 2 < n; i++) if (Math.abs(z(i + 2) - z(i)) > max * 2 * step) steep.push(i, i + 2);
    if (!steep.length) break;
    for (let k = 0; k < steep.length;) {
      const a = Math.max(0, steep[k] - pad);
      let b = Math.min(n - 1, steep[k + 1] + pad);
      for (k += 2; k < steep.length && steep[k] - pad <= b; k += 2) b = Math.max(b, Math.min(n - 1, steep[k + 1] + pad));
      for (let i = a + 1; i < b; i++) f[3 * i + 2] = Math.round(f[3 * a + 2] + (i - a) / (b - a) * (f[3 * b + 2] - f[3 * a + 2]));
    }
  }
  return f;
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

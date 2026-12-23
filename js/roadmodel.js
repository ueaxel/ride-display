// The slope from a map of road heights built out of your own rides (road-model/build.mjs).
// Height belongs to the place, so there is no route and no up/down to get wrong: the slope is the
// height a little ahead of you minus the height a little behind, along the way you are heading.
const M_LAT = 111320, REACH = 20, LOOK = 20, HOLD_MS = 6000;

export class RoadModel {
  constructor(data) {
    if (!data || data.kind !== 'road-model' || !Array.isArray(data.cells)) throw new Error('This is not a road model file.');
    Object.assign(this, { lat0: data.lat0, lon0: data.lon0, cell: data.cell, name: data.name || '' });
    this.mLon = M_LAT * Math.cos(this.lat0 * Math.PI / 180);
    this.map = new Map();
    const c = data.cells;                       // ix, iy, height in decimetres, ...
    for (let i = 0; i < c.length; i += 3) this.map.set(c[i] + ',' + c[i + 1], c[i + 2] / 10);
  }
  get size() { return this.map.size; }
  xy(lat, lon) { return [(lon - this.lon0) * this.mLon, (lat - this.lat0) * M_LAT]; }
  // height at a point in metres, or null where you have never ridden
  height(x, y) {
    const s = this.cell, n = Math.ceil(REACH / s), cx = Math.floor(x / s), cy = Math.floor(y / s);
    let sum = 0, w = 0;
    for (let i = cx - n; i <= cx + n; i++) for (let j = cy - n; j <= cy + n; j++) {
      const z = this.map.get(i + ',' + j);
      if (z === undefined) continue;
      const d = Math.hypot((i + 0.5) * s - x, (j + 0.5) * s - y);
      if (d >= REACH) continue;
      const k = Math.exp(-((d / 8) ** 2));
      sum += k * z; w += k;
    }
    return w ? sum / w : null;
  }
}

export class RoadSlope {
  constructor() { this.hist = []; this.head = null; this.grade = null; this.at = 0; }
  // fix {lat, lon} or null; returns the grade in the direction you are heading, or null if unknown
  update(model, fix, now = Date.now()) {
    if (fix) {
      const [x, y] = model.xy(fix.lat, fix.lon);
      this.hist.push([x, y]); if (this.hist.length > 30) this.hist.shift();
      for (let k = this.hist.length - 2; k >= 0; k--) {          // heading: from 12 m back
        const dx = x - this.hist[k][0], dy = y - this.hist[k][1], L = Math.hypot(dx, dy);
        if (L >= 12) { this.head = [dx / L, dy / L]; break; }
      }
      if (this.head) {
        const [ux, uy] = this.head;
        const ahead = model.height(x + LOOK * ux, y + LOOK * uy), behind = model.height(x - LOOK * ux, y - LOOK * uy), here = model.height(x, y);
        // at a corner or where the data ends one side is missing: use the other with where you are
        const g = ahead != null && behind != null ? (ahead - behind) / (2 * LOOK)
          : here != null && behind != null ? (here - behind) / LOOK
          : here != null && ahead != null ? (ahead - here) / LOOK : null;
        if (g != null) { this.grade = g; this.at = now; return g; }
      }
    }
    return this.grade != null && now - this.at <= HOLD_MS ? this.grade : null;   // a short gap: keep the last slope
  }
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

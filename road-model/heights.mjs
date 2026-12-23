// Road heights on a grid of squares: used while building the route lines.
const M_LAT = 111320, REACH = 20;

export class RoadModel {
  constructor(data) {
    if (!data || data.kind !== 'road-model' || !Array.isArray(data.cells)) throw new Error('This is not a height grid.');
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


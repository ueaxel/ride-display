// Build the road height model from your own .fit rides. The file it writes shows where you ride:
// keep it off the website and out of git; load it on the phone with ☰ → Load road model.
//   node road-model/build.mjs OUT.json --around LAT,LON,KM [--around …] [--along route.json,KM] DIR_OR_FIT…
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { readFit } from '../js/reference.js';

const CELL = 8, M_LAT = 111320;
const args = process.argv.slice(2), out = args.shift(), areas = [], inputs = [];
while (args.length) {
  const a = args.shift();
  if (a === '--around') { const [lat, lon, km] = args.shift().split(',').map(Number); areas.push({ lat, lon, km }); }
  else if (a === '--along') {                                  // every point of a track (JSON holding [lat, lon] pairs)
    const [file, km] = args.shift().split(',');
    const walk = v => { if (Array.isArray(v) && v.length >= 2 && typeof v[0] === 'number' && Math.abs(v[0]) < 90 && Math.abs(v[1]) > 90) areas.push({ lat: v[0], lon: v[1], km: +km }); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
    walk(JSON.parse(fs.readFileSync(file, 'utf8')));
  } else inputs.push(a);
}
if (!out || !areas.length || !inputs.length) { console.error('usage: node road-model/build.mjs OUT.json --around LAT,LON,KM … DIR…'); process.exit(1); }
const lat0 = areas[0].lat, lon0 = areas[0].lon, mLon = M_LAT * Math.cos(lat0 * Math.PI / 180);
const boxes = areas.map(a => [(a.lon - lon0) * mLon, (a.lat - lat0) * M_LAT, (a.km * 1000) ** 2]);
const inside = (x, y) => boxes.some(([bx, by, r2]) => (x - bx) ** 2 + (y - by) ** 2 <= r2);

const files = [];
const walk = p => { if (fs.statSync(p).isDirectory()) fs.readdirSync(p).forEach(f => walk(path.join(p, f))); else if (/\.fit(\.gz)?$/i.test(p)) files.push(p); };
inputs.forEach(walk);

// points in the areas, in 1 km pieces of a ride (the watch's altimeter drifts, so each piece gets its own offset)
const pieces = [], seen = new Set();
let used = 0, skipped = 0;
for (const f of files) {
  let buf = fs.readFileSync(f);
  if (/\.gz$/i.test(f)) buf = zlib.gunzipSync(buf);
  const pts = []; let sport = null;
  try {
    for (const [msg, v] of readFit(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length))) {
      if (msg === 18 && 5 in v) sport = v[5];
      const alt = 78 in v ? v[78] : v[2];
      if (msg === 20 && 0 in v && 1 in v && 5 in v && alt !== undefined) {
        const lat = v[0] * 180 / 2 ** 31, lon = v[1] * 180 / 2 ** 31;
        pts.push({ t: v[253], x: (lon - lon0) * mLon, y: (lat - lat0) * M_LAT, z: alt / 5 - 500, d: v[5] / 100 });
      }
    }
  } catch (e) { skipped++; continue; }
  if ((sport !== null && sport !== 2) || pts.length < 30) continue;
  const key = Math.round(pts[0].t / 90) + ':' + Math.round(pts[pts.length - 1].d / 500);
  if (seen.has(key)) continue;                               // the same ride from two places
  seen.add(key);
  let piece = null, start = 0, any = false;
  for (const p of pts) {
    if (!inside(p.x, p.y)) { piece = null; continue; }
    if (!piece || p.d - start > 1000) { piece = []; start = p.d; pieces.push(piece); }
    piece.push({ key: Math.floor(p.x / CELL) + ',' + Math.floor(p.y / CELL), z: p.z });
    any = true;
  }
  if (any) used++;
}

const median = a => { a.sort((m, n) => m - n); const k = a.length >> 1; return a.length % 2 ? a[k] : (a[k - 1] + a[k]) / 2; };
const offset = pieces.map(() => 0);
let height = new Map();
for (let it = 0; it < 12; it++) {
  const obs = new Map();
  pieces.forEach((pc, i) => { for (const p of pc) { let a = obs.get(p.key); if (!a) obs.set(p.key, a = []); a.push(p.z - offset[i]); } });
  height = new Map([...obs].map(([k, a]) => [k, median(a)]));
  if (it < 11) pieces.forEach((pc, i) => { offset[i] = median(pc.map(p => p.z - height.get(p.key))); });
}
const cells = [];
for (const [k, z] of height) { const [i, j] = k.split(',').map(Number); cells.push(i, j, Math.round(z * 10)); }
fs.writeFileSync(out, JSON.stringify({ kind: 'road-model', name: path.basename(out, '.json'), cell: CELL, lat0, lon0, rides: used, cells }));
console.log(`${files.length} files, ${used} rides in the areas, ${height.size} cells, ${(fs.statSync(out).size / 1e6).toFixed(1)} MB${skipped ? `, ${skipped} unreadable` : ''}`);

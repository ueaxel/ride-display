// Add your past rides to a road-model file, so the ride screen can change its reference when you leave the route.
// The file shows where and how you ride: keep it off the website and out of git.
//   node road-model/refs.mjs MODEL.json OUT.json DIR_OR_FIT…
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { profileFromFit, interp, readFit } from '../js/reference.js';

const [inFile, outFile, ...inputs] = process.argv.slice(2);
if (!inputs.length) { console.error('usage: node road-model/refs.mjs MODEL.json OUT.json DIR…'); process.exit(1); }
const model = JSON.parse(fs.readFileSync(inFile, 'utf8')), M_LAT = 111320, mLon = M_LAT * Math.cos(model.lat0 * Math.PI / 180);
const files = [];
const walk = p => { if (fs.statSync(p).isDirectory()) fs.readdirSync(p).forEach(f => walk(path.join(p, f))); else if (/\.fit(\.gz)?$/i.test(p) && !/RideDisplay_/.test(p)) files.push(p); };
inputs.forEach(walk);

// where the road model has road, to keep only rides of this area
const squares = new Set();
for (const f of model.lines) for (let i = 0; i < f.length; i += 3) squares.add(Math.floor(f[i] / 1000) + ',' + Math.floor(f[i + 1] / 1000));

const rides = [];
for (const file of files) {
  try {
    let b = fs.readFileSync(file);
    if (/\.gz$/i.test(file)) b = zlib.gunzipSync(b);
    const buf = b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
    let sport = null;
    for (const [msg, v] of readFit(buf)) if (msg === 18 && 5 in v) sport = v[5];
    if (sport !== null && sport !== 2) continue;               // cycling only
    const P = profileFromFit(buf, { name: '' });
    const total = P.d[P.d.length - 1];
    if (!P.x || !P.a || total < 3000) continue;
    const at = (ys, d) => interp(P.d, ys, d), coslat = Math.cos(P.lat0 * Math.PI / 180);
    const f = [], cells = new Set();
    let inArea = 0, n = 0;
    for (let d = 0; d <= total; d += 10, n++) {
      const lat = P.lat0 + at(P.y, d) / 110540, lon = P.lon0 + at(P.x, d) / (coslat * 111320);
      const x = Math.round((lon - model.lon0) * mLon * 10), y = Math.round((lat - model.lat0) * M_LAT * 10);
      f.push(x, y, Math.round(at(P.t, d)), Math.round(at(P.a, d) * 10), Math.round(at(P.hr, d)), P.p ? Math.round(at(P.p, d)) : 0);
      if (squares.has(Math.floor(x / 1000) + ',' + Math.floor(y / 1000))) inArea++;
      cells.add(Math.floor(x / 500) + ',' + Math.floor(y / 500));
    }
    if (inArea < 0.8 * n) continue;
    const when = new Date((P.start + (P.tz ?? -new Date(P.start * 1000).getTimezoneOffset() * 60)) * 1000).toISOString();
    rides.push({ name: `Ride ${when.slice(0, 10)} ${when.slice(11, 16)} · ${(total / 1000).toFixed(1)} km`, start: P.start, f, cells });
  } catch (e) { /* not a ride */ }
}
// the newest of each route: a ride is left out when a newer one covers nearly all its road at about the same length
rides.sort((a, b) => b.start - a.start);
const kept = [];
for (const r of rides) {
  if (kept.some(k => Math.abs(k.f.length - r.f.length) < 0.05 * r.f.length && [...r.cells].filter(c => k.cells.has(c)).length > 0.95 * r.cells.size)) continue;
  kept.push(r);
}
model.refs = kept.map(({ name, start, f }) => ({ name, start, f }));
fs.writeFileSync(outFile, JSON.stringify(model));
console.log(`${files.length} files, ${rides.length} rides in the area, ${kept.length} different ones kept, ${(fs.statSync(outFile).size / 1e6).toFixed(1)} MB`);

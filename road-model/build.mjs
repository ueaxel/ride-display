// Build the road height model from your own .fit rides. The file it writes shows where you ride:
// keep it off the website and out of git; load it on the phone with ☰ → Load road model.
//   node road-model/build.mjs OUT.json --around LAT,LON,KM [--around …] [--along route.json,KM] DIR_OR_FIT…
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { readFit } from '../js/reference.js';
import { RoadModel } from './heights.mjs';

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
const pieces = [], tracks = [], seen = new Set();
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
  let piece = null, start = 0, any = false, track = null, last = null;
  for (const p of pts) {
    if (!inside(p.x, p.y)) { piece = null; track = null; continue; }
    if (!track || Math.hypot(p.x - last.x, p.y - last.y) > 40) tracks.push(track = []);     // a dropout breaks the line
    track.push([p.x, p.y]); last = p;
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

// route lines: ride tracks, longest first, keeping only what adds road not yet covered (plus 100 m of run-up)
const STEP = 5, COVER = 12, RUNUP = 20;                        // RUNUP in steps
const cells = [];
for (const [k, z] of height) { const [i, j] = k.split(',').map(Number); cells.push(i, j, Math.round(z * 10)); }
const grid = new RoadModel({ kind: 'road-model', version: 2, cell: CELL, lat0, lon0, lines: [], cells });
const resample = t => {
  const out = [t[0]]; let prev = t[0], need = STEP;
  for (const q of t.slice(1)) {
    let L = Math.hypot(q[0] - prev[0], q[1] - prev[1]);
    while (L >= need) { const f = need / L; prev = [prev[0] + f * (q[0] - prev[0]), prev[1] + f * (q[1] - prev[1])]; out.push(prev); L -= need; need = STEP; }
    need -= L; prev = q;
  }
  return out;
};
const covered = new Set();
const isCovered = ([x, y]) => { const i = Math.floor(x / COVER), j = Math.floor(y / COVER); for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) if (covered.has((i + a) + ',' + (j + c))) return true; return false; };
const smooth = zs => zs.map((_, i) => { let s = 0, w = 0; for (let k = -4; k <= 4; k++) { const z = zs[i + k]; if (z == null) continue; const g = Math.exp(-((k / 1.6) ** 2) / 2); s += g * z; w += g; } return s / w; });
const lines = [];
let metres = 0;
for (const t of tracks.map(resample).sort((a, b) => b.length - a.length)) {
  const fresh = t.map(p => !isCovered(p));
  if (fresh.filter(Boolean).length * STEP < 100) continue;
  const keep = new Array(t.length).fill(false);
  fresh.forEach((f, i) => { if (f) for (let k = Math.max(0, i - RUNUP); k <= Math.min(t.length - 1, i + RUNUP); k++) keep[k] = true; });
  for (let i = 0; i < t.length;) {
    if (!keep[i]) { i++; continue; }
    let j = i; while (j < t.length && keep[j]) j++;
    const run = t.slice(i, j); i = j;
    if (run.length < 10) continue;
    const z = smooth(run.map(([x, y]) => grid.height(x, y)));
    lines.push(run.flatMap(([x, y], k) => [Math.round(x * 10), Math.round(y * 10), Math.round(z[k] * 10)]));
    for (const [x, y] of run) covered.add(Math.floor(x / COVER) + ',' + Math.floor(y / COVER));
    metres += run.length * STEP;
  }
}
fs.writeFileSync(out, JSON.stringify({ kind: 'road-model', version: 2, name: path.basename(out, '.json'), step: STEP, lat0, lon0, rides: used, lines }));
console.log(`${files.length} files, ${used} rides in the areas, ${lines.length} route lines, ${(metres / 1000).toFixed(0)} km, ${(fs.statSync(out).size / 1e6).toFixed(1)} MB${skipped ? `, ${skipped} unreadable` : ''}`);

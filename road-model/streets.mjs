// Add the streets around your rides to a road-model file, so road and slope are still known when you leave
// every road you have ridden. Streets: OpenStreetMap (© contributors, ODbL). Heights: USGS 3DEP (US only).
// Your own rides' lines stay as they are; streets fill in only where you have no line.
//   node road-model/streets.mjs MODEL.json OUT.json CACHE_DIR [--km 1]
// The download asks both services for map squares around your rides: keep OUT.json off the website and out of git.
import fs from 'fs';
import path from 'path';

const args = process.argv.slice(2);
const k = args.indexOf('--km'), KM = k < 0 ? 1 : +args.splice(k, 2)[1];
const [inFile, outFile, cache] = args;
if (!cache) { console.error('usage: node road-model/streets.mjs MODEL.json OUT.json CACHE_DIR [--km 1]'); process.exit(1); }
fs.mkdirSync(cache, { recursive: true });
const model = JSON.parse(fs.readFileSync(inFile, 'utf8'));
if (model.streets) { console.error('This model already has streets: start from the file without them.'); process.exit(1); }
const STEP = model.step, M_LAT = 111320, mLon = M_LAT * Math.cos(model.lat0 * Math.PI / 180);
const xy = (lat, lon) => [(lon - model.lon0) * mLon, (lat - model.lat0) * M_LAT];
const TLAT = 0.02, TLON = 0.025, PX = 500;                  // map square, and height pixels per square side (~4.5 m)

// where your rides are: 100 m squares within KM of a line, and the 5 m squares a line runs through
const near = new Set(), own = new Set(), reach = Math.ceil(KM * 10);
for (const f of model.lines) for (let i = 0; i < f.length; i += 3) {
  const x = f[i] / 10, y = f[i + 1] / 10;
  own.add(Math.floor(x / 5) + ',' + Math.floor(y / 5));
  if (i % 30) continue;
  const cx = Math.floor(x / 100), cy = Math.floor(y / 100);
  for (let a = -reach; a <= reach; a++) for (let b = -reach; b <= reach; b++) if (a * a + b * b <= reach * reach) near.add((cx + a) + ',' + (cy + b));
}
const inArea = ([x, y]) => near.has(Math.floor(x / 100) + ',' + Math.floor(y / 100));
const covered = ([x, y]) => {                                // a ride line within ~15 m
  const i = Math.floor(x / 5), j = Math.floor(y / 5);
  for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) if (a * a + b * b <= 9 && own.has((i + a) + ',' + (j + b))) return true;
  return false;
};
const tiles = new Set();
for (const s of near) {
  const [a, b] = s.split(',').map(Number);
  for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const lat = model.lat0 + (b + dy) * 100 / M_LAT, lon = model.lon0 + (a + dx) * 100 / mLon;
    tiles.add(Math.floor(lat / TLAT) + ',' + Math.floor(lon / TLON));
  }
}
const box = key => { const [i, j] = key.split(',').map(Number); return [i * TLAT, j * TLON, (i + 1) * TLAT, (j + 1) * TLON]; };

const wait = s => new Promise(r => setTimeout(r, s * 1000));
async function get(url, opts = {}, tries = 6) {
  for (let n = 1; ; n++) {
    try {
      const r = await fetch(url, { ...opts, headers: { 'User-Agent': 'ride-road-builder', ...opts.headers }, signal: AbortSignal.timeout(180000) });
      if (!r.ok) throw new Error('server answered ' + r.status);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) { if (n >= tries) throw e; await wait(10 * n); }
  }
}

// ---- streets
const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const TYPES = 'primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street|road|service|cycleway|path|track';
async function streets(keys, name) {
  const file = path.join(cache, name);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const q = `[out:json][timeout:150];(${keys.map(t => `way(${box(t).map(v => v.toFixed(5)).join(',')})["highway"~"^(${TYPES})$"]["service"!~"driveway|parking_aisle|drive-through"]["access"!~"^(private|no)$"];`).join('')});out body geom qt;`;
  let last;
  for (let n = 0; n < 9; n++) {
    try {
      const j = JSON.parse(await get(SERVERS[n % 3], { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }, 1));
      if (j.remark) throw new Error(j.remark);
      fs.writeFileSync(file, JSON.stringify(j.elements));
      return j.elements;
    } catch (e) { last = e; await wait(15); }
  }
  throw last;
}
const ways = new Map(), keys = [...tiles].sort();
for (let i = 0; i < keys.length; i += 8) {
  for (const w of await streets(keys.slice(i, i + 8), `streets_${keys[i]}_${keys.slice(i, i + 8).length}.json`)) if (w.geometry) ways.set(w.id, w);
  console.log(`streets: ${Math.min(i + 8, keys.length)} of ${keys.length} squares, ${ways.size} ways`);
}

// ---- join ways end to end where the road carries on (less than 45 degrees), so lines are long
const list = [...ways.values()].map(w => ({
  nodes: w.nodes, p: w.geometry.map(g => xy(g.lat, g.lon)),
  flat: w.nodes.map(() => !!(w.tags.bridge && w.tags.bridge !== 'no') || !!(w.tags.tunnel && w.tags.tunnel !== 'no')),
}));
const ends = new Map();                                      // node -> ways ending there
list.forEach((w, n) => { for (const id of [w.nodes[0], w.nodes[w.nodes.length - 1]]) { if (!ends.has(id)) ends.set(id, []); ends.get(id).push(n); } });
const dirOf = (p, a, b) => { const dx = p[b][0] - p[a][0], dy = p[b][1] - p[a][1], L = Math.hypot(dx, dy) || 1; return [dx / L, dy / L]; };
const used = list.map(() => false), chains = [];
const turned = w => ({ nodes: w.nodes.slice().reverse(), p: w.p.slice().reverse(), flat: w.flat.slice().reverse() });
function extend(c) {
  for (;;) {
    const id = c.nodes[c.nodes.length - 1], [ux, uy] = dirOf(c.p, c.p.length - 2, c.p.length - 1);
    let best = null;
    for (const n of ends.get(id) || []) {
      if (used[n]) continue;
      const w = list[n].nodes[0] === id ? list[n] : turned(list[n]);
      const [vx, vy] = dirOf(w.p, 0, 1), cos = ux * vx + uy * vy;
      if (cos > 0.7 && (!best || cos > best.cos)) best = { n, w, cos };
    }
    if (!best) return c;
    used[best.n] = true;
    c.flat[c.flat.length - 1] ||= best.w.flat[0];
    for (const key of ['nodes', 'p', 'flat']) c[key].push(...best.w[key].slice(1));
  }
}
const length = w => w.p.reduce((s, q, i) => i ? s + Math.hypot(q[0] - w.p[i - 1][0], q[1] - w.p[i - 1][1]) : 0, 0);
for (const n of list.map((_, i) => i).sort((a, b) => length(list[b]) - length(list[a]))) {
  if (used[n]) continue;
  used[n] = true;
  const w = list[n], c = extend({ nodes: w.nodes.slice(), p: w.p.slice(), flat: w.flat.slice() });
  chains.push(turned(extend(turned(c))));
}

// every STEP metres; a point on a bridge or in a tunnel is marked (the ground height there is not the road's)
function resample(c) {
  const out = [{ q: c.p[0], flat: c.flat[0] }];
  let prev = c.p[0], need = STEP;
  for (let i = 1; i < c.p.length; i++) {
    const q = c.p[i], flat = c.flat[i] && c.flat[i - 1];
    let L = Math.hypot(q[0] - prev[0], q[1] - prev[1]);
    while (L >= need) { const f = need / L; prev = [prev[0] + f * (q[0] - prev[0]), prev[1] + f * (q[1] - prev[1])]; out.push({ q: prev, flat }); L -= need; need = STEP; }
    need -= L; prev = q;
  }
  return out;
}

// ---- heights
const dems = new Map();
function readTiff(b) {                                       // uncompressed, tiled, 32-bit float, as the service sends it
  if (b.toString('latin1', 0, 2) !== 'II') throw new Error('not the expected height file');
  const tags = {}, o = b.readUInt32LE(4);
  for (let i = 0; i < b.readUInt16LE(o); i++) {
    const e = o + 2 + 12 * i, type = b.readUInt16LE(e + 2), count = b.readUInt32LE(e + 4), size = type === 3 ? 2 : 4;
    const at = count * size <= 4 ? e + 8 : b.readUInt32LE(e + 8);
    tags[b.readUInt16LE(e)] = Array.from({ length: Math.min(count, 5000) }, (_, k) => type === 3 ? b.readUInt16LE(at + 2 * k) : b.readUInt32LE(at + 4 * k));
  }
  const W = tags[256][0], H = tags[257][0], tw = tags[322][0], th = tags[323][0];
  if (tags[259][0] !== 1 || tags[258][0] !== 32 || tags[339][0] !== 3) throw new Error('unexpected height file format');
  const z = new Float32Array(W * H), across = Math.ceil(W / tw);
  tags[324].forEach((at, t) => {
    const x0 = (t % across) * tw, y0 = Math.floor(t / across) * th;
    for (let y = 0; y < th && y0 + y < H; y++) for (let x = 0; x < tw && x0 + x < W; x++) z[(y0 + y) * W + x0 + x] = b.readFloatLE(at + 4 * (y * tw + x));
  });
  return { W, H, z };
}
async function dem(key) {
  if (dems.has(key)) return dems.get(key);
  const file = path.join(cache, `height_${key}.tif`), [s, w, n, e] = box(key);
  if (!fs.existsSync(file)) {
    const url = `https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage?bbox=${w.toFixed(5)},${s.toFixed(5)},${e.toFixed(5)},${n.toFixed(5)}` +
      `&bboxSR=4326&imageSR=4326&size=${PX},${PX}&adjustAspectRatio=false&format=tiff&compression=None&pixelType=F32&interpolation=RSP_BilinearInterpolation&f=image`;
    const b = await get(url);
    readTiff(b);
    fs.writeFileSync(file, b);
  }
  const d = readTiff(fs.readFileSync(file));
  dems.set(key, d);
  return d;
}
async function height([x, y]) {
  const lat = model.lat0 + y / M_LAT, lon = model.lon0 + x / mLon, key = Math.floor(lat / TLAT) + ',' + Math.floor(lon / TLON);
  const { W, H, z } = await dem(key), [s, w, n, e] = box(key);
  const cx = Math.max(0, Math.min(W - 1.001, (lon - w) / (e - w) * W - 0.5)), cy = Math.max(0, Math.min(H - 1.001, (n - lat) / (n - s) * H - 0.5));
  const i = Math.floor(cx), j = Math.floor(cy), a = cx - i, b = cy - j, v = (p, q) => z[q * W + p];
  const h = v(i, j) * (1 - a) * (1 - b) + v(i + 1, j) * a * (1 - b) + v(i, j + 1) * (1 - a) * b + v(i + 1, j + 1) * a * b;
  return h > -100 && h < 5000 ? h : null;
}
const smooth = zs => zs.map((_, i) => { let s = 0, w = 0; for (let k = -8; k <= 8; k++) { const z = zs[i + k]; if (z == null) continue; const g = Math.exp(-((k / 3) ** 2) / 2); s += g * z; w += g; } return s / w; });

// ---- keep the stretches in the area that no ride line covers, with 40 m of run-up so they join up
const RUNUP = Math.round(40 / STEP), lines = [];
let metres = 0;
for (const c of chains) {
  const t = resample(c);
  if (!t.some(p => inArea(p.q) && !covered(p.q))) continue;
  const raw = [];
  for (const p of t) raw.push(inArea(p.q) ? await height(p.q) : null);
  for (let i = 0; i < t.length; i++) {                       // bridges and tunnels: straight between the two ends
    if (!t[i].flat) continue;
    let j = i; while (j < t.length && t[j].flat) j++;
    const a = Math.max(0, i - 2), b = Math.min(t.length - 1, j + 1);
    if (raw[a] != null && raw[b] != null) for (let k = a + 1; k < b; k++) raw[k] = raw[a] + (k - a) / (b - a) * (raw[b] - raw[a]);
    i = j;
  }
  const z = smooth(raw), keep = new Array(t.length).fill(false);
  t.forEach((p, i) => { if (inArea(p.q) && !covered(p.q)) for (let k = Math.max(0, i - RUNUP); k <= Math.min(t.length - 1, i + RUNUP); k++) keep[k] = raw[k] != null; });
  for (let i = 0; i < t.length;) {
    if (!keep[i]) { i++; continue; }
    let j = i; while (j < t.length && keep[j]) j++;
    if (j - i >= 6) {
      lines.push(t.slice(i, j).flatMap((p, k) => [Math.round(p.q[0] * 10), Math.round(p.q[1] * 10), Math.round(z[i + k] * 10)]));
      metres += (j - i) * STEP;
    }
    i = j;
  }
}
const mine = model.lines.length;
model.lines.push(...lines);
model.streets = { lines: lines.length, km: Math.round(metres / 1000), within: KM, ownLines: mine };
fs.writeFileSync(outFile, JSON.stringify(model));
console.log(`${mine} ride lines + ${lines.length} street lines (${(metres / 1000).toFixed(0)} km), ${dems.size} height squares, ${(fs.statSync(outFile).size / 1e6).toFixed(1)} MB`);

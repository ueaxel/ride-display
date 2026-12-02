// Ride Compare, step 1: the ride library (every .fit in a folder, summarised
// once and kept in the browser) and the map maths (which rides are in the
// window, which ride a click hit). The page is ride-compare/index.html.
// See app-guide: ride-compare/Plan_*.md.
import { readFit, readGpx } from './reference.js';

const FIT_EPOCH = 631065600;           // 1989-12-31 in Unix seconds

// ---- one .fit -> a small summary with a simplified track -----------------
// { name, start (Unix ms), tz (seconds east of UTC or null), km, minutes, indoor,
//   has: { gps, hr, power, cadence, hrv }, track: [[lat, lon], ...] }
export function summarizeFit(buffer, name = '') {
  let first = null, last = null, tz = null, dist = 0, sub = null;
  const has = { gps: false, hr: false, power: false, cadence: false, hrv: false };
  const pts = [];
  for (const [msg, v] of readFit(buffer)) {
    if (msg === 20 && 253 in v) {
      if (first === null) first = v[253];
      last = v[253];
      if (5 in v) dist = v[5] / 100;
      if (v[3] > 0) has.hr = true;
      if (v[7] > 0) has.power = true;
      if (v[4] > 0) has.cadence = true;
      if (0 in v && 1 in v) pts.push([v[0] * 180 / 2 ** 31, v[1] * 180 / 2 ** 31]);
    } else if (msg === 78) has.hrv = true;
    else if (msg === 34 && 253 in v && 5 in v) tz = v[5] - v[253];
    else if (msg === 18 && 6 in v) sub = v[6];
  }
  if (first === null) throw new Error('No records in this .fit file.');
  has.gps = pts.length > 1;
  return {
    name: name.replace(/\.fit$/i, ''), start: (first + FIT_EPOCH) * 1000, tz,
    km: dist / 1000, minutes: Math.round((last - first) / 60),
    indoor: sub === 6 || sub === 58 || !has.gps,        // indoor_cycling / virtual_activity / no position
    has, track: thin(pts),
  };
}

// ---- one .gpx (Strava's archive keeps rides that did not come from a Garmin as GPX: time, position, elevation) ----
// Same summary shape as a .fit; `sport` is the track's <type> (cycling, running, walking ...)
const R_EARTH = 6371000;
export const haversine = (a, b) => { const r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r, h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2; return 2 * R_EARTH * Math.asin(Math.sqrt(h)); };
export function summarizeGpx(text, name = '') {
  const g = readGpx(text), pts = g.pts;
  const t0 = pts.find(p => p.time != null)?.time, t1 = [...pts].reverse().find(p => p.time != null)?.time;
  if (t0 == null) throw new Error('This .gpx has no times (a route, not a ride).');
  let dist = 0; for (let i = 1; i < pts.length; i++) dist += haversine([pts[i - 1].lat, pts[i - 1].lon], [pts[i].lat, pts[i].lon]);
  const sport = (text.match(/<trk>[\s\S]*?<type>([^<]*)<\/type>/i) || [])[1]?.trim().toLowerCase() || null;
  return {
    name: (g.name || name).replace(/\.gpx(\.gz)?$/i, ''), start: t0 * 1000, tz: null, km: dist / 1000, minutes: Math.round(((t1 ?? t0) - t0) / 60),
    indoor: false, sport, has: { gps: true, hr: pts.some(p => p.hr != null), power: pts.some(p => p.power != null), cadence: pts.some(p => p.cad != null), hrv: false },
    track: thin(pts.map(p => [p.lat, p.lon])),
  };
}
const isCycling = sport => !sport || /cycl|ride|bik/.test(sport);       // walks, runs and hikes in a Strava archive are not rides
export const onlyRides = list => ({ rides: list.filter(r => isCycling(r.sport)), other: list.filter(r => !isCycling(r.sport)).length });

// keep a point only when it is >= minM metres from the last kept one, then at most maxN points
export function thin(pts, minM = 8, maxN = 2500) {
  if (pts.length < 3) return pts.map(p => [round5(p[0]), round5(p[1])]);
  const kx = 111320 * Math.cos(pts[0][0] * Math.PI / 180), ky = 110540, out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const l = out[out.length - 1];
    if (Math.hypot((pts[i][1] - l[1]) * kx, (pts[i][0] - l[0]) * ky) >= minM) out.push(pts[i]);
  }
  out.push(pts[pts.length - 1]);
  const step = Math.ceil(out.length / maxN);
  const keep = step > 1 ? out.filter((_, i) => i % step === 0 || i === out.length - 1) : out;
  return keep.map(p => [round5(p[0]), round5(p[1])]);
}
const round5 = x => Math.round(x * 1e5) / 1e5;

// "261130_0745": the activity's start as yymmdd_hhmm, in the time zone the ride was recorded in
// (tz from the file when it has one, else this browser's)
export function stamp(startMs, tz = null) {
  const d = new Date(tz == null ? startMs - new Date(startMs).getTimezoneOffset() * 60000 : startMs + tz * 1000);
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getUTCFullYear() % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}_${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
}

// ---- map maths: metres on a flat plane around lat0 / lon0 ---------------
export function projection(lat0, lon0) {
  const kx = 111320 * Math.cos(lat0 * Math.PI / 180), ky = 110540;
  return {
    xy: (lat, lon) => [(lon - lon0) * kx, (lat - lat0) * ky],
    ll: (x, y) => [lat0 + y / ky, lon0 + x / kx],
  };
}

// give every ride its metre track (r.xy) and bounding box (r.box = [x0, y0, x1, y1])
export function prepare(rides, proj) {
  for (const r of rides) {
    r.xy = r.track.map(p => proj.xy(p[0], p[1]));
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of r.xy) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    r.box = [x0, y0, x1, y1];
  }
  return rides;
}

// rides with any part of their track inside the window [x0, y0, x1, y1] (metres), newest first
export function ridesInWindow(rides, win) {
  const [wx0, wy0, wx1, wy1] = win;
  return rides.filter(r => {
    if (!r.box || r.box[0] > wx1 || r.box[2] < wx0 || r.box[1] > wy1 || r.box[3] < wy0) return false;
    return r.xy.some(([x, y]) => x >= wx0 && x <= wx1 && y >= wy0 && y <= wy1);
  }).sort((a, b) => b.start - a.start);
}

// rides whose line passes within `tol` metres of (x, y), nearest first: [{ ride, d }]
export function ridesAt(rides, x, y, tol) {
  const hits = [];
  for (const r of rides) {
    if (!r.box || x < r.box[0] - tol || x > r.box[2] + tol || y < r.box[1] - tol || y > r.box[3] + tol) continue;
    let best = Infinity;
    for (let i = 1; i < r.xy.length; i++) {
      const d = segDist(x, y, r.xy[i - 1], r.xy[i]);
      if (d < best) best = d;
    }
    if (r.xy.length === 1) best = Math.hypot(x - r.xy[0][0], y - r.xy[0][1]);
    if (best <= tol) hits.push({ ride: r, d: best });
  }
  return hits.sort((a, b) => a.d - b.d);
}
function segDist(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// box around everything (for the first view): [x0, y0, x1, y1], or null
export function allBox(rides) {
  let b = null;
  for (const r of rides) if (r.box && r.box[0] <= r.box[2]) b = b ? [Math.min(b[0], r.box[0]), Math.min(b[1], r.box[1]), Math.max(b[2], r.box[2]), Math.max(b[3], r.box[3])] : [...r.box];
  return b;
}

// ---- reading a file: .fit, or .fit.gz (Strava's archive keeps your original uploads gzipped) -------
export async function readFitBuffer(file) {
  let buf = await file.arrayBuffer();
  const b = new Uint8Array(buf);
  if (b[0] === 0x1f && b[1] === 0x8b) {                                  // gzip magic bytes
    const unzipped = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    buf = await new Response(unzipped).arrayBuffer();
  }
  return buf;
}
const FIT_NAME = /\.(fit|gpx)(\.gz)?$/i;          // files this page reads: .fit and .gpx, each also gzipped

// ---- the same ride in two places (Garmin export and Strava export, watch folder and export) -------------------
// Two summaries are one ride when they start within 90 s of each other and cover the same distance (3 %, at least
// 0.3 km). The one with more recorded information is kept (heartbeat intervals, power, heart rate, position); the other
// file is listed in `alsoIn` of the kept one. Returns { rides (newest first), dupes: number removed }.
export function dedupeRides(list) {
  const score = r => (r.has?.hrv ? 8 : 0) + (r.has?.power ? 4 : 0) + (r.has?.hr ? 2 : 0) + (r.has?.gps ? 1 : 0) + Math.min(0.5, (r.track?.length || 0) / 1e4);
  const keep = []; let dupes = 0;
  for (const r of [...list].sort((a, b) => a.start - b.start)) {
    const m = keep.slice(-6).find(k => Math.abs(k.start - r.start) <= 90000 && Math.abs(k.km - r.km) <= Math.max(0.3, 0.03 * Math.max(k.km, r.km)));
    if (!m) { keep.push(r); continue; }
    dupes++;
    if (score(r) > score(m)) { r.alsoIn = [...(m.alsoIn || []), m.path]; keep[keep.indexOf(m)] = r; }
    else m.alsoIn = [...(m.alsoIn || []), r.path];
  }
  return { rides: keep.sort((a, b) => b.start - a.start), dupes };
}

// ---- folder scan + cache (IndexedDB 'ride-compare') ----------------------
function db() {
  return new Promise((resolve, reject) => {
    const q = indexedDB.open('ride-compare', 1);
    q.onupgradeneeded = () => { q.result.createObjectStore('rides'); q.result.createObjectStore('misc'); };
    q.onsuccess = () => resolve(q.result);
    q.onerror = () => reject(q.error);
  });
}
const idb = async (store, mode, f) => {
  const d = await db();
  return new Promise((res, rej) => { const t = d.transaction(store, mode), r = f(t.objectStore(store)); t.oncomplete = () => res(r.result); t.onerror = () => rej(t.error); });
};
export const saveMisc = (k, v) => idb('misc', 'readwrite', s => s.put(v, k)).catch(() => {});
export const loadMisc = k => idb('misc', 'readonly', s => s.get(k)).catch(() => null);
export const cachedRides = () => idb('rides', 'readonly', s => s.getAll()).then(a => a || []).catch(() => []);
async function putRides(list, removeKeys = []) {
  const d = await db();
  await new Promise((res, rej) => {
    const t = d.transaction('rides', 'readwrite'), s = t.objectStore('rides');
    for (const r of list) s.put(r, r.key);
    for (const k of removeKeys) s.delete(k);
    t.oncomplete = res; t.onerror = () => rej(t.error);
  });
}

// every .fit and .gpx (also gzipped) in a folder and its subfolders (up to 3 deep; hidden and _ folders skipped)
// -> [{ path, size, modified, file() }]
export async function findFits(dir, prefix = '', depth = 0, out = []) {
  for await (const e of dir.values()) {
    if (e.name.startsWith('.') || e.name.startsWith('_')) continue;
    if (e.kind === 'file' && FIT_NAME.test(e.name)) {
      const f = await e.getFile();
      out.push({ path: prefix + e.name, size: f.size, modified: f.lastModified, file: async () => f });
    } else if (e.kind === 'directory' && depth < 3) await findFits(e, `${prefix}${e.name}/`, depth + 1, out);
  }
  return out;
}
// the same from a <input type=file webkitdirectory> (browsers without the folder picker)
export function fitsFromFileList(files) {
  return [...files].filter(f => FIT_NAME.test(f.name) && !(f.webkitRelativePath || '').split('/').some(p => p.startsWith('.') || p.startsWith('_')))
    .map(f => ({ path: f.webkitRelativePath || f.name, size: f.size, modified: f.lastModified, file: async () => f }));
}

// Summarise each file once (kept by path + size + modified time). Returns the rides
// found, newest first. Rides that are no longer in the folder are forgotten.
export async function scan(entries, onProgress = () => {}) {
  const old = new Map((await cachedRides()).map(r => [r.key, r]));
  const rides = [], fresh = [], seen = new Set(), bad = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i], key = `${e.path}|${e.size}|${e.modified}`;
    seen.add(key);
    onProgress(i + 1, entries.length);
    if (old.has(key)) { rides.push(old.get(key)); continue; }
    try {
      const base = e.path.split('/').pop().replace(/\.gz$/i, ''), buf = await readFitBuffer(await e.file());
      const s = /\.gpx$/i.test(base) ? summarizeGpx(new TextDecoder().decode(buf), base) : summarizeFit(buf, base);
      const r = { ...s, key, path: e.path, folder: e.path.includes('/') ? e.path.slice(0, e.path.lastIndexOf('/')) : '' };
      rides.push(r); fresh.push(r);
      if (fresh.length % 25 === 0) await putRides(fresh.splice(0));
    } catch (err) { bad.push(e.path); }                      // not a ride (settings, monitoring) or damaged: skipped, counted
  }
  await putRides(fresh, [...old.keys()].filter(k => !seen.has(k)));
  const out = rides.sort((a, b) => b.start - a.start);
  out.bad = bad;                                          // paths that could not be read
  return out;
}

// node tests/check_ridelib.mjs: Ride Compare library (summary of a .fit, yymmdd_hhmm,
// rides in the map window, which ride a click hits).
import { buildFit } from '../js/fitwriter.js';
import { gzipSync } from 'zlib';
import { readFitBuffer, dedupeRides, summarizeFit, thin, stamp, projection, prepare, ridesInWindow, ridesAt, allBox } from '../js/ridelib.js';
let fails = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };

// a ride along a line of latitude, one point per second at 8 m/s
function ride({ lat0 = 53.35, lon0 = -6.26, dLon = 0.0001, n = 200, t0 = Date.UTC(2026, 10, 30, 7, 45, 0), indoor = false, rr = false } = {}) {
  const idx = Array.from({ length: n }, (_, i) => i), arr = v => idx.map(() => v);
  const S = { wall: idx.map(i => t0 + i * 1000), power: arr(150), hr: arr(140), cad: arr(90), speed: arr(8), dist: idx.map(i => i * 8),
    lat: indoor ? arr(null) : arr(lat0), lon: indoor ? arr(null) : idx.map(i => lon0 + i * dLon), alt: arr(null) };
  if (rr) S.rr = idx.map(i => i % 5 === 0 ? [0.8, 0.8, 0.8] : null);
  return buildFit(S, { indoor }).buffer.slice(0);
}

// ---- summary of one .fit
const s = summarizeFit(ride({ rr: true }), 'morning.fit');
check('name without .fit', s.name, 'morning');
check('start is the first record (Unix ms, UTC)', Math.abs(s.start - Date.UTC(2026, 10, 30, 7, 45, 0)) <= 1000, true);
check('distance km', Math.round(s.km * 10) / 10, 1.6);
check('minutes', s.minutes, 3);
check('sensors', s.has, { gps: true, hr: true, power: true, cadence: true, hrv: true });
check('outdoor with a track', [s.indoor, s.track.length > 2], [false, true]);
const t = summarizeFit(ride({ indoor: true }), 'trainer.fit');
check('trainer ride without position is indoor, no track', [t.indoor, t.has.gps, t.track.length], [true, false, 0]);
check('no hrv without R-R', t.has.hrv, false);
let err = null; try { summarizeFit(new Uint8Array([1, 2, 3, 4]).buffer); } catch (e) { err = e.message; }
check('not a .fit is an error', typeof err, 'string');

// ---- thinning: a straight 1.6 km line keeps few points, ends are kept
const dense = Array.from({ length: 1000 }, (_, i) => [53.35, -6.26 + i * 0.00001]);
const th = thin(dense);
check('thin keeps the ends', [th[0][1], th[th.length - 1][1]], [-6.26, -6.25001]);
check('thin drops points closer than 8 m', th.length < dense.length / 5, true);
check('thin caps the point count', thin(Array.from({ length: 20000 }, (_, i) => [53.35, -6.26 + i * 0.0001]), 8, 2500).length <= 2501, true);

// ---- yymmdd_hhmm
check('stamp in the ride\'s time zone (+1 h)', stamp(Date.UTC(2026, 10, 30, 7, 45), 3600), '261130_0845');
check('stamp in UTC', stamp(Date.UTC(2026, 10, 30, 7, 45), 0), '261130_0745');
check('stamp pads', stamp(Date.UTC(2027, 0, 5, 3, 4), 0), '270105_0304');

// ---- map window and clicks: A near the start, B 5 km east, C overlaps A's road
const mk = (name, lat, lon, start) => ({ name, start, key: name, track: [[lat, lon], [lat, lon + 0.01]] });
const rides = [mk('A', 53.35, -6.26, 3), mk('B', 53.35, -6.18, 2), mk('C', 53.3502, -6.255, 1)];
const proj = projection(53.35, -6.26);
prepare(rides, proj);
const win = (lat, lon, w, h) => { const [x, y] = proj.xy(lat, lon); return [x - w, y - h, x + w, y + h]; };
check('window on A and C only, newest first', ridesInWindow(rides, win(53.35, -6.255, 800, 500)).map(r => r.name), ['A', 'C']);
check('window on B only', ridesInWindow(rides, win(53.35, -6.17, 200, 500)).map(r => r.name), ['B']);
check('window in the sea: none', ridesInWindow(rides, win(53.6, -6.26, 200, 200)), []);
const [px, py] = proj.xy(53.35, -6.25);
check('click on the shared road hits A, C (A is nearer)', ridesAt(rides, px, py, 30).map(h => h.ride.name), ['A', 'C']);
check('click far from any line hits nothing', ridesAt(rides, px, py + 500, 30), []);
check('click on B only', ridesAt(rides, ...proj.xy(53.35, -6.17), 30).map(h => h.ride.name), ['B']);
const b = allBox(rides);
check('box around all rides', b[0] < b[2] && b[1] < b[3], true);

// ---- .fit.gz (Strava's archive): read through gzip, summary identical to the plain file
{
  const plain = ride({ rr: true }), fileLike = (name, buf) => ({ name, arrayBuffer: async () => buf });
  const gz = gzipSync(Buffer.from(plain)), gzBuf = gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.length);
  const a = summarizeFit(await readFitBuffer(fileLike('1.fit.gz', gzBuf)), '1.fit'), b = summarizeFit(await readFitBuffer(fileLike('1.fit', plain)), '1.fit');
  check('gzip file reads the same as the plain .fit', [a.start, a.km, a.has, a.track.length], [b.start, b.km, b.has, b.track.length]);
  check('a plain file passes through untouched', (await readFitBuffer(fileLike('x.fit', plain))).byteLength, plain.byteLength);
  let err2 = null; try { await readFitBuffer(fileLike('bad.fit.gz', Uint8Array.from([0x1f, 0x8b, 1, 2, 3]).buffer)); } catch (e) { err2 = e.name; } check('a damaged gzip is an error (the file is skipped)', typeof err2, 'string');
}
// ---- the same ride from two places
{
  const mk = (path, start, km, has, n = 100) => ({ path, key: path, start, km, has, track: new Array(n).fill([53.3, -6.2]) });
  const t0 = Date.UTC(2026, 10, 30, 7, 45);
  const garmin = mk('garmin-export/1.fit', t0, 42.0, { gps: true, hr: true, power: true, hrv: true });
  const strava = mk('strava-export/987.fit', t0 + 20000, 42.1, { gps: true, hr: true, power: false, hrv: false });   // 20 s later start, same ride
  const other = mk('watch/2.fit', t0 + 3600e3, 42.0, { gps: true, hr: true });                                          // an hour later: another ride
  const shortOne = mk('watch/3.fit', t0, 5.0, { gps: true });                                                           // same start, very different distance
  const d = dedupeRides([strava, other, garmin, shortOne]);
  check('duplicates removed, the richer file is kept', [d.dupes, d.rides.map(r => r.path)], [1, ['watch/2.fit', 'garmin-export/1.fit', 'watch/3.fit']]);
  check('the other copy is noted', d.rides.find(r => r.path === 'garmin-export/1.fit').alsoIn, ['strava-export/987.fit']);
  check('nothing to remove', dedupeRides([garmin, other]).dupes, 0);
  const third = mk('watch/1.fit', t0 + 5000, 42.0, { gps: true, hr: true, power: true, hrv: true, extra: 1 });
  check('three copies of one ride', [dedupeRides([strava, garmin, third]).dupes, dedupeRides([strava, garmin, third]).rides.length], [2, 1]);
}
process.exit(fails ? 1 : 0);

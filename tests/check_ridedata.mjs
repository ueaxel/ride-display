// node tests/check_ridedata.mjs: Ride Compare step 2: samples, matching onto a base road, smoothing, lookup.
import { buildFit } from '../js/fitwriter.js';
import { projection } from '../js/ridelib.js';
import { loadSeries, makeRoute, matchToRoute, smooth, onAxis, sampleAt, timeGap, prepareRide } from '../js/ridedata.js';
let fails = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };
const near = (name, v, lo, hi) => { const ok = v >= lo && v <= hi; if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, v, `(want ${lo}..${hi})`); };

const proj = projection(53.35, -6.26), M = 8;           // 8 m per second, one sample per second
// a ride along the x axis (east), n seconds, starting `x0` metres from the origin, `dy` metres north of it
function line({ n = 200, x0 = 0, dy = 0, speedUp = 1, t0 = 0 } = {}) {
  const idx = Array.from({ length: n }, (_, i) => i), ll = i => proj.ll(x0 + i * M, dy);
  const s = { tz: 0, n, t: idx.map(i => i / speedUp + t0), elapsed: idx.map(i => i), dist: idx.map(i => i * M),
    lat: idx.map(i => ll(i)[0]), lon: idx.map(i => ll(i)[1]), alt: idx.map(() => 20), speed: idx.map(() => 28.8),
    power: idx.map(i => 100 + i), hr: idx.map(() => 140), cad: idx.map(() => 0) };
  return s;
}

// ---- loadSeries from a real .fit written by the app
{
  const n = 30, idx = Array.from({ length: n }, (_, i) => i), arr = v => idx.map(() => v);
  const S = { wall: idx.map(i => Date.UTC(2026, 10, 30, 7, 0, 0) + i * 1000), power: idx.map(i => 100 + i), hr: arr(140), cad: arr(90), speed: arr(8), dist: idx.map(i => i * 8),
    lat: arr(53.35), lon: idx.map(i => -6.26 + i * 0.0001), alt: arr(null) };
  const s = loadSeries(buildFit(S, { indoor: false }).buffer.slice(0));
  check('series length', s.n, n);
  check('power and hr', [s.power[5], s.hr[5]], [105, 140]);
  check('speed in km/h', Math.round(s.speed[3]), 29);
  check('moving seconds', s.t[10] - s.t[0], 10);
  check('distance m', s.dist[29], 232);
}

// ---- matching: base = A (200 s, 1.6 km). B rides the same road 60 s later start, C leaves it
const A = line();
const route = makeRoute(A, proj);
check('route thinned to >= 5 m', route.x.length <= A.n && route.x.length > 100, true);
const B = line({ n: 150, x0: 400 });                       // joins 400 m along, rides 1.2 km
const mB = matchToRoute(route, B, proj);
near('B starts at 400 m along the base', mB[0], 395, 405);
near('B ends at 1592 m', mB[149], 1585, 1600);
check('B matched everywhere', mB.every(v => v != null), true);
const C = line({ n: 200, dy: 100 });                        // runs 100 m north: never on the road
check('C is never matched', matchToRoute(route, C, proj).every(v => v == null), true);
// D: 100 s on the road, 40 s on a detour (100 m north), then back
const D = line({ n: 200 }); for (let i = 80; i < 120; i++) { const [la, lo] = proj.ll(i * M, 100); D.lat[i] = la; D.lon[i] = lo; }
const mD = matchToRoute(route, D, proj);
check('detour is a gap, road before and after is matched', [mD[50] != null, mD[100] == null, mD[150] != null], [true, true, true]);
near('after the detour D is back at the right place', mD[150], 1190, 1210);
// a loop: the base goes out and comes back along the same road; a ride that does the same must not jump to the first pass
{
  const n = 120, ll = i => proj.ll((i < 60 ? i : 119 - i) * M, i < 60 ? 0 : 3);   // out and back, 3 m apart
  const idx = Array.from({ length: n }, (_, i) => i);
  const L = { ...line({ n }), lat: idx.map(i => ll(i)[0]), lon: idx.map(i => ll(i)[1]), dist: idx.map(i => i * M) };
  const r2 = makeRoute(L, proj), m = matchToRoute(r2, L, proj);
  near('loop: out leg', m[30], 230, 250); near('loop: back leg is later, not the first pass', m[90], 700, 740);
}
check('too short a route matches nothing', matchToRoute({ x: [0], y: [0], d: [0] }, B, proj).every(v => v == null), true);

// ---- smoothing and lookup
check('smooth 1 keeps values', smooth([1, 2, 3], 1), [1, 2, 3]);
check('smooth 3 averages', smooth([0, 3, 6, 9, 12], 3).map(v => Math.round(v * 10) / 10), [1.5, 3, 6, 9, 10.5]);
check('smooth skips nulls (no filling in)', smooth([2, null, 4, 6], 3), [2, null, 5, 5]);
const ax = onAxis([null, 10, 20, 15, null, 30]);
check('axis is monotone (jitter flattened)', [...ax.x], [10, 20, 20, 30]);
check('sampleAt nearest', [sampleAt(ax, 12), sampleAt(ax, 29), sampleAt(ax, 500), sampleAt(onAxis([]), 5)], [1, 5, -1, -1]);

// ---- time against the base: same road at the same speed 10 s later, = +10 s; at double speed = ahead
{
  const slow = line({ n: 200, t0: 10 }), fast = line({ n: 100, speedUp: 2 });
  const g1 = timeGap(A, slow, slow.dist), g2 = timeGap(A, fast, fast.dist);
  near('same road, 10 s later: +10 s', g1[50], 9.9, 10.1);
  near('twice as fast: 25 s ahead after 50 s of base', g2[99], -50, -48);
}

// ---- prepareRide: lanes, "no power meter" lane hidden, base on its own distance
{
  const p = prepareRide(B, A, route, proj, { win: 5 });
  check('lanes present', [p.has.alt, p.has.speed, p.has.power, p.has.hr, p.has.gap], [true, true, true, true, true]);
  check('zero cadence = no sensor', p.has.cad, false);
  near('matched km', p.matchedKm, 1.1, 1.3);
  const b = prepareRide(A, A, route, proj, { isBase: true });
  check('base gap is 0 everywhere', b.lanes.gap.every(v => Math.abs(v) < 1e-9), true);
  const o = prepareRide(C, A, route, proj, { own: true });
  check('own distance mode uses the recorder distance', [o.xs[10], o.has.gap], [80, true]);
}

process.exit(fails ? 1 : 0);

// node tests/check_ridedata.mjs: Ride Compare step 2: samples, matching onto a base road, smoothing, lookup.
import { buildFit } from '../js/fitwriter.js';
import { projection } from '../js/ridelib.js';
import { loadSeriesGpx, loadSeries, makeRoute, matchToRoute, smooth, onAxis, sampleAt, timeGap, prepareRide, snapToRoute, stretchStats, hrPowerPoints, beatLanes, poincare, alphaVsPower, crossing } from '../js/ridedata.js';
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

// ---- step 3: stretches
{
  const [mx, my] = proj.xy(...proj.ll(800, 7));
  const sn = snapToRoute(route, mx, my);
  near('snap: 7 m beside the road at 800 m', sn.d, 795, 805); near('snap: distance off', sn.off, 6.5, 7.5);
  // a ride whose power and heart rate are known: 100 s at 200 W / 140 bpm, then 100 s at 200 W / 154 bpm (HR drifts up 14 bpm)
  const R = line({ n: 200 }); R.power = R.power.map(() => 200); R.hr = R.hr.map((_, i) => i < 100 ? 140 : 154);
  const p = prepareRide(R, R, makeRoute(R, proj), proj, { isBase: true, win: 1 });
  const st = stretchStats(p, 0, 199 * M);
  near('stretch seconds', st.seconds, 198, 200); near('stretch km', st.km, 1.58, 1.6);
  check('stretch avg power', Math.round(st.avgP), 200);
  near('stretch kJ (200 W for 199 s)', st.kj, 39, 40.5);
  check('max HR', st.maxHr, 154);
  near('HR drift = second half minus first half', st.drift, 13.5, 14.5);
  near('decoupling: 154/140 more beats per watt = about -9 %', st.decoupling, -9.5, -8.5);
  const part = stretchStats(p, 400, 780);
  near('partial stretch is 47 s', part.seconds, 46, 48); check('no drift inside the first half', Math.round(part.drift * 10) / 10, 0);
  check('empty stretch is null', stretchStats(p, 5000, 6000), null);
  const noP = line({ n: 50 }); noP.power = noP.power.map(() => 0);
  check('no power meter: power and kJ are null', [stretchStats(prepareRide(noP, noP, makeRoute(noP, proj), proj, { isBase: true }), 0, 400).avgP, stretchStats(prepareRide(noP, noP, makeRoute(noP, proj), proj, { isBase: true }), 0, 400).kj], [null, null]);
  const pts = hrPowerPoints(p, 0, 199 * M, 10);
  check('hr/power points', [pts.length >= 15, pts[0]], [true, [200, 140]]);
}

// ---- step 5: beat to beat from a real .fit with hrv messages
{
  let seed = 7; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32, gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  const n = 400, idx = Array.from({ length: n }, (_, i) => i), arr = v => idx.map(() => v);
  // white-noise beats (alpha1 about 0.5), about 1.2 beats per second, handed to the writer per second
  const rr = []; let owed = 0;
  for (let i = 0; i < n; i++) { const l = []; owed += 1.2; while (owed >= 1) { l.push(0.8 + 0.03 * gauss()); owed -= 1; } rr.push(l); }
  const S = { wall: idx.map(i => Date.UTC(2026, 10, 30, 7, 0, 0) + i * 1000), power: idx.map(i => 100 + i * 0.5), hr: arr(140), cad: arr(90), speed: arr(8), dist: idx.map(i => i * 8),
    lat: arr(53.35), lon: idx.map(i => -6.26 + i * 0.0001), alt: arr(null), rr };
  const ser = loadSeries(buildFit(S, { indoor: false }).buffer.slice(0));
  check('series has R-R per record', [ser.rr[10].length >= 1, ser.rr[10].every(v => v > 0.6 && v < 1)], [true, true]);
  const total = ser.rr.reduce((a, l) => a + (l ? l.length : 0), 0);
  check('all beats read back (within the 1 ms rounding)', total, rr.reduce((a, l) => a + l.length, 0));
  near('R-R round trip (ms)', ser.rr[50][0] * 1000, rr[50][0] * 1000 - 1, rr[50][0] * 1000 + 1);
  near('mean beat interval lane ~800 ms', ser.beat.rr[200], 700, 900);
  check('alpha1 is not shown until 90 clean beats exist', [ser.beat.alpha[20], ser.beat.alpha[60]], [null, null]);
  near('alpha1 of white noise at 300 s', ser.beat.alpha[300], 0.35, 0.7);
  near('RMSSD of 30 ms noise (about 42 ms)', ser.beat.rmssd[300], 30, 55);
  near('artifacts in the window are few', ser.beat.art[300], 0, 0.03);
  const base = prepareRide(ser, ser, makeRoute(ser, proj), proj, { isBase: true });
  check('alpha, rr and rmssd lanes exist', [base.has.alpha, base.has.rr, base.has.rmssd], [true, true, true]);
  const pc = poincare(ser, 100, 300);
  check('Poincaré pairs', [pc.length > 150, pc[0].length], [true, 2]);
  const ap = alphaVsPower(base, 0, Infinity);
  check('alpha1 against power has bins', ap.length >= 3 && ap.every(([w, a]) => w >= 100 && a > 0), true);
  // alternating 0.8 / 0.9 intervals: RMSSD is exactly 100 ms
  const alt = { n: 100, elapsed: idx.slice(0, 100), rr: idx.slice(0, 100).map(i => [i % 2 ? 0.9 : 0.8]) };
  near('RMSSD of an alternating series', beatLanes(alt).rmssd[90], 99, 101);
  const none = loadSeries(buildFit({ ...S, rr: undefined }, { indoor: false }).buffer.slice(0));
  check('a ride without R-R has no beat lanes', [none.rr, none.beat], [null, undefined]);
}
// crossing: alpha falls through 0.75 between 160 W (0.9) and 180 W (0.6): at 170 W
check('crossing of 0.75', crossing([[140, 1.1], [160, 0.9], [180, 0.6], [200, 0.4]], 0.75), 170);
check('no crossing when alpha stays high', crossing([[140, 1.1], [160, 0.9]], 0.75), null);

// ---- series from a .gpx: one sample per second, distance and speed from the positions
{
  const pts = Array.from({ length: 61 }, (_, i) => `<trkpt lat="53.35" lon="${(-6.26 + i * 0.00008).toFixed(6)}"><ele>${10 + i * 0.5}</ele><time>${new Date(Date.UTC(2026, 0, 1, 10, 0, i * 2)).toISOString().replace('.000', '')}</time></trkpt>`).join('');   // a point every 2 s
  const s = loadSeriesGpx(`<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>${pts}</trkseg></trk></gpx>`);
  check('resampled to 1 Hz (60 s of track = 121 samples)', s.n, 121);
  near('distance: 60 steps of 0.00008 deg at 53.35 N, about 5.3 m each', s.dist[120], 310, 330);
  near('speed in the middle ~ 9.6 km/h', s.speed[60], 8.5, 10.7);
  check('no heart rate or power in a Strava gpx', [s.hr.every(v => v == null), s.power.every(v => v == null)], [true, true]);
  check('moving seconds counted', s.t[120] >= 110, true);
  check('elevation interpolated', Math.round(s.alt[1] * 100) / 100, 10.25);
}
process.exit(fails ? 1 : 0);

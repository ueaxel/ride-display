// node tests/check_straps.mjs: two heart-rate straps worn at once: put them on one clock, pair the beats, measure the difference.
import { beatTimes, alignStraps, strapStats, pairsCsv, compareHr } from '../js/strapcompare.js';
import { watchHr } from '../js/watchfit.js';
import { buildFit } from '../js/fitwriter.js';
let fails = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };
const near = (name, v, lo, hi) => { const ok = v >= lo && v <= hi; if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, typeof v === 'number' ? v.toFixed(3) : v, `(want ${lo}..${hi})`); };
let seed = 5; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32, gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());

// the true heart: 600 beats, 0.8 s +- slow breathing wave
const truth = []; let t = 100;                           // seconds on the real clock
for (let i = 0; i < 600; i++) { const rr = 0.8 + 0.05 * Math.sin(i / 7) + 0.015 * gauss(); t += rr; truth.push({ t, rr }); }
// a strap sees every beat, measures each interval with `sd` s of noise, and the packet arrives `lat` s later (+ jitter)
const strap = (lat, sd, drop = []) => {
  const out = []; let owed = 0, last = 100;
  for (let i = 0; i < truth.length; i++) {
    if (drop.includes(i)) continue;                       // missed beat: the next interval spans two beats
    const rr = truth[i].t - last + sd * gauss(); last = truth[i].t;
    out.push({ at: (truth[i].t + lat + 0.03 * rnd()) * 1000, rr });
  }
  return out;
};

// ---- beat times: anchored to arrival, latency cancels in the median
const A = strap(0.15, 0.002), Bsame = strap(0.15, 0.002);
const TA = beatTimes(A);
near('beat time of beat 300 is within the latency of the true time', TA[300] - truth[300].t, 0.12, 0.2);

// ---- same heart, two straps, 2 ms measurement noise, equal latency
{
  const r = alignStraps(A, Bsame), s = strapStats(r);
  near('shift found is about 0', r.shift, -0.02, 0.02);
  check('every beat paired', [s.paired, s.onlyA, s.onlyB, s.mismatched], [600, 0, 0, 0]);
  near('mean difference (B - A) near 0 ms', s.mean, -0.6, 0.6);
  near('SD of the difference ~ 2.8 ms (two 2 ms noises)', s.sd, 2, 4);
  near('largest difference under 15 ms', s.max, 0, 15);
}
// ---- the second strap's packets arrive 0.3 s later on average: the shift search finds it
{
  const B = strap(0.45, 0.002), r = alignStraps(A, B), s = strapStats(r);
  near('shift of -0.3 s recovered', r.shift, -0.34, -0.26);
  check('still every beat paired', s.paired, 600);
}
// ---- B misses 3 beats and has 4 ms noise
{
  const B = strap(0.2, 0.004, [100, 250, 251]), r = alignStraps(A, B), s = strapStats(r);
  check('3 beats only in A', s.onlyA, 3);
  check('none only in B', s.onlyB, 0);
  check('2 mismatched intervals (the ones that span a missed beat; 250+251 are one gap)', s.mismatched, 2);
  near('rest of the beats agree: SD ~ 4.5 ms', s.sd, 3, 7);
  near('paired % of the larger strap', s.pairedPct, 99.4, 99.6);
}
// ---- B has a bias: its intervals are 5 ms too long (a slow clock or smoothing)
{
  const B = strap(0.15, 0.002).map(b => ({ at: b.at, rr: b.rr + 0.005 })), s = strapStats(alignStraps(A, B));
  near('bias of +5 ms found', s.mean, 4.2, 5.8);
}
// ---- B silently loses 5 beats (a lost packet, no interval spans them): only those are unpaired, the rest re-pair
{
  const B = strap(0.15, 0.002).filter((_, i) => i < 200 || i > 204), s = strapStats(alignStraps(A, B));
  near('5 beats only in A (plus at most a couple around the gap)', s.onlyA, 5, 9);
  near('almost all the rest paired', s.paired, 590, 595);
}
// ---- no overlap at all and tiny inputs
{
  const s = strapStats(alignStraps(A.slice(0, 5), []));
  check('empty second strap: nothing paired, no statistics', [s.paired, s.mean, s.nB], [0, null, 0]);
  check('empty both', alignStraps([], []).pairs, []);
}
// ---- CSV
{
  const B = strap(0.15, 0.002, [10]), csv = pairsCsv(alignStraps(A.slice(0, 30), B.slice(0, 30)), 'HRM', 'H10').split('\n');
  check('csv header', csv[0], 'beat_time_s,HRM_rr_ms,H10_rr_ms,diff_ms,note');
  check('csv has the unpaired beat and the mismatch', [csv.some(l => l.includes('only HRM')), csv.some(l => l.includes('missed or added'))], [true, true]);
}
// ---- a watch's heart rate against a strap: the watch follows 6 s late, reads 3 bpm high and is a bit noisy
{
  const t0 = Date.UTC(2026, 11, 1, 10, 0, 0), hrAt = s => 110 + 25 * Math.sin(s / 40) + 10 * Math.sin(s / 13);
  const strapHr = [], watch = [];
  for (let s = 0; s < 600; s++) { strapHr.push({ t: t0 + s * 1000 + 300 * rnd(), hr: Math.round(hrAt(s)) }); watch.push({ t: t0 + s * 1000, hr: Math.round(hrAt(s - 6) + 3 + 1.5 * gauss()) }); }
  const c = compareHr(watch, strapHr);
  check('watch lag found: 6 s behind', c.lag, 6);
  near('watch reads about 3 bpm high', c.mean, 2.4, 3.6);
  near('spread about 1.5 bpm', c.sd, 0.8, 2.5);
  near('correlation near 1', c.r, 0.98, 1);
  near('most within 5 bpm (3 bpm bias plus noise)', c.within5, 85, 100);
  check('too little data gives null', compareHr(watch.slice(0, 10), strapHr.slice(0, 10)), null);
  // a watch .fit: heart rate per record and hrv messages recognised
  const n = 30, idx = Array.from({ length: n }, (_, i) => i), arr = v => idx.map(() => v);
  const S = { wall: idx.map(i => t0 + i * 1000), power: arr(null), hr: idx.map(i => 100 + i), cad: arr(null), speed: arr(1.4), dist: idx.map(i => i * 1.4), lat: arr(53.35), lon: idx.map(i => -6.26 + i * 1e-5), alt: arr(null), rr: idx.map(i => i % 2 ? [0.7, 0.7] : null) };
  const w = watchHr(buildFit(S, { indoor: false }).buffer.slice(0));
  check('watch fit: heart rate per record with Unix times', [w.samples.length, w.samples[0].hr, Math.abs(w.start - t0) <= 1000, w.hasHrv], [30, 100, true, true]);
}
process.exit(fails ? 1 : 0);

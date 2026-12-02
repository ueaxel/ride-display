// node tests/check_straps.mjs: two heart-rate straps worn at once: put them on one clock, pair the beats, measure the difference.
import { beatTimes, alignStraps, strapStats, pairsCsv } from '../js/strapcompare.js';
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
process.exit(fails ? 1 : 0);

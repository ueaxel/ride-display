// node tests/check_hrlag.mjs: the lag fit finds a known delay and time constant, and the road and power helpers behave
import { grid, estimatePower, matchRoute, findOnset, sseGrid, bestOf, bootstrap, random } from '../hr-lag/lag.mjs';
let fails = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };
const near = (name, v, lo, hi) => { const ok = v >= lo && v <= hi; if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, v, `(want ${lo}..${hi})`); };

check('grid interpolates and leaves long gaps empty', Array.from(grid([0, 2, 20], [10, 12, 30], [0, 1, 2, 10, 20])).map(v => Number.isNaN(v) ? null : v), [10, 11, 12, null, 30]);

// 18 km/h on a 5 % grade, 85 kg: about 250 W; no pedalling -> 0 W
const n = 600, speed = Array(n).fill(5), alt = Array.from({ length: n }, (_, i) => i * 5 * 0.05), cad = Array.from({ length: n }, (_, i) => i < 500 ? 80 : 0);
const P = estimatePower(speed, alt, cad, 85);
near('climbing power', Math.round(P[200]), 230, 270);
check('coasting is zero', P[550], 0);

// a straight road north, ridden along it, then 500 m to the side
const ref = Array.from({ length: 200 }, (_, i) => ({ lat: 10 + i * 10 / 111000, lon: 20, dist: i * 10 }));
const pos = matchRoute(ref, [ref[0].lat, ref[30].lat, ref[60].lat, ref[61].lat], [20, 20, 20, 20.005]);
check('positions along the road', Array.from(pos).map(v => Number.isNaN(v) ? null : v), [0, 300, 600, null]);

// heart rate made from a power step with delay 8 s and tau 40 s, plus noise
const rand = random(7);
function pass(delay, tau) {
  const power = Float64Array.from({ length: 700 }, (_, i) => i < 400 ? 150 : 250);
  const hr = new Float64Array(700); let x = 150;
  for (let i = 0; i < 700; i++) { x += (1 - Math.exp(-1 / tau)) * (power[Math.max(0, i - delay)] - x); hr[i] = 60 + 0.4 * x + (rand() - 0.5); }
  const where = Float64Array.from({ length: 700 }, (_, i) => i * 5);       // 5 m/s: the step is at km 2.0
  const onset = findOnset(power, where, { km: 2.0, dir: 1, pedal: true }, -60, 90);
  return { onset, grid: sseGrid(power, hr, onset.i) };
}
const one = pass(8, 40);
near('step found', one.onset.i, 398, 402);
const fit = bestOf([one.grid]);
near('delay + tau of one pass', Math.round(fit.sum), 45, 52);
const passes = Array.from({ length: 8 }, (_, k) => ({ ride: k, grid: pass(8, 40).grid }));
near('pooled delay + tau', Math.round(bestOf(passes.map(p => p.grid)).sum), 46, 50);
const [lo, hi] = bootstrap(passes, 0, random(1));
check('the 90 % range holds the truth and is narrow', [lo <= 49, hi >= 46, hi - lo < 6], [true, true, true]);
check('a step the wrong way is not a pass', findOnset(Float64Array.from({ length: 700 }, (_, i) => i < 400 ? 250 : 150), Float64Array.from({ length: 700 }, (_, i) => i * 5), { km: 2.0, dir: 1, pedal: true }, -60, 90), null);
process.exit(fails ? 1 : 0);

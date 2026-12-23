// The live outdoor power (js/power.js): does it give the right watts when the answer is known?
//   node tests/check_power.mjs                 the synthetic checks
//   node tests/check_power.mjs ride.csv        also replay a saved ride CSV (needs the power_est_w,
//                                              altitude_m, grade_used_pct, grade_source columns)
// There is no outdoor ground truth here (no power meter): these checks pin down the physics,
// the noise handling and the coasting-is-zero rule. Wind, wheel size and grade error are not
// covered; see the field tests in the ride power report.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { OutdoorPower } from '../js/power.js';
import { RIDER, steadySpeed } from '../js/reference.js';

// the model's air density is a flat 1.2; steadySpeed's falls with altitude: 174 m gives the same
const ALT_RHO_1_2 = 8434 * Math.log(1.225 / 1.2);
const rng = seed => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
const gauss = r => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;

// 1. Steady state: the speed that `watts` gives (reference.js) fed back in gives `watts` back.
for (const watts of [100, 200, 300]) for (const grade of [0, 0.03, 0.06]) {
  const v = steadySpeed(watts, grade, RIDER, ALT_RHO_1_2), p = new OutdoorPower(RIDER);
  let odo = 0, out = 0;
  for (let t = 0; t < 30; t++) { odo += v; out = p.update(v, odo, null, grade); }
  assert.ok(Math.abs(out / watts - 1) < 0.02, `steady ${watts} W on ${grade * 100} %: got ${out.toFixed(1)}`);
}
console.log('ok   steady speed gives back its watts (within 2 %)');

// 2. Speed noise (GPS or wheel jitter) must not move the average: 200 W on 3 %, noise sd 0.3 m/s.
{
  const grade = 0.03, v0 = steadySpeed(200, grade, RIDER, ALT_RHO_1_2), r = rng(7), p = new OutdoorPower(RIDER);
  let odo = 0; const out = [];
  for (let t = 0; t < 1200; t++) { const v = v0 + 0.3 * gauss(r); odo += v; out.push(p.update(v, odo, null, grade)); }
  const m = mean(out.slice(10));
  assert.ok(Math.abs(m / 200 - 1) < 0.05, `noisy speed: mean ${m.toFixed(1)} W, should be 200 within 5 %`);
}
console.log('ok   speed noise does not bias the average (within 5 %)');

// 3. Coasting is zero power. Speed holds on a descent where gravity balances the road load
//    (cadence 0 in the real data); with the route's grade at least 90 % of seconds must read under 20 W.
//    Noise sd 0.05 m/s at 8 m/s (the wheel speed's median second-to-second change in the 13 and 20 Dec rides
//    was 0.06-0.08 m/s). The share falls with both speed and noise (about 89 % at 0.07 m/s, 79 % at 12 m/s):
//    the acceleration term multiplies speed noise by speed.
{
  const grade = -0.02, v0 = steadySpeed(0, grade, RIDER, ALT_RHO_1_2), r = rng(11), p = new OutdoorPower(RIDER);
  assert.ok(v0 > 8 && v0 < 25, `coasting speed ${v0.toFixed(1)} m/s looks wrong`);
  let odo = 0, low = 0, n = 0;
  for (let t = 0; t < 2000; t++) { const v = v0 + 0.05 * gauss(r); odo += v; const w = p.update(v, odo, null, grade); if (t >= 10) { n++; if (w < 20) low++; } }
  assert.ok(low / n >= 0.9, `coasting: only ${(100 * low / n).toFixed(0)} % of seconds under 20 W`);
}
console.log('ok   coasting reads zero power (at least 90 % of seconds under 20 W)');

// 4. Where the grade came from is recorded, and it is limited to +-20 %.
{
  const p = new OutdoorPower(RIDER);
  p.update(5, 5, 100, 0.05); assert.equal(p.gradeFromRoute, true); assert.equal(p.grade, 0.05);
  p.update(5, 10, 100, null); assert.equal(p.gradeFromRoute, false); assert.equal(p.grade, 0);
  p.update(5, 15, 100, 0.5); assert.equal(p.grade, 0.2, 'a 50 % grade is cut to 20 %');
  p.update(5, 20, 100, -0.5); assert.equal(p.grade, -0.2);
}
console.log('ok   grade used and its source are recorded; grade limited to +-20 %');

// 5. Grade from altitude: a clean 5 % ramp read back over 120 m, and a flat road reads 0.
{
  const p = new OutdoorPower(RIDER); let odo = 0;
  for (let t = 0; t < 60; t++) { odo += 8; p.update(8, odo, 0.05 * odo, null); }
  assert.ok(Math.abs(p.grade - 0.05) < 1e-6, `altitude grade ${p.grade}`);
  const q = new OutdoorPower(RIDER); odo = 0;
  for (let t = 0; t < 60; t++) { odo += 8; q.update(8, odo, 200, null); }
  assert.ok(Math.abs(q.grade) < 1e-9);
}
console.log('ok   altitude grade: 5 % ramp reads 5 %, flat reads 0');

// 6. Golden values: a fixed ride must give the same watts every time (catches any change to the model).
{
  const p = new OutdoorPower(RIDER); const out = []; let odo = 0;
  for (let t = 0; t < 120; t++) {
    const v = 6 + 3 * Math.sin(t / 15), grade = 0.06 * Math.sin(t / 40);
    odo += v; out.push(p.update(v, odo, null, grade));
  }
  const pick = [10, 30, 60, 90, 119].map(i => Math.round(out[i] * 100) / 100);
  const GOLDEN = [327.79, 449.44, 191.47, 325.37, 289.22];     // from the independent Python port of the model
  assert.deepEqual(pick, GOLDEN, `golden power changed: ${JSON.stringify(pick)}`);
}
console.log('ok   golden replay: the model gives the same watts as before');

// 7. Optional: replay a saved ride CSV and compare with the power the app showed.
const file = process.argv[2];
if (file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n'), head = lines[0].split(',');
  const col = n => { const i = head.indexOf(n); assert.ok(i >= 0, `${file} has no ${n} column (rides from before v94 do not)`); return i; };
  const cV = col('speed_kmh'), cD = col('distance_m'), cA = col('altitude_m'), cG = col('grade_used_pct'), cS = col('grade_source'), cP = col('power_est_w');
  const p = new OutdoorPower(RIDER); const diff = []; let n = 0;
  for (const ln of lines.slice(1)) {
    if (!ln || ln.startsWith('step_at_s') || !/^\d+,/.test(ln)) continue;
    const c = ln.split(','), num = i => c[i] === '' ? null : Number(c[i]);
    const w = p.update((num(cV) ?? 0) / 3.6, num(cD) ?? 0, num(cA), c[cS] === 'route' ? num(cG) / 100 : null);
    if (c[cP] !== '') { diff.push(w - Number(c[cP])); n++; }
  }
  const rmse = Math.sqrt(mean(diff.map(d => d * d))), bias = mean(diff);
  console.log(`replay ${file}: ${n} seconds, mean difference ${bias.toFixed(1)} W, RMS ${rmse.toFixed(1)} W (the app also ran in seconds the file leaves out, so some difference is normal)`);
  assert.ok(Math.abs(bias) < 10, 'replay differs from the saved power on average');
}

// node tests/check_workouts.mjs: workout .fit files load as a reference ride and carry the planned watts
import { parseSpec, wattsPerSecond, workoutFit } from '../workouts/workout.mjs';
import { profileFromFit } from '../js/reference.js';
let fails = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };
const near = (name, v, lo, hi) => { const ok = v >= lo && v <= hi; if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, v, `(want ${lo}..${hi})`); };

check('ramp expands to steps', parseSpec('ramp(100,160,20,3)').map(b => [b.minutes, b.watts]), [[3, 100], [3, 120], [3, 140], [3, 160]]);
check('repeat', parseSpec('rep(2;1@250 2@120)').map(b => [b.minutes, b.watts]), [[1, 250], [2, 120], [1, 250], [2, 120]]);
check('seconds', wattsPerSecond('1@100 1@200').length, 120);
let err = null; try { parseSpec('banana'); } catch (e) { err = e.message; } check('a bad word is an error', typeof err, 'string');

// the whole ramp test as the app would load it
const spec = '5@90 ramp(100,320,20,3) 5@80', bytes = workoutFit(spec);
const prof = profileFromFit(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), { name: 'ramp' });
check('loads with power and no route', [!!prof.p, prof.lat0 === undefined], [true, true]);
near('duration 46 minutes', prof.t[prof.t.length - 1] / 60, 45.8, 46.2);
// the watts the trainer would be asked for: at the distance where each step is ridden
const wattsAtTime = t => { const i = prof.t.findIndex(v => v >= t); return prof.p[Math.max(0, i)]; };
near('warm-up 90 W at 2 min', wattsAtTime(120), 88, 92);
near('first step 100 W at 6.5 min', wattsAtTime(6.5 * 60), 98, 102);
near('step 200 W (6th step) at 5+5*3+1.5 = 21.5 min', wattsAtTime(21.5 * 60), 198, 202);
near('last step 320 W at 5+11*3+1.5 = 39.5 min', wattsAtTime(39.5 * 60), 318, 322);
near('cool-down 80 W at 44 min', wattsAtTime(44 * 60), 78, 82);
// at 300 W the speed is sensible (flat road, 88 kg): about 38-45 km/h
near('speed at 300 W', prof.v[prof.t.findIndex(v => v >= 38 * 60)], 33, 46);
process.exit(fails ? 1 : 0);

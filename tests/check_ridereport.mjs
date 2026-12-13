// node tests/check_ridereport.mjs: the analysis after a course. Blocks of the program, laying a ride onto them
// (also one that starts part-way through, or has a stop), heart rate at a power, and the words.
import fs from 'fs';
import { programBlocks, alignBlocks, analyseRide, compareRides, onProgramClock } from '../js/ridereport.js';
import { loadSeries } from '../js/ridedata.js';
let fails = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };
const near = (name, v, lo, hi) => { const ok = v != null && v >= lo && v <= hi; if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, v, `(want ${lo}..${hi})`); };
const buf = f => { const b = fs.readFileSync(new URL(f, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };

// a program: 100 W 2 min, then 160, 200, 240 W 2 min each
const steps = [100, 160, 200, 240], prog = steps.flatMap(w => Array(120).fill(w));
const blocks = programBlocks(prog);
check('program in four blocks', blocks.map(b => [b.a, b.b, b.level]), [[0, 120, 100], [120, 240, 160], [240, 360, 200], [360, 480, 240]]);
check('a ramp is cut into windows', programBlocks(Array.from({ length: 600 }, (_, i) => 100 + i * 0.3)).every(b => b.ramp), true);

// a ride that follows it with noise, 50 s late, and heart rate = 60 + 0.4 W (flat, no lag)
let seed = 3; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const ride = (skip, stopAt) => {
  const power = [], hr = [];
  for (let t = skip; t < prog.length; t++) { if (stopAt && t >= stopAt[0] && t < stopAt[1]) { power.push(0); hr.push(100); continue; } power.push(prog[t] + (rnd() - 0.5) * 8); hr.push(60 + 0.4 * prog[t] + (rnd() - 0.5) * 2); }
  return { power: Array(50).fill(0).concat(power), hr: Array(50).fill(80).concat(hr), alpha: Array(50 + power.length).fill(null) };
};
const full = analyseRide(ride(0), prog, { blocks });
check('blocks laid within 6 s of where they are', full.placed.every((p, k) => Math.abs(p.a - (50 + blocks[k].a)) <= 6), true);
near('heart rate at 200 W off the ride\'s own line', full.hrAt[200], 139, 141);
near('slope in bpm per W', full.line.slope, 0.37, 0.43);
// starts at 160 W (the 100 W block and 60 s of the 160 W block skipped)
const late = analyseRide(ride(100), prog, { blocks });
check('a ride that starts part-way: the 100 W block is short', late.blocks.filter(b => !b.settled).map(b => b.level).slice(0, 1), [100]);
near('same heart rate at 200 W', late.hrAt[200], 139, 141);
// a 50 s stop in the middle of the 160 W block: the line still holds; a stop in the last 30 s of a block leaves that block out
const stop = analyseRide(ride(0, [140, 190]), prog, { blocks });
near('with a stop the line still holds', stop.hrAt[240], 154, 158);
check('a stop at the end of a block leaves the block out', analyseRide(ride(0, [320, 360]), prog, { blocks }).blocks.map(b => b.settled), [true, true, false, true]);
// the clock
check('onProgramClock stretches a block onto the program\'s seconds', onProgramClock([1, 2, 3, 4, 5, 6], [{ k: 0, a: 0, b: 6 }], [{ a: 10, b: 18, dur: 8 }], 20).slice(8, 20), [null, null, 1, 1, 2, 3, 4, 4, 5, 6, null, null]);

// words: the demo rides (synthetic, tired day and fresh day, 12 bpm apart), the fast steps
const dir = '../demo-rides/';
if (fs.existsSync(new URL(dir + 'index.json', import.meta.url))) {
  const fast = loadSeries(buf('../workouts/HR_fast_steps_100-280W_16min.fit')).power, bl = programBlocks(fast);
  const get = f => { const s = loadSeries(buf(dir + f)); return analyseRide({ power: s.power, hr: s.hr, alpha: s.beat ? s.beat.alpha : s.hr.map(() => null) }, fast, { blocks: bl }); };
  const day1 = get('fast_day1.fit'), day2 = get('fast_day2.fit');
  check('the fast steps are eight blocks', bl.length, 8);
  near('tired day minus fresh day at 200 W', day1.hrAt[200] - day2.hrAt[200], 9, 15);
  day1.label = 'day 1';
  const words = compareRides(day2, [day1]).map(w => w.text).join(' ');
  check('the words say lower, against day 1', /Against day 1: heart rate at the same power is 1\d(\.\d)? bpm lower/.test(words), true);
  check('no past ride: says so', compareRides(day2, [])[0].text.startsWith('No earlier ride'), true);
}
process.exit(fails ? 1 : 0);

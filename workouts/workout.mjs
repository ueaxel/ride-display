// Workout .fit files for Ride Display's trainer control.
//
// Load the file as the reference ride (No reference ▸ choose the .fit), set Resistance to "ghost power (ERG)",
// connect the trainer and press Start: the R200 then holds the watts of the file for each second of the plan.
// The file is built the way the app itself rides it: distance follows from the watts with the app's indoor
// physics (flat road, your weight), so riding exactly the plan keeps you level with the ghost, step by step.
//
//   node workouts/workout.mjs out.fit "5@90 ramp(100,320,20,3) 5@80"
//
// spec words (space separated):  M@W      M minutes at W watts            e.g. 5@90
//                                ramp(from,to,stepW,stepMinutes)          e.g. ramp(100,320,20,3)  = 100, 120 ... 320 W, 3 min each
//                                slope(from,to,minutes)                   a smooth ramp, e.g. slope(100,300,20)
//                                rep(N;words)                             repeat, e.g. rep(4;4@250 4@120)
import { buildFit } from '../js/fitwriter.js';
import { IndoorRide, RIDER } from '../js/reference.js';
import { writeFileSync } from 'fs';

function split(s) {                                   // words, keeping rep(...) together
  const out = []; let depth = 0, cur = '';
  for (const ch of s.trim()) {
    if (ch === '(') depth++; if (ch === ')') depth--;
    if (/\s/.test(ch) && depth === 0) { if (cur) out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

// -> [{ minutes, watts }] blocks
export function parseSpec(spec) {
  const blocks = [];
  for (const w of split(spec)) {
    let m;
    if ((m = /^([\d.]+)@([\d.]+)$/.exec(w))) blocks.push({ minutes: +m[1], watts: +m[2] });
    else if ((m = /^ramp\(([\d.]+),([\d.]+),([\d.]+),([\d.]+)\)$/.exec(w))) { const [from, to, step, min] = m.slice(1).map(Number); for (let p = from; p <= to + 1e-9; p += step) blocks.push({ minutes: min, watts: p }); }
    else if ((m = /^slope\(([\d.]+),([\d.]+),([\d.]+)\)$/.exec(w))) { const [from, to, min] = m.slice(1).map(Number); for (let s = 0; s < min * 60; s += 5) blocks.push({ minutes: 5 / 60, watts: from + (to - from) * (s + 2.5) / (min * 60) }); }
    else if ((m = /^rep\((\d+);(.*)\)$/s.exec(w))) { const inner = parseSpec(m[2]); for (let i = 0; i < +m[1]; i++) blocks.push(...inner); }
    else throw new Error(`Can't read "${w}". Use 5@90, ramp(100,320,20,3), slope(100,300,20) or rep(4;4@250 4@120).`);
  }
  if (!blocks.length) throw new Error('The plan is empty.');
  return blocks;
}

// watts for every second of the plan
export function wattsPerSecond(spec) {
  const out = [];
  for (const b of parseSpec(spec)) for (let s = 0; s < Math.round(b.minutes * 60); s++) out.push(Math.round(b.watts));
  return out;
}

// the ride as the app's session arrays: distance from the indoor physics at those watts
export function workoutSession(spec, { start = Date.UTC(2026, 0, 1, 12, 0, 0), rider = RIDER } = {}) {
  const watts = wattsPerSecond(spec), sim = new IndoorRide(rider), n = watts.length;
  const S = { wall: [], power: [], hr: [], cad: [], speed: [], dist: [], lat: [], lon: [], alt: [] };
  for (let i = 0; i < n; i++) {
    sim.step(watts[i], 1, 0);
    S.wall.push(start + (i + 1) * 1000); S.power.push(watts[i]); S.hr.push(null); S.cad.push(null);
    S.speed.push(sim.speed); S.dist.push(sim.dist); S.lat.push(null); S.lon.push(null); S.alt.push(null);
  }
  return S;
}
export const workoutFit = (spec, opts) => buildFit(workoutSession(spec, opts), { indoor: true });

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const [out, spec] = process.argv.slice(2);
  if (!out || !spec) { console.log('usage: node workouts/workout.mjs out.fit "5@90 ramp(100,320,20,3) 5@80"'); process.exit(1); }
  const w = wattsPerSecond(spec), min = w.length / 60;
  writeFileSync(out, Buffer.from(workoutFit(spec)));
  console.log(`${out}: ${min.toFixed(0)} min, ${Math.min(...w)}–${Math.max(...w)} W, average ${(w.reduce((a, b) => a + b, 0) / w.length).toFixed(0)} W`);
}

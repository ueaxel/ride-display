// Synthetic demo rides for a made-up rider (not a real person), written as .fit files with the app's own writer.
//
//   node workouts/make_synthetic_rides.mjs
//
// Writes demo-rides/*.fit and demo-rides/index.json. The programs are the built-in trainer tests; the rider is
// a model: power follows the program with a little noise, heart rate follows power through a first-order lag
// (tau about 35 s) with slow drift, R-R intervals come from that heart rate with respiratory variability, and
// DFA α1 falls as heart rate rises (about 0.75 at 135 bpm and 0.5 at 160 bpm on the fitter day). Two "days" per
// program: the second is fitter (heart rate lower at the same power). The dates are fictional.
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { buildFit } from '../js/fitwriter.js';
import { profileFromFit, Reference } from '../js/reference.js';

const here = dirname(fileURLToPath(import.meta.url)), out = join(here, '..', 'demo-rides');
mkdirSync(out, { recursive: true });

function rng(seed) { let s = seed >>> 0; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32; }
function gauss(r) { return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r()); }

function programWatts(file) {
  const b = readFileSync(join(here, file));
  const ref = new Reference(profileFromFit(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), { name: '' }));
  const n = Math.ceil(ref.totalTime), p = [];
  for (let t = 0; t <= n; t++) p.push(ref.at('p', ref.distAtTime(Math.min(t, ref.totalTime))));
  return p;
}

// rider: hr0 = heart rate at 0 W steady state, k = bpm per watt, tau = response time (s), drift = bpm per minute
function ride(program, rider, startMs, seed) {
  const r = rng(seed), n = program.length;
  const S = { power: [], hr: [], cad: [], speed: [], dist: [], ridden: [], lat: [], lon: [], alt: [], wall: [], work: [], setW: [],
    alpha1: [], alpha1Ok: [], rrArt: [], rr: [], refDist: [], gapM: [], gapS: [], refPower: [], refHr: [] };
  let hr = rider.hr0 + 5, dist = 0, work = 0, a1noise = 0, hrFloat = [];
  for (let i = 0; i < n; i++) {
    const set = program[i], watts = Math.max(0, Math.round(set + 3 * gauss(r) + (i % 90 < 2 ? -10 : 0)));
    const target = rider.hr0 + rider.k * watts + rider.drift * i / 60;
    hr += (target - hr) / rider.tau + 0.35 * gauss(r);
    hrFloat.push(hr);
    const v = Math.cbrt(Math.max(watts, 1) / 0.4);
    dist += v; work += watts;
    a1noise = 0.9 * a1noise + 0.03 * gauss(r);
    S.wall.push(startMs + i * 1000); S.power.push(watts); S.setW.push(Math.round(set)); S.hr.push(Math.round(hr));
    S.cad.push(Math.round(Math.min(110, 70 + watts / 14 + 2 * gauss(r)))); S.speed.push(v); S.dist.push(dist); S.ridden.push(dist);
    S.lat.push(null); S.lon.push(null); S.alt.push(null); S.work.push(work);
    // α1 falls with heart rate: 0.75 at rider.aet, 0.5 at rider.ant (straight line between)
    const a1 = 0.75 - 0.25 * (hr - rider.aet) / (rider.ant - rider.aet) + a1noise;
    S.alpha1.push(i < 120 ? null : Math.round(Math.max(0.1, Math.min(1.6, a1)) * 1000) / 1000); S.alpha1Ok.push(i < 120 ? null : true);
    S.rrArt.push(i < 120 ? null : 0.01); S.rr.push([]);
    S.refDist.push(null); S.gapM.push(null); S.gapS.push(null); S.refPower.push(null); S.refHr.push(null);
  }
  // R-R intervals from the heart rate: respiratory sinus arrhythmia that shrinks as heart rate rises
  let t = 0;
  while (t < n - 1) {
    const h = hrFloat[Math.min(n - 1, Math.floor(t))];
    const rsa = Math.max(0.004, 0.05 - 0.0003 * (h - 60)) * Math.sin(2 * Math.PI * 0.25 * t);
    const rr = Math.round((60 / h) * (1 + rsa + 0.012 * gauss(r)) * 1024) / 1024;
    t += rr;
    const i = Math.min(n - 1, Math.floor(t)); S.rr[i].push(rr);
  }
  return S;
}

const PROGRAMS = [
  { id: 'lag', file: 'HR_lag_120-200W_5x3min.fit', program: 'HR_lag_120-200W_5x3min', title: 'Lag test 120-200 W 5x3 min' },
  { id: 'fast', file: 'HR_fast_steps_100-280W_16min.fit', program: 'HR_fast_steps_100-280W_16min', title: 'Fast steps 100-280 W 16 min' },
];
const DAYS = [
  { tag: 'day1', date: '2025-03-02', label: '2 Mar 2025', rider: { hr0: 72, k: 0.39, tau: 35, drift: 0.12, aet: 138, ant: 163 }, note: 'Synthetic ride, tired day: higher heart rate at the same power.' },
  { tag: 'day2', date: '2025-03-16', label: '16 Mar 2025', rider: { hr0: 62, k: 0.37, tau: 30, drift: 0.08, aet: 138, ant: 163 }, note: 'Synthetic ride, fresh day: heart rate about 12 bpm lower at the same power.' },
];

const index = [];
let seed = 11;
for (const d of DAYS) for (const p of PROGRAMS) {
  const start = Date.UTC(+d.date.slice(0, 4), +d.date.slice(5, 7) - 1, +d.date.slice(8, 10), 8, p.id === 'lag' ? 0 : 1, 0);
  const S = ride(programWatts(p.file), d.rider, start, seed++);
  const name = `${p.id}_${d.tag}.fit`;
  writeFileSync(join(out, name), buildFit(S, { indoor: true }));
  const stamp = new Date(start).toISOString().slice(0, 16);
  index.push({ file: name, name: `${p.title} · ${d.label} (synthetic)`, program: p.program, start: stamp, note: d.note });
  console.log('wrote', name, `${S.power.length} s`, 'HR', Math.min(...S.hr), '-', Math.max(...S.hr));
}
writeFileSync(join(out, 'index.json'), JSON.stringify(index, null, 2) + '\n');
writeFileSync(join(out, 'README.md'), `# Demo rides (synthetic)

Made-up rides of a fictional rider, generated by \`workouts/make_synthetic_rides.mjs\`. They are not anyone's real data:
heart rate, R-R intervals and DFA α1 come from a simple model of how heart rate follows power. The dates are fictional.
They show up in the course picker under each course, next to any rides kept on this computer.
`);

// node tests/check_rrdedupe.mjs: repeated R-R intervals (a strap that re-sends the latest interval) are dropped.
import { RrDedupe, BeatCoverage } from '../js/rrdedupe.js';
let fails = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };
const near = (name, v, lo, hi) => { const ok = v >= lo && v <= hi; if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, v, `(want ${lo}..${hi})`); };
let seed = 3; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32, gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
// true beats at ~76 bpm (0.79 s +- 20 ms, in 1/1024 s steps)
const beats = []; let t = 5;
for (let i = 0; i < 600; i++) { const rr = Math.round((0.79 + 0.02 * gauss()) * 1024) / 1024; t += rr; beats.push({ t, rr }); }
// A: a notification every 0.5 s carrying the latest completed beat's interval (repeats until a new beat completes)
const dupStream = []; let bi = -1;
for (let now = 5.4; now < t; now += 0.5 + 0.01 * rnd()) { while (bi + 1 < beats.length && beats[bi + 1].t + 0.05 <= now) bi++; if (bi >= 0) dupStream.push({ at: now * 1000, rr: beats[bi].rr }); }
const d = new RrDedupe(); const kept = dupStream.filter(p => d.accept(p.rr, p.at));
near('the stream repeats about 1.6 times', dupStream.length / beats.length, 1.4, 1.8);
near('after dedupe the beat count is right (within 1 %)', kept.length / (beats.length - 1), 0.99, 1.01);
near('dropped share is the repeated share', d.dropped / dupStream.length, 0.3, 0.45);
// B: a clean 1 Hz stream with 1-2 new intervals per packet is left untouched
const clean = []; bi = -1;
for (let now = 5.9; now < t; now += 1) { const list = []; while (bi + 1 < beats.length && beats[bi + 1].t + 0.05 <= now) { bi++; list.push(beats[bi].rr); } if (list.length) clean.push({ at: now * 1000, list }); }
const d2 = new RrDedupe(); let n = 0, kept2 = 0; for (const p of clean) for (const r of p.list) { n++; if (d2.accept(r, p.at)) kept2++; }
near('a clean stream loses at most 0.5 % of its beats', kept2 / n, 0.995, 1);
// a gap of 20 s (strap out of range): the beat clock restarts and the next beats are accepted
const d3 = new RrDedupe(); for (let i = 0; i < 10; i++) d3.accept(0.8, 1000 + i * 800);
check('after a long gap beats are accepted again', [d3.accept(0.8, 40000), d3.accept(0.82, 40800)], [true, true]);
check('zero and negative intervals are ignored', [new RrDedupe().accept(0, 0), new RrDedupe().accept(-1, 0)], [false, false]);
// lost beats: a strap that delivers at most 2 intervals a second at 150 bpm (2.5 beats a second)
const run = (rr, every, secs) => { const c = new BeatCoverage(); for (let now = 0; now <= secs * 1000; now += every * 1000) c.add(rr, now); return c; };
near('capped stream at 150 bpm covers about 80 %', run(0.4, 0.5, 200).share, 0.79, 0.81);
check('and is reported as missing beats', run(0.4, 0.5, 200).missing, true);
check('a complete stream is not', run(0.8, 0.8, 200).missing, false);
check('nothing is said in the first 30 s', run(0.4, 0.5, 20).share, null);
const gap = run(0.8, 0.8, 100); gap.add(0.8, 130000);
check('a drop-out starts again', gap.share, null);
process.exit(fails ? 1 : 0);

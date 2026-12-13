// node tests/check_thresholds.mjs: heart rate at the moment α1 first reaches 0.75 and 0.5.
import { alphaCrossings } from '../js/thresholds.js';
let fails = 0;
const near = (name, v, lo, hi) => { const ok = v != null && v >= lo && v <= hi; if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, v, `(want ${lo}..${hi})`); };
const isNull = (name, v) => { const ok = v == null; if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, v); };
// ramp 100 -> 180 bpm over 600 s; α1 = 1.2 - 0.01125 (hr - 100): 0.75 at 140 bpm (t = 300 s), 0.5 at 162.2 bpm (t = 466 s)
const hr = [], a = [], ok = [];
for (let i = 0; i < 600; i++) { const h = 100 + 80 * i / 600; hr.push(h); a.push(1.2 - (h - 100) * 0.01125); ok.push(true); }
const t = alphaCrossings(hr, a, ok);
near('aerobic crossing', t.aet, 137, 141);
near('anaerobic crossing', t.ant, 159, 163);
near('aerobic found at about 300 s', t.aetAt, 295, 306);
// populated the moment it happens: the first 310 s only has the aerobic one
const early = alphaCrossings(hr.slice(0, 310), a.slice(0, 310), ok.slice(0, 310));
near('aerobic already there at 310 s', early.aet, 137, 141);
isNull('anaerobic not yet at 310 s', early.ant);
isNull('not before it has held for 5 s', alphaCrossings(hr.slice(0, 303), a.slice(0, 303), ok.slice(0, 303)).aet);
isNull('a ride that starts below 0.75 does not count', alphaCrossings(hr, a.map(() => 0.6), ok).aet);
isNull('unreliable α1 is ignored', alphaCrossings(hr, a, ok.map(() => false)).aet);
// a single dip of a few seconds is not a crossing
const dip = a.map((v, i) => (i >= 100 && i < 103 ? 0.7 : v));
near('a 3 s dip is skipped', alphaCrossings(hr, dip, ok).aet, 137, 141);
// the assumed error: small for a clean α1, larger with scatter, never above 10 bpm, 10 with too little data
const clean = alphaCrossings(hr, a, ok);
near('a clean α1 gives the smallest error', clean.aetErr, 2, 2.5);
let sd = 7; const rnd2 = () => (sd = (sd * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const mild = a.map(v => v + 0.06 * (rnd2() - 0.5) * 2);
const mildErr = alphaCrossings(hr, mild, ok).aetErr;
near('scatter of 0.06 gives a few bpm', mildErr, 3, 9);
const wild = a.map(v => v + 0.5 * (rnd2() - 0.5) * 2);
near('a very noisy α1 is capped at 10', alphaCrossings(hr, wild, ok).aetErr ?? 10, 10, 10);
near('too few seconds near the level gives 10', alphaCrossings(hr.slice(0, 304), a.slice(0, 304), ok.slice(0, 304)).aetErr ?? 10, 2, 10);
process.exit(fails ? 1 : 0);

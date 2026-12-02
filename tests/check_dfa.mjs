// node tests/check_dfa.mjs — DFA alpha1, artifact filter, H10 ECG frame, demo R-R.
import { dfaAlpha1, filterRR, RollingDfa, alphaBand, ecgPeaks } from '../js/dfa.js';
import { parseEcgFrame, DemoRider, PMD_START_ECG } from '../js/sensors.js';
let fails = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };
const near = (name, v, lo, hi) => { const ok = v >= lo && v <= hi; if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, v?.toFixed?.(3), `(want ${lo}..${hi})`); };
let seed = 12345;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
const avg = f => { let s = 0; for (let k = 0; k < 20; k++) s += f(); return s / 20; };

near('white noise ~0.5', avg(() => dfaAlpha1(Array.from({ length: 300 }, () => 0.8 + 0.03 * gauss()))), 0.38, 0.62);
near('brownian ~1.5', avg(() => { let x = 0; return dfaAlpha1(Array.from({ length: 300 }, () => 0.8 + (x += 0.01 * gauss()) * 0.5 + 0.0)); }), 1.25, 1.75);
near('sinusoid + noise is high', dfaAlpha1(Array.from({ length: 300 }, (_, i) => 0.8 + 0.05 * Math.sin(i / 12) + 0.002 * gauss())), 1.3, 2.2);
check('too few beats', dfaAlpha1([0.8, 0.9, 0.8]), null);

// artifact filter: one missed beat (double interval) and one ectopic (short) in 40 beats
const rr = Array.from({ length: 40 }, () => 0.8); rr[10] = 1.6; rr[25] = 0.4;
const f = filterRR(rr);
check('artifacts found', [f.artifacts, f.clean.length, f.total], [2, 38, 40]);

// rolling: 150 clean beats -> reliable; 10 % bad beats -> unreliable
const roll = new RollingDfa();
for (let i = 0; i < 160; i++) roll.add(0.8 + 0.03 * gauss());
check('rolling reliable', [roll.value != null, roll.reliable], [true, true]);
const bad = new RollingDfa();
for (let i = 0; i < 160; i++) bad.add(i % 10 === 5 ? 0.3 : 0.8 + 0.03 * gauss());
check('rolling unreliable with artifacts', bad.reliable, false);
check('bands', [alphaBand(1), alphaBand(0.6), alphaBand(0.3), alphaBand(null)], ['green', 'amber', 'red', 'none']);

// H10 ECG frame: type 0, timestamp of last sample, frame type 0, 3 samples (+100, -1, -8388608 µV)
const bytes = new Uint8Array(10 + 9);
const dv = new DataView(bytes.buffer);
dv.setBigUint64(1, 1_000_000_000_000n, true);          // 1000 s after 2000-01-01
bytes.set([100, 0, 0, 0xFF, 0xFF, 0xFF, 0x00, 0x00, 0x80], 10);
const e = parseEcgFrame(dv);
check('ecg samples', e.samples, [100, -1, -8388608]);
check('ecg timestamp', e.tEnd, Date.UTC(2000, 0, 1) + 1_000_000);
check('ecg ignores other types', parseEcgFrame(new DataView(new Uint8Array([2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).buffer)), null);
check('start ecg command', PMD_START_ECG.length, 10);

// demo rider: alpha1 falls as power rises
const d = new DemoRider(), easy = new RollingDfa({ every: 1e9 }), hard = new RollingDfa({ every: 1e9 });
let beatsEasy = [], beatsHard = [];
for (let i = 0; i < 3000; i++) { const s = d.next(); if (s.power < 130 && i % 1140 < 180) beatsEasy.push(...s.rr); if (s.power > 220) beatsHard.push(...s.rr); }
const a1 = dfaAlpha1(filterRR(beatsEasy).clean), a2 = dfaAlpha1(filterRR(beatsHard).clean);
near('demo easy alpha1 high', a1, 0.8, 1.6); near('demo hard alpha1 low', a2, 0.2, 0.62);
// R-peak finder on the fake ECG: ~72 bpm over 10 s, one beat made early (ectopic)
{
  const d2 = new DemoRider(); d2.hr = 72; const x = []; let n = 0;
  for (let i = 0; i < 12; i++) { const s = d2.next(); x.push(...s.ecg); }
  const pk = ecgPeaks(x.slice(130), 130);
  near('ecg peaks found (~10 s of ~70 bpm)', pk.length, 9, 17);
  check('clean ecg has no flagged beats', pk.filter(p => p.bad).length <= 1, true);
  check('flat ecg gives no peaks', ecgPeaks(new Array(1000).fill(0), 130), []);
}
// FIT export carries the R-R intervals as HRV messages (global 78)
{
  const { buildFit } = await import('../js/fitwriter.js');
  const n = 5, arr = v => new Array(n).fill(v);
  const S = { wall: Array.from({ length: n }, (_, i) => 1.7e12 + i * 1000), power: arr(150), hr: arr(140), cad: arr(90), speed: arr(8), dist: arr(10), lat: arr(null), lon: arr(null), alt: arr(null),
    rr: [[0.8, 0.81, 0.79], null, [0.8, 0.8, 0.8, 0.8, 0.8, 0.9], null, null] };
  const b = buildFit(S, { indoor: true });
  let hrv = [];
  const def = [0x46, 0, 0, 78, 0, 1, 0, 10, 0x84];
  let at = -1;
  for (let i = 14; i < b.length - def.length; i++) if (def.every((v, k) => b[i + k] === v)) { at = i; break; }
  check('FIT has an HRV definition (msg 78)', at > 0, true);
  let p = at + def.length; const dv = new DataView(b.buffer, b.byteOffset);
  while (b[p] === 6 || b[p] === 2) { if (b[p] === 6) { for (let k = 0; k < 5; k++) { const v = dv.getUint16(p + 1 + 2 * k, true); if (v !== 0xFFFF) hrv.push(v); } p += 11; } else p += 25; }
  check('FIT HRV values', hrv.slice(0, 3), [800, 810, 790]);
  check('FIT HRV values: 3 + 6 beats', hrv.length, 9);
}
// FIT export also carries alpha1 / artifacts as developer fields, and the file still reads
{
  const { buildFit } = await import('../js/fitwriter.js');
  const { readFit } = await import('../js/reference.js');
  const n = 40, idx = Array.from({ length: n }, (_, i) => i), arr = v => idx.map(() => v);
  const S = { wall: idx.map(i => 1.7e12 + i * 1000), power: arr(150), hr: idx.map(i => 100 + i), cad: arr(90), speed: arr(8), dist: idx.map(i => i * 8), lat: arr(53.35), lon: arr(-6.26), alt: arr(null),
    alpha1: idx.map(i => i < 10 ? null : 0.5 + i / 100), rrArt: idx.map(i => i < 10 ? null : 0.02), rr: idx.map(() => [0.8]) };
  const b = buildFit(S, { indoor: false }), text = Buffer.from(b).toString('latin1');
  check('FIT names the developer fields', [text.includes('Alpha1'), text.includes('Artifacts')], [true, true]);
  const recs = []; let hrv = 0;
  for (const [msg, v] of readFit(b.buffer.slice(b.byteOffset, b.byteOffset + b.length))) { if (msg === 20) recs.push(v); if (msg === 78) hrv++; }
  check('FIT with developer fields still reads: records, heart rate, hrv', [recs.length, recs[25][3], hrv], [40, 125, 40]);
  const plain = buildFit({ ...S, alpha1: undefined, rrArt: undefined }, { indoor: false });
  check('no alpha1: no developer fields', Buffer.from(plain).toString('latin1').includes('Alpha1'), false);
}
process.exit(fails ? 1 : 0);

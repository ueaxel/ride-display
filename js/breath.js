// Breathing rate estimated from the H10's ECG: the height of the R wave rises and
// falls with each breath (the chest moves the heart against the electrodes).
// An estimate, not a measurement: null whenever no clear rhythm stands out.
import { ecgPeaks } from './dfa.js';

// samples: ECG in µV at fs Hz (the last 60 s or so). Returns { brpm, quality } or null.
export function breathRate(samples, fs = 130) {
  if (samples.length < fs * 30) return null;
  const beats = [];
  for (const { i, bad } of ecgPeaks(samples, fs)) {
    if (bad || i < 8 || i > samples.length - 9) continue;
    let hi = -Infinity, lo = Infinity;
    for (let j = i - 8; j <= i + 8; j++) { hi = Math.max(hi, samples[j]); lo = Math.min(lo, samples[j]); }
    beats.push({ t: i / fs, a: hi - lo });
  }
  if (beats.length < 30 || beats.at(-1).t - beats[0].t < 28) return null;
  // single wild beats (movement) must not dominate
  const sorted = beats.map(b => b.a).sort((x, y) => x - y);
  const lo = sorted[Math.floor(sorted.length * 0.05)], hi = sorted[Math.floor(sorted.length * 0.95)];
  // evenly spaced at 4 Hz, slow trend removed, tapered
  const step = 0.25, y = [];
  for (let t = beats[0].t, k = 0; t <= beats.at(-1).t; t += step) {
    while (k < beats.length - 2 && beats[k + 1].t < t) k++;
    const p = beats[k], q = beats[k + 1], f = Math.max(0, Math.min(1, (t - p.t) / (q.t - p.t)));
    y.push(Math.max(lo, Math.min(hi, p.a + f * (q.a - p.a))));
  }
  const n = y.length, mx = (n - 1) / 2, my = y.reduce((s, v) => s + v, 0) / n;
  let sxy = 0, sxx = 0;
  y.forEach((v, i) => { sxy += (i - mx) * (v - my); sxx += (i - mx) ** 2; });
  const z = y.map((v, i) => (v - my - sxy / sxx * (i - mx)) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1))));
  // spectrum from 6 to 66 breaths/min
  const df = 0.005, spec = [];
  for (let f = 0.1; f <= 1.1; f += df) {
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) { const w = 2 * Math.PI * f * i * step; re += z[i] * Math.cos(w); im += z[i] * Math.sin(w); }
    spec.push({ f, p: re * re + im * im });
  }
  const total = spec.reduce((s, v) => s + v.p, 0);
  if (!(total > 0)) return null;
  const peak = spec.reduce((a, b) => (b.f >= 0.15 && b.f <= 1 && b.p > a.p ? b : a), { f: 0, p: 0 });
  const quality = spec.reduce((s, v) => s + (Math.abs(v.f - peak.f) <= 0.04 ? v.p : 0), 0) / total;
  return quality >= 0.4 ? { brpm: peak.f * 60, quality } : null;
}

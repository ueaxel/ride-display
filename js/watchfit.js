// The heart rate of a watch recording (.fit): one value per record (about 1 s), with its Unix time.
// For comparing a watch's own (optical) heart rate with the straps. See app-guide DFA alpha1 page.
import { readFit } from './reference.js';

// -> { samples: [{ t: Unix ms, hr }], hasHrv, start, end } (samples may be empty if the file has no heart rate)
export function watchHr(buffer) {
  const samples = [];
  let hasHrv = false;
  for (const [msg, v] of readFit(buffer)) {
    if (msg === 20 && 253 in v && v[3] > 0) samples.push({ t: (v[253] + 631065600) * 1000, hr: v[3] });
    else if (msg === 78) hasHrv = true;
  }
  return { samples, hasHrv, start: samples[0]?.t ?? null, end: samples[samples.length - 1]?.t ?? null };
}

// node tests/check_breath.mjs: breathing rate from synthetic ECG with a known rate
import { breathRate } from '../js/breath.js';
let fails = 0, seed = 1;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const check = (name, ok, got) => { if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, got ?? ''); };
// 60 s at 130 Hz; R height follows the breath (depth), plus beat-to-beat scatter
function ecg(hr, brpm, depth, scatter) {
  const x = Array.from({ length: 7800 }, () => (rnd() - 0.5) * 40);
  for (let t = 0.2; t < 60; t += 60 / hr * (1 + (rnd() - 0.5) * 0.03)) {
    const a = 1100 * (1 + depth * Math.sin(2 * Math.PI * brpm / 60 * t) + (rnd() - 0.5) * scatter);
    for (let i = Math.max(0, Math.floor((t - 0.1) * 130)); i < Math.min(7800, (t + 0.1) * 130); i++) x[i] += a * Math.exp(-(((i / 130 - t) / 0.012) ** 2));
  }
  return x;
}
for (const [hr, br] of [[90, 14], [130, 25], [160, 40], [175, 52]]) {
  const r = breathRate(ecg(hr, br, 0.15, 0.05));
  check(`${br} breaths/min at ${hr} bpm`, r && Math.abs(r.brpm - br) < 2, r?.brpm.toFixed(1) ?? 'none');
}
let false_ = 0;
for (let i = 0; i < 40; i++) if (breathRate(ecg(140, 0, 0, 0.2))) false_++;
check('no breathing rhythm: mostly no number', false_ <= 2, `${false_}/40 gave one`);
check('too short: none', breathRate(ecg(140, 20, 0.15, 0.05).slice(0, 2000)) === null);
process.exit(fails ? 1 : 0);

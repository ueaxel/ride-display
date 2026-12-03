// node hr-lag/hr-lag.mjs [config.json]
// Reads every ride in the Rides folder and reports the heart-rate lag at the
// spots listed in the config (default ~/Rides/hr-lag/config.json). The config
// holds places on your own roads, so it stays outside this repository.
// Writes results.csv next to the config. See README.md.
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import readline from 'readline';
import { readFit, loadRide } from '../js/reference.js';
import { grid, estimatePower, matchRoute, findOnset, sseGrid, bestOf, bootstrap, random, percentile } from './lag.mjs';

const FIT_EPOCH = 631065600;
const home = p => p.replace(/^~(?=\/|$)/, os.homedir());
const configPath = path.resolve(home(process.argv[2] || '~/Rides/hr-lag/config.json'));
if (!fs.existsSync(configPath)) { console.error(`No config at ${configPath}. Copy hr-lag/config.example.json there and edit it.`); process.exit(1); }
const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const since = Date.parse(cfg.since || '2000-01-01') / 1000;

const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const files = [...walk(home(cfg.rides || '~/Rides')), ...(cfg.extraFiles || []).map(home)];
const bufferOf = f => { let b = fs.readFileSync(f); if (f.endsWith('.gz')) b = zlib.gunzipSync(b); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };

// Does a beat-interval stream hold every beat above 140 bpm? The H10 does; the
// HRM 200 over Bluetooth cannot. samples = [{ t, hr, rr (sum of intervals, s) }]
function hasEveryBeat(samples) {
  const seconds = new Set(); let sum = 0;
  for (const s of samples) if (s.hr > 140) { seconds.add(Math.floor(s.t)); sum += s.rr; }
  return seconds.size >= 300 && sum / seconds.size >= 0.95;
}

const watch = [], h10 = [], raw = [];
let unreadable = 0;
for (const f of files) {
  if (/RideDisplay_raw.*\.csv$/i.test(path.basename(f))) { raw.push(f); continue; }
  if (!/\.fit(\.gz)?$/i.test(f)) continue;
  let buffer, records;
  try { buffer = bufferOf(f); records = loadRide(buffer).records; } catch { unreadable++; continue; }
  const t0 = records[0].ts + FIT_EPOCH;
  if (t0 < since) continue;
  let maker = null, strap = null, rec = -1;
  const rr = new Array(records.length).fill(0);
  for (const [msg, v] of readFit(buffer, { arrays: true })) {
    if (msg === 0) maker = v[1];
    else if (msg === 20 && 253 in v && 5 in v) rec++;
    else if (msg === 78 && rec >= 0 && rec < rr.length && 0 in v) for (const x of [v[0]].flat()) rr[rec] += x / 1000;
    else if (msg === 23 && v[1] === 1 && v[25] === 3) strap = v[2] === 1 && v[4] === 4606 ? 'HRM200' : v[2] === 123 ? 'H10' : strap || 'strap';
    else if (msg === 23 && v[1] === 120 && v[25] === 1) strap ||= 'strap';
  }
  const t = records.map(r => r.ts + FIT_EPOCH);
  if (maker === 255) {                       // written by Ride Display (or a converter)
    if (hasEveryBeat(records.map((r, i) => ({ t: t[i], hr: r.hr, rr: rr[i] })))) h10.push({ file: f, t, hr: records.map(r => r.hr) });
  } else watch.push({ file: f, t0, t, records, strap });
}

// Ride Display's raw recordings: two straps side by side (hr/rr_s, hr_b/rr_b_s)
for (const f of raw) {
  const channels = [[], []]; let head = null;
  for await (const line of readline.createInterface({ input: fs.createReadStream(f), crlfDelay: Infinity })) {
    const c = line.split(',');
    if (!head) { head = Object.fromEntries(c.map((name, i) => [name, i])); continue; }
    [['hr', 'rr_s'], ['hr_b', 'rr_b_s']].forEach(([h, r], n) => {
      if (!c[head[h]] && !c[head[r]]) return;
      const sum = (c[head[r]] || '').split(/[;| "]+/).reduce((a, x) => a + (+x || 0), 0);
      // intervals can come on rows of their own: they belong to the heart rate before them
      if (c[head[h]]) channels[n].push({ t: Date.parse(c[head.clock]) / 1000, hr: +c[head[h]], rr: sum });
      else if (channels[n].length) channels[n][channels[n].length - 1].rr += sum;
    });
  }
  // one file can hold several sessions: judge and keep each on its own
  for (const ch of channels) {
    let from = 0;
    for (let i = 1; i <= ch.length; i++) {
      if (i < ch.length && ch[i].t - ch[i - 1].t < 1800) continue;
      const part = ch.slice(from, i); from = i;
      if (hasEveryBeat(part)) h10.push({ file: f, t: part.map(s => s.t), hr: part.map(s => s.hr) });
    }
  }
}

// ---- the road
const refRecords = loadRide(bufferOf(home(cfg.reference))).records;
const ref = refRecords.filter(r => r.lat != null && r.dist <= cfg.km * 1000);

// ---- one entry per ride: the watch's speed, altitude and cadence; the best heart rate there is
watch.sort((a, b) => a.t0 - b.t0 || b.records.length - a.records.length);
const rides = [];
let lastStart = -Infinity;
for (const w of watch) {
  if (w.t0 - lastStart < 120) continue;      // the same ride exported twice
  lastStart = w.t0;
  const g = Array.from({ length: Math.floor(w.t[w.t.length - 1] - w.t0) + 1 }, (_, i) => w.t0 + i);
  const col = key => grid(w.t, w.records.map(r => r[key]), g);
  const pos = matchRoute(ref, col('lat'), col('lon'));
  if (!pos.some(p => p > 1000)) continue;
  let hr = null, strap = null;
  for (const s of h10) {
    const from = Math.max(w.t0, s.t[0]), to = Math.min(g[g.length - 1], s.t[s.t.length - 1]);
    if (to - from > 0.5 * g.length) { hr = grid(s.t, s.hr, g); strap = 'H10'; break; }
  }
  if (!hr) {
    if (!w.strap) continue;                  // wrist heart rate is not used
    hr = col('hr'); strap = w.strap;
    // the HRM 200 reports about 2 s ahead of the H10: bring it onto the H10's timing
    if (strap === 'HRM200') hr = Float64Array.from(hr, (_, i) => i < 2 ? NaN : hr[i - 2]);
  }
  const cadence = col('cadence');
  const P = estimatePower(col('speed'), col('alt'), cadence, cfg.massKg);
  const date = new Date(w.t0 * 1000).toLocaleString('sv-SE').slice(0, 16);
  rides.push({ date, strap, pos, hr, cadence, P });
}
if (!rides.length) { console.error('No ride with strap heart rate on this road.'); process.exit(1); }

console.log(`${rides.length} rides on the road with strap heart rate (${rides.filter(r => r.strap === 'H10').length} with the H10), ${rides[0].date.slice(0, 10)} to ${rides[rides.length - 1].date.slice(0, 10)}${unreadable ? `; ${unreadable} files not read` : ''}`);

// ---- passes through the spots
const W0 = -60, W1 = 90;
const passes = [];
for (const spot of cfg.spots) {
  for (const ride of rides) {
    const o = findOnset(ride.P, ride.pos, spot, W0, W1);
    if (!o) continue;
    if (spot.pedal) {                        // pedalled-through spots: drop passes with coasting
      let still = 0; for (let k = o.i + W0; k <= o.i + W1; k++) if (ride.cadence[k] === 0) still++;
      if (still > 0.08 * (W1 - W0 + 1)) continue;
    }
    const g = sseGrid(ride.P, ride.hr, o.i, W0, W1);
    if (!g) continue;
    const avg = (a, b) => { let s = 0, n = 0; for (let k = a; k <= b; k++) if (!Number.isNaN(ride.hr[o.i + k])) { s += ride.hr[o.i + k]; n++; } return s / n; };
    passes.push({ spot, ride: ride.date, strap: ride.strap, grid: g, step: o.step * spot.dir, hrChange: avg(60, 90) - avg(-15, 2), fit: bestOf([g]) });
  }
}

const rand = random(2);
const f0 = v => v.toFixed(0);
function line(label, list) {
  if (!list.length) return console.log(`${label.padEnd(30)} no passes`);
  const b = bestOf(list.map(p => p.grid)), [lo, hi] = bootstrap(list, 0, rand);
  const n = new Set(list.map(p => p.ride)).size;
  const med = key => percentile(list.map(p => p[key]).filter(v => !Number.isNaN(v)), 50);
  console.log(`${label.padEnd(30)} rides ${String(n).padStart(2)}  ${med('step') > 0 ? '+' : ''}${f0(med('step'))} W  ${med('hrChange') > 0 ? '+' : ''}${f0(med('hrChange'))} bpm | delay ${String(b.delay).padStart(2)}  tau ${f0(b.tau).padStart(3)}  sum ${f0(b.sum).padStart(3)} s  (90 % ${f0(lo)}-${f0(hi)})`);
}

for (const group of [...new Set(cfg.spots.map(s => s.group))]) {
  console.log(`\n== ${group}`);
  for (const spot of cfg.spots.filter(s => s.group === group)) line(`${spot.name} (km ${spot.km})`, passes.filter(p => p.spot === spot));
  const all = passes.filter(p => p.spot.group === group);
  if (!all.length) continue;
  line('ALL SPOTS TOGETHER', all);
  for (const strap of [...new Set(all.map(p => p.strap))]) line(`  ${strap} only`, all.filter(p => p.strap === strap));
  const days = [...new Set(all.map(p => p.ride))].sort();
  console.log('  per ride: ' + days.map(d => `${d.slice(5, 10)} ${f0(bestOf(all.filter(p => p.ride === d).map(p => p.grid)).sum)}`).join(' · '));
  console.log('  noise: 90 % range when pooling ' + [1, 5, 10].map(k => `${k} ride${k > 1 ? 's' : ''} ${bootstrap(all, k, rand).map(f0).join('-')} s`).join(', '));
}

const out = path.join(path.dirname(configPath), 'results.csv');
fs.writeFileSync(out, ['ride_start,strap,group,spot,km,power_step_w,hr_change_bpm,delay_s,tau_s,sum_s',
  ...passes.map(p => [p.ride, p.strap, p.spot.group, p.spot.name, p.spot.km, f0(p.step), p.hrChange.toFixed(1), p.fit.delay, p.fit.tau.toFixed(1), p.fit.sum.toFixed(1)].join(','))].join('\n') + '\n');
console.log(`\nEvery pass: ${out}`);

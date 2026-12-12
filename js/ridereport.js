// The analysis screen after a course: this ride against the course and against the past rides of
// the same course. Pure functions on 1-Hz arrays, no DOM (screen: reportscreen.js; test: tests/check_ridereport.mjs).
//
// Steps: (1) cut the course program into blocks of steady power, (2) find where each block lies in a
// ride (a ride can start part-way through the program, or have stops), (3) measure each block (heart
// rate, power, DFA α1 over its last 30 s), (4) fit heart rate against power, find the α1 crossings, the
// recovery after the big drop and the lag after big steps, (5) put the numbers of this ride beside the
// past rides and write the differences in words.
import { StepFinder } from './hrmodel.js';
import { alphaCrossings } from './thresholds.js';

const mean = a => { const v = a.filter(x => x != null && Number.isFinite(x)); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
const round = (v, d = 0) => v == null ? null : Math.round(v * 10 ** d) / 10 ** d;
const median = a => { const s = a.filter(x => x != null && Number.isFinite(x)).sort((x, y) => x - y); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// ---- 1. the program in blocks of steady power: [{ a, b, level, dur }] (seconds of the program).
// A block starts where the 10-s mean power changes by 15 W or more. A program that is not made of steps
// (a ramp) is cut into 120-s windows instead.
export function programBlocks(raw, { jump = 15, minDur = 30, chunk = 120 } = {}) {
  const n = raw.length, p = raw.map(v => (v == null || !Number.isFinite(v) ? 0 : v));
  const m = (i, j) => { let s = 0; for (let k = i; k < j; k++) s += p[k]; return s / Math.max(1, j - i); };
  const cuts = [0];
  for (let t = 10; t <= n - 10; t++) {
    const d = m(t, t + 10) - m(t - 10, t);
    if (Math.abs(d) < jump) continue;
    // the sharpest point of this change
    let best = t, bd = Math.abs(d);
    while (t + 1 <= n - 10 && Math.abs(m(t + 1, t + 11) - m(t - 9, t + 1)) >= jump) { t++; const dd = Math.abs(m(t, t + 10) - m(t - 10, t)); if (dd > bd) { bd = dd; best = t; } }
    if (best - cuts[cuts.length - 1] >= minDur) cuts.push(best);
  }
  cuts.push(n);
  let blocks = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i], b = cuts[i + 1];
    const inner = p.slice(Math.min(b - 1, a + 8), Math.max(a + 9, b - 1));   // leave out the second or two of the change itself
    blocks.push({ a, b, dur: b - a, level: Math.round(median(inner.length ? inner : p.slice(a, b))) });
  }
  // neighbours with about the same level are one block
  blocks = blocks.reduce((o, bl) => { const l = o[o.length - 1]; if (l && Math.abs(l.level - bl.level) < jump) { l.b = bl.b; l.dur = l.b - l.a; } else o.push({ ...bl }); return o; }, []);
  const steady = blocks.filter(b => b.dur >= 60).reduce((s, b) => s + b.dur, 0);
  if (blocks.length < 3 || steady < 0.6 * n) {
    blocks = [];
    for (let a = 0; a < n; a += chunk) { const b = Math.min(n, a + chunk); if (b - a < chunk / 2) break; blocks.push({ a, b, dur: b - a, level: Math.round(m(a, b)), ramp: true }); }
  }
  return blocks;
}

// ---- 2. where each block lies in a ride: the cut points that best fit the ride's power to the blocks'
// levels in order (dynamic programming over squared error, clipped at 40 W so that a stop does not
// pull the cuts around). A ride that starts part-way through the program gets its first blocks squeezed
// to a few seconds (they are then marked short); time before the first block and after the last one
// costs 400 per second (a 20 W error), so it is used only where nothing fits better.
export function alignBlocks(power, blocks, { minDur = 8, lambda = 3, spare = 400 } = {}) {
  const T = power.length, K = blocks.length;
  if (!T || !K) return [];
  const p = new Float64Array(T); let lastP = 0;
  for (let i = 0; i < T; i++) { if (power[i] != null && Number.isFinite(power[i])) lastP = power[i]; p[i] = lastP; }
  const INF = 1e18;
  let cur = Float64Array.from({ length: T + 1 }, (_, t) => t * spare);   // best cost of having placed blocks 0..k-1 ending at t (the lead-in costs `spare` a second)
  const from = [];                                                  // from[k][t] = start of block k when it ends at t
  for (let k = 0; k < K; k++) {
    const L = blocks[k].level, nom = blocks[k].dur, maxDur = Math.min(T, 2 * nom + 120);
    const next = new Float64Array(T + 1).fill(INF), back = new Int32Array(T + 1).fill(-1);
    for (let a = 0; a <= T - minDur; a++) {
      if (cur[a] >= INF) continue;
      let c = cur[a];
      for (let b = a + 1; b <= Math.min(T, a + maxDur); b++) {
        const r = p[b - 1] - L; c += Math.min(r * r, 1600);
        if (b - a < minDur) continue;
        const tot = c + lambda * Math.abs(b - a - nom);
        if (tot < next[b]) { next[b] = tot; back[b] = a; }
      }
    }
    from.push(back); cur = next;
  }
  let end = -1, best = INF;
  for (let t = 0; t <= T; t++) { const c = cur[t] + (T - t) * spare; if (c < best) { best = c; end = t; } }
  if (end < 0) return [];
  const out = new Array(K);
  for (let k = K - 1, t = end; k >= 0; k--) { const a = from[k][t]; out[k] = { k, a, b: t }; t = a; }
  return out;
}

// ---- 3. what happened in each block: the last 30 s (leaving out the last 2) of power, heart rate, α1
function endWindow(b) { return [Math.max(b.a, b.b - 32), Math.max(b.a, b.b - 2)]; }
function measureBlocks(series, blocks, placed) {
  return placed.map(pl => {
    const bl = blocks[pl.k], [i, j] = endWindow(pl), dur = pl.b - pl.a;
    const sl = key => series[key].slice(i, j);
    const hr = sl('hr').filter(v => v > 0), pw = sl('power').filter(v => v != null);
    const al = [];
    for (let t = i; t < j; t++) if (series.alpha[t] != null && series.ok?.[t] !== false) al.push(series.alpha[t]);
    const prevLevel = pl.k ? blocks[pl.k - 1].level : null;
    return {
      k: pl.k, level: bl.level, a: pl.a, b: pl.b, dur, nominal: bl.dur,
      recovery: prevLevel != null && prevLevel - bl.level >= 60,
      // settled: long enough, and the power really was at the program's level (not a stop or a missed step)
      settled: dur >= 90 && hr.length >= 15 && pw.length >= 15 && Math.abs(mean(pw) - bl.level) <= 30,
      power: round(mean(pw)), hr: round(mean(hr), 1), alpha: al.length >= 5 ? round(mean(al), 2) : null,
    };
  });
}

// ---- 4. the numbers of one ride
const lsq = pts => {
  const n = pts.length; if (n < 3) return null;
  const mx = mean(pts.map(p => p[0])), my = mean(pts.map(p => p[1]));
  let sxx = 0, sxy = 0, syy = 0;
  for (const [x, y] of pts) { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); syy += (y - my) ** 2; }
  if (sxx < 1e-9) return null;
  const slope = sxy / sxx, icpt = my - slope * mx, sse = pts.reduce((s, [x, y]) => s + (y - icpt - slope * x) ** 2, 0);
  return { slope, icpt, n, rmse: Math.sqrt(sse / Math.max(1, n - 2)), at: w => icpt + slope * w };
};

// series: { power, hr, alpha, ok } 1-Hz arrays (null where missing). program: watts per second of the course.
export function analyseRide(series, program, { blocks = programBlocks(program) } = {}) {
  const placed = alignBlocks(series.power, blocks);
  const bm = measureBlocks(series, blocks, placed);
  const fitPts = bm.filter(b => b.settled && !b.recovery && b.level >= 150 && b.hr != null && b.power != null).map(b => [b.power, b.hr]);
  const line = lsq(fitPts);
  // heart rate at fixed powers, read off this ride's own line (so a ride that delivered 5 W more is still comparable)
  const hrAt = {};
  if (line) for (const w of [160, 200, 240, 280]) { const lo = Math.min(...fitPts.map(p => p[0])), hi = Math.max(...fitPts.map(p => p[0])); if (w >= lo - 8 && w <= hi + 8) hrAt[w] = round(line.at(w), 1); }

  // α1 crossings (first fall to 0.75 and 0.5), with the power of that moment
  const hrArr = series.hr.map(v => (v > 0 ? v : null)), cr = alphaCrossings(hrArr, series.alpha, series.ok || series.alpha.map(v => v != null));
  const powerAt = i => { if (i == null) return null; const v = series.power.slice(Math.max(0, i - 10), i + 1).filter(x => x != null); return v.length ? round(mean(v)) : null; };
  const alpha = { aet: cr.aet, aetW: powerAt(cr.aetAt), aetErr: cr.aetErr ?? null, ant: cr.ant, antW: powerAt(cr.antAt), antErr: cr.antErr ?? null };

  // recovery: the first block that is at least 60 W lower than the one before; heart-rate fall over the next 30 and 60 s
  const rec = bm.find(b => b.recovery);
  let recovery = null;
  if (rec) {
    const H = t => { const v = series.hr.slice(Math.max(0, t - 2), t + 3).filter(x => x > 0); return v.length ? mean(v) : null; };
    const h0 = H(rec.a + 2), h30 = rec.dur >= 35 ? H(rec.a + 32) : null, h60 = rec.dur >= 65 ? H(rec.a + 62) : null;
    // the heart rate just before the drop (the strap lags: the peak comes a few seconds later)
    const peak = Math.max(0, ...series.hr.slice(rec.a, rec.a + 12).filter(x => x > 0));
    recovery = { from: peak || null, fall30: h30 != null && peak ? round(peak - h30, 0) : null, fall60: h60 != null && peak ? round(peak - h60, 0) : null, start: h0 != null ? round(h0) : null, level: rec.level, dur: rec.dur };
  }

  // lag after the big steps (40 W or more; needs 2 minutes of heart rate after the step)
  const sf = new StepFinder(); sf.update(series.power, series.hr.map(v => (v > 0 ? v : null)));
  const sum = sf.summary();
  const lag = { n: sum.n, good: sum.good, upDelay: sum.upDelay, upTau: sum.upTau, sum: sum.upDelay != null && sum.upTau != null ? sum.upDelay + sum.upTau : null, gain: sum.gain, steps: sf.steps.map(s => ({ t: s.t, up: s.up, dP: Math.round(s.dP), delay: s.delay, tau: round(s.tau, 0), r2: round(s.r2, 2) })) };

  const hrAll = series.hr.filter(v => v > 0), pwAll = series.power.filter(v => v != null && v > 0);
  const used = bm.filter(b => b.settled);
  return {
    seconds: series.power.length, avgHr: round(mean(hrAll), 1), maxHr: hrAll.length ? Math.max(...hrAll) : null, avgPower: round(mean(pwAll)),
    blocks: bm, line: line ? { slope: round(line.slope, 3), icpt: round(line.icpt, 1), rmse: round(line.rmse, 1), n: line.n } : null, hrAt, alpha, recovery, lag,
    // how closely the ride followed the program, over the settled blocks
    followed: used.length ? round(mean(used.map(b => Math.abs(b.power - b.level))), 1) : null,
    skipped: bm.filter(b => !b.settled && !b.recovery).map(b => ({ k: b.k, level: b.level, dur: b.dur })),
    placed,
  };
}

// ---- 5. this ride beside the past ones, in words. today / past: results of analyseRide (past: + { label }).
export function compareRides(today, past) {
  const out = [];       // { kind: 'good'|'warn'|'info', text }
  const note = (kind, text) => out.push({ kind, text });
  const sign = (v, d = 0) => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(round(v, d));
  if (!past.length) { note('info', 'No earlier ride of this course to compare with yet.'); }
  // heart rate at the same power, ride by ride (an average over rides of different days would say nothing)
  const watts = [160, 200, 240, 280].filter(w => today.hrAt[w] != null);
  for (const p of past) {
    const ws = watts.filter(w => p.hrAt[w] != null);
    if (!ws.length) continue;
    const d = mean(ws.map(w => today.hrAt[w] - p.hrAt[w]));
    note('info', Math.abs(d) < 3
      ? `Against ${p.label}: heart rate at the same power is about the same (${sign(d, 1)} bpm, average over ${ws.join(', ')} W).`
      : `Against ${p.label}: heart rate at the same power is ${Math.abs(round(d, 1))} bpm ${d < 0 ? 'lower' : 'higher'} (average over ${ws.join(', ')} W).`);
  }
  // slope
  const withSlope = past.filter(p => p.line);
  if (today.line && withSlope.length) {
    const ps = mean(withSlope.map(p => p.line.slope));
    note('info', `Heart rate rises ${round(today.line.slope * 100, 0)} bpm per 100 W (earlier rides ${round(ps * 100, 0)}).`);
  }
  // α1 thresholds
  for (const [key, name, lvl] of [['aet', 'first threshold', '0.75'], ['ant', 'second threshold', '0.5']]) {
    const t = today.alpha[key], tw = today.alpha[key + 'W'], ps = past.filter(p => p.alpha[key] != null);
    if (t == null) { note('info', `DFA α1 did not reach ${lvl} in this ride (${name}).`); continue; }
    if (ps.length && tw != null && ps.every(p => p.alpha[key + 'W'] != null)) {
      const dw = tw - mean(ps.map(p => p.alpha[key + 'W'])), dh = t - mean(ps.map(p => p.alpha[key]));
      note('info', `α1 fell to ${lvl} at ${tw} W and ${t} bpm (earlier rides ${ps.map(p => `${p.alpha[key + 'W']} W / ${p.alpha[key]} bpm`).join(', ')}): ${sign(dw)} W and ${sign(dh)} bpm against their average.`);
    } else note('info', `α1 fell to ${lvl} at ${tw ?? '?'} W and ${t} bpm (${name}).`);
  }
  // recovery
  const r = today.recovery, pr = past.filter(p => p.recovery?.fall60 != null);
  if (r?.fall60 != null) {
    if (pr.length) { const d = r.fall60 - mean(pr.map(p => p.recovery.fall60)); note('info', `After the drop to ${r.level} W heart rate fell ${r.fall60} bpm in 60 s (earlier rides ${pr.map(p => p.recovery.fall60).join(', ')}): ${sign(d)}.`); }
    else note('info', `After the drop to ${r.level} W heart rate fell ${r.fall60} bpm in 60 s.`);
  } else if (r) note('info', `The ride ended ${r.dur} s after the drop to ${r.level} W: too short for the 60-s recovery.`);
  // lag
  if (today.lag.sum != null) {
    const pl = past.filter(p => p.lag.sum != null);
    note('info', `Lag after the big steps: ${today.lag.upDelay} s delay + ${round(today.lag.upTau)} s time constant = ${round(today.lag.sum)} s${pl.length ? ` (earlier rides ${pl.map(p => round(p.lag.sum)).join(', ')} s)` : ''}.`);
  } else note('info', `Too few big power steps (40 W or more, with 2 minutes of heart rate after) to fit a lag in this ride (${today.lag.n} found).`);
  // what is missing
  if (today.skipped.length) note('warn', `Left out because they were not usable (too short, or the power was not at the program): ${today.skipped.map(s => `${s.level} W (${s.dur} s)`).join(', ')}.`);
  if (today.followed != null && today.followed > 8) note('warn', `The delivered power was on average ${today.followed} W away from the program in the settled blocks.`);
  return out;
}

// A series (for the plots) laid on the course's own clock: for each program second the ride's value,
// by stretching each placed block of the ride to the block's length. Gaps stay null.
export function onProgramClock(values, placed, blocks, total) {
  const out = new Array(total).fill(null);
  for (const pl of placed) {
    const bl = blocks[pl.k], d = pl.b - pl.a;
    if (d < 5) continue;
    for (let s = bl.a; s < bl.b && s < total; s++) {
      const src = pl.a + Math.min(d - 1, Math.floor((s - bl.a) * d / bl.dur));
      out[s] = values[src] ?? null;
    }
  }
  return out;
}

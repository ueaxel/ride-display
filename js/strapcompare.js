// Two heart-rate straps worn at once (for example a Polar H10 and an HRM 200): put their
// beat-to-beat intervals on one clock, pair the beats up, and measure how far the two disagree.
// Pure functions, no DOM. See app-guide ride-display/ page on comparing straps.
//
// A strap sends R-R intervals with no clock. Beat i of a strap happens at (sum of its intervals up to i)
// from its first beat; to put two straps on the same clock the sum is anchored to the arrival times of
// the Bluetooth packets (local median of arrival minus sum, which cancels the average latency), and the
// remaining shift (up to about a third of a second) is searched for the one that pairs the most beats.

// beats: [{ at: ms (arrival time of the packet), rr: seconds }] -> beat times in seconds on the local clock
export function beatTimes(beats, half = 30) {
  const n = beats.length, T = new Float64Array(n), off = new Array(n);
  let cum = 0;
  for (let i = 0; i < n; i++) { cum += beats[i].rr; T[i] = cum; off[i] = beats[i].at / 1000 - cum; }
  // the anchor is the median over about 60 neighbouring beats, so a lost packet (beats missing without
  // an interval that spans them) only moves the clock locally instead of for the rest of the ride
  for (let i = 0; i < n; i++) {
    const w = off.slice(Math.max(0, i - half), Math.min(n, i + half + 1)).sort((a, b) => a - b);
    T[i] += w[w.length >> 1];
  }
  return T;
}

// pair beats of A with beats of B (B moved by `shift` seconds) when they fall within `tol` seconds of each other
function pairUp(TA, TB, shift, tol) {
  const pairs = [], onlyA = [], onlyB = [];
  let i = 0, j = 0;
  while (i < TA.length && j < TB.length) {
    const d = TB[j] + shift - TA[i];
    if (Math.abs(d) <= tol) { pairs.push([i, j]); i++; j++; }
    else if (d < 0) { onlyB.push(j); j++; }
    else { onlyA.push(i); i++; }
  }
  for (; i < TA.length; i++) onlyA.push(i);
  for (; j < TB.length; j++) onlyB.push(j);
  return { pairs, onlyA, onlyB };
}

// A, B: beat lists as above. Returns { shift, tA, tB, pairs: [{ i, j, t, a, b, diff, bad }], onlyA, onlyB }
// (a, b = intervals in ms, diff = b - a; bad = the two intervals differ by more than 150 ms, i.e. one strap
// missed or invented a beat there, so they do not measure the same interval)
export function alignStraps(A, B, { maxShift = 0.35, tol = 0.08 } = {}) {
  const TA = beatTimes(A), TB = beatTimes(B);
  let best = { shift: 0, n: -1 };
  for (let s = -maxShift; s <= maxShift + 1e-9; s += 0.005) {
    const n = pairUp(TA, TB, s, tol).pairs.length;
    if (n > best.n || (n === best.n && Math.abs(s) < Math.abs(best.shift))) best = { shift: s, n };
  }
  // the best shift is the edge of a plateau of equal counts: centre it on the paired beats' mean offset
  let shift = best.shift;
  const first = pairUp(TA, TB, shift, tol).pairs;
  if (first.length) shift += first.reduce((m, [i, j]) => m + (TA[i] - TB[j] - shift), 0) / first.length;
  const { pairs, onlyA, onlyB } = pairUp(TA, TB, shift, tol);
  return {
    shift, tA: TA, tB: TB, onlyA, onlyB,
    pairs: pairs.map(([i, j]) => {
      const a = A[i].rr * 1000, b = B[j].rr * 1000;
      return { i, j, t: TA[i], a, b, diff: b - a, bad: Math.abs(b - a) > 150 };
    }),
  };
}

// numbers for the screen: how many beats paired, and the spread of the interval differences (B minus A, ms)
export function strapStats(r) {
  const good = r.pairs.filter(p => !p.bad), d = good.map(p => p.diff), n = d.length;
  const nA = r.pairs.length + r.onlyA.length, nB = r.pairs.length + r.onlyB.length;
  const out = { nA, nB, paired: r.pairs.length, onlyA: r.onlyA.length, onlyB: r.onlyB.length, mismatched: r.pairs.length - n, shift: r.shift,
    pairedPct: nA || nB ? 100 * r.pairs.length / Math.max(nA, nB) : null, mean: null, sd: null, rms: null, p95: null, max: null };
  if (n < 3) return out;
  const mean = d.reduce((s, v) => s + v, 0) / n, abs = d.map(Math.abs).sort((x, y) => x - y);
  out.mean = mean;
  out.sd = Math.sqrt(d.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1));
  out.rms = Math.sqrt(d.reduce((s, v) => s + v * v, 0) / n);
  out.p95 = abs[Math.min(n - 1, Math.floor(n * 0.95))];
  out.max = abs[n - 1];
  return out;
}

// CSV of the paired beats (and the unpaired ones), for a spreadsheet
export function pairsCsv(r, nameA = 'A', nameB = 'B') {
  const rows = [`beat_time_s,${nameA}_rr_ms,${nameB}_rr_ms,diff_ms,note`];
  const all = r.pairs.map(p => ({ t: p.t, a: p.a, b: p.b, diff: p.diff, note: p.bad ? 'intervals differ: a beat was missed or added' : '' }))
    .concat(r.onlyA.map(i => ({ t: r.tA[i], a: null, b: null, diff: null, note: `only ${nameA}` })))
    .concat(r.onlyB.map(j => ({ t: r.tB[j] + r.shift, a: null, b: null, diff: null, note: `only ${nameB}` })));
  all.sort((x, y) => x.t - y.t);
  const f = v => v == null ? '' : v.toFixed(1);
  for (const x of all) rows.push(`${x.t.toFixed(3)},${f(x.a)},${f(x.b)},${f(x.diff)},${x.note}`);
  return rows.join('\n') + '\n';
}

// ---- a watch's heart rate against a strap's ------------------------------------------------
// watch, ref: [{ t: ms (Unix), hr }]. The watch's optical sensor usually lags a strap by a few seconds,
// so the lag (seconds the watch is behind) is searched in -maxLag..+maxLag for the one that makes the two
// curves most alike. Returns null with fewer than 20 seconds in common.
export function compareHr(watch, ref, { maxLag = 20 } = {}) {
  const perSecond = list => {
    const sum = new Map();
    for (const p of list) { if (!(p.hr > 0)) continue; const k = Math.round(p.t / 1000), e = sum.get(k) || [0, 0]; e[0] += p.hr; e[1]++; sum.set(k, e); }
    return new Map([...sum].map(([k, [s, n]]) => [k, s / n]));
  };
  const W = perSecond(watch), R = perSecond(ref);
  // the lag with the smallest spread of the differences (not the smallest mean difference: a constant
  // offset between sensors must not hide the lag)
  let best = null;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let n = 0, sum = 0, sq = 0;
    for (const [k, w] of W) { const r = R.get(k - lag); if (r != null) { const d = w - r; n++; sum += d; sq += d * d; } }
    if (n < 20) continue;
    const sdv = Math.sqrt(Math.max(0, sq / n - (sum / n) ** 2));
    if (!best || sdv < best.sd - 1e-9) best = { lag, n, sd: sdv };
  }
  if (!best) return null;
  const pairs = [];
  for (const [k, w] of [...W].sort((a, b) => a[0] - b[0])) { const r = R.get(k - best.lag); if (r != null) pairs.push({ t: k * 1000, w, s: r }); }
  const n = pairs.length, d = pairs.map(p => p.w - p.s), mean = d.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(d.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1)), mae = d.reduce((a, b) => a + Math.abs(b), 0) / n;
  const mw = pairs.reduce((a, p) => a + p.w, 0) / n, ms = pairs.reduce((a, p) => a + p.s, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (const p of pairs) { sxy += (p.w - mw) * (p.s - ms); sxx += (p.w - mw) ** 2; syy += (p.s - ms) ** 2; }
  return { lag: best.lag, n, mean, sd, mae, within5: 100 * d.filter(v => Math.abs(v) <= 5).length / n, r: sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null, pairs };
}

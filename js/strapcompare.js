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

// The analysis screen: opens by itself when the course is finished (or from the 📊 Analysis button) and shows
// this ride against the course and against the earlier rides of the same course. The numbers come from
// ridereport.js; this file loads the earlier rides, writes the page and draws the three plots.
import { loadSeries } from './ridedata.js';
import { programBlocks, analyseRide, compareRides, onProgramClock } from './ridereport.js';

const TODAY = '#FF6B6B', PAST = ['#8EC5FF', '#C9A7FF', '#9BE3A8', '#FFB86B', '#F78FB3', '#B7C0CC'];
const mmss = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const shortDate = iso => {
  const d = new Date(iso);
  return Number.isNaN(+d) ? String(iso || '') : `${d.getDate()} ${d.toLocaleString('en', { month: 'short' })} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const sgn = (v, d = 0) => v == null ? '' : (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(Math.round(v * 10 ** d) / 10 ** d);

// api: { $, today() -> { series: { power, hr, alpha, ok }, start: ms, name } | null, course() -> { file, name, raw } | null,
//        rides() -> [{ file, name, program, start, url, note }] }
export function initReportScreen(api) {
  const { $ } = api;
  const cache = new Map();                     // url -> Promise<series>
  let token = 0, shown = false;

  const loadPast = r => {
    if (!cache.has(r.url)) cache.set(r.url, fetch(r.url).then(x => { if (!x.ok) throw new Error(x.status); return x.arrayBuffer(); }).then(buf => {
      const s = loadSeries(buf);
      return { power: s.power, hr: s.hr, alpha: s.beat ? s.beat.alpha : s.hr.map(() => null), ok: s.beat ? s.beat.alpha.map(v => v != null) : null };
    }));
    return cache.get(r.url);
  };

  function close() { shown = false; document.body.classList.remove('reporting'); }
  function isOpen() { return shown; }

  async function open() {
    const t = api.today(), course = api.course();
    const body = $('rpBody'); body.innerHTML = '';
    shown = true; document.body.classList.add('reporting');
    const my = ++token;
    $('rpTitle').textContent = course ? course.name.replace(/^Test\s+/, '') : 'Ride analysis';
    if (!t || t.series.power.filter(v => v != null).length < 60) { $('rpSub').textContent = ''; body.append(el('p', 'rpnote', 'Not enough of a ride yet: ride at least a minute with the trainer connected, then open this again.')); return; }
    if (!course) { $('rpSub').textContent = ''; body.append(el('p', 'rpnote', 'Choose a course first (Course…), so the ride can be compared with the program and with earlier rides of it.')); return; }
    $('rpSub').textContent = `ridden ${shortDate(t.start)} · loading earlier rides…`;

    const key = course.file.replace(/\.fit$/i, '');
    const mine = api.rides().filter(r => r.program === key && Math.abs(new Date(r.start) - t.start) > 10 * 60000)
      .sort((a, b) => String(a.start).localeCompare(String(b.start)));
    const blocks = programBlocks(course.raw), total = course.raw.length;
    const today = analyseRide(t.series, course.raw, { blocks }); today.label = 'This ride';
    const past = [];
    await Promise.all(mine.map(async r => {
      try { const s = await loadPast(r); const a = analyseRide(s, course.raw, { blocks }); a.label = shortDate(r.start); a.entry = r; a.series = s; past.push(a); } catch (e) { /* unreadable ride: left out */ }
    }));
    if (my !== token) return;
    past.sort((a, b) => String(a.entry.start).localeCompare(String(b.entry.start)));
    past.forEach((p, i) => { p.color = PAST[i % PAST.length]; });
    today.color = TODAY; today.series = t.series;

    $('rpSub').textContent = `ridden ${shortDate(t.start)} · ${mmss(t.series.power.length)} · average ${today.avgPower ?? '–'} W, heart rate ${today.avgHr ?? '–'} · ${past.length} earlier ride${past.length === 1 ? '' : 's'} of this course`;
    render(body, { today, past, blocks, total, course });
  }

  function render(body, ctx) {
    const { today, past, blocks, total } = ctx;
    // ---- in words
    const sec = el('section', 'rpbox'); sec.append(el('h3', null, 'What it shows'));
    const ul = el('ul', 'rplist');
    for (const f of compareRides(today, past)) { const li = el('li', 'r' + f.kind); li.textContent = f.text; ul.append(li); }
    sec.append(ul); body.append(sec);

    // ---- tiles
    const tiles = el('div', 'rptiles');
        const tile = (label, value, sub) => { const d = el('div', 'rptile'); d.append(el('div', 'label', label), el('div', 'v', value), el('div', 'sub', sub || '')); tiles.append(d); };
    for (const w of [200, 240]) if (today.hrAt[w] != null) { const e = past.filter(p => p.hrAt[w] != null).map(p => `${Math.round(p.hrAt[w])}`); tile(`Heart rate at ${w} W`, `${Math.round(today.hrAt[w])}`, e.length ? `earlier rides: ${e.join(', ')}` : 'from this ride\'s own line'); }
    if (today.line) tile('Heart rate per 100 W', `${Math.round(today.line.slope * 100)}`, `line fits within ${today.line.rmse} bpm`);
    tile('α1 reaches 0.75', today.alpha.aetW != null ? `${today.alpha.aetW} W` : '–', today.alpha.aet != null ? `at ${today.alpha.aet} ±${today.alpha.aetErr ?? '?'} bpm` : 'not reached');
    tile('α1 reaches 0.5', today.alpha.antW != null ? `${today.alpha.antW} W` : '–', today.alpha.ant != null ? `at ${today.alpha.ant} ±${today.alpha.antErr ?? '?'} bpm` : 'not reached');
    if (today.recovery?.fall60 != null) tile('Heart rate fall in 60 s', `${today.recovery.fall60}`, `after the drop to ${today.recovery.level} W`);
    body.append(tiles);

    // ---- plots
    const plots = el('div', 'rpplots');
    const mk = (title, legend) => { const b = el('section', 'rpbox rpplot'); const h = el('h3', null, title); if (legend) h.append(legend); const c = el('canvas'); b.append(h, c); plots.append(b); return c; };
    const cHr = mk('Heart rate over the course (power setting behind)'), cSc = mk('Heart rate against power, end of each block'), cA = mk('DFA α1 over the course');
    body.append(plots);
    const legend = el('div', 'rplegend');
    for (const r of [today, ...past]) { const s = el('span'); s.innerHTML = '<i></i>'; s.firstChild.style.background = r.color; s.append(r === today ? 'this ride' : r.label); legend.append(s); }
    body.append(legend);

    const rides = [...past, today];                              // today drawn last, on top
    const clock = (r, key) => onProgramClock(r.series[key].map(v => (key === 'hr' && !(v > 0) ? null : v)), r.placed, blocks, total);
    const setPlot = { pts: ctx.course.raw.map((v, i) => [i, v]), color: '#55D6C2', fill: true };
    draw(cHr, {
      x: [0, total], y: [60, 190], xFmt: mmss, yUnit: 'bpm', right: { y: [0, 400], unit: 'W' },
      lines: [{ ...setPlot, axis: 'right' }, ...rides.map(r => ({ pts: clock(r, 'hr').map((v, i) => [i, v]), color: r.color, width: r === today ? 2.2 : 1.3, smooth: 5 }))],
    });
    draw(cSc, {
      x: [90, 300], y: [90, 190], xFmt: v => `${v}`, xUnit: 'W', yUnit: 'bpm',
      lines: rides.flatMap(r => {
        const pts = r.blocks.filter(b => b.settled && b.hr != null && b.power != null && !b.recovery).map(b => [b.power, b.hr]);
        const out = [{ pts, color: r.color, dots: true, width: 0 }];
        if (r.line) out.push({ pts: [[Math.min(...pts.map(p => p[0])) - 5, 0], [Math.max(...pts.map(p => p[0])) + 5, 0]].map(([x]) => [x, r.line.icpt + r.line.slope * x]), color: r.color, width: r === today ? 2 : 1.2, dash: r === today ? null : [4, 3] });
        return out;
      }),
    });
    draw(cA, {
      x: [0, total], y: [0, 2], xFmt: mmss, yUnit: 'α1', hlines: [[0.75, 'aerobic 0.75'], [0.5, 'anaerobic 0.5']], right: { y: [0, 400], unit: 'W' },
      lines: [{ ...setPlot, axis: 'right' }, ...rides.map(r => ({ pts: clock(r, 'alpha').map((v, i) => [i, v]), color: r.color, width: r === today ? 2.2 : 1.3 }))],
    });

    // ---- the blocks in numbers
    const tb = el('section', 'rpbox'); tb.append(el('h3', null, 'Block by block: heart rate (power) over the last 30 s of each block'));
    const table = el('table', 'rptable'), head = el('tr');
    head.append(el('th', null, 'Block'), el('th', null, 'Seconds'));
    for (const r of rides.slice().reverse()) { const th = el('th', null, r === today ? 'This ride' : r.label); th.style.color = r.color; head.append(th); }
    head.append(el('th', null, 'This ride − average of earlier'));
    table.append(head);
    blocks.forEach((bl, k) => {
      const tr = el('tr'), cell = (r) => { const b = r.blocks[k]; return b && b.hr != null ? `${Math.round(b.hr)} (${b.power ?? '–'} W)${b.settled ? '' : ' *'}` : '–'; };
      tr.append(el('td', null, `${bl.level} W`), el('td', null, `${bl.dur}`));
      for (const r of rides.slice().reverse()) tr.append(el('td', r.blocks[k]?.settled ? null : 'short', cell(r)));
      const tb0 = today.blocks[k], diffs = past.map(p => p.blocks[k]).filter(b => b?.settled && b.hr != null).map(b => b.hr);
      const d = tb0?.settled && tb0.hr != null && diffs.length ? tb0.hr - diffs.reduce((a, b) => a + b, 0) / diffs.length : null;
      tr.append(el('td', null, d == null ? '' : `${sgn(d, 1)} bpm`));
      table.append(tr);
    });
    tb.append(table, el('p', 'rpnote', '* shorter than 90 s: the heart rate had no time to settle, so it is left out of the comparison. The 100 W block after the big drop is heart rate recovery, not a steady state.'));
    body.append(tb);

    // ---- method
    const m = el('section', 'rpbox');
    m.append(el('h3', null, 'How this is made'), el('p', 'rpnote', 'Each ride is laid onto the course by finding the cut points where its power best follows the program, block by block, so a ride that started part-way through, or had a stop, still lines up. Heart rate at a power is read off the ride\'s own straight line through its settled blocks (so 5 W more or less delivered does not count as a difference). α1 is the live value (120 s window, artifacts removed), and its crossings use the same rule as the threshold tiles. The lag fit needs steps of 40 W or more with 2 minutes after them. The heart-rate level is the part that moves from day to day: the same test on 3 and 10 Dec 2026 differed by about 18 bpm at every power while both straps agreed, so a difference in level says something about the day (rest, training in the days before, heat), not about the strap.'));
    body.append(m);
  }

  // a small canvas plot: lines [{ pts: [[x, y]], color, width, dash, fill, dots, axis: 'right', smooth }]
  function draw(canvas, o) {
    const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth || 400, h = canvas.clientHeight || 240;
    canvas.width = w * dpr; canvas.height = h * dpr;
    const g = canvas.getContext('2d'); g.scale(dpr, dpr); g.clearRect(0, 0, w, h);
    const L = 40, R = o.right ? 38 : 10, Tp = 8, B = 36, pw = w - L - R, ph = h - Tp - B;
    const [x0, x1] = o.x, [y0, y1] = o.y, X = x => L + pw * (x - x0) / (x1 - x0), Y = y => Tp + ph * (1 - (y - y0) / (y1 - y0));
    const Yr = y => Tp + ph * (1 - (y - o.right.y[0]) / (o.right.y[1] - o.right.y[0]));
    g.font = '11px system-ui, sans-serif'; g.fillStyle = '#9BA5B4'; g.strokeStyle = '#26313D'; g.lineWidth = 1;
    const ticks = (a, b, n) => { const step = Math.pow(10, Math.floor(Math.log10((b - a) / n))), m = [1, 2, 5, 10].find(k => (b - a) / (k * step) <= n) * step, out = []; for (let v = Math.ceil(a / m) * m; v <= b + 1e-9; v += m) out.push(v); return out; };
    g.textAlign = 'right'; g.textBaseline = 'middle';
    for (const v of ticks(y0, y1, 5)) { g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(L + pw, Y(v)); g.stroke(); g.fillText(String(Math.round(v * 100) / 100), L - 4, Y(v)); }
    if (o.right) { g.textAlign = 'left'; for (const v of ticks(o.right.y[0], o.right.y[1], 4)) g.fillText(String(v), L + pw + 4, Yr(v)); }
    g.textAlign = 'center'; g.textBaseline = 'top';
    const xt = o.xFmt === mmss ? ticks(x0 / 60, x1 / 60, 8).map(v => v * 60) : ticks(x0, x1, 7);
    for (const v of xt) g.fillText(o.xFmt(v), X(v), Tp + ph + 5);
    g.textAlign = 'left'; g.fillStyle = '#9BA5B4'; if (o.yUnit) g.fillText(o.yUnit, 4, 0); if (o.xUnit) { g.textAlign = 'right'; g.fillText(o.xUnit, w - 2, Tp + ph + 19); }
    for (const [v, label] of o.hlines || []) { g.save(); g.setLineDash([5, 4]); g.strokeStyle = '#6a7686'; g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(L + pw, Y(v)); g.stroke(); g.restore(); g.fillStyle = '#6a7686'; g.textAlign = 'left'; g.textBaseline = 'bottom'; g.fillText(label, L + 4, Y(v) - 1); }
    g.save(); g.beginPath(); g.rect(L, Tp, pw, ph); g.clip();
    for (const ln of o.lines) {
      const YY = ln.axis === 'right' ? Yr : Y;
      let pts = ln.pts;
      if (ln.smooth) pts = pts.map((p, i) => { let s = 0, n = 0; for (let k = Math.max(0, i - ln.smooth); k <= Math.min(pts.length - 1, i + ln.smooth); k++) if (pts[k][1] != null) { s += pts[k][1]; n++; } return [p[0], n ? s / n : null]; });
      if (ln.dots) { g.fillStyle = ln.color; for (const [x, y] of pts) if (y != null) { g.beginPath(); g.arc(X(x), YY(y), 3.2, 0, 7); g.fill(); } continue; }
      g.strokeStyle = ln.color; g.lineWidth = ln.width || 1.5; g.setLineDash(ln.dash || []);
      if (ln.fill) {
        g.beginPath(); g.moveTo(X(pts[0][0]), YY(0)); for (const [x, y] of pts) g.lineTo(X(x), YY(y || 0)); g.lineTo(X(pts.at(-1)[0]), YY(0)); g.closePath(); g.fillStyle = ln.color + '30'; g.fill(); g.lineWidth = 1; g.globalAlpha = 0.7; g.stroke(); g.globalAlpha = 1; continue;
      }
      g.beginPath(); let pen = false;
      for (const [x, y] of pts) { if (y == null) { pen = false; continue; } pen ? g.lineTo(X(x), YY(y)) : g.moveTo(X(x), YY(y)); pen = true; }
      g.stroke();
    }
    g.restore();
  }

  window.addEventListener('keydown', e => { if (shown && e.key === 'Escape') { close(); e.preventDefault(); } });
  $('rpClose').onclick = close;
  $('btnReport')?.addEventListener('click', open);
  return { open, close, isOpen };
}

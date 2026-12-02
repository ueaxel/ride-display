// Ride Compare, step 2: stacked lanes (elevation, speed, power, heart rate, cadence, time vs base),
// one coloured line per selected ride, one shared x axis (metres along the base route) and a
// shared crosshair. The page keeps the zoom and the crosshair; this only draws and measures.
import { fit, C } from './draw.js';
import { LANES, sampleAt } from './ridedata.js';

const PAD = { L: 52, R: 12, T: 6, B: 20 };

// nice axis ticks
export function ticks(lo, hi, want = 3) {
  const span = hi - lo || 1, raw = span / want, p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map(m => m * p).find(s => s >= raw) || 10 * p;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

// Which lanes to show: those that have values in at least one ride (gap only with 2+ rides)
export function visibleLanes(rides, hidden = null) {
  return LANES.filter(L => rides.some(r => r.data.has[L.key]) && (L.key !== 'gap' || rides.length > 1) && !(hidden && hidden.has(L.key)));
}

// range of a lane's values inside [x0, x1] over all rides
function range(lane, rides, x0, x1) {
  let lo = Infinity, hi = -Infinity;
  for (const r of rides) {
    const a = r.data.lanes[lane.key], { x, i } = r.data.idx;
    for (let k = 0; k < x.length; k++) {
      if (x[k] < x0) continue;
      if (x[k] > x1) break;
      const v = a[i[k]];
      if (v != null) { if (v < lo) lo = v; if (v > hi) hi = v; }
    }
  }
  if (!(hi >= lo)) return null;
  if (lane.fixed) return lane.fixed;
  if (lane.zero) { const m = Math.max(5, Math.abs(lo), Math.abs(hi)); return [-m, m]; }
  const pad = (hi - lo) * 0.08 || 1;
  return [lane.key === 'speed' || lane.key === 'power' || lane.key === 'cad' ? Math.max(0, lo - pad) : lo - pad, hi + pad];
}

// rides: [{ color, name, data }], view: { x0, x1 } metres, cursor: metres or null
// returns the geometry the page needs for the pointer: { L, R, X(m), mOf(px) }
export function drawLanes(canvas, rides, { x0, x1, cursor = null, stretch = null, hidden = null, yzoom = {} } = {}) {
  const ctx = fit(canvas), lanes = visibleLanes(rides, hidden);
  const geo = { L: PAD.L, R: ctx.w - PAD.R, lanes: [] };
  geo.X = m => geo.L + (geo.R - geo.L) * (m - x0) / (x1 - x0);
  geo.mOf = px => x0 + (px - geo.L) / (geo.R - geo.L) * (x1 - x0);
  if (!lanes.length) { ctx.fillStyle = C.muted; ctx.font = '14px system-ui'; ctx.textAlign = 'center'; ctx.fillText('no data to chart yet', ctx.w / 2, ctx.h / 2); return geo; }
  const laneH = (ctx.h - PAD.T - PAD.B) / lanes.length;
  ctx.lineJoin = 'round';
  lanes.forEach((lane, li) => {
    const top = PAD.T + li * laneH, bot = top + laneH - 4, rg = yzoom[lane.key] || range(lane, rides, x0, x1) || [0, 1];
    const Y = v => bot - (bot - top) * (v - rg[0]) / (rg[1] - rg[0] || 1);
    geo.lanes.push({ key: lane.key, top, bot, Y, rg });
    ctx.fillStyle = 'rgba(255,255,255,.025)'; ctx.fillRect(geo.L, top, geo.R - geo.L, bot - top);
    ctx.font = '11px system-ui'; ctx.lineWidth = 1; ctx.textAlign = 'right';
    const tk = lane.fixed ? [0, 0.5, 1, 1.5].filter(v => v >= rg[0] - 1e-9 && v <= rg[1] + 1e-9) : ticks(rg[0], rg[1], laneH > 70 ? 3 : 2);
    const dec = tk.length > 1 ? Math.max(0, Math.min(2, Math.ceil(-Math.log10(Math.abs(tk[1] - tk[0]) || 1)))) : 0;
    for (const v of tk) {
      ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(geo.L, Y(v)); ctx.lineTo(geo.R, Y(v)); ctx.stroke();
      ctx.fillStyle = C.muted; ctx.fillText(v.toFixed(dec), geo.L - 4, Y(v) + 4);
    }
    ctx.fillStyle = C.muted; ctx.textAlign = 'left'; ctx.fillText(lane.label, geo.L + 4, top + 11);
    if (lane.zero) { ctx.strokeStyle = '#6A7686'; ctx.beginPath(); ctx.moveTo(geo.L, Y(0)); ctx.lineTo(geo.R, Y(0)); ctx.stroke(); }
    for (const [v, col] of lane.marks || []) if (v > rg[0] && v < rg[1]) { ctx.strokeStyle = col; ctx.setLineDash([6, 5]); ctx.beginPath(); ctx.moveTo(geo.L, Y(v)); ctx.lineTo(geo.R, Y(v)); ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = col; ctx.textAlign = 'right'; ctx.fillText(v.toFixed(2), geo.R - 3, Y(v) - 3); }
    ctx.save(); ctx.beginPath(); ctx.rect(geo.L, top - 1, geo.R - geo.L, bot - top + 2); ctx.clip();
    for (const r of rides) {
      const a = r.data.lanes[lane.key], { x, i } = r.data.idx;
      if (!r.data.has[lane.key]) continue;
      ctx.strokeStyle = r.color; ctx.lineWidth = 1.8; ctx.beginPath();
      let pen = false, px = 0;
      for (let k = 0; k < x.length; k++) {
        if (x[k] < x0 - (x1 - x0) * 0.02) continue;
        if (x[k] > x1 + (x1 - x0) * 0.02) break;
        const v = a[i[k]];
        if (v == null || (pen && x[k] - px > 150)) { pen = false; if (v == null) continue; }      // gap: pause or detour
        if (pen) ctx.lineTo(geo.X(x[k]), Y(v)); else { ctx.moveTo(geo.X(x[k]), Y(v)); pen = true; }
        px = x[k];
      }
      ctx.stroke();
    }
    ctx.restore();
  });
  // the marked stretch: shaded across all lanes
  if (stretch) {
    const a = Math.max(geo.L, geo.X(stretch.a)), b = Math.min(geo.R, geo.X(stretch.b));
    if (b > a) {
      ctx.fillStyle = 'rgba(85,214,194,.13)'; ctx.fillRect(a, PAD.T, b - a, ctx.h - PAD.T - PAD.B);
      ctx.strokeStyle = 'rgba(85,214,194,.8)'; ctx.lineWidth = 1;
      for (const px of [geo.X(stretch.a), geo.X(stretch.b)]) if (px >= geo.L && px <= geo.R) { ctx.beginPath(); ctx.moveTo(px, PAD.T); ctx.lineTo(px, ctx.h - PAD.B); ctx.stroke(); }
    }
  }
  // x axis: km along the base route
  const span = x1 - x0, ax = PAD.T + lanes.length * laneH;
  ctx.fillStyle = C.muted; ctx.font = '11px system-ui'; ctx.textAlign = 'center';
  for (const v of ticks(x0 / 1000, x1 / 1000, 6)) { const px = geo.X(v * 1000); if (px >= geo.L && px <= geo.R) ctx.fillText(`${v} km`, px, ax + 11); }
  // shared crosshair with every ride's value
  if (cursor != null && cursor >= x0 && cursor <= x1) {
    const cx = geo.X(cursor);
    ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(cx, PAD.T); ctx.lineTo(cx, ax - 4); ctx.stroke();
    geo.lanes.forEach(g => {
      const parts = [];
      for (const r of rides) {
        const k = sampleAt(r.data.idx, cursor), v = k >= 0 ? r.data.lanes[g.key][k] : null;
        if (v == null) continue;
        ctx.fillStyle = r.color; ctx.beginPath(); ctx.arc(cx, g.Y(v), 3.5, 0, 7); ctx.fill();
        parts.push({ color: r.color, text: g.key === 'gap' ? `${v > 0 ? '+' : ''}${v.toFixed(0)}` : g.key === 'alpha' ? v.toFixed(2) : g.key === 'alt' || g.key === 'speed' ? v.toFixed(1) : String(Math.round(v)) });
      }
      // values in a small box beside the line, on the side with room
      ctx.font = 'bold 11px system-ui';
      const w = parts.reduce((s, p) => s + ctx.measureText(p.text).width + 8, 4), onRight = cx + w + 10 < geo.R;
      let tx = onRight ? cx + 6 : cx - 6 - w;
      if (parts.length) { ctx.fillStyle = 'rgba(11,15,20,.85)'; ctx.fillRect(tx, g.top + 2, w, 15); }
      tx += 4; ctx.textAlign = 'left';
      for (const p of parts) { ctx.fillStyle = p.color; ctx.fillText(p.text, tx, g.top + 14); tx += ctx.measureText(p.text).width + 8; }
    });
  }
  return geo;
}

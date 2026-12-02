// Ride Compare, step 1: library + map. All rides as thin grey lines; the rides
// inside the map window listed top left (yymmdd_hhmm); click a line or a row to select.
import { loadSeries, makeRoute, prepareRide, sampleAt } from '../js/ridedata.js';
import { drawLanes } from '../js/ridecharts.js';
import { stamp, projection, prepare, ridesInWindow, ridesAt, allBox, scan, findFits, fitsFromFileList, cachedRides, saveMisc, loadMisc } from '../js/ridelib.js';

const $ = id => document.getElementById(id);
const cv = $('map'), ctx = cv.getContext('2d');
const COLORS = ['#55D6C2', '#FFD866', '#D86CFF', '#FF8A4C', '#6CA8FF', '#7BE06B', '#FF6B9A', '#C0C8D2'];
let rides = [], proj = null, dir = null;
const files = new Map();                           // path -> () => Promise<File>, for the rides of this visit
const view = { cx: 0, cy: 0, mpp: 10 };           // centre (m) and metres per CSS pixel
const selected = new Map();                        // ride key -> colour
let hot = null;                                    // key of the ride under the pointer in the list
let W = 0, H = 0, dpr = 1;

const clampMpp = m => Math.min(300, Math.max(0.5, m));
let baseKey = null, xMode = 'route', avg = 15;
let cursorM = null, zoom = null;                    // crosshair (m along the base) and visible [x0, x1]
const loaded = new Map();                           // key -> samples of a ride (lanes are rebuilt when base/average change)
const failed = new Map();                           // key -> message
function chartRides() { return [...selected].map(([k, color]) => { const r = rides.find(x => x.key === k); return r?.data ? { ...r, color } : null; }).filter(Boolean); }
const sampleAtRide = (r, m) => sampleAt(r.data.idx, m);
const status = t => { $('status').textContent = t; };

// ------------------------------------------------------------ view
function resize() {
  dpr = window.devicePixelRatio || 1; W = innerWidth; H = innerHeight;
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  draw(); updateList();
}
const toScreen = (x, y) => [W / 2 + (x - view.cx) / view.mpp, H / 2 - (y - view.cy) / view.mpp];
const toWorld = (sx, sy) => [view.cx + (sx - W / 2) * view.mpp, view.cy - (sy - H / 2) * view.mpp];
const windowBox = () => { const [x0, y1] = toWorld(0, 0), [x1, y0] = toWorld(W, H); return [x0, y0, x1, y1]; };

function fitAll() {
  const b = allBox(rides);
  if (!b || !(W > 0 && H > 0)) return;
  view.cx = (b[0] + b[2]) / 2; view.cy = (b[1] + b[3]) / 2;
  view.mpp = clampMpp(Math.max((b[2] - b[0]) / (W * 0.8), (b[3] - b[1]) / (H * 0.8), 2));
  draw(); updateList();
}

// ------------------------------------------------------------ background map (OpenStreetMap tiles, darkened)
const tiles = new Map();                             // 'z/x/y' -> Image (kept: the newest 400)
let mapOn = localStorage.getItem('rc-map') !== 'off';
const tileImg = (z, x, y) => {
  const k = `${z}/${x}/${y}`;
  let im = tiles.get(k);
  if (im) { tiles.delete(k); tiles.set(k, im); return im; }          // newest last
  im = new Image(); im.onload = () => { im.ok = true; draw(); }; im.onerror = () => { im.bad = true; };
  im.src = `https://tile.openstreetmap.org/${k}.png`;
  tiles.set(k, im);
  if (tiles.size > 400) tiles.delete(tiles.keys().next().value);
  return im;
};
const tx = (lon, z) => (lon + 180) / 360 * 2 ** z;
const ty = (lat, z) => (1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z;
const tlon = (x, z) => x / 2 ** z * 360 - 180;
const tlat = (y, z) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) * 180 / Math.PI;
function drawTiles() {
  if (!mapOn || !proj) return;
  const [x0, y0, x1, y1] = windowBox(), [latS, lonW] = proj.ll(x0, y0), [latN, lonE] = proj.ll(x1, y1);
  const z = Math.max(2, Math.min(17, Math.round(Math.log2(156543.03 * Math.cos((latS + latN) / 2 * Math.PI / 180) / view.mpp))));
  const a = Math.floor(tx(lonW, z)), b = Math.floor(tx(lonE, z)), c = Math.floor(ty(latN, z)), d = Math.floor(ty(latS, z));
  if ((b - a + 1) * (d - c + 1) > 80) return;                           // far too many: zoomed out beyond the library
  const n = 2 ** z;
  ctx.filter = 'invert(1) hue-rotate(180deg) brightness(.8) contrast(.9)';   // the light map in dark colours
  for (let y = c; y <= d; y++) for (let x = a; x <= b; x++) {
    if (y < 0 || y >= n) continue;
    const im = tileImg(z, ((x % n) + n) % n, y);
    if (!im.ok) continue;
    const [sx0, sy0] = toScreen(...proj.xy(tlat(y, z), tlon(x, z))), [sx1, sy1] = toScreen(...proj.xy(tlat(y + 1, z), tlon(x + 1, z)));
    ctx.drawImage(im, sx0 - 0.5, sy0 - 0.5, sx1 - sx0 + 1, sy1 - sy0 + 1);
  }
  ctx.filter = 'none';
}

// ------------------------------------------------------------ drawing
function draw() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#0E141B'; ctx.fillRect(0, 0, W, H);
  if (mapOn && proj) drawTiles(); else grid();
  const win = windowBox();
  const line = (r, color, width, alpha) => {
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.globalAlpha = alpha; ctx.beginPath();
    let pen = false;
    for (const [x, y] of r.xy) { const [sx, sy] = toScreen(x, y); if (pen) ctx.lineTo(sx, sy); else { ctx.moveTo(sx, sy); pen = true; } }
    ctx.stroke();
  };
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  for (const r of rides) {
    if (selected.has(r.key) || r.key === hot) continue;
    if (!r.box || r.box[0] > win[2] || r.box[2] < win[0] || r.box[1] > win[3] || r.box[3] < win[1]) continue;
    line(r, mapOn ? '#E6ECF5' : '#8C97A6', mapOn ? 2 : 1.4, mapOn ? 0.8 : 0.38);
  }
  for (const r of rides) if (selected.has(r.key)) line(r, selected.get(r.key), 3, 1);
  if (cursorM != null) for (const r of chartRides()) {
    const k = sampleAtRide(r, cursorM);
    if (k < 0 || r.data.series.lat[k] == null) continue;
    const [sx, sy] = toScreen(...proj.xy(r.data.series.lat[k], r.data.series.lon[k]));
    ctx.globalAlpha = 1; ctx.fillStyle = r.color; ctx.strokeStyle = '#000'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(sx, sy, 6, 0, 7); ctx.stroke(); ctx.fill();
  }
  const h = rides.find(r => r.key === hot);
  if (h) line(h, '#FFFFFF', 3.5, 1);
  ctx.globalAlpha = 1;
  // scale bar
  const nice = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000];
  const m = nice.find(n => n / view.mpp >= 70) || nice[nice.length - 1];
  $('scale').textContent = `${m >= 1000 ? m / 1000 + ' km' : m + ' m'}`;
}
function grid() {
  if (!(view.mpp > 0) || !Number.isFinite(view.cx + view.cy)) return;      // faint lines every nice distance so a map without streets still shows scale
  const step = [100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000].find(n => n / view.mpp >= 90) || 100000;
  const [x0, y0, x1, y1] = windowBox();
  ctx.strokeStyle = '#18212B'; ctx.lineWidth = 1; ctx.beginPath();
  for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) { const [sx] = toScreen(x, 0); ctx.moveTo(Math.round(sx) + .5, 0); ctx.lineTo(Math.round(sx) + .5, H); }
  for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) { const [, sy] = toScreen(0, y); ctx.moveTo(0, Math.round(sy) + .5); ctx.lineTo(W, Math.round(sy) + .5); }
  ctx.stroke();
}

// ------------------------------------------------------------ the list (top left)
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function rowHtml(r) {
  const col = selected.get(r.key);
  return `<div class="row${col ? ' sel' : ''}${r.key === hot ? ' hot' : ''}" data-k="${esc(r.key)}">
    <span class="dot" style="${col ? `background:${col}` : ''}"></span><span class="when">${stamp(r.start, r.tz)}</span>
    <span class="nm" title="${esc(r.path)}">${esc(r.name)}</span><span class="tag">${r.indoor ? 'indoor' : ''}</span><span class="km">${r.km.toFixed(1)} km</span></div>`;
}
let listed = [];
function updateList() {
  listed = ridesInWindow(rides, windowBox());
  $('listHead').textContent = rides.length ? `${listed.length} of ${rides.length} rides in this map window` : 'Rides in this map window';
  $('rows').innerHTML = listed.map(rowHtml).join('') || (rides.length ? '<div class="row"><span class="nm">none: move or zoom the map</span></div>' : '');
}
function toggle(r) {
  if (selected.has(r.key)) selected.delete(r.key);
  else { const used = new Set(selected.values()); selected.set(r.key, COLORS.find(c => !used.has(c)) || COLORS[selected.size % COLORS.length]); }
  draw(); updateList(); renderPick(); refreshCharts();
}
const byKey = k => rides.find(r => r.key === k);
$('rows').addEventListener('click', e => { const el = e.target.closest('.row'); if (el?.dataset.k) toggle(byKey(el.dataset.k)); });
$('rows').addEventListener('pointerover', e => { const el = e.target.closest('.row'); const k = el?.dataset.k || null; if (k !== hot) { hot = k; draw(); el?.classList.add('hot'); } });
$('rows').addEventListener('pointerleave', () => { if (hot) { hot = null; draw(); updateList(); } });

// ------------------------------------------------------------ pointer: drag, pinch, wheel, click
const ptrs = new Map();
let downAt = null, pinch = null;
cv.addEventListener('pointerdown', e => {
  cv.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, [e.clientX, e.clientY]);
  downAt = ptrs.size === 1 ? { x: e.clientX, y: e.clientY, moved: false } : null;
  if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), mpp: view.mpp }; }
  cv.classList.add('drag');
});
cv.addEventListener('pointermove', e => {
  if (!ptrs.has(e.pointerId)) return;
  const prev = ptrs.get(e.pointerId); ptrs.set(e.pointerId, [e.clientX, e.clientY]);
  if (ptrs.size === 1) {
    view.cx -= (e.clientX - prev[0]) * view.mpp; view.cy += (e.clientY - prev[1]) * view.mpp;
    if (downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 5) downAt.moved = true;
  } else if (ptrs.size === 2 && pinch) {
    const [a, b] = [...ptrs.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    const [mx, my] = toWorld((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    view.mpp = clampMpp(pinch.mpp * pinch.d / d);
    const [nx, ny] = toWorld((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    view.cx += mx - nx; view.cy += my - ny;
  }
  draw(); updateListSoon();
});
const up = e => {
  const was = ptrs.has(e.pointerId); ptrs.delete(e.pointerId);
  if (ptrs.size < 2) pinch = null;
  if (ptrs.size === 0) cv.classList.remove('drag');
  if (was && downAt && !downAt.moved && e.type === 'pointerup') clickMap(e.clientX, e.clientY);
  if (ptrs.size === 0) downAt = null;
  updateList();
};
cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
cv.addEventListener('wheel', e => {
  e.preventDefault();
  const [mx, my] = toWorld(e.clientX, e.clientY);
  view.mpp = clampMpp(view.mpp * Math.exp(e.deltaY * 0.0015));
  const [nx, ny] = toWorld(e.clientX, e.clientY);
  view.cx += mx - nx; view.cy += my - ny;
  draw(); updateListSoon();
}, { passive: false });

let listTimer = null;
const updateListSoon = () => { clearTimeout(listTimer); listTimer = setTimeout(updateList, 80); };

function clickMap(sx, sy) {
  const [x, y] = toWorld(sx, sy);
  const hits = ridesAt(rides, x, y, 10 * view.mpp);
  if (!hits.length) return;
  if (hits.length === 1) return toggle(hits[0].ride);
  // several rides share this road: a list to pick from; it stays open (so several can be ticked) until Close
  pickKeys = hits.slice(0, 12).map(h => h.ride.key);
  const p = $('pick');
  p.style.left = Math.max(10, Math.min(sx, W - 270)) + 'px'; p.style.top = Math.max(10, Math.min(sy, H - 60 - Math.min(hits.length, 12) * 30)) + 'px';
  renderPick();
}
let pickKeys = null;
function renderPick() {
  const p = $('pick');
  if (!pickKeys) { p.style.display = 'none'; return; }
  p.innerHTML = `<div id="pickHead"><span>${pickKeys.length} rides here</span><button id="pickClose" title="Close (Esc)">Close</button></div>` + pickKeys.map(k => rowHtml(byKey(k))).join('');
  p.style.display = 'block';
}
const hidePick = () => { pickKeys = null; renderPick(); };
// drag the pick list by its header
{
  const p = $('pick'); let d = null;
  p.addEventListener('pointerdown', e => {
    const h = e.target.closest('#pickHead'); if (!h || e.target.closest('button')) return;
    d = { x: e.clientX - p.offsetLeft, y: e.clientY - p.offsetTop }; p.setPointerCapture(e.pointerId); e.preventDefault();
  });
  p.addEventListener('pointermove', e => {
    if (!d) return;
    p.style.left = Math.max(0, Math.min(W - 60, e.clientX - d.x)) + 'px'; p.style.top = Math.max(0, Math.min(H - 40, e.clientY - d.y)) + 'px';
  });
  const end = () => { d = null; };
  p.addEventListener('pointerup', end); p.addEventListener('pointercancel', end);
}
addEventListener('keydown', e => { if (e.key === 'Escape') hidePick(); });
$('pick').addEventListener('click', e => {
  if (e.target.closest('#pickClose')) return hidePick();
  const el = e.target.closest('.row'); if (el?.dataset.k) toggle(byKey(el.dataset.k));     // stays open: tick several
});

// ------------------------------------------------------------ library
function setRides(list) {
  rides = list;
  const all = rides.filter(r => r.track?.length);
  if (all.length) {
    const lat0 = all.reduce((s, r) => s + r.track[0][0], 0) / all.length, lon0 = all.reduce((s, r) => s + r.track[0][1], 0) / all.length;
    proj = projection(lat0, lon0);
  }
  rides = prepare(all, proj || projection(0, 0));
  $('empty').style.display = rides.length ? 'none' : 'block';
  fitAll();
}
async function load(entries) {
  files.clear(); for (const e of entries) files.set(e.path, e.file);
  status('Reading rides…');
  const list = await scan(entries, (i, n) => status(`Reading ${i} of ${n}…`));
  setRides(list);
  status(`${rides.length} rides with a route${list.length > rides.length ? ` · ${list.length - rides.length} without GPS (not shown)` : ''}`);
}
async function choose() {
  try {
    if (window.showDirectoryPicker) {
      dir = await window.showDirectoryPicker({ id: 'ride-compare', mode: 'read' });
      await saveMisc('folder', dir);
      await load(await findFits(dir));
    } else $('fileInput').click();
  } catch (e) { if (e.name !== 'AbortError') status(`Could not read the folder: ${e.message}`); }
}
$('btnFolder').onclick = $('btnFolder2').onclick = choose;
$('btnFit').onclick = fitAll;
$('btnMap').onclick = () => { mapOn = !mapOn; localStorage.setItem('rc-map', mapOn ? 'on' : 'off'); $('btnMap').textContent = mapOn ? 'Map: on' : 'Map: off'; draw(); };
$('btnMap').textContent = mapOn ? 'Map: on' : 'Map: off';
$('fileInput').onchange = async e => { await load(fitsFromFileList(e.target.files)); };

// first: what was kept from last time (no permission needed), then refresh from the folder if Chrome lets us
(async () => {
  resize();
  const cached = await cachedRides();
  if (cached.length) { setRides(cached.sort((a, b) => b.start - a.start)); status(`${rides.length} rides (kept from last visit)`); }
  else $('empty').style.display = 'block';
  const h = await loadMisc('folder');
  if (h?.queryPermission && await h.queryPermission({ mode: 'read' }) === 'granted') { dir = h; await load(await findFits(h)); }
  else if (h) { $('btnFolder').textContent = `Refresh “${h.name}”`; $('btnFolder').onclick = async () => { try { if (await h.requestPermission({ mode: 'read' }) === 'granted') { dir = h; await load(await findFits(h)); } else choose(); } catch (e) { choose(); } }; }
})();
addEventListener('resize', resize);
window.__rideCompare = { refreshCharts, loaded, files, get rides() { return rides; }, view, selected, setRides, fitAll, updateList, draw };


// ------------------------------------------------------------ step 2: stacked charts of the selected rides
const note = t => { const n = $('chNote'); n.textContent = t || ''; n.style.display = t ? 'block' : 'none'; };

async function getSeries(r) {
  if (loaded.has(r.key)) return loaded.get(r.key);
  const get = files.get(r.path);
  if (!get) throw new Error('allow the folder to load this ride');
  const s = loadSeries(await (await get()).arrayBuffer());
  loaded.set(r.key, s);
  return s;
}
async function refreshCharts() {
  const keys = [...selected.keys()];
  document.body.classList.toggle('charts', keys.length > 0);
  $('charts').classList.toggle('on', keys.length > 0);
  if (!keys.length) { for (const r of rides) delete r.data; cursorM = null; zoom = null; draw(); return; }
  if (!keys.includes(baseKey)) { baseKey = keys[0]; zoom = null; }
  const sel = new Set(keys);
  for (const r of rides) if (!sel.has(r.key)) delete r.data;
  // fill the base chooser
  const bs = $('chBase'); bs.innerHTML = keys.map(k => { const r = byKey(k); return `<option value="${esc(k)}">${stamp(r.start, r.tz)} ${esc(r.name)}</option>`; }).join(''); bs.value = baseKey;
  // load the samples of what is selected
  const msgs = [];
  await Promise.all(keys.map(async k => { try { await getSeries(byKey(k)); failed.delete(k); } catch (e) { failed.set(k, e.message); } }));
  for (const k of keys) if (failed.has(k)) msgs.push(`${byKey(k).name}: ${failed.get(k)}`);
  const base = loaded.get(baseKey);
  if (!base) { note(msgs.join(' · ') || 'The base ride could not be read.'); drawChart(); return; }
  const route = xMode === 'route' && base.lat.some(v => v != null) ? makeRoute(base, proj) : null;
  const own = xMode === 'own' || !route;
  if (xMode === 'route' && !route) msgs.push('the base ride has no positions: using own distance');
  for (const k of keys) {
    const s = loaded.get(k); if (!s) continue;
    const r = byKey(k);
    r.data = prepareRide(s, base, route, proj, { win: avg, isBase: k === baseKey, own });
    if (k !== baseKey && !own && r.data.matchedKm < 0.1) msgs.push(`${r.name}: not on the base ride's road`);
  }
  note(msgs.join(' · '));
  drawChart(); draw();
}
function xRange() {
  const base = byKey(baseKey)?.data; if (!base) return [0, 1];
  const full = [0, Math.max(...base.xs.filter(v => v != null), 100)];
  const all = chartRides(); let hi = full[1];
  if (xMode === 'own') for (const r of all) hi = Math.max(hi, ...r.data.xs.filter(v => v != null));
  return zoom || [0, hi];
}
let geo = null;
function drawChart() {
  const rs = chartRides(); if (!rs.length) return;
  const [x0, x1] = xRange();
  geo = drawLanes($('chart'), rs, { x0, x1, cursor: cursorM });
  $('chLeg').innerHTML = rs.map(r => `<span><i style="background:${r.color}"></i>${stamp(r.start, r.tz)}${r.key === baseKey ? ' (base)' : ''}</span>`).join('');
}
$('chBase').onchange = e => { baseKey = e.target.value; zoom = null; refreshCharts(); };
$('chX').onchange = e => { xMode = e.target.value; zoom = null; refreshCharts(); };
$('chSm').onchange = e => { avg = +e.target.value; refreshCharts(); };
$('chReset').onclick = () => { zoom = null; drawChart(); };
// crosshair, wheel zoom, drag to move along
{
  const c = $('chart'); let drag = null;
  const m = e => geo ? geo.mOf(e.clientX - c.getBoundingClientRect().left) : null;
  c.addEventListener('pointermove', e => {
    if (!geo) return;
    if (drag) { const [x0, x1] = xRange(), d = (drag.px - e.clientX) / (geo.R - geo.L) * (x1 - x0); zoom = [drag.x0 + d, drag.x1 + d]; }
    cursorM = m(e); drawChart(); draw();
  });
  c.addEventListener('pointerdown', e => { c.setPointerCapture(e.pointerId); const [x0, x1] = xRange(); drag = { px: e.clientX, x0, x1 }; });
  c.addEventListener('pointerup', () => { drag = null; });
  c.addEventListener('pointerleave', () => { if (!drag) { cursorM = null; drawChart(); draw(); } });
  c.addEventListener('wheel', e => {
    if (!geo) return; e.preventDefault();
    const [x0, x1] = xRange(), at = m(e), f = Math.exp(e.deltaY * 0.0015);
    zoom = [at - (at - x0) * f, at + (x1 - at) * f];
    if (zoom[1] - zoom[0] < 100) zoom = [at - 50, at + 50];
    drawChart();
  }, { passive: false });
  c.addEventListener('dblclick', () => { zoom = null; drawChart(); });
}
addEventListener('resize', () => drawChart());

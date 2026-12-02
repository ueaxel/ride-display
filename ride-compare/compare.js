// Ride Compare, step 1: library + map. All rides as thin grey lines; the rides
// inside the map window listed top left (yymmdd_hhmm); click a line or a row to select.
import { loadSeries, loadSeriesGpx, makeRoute, prepareRide, sampleAt, snapToRoute, stretchStats, hrPowerPoints, LANES } from '../js/ridedata.js';
import { drawLanes, visibleLanes } from '../js/ridecharts.js';
import { poincare, alphaVsPower, crossing } from '../js/ridedata.js';
import { stamp, projection, prepare, ridesInWindow, ridesAt, allBox, scan, findFits, fitsFromFileList, readFitBuffer, dedupeRides, onlyRides, cachedRides, saveMisc, loadMisc } from '../js/ridelib.js';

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
let stretch = null, markMode = false, baseRoute = null, mapMark = false;       // the marked stretch {a, b} (m along the x axis)
const hiddenLanes = new Set(JSON.parse(localStorage.getItem('rc-hidden') || '["rr","rmssd"]'));     // beat interval and RMSSD lanes start hidden (Lanes menu)
const yzoom = {};                                   // lane key -> [lo, hi] chosen by the user (else automatic)
const loaded = new Map();                           // key -> samples of a ride (lanes are rebuilt when base/average change)
const failed = new Map();                           // key -> message
let follow = localStorage.getItem('rc-follow') !== 'off';       // the map follows the chart's crosshair
// move the map so the crosshair's position on the base ride sits in the middle of the visible map (above the chart panel)
function followCursor() {
  if (!follow || cursorM == null || !proj) return;
  const base = rides.find(r => r.key === baseKey)?.data || chartRides()[0]?.data;
  if (!base) return;
  const k = sampleAt(base.idx, cursorM);
  if (k < 0 || base.series.lat[k] == null) return;
  const [x, y] = proj.xy(base.series.lat[k], base.series.lon[k]);
  const panel = $('charts').classList.contains('on') ? $('charts').offsetHeight + 10 : 0, visY = (H - panel) / 2;
  view.cx = x;                                                   // screen x = W / 2
  view.cy = y - (H / 2 - visY) * view.mpp;                       // screen y = middle of the part above the charts
}
function chartRides() { return [...selected].map(([k, color]) => { const r = rides.find(x => x.key === k); return r?.data ? { ...r, color } : null; }).filter(Boolean); }
const sampleAtRide = (r, m) => sampleAt(r.data.idx, m);
const capture = (el, id) => { try { el.setPointerCapture(id); } catch (e) { /* no such pointer */ } };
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

// ------------------------------------------------------------ background map: a quiet base, optional layers on top
// Raster tiles can't be switched feature by feature, so the menu offers calm base styles and a few overlays instead.
const esri = path => (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/${path}/MapServer/tile/${z}/${y}/${x}`;
const STYLES = {
  none:   { label: 'No map (grid only)', line: '#8C97A6', lw: 1.4, la: 0.45 },
  dark:   { label: 'Dark, minimal', url: esri('Canvas/World_Dark_Gray_Base'), maxZ: 16, line: '#E6ECF5', lw: 2, la: 0.85, labels: esri('Canvas/World_Dark_Gray_Reference'), credit: 'Esri, HERE, Garmin, © OpenStreetMap contributors' },
  light:  { label: 'Light, minimal', url: esri('Canvas/World_Light_Gray_Base'), maxZ: 16, line: '#D6336C', lw: 2, la: 0.8, labels: esri('Canvas/World_Light_Gray_Reference'), credit: 'Esri, HERE, Garmin, © OpenStreetMap contributors' },
  streets:{ label: 'Streets, detailed (OpenStreetMap, dark)', url: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`, maxZ: 19, filter: 'invert(1) hue-rotate(180deg) brightness(.8) contrast(.9)', line: '#E6ECF5', lw: 2, la: 0.85, credit: '© OpenStreetMap contributors' },
  topo:   { label: 'Topographic (contours, relief)', url: esri('World_Topo_Map'), maxZ: 19, line: '#D6336C', lw: 2.2, la: 0.85, credit: 'Esri, HERE, Garmin, USGS, © OpenStreetMap contributors' },
  sat:    { label: 'Satellite', url: esri('World_Imagery'), maxZ: 19, line: '#FFE066', lw: 2, la: 0.9, credit: 'Esri, Maxar, Earthstar Geographics' },
};
const HILL = { url: esri('Elevation/World_Hillshade'), maxZ: 15, credit: 'Esri' };
const mapCfg = Object.assign({ style: 'dark', labels: false, hill: false }, JSON.parse(localStorage.getItem('rc-map2') || '{}'));
if (!STYLES[mapCfg.style]) mapCfg.style = 'dark';
const mapOn = () => mapCfg.style !== 'none';
let refreshMapMenu = () => {};                      // set by the menu below: redraw its choices after the address changed the settings
const tiles = new Map();                             // url -> Image (kept: the newest 500)
const tileImg = url => {
  let im = tiles.get(url);
  if (im) { tiles.delete(url); tiles.set(url, im); return im; }          // newest last
  im = new Image(); im.onload = () => { im.ok = true; draw(); }; im.onerror = () => { im.bad = true; };
  im.src = url;
  tiles.set(url, im);
  if (tiles.size > 500) tiles.delete(tiles.keys().next().value);
  return im;
};
const tx = (lon, z) => (lon + 180) / 360 * 2 ** z;
const ty = (lat, z) => (1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z;
const tlon = (x, z) => x / 2 ** z * 360 - 180;
const tlat = (y, z) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) * 180 / Math.PI;
// one tile layer over the window; `op` = how to blend it
function drawLayer(layer, zWanted, bounds, { alpha = 1, mode = 'source-over' } = {}) {
  const z = Math.min(zWanted, layer.maxZ), [latS, lonW, latN, lonE] = bounds;
  const a = Math.floor(tx(lonW, z)), b = Math.floor(tx(lonE, z)), c = Math.floor(ty(latN, z)), d = Math.floor(ty(latS, z));
  if ((b - a + 1) * (d - c + 1) > 80) return;                           // far too many: zoomed out beyond the library
  const n = 2 ** z;
  ctx.filter = layer.filter || 'none'; ctx.globalAlpha = alpha; ctx.globalCompositeOperation = mode;
  for (let y = c; y <= d; y++) for (let x = a; x <= b; x++) {
    if (y < 0 || y >= n) continue;
    const im = tileImg(layer.url(z, ((x % n) + n) % n, y));
    if (!im.ok) continue;
    const [sx0, sy0] = toScreen(...proj.xy(tlat(y, z), tlon(x, z))), [sx1, sy1] = toScreen(...proj.xy(tlat(y + 1, z), tlon(x + 1, z)));
    const X0 = Math.round(sx0), Y0 = Math.round(sy0);       // neighbouring tiles share whole-pixel edges: no seams, no double blending
    ctx.drawImage(im, X0, Y0, Math.round(sx1) - X0, Math.round(sy1) - Y0);
  }
  ctx.filter = 'none'; ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
}
function drawTiles() {
  if (!mapOn() || !proj) return;
  const st = STYLES[mapCfg.style], [x0, y0, x1, y1] = windowBox(), [latS, lonW] = proj.ll(x0, y0), [latN, lonE] = proj.ll(x1, y1);
  const z = Math.max(2, Math.min(19, Math.round(Math.log2(156543.03 * Math.cos((latS + latN) / 2 * Math.PI / 180) / view.mpp))));
  const bounds = [latS, lonW, latN, lonE];
  drawLayer(st, z, bounds);
  if (mapCfg.hill) drawLayer(HILL, z, bounds, { alpha: mapCfg.style === 'sat' || mapCfg.style === 'topo' ? 0.35 : 0.5, mode: mapCfg.style === 'dark' || mapCfg.style === 'streets' ? 'overlay' : 'multiply' });
  if (mapCfg.labels && st.labels) drawLayer({ url: st.labels, maxZ: 16 }, z, bounds);
}
function showMapCredit() {
  const st = STYLES[mapCfg.style], parts = [st.credit, mapCfg.hill && mapOn() ? HILL.credit + ' (hillshade)' : null].filter(Boolean);
  $('credit').textContent = parts.join(' · '); $('credit').style.display = parts.length ? '' : 'none';
}
// the menu
{
  const box = $('mapBox');
  const html = () => Object.entries(STYLES).map(([k, v]) => `<label><input type="radio" name="mapstyle" value="${k}" ${mapCfg.style === k ? 'checked' : ''}> ${v.label}</label>`).join('')
    + '<hr>'
    + `<label class="${STYLES[mapCfg.style].labels ? '' : 'dis'}"><input type="checkbox" id="mapLabels" ${mapCfg.labels ? 'checked' : ''} ${STYLES[mapCfg.style].labels ? '' : 'disabled'}> Street and place names (minimal styles)</label>`
    + `<label class="${mapOn() ? '' : 'dis'}"><input type="checkbox" id="mapHill" ${mapCfg.hill ? 'checked' : ''} ${mapOn() ? '' : 'disabled'}> Elevation shading (relief)</label>`
    + '<p>Detailed streets with house numbers: pick “Streets, detailed” and zoom in.</p>';
  const apply = () => { localStorage.setItem('rc-map2', JSON.stringify(mapCfg)); box.innerHTML = html(); showMapCredit(); draw(); };
  box.onchange = e => {
    if (e.target.name === 'mapstyle') mapCfg.style = e.target.value;
    else if (e.target.id === 'mapLabels') mapCfg.labels = e.target.checked;
    else if (e.target.id === 'mapHill') mapCfg.hill = e.target.checked;
    apply();
  };
  refreshMapMenu = () => { box.innerHTML = html(); showMapCredit(); draw(); };
  box.innerHTML = html(); showMapCredit();
  addEventListener('pointerdown', e => { const d = $('mapMenu'); if (d.open && !d.contains(e.target)) d.open = false; });
}

// ------------------------------------------------------------ drawing
function draw() {
  saveState();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#0E141B'; ctx.fillRect(0, 0, W, H);
  if (mapOn() && proj) drawTiles(); else grid();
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
    const st = STYLES[mapCfg.style]; line(r, st.line, st.lw, st.la);
  }
  for (const r of rides) if (selected.has(r.key)) { line(r, '#000', 6, 0.45); line(r, selected.get(r.key), 3.2, 1); }     // dark casing so colours read on any map
  if (stretch && stretch.b > stretch.a) for (const r of chartRides()) {      // the marked stretch, thick, on every ride
    const { x, i } = r.data.idx; ctx.strokeStyle = r.color; ctx.lineWidth = 7; ctx.globalAlpha = 0.6; ctx.beginPath(); let pen = false;
    for (let m = 0; m < x.length; m++) {
      if (x[m] < stretch.a) continue; if (x[m] > stretch.b) break;
      const k = i[m]; if (r.data.series.lat[k] == null) continue;
      const [sx, sy] = toScreen(...proj.xy(r.data.series.lat[k], r.data.series.lon[k])); if (pen) ctx.lineTo(sx, sy); else { ctx.moveTo(sx, sy); pen = true; }
    }
    ctx.stroke(); ctx.globalAlpha = 1;
  }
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
    <span class="nm" title="${esc(r.path)}${r.alsoIn ? esc(`\nalso in: ${r.alsoIn.join(', ')}`) : ''}">${esc(r.name)}</span><span class="tag">${r.indoor ? 'indoor' : ''}</span><span class="km">${r.km.toFixed(1)} km</span></div>`;
}
let listed = [];
function updateList() {
  listed = ridesInWindow(rides, windowBox());
  $('listHead').textContent = rides.length ? `${listed.length} of ${rides.length} rides in this map window` : 'Rides in this map window';
  $('rows').innerHTML = listed.map(rowHtml).join('') || (rides.length ? '<div class="row"><span class="nm">none: move or zoom the map</span></div>' : '');
}
const nextColor = () => { const used = new Set(selected.values()); return COLORS.find(c => !used.has(c)) || COLORS[selected.size % COLORS.length]; };
function setMany(list, on) {                         // tick or untick several rides at once (one redraw, one chart load)
  for (const r of list) { if (on) { if (!selected.has(r.key)) selected.set(r.key, nextColor()); } else selected.delete(r.key); }
  draw(); updateList(); renderPick(); refreshCharts();
}
function toggle(r) { setMany([r], !selected.has(r.key)); }
const byKey = k => rides.find(r => r.key === k);
$('rows').addEventListener('click', e => { const el = e.target.closest('.row'); if (el?.dataset.k) toggle(byKey(el.dataset.k)); });
$('rows').addEventListener('pointerover', e => { const el = e.target.closest('.row'); const k = el?.dataset.k || null; if (k !== hot) { hot = k; draw(); el?.classList.add('hot'); } });
$('rows').addEventListener('pointerleave', () => { if (hot) { hot = null; draw(); updateList(); } });

// ------------------------------------------------------------ pointer: drag, pinch, wheel, click
const ptrs = new Map();
let downAt = null, pinch = null;
const mapSnap = (sx, sy) => { const [x, y] = toWorld(sx, sy), n = baseRoute && snapToRoute(baseRoute, x, y); return n && n.off < 60 * view.mpp ? n.d : null; };
cv.addEventListener('pointerdown', e => {
  if (e.shiftKey && baseRoute && xMode === 'route') {             // shift + drag along the base ride: mark a stretch
    const d = mapSnap(e.clientX, e.clientY);
    if (d != null) { mapMark = { anchor: d }; stretch = { a: d, b: d }; capture(cv, e.pointerId); return; }
  }
  capture(cv, e.pointerId); ptrs.set(e.pointerId, [e.clientX, e.clientY]);
  downAt = ptrs.size === 1 ? { x: e.clientX, y: e.clientY, moved: false } : null;
  if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), mpp: view.mpp }; }
  cv.classList.add('drag');
});
cv.addEventListener('pointermove', e => {
  if (mapMark) {
    const d = mapSnap(e.clientX, e.clientY);
    if (d != null) { stretch = { a: Math.min(mapMark.anchor, d), b: Math.max(mapMark.anchor, d) }; draw(); drawChart(); }
    return;
  }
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
  if (mapMark) { mapMark = false; renderStretch(); drawChart(); draw(); return; }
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
  const all = pickKeys.every(k => selected.has(k));
  p.innerHTML = `<div id="pickHead"><span>${pickKeys.length} rides here</span><label title="Tick or untick every ride in this list"><input type="checkbox" id="pickAll" ${all ? 'checked' : ''}> tick all</label><button id="pickClose" title="Close (Esc)">Close</button></div>` + pickKeys.map(k => rowHtml(byKey(k))).join('');
  p.style.display = 'block';
}
const hidePick = () => { pickKeys = null; renderPick(); };
// drag the pick list by its header
{
  const p = $('pick'); let d = null;
  p.addEventListener('pointerdown', e => {
    const h = e.target.closest('#pickHead'); if (!h || e.target.closest('button, label, input')) return;
    d = { x: e.clientX - p.offsetLeft, y: e.clientY - p.offsetTop }; capture(p, e.pointerId); e.preventDefault();
  });
  p.addEventListener('pointermove', e => {
    if (!d) return;
    p.style.left = Math.max(0, Math.min(W - 60, e.clientX - d.x)) + 'px'; p.style.top = Math.max(0, Math.min(H - 40, e.clientY - d.y)) + 'px';
  });
  const end = () => { d = null; };
  p.addEventListener('pointerup', end); p.addEventListener('pointercancel', end);
}
addEventListener('keydown', e => { if (e.key === 'Escape') hidePick(); });
$('pick').addEventListener('change', e => { if (e.target.id === 'pickAll') setMany(pickKeys.map(byKey), e.target.checked); });
$('pick').addEventListener('click', e => {
  if (e.target.id === 'pickAll') return;
  if (e.target.closest('#pickClose')) return hidePick();
  const el = e.target.closest('.row'); if (el?.dataset.k) toggle(byKey(el.dataset.k));     // stays open: tick several
});

// ------------------------------------------------------------ library
// ---- the address (#...) keeps what you were looking at: selected rides, base, map centre and zoom, chart settings,
// so a reload (or a link) restores it. The rides' data needs the folder again (Chrome asks once per visit).
let stateRestored = false, hashTimer = null;
function saveState() {
  clearTimeout(hashTimer);
  hashTimer = setTimeout(() => {
    if (!stateRestored || !proj || !rides.length) return;
    const q = new URLSearchParams();
    for (const k of selected.keys()) { const r = rides.find(x => x.key === k); if (r) q.append('r', r.path); }
    const b = rides.find(r => r.key === baseKey);
    if (b && selected.has(baseKey)) q.set('b', b.path);
    const [lat, lon] = proj.ll(view.cx, view.cy);
    q.set('c', `${lat.toFixed(5)},${lon.toFixed(5)}`); q.set('z', view.mpp.toFixed(2));
    const hid = [...hiddenLanes].sort().join(','), dflt = 'rmssd,rr';
    if (hid !== dflt) q.set('l', hid || '-');                                      // lanes switched off ('-' = none)
    if (mapCfg.style !== 'dark') q.set('m', mapCfg.style);
    if (mapCfg.labels) q.set('ml', '1');
    if (mapCfg.hill) q.set('mh', '1');
    if (xMode !== 'route') q.set('x', xMode);
    if (avg !== 15) q.set('a', String(avg));
    if (zoom) q.set('xz', zoom.map(v => Math.round(v)).join(','));
    if (stretch && stretch.b > stretch.a) q.set('st', `${Math.round(stretch.a)},${Math.round(stretch.b)}`);
    history.replaceState(null, '', '#' + q.toString());
  }, 400);
}
function restoreState() {                              // true if the address gave a map view
  const q = new URLSearchParams(location.hash.slice(1));
  if (![...q.keys()].length) return false;
  for (const p of q.getAll('r')) { const r = rides.find(x => x.path === p); if (r && !selected.has(r.key)) selected.set(r.key, nextColor()); }
  const b = rides.find(r => r.path === q.get('b')); if (b && selected.has(b.key)) baseKey = b.key;
  if (q.get('x') === 'own') { xMode = 'own'; $('chX').value = 'own'; }
  if (q.get('a') != null && [0, 5, 15, 30, 60].includes(+q.get('a'))) { avg = +q.get('a'); $('chSm').value = String(avg); }
  if (q.has('l')) {                                                  // lanes
    hiddenLanes.clear(); for (const k of q.get('l').split(',')) if (LANES.some(L => L.key === k)) hiddenLanes.add(k);
    localStorage.setItem('rc-hidden', JSON.stringify([...hiddenLanes]));
    for (const cb of document.querySelectorAll('#chLanesBox input')) cb.checked = !hiddenLanes.has(cb.dataset.k);
  }
  if (q.has('m') || q.has('ml') || q.has('mh')) {                    // map style and overlays
    if (STYLES[q.get('m')]) mapCfg.style = q.get('m');
    mapCfg.labels = q.get('ml') === '1'; mapCfg.hill = q.get('mh') === '1';
    localStorage.setItem('rc-map2', JSON.stringify(mapCfg)); refreshMapMenu();
  }
  const nums = k => (q.get(k) || '').split(',').map(Number).filter(Number.isFinite);
  if (nums('xz').length === 2) zoom = nums('xz');
  if (nums('st').length === 2) stretch = { a: nums('st')[0], b: nums('st')[1] };
  const c = nums('c'), z = +q.get('z');
  let usedView = false;
  if (c.length === 2 && z > 0 && proj) { [view.cx, view.cy] = proj.xy(c[0], c[1]); view.mpp = clampMpp(z); usedView = true; draw(); updateList(); }
  return usedView;
}
let dupeCount = 0, otherSport = 0;
function setRides(list) {
  const o = onlyRides(list); otherSport = o.other;                  // runs, walks and hikes in a Strava archive are not rides
  const d = dedupeRides(o.rides); dupeCount = d.dupes;        // the same ride found twice (two exports, watch folder and export): one is kept
  rides = d.rides;
  const all = rides.filter(r => r.track?.length);
  if (all.length) {
    const lat0 = all.reduce((s, r) => s + r.track[0][0], 0) / all.length, lon0 = all.reduce((s, r) => s + r.track[0][1], 0) / all.length;
    proj = projection(lat0, lon0);
  }
  rides = prepare(all, proj || projection(0, 0));
  $('empty').style.display = rides.length ? 'none' : 'block';
  if (!stateRestored) { stateRestored = true; if (!restoreState()) fitAll(); }      // first rides of this visit: what the address says, else everything
  else { draw(); updateList(); }                                                    // later (folder read): keep the view
  if (selected.size) refreshCharts();                                               // the ride objects are new: charts need their data again
}
async function load(entries) {
  files.clear(); for (const e of entries) files.set(e.path, e.file);
  status('Reading rides…');
  const list = await scan(entries, (i, n) => status(`Reading ${i} of ${n}…`));
  setRides(list);
  const noGps = list.length - otherSport - dupeCount - rides.length;
  status(`${rides.length} rides with a route${noGps > 0 ? ` · ${noGps} without GPS (not shown)` : ''}${dupeCount ? ` · ${dupeCount} duplicate${dupeCount > 1 ? 's' : ''} ignored` : ''}${otherSport ? ` · ${otherSport} runs, walks etc. skipped` : ''}${list.bad?.length ? ` · ${list.bad.length} file${list.bad.length > 1 ? 's' : ''} not readable` : ''}`);
  if (list.bad?.length) console.warn('Ride Compare: not readable', list.bad);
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
window.__rideCompare = { load, saveState, refreshCharts, setStretch: (a, b) => { stretch = { a, b }; renderStretch(); drawChart(); draw(); }, getStretch: () => stretch, loaded, files, get rides() { return rides; }, view, selected, setRides, fitAll, updateList, draw };


// ------------------------------------------------------------ step 2: stacked charts of the selected rides
const note = t => { const n = $('chNote'); n.textContent = t || ''; n.style.display = t ? 'block' : 'none'; };

async function getSeries(r) {
  if (loaded.has(r.key)) return loaded.get(r.key);
  const get = files.get(r.path);
  if (!get) throw new Error('allow the folder to load this ride');
  const buf = await readFitBuffer(await get());
  const s = /\.gpx(\.gz)?$/i.test(r.path) ? loadSeriesGpx(new TextDecoder().decode(buf)) : loadSeries(buf);
  loaded.set(r.key, s);
  return s;
}
async function refreshCharts() {
  const keys = [...selected.keys()];
  document.body.classList.toggle('charts', keys.length > 0);
  $('charts').classList.toggle('on', keys.length > 0);
  if (!keys.length) { for (const r of rides) delete r.data; cursorM = null; zoom = null; stretch = null; renderStretch(); draw(); return; }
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
  baseRoute = route;
  const own = xMode === 'own' || !route;
  if (xMode === 'route' && !route) msgs.push('the base ride has no positions: using own distance');
  for (const k of keys) {
    const s = loaded.get(k); if (!s) continue;
    const r = byKey(k);
    r.data = prepareRide(s, base, route, proj, { win: avg, isBase: k === baseKey, own });
    if (k !== baseKey && !own && r.data.matchedKm < 0.1) msgs.push(`${r.name}: not on the base ride's road`);
  }
  note(msgs.join(' · '));
  drawChart(); draw(); renderStretch();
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
  saveState();
  const rs = chartRides(); if (!rs.length) return;
  const [x0, x1] = xRange();
  geo = drawLanes($('chart'), rs, { x0, x1, cursor: cursorM, stretch, hidden: hiddenLanes, yzoom });
  $('chLeg').innerHTML = rs.map(r => `<span class="lg" data-k="${esc(r.key)}" title="Click to take this ride off the plot"><i style="background:${r.color}"></i>${stamp(r.start, r.tz)}${r.key === baseKey ? ' (base)' : ''}<b>×</b></span>`).join('');
}
$('chBase').onchange = e => { baseKey = e.target.value; zoom = null; stretch = null; refreshCharts(); };
$('chX').onchange = e => { xMode = e.target.value; zoom = null; stretch = null; refreshCharts(); };
$('chSm').onchange = e => { avg = +e.target.value; refreshCharts(); };
$('chReset').onclick = () => { zoom = null; for (const k of Object.keys(yzoom)) delete yzoom[k]; drawChart(); };
$('chFollow').checked = follow;
$('chFollow').onchange = e => { follow = e.target.checked; localStorage.setItem('rc-follow', follow ? 'on' : 'off'); };
$('chMark').onclick = () => { markMode = !markMode; $('chMark').classList.toggle('active', markMode); $('chart').style.cursor = markMode ? 'col-resize' : ''; };
// lanes on/off
{
  const box = $('chLanesBox');
  box.innerHTML = LANES.map(L => `<label><input type="checkbox" data-k="${L.key}" ${hiddenLanes.has(L.key) ? '' : 'checked'}> ${L.label}</label>`).join('');
  box.onchange = e => { const k = e.target.dataset.k; if (e.target.checked) hiddenLanes.delete(k); else hiddenLanes.add(k); localStorage.setItem('rc-hidden', JSON.stringify([...hiddenLanes])); drawChart(); };
}
// plot height: drag the bar on the panel's top edge
{
  const h = $('chResize'); let d = null;
  const set = px => { px = Math.max(150, Math.min(innerHeight - 90, px)); document.documentElement.style.setProperty('--chh', px + 'px'); return px; };
  const saved = +localStorage.getItem('rc-chartH'); if (saved) set(saved);
  h.addEventListener('pointerdown', e => { d = { y: e.clientY, h: $('charts').offsetHeight }; capture(h, e.pointerId); e.preventDefault(); });
  h.addEventListener('pointermove', e => { if (d) { set(d.h + d.y - e.clientY); drawChart(); } });
  h.addEventListener('pointerup', () => { if (d) { localStorage.setItem('rc-chartH', String(Math.round($('charts').offsetHeight))); d = null; } });
}
// pointer on the chart: crosshair; wheel zooms along the route; drag moves; shift+drag (or "Mark stretch") marks a stretch;
// in the left margin of a lane the wheel scales that lane's values, dragging moves them, double-click resets them
{
  const c = $('chart'); let drag = null;
  const px = e => e.clientX - c.getBoundingClientRect().left, py = e => e.clientY - c.getBoundingClientRect().top;
  const mOf = e => geo ? geo.mOf(px(e)) : null;
  const laneAt = e => geo?.lanes.find(g => py(e) >= g.top && py(e) <= g.bot);
  const inAxis = e => geo && px(e) < geo.L;
  const valAt = (g, y) => g.rg[0] + (g.bot - y) / (g.bot - g.top) * (g.rg[1] - g.rg[0]);
  c.addEventListener('pointerdown', e => {
    if (!geo) return;
    capture(c, e.pointerId);
    const [x0, x1] = xRange();
    if (inAxis(e)) { const g = laneAt(e); if (g) drag = { type: 'y', g, y: py(e), rg: [...g.rg] }; return; }
    if (e.shiftKey || markMode) { const m = mOf(e); drag = { type: 'mark', anchor: m }; stretch = { a: m, b: m }; return; }
    drag = { type: 'x', px: e.clientX, x0, x1 };
  });
  c.addEventListener('pointermove', e => {
    if (!geo) return;
    if (drag?.type === 'x') { const [a, b] = xRange(), d = (drag.px - e.clientX) / (geo.R - geo.L) * (b - a); zoom = [drag.x0 + d, drag.x1 + d]; }
    else if (drag?.type === 'y') { const dv = (py(e) - drag.y) / (drag.g.bot - drag.g.top) * (drag.rg[1] - drag.rg[0]); yzoom[drag.g.key] = [drag.rg[0] + dv, drag.rg[1] + dv]; }
    else if (drag?.type === 'mark') { const m = mOf(e); stretch = { a: Math.min(drag.anchor, m), b: Math.max(drag.anchor, m) }; draw(); }
    cursorM = inAxis(e) ? null : mOf(e); followCursor(); drawChart(); draw();
  });
  c.addEventListener('pointerup', () => { if (drag?.type === 'mark') { if (stretch && stretch.b - stretch.a < 30) stretch = null; renderStretch(); drawChart(); draw(); } drag = null; });
  c.addEventListener('pointerleave', () => { if (!drag) { cursorM = null; drawChart(); draw(); } });
  c.addEventListener('wheel', e => {
    if (!geo) return; e.preventDefault();
    const f = Math.exp(e.deltaY * 0.0015);
    if (inAxis(e)) { const g = laneAt(e); if (g) { const v = valAt(g, py(e)); yzoom[g.key] = [v - (v - g.rg[0]) * f, v + (g.rg[1] - v) * f]; drawChart(); } return; }
    const [x0, x1] = xRange(), at = mOf(e);
    zoom = [at - (at - x0) * f, at + (x1 - at) * f];
    if (zoom[1] - zoom[0] < 100) zoom = [at - 50, at + 50];
    drawChart();
  }, { passive: false });
  c.addEventListener('dblclick', e => { if (inAxis(e)) { const g = laneAt(e); if (g) delete yzoom[g.key]; } else zoom = null; drawChart(); });
}

// ------------------------------------------------------------ step 3: the marked stretch (table + heart rate against power)
const mmss = t => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`;
const num = (v, d = 0) => v == null || !Number.isFinite(v) ? '–' : v.toFixed(d);
function renderStretch() { renderStretchPanel(); renderBeat(); }
function renderStretchPanel() {
  const el = $('stretch'), rs = chartRides();
  if (!stretch || stretch.b - stretch.a < 30 || !rs.length) { el.style.display = 'none'; return; }
  const rows = rs.map(r => ({ r, st: stretchStats(r.data, stretch.a, stretch.b) }));
  $('stHead').textContent = `Stretch ${(stretch.a / 1000).toFixed(2)} to ${(stretch.b / 1000).toFixed(2)} km (${((stretch.b - stretch.a) / 1000).toFixed(2)} km)`;
  $('stTable').innerHTML = '<tr><th>ride</th><th>time</th><th>km/h</th><th>W</th><th>kJ</th><th>HR</th><th>max</th><th title="heart rate, second half minus first half">drift</th><th title="change in power per heartbeat, second half against first half">decoupl.</th></tr>' +
    rows.map(({ r, st }) => `<tr><td><i style="background:${r.color}"></i>${stamp(r.start, r.tz)}</td>` + (st
      ? `<td>${mmss(st.seconds)}</td><td>${num(st.avgSpeed, 1)}</td><td>${num(st.avgP)}</td><td>${num(st.kj)}</td><td>${num(st.avgHr)}</td><td>${num(st.maxHr)}</td><td>${st.drift == null ? '–' : (st.drift > 0 ? '+' : '') + st.drift.toFixed(1)}</td><td>${st.decoupling == null ? '–' : st.decoupling.toFixed(1) + ' %'}</td>`
      : '<td colspan="8">not on this stretch</td>') + '</tr>').join('');
  el.style.display = 'block';
  drawScatter(rs);
}
function drawScatter(rs) {
  const c = $('stScatter'), ctx = c.getContext('2d'), w = c.clientWidth, h = c.clientHeight, dp = devicePixelRatio || 1;
  if (c.width !== w * dp) { c.width = w * dp; c.height = h * dp; }
  ctx.setTransform(dp, 0, 0, dp, 0, 0); ctx.clearRect(0, 0, w, h);
  const sets = rs.map(r => ({ r, pts: hrPowerPoints(r.data, stretch.a, stretch.b) })), all = sets.flatMap(s => s.pts);
  if (all.length < 3) { ctx.fillStyle = '#9BA5B4'; ctx.font = '12px system-ui'; ctx.textAlign = 'center'; ctx.fillText('no heart rate and power on this stretch', w / 2, h / 2); return; }
  const px = all.map(p => p[0]), py = all.map(p => p[1]), x0 = Math.min(...px) - 5, x1 = Math.max(...px) + 5, y0 = Math.min(...py) - 3, y1 = Math.max(...py) + 3;
  const L = 34, B = 16, X = v => L + (w - L - 6) * (v - x0) / (x1 - x0 || 1), Y = v => h - B - (h - B - 6) * (v - y0) / (y1 - y0 || 1);
  ctx.strokeStyle = '#26313D'; ctx.fillStyle = '#9BA5B4'; ctx.font = '10px system-ui'; ctx.lineWidth = 1;
  ctx.textAlign = 'right'; for (const v of [y0 + 3, (y0 + y1) / 2, y1 - 3]) { ctx.beginPath(); ctx.moveTo(L, Y(v)); ctx.lineTo(w - 6, Y(v)); ctx.stroke(); ctx.fillText(String(Math.round(v)), L - 3, Y(v) + 3); }
  ctx.textAlign = 'center'; for (const v of [x0 + 5, (x0 + x1) / 2, x1 - 5]) ctx.fillText(String(Math.round(v)), X(v), h - 3);
  for (const { r, pts } of sets) { ctx.fillStyle = r.color; ctx.globalAlpha = 0.55; for (const [p, hr] of pts) { ctx.beginPath(); ctx.arc(X(p), Y(hr), 2.6, 0, 7); ctx.fill(); } }
  ctx.globalAlpha = 1; ctx.fillStyle = '#9BA5B4'; ctx.textAlign = 'left'; ctx.fillText('HR vs W', L + 2, 10);
}
$('stZoom').onclick = () => { if (stretch) { const pad = (stretch.b - stretch.a) * 0.05; zoom = [stretch.a - pad, stretch.b + pad]; drawChart(); } };
$('stClear').onclick = () => { stretch = null; renderStretch(); drawChart(); draw(); };
addEventListener('resize', () => drawChart());


// ------------------------------------------------------------ step 5: beat to beat (Poincaré plot, alpha1 against power)
// A small scatter/line plot. sets: [{ color, pts: [[x, y]], line }]; opts: { title, square (equal axes + diagonal), y: [lo, hi] fixed, hlines: [[y, color]] }
function miniPlot(c, sets, opts = {}) {
  const ctx = c.getContext('2d'), w = c.clientWidth, h = c.clientHeight, dp = devicePixelRatio || 1;
  if (c.width !== Math.round(w * dp)) { c.width = Math.round(w * dp); c.height = Math.round(h * dp); }
  ctx.setTransform(dp, 0, 0, dp, 0, 0); ctx.clearRect(0, 0, w, h);
  const all = sets.flatMap(s => s.pts);
  ctx.fillStyle = '#9BA5B4'; ctx.font = '10px system-ui'; ctx.textAlign = 'left'; ctx.fillText(opts.title || '', 4, 10);
  if (all.length < 2) { ctx.textAlign = 'center'; ctx.fillText(opts.empty || 'no data', w / 2, h / 2); return; }
  let x0 = Math.min(...all.map(p => p[0])), x1 = Math.max(...all.map(p => p[0])), y0 = Math.min(...all.map(p => p[1])), y1 = Math.max(...all.map(p => p[1]));
  if (opts.square) { x0 = y0 = Math.min(x0, y0); x1 = y1 = Math.max(x1, y1); }
  if (opts.y) [y0, y1] = opts.y; else { const pad = (y1 - y0) * 0.08 || 1; y0 -= pad; y1 += pad; }
  const padx = (x1 - x0) * 0.05 || 1; x0 -= padx; x1 += padx;
  const L = 34, B = 16, T = 14, X = v => L + (w - L - 6) * (v - x0) / (x1 - x0 || 1), Y = v => h - B - (h - B - T) * (v - y0) / (y1 - y0 || 1);
  ctx.strokeStyle = '#26313D'; ctx.lineWidth = 1; ctx.textAlign = 'right';
  for (const v of [y0, (y0 + y1) / 2, y1]) { ctx.beginPath(); ctx.moveTo(L, Y(v)); ctx.lineTo(w - 6, Y(v)); ctx.stroke(); ctx.fillText(Math.abs(y1 - y0) < 5 ? v.toFixed(1) : String(Math.round(v)), L - 3, Y(v) + 3); }
  ctx.textAlign = 'center'; for (const v of [x0, (x0 + x1) / 2, x1]) ctx.fillText(String(Math.round(v)), X(v), h - 3);
  if (opts.square) { ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(X(x0), Y(y0)); ctx.lineTo(X(x1), Y(y1)); ctx.stroke(); ctx.setLineDash([]); }
  for (const [v, col] of opts.hlines || []) if (v >= y0 && v <= y1) { ctx.strokeStyle = col; ctx.setLineDash([6, 4]); ctx.beginPath(); ctx.moveTo(L, Y(v)); ctx.lineTo(w - 6, Y(v)); ctx.stroke(); ctx.setLineDash([]); }
  for (const s of sets) {
    if (s.line && s.pts.length > 1) { ctx.strokeStyle = s.color; ctx.lineWidth = 2; ctx.beginPath(); s.pts.forEach(([x, y], i) => i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))); ctx.stroke(); }
    ctx.fillStyle = s.color; ctx.globalAlpha = s.line ? 1 : 0.35;
    for (const [x, y] of s.pts) { ctx.beginPath(); ctx.arc(X(x), Y(y), s.line ? 3 : 2, 0, 7); ctx.fill(); }
    ctx.globalAlpha = 1;
  }
}
function renderBeat() {
  const el = $('beat'), rs = chartRides().filter(r => r.data.has.alpha || r.data.has.rr);
  if (!rs.length) { el.style.display = 'none'; return; }
  const part = stretch && stretch.b - stretch.a >= 30;
  $('beHead').textContent = `Beat to beat · ${part ? `stretch ${(stretch.a / 1000).toFixed(2)} to ${(stretch.b / 1000).toFixed(2)} km` : 'whole rides'}`;
  const sets = [], alphas = [], rows = [];
  for (const r of rs) {
    const d = r.data, S = d.series;
    let k0 = 0, k1 = S.n - 1;
    if (part) { const ks = []; for (let m = 0; m < d.idx.x.length; m++) if (d.idx.x[m] >= stretch.a && d.idx.x[m] <= stretch.b) ks.push(d.idx.i[m]); if (ks.length) { k0 = ks[0]; k1 = ks[ks.length - 1]; } }
    const avgOf = a => { let s = 0, n = 0; for (let k = k0; k <= k1; k++) if (a[k] != null) { s += a[k]; n++; } return n ? s / n : null; };
    const pts = alphaVsPower(d, part ? stretch.a : -Infinity, part ? stretch.b : Infinity);
    sets.push({ color: r.color, pts: poincare(S, k0, k1) });
    alphas.push({ color: r.color, pts, line: true });
    let beats = 0; for (let k = k0; k <= k1; k++) beats += S.rr?.[k]?.length || 0;
    rows.push({ r, beats, a: avgOf(d.lanes.alpha), art: avgOf(S.beat?.art || []), rmssd: avgOf(d.lanes.rmssd), w75: crossing(pts, 0.75), w50: crossing(pts, 0.5) });
  }
  $('beTable').innerHTML = '<tr><th>ride</th><th>beats</th><th>artifacts</th><th>α1</th><th>RMSSD</th><th title="power where alpha1 falls through 0.75 (about the first threshold)">0.75 at</th><th title="power where alpha1 falls through 0.5 (about the second threshold)">0.5 at</th></tr>' +
    rows.map(x => `<tr><td><i style="background:${x.r.color}"></i>${stamp(x.r.start, x.r.tz)}</td><td>${x.beats}</td><td>${x.art == null ? '–' : (x.art * 100).toFixed(1) + ' %'}</td><td>${num(x.a, 2)}</td><td>${num(x.rmssd)} ms</td><td>${x.w75 == null ? '–' : Math.round(x.w75) + ' W'}</td><td>${x.w50 == null ? '–' : Math.round(x.w50) + ' W'}</td></tr>`).join('');
  el.style.display = 'block';
  miniPlot($('bePoin'), sets, { title: 'Poincaré: interval n+1 against n (ms)', square: true, empty: 'no beats here' });
  miniPlot($('beAlpha'), alphas, { title: 'α1 against power (W, 20 W bins)', y: [0, 1.5], hlines: [[0.75, '#4AE858'], [0.5, '#E8524A']], empty: 'needs power and α1 (about 90 beats)' });
}

// untick a ride from the plot legend (also rides outside the map window, which the list top left does not show)
$('chLeg').addEventListener('click', e => { const el = e.target.closest('.lg'); const r = el && byKey(el.dataset.k); if (r) setMany([r], false); });
$('chClear').onclick = () => setMany([...selected.keys()].map(byKey).filter(Boolean), false);

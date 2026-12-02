// Ride Compare, step 1: library + map. All rides as thin grey lines; the rides
// inside the map window listed top left (yymmdd_hhmm); click a line or a row to select.
import { stamp, projection, prepare, ridesInWindow, ridesAt, allBox, scan, findFits, fitsFromFileList, cachedRides, saveMisc, loadMisc } from '../js/ridelib.js';

const $ = id => document.getElementById(id);
const cv = $('map'), ctx = cv.getContext('2d');
const COLORS = ['#55D6C2', '#FFD866', '#D86CFF', '#FF8A4C', '#6CA8FF', '#7BE06B', '#FF6B9A', '#C0C8D2'];
let rides = [], proj = null, dir = null;
const view = { cx: 0, cy: 0, mpp: 10 };           // centre (m) and metres per CSS pixel
const selected = new Map();                        // ride key -> colour
let hot = null;                                    // key of the ride under the pointer in the list
let W = 0, H = 0, dpr = 1;

const clampMpp = m => Math.min(300, Math.max(0.5, m));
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
  draw(); updateList();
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
  hidePick(); cv.classList.add('drag');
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
  // several rides share this road: short list to pick from
  const p = $('pick');
  p.innerHTML = hits.slice(0, 12).map(h => rowHtml(h.ride)).join('');
  p.style.display = 'block'; p.style.left = Math.min(sx, W - 260) + 'px'; p.style.top = Math.min(sy, H - 40 - Math.min(hits.length, 12) * 30) + 'px';
}
const hidePick = () => { $('pick').style.display = 'none'; };
$('pick').addEventListener('click', e => { const el = e.target.closest('.row'); if (el?.dataset.k) { toggle(byKey(el.dataset.k)); hidePick(); } });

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
window.__rideCompare = { get rides() { return rides; }, view, selected, setRides, fitAll, updateList, draw };

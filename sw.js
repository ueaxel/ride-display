// Offline copy of the app, so the handlebar phone works without a network.
// Network first (you always get the newest version when online), cache as fallback.
const CACHE = 'ride-display-v97';
const FILES = ['./', 'index.html', 'manifest.webmanifest', 'icon.svg', 'js/app.js', 'js/reference.js',
  'js/sensors.js', 'js/hrmodel.js', 'js/ghost.js', 'js/draw.js', 'js/streets.js', 'js/fitwriter.js', 'js/clips.js', 'js/view360.js', 'js/junctions.js', 'js/videoscreen.js', 'js/livetv.js', 'js/thresholds.js', 'js/coursepicker.js', 'js/ridereport.js', 'js/reportscreen.js', 'js/areamap.js', 'js/myrides.js', 'js/refedit.js', 'js/power.js', 'js/roadmodel.js', 'js/autoref.js', 'js/pathfilter.js', 'js/autoconnect.js', 'js/antpower.js', 'ant-live/js/ant.js', 'ant-power-test/power-tx.js', 'js/team.js', 'js/library.js', 'js/online.js', 'js/rawlog.js', 'js/dfa.js', 'js/breath.js', 'js/rrdedupe.js', 'js/strapcompare.js', 'js/watchfit.js', 'js/ridelib.js', 'js/ridedata.js', 'js/ridecharts.js', 'ride-compare/index.html', 'ride-compare/compare.js', 'routes/index.json', 'routes/OYJ%20Dublin%20Grade%20Light.gpx', 'workouts/index.json', 'workouts/HR_steady_110-190W_up_down.fit', 'workouts/HR_lag_120-200W_5x3min.fit', 'workouts/HR_fast_steps_100-280W_16min.fit'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  // drop every older copy: a file may only ever come from the one current set
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
const SCOPE = new URL(self.registration.scope).pathname;
const PRECACHED = new Set(FILES.map(f => new URL(f, self.registration.scope).pathname));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;                         // map tiles etc.: not kept here
  if (url.pathname.includes('/rides/')) return;                       // streamed ride videos: straight to the server
  // The app's own files come from the set stored at install time, all of one version: page, scripts and styles
  // always match, also on a weak connection. A new version arrives as a new set (the cache name in this file
  // changes with every release) and is used from the next load on.
  if (PRECACHED.has(url.pathname) || url.pathname === SCOPE + 'index.html') {
    e.respondWith(caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true })).then(hit => hit || fetch(e.request)));
    return;
  }
  // anything else from this site (ride files, streets): network first, a stored copy only when offline; never keep an error page
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});

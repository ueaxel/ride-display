// Ride Display: one page, three screens.
//   #trainer - tablet beside the indoor trainer (HR strap + trainer over Bluetooth)
//   #ghost   - phone on the handlebar, chasing the reference ride (GPS + HR strap)
//   #video   - Mac (or tablet): full-screen ride video that follows you, panels on top
import { Reference, IndoorRide, RIDER, profileFromFit, profileFromGpx } from './reference.js';
import { presetDevice, bluetoothAvailable, connectHeartRate, connectTrainer, connectCadence, connectWheel, connectOximeter, startGps, keepScreenOn, DemoRider } from './sensors.js';
import { StepFinder } from './hrmodel.js';
import { RidePack, AutoSwitch } from './autoref.js';
import { RouteMatcher, MovingClock, GpsOdometer } from './ghost.js';
import * as D from './draw.js';
import { breathRate } from './breath.js';
import { buildFit, fitFromZip } from './fitwriter.js';
import { downloadStreets, saveStreets, loadStreets, deleteStreets } from './streets.js';
import { initVideoScreen } from './videoscreen.js';
import { initReportScreen } from './reportscreen.js';
import { initCoursePicker, programSeconds } from './coursepicker.js';
import { alphaCrossings } from './thresholds.js';
import { AreaMap, downloadArea, countTiles, tilesInBox, storedTiles } from './areamap.js';
import { saveRide, listRides, deleteRide } from './myrides.js';
import { ironStops, findTurnBacks, cutTurnBack, workProfile } from './refedit.js';
import { OutdoorPower } from './power.js';
import { AutoConnect } from './autoconnect.js';
import { PathFilter } from './pathfilter.js';
import { RoadModel, saveRoadModel, storedRoadModel, removeRoadModel } from './roadmodel.js';
import { layOnRoute, memberAt, TEAM_COLORS } from './team.js';
import { RawLog } from './rawlog.js';
import { RollingDfa, filterRR, ecgPeaks } from './dfa.js';
import { alignStraps, strapStats, pairsCsv, compareHr } from './strapcompare.js';
import { watchHr } from './watchfit.js';
import { RrDedupe, BeatCoverage } from './rrdedupe.js';
import { PowerBroadcast, requestStick, rememberedStick } from './antpower.js';

const $ = id => document.getElementById(id);
const SIMPLE = !/[?&#]full\b/.test(location.href);
if (SIMPLE) document.body.classList.add('simple');
const store = {
  get(k, dflt = null) { try { const v = localStorage.getItem(k); return v === null ? dflt : JSON.parse(v); } catch (e) { return dflt; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
};

// ------------------------------------------------------------------ state

export const APP_VERSION = '104 · 261227_1032 (version stamp shows date and time again)';
const MODES = ['trainer', 'ghost', 'video'];
let mode = MODES.includes(location.hash.slice(1)) ? location.hash.slice(1)
  : (store.get('mode') || (Math.min(screen.width, screen.height) >= 700 ? 'trainer' : 'ghost'));
const indoorMode = () => mode !== 'ghost';
let pos = 0, odo = 0, lastTickAt = 0;           // position on the current route / total distance ridden
let refKey = null;                               // streets storage key of the current route
let video = null;                                // video screen (videoscreen.js)
const area = new AreaMap();                      // offline streets for riding without a reference
let areaAt = null, trail = [], heading = 0;      // last area check, your track (area metres), direction
const rider = { ...RIDER, riderKg: store.get('riderKg', RIDER.riderKg), ...store.get('rider', {}) };
// ironStops: smooth stops out of the reference; liveStops: after you stop, put the gap back to where it was before you slowed
const settings = { ironStops: true, liveStops: true, mediaKeys: true, ...store.get('settings', {}) };
let replay = null;                               // ▶ Play: the original ride plays back by itself { t: its moving time }
let braking = false;                             // Brake button (indoor): slows the virtual bike, no motor push
let road = null, pathFilter = new PathFilter();
let pack = null, autoUsed = false, onGap = 0;     // your past rides to change to, and the time gap while last on the route
const autoSwitch = new AutoSwitch();
let outPower = null, refWork = null, refNote = '', stopEp = null, wasMoving = false, refTrail = [];
let refs = store.get('refs', []);                // [{name, prof}]
let ref = null;
let streets = null;                              // OSM streets along the reference route
let streetsNote = '';
const live = { power: null, cadence: null, speed: null, hr: null, tPower: 0, tHr: 0, watts: null, tWatts: 0, fix: null, tFix: 0, cadSensor: null, tCad: 0,
  wheelV: null, wheelM: 0, tWheel: 0,   // wheel speed sensor: m/s, metres not yet counted, last message
  spo2: null, oxPr: null, oxPi: null, tOx: 0, oxWave: [], oxBeat: 0, oxHex: [],
  alpha1: null, alpha1Art: 0, alpha1Ok: false, tRr: 0, rrPending: [], ecg: [], ecgLong: [], br: null, tBr: 0, brAt: 0, brLast: null, ecgFs: 130, tEcg: 0, ecgEnd: 0,
  b: { hr: null, tHr: 0, contact: null, tRr: 0, alpha1: null, alpha1Art: 0, alpha1Ok: false, tAlpha: 0, rrPending: [] } };   // b = the second strap
const dfaB = new RollingDfa();
const ddA = new RrDedupe(), ddB = new RrDedupe();   // repeated R-R intervals (a strap that re-sends the latest interval) are not new beats
const beats = { a: [], b: [] };
const covA = new BeatCoverage(), covB = new BeatCoverage();   // do the intervals add up to the time that passed?
const lossTold = { a: false, b: false };
const hrLog = { a: [], b: [] };               // heart rate of each strap with its arrival time (to compare with a watch)
let watchData = null;                         // a loaded watch recording: { name, samples, hasHrv }               // every beat of both straps with its arrival time, for the strap comparison
const BEAT_CAP = 40000;
const esc = x => String(x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dfa = new RollingDfa();                   // DFA alpha1 on the strap's R-R intervals (120 s window, every 5 s)
const links = {};
const raw = new RawLog();                        // raw recording: every sensor value as it arrives
let S, running, clock, indoor, matcher, offset, finished, steps, demo = null, demoGps = null;
let quiet = false;
// Trainer control from the tablet: 'off' (listen only), 'ghost' (ERG = original
// ride's power just ahead), 'grade' (route slope), 'fixed' (ERG at fixedW).
let ctlMode = store.get('ctlMode', 'grade'), fixedW = store.get('fixedW', 150), ctlSent = { v: null, at: 0 };           // tests: skip drawing while fast-forwarding
const odometer = new GpsOdometer();   // outdoors: the distance you really rode (S.ridden)
let mapView = 'all', avgWin = 10, traceWin = 600, ghostSpan = 250, lastFix = null;

function newRide() {
  if (autoUsed) { autoUsed = false; selectRef(store.get('refIndex', 0)); }   // back to the reference you chose
  autoSwitch.reset(); onGap = 0;
  if (S && S.wall.length) { saveRide(S, mode, { open: false }); stopTrainer(); }     // the ride you had is kept, closed
  S = { power: [], hr: [], cad: [], speed: [], dist: [], ridden: [], refDist: [], gapM: [], gapS: [], refPower: [], refHr: [],
    lat: [], lon: [], alt: [], wall: [], pEst: [], gradeUsed: [], gradeSrc: [], work: [], spo2: [], oxPr: [], br: [], setW: [], alpha1: [], alpha1Ok: [], rrArt: [], rr: [], hrB: [], alpha1B: [], alpha1BOk: [], rrB: [],
    routeLat: [], routeLon: [], routeAlt: [], routeD: [] };   // indoors: where you are on the reference route
  trail = []; refTrail = []; stopEp = null; wasMoving = false;
  dfa.reset(); live.alpha1 = null; live.rrPending = [];
  covA.reset(); covB.reset(); lossTold.a = lossTold.b = false;
  dfaB.reset(); ddA.reset(); ddB.reset(); Object.assign(live.b, { alpha1: null, rrPending: [] }); beats.a.length = 0; beats.b.length = 0; hrLog.a.length = 0; hrLog.b.length = 0;
  outPower = new OutdoorPower(rider); odometer.reset();
  running = false; clock = new MovingClock(); indoor = new IndoorRide(rider);
  matcher = ref && ref.hasRoute ? new RouteMatcher(ref) : null;
  pathFilter = new PathFilter();
  offset = 0; finished = null; steps = new StepFinder(); lastFix = null;
  pos = 0; odo = 0;
  video?.onNewRide();
  render();
}

function setMode(m) {
  const was = mode;
  mode = m; document.body.dataset.mode = m; store.set('mode', m);
  history.replaceState(null, '', '#' + m);
  if (was === 'video' && m !== 'video') { video?.leave(); const i = store.get('refIndex', 0); if (refs[i]) selectRef(i); }
  if (m === 'video') video?.enter();
  render();
}

function selectRef(i) {
  const r = refs[i];
  if (!r) i = -1;
  ref = null; refNote = ''; autoUsed = false; autoSwitch.reset();
  if (r) {
    let prof = r.prof;
    if (settings.ironStops && prof.t && prof.v) {
      const it = ironStops(prof);
      prof = it.prof;
      if (it.smoothed.length) refNote = `Stops smoothed out: ${it.smoothed.length} (the ghost is ${it.smoothed.reduce((a, b) => a + b.seconds, 0)} s faster for it).`;
    }
    ref = new Reference(prof);
  }
  refWork = ref ? workProfile(ref.prof) : null;
  store.set('refIndex', i);
  $('refName').textContent = ref ? ref.name : 'No reference';
  streets = null; streetsNote = ''; refKey = ref ? ref.name : null;
  if (ref) loadStreets(ref.name).then(st => {
    if (st && !st.ways.length && !st.skipped) st = null;
    if (ref && r && ref.name === r.name) {
      streets = st; streetsNote = st ? `Streets: ${st.ways.length} saved on this device${(st.buffer ?? 200) >= 500 ? '' : ' (200 m wide: tap Download streets for 500 m)'}.` : 'Streets: not downloaded yet.';
      showRefInfo(); render();
      // streets saved before v42 reach 200 m from the route: widen them to 500 m when online
      if (st && (st.buffer ?? 200) < 500 && navigator.onLine && ref.hasRoute) getStreets();
    }
  });
  if (ref && ref.hasRoute) loadAreaAlong(ref);
  matcher = ref && ref.hasRoute ? new RouteMatcher(ref) : null;
  if (matcher && S && S.dist.length) matcher.dist = S.dist[S.dist.length - 1];
  rebuildRefTrail();
  showRefInfo();
  if (r && findTurnBacks(r.prof).filter(tb => !(r.prof.kept || []).includes(tb.d0)).length)
    banner('This reference rides a stretch back and forth: tap its name at the top to check it.');
  render();
}

// ------------------------------------------------------------------ helpers

const fmtTime = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(x).padStart(2, '0')}`; };
const sign = v => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(Math.round(v));
const AUTO_RESET_S = 20;
const gapClass = m => Math.abs(m) <= 25 ? 'good' : Math.abs(m) <= 70 ? 'warn' : 'bad';
const last = a => a.length ? a[a.length - 1] : null;
const avgLast = (a, n) => { let s = 0, k = 0; for (let i = Math.max(0, a.length - n); i < a.length; i++) if (a[i] != null) { s += a[i]; k++; } return k ? s / k : null; };

function banner(text) { const b = $('banner'); b.textContent = text || ''; b.classList.toggle('show', !!text); }

function round(arr, dec) { const f = 10 ** dec; return arr.map(v => Math.round(v * f) / f); }
function compact(prof) {
  const out = { ...prof };
  for (const [k, dec] of [['d', 1], ['t', 1], ['v', 1], ['hr', 0], ['p', 0], ['x', 1], ['y', 1], ['a', 1]]) if (out[k]) out[k] = round(out[k], dec);
  return out;
}

// ------------------------------------------------------------------ power to the watch (ANT+ stick)

const antTx = new PowerBroadcast({ onState: antState });
function antState(state, detail) {
  $('mAntTx').textContent = state === 'on' || state === 'connecting' ? 'Stop sending power to watch' : 'Send power to watch (ANT stick)';
  if (state === 'lost') banner('ANT stick lost: the watch gets no power. Plug it in again. (' + detail + ')');
  antDot();
}
function antDot() {
  // handlebar screen only; it stays up while you want power sent, so a missing stick is never silent
  const tap = store.get('antTx') && (antTx.state === 'off' || antTx.state === 'lost');
  $('antDot').style.display = (antTx.state === 'off' && !tap) || indoorMode() ? 'none' : '';
  $('antDot').textContent = antTx.state === 'on' ? `ANT ${antTx.value} W` : tap ? 'ANT: tap to connect' : 'ANT …';
  $('antDot').classList.toggle('tap', !!tap);
}
async function startAntTx(pick) {
  try {
    const stick = await pick();
    if (stick) await antTx.start(stick);
  } catch (e) {
    if (e.name !== 'NotFoundError') banner('Could not use the ANT stick: ' + e.message + ' (close other tabs and apps that use it)');   // NotFoundError: chooser closed
  }
}
$('mAntTx').onclick = () => {
  $('dlgMenu').close();
  if (antTx.state === 'on' || antTx.state === 'connecting') { store.set('antTx', false); antTx.stop(); return; }
  if (!navigator.usb) { banner('This browser cannot use a USB ANT stick — use Chrome on Android or a computer.'); return; }
  store.set('antTx', true); startAntTx(requestStick);
};
// after a reload or a replug, a stick you allowed before starts again by itself
const resumeAntTx = () => { if (store.get('antTx') && antTx.state !== 'on' && antTx.state !== 'connecting') startAntTx(rememberedStick); };
navigator.usb?.addEventListener('connect', resumeAntTx);
setInterval(resumeAntTx, 10000);
// Android forgets the permission for the stick when it is unplugged: one tap asks again
$('antDot').onclick = () => { if (navigator.usb && store.get('antTx') && antTx.state !== 'on' && antTx.state !== 'connecting') startAntTx(requestStick); };
addEventListener('pagehide', () => { antTx.stop(); });
setInterval(antDot, 1000);

// ------------------------------------------------------------------ road model (your own roads' heights)

function useRoadModel(data) {
  road = data ? new RoadModel(data) : null; pathFilter = new PathFilter();
  pack = data?.refs?.length ? new RidePack(data) : null;
  $('mRoad').textContent = road ? `Remove road model (${road.rides} rides${pack ? `, ${pack.size} to race` : ''})` : 'Load road model';
}
$('mRoad').onclick = () => {
  $('dlgMenu').close();
  if (!road) { $('roadFile').click(); return; }
  if (!confirm('Remove the road model from this device?')) return;
  removeRoadModel(); useRoadModel(null); banner('Road model removed.');
};
$('roadFile').onchange = async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    useRoadModel(data);
    await saveRoadModel(data);
    banner(`Road model loaded: ${data.rides} rides, ${road.size} route lines${pack ? `, ${pack.size} rides to race` : ''}. It stays on this device.`);
  } catch (err) { banner('Could not load the road model: ' + err.message); }
};
storedRoadModel().then(d => d && useRoadModel(d)).catch(err => banner('Road model not in use: ' + err.message));

// ------------------------------------------------------------------ the 1-s loop

function tick() {
  const now = Date.now();
  if (demo) {
    const s = demo.next();
    Object.assign(live, { power: s.power, cadence: s.cadence, hr: s.hr, tPower: now, tHr: now });
    if (!links.hr) { onHrData({ hr: s.hr, rr: s.rr, contact: true }); onEcgData({ tEnd: now, samples: s.ecg }); }   // fake strap: R-R + ECG
    if (!links.ox) {                                  // fake oximeter too: reading + one second of pleth wave
      const pr = s.hr, wave = [];
      for (let i = 0; i < 50; i++) { const ph = ((now / 1000 + i / 50) * pr / 60) % 1; wave.push(Math.round(20 + 70 * Math.exp(-(((ph - 0.25) / 0.09) ** 2)) + 18 * Math.exp(-(((ph - 0.6) / 0.08) ** 2)))); }
      onOxData({ kind: 'reading', spo2: Math.round(97 - Math.max(0, s.power - 180) / 40 + (Math.random() - 0.5)), pr, pi: 3.1, hex: 'demo' });
      onOxData({ kind: 'wave', wave, beat: true, hex: 'demo' });
    }
  }
  updateBreath(now);
  if (demoGps) { live.fix = demoGps.next(); live.tFix = now; }
  let replayD = null;
  if (replay && running && !finished && ref) {
    // the original ride at normal speed (its moving time: stops left out)
    replay.t += 1;
    replayD = Math.min(ref.total, ref.distAtTime(replay.t));
    Object.assign(live, { power: ref.hasPower ? Math.round(ref.at('p', replayD)) : null, cadence: null, hr: ref.at('hr', replayD) ? Math.round(ref.at('hr', replayD)) : null, tPower: now, tHr: now });
  }
  const power = now - live.tPower < 3000 ? live.power ?? 0 : 0;
  const cadence = now - live.tCad < 3000 ? live.cadSensor ?? 0          // cadence sensor first, then the trainer's
    : now - live.tPower < 3000 ? live.cadence ?? 0 : 0;
  const hr = now - live.tHr < 5000 ? live.hr : null;
  if (!running || finished) { antTx.set(0); odometer.reset(); live.wheelM = 0; render(); return; }

  let moving, dist, speed, fix = null, stepM = 0;            // stepM: metres travelled this second
  let ridden = S.ridden?.[S.dist.length - 1] ?? last(S.dist) ?? 0;   // (a ride saved by an older version: carry on from its distance)
  if (indoorMode()) {
    // The virtual bike keeps rolling when you stop pedaling, as a real one:
    // downhill it picks up speed by itself (elevation -> speed), on the flat
    // it slows down. Once it has come to a stop it stays there until you
    // pedal again (no rolling away from a standstill); Brake stops it sooner.
    const pedaling = power > 0 || cadence > 0 || replayD != null;
    const before = indoor.dist;
    if (replayD != null) { indoor.dist = replayD; indoor.speed = Math.max(0, ref.at('v', replayD) / 3.6); } else {
    if (braking && indoor.speed < 0.5 && power > 40) setBrake(false);          // stopped and pedaling again: brake off
    if (pedaling || indoor.speed > 0.3) indoor.step(pedaling ? power : 0, 1, ref ? ref.gradeFraction(indoor.dist) : 0, braking);
    if (!pedaling && indoor.speed <= 0.3) indoor.speed = 0;
    }
    moving = clock.tick(pedaling || indoor.speed > 0.3 ? 9 : 0);
    dist = indoor.dist; speed = indoor.speed;
    odo += dist - before;
    ridden = odo;
  } else {
    fix = now - live.tFix < 5000 ? live.fix : null;
    // a wheel speed sensor, while it is sending, gives speed and distance; GPS still says where you are
    const wheel = now - live.tWheel < 3000 ? live.wheelV : null, turned = live.wheelM;
    live.wheelM = 0;
    const gpsStep = fix ? odometer.step(fix) : 0;
    ridden += wheel != null ? turned : gpsStep;
    stepM = wheel != null ? turned : gpsStep;
    const prev = last(S.dist) ?? 0;
    if (fix && matcher) {
      dist = matcher.update(fix); lastFix = fix;
      const other = autoRef(fix, ridden);
      if (other != null) dist = other;
    }
    else if (!matcher && wheel != null) { dist = prev + turned; if (fix) lastFix = fix; }
    else if (fix && lastFix) {
      // free riding: count GPS distance, ignoring the wobble of a phone standing still
      const step = haversine(lastFix, fix);
      if (step > Math.min(8, Math.max(2, (fix.acc || 5) * 0.5)) || (fix.speed ?? 0) > 1) { dist = prev + step; lastFix = fix; }
      else dist = prev;
    } else { dist = prev; if (fix) lastFix = fix; }
    if (fix && (!areaAt || haversine(areaAt, fix) > 300)) { areaAt = fix; area.ensure(fix.lat, fix.lon).then(() => render()); }
    speed = wheel != null ? wheel : fix && fix.speed != null && fix.speed >= 0 ? fix.speed : Math.max(0, dist - prev);
    moving = clock.tick(speed);
    odo = dist;
  }
  pos = dist; lastTickAt = now; live.moving = moving; live.speedNow = speed;
  if (!indoorMode()) {
    // slope comes from your road data only: without it there is no power, never a guess from another method
    const roadG = road ? pathFilter.update(road, fix, stepM) : null;
    const coasting = now - live.tCad < 3000 && !live.cadSensor;
    outPower.update(moving ? speed : 0, ridden, fix && fix.alt != null ? fix.alt : null, roadG ?? 0, road != null && (roadG != null || !moving), coasting);
    if (ref && settings.liveStops) stopWatch(moving, speed, dist);
  }
  // to the watch: the handlebar screen's estimate only (indoors the trainer reports power itself)
  antTx.set(!indoorMode() && !replay && moving ? outPower.p3 : 0);
  wasMoving = moving;
  if (replay) offset = clock.seconds - replay.t;          // the ghost is the original: right with you
  if (indoorMode() && !replay) control(dist, speed);
  if (mode === 'video') video?.onTick();
  dist = pos;                                     // (the video screen may have switched clips)
  if (!moving) { render(); return; }

  if (mode === 'video' && !replay && !S.replay) {
    const watts = demo ? power : links.trainer && now - live.tWatts < 3000 ? live.watts : null;
    video?.recordRider(dist, watts, hr, clock.seconds - offset);
  }
  S.power.push(indoorMode() ? power : null);
  const pNow = indoorMode() ? power : outPower.p3 ?? 0;
  const noSlope = !indoorMode() && outPower.grade == null;
  S.gradeUsed.push(indoorMode() || noSlope ? null : Math.round(outPower.grade * 10000) / 10000); S.gradeSrc.push(indoorMode() || noSlope ? null : 2);
  S.pEst.push(noSlope ? null : Math.round(pNow)); S.work.push((last(S.work) ?? 0) + pNow);
  S.cad.push(indoorMode() || links.cad ? cadence : null); S.hr.push(hr); S.speed.push(speed); S.dist.push(odo); S.wall.push(now);
  if (!S.ridden || S.ridden.length !== S.dist.length - 1) S.ridden = S.dist.slice(0, -1);
  S.ridden.push(ridden);
  const oxFresh = oxOn() && now - live.tOx < 5000;
  for (const k of ['spo2', 'oxPr', 'br', 'setW', 'alpha1', 'alpha1Ok', 'rrArt', 'rr', 'hrB', 'alpha1B', 'alpha1BOk', 'rrB', 'routeLat', 'routeLon', 'routeAlt', 'routeD']) if (!S[k]) S[k] = S.wall.slice(0, -1).map(() => null);   // ride saved by an older version
  // the watts the trainer was last told to hold
  S.setW.push(links.trainer?.control && ctlMode !== 'off' && ctlSent.kind === 'power' ? ctlSent.v : null);
  S.br.push(brFresh() ? Math.round(live.br * 10) / 10 : null);
  S.spo2.push(oxFresh ? live.spo2 : null); S.oxPr.push(oxFresh ? live.oxPr : null);
  const aFresh = alphaFresh();
  S.alpha1.push(aFresh ? Math.round(live.alpha1 * 1000) / 1000 : null); S.alpha1Ok.push(aFresh ? live.alpha1Ok : null);
  S.rrArt.push(aFresh ? Math.round(Math.max(live.alpha1Art, covA.missing ? 1 - covA.share : 0) * 1000) / 1000 : null);   // lost beats count as artifacts in the saved ride
  S.rr.push(live.rrPending.length ? live.rrPending.splice(0).map(v => Math.round(v * 1000) / 1000) : null);
  { const b = live.b, fresh = links.hr2 && now - b.tHr < 3000, aF = links.hr2 && b.alpha1 != null && now - b.tAlpha < 8000;
    S.hrB.push(fresh ? b.hr : null); S.alpha1B.push(aF ? Math.round(b.alpha1 * 1000) / 1000 : null); S.alpha1BOk.push(aF ? b.alpha1Ok : null);
    S.rrB.push(b.rrPending.length ? b.rrPending.splice(0).map(v => Math.round(v * 1000) / 1000) : null); }
  S.lat.push(fix ? fix.lat : null); S.lon.push(fix ? fix.lon : null); S.alt.push(fix && fix.alt != null ? fix.alt : null);
  // Indoors on a reference route: the route's GPS point at your route distance, so the
  // saved .fit lies on the same road as the original ride (compare spot by spot).
  const onRoute = indoorMode() && ref?.hasRoute ? Math.min(dist, ref.total) : null;
  const routePoint = onRoute != null ? ref.latLon(onRoute) : null;
  S.routeLat.push(routePoint ? routePoint[0] : null); S.routeLon.push(routePoint ? routePoint[1] : null);
  S.routeAlt.push(onRoute != null && ref.hasAlt ? ref.at('a', onRoute) : null); S.routeD.push(onRoute);
  if (fix) { trail.push(area.xy(fix.lat, fix.lon)); if (matcher) refTrail.push(matcher.toXY(fix.lat, fix.lon)); }
  if (S.wall.length % 10 === 0) saveRide(S, mode, rideState());   // kept on the phone as you ride
  const t = clock.seconds;
  if (ref) {
    const refSec = t - offset;
    const rd = Math.min(ref.total, ref.distAtTime(refSec));
    S.refDist.push(rd);
    S.gapM.push(dist - rd);
    S.gapS.push(ref.timeAt(Math.min(dist, ref.total)) - refSec);   // + = ahead
    S.refPower.push(ref.hasPower ? ref.at('p', Math.min(dist, ref.total)) : null);
    S.refHr.push(ref.at('hr', Math.min(dist, ref.total)) || null);
    if (dist >= ref.total) { finished = { gapS: ref.totalTime - refSec }; saveRide(S, mode, rideState()); stopTrainer(); autoSaveRide(); openReportAfterCourse(); }
    // handlebar: the ghost drifted too far ahead or behind to race, line it up again
    // (not while a stop is being smoothed out: that puts the old gap back itself)
    else if (!indoorMode() && !stopEp && Math.abs(last(S.gapS)) >= AUTO_RESET_S) resync();
  } else {
    for (const k of ['refDist', 'gapM', 'gapS', 'refPower', 'refHr']) S[k].push(null);
  }
  if (indoorMode()) steps.update(S.power, S.hr);
  render();
}

// You stopped (red light): when you're back up to speed, the gap goes back to
// what it was before you started slowing down.
function stopWatch(moving, speed, dist) {
  const n = S.speed.length;
  if (!moving && wasMoving && !stopEp && n > 25) {
    const prior = S.speed.slice(Math.max(0, n - 40), n - 15).filter(v => v != null).sort((a, b) => a - b);
    const cruise = prior[prior.length >> 1] || 0;
    let j = n - 1;
    while (j > Math.max(0, n - 60) && S.speed[j] < 0.85 * cruise) j--;
    if (cruise > 2 && S.gapS[j] != null) stopEp = { gap: S.gapS[j], cruise, since: null, d0: dist };
  } else if (moving && stopEp) {
    if (stopEp.since == null) { stopEp.since = clock.seconds; stopEp.d0 = dist; }
    if (speed >= 0.85 * stopEp.cruise || clock.seconds - stopEp.since > 45 || dist - stopEp.d0 > 400) {
      offset = stopEp.gap - ref.timeAt(Math.min(dist, ref.total)) + clock.seconds;
      if (!quiet) banner(`Stop smoothed out: gap back to ${sign(stopEp.gap)} s`), setTimeout(() => banner(''), 5000);
      stopEp = null;
    }
  }
}

function rideState() {
  return { open: !finished, running, refName: ref ? ref.name : null, offset, odo, pos, indoorDist: indoor.dist,
    clock: { seconds: clock.seconds, now: clock.now, lastMove: clock.lastMove },
    matcher: matcher ? { dist: matcher.dist, idx: matcher.idx, offRoute: matcher.offRoute } : null };
}

function rebuildRefTrail() {
  refTrail = [];
  if (!matcher || !S) return;
  for (let i = 0; i < S.lat.length; i++) if (S.lat[i] != null) refTrail.push(matcher.toXY(S.lat[i], S.lon[i]));
}

// After a reload (or Chrome closing in the pocket) carry on with the ride you were on.
async function restoreRide() {
  const r = (await listRides())[0];
  if (!r || !r.state || !r.state.open || Date.now() - r.end > 3 * 3600e3) return;
  const st = r.state;
  if (r.mode !== mode) setMode(r.mode);
  const i = st.refName ? refs.findIndex(x => x.name === st.refName) : -1;
  if (i < 0 && st.refName && !pack) { const d = await storedRoadModel().catch(() => null); if (d) useRoadModel(d); }
  if ((ref ? ref.name : null) !== st.refName && !(i < 0 && pack && pack.find(st.refName) >= 0)) selectRef(i);
  newRide();
  const k = i < 0 && st.refName && pack ? pack.find(st.refName) : -1;   // a ride it had changed to by itself
  if (k >= 0) {
    ref = new Reference(pack.profile(k)); refKey = ref.name; $('refName').textContent = ref.name;
    useMatcher(ref, st.pos); autoUsed = true;
  }
  const n = r.S.wall.length;
  for (const k of Object.keys(S)) S[k] = r.S[k] && r.S[k].length === n ? r.S[k] : new Array(n).fill(null);
  if (!r.S.work) { let w = 0; S.work = S.pEst.map(p => (w += p || 0)); }
  Object.assign(clock, st.clock); offset = st.offset; odo = st.odo; pos = st.pos; indoor.dist = st.indoorDist ?? pos;
  if (matcher && st.matcher) Object.assign(matcher, st.matcher);
  trail = []; lastFix = null;
  for (let j = 0; j < n; j++) if (S.lat[j] != null) { trail.push(area.xy(S.lat[j], S.lon[j])); lastFix = { lat: S.lat[j], lon: S.lon[j] }; }
  rebuildRefTrail();
  running = !!st.running;
  if (r.mode === 'ghost' && !links.gps) toggleGps();            // GPS needs no tap; the HR strap does (Bluetooth rule)
  banner(`Carrying on with your ride from ${new Date(r.start).toLocaleTimeString([], { timeStyle: 'short' })}. (☰ → New ride to start a fresh one.)`);
  setTimeout(() => banner(''), 8000);
  render();
}

// Left the reference route: change to another of your rides that goes the way you are going.
// Returns your distance along the new one, or null.
function autoRef(fix, ridden) {
  if (!pack || replay || mode !== 'ghost') return null;
  if (!matcher.offRoute) onGap = last(S.gapS) ?? onGap;
  const trail = autoSwitch.update(fix, ridden, matcher.offRoute);
  if (!trail) return null;
  const end = ref.latLon(ref.total);
  const hit = pack.matches(trail, end).find(h => pack.rides[h.k].name !== ref.name);
  if (!hit) return null;
  const next = new Reference(pack.profile(hit.k));
  switchRef(next, hit.at, next.name);
  offset = clock.seconds - next.timeAt(hit.at) + onGap;        // the time gap carries over
  useMatcher(next, hit.at);
  stopEp = null; autoUsed = true; autoSwitch.reset();
  loadAreaAlong(next); rebuildRefTrail();
  navigator.vibrate?.([150, 100, 150]);
  banner(`You changed route: now racing ${next.name}`); setTimeout(() => banner(''), 8000);
  return hit.at;
}
function useMatcher(r, at) {
  matcher = new RouteMatcher(r); matcher.dist = at; matcher.idx = Math.min(r.n - 2, Math.floor(at / r.prof.step));
  refWork = workProfile(r.prof);
}

// Switch to another route (video clip) at position p on it, e.g. at a junction.
// The ghost is lined up with you there; distance ridden carries on.
function switchRef(newRef, p, key) {
  if (mode === 'video') video?.breakPowerTrace();
  ref = newRef; refKey = key || newRef.name;
  pos = p; indoor.dist = p;
  offset = clock.seconds - newRef.timeAt(p);
  finished = null; ctlSent = { v: null, at: 0 };
  matcher = null;
  $('refName').textContent = ref.name;
  streets = null;
  const want = ref;
  loadStreets(refKey).then(async st => {
    if (ref !== want) return;
    if (st && !st.ways.length && !st.skipped) st = null;           // an empty download from a busy server: try again
    if (!st && navigator.onLine && want.hasRoute) {
      try { st = await downloadStreets(want.prof, { covered: coveredBox }); await saveStreets(refKey, st); } catch (e) { st = null; }
    }
    if (ref === want) { streets = st; render(); }
  });
  render();
}

// What the trainer should do now; sent when it changed enough or every 10 s.
function controlTarget(dist, speed) {
  if (braking) return ctlMode === 'grade' || ctlMode === 'off' || !ref ? { kind: 'grade', v: 0.04 } : { kind: 'power', v: 0 };
  if (ctlMode === 'fixed') return { kind: 'power', v: fixedW };
  if (!ref || finished) return null;
  const d = Math.min(dist, ref.total);
  if (ctlMode === 'ghost' && ref.hasPower) {
    // original power over the next ~2-8 s of road: the R200 needs 2-3 s to respond
    let s = 0;
    for (let k = 2; k <= 8; k++) s += ref.at('p', Math.min(ref.total, d + Math.max(speed, 3) * k));
    return { kind: 'power', v: Math.max(60, Math.min(600, Math.round(s / 7 / 5) * 5)) };
  }
  // stopped (not pedaling): never a descent, or a motorised trainer keeps spinning the flywheel
  if (ctlMode === 'grade') return { kind: 'grade', v: Math.round((live.moving ? ref.gradeFraction(d) : Math.max(0, ref.gradeFraction(d))) * 200) / 200 };
  return null;
}

function control(dist, speed) {
  const c = links.trainer?.control;
  if (!c || (ctlMode === 'off' && !braking) || demo) return;          // Brake works in every mode
  const t = controlTarget(dist, speed);
  if (!t) return;
  const now = Date.now();
  const changed = ctlSent.v === null || ctlSent.kind !== t.kind || Math.abs(t.v - ctlSent.v) >= (t.kind === 'power' ? 5 : 0.005);
  if (!changed && now - ctlSent.at < 10000) return;
  ctlSent = { kind: t.kind, v: t.v, at: now };
  c.apply(t.kind, t.v).then(() => render());
}

function setCtlMode(m) {
  ctlMode = m; store.set('ctlMode', m); ctlSent = { v: null, at: 0 };
  $('ctlMode').value = m;
  if (links.trainer?.control && m !== 'off') control(pos, last(S.speed) ?? 0);
  render();
}

function haversine(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// ------------------------------------------------------------------ render

function render() {
  if (!S || quiet) return;
  const t = clock.seconds;
  const you = ref ? Math.min(pos, ref.total) : null;
  const ghost = ref ? Math.min(ref.total, Math.max(0, ref.distAtTime(t - offset))) : null;
  const gapM = last(S.gapM), gapS = finished ? finished.gapS : last(S.gapS);
  const hr = Date.now() - live.tHr < 5000 ? live.hr : null;
  document.body.classList.toggle('test', isTest());
  const startBtns = [$('btnStart'), $('gStart')];
  for (const b of startBtns) {
    b.textContent = replay && running ? 'Pause' : finished && !S.replay ? 'Finished' : running ? 'Stop' : (S.dist.length && !S.replay ? 'Resume' : 'Start');
    b.classList.toggle('stop', running && !finished);
    b.classList.toggle('primary', !running && !finished);
  }
  // phone while riding: map fills the screen, numbers float on top, top bar hidden
  const ridingNow = !SIMPLE && mode === 'ghost' && running && !finished;
  if (document.body.classList.contains('riding') !== ridingNow) document.body.classList.toggle('riding', ridingNow);
  syncSliders(ghost);
  if (mode === 'trainer') renderTrainer(t, you, ghost, gapM, gapS, hr);
  else if (mode === 'video') video?.render({ t, you, ghost, gapM, gapS, hr });
  else renderGhost(t, you, ghost, gapM, gapS, hr);
}

// A trainer test is a reference with power and no route.
const isTest = () => mode === 'trainer' && !!ref && ref.hasPower && !ref.hasRoute;
let testPlan = null;                             // { ref, watts: planned W for each second }
function renderTest(t, you, hr) {
  const total = ref.timeAt(ref.total);
  if (testPlan?.ref !== ref) testPlan = { ref, watts: Array.from({ length: Math.round(total) }, (_, i) => ref.at('p', ref.distAtTime(i + 0.5))) };
  const done = ref.timeAt(Math.min(you ?? 0, ref.total)), left = finished ? 0 : Math.max(0, total - done);
  $('dElapsed').textContent = fmtTime(S.wall.length ? Math.round((last(S.wall) - S.wall[0]) / 1000) : 0);
  $('dElapsedSub').textContent = 'since Start';
  $('dLeft').textContent = fmtTime(Math.ceil(left));
  $('dLeftSub').textContent = finished ? 'program finished' : !running ? (t ? 'stopped' : 'press Start') : `of ${fmtTime(Math.round(total))}`;
  const p3 = avgLast(S.power, 3), fresh = Date.now() - live.tPower < 3000;
  $('dPow').textContent = running && p3 != null ? Math.round(p3) : fresh ? Math.round(live.power ?? 0) : '–';
  const setW = last(S.setW);
  $('dPowSub').textContent = !left ? '' : running && setW != null ? `set ${setW} W` : `plan ${Math.round(testPlan.watts[Math.min(testPlan.watts.length - 1, Math.floor(done))])} W`;
  const cad = Date.now() - live.tCad < 3000 ? Math.round(live.cadSensor ?? 0) : fresh && live.cadence != null ? Math.round(live.cadence) : null;
  $('dCad').textContent = cad ?? '–';
  $('dHr').textContent = hr ?? (links.hr && live.contact === false ? 'no contact' : '–');
  $('dHrSub').textContent = 'bpm';
  $('dBr').textContent = brFresh() ? Math.round(live.br) : '–';
  $('dBrSub').textContent = brFresh() ? 'estimate from H10 ECG' : Date.now() - live.tEcg > 3000 ? 'needs H10 ECG' : live.ecgLong.length < 3900 ? 'collecting…' : 'no clear rhythm';
  const a = alphaOn() && alphaFresh() ? live.alpha1 : null;
  $('dAlpha').textContent = a == null ? '–' : a.toFixed(2);
  $('dAlpha').className = 'v' + (a == null ? '' : a >= 0.75 ? ' a-green' : a >= 0.5 ? ' a-amber' : ' a-red') + (a != null && !live.alpha1Ok ? ' a-weak' : '');
  $('dAlphaSub').textContent = a != null && !live.alpha1Ok ? 'unreliable' : '';
  const span = testPlan.watts.length;
  D.drawSeries($('dCadC'), S.cad, { span, color: D.C.text, empty: 'Cadence' });
  D.drawSeries($('dPowC'), S.power, { span, color: D.C.power, plan: testPlan.watts, set: S.setW, empty: 'Power', pad: 20 });
  D.drawSeries($('dHrC'), S.hr, { span, color: D.C.hr, right: { values: S.br || [], color: D.C.accent }, empty: 'Heart rate' });
  D.drawAlphaTrace($('dAlphaC'), S, { window: span, note: `whole test, ${Math.round(span / 60)} min` });   // same time axis as the others
  D.drawScatter($('dScatterC'), S.power, S.hr, S.power.length - 1, { avg: avgWin, zones: alphaCrossings(S.hr, S.alpha1, S.alpha1Ok) });
}

function renderTrainer(t, you, ghost, gapM, gapS, hr) {
  const p3 = avgLast(S.power, 3);
  const fresh = Date.now() - live.tPower < 3000;
  $('tPower').textContent = running && p3 != null ? Math.round(p3) : fresh ? Math.round(live.power ?? 0) : '–';
  $('tHr').textContent = hr ?? (links.hr && live.contact === false ? 'no contact' : '–');
  $('tCad').textContent = fresh && live.cadence != null ? Math.round(live.cadence) : '–';
  const ox = oxNow();
  $('tOxTile').style.display = oxOn() ? '' : 'none';
  renderAlpha();
  $('tSpo2').textContent = ox.spo2 ?? '–';
  $('tSpo2').className = 'v' + (ox.spo2 == null ? '' : ox.spo2 >= 94 ? '' : ox.spo2 >= 90 ? ' warn' : ' bad');
  $('tSpo2Sub').textContent = ox.spo2 == null ? (oxOn() ? 'finger in?' : '%') : `% · pulse ${ox.pr ?? '–'}` + (ox.pi ? ` · PI ${ox.pi.toFixed(1)}` : '');
  $('tSpeed').textContent = S.speed.length ? (last(S.speed) * 3.6).toFixed(1) : '–';
  $('tTime').textContent = fmtTime(t);
  $('tState').textContent = !running ? (t ? 'stopped' : 'press Start') : finished ? 'reference distance reached' : clock.now - clock.lastMove > 3 ? 'paused' : 'riding';
  // where you are on the route (after a fast forward that differs from what you've ridden)
  const ridden = last(S.dist) ?? 0;
  $('tDist').textContent = ((you ?? ridden) / 1000).toFixed(2);
  const rp = last(S.refPower), rh = last(S.refHr);
  const ctl = links.trainer?.control;
  const ghostTxt = ref && ref.hasPower && rp != null ? `ghost ${Math.round(rp)} W${ref.prof.powerEstimated ? ' (est.)' : ''}` : '';
  let ctlTxt = '';
  if (ctlMode !== 'off') {
    if (!links.trainer) ctlTxt = 'connect the trainer';
    else if (!ctl) ctlTxt = 'trainer has no FTMS control';
    else ctlTxt = ctl.message || (running ? 'waiting…' : 'press Start');
  }
  $('tPowerRef').textContent = ctlTxt ? ctlTxt + (ghostTxt && ctlMode !== 'ghost' ? ' · ' + ghostTxt : '') : ghostTxt;
  $('tPowerRef').className = 'sub' + (ctl && ctl.last && !ctl.last.ok ? ' bad' : '');
  $('fixedRow').style.display = ctlMode === 'fixed' ? 'flex' : 'none';
  $('fixedW').textContent = `${fixedW} W`;
  $('tHrRef').textContent = rh ? `ghost ${Math.round(rh)} bpm` : '';
  $('tSpeedRef').textContent = ref && you != null ? `ghost ${ref.speedIcon}${ref.at('v', you).toFixed(1)} km/h` : 'km/h on the route';
  $('tDistRef').textContent = ref ? `of ${(ref.total / 1000).toFixed(2)} km` + (you != null && Math.abs(you - ridden) > 50 ? ` · ridden ${(ridden / 1000).toFixed(2)}` : '') : 'km';
  const g = $('tGap');
  if (ref && finished) {
    g.innerHTML = `${sign(gapS)}<span class="unit">s</span>`; g.className = 'v ' + (gapS >= 0 ? 'good' : 'bad');
    $('tGapS').textContent = `final: ${gapS >= 0 ? 'faster' : 'slower'} than the original`;
  } else if (ref && gapM != null) {
    g.innerHTML = `${sign(gapM)}<span class="unit">m</span>`; g.className = 'v ' + gapClass(gapM);
    $('tGapS').textContent = `${sign(gapS)} s ${gapS >= 0 ? 'ahead' : 'behind'}`;
  } else { g.textContent = '–'; g.className = 'v'; $('tGapS').textContent = ref ? '' : 'no reference'; }

  if (isTest()) return renderTest(t, you, hr);
  const team = ref ? teamAt(t) : [];
  D.drawRoute($('map'), ref, { you, ghost, view: mapView, span: 400, done: you ?? 0, streets: mapStreets(), team });
  $('mapHome').classList.toggle('show', D.isPanned($('map')));
  D.drawElevation($('elev'), ref, you, ghost, team);
  D.drawScatter($('scatter'), S.power, S.hr, S.power.length - 1, { avg: avgWin, zones: alphaCrossings(S.hr, S.alpha1, S.alpha1Ok) });
  D.drawTrace($('trace'), S, { window: traceWin });
  const st = steps.steps, sum = steps.summary();
  D.drawStepFit($('stepfit'), S, st[st.length - 1]);
  const pair = (a, b, u) => a == null && b == null ? '–' : `${a == null ? '–' : Math.round(a)} / ${b == null ? '–' : Math.round(b)} ${u}`;
  $('sDelay').textContent = pair(sum.upDelay, sum.downDelay, 's');
  $('sTau').textContent = pair(sum.upTau, sum.downTau, 's');
  $('sHrr').textContent = sum.hrr60 == null ? '–' : `${Math.round(sum.hrr60)} bpm`;
  $('sCount').textContent = `${sum.n} step${sum.n === 1 ? '' : 's'}, ${sum.good} with R² ≥ 0.8 · medians · first-order fit with delay`;
}

// The canvas for track and dots lies exactly over the handlebar map.
function placeTop() {
  const top = $('gTop'), m = $('gmap').getBoundingClientRect(), g = $('ghost').getBoundingClientRect();
  Object.assign(top.style, { left: `${m.left - g.left}px`, top: `${m.top - g.top}px`, width: `${m.width}px`, height: `${m.height}px` });
  return top;
}

function renderGhost(t, you, ghost, gapM, gapS, hr) {
  const g = $('gGap');
  const free = !ref;                              // riding without a reference: speed, distance, map around you
  document.body.classList.toggle('free', free);
  if (free) {
    const sp = last(S.speed), km = (last(S.ridden) ?? 0) / 1000;
    g.innerHTML = running && sp != null ? `${(sp * 3.6).toFixed(1)}<span class="unit">km/h</span>` : '–'; g.className = 'gapbig';
    $('gGapS').textContent = running || t ? `${km.toFixed(2)} km · ${fmtTime(t)}` : 'free ride: tap Start (or load a reference ride to race it)';
  } else if (ref && finished) {
    g.innerHTML = `${sign(gapS)}<span class="unit">s</span>`; g.className = 'gapbig ' + (gapS >= 0 ? 'good' : 'bad');
    $('gGapS').textContent = `finished ${gapS >= 0 ? 'ahead of' : 'behind'} the original`;
  } else if (ref && gapM != null) {
    g.innerHTML = `${sign(gapM)}<span class="unit">m</span>`; g.className = 'gapbig ' + gapClass(gapM);
    $('gGapS').textContent = `${sign(gapS)} s ${gapS >= 0 ? 'ahead' : 'behind'}`;
  } else {
    g.textContent = '–'; g.className = 'gapbig';
    $('gGapS').textContent = !ref ? 'load a reference ride' : running ? 'waiting for you to move' : 'press Start at the start of the route';
  }
  D.drawGapGauge($('gauge'), ref ? gapM : null);
  const top = placeTop();
  $('gHr').textContent = hr ?? (links.hr && live.contact === false ? 'no contact' : '–');
  const rh = last(S.refHr);
  $('gHrRef').textContent = rh ? `ghost ${Math.round(rh)}` + (hr ? ` (${sign(hr - rh)})` : '') : '';
  const p3 = indoorMode() ? avgLast(S.power, 3) : outPower && running ? outPower.p3 : null;
  $('gPow').textContent = p3 != null ? Math.round(p3) : '–';
  // what the number is made from, so a missing road file is never silent
  const slope = outPower?.grade;
  $('gPowSrc').textContent = indoorMode() ? '' : !road ? 'NO ROAD DATA' : !running ? 'road data loaded'
    : slope == null ? 'finding road…' : `${slope > 0.005 ? 'uphill' : slope < -0.005 ? 'downhill' : 'flat'} ${Math.abs(slope * 100).toFixed(0)} %`;
  $('gPowRef').textContent = ref && ref.hasPower && you != null ? `ghost ${Math.round(ref.at('p', Math.min(you, ref.total)))}` : '';
  if (ref && refWork && you != null && ghost != null && running) {
    const wAt = d => interpW(Math.min(d, ref.total));
    const gapK = (wAt(you) - wAt(ghost)) / 1000;            // + = ahead: work the ghost still has to do to get to you
    const used = ((last(S.work) ?? 0) - wAt(you)) / 1000;     // + = you've used more than the original to get here
    $('gWork').textContent = `work ${sign1(gapK)} kJ · used ${sign1(used)} kJ`;
  } else $('gWork').textContent = '';
  const sp = last(S.speed);
  $('gSpeedLabel').textContent = free ? 'Average km/h' : 'Speed km/h' + (Date.now() - live.tWheel < 3000 ? ' · wheel' : '');
  $('gSpeed').textContent = free ? (t > 0 ? ((last(S.ridden) ?? 0) / t * 3.6).toFixed(1) : '–') : sp != null && running ? (sp * 3.6).toFixed(1) : '–';
  $('gSpeedRef').textContent = ref && you != null ? `ghost ${ref.speedIcon}${ref.at('v', you).toFixed(1)}` + (ref.hasPower ? ` · ${Math.round(ref.at('p', you))} W` : '') : '';
  $('gTime').textContent = fmtTime(t);
  const cadNow = Date.now() - live.tCad < 3000 ? live.cadSensor : null;
  $('gCad').textContent = links.cad ? `${cadNow ?? '–'} rpm` : '';
  const oxG = oxNow();
  { const a = alphaOn() && alphaFresh() ? live.alpha1 : null, g = $('gAlpha');   // DFA alpha1 on the handlebar screen
    g.textContent = alphaOn() ? `α1 ${a == null ? '–' : a.toFixed(2)}` : '';
    g.style.color = a == null ? '' : a >= 0.75 ? '#4AE858' : a >= 0.5 ? '#FFD866' : '#E8524A'; g.style.opacity = a != null && !live.alpha1Ok ? 0.55 : 1; }
  { const c = $('gAlphaTrace'), on = alphaOn() && S.alpha1.some(v => v != null); c.classList.toggle('on', on); if (on) D.drawAlphaTrace(c, S, { window: 600, compact: true }); }   // α1 history over the map
  $('gOx').textContent = oxOn() ? `SpO2 ${oxG.spo2 ?? '–'} %` : '';
  $('gDist').textContent = `${((last(S.ridden) ?? 0) / 1000).toFixed(2)} km`;
  $('gLeft').textContent = ref ? `${(Math.max(0, ref.total - (you ?? 0)) / 1000).toFixed(2)} km to go` : '';
  $('gOff').style.display = matcher && matcher.offRoute ? 'block' : 'none';
  const riding = document.body.classList.contains('riding');
  // moved the map with a finger: back to you 20 s after letting go while riding
  const gm = $('gmap');
  if (riding && D.isPanned(gm) && Date.now() - gm._pv.at > 20000) D.resetPan(gm);
  $('zHome').classList.toggle('show', D.isPanned(gm));
  if (free) {
    const f = Date.now() - live.tFix < 10000 ? live.fix : lastFix;
    const me = f ? area.xy(f.lat, f.lon) : null;
    // heading from your last ~20 m of track
    if (me && trail.length > 1) {
      for (let i = trail.length - 1; i >= 0; i--) {
        const dx = me[0] - trail[i][0], dy = me[1] - trail[i][1];
        if (Math.hypot(dx, dy) > 20) { heading = Math.atan2(dx, dy); break; }
      }
    }
    D.drawFreeMap($('gmap'), area.streets, { you: me, heading, trail, span: riding ? ghostSpan * 1.3 : ghostSpan,
      anchor: riding ? 0.64 : 0.72, top, labelZone: riding ? [0.3, 0.7] : null, note: links.gps ? '' : 'Tap GPS to see where you are' });
    return;
  }
  // before the ride, with GPS: where you are, the route start and the nearest
  // point of the route (to find the start, or the best place to join the route)
  const fixNow = Date.now() - live.tFix < 10000 ? live.fix : null;
  if (!running && !t && fixNow && matcher) {
    const [mx, my] = matcher.toXY(fixNow.lat, fixNow.lon);
    const nr = matcher.nearest(mx, my, 0, ref.n);
    const P = ref.prof, f = nr ? (nr.dist - P.d[nr.i]) / Math.max(1e-6, P.d[nr.i + 1] - P.d[nr.i]) : 0;
    const near = nr ? { x: P.x[nr.i] + f * (P.x[nr.i + 1] - P.x[nr.i]), y: P.y[nr.i] + f * (P.y[nr.i + 1] - P.y[nr.i]) } : null;
    const toStart = Math.hypot(mx - P.x[0], my - P.y[0]);
    const fmtD = m => m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
    $('gGapS').textContent = toStart <= 40 ? 'You are at the start: press Start'
      : nr && nr.off <= 40 ? `On the route at km ${(nr.dist / 1000).toFixed(1)} · start ${fmtD(toStart)} away`
      : `Start ${fmtD(toStart)} away` + (nr && nr.dist > 100 && nr.off < toStart - 50 ? ` · route ${fmtD(nr.off)} away (at km ${(nr.dist / 1000).toFixed(1)})` : '');
    D.drawRoute($('gmap'), ref, { view: 'locate', streets: mapStreets(), me: { x: mx, y: my, acc: fixNow.acc, near: nr && nr.off > 15 ? near : null }, anchor: 0.78, top });
    return;
  }
  D.drawRoute($('gmap'), ref, { you: you ?? 0, ghost, view: 'follow', span: riding ? ghostSpan * 1.3 : ghostSpan, done: you ?? 0, streets: mapStreets(), trail: refTrail, team: teamAt(clock.seconds),
    top, anchor: riding ? 0.64 : 0.78, labelZone: riding ? [0.3, 0.7] : null });
}

// ------------------------------------------------------------------ actions

// ------------------------------------------------------------------ fast forward
// Move the ghost and team together. "me too" also moves the indoor rider.
function jumpGhostTo(d, moveMe) {
  if (!ref) return;
  d = Math.max(0, Math.min(ref.total, d));
  if (replay) { replay.t = ref.timeAt(d); moveMe = true; }
  offset = clock.seconds - ref.timeAt(d);
  if (moveMe && indoorMode()) {
    if (mode === 'video' && d !== pos) video?.breakPowerTrace();
    indoor.dist = d; pos = d; lastTickAt = Date.now();
  }
  if (S.gapM.length) { S.gapM[S.gapM.length - 1] = pos - d; S.gapS[S.gapS.length - 1] = ref.timeAt(Math.min(pos, ref.total)) - ref.timeAt(d); }
  finished = null;
  ctlSent = { v: null, at: 0 };
  render();
}
function syncSliders(ghost) {
  for (const b of document.querySelectorAll('.ffplay')) {
    b.textContent = replay && running ? '⏸' : '▶';
    b.title = replay && running ? 'Pause the original ride' : 'Play the original ride';
    b.setAttribute('aria-label', b.title);
  }
  const el = $('ffT');
  if (el.matches(':active') || el.dataset.drag) return;
  el.disabled = !ref;
  el.value = ref && ghost != null ? Math.round(1000 * ghost / ref.total) : 0;
  $('ffTl').textContent = ref && ghost != null ? `${(ghost / 1000).toFixed(2)} km` : '';
}
for (const b of document.querySelectorAll('.ffplay')) b.onclick = togglePlay;
const trainerSeek = $('ffT');
trainerSeek.addEventListener('input', () => {
  trainerSeek.dataset.drag = '1';
  if (ref) $('ffTl').textContent = `${(trainerSeek.value / 1000 * ref.total / 1000).toFixed(2)} km`;
});
trainerSeek.addEventListener('change', () => {
  delete trainerSeek.dataset.drag;
  if (ref) jumpGhostTo(trainerSeek.value / 1000 * ref.total, trainerSeek.parentElement.querySelector('.ffMe').checked);
});

// ------------------------------------------------------------------ team rides
// More rides of the same route as extra ghosts (dots on the map and the
// elevation profile). The numbers stay those of the reference ghost.
// Stored per reference name: { name, color, d: [ref distance per moving second] }.
function teamOf(r = ref) { return r ? (store.get('teams', {})[r.name] || []) : []; }
function saveTeam(list, r = ref) { const all = store.get('teams', {}); all[r.name] = list; return store.set('teams', all); }
// positions of the team at moving time t (same clock and Reset-gap offset as the ghost)
function teamAt(t) {
  const sec = t - offset;
  return teamOf().map(m => ({ d: Math.min(ref.total, memberAt(m, sec)), color: m.color, name: m.name }));
}

function showTeam() {
  const box = $('teamList'); box.innerHTML = '';
  $('teamRef').textContent = ref ? ref.name : 'none: load a reference ride first';
  const team = teamOf();
  if (!team.length) box.innerHTML = '<p class="muted">No team rides yet.</p>';
  team.forEach((m, k) => {
    const row = document.createElement('div'); row.className = 'cliprow';
    row.innerHTML = `<span class="swatch" style="background:${m.color}"></span><div><b>${m.name}</b><br><span class="muted">${fmtTime(m.d.length - 1)} moving, ${(m.d[m.d.length - 1] / 1000).toFixed(2)} km of the route</span></div>`;
    const del = document.createElement('button'); del.textContent = 'Remove';
    del.onclick = () => { const t = teamOf(); t.splice(k, 1); saveTeam(t); showTeam(); render(); };
    row.append(del); box.appendChild(row);
  });
}
async function addTeamFiles(files) {
  if (!ref) return;
  const msgs = [];
  for (const file of files) {
    try {
      let buf = await file.arrayBuffer();
      if (/\.zip$/i.test(file.name) || new Uint8Array(buf, 0, 2).join() === '80,75') buf = await fitFromZip(buf);
      const name = file.name.replace(/\.(fit|zip)$/i, '');
      const P = profileFromFit(buf, { rider, name });
      const laid = layOnRoute(ref, P, { smoothStops: settings.ironStops });
      const team = teamOf().filter(m => m.name !== name);
      const used = new Set(team.map(m => m.color));
      team.push({ name, color: TEAM_COLORS.find(c => !used.has(c)) || TEAM_COLORS[team.length % TEAM_COLORS.length], d: laid.d });
      if (!saveTeam(team)) throw new Error('not enough storage on this device');
      msgs.push(`${name}: added`);
    } catch (e) { msgs.push(`<span class="err">${file.name}: ${e.message}</span>`); }
  }
  $('teamInfo').innerHTML = msgs.join('<br>');
  $('teamFile').value = '';
  showTeam(); render();
}

// Work vs the ghost at your spot (kJ), for any route (also video clips):
// used = your energy so far minus the original rider's at the same distance.
const workCache = new WeakMap();
function workVsGhost(you) {
  if (!ref || !ref.hasPower || you == null || !running || replay) return null;
  if (!workCache.has(ref)) workCache.set(ref, workProfile(ref.prof));
  const W = workCache.get(ref), st = ref.prof.step, d = Math.min(you, ref.total);
  const i = Math.max(0, Math.min(W.length - 2, Math.floor(d / st))), f = Math.max(0, Math.min(1, (d - ref.prof.d[i]) / st));
  const wr = (W[i] + (W[i + 1] - W[i]) * f) / 1000;
  return { used: (last(S.work) ?? 0) / 1000 - wr, ref: wr };
}

function interpW(d) {
  const st = ref.prof.step, i = Math.max(0, Math.min(refWork.length - 2, Math.floor(d / st)));
  const f = Math.max(0, Math.min(1, (d - ref.prof.d[i]) / st));
  return refWork[i] + (refWork[i + 1] - refWork[i]) * f;
}
function sign1(x) { return (x >= 0 ? '+' : '−') + Math.abs(x).toFixed(1); }

function stopTrainer() { setBrake(false); links.trainer?.control?.stop(); ctlSent = { v: null, at: 0 }; }
function setBrake(on) {
  braking = on;
  for (const b of [$('btnBrake')]) b.classList.toggle('on', on);
  ctlSent = { v: null, at: 0 };
  if (on && indoorMode()) control(pos, indoor.speed);
  render();
}
function toggleBrake() { if (indoorMode()) setBrake(!braking); }

// ▶ Play / ⏸: the original ride plays by itself (video, map, numbers) from
// the ghost's position; no trainer control, nothing saved.
function togglePlay() {
  if (!ref) { banner('Load a reference ride (or a ride video) first.'); return; }
  if (replay) {
    replay = null; running = false;
    live.tPower = live.tHr = 0;
    render();
    return;
  }
  if (running) toggleStart();                     // your own ride stops (kept in My rides) and the original plays
  const from = Math.min(ref.total - 1, Math.max(0, ref.distAtTime(clock.seconds - offset)));
  if (S.wall.length || finished) newRide();
  S.replay = true;
  replay = { t: ref.timeAt(from) };
  indoor.dist = from; pos = from; finished = null;
  stopTrainer();
  running = true;
  banner('Playing the original ride (no trainer control, not saved). ⏸ to pause; Start begins your own ride.');
  setTimeout(() => banner(''), 6000);
  render();
}

function toggleStart() {
  if (replay && running) { togglePlay(); return; }                                // Stop during a replay = pause it
  if (finished && !S.replay) return;
  if (S.replay) { replay = null; running = false; const at = pos; newRide(); indoor.dist = at; pos = at; offset = -ref.timeAt(at); }   // your own ride from where the replay was
  running = !running;
  if (!running) { saveRide(S, mode, rideState()); stopTrainer(); autoSaveRide(); }
  else if (links.hr || links.trainer || links.cad) autoRaw();
  mediaHold(running);
  render();
}

function resync() {
  if (!ref || !running) return;
  const dist = Math.min(pos, ref.total);
  offset = clock.seconds - ref.timeAt(dist);
  if (S.gapM.length) { S.gapM[S.gapM.length - 1] = 0; S.gapS[S.gapS.length - 1] = 0; }
  navigator.vibrate?.(150);
  render();
}

const connecting = new Set();                     // a second tap must not start a second connection
async function bt(key, connect, btn, onData, showAll = false, quiet = false) {
  if (!bluetoothAvailable()) { banner('Bluetooth needs Chrome and an https:// address (Android, Mac or Windows; not iPhone).'); return; }
  // tapping a connected sensor disconnects it, and it stays off
  if (links[key]) { links[key].close(); links[key] = null; btn.dataset.state = 'off'; btn.textContent = btn.dataset.label; autoBt.forget(key); return; }
  if (connecting.has(key)) return;
  if (!quiet) autoBt.cancel(key);
  connecting.add(key);
  try {
    if (!quiet) banner('');
    links[key] = await connect(onData, s => { btn.dataset.state = s; }, showAll);
    autoRaw();
    autoBt.remember(key, links[key].device);
    btn.title = links[key].name + (links[key].protocol ? ` (${links[key].protocol})` : '');
    btn.textContent = links[key].name;
  } catch (e) {
    btn.dataset.state = 'off';
    links[key] = null;
    if (!quiet && e.name !== 'NotFoundError') banner(`${btn.textContent}: ${e.message} — make sure no other device (watch, phone, trainer app) is using it over Bluetooth, then tap again.`);
  } finally { connecting.delete(key); }
}

function toggleGps() {
  const btn = $('btnGps');
  if (links.gps) { links.gps.close(); links.gps = null; btn.dataset.state = 'off'; btn.textContent = 'GPS'; return; }
  btn.dataset.state = 'connecting';
  links.gps = startGps(fix => {
    live.fix = fix; live.tFix = Date.now();
    raw.add({ lat: fix.lat, lon: fix.lon, gps_acc_m: fix.acc, alt_m: fix.alt });
    btn.dataset.state = fix.acc <= 25 ? 'connected' : 'connecting';
    btn.textContent = `GPS ±${Math.round(fix.acc)} m`;
  }, err => { btn.dataset.state = 'lost'; banner('GPS: ' + err); });
}

function toggleDemo() {
  if (demo || demoGps) { demo = null; demoGps = null; banner(''); render(); return; }
  if (indoorMode()) demo = new DemoRider();
  else if (ref && ref.hasRoute) demoGps = new DemoGps(ref);
  else { banner('Demo for the handlebar screen needs a reference ride with a route.'); return; }
  banner('Demo data — not from your sensors.');
}

// Fake GPS that rides the reference route a little faster than the original.
class DemoGps {
  constructor(r) { this.ref = r; this.d = 0; this.t = 0; this.hr = 110; }
  next() {
    this.t++;
    const v = Math.max(0, this.ref.at('v', this.d) / 3.6 * (1.04 + 0.08 * Math.sin(this.t / 50)));
    this.d = Math.min(this.ref.total, this.d + v);
    const [x, y] = this.ref.xy(this.d), P = this.ref.prof;
    const lat = P.lat0 + (y + (Math.random() - 0.5) * 6) / 110540, lon = P.lon0 + (x + (Math.random() - 0.5) * 6) / (111320 * Math.cos(P.lat0 * Math.PI / 180));
    this.hr += (this.ref.at('hr', this.d) + 3 - this.hr) / 20;
    live.hr = Math.round(this.hr); live.tHr = Date.now();
    return { lat, lon, acc: 5, speed: v };
  }
}

function csvText(S, stepList = []) {
  const n = S.dist.length;
  const head = 'moving_s,clock,power_w,heart_rate,cadence,speed_kmh,distance_m,ghost_distance_m,gap_m,gap_s,ghost_power_w,ghost_hr,lat,lon,spo2,ox_pulse,dfa_alpha1,rr_artifact_pct,heart_rate_strap2,dfa_alpha1_strap2,power_est_w,altitude_m,grade_used_pct,grade_source';
  const rows = [head];
  const f = (v, d = 0) => v == null ? '' : Number(v).toFixed(d);
  for (let i = 0; i < n; i++) {
    rows.push([i + 1, new Date(S.wall[i]).toISOString(), f(S.power[i]), f(S.hr[i]), f(S.cad[i]), f(S.speed[i] * 3.6, 1), f(S.ridden?.[i] ?? S.dist[i], 1),
      f(S.refDist[i], 1), f(S.gapM[i], 1), f(S.gapS[i], 1), f(S.refPower[i]), f(S.refHr[i]), f(S.lat[i], 6), f(S.lon[i], 6), f(S.spo2?.[i]), f(S.oxPr?.[i]), f(S.alpha1?.[i], 3), S.rrArt?.[i] == null ? '' : f(S.rrArt[i] * 100, 1), f(S.hrB?.[i]), f(S.alpha1B?.[i], 3),
      f(S.power[i] == null ? S.pEst?.[i] : null), f(S.alt?.[i], 1), S.gradeUsed?.[i] == null ? '' : f(S.gradeUsed[i] * 100, 2), S.gradeSrc?.[i] == null ? '' : ['altitude', 'route', 'map'][S.gradeSrc[i]]].join(','));
  }
  if (stepList.length) {
    rows.push('', 'step_at_s,direction,from_w,to_w,delay_s,tau_s,amplitude_bpm,r2,hrr60_bpm');
    for (const s of stepList) rows.push([s.t, s.up ? 'up' : 'down', f(s.pre), f(s.post), s.delay, f(s.tau, 1), f(s.A, 1), f(s.r2, 3), f(s.hrr60, 1)].join(','));
  }
  return rows.join('\n') + '\n';
}
function saveCsv() {
  if (!S.dist.length) { banner('Nothing recorded yet.'); return; }
  download(new Blob([csvText(S, steps.steps)], { type: 'text/csv' }), 'csv');
}

function download(blob, ext) { downloadFor(S, mode, ext, blob); }

function rideFileName(S2, m, ext) {
  const d = new Date(S2.wall[0]), p2 = v => String(v).padStart(2, '0');
  return `RideDisplay_${m}_${String(d.getFullYear()).slice(2)}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}.${ext}`;
}
function downloadFor(S2, m, ext, blob) {
  const a = document.createElement('a');
  const name = rideFileName(S2, m, ext);
  // octet-stream: Android Chrome saves it as is; the link stays valid for 10 min
  // in case Chrome first asks whether to download it
  a.href = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' })); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 600000);
  banner(`Saved to Downloads: ${name} (Files app → Downloads, or Chrome ⋮ → Downloads)`); setTimeout(() => banner(''), 8000);
}
// Android: send the file straight to Drive, mail, … with the share sheet
async function shareFile(S2, m, ext, blob) {
  const file = new File([blob], rideFileName(S2, m, ext), { type: 'application/octet-stream' });
  try { await navigator.share({ files: [file], title: file.name }); }
  catch (e) { if (e.name !== 'AbortError') downloadFor(S2, m, ext, blob); }
}

function saveFit() {
  if (!S.dist.length) { banner('Nothing recorded yet.'); return; }
  try { download(new Blob([buildFit(S, { indoor: indoorMode() })], { type: 'application/vnd.ant.fit' }), 'fit'); }
  catch (e) { banner('FIT: ' + e.message); }
}

// ------------------------------------------------------------------ reference dialog

function fillRefList() {
  const sel = $('refList');
  sel.innerHTML = '';
  sel.innerHTML = '<option value="-1">No reference (free ride)</option>';
  refs.forEach((r, i) => { const o = document.createElement('option'); o.value = i; o.textContent = r.name; sel.appendChild(o); });
  if (routes.length) {
    const g = document.createElement('optgroup'); g.label = 'Routes (built in, .gpx)';
    routes.forEach((r, i) => { const o = document.createElement('option'); o.value = 'route:' + i; o.textContent = '＋ ' + r.name; o.title = r.note || ''; g.appendChild(o); });
    sel.appendChild(g);
  }
  if (tests.length) {
    const g = document.createElement('optgroup'); g.label = 'Trainer tests (built in)';
    tests.forEach((t, i) => { const o = document.createElement('option'); o.value = 'test:' + i; o.textContent = '＋ ' + t.name; o.title = t.note || ''; g.appendChild(o); });
    sel.appendChild(g);
  }
  if (library.length) {
    const g = document.createElement('optgroup'); g.label = 'Rides: this computer and synthetic demos';
    library.forEach((t, i) => { const o = document.createElement('option'); o.value = 'lib:' + i; o.textContent = '＋ ' + t.name; o.title = t.note || ''; g.appendChild(o); });
    sel.appendChild(g);
  }
  sel.value = String(Math.max(-1, Math.min(refs.length - 1, store.get('refIndex', 0))));
}

// Rides kept next to the app on this computer (local-library/index.json + .fit files, not in git).
let library = [];
// local-library/ is yours (not in git); demo-rides/ are synthetic rides of a made-up rider that ship with the app
for (const dir of ['local-library/', 'demo-rides/']) {
  fetch(dir + 'index.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : []).then(list => {
    if (!Array.isArray(list)) return;
    library.push(...list.map(r => ({ ...r, dir })));
    if ($('dlgRef').open) fillRefList();
  }).catch(() => {});
}
// The course: the programmed power over time, kept apart from the reference ride, so the
// power plot can always show the program, whichever past ride you ride against.
let course = null;                               // { name, file, raw: watts per second, refName }
async function setCourse(c, refName) {
  try {
    const res = await fetch('workouts/' + encodeURIComponent(c.file));
    if (!res.ok) throw new Error(`Could not load ${c.file}.`);
    course = { name: c.name, file: c.file, raw: programSeconds(await res.arrayBuffer()), refName: refName ?? ref?.name };
    store.set('course', { file: c.file, name: c.name, refName: course.refName });
  } catch (e) { course = null; banner(e.message); }
  render();
}
async function pickCourse(c, rideEntry) {
  if (rideEntry) await loadLibrary(library.findIndex(r => r.file === rideEntry.file)); else await loadTest(tests.findIndex(t => t.file === c.file));
  await setCourse(c);
  $('refInfo').textContent = '';
}
{ const saved = store.get('course', null); if (saved) setCourse(saved, saved.refName); }
async function loadLibrary(i) {
  const t = library[i];
  if (!t) return;
  $('refInfo').textContent = `Loading ${t.name}…`;
  try {
    const res = await fetch((t.dir || 'local-library/') + encodeURIComponent(t.file));
    if (!res.ok) throw new Error(`Could not load ${t.file}.`);
    $('refUntil').value = '';
    await loadRefFile(new File([await res.blob()], t.name + '.fit'));
  } catch (e) { $('refInfo').innerHTML = `<span class="err">${e.message}</span>`; fillRefList(); }
}

// Routes that come with the app (routes/index.json + .gpx files): pick one
// and it becomes a reference, its ghost riding at the power set in the dialog.
let routes = [];
fetch('routes/index.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : []).then(list => {
  routes = Array.isArray(list) ? list : [];
  if ($('dlgRef').open) fillRefList();
}).catch(() => {});

async function loadRoute(i) {
  const r = routes[i];
  if (!r) return;
  $('refInfo').textContent = `Loading ${r.name}…`;
  try {
    const res = await fetch('routes/' + encodeURIComponent(r.file));
    if (!res.ok) throw new Error(`Could not load ${r.file} (offline?).`);
    await loadRefFile(new File([await res.blob()], r.file));
  } catch (e) { $('refInfo').innerHTML = `<span class="err">${e.message}</span>`; fillRefList(); }
}

// Trainer tests that come with the app (workouts/index.json + .fit files):
// the ride is named as listed and its reminder is shown in the dialog.
let tests = [];
fetch('workouts/index.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : []).then(list => {
  tests = Array.isArray(list) ? list : [];
  if ($('dlgRef').open) fillRefList();
}).catch(() => {});

async function loadTest(i) {
  const t = tests[i];
  if (!t) return;
  $('refInfo').textContent = `Loading ${t.name}…`;
  try {
    const res = await fetch('workouts/' + encodeURIComponent(t.file));
    if (!res.ok) throw new Error(`Could not load ${t.file} (offline?).`);
    $('refUntil').value = '';                    // a test is always ridden whole
    await loadRefFile(new File([await res.blob()], t.name + '.fit'));
  } catch (e) { $('refInfo').innerHTML = `<span class="err">${e.message}</span>`; fillRefList(); }
}

// Stretches ridden back and forth in the current reference: show each on a
// small map and cut it out (or keep it) when you say so.
function showTurnBacks() {
  const box = $('refTurns'); box.innerHTML = '';
  const i = +$('refList').value, r = refs[i];
  if (!r || !r.prof.x) return;
  for (const tb of findTurnBacks(r.prof)) {
    if ((r.prof.kept || []).includes(tb.d0)) continue;
    const div = document.createElement('div'); div.className = 'turnback';
    div.innerHTML = `<b>Back and forth at ${(tb.d0 / 1000).toFixed(2)} km</b>: the ride turns around, goes ${tb.back} m back and turns again (${Math.round(tb.d1 - tb.d0)} m in all, red on the map). Cut it out so the ghost rides straight through?`;
    const cv = document.createElement('canvas'); cv.className = 'tbmap'; div.appendChild(cv);
    const row = document.createElement('div'); row.className = 'row';
    const cut = document.createElement('button'); cut.className = 'primary'; cut.textContent = 'Cut it out';
    cut.onclick = () => { r.prof = cutTurnBack(r.prof, tb); store.set('refs', refs); selectRef(i); };
    const keep = document.createElement('button'); keep.textContent = 'Keep it';
    keep.onclick = () => { r.prof.kept = [...(r.prof.kept || []), tb.d0]; store.set('refs', refs); showTurnBacks(); banner(''); };
    row.append(keep, cut); div.appendChild(row); box.appendChild(div);
    requestAnimationFrame(() => D.drawTurnBack(cv, r.prof, tb));
  }
}

function showRefInfo(extra = '') {
  const el = $('refInfo');
  if (!ref) { el.textContent = extra; return; }
  const test = tests.find(t => t.name === ref.name);
  if (test) extra = `<b>Before you start:</b> ${test.note}` + (extra ? `<br>${extra}` : '');
  const P = ref.prof;
  const pw = ref.hasPower ? Math.round(P.p.reduce((a, b) => a + b, 0) / P.p.length) : null;
  el.innerHTML = `<b>${ref.name}</b>: ${(ref.total / 1000).toFixed(2)} km, ${fmtTime(ref.totalTime)} moving` +
    (pw != null ? `, average ${pw} W${P.powerEstimated ? ' (estimated)' : ''}` : ', no power') +
    (P.planned ? `<br>Planned route (.gpx, no times): the ghost rides it at a steady ${P.plannedWatts} W, between 6 and 50 km/h. No heart rate to compare.` : '') +
    (ref.hasRoute ? '' : ', <span class="err">no GPS route</span>') + (refNote ? `<br>${refNote}` : '') + (streetsNote ? `<br>${streetsNote}` : '') + (extra ? `<br>${extra}` : '');
  showTurnBacks();
}

async function loadRefFile(file) {
  try {
    let buf = await file.arrayBuffer();
    const untilKm = parseFloat($('refUntil').value) || null;
    const base = file.name.replace(/\.(fit|zip|gpx)$/i, '');
    const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(buf.byteLength, 2000)));
    let prof;
    if (/\.gpx$/i.test(file.name) || /<gpx[\s>]/i.test(head)) {
      const watts = Math.max(50, Math.min(600, parseFloat($('refWatts').value) || 160));
      store.set('gpxWatts', watts);
      prof = profileFromGpx(new TextDecoder().decode(buf), { untilKm, rider, watts, name: base });
      prof.name = base + (prof.planned ? ` @ ${watts} W` : '') + (untilKm ? ` (to ${untilKm} km)` : '');
    } else {
      if (/\.zip$/i.test(file.name) || new Uint8Array(buf, 0, 2).join() === '80,75') buf = await fitFromZip(buf);
      prof = profileFromFit(buf, { untilKm, rider, name: base + (untilKm ? ` (to ${untilKm} km)` : '') });
    }
    await addRef(prof);
  } catch (e) {
    $('refInfo').innerHTML = `<span class="err">${e.message}</span>`;
  }
  $('refFile').value = '';
}

async function addRef(prof) {
  {
    refs = refs.filter(r => r.name !== prof.name);
    refs.unshift({ name: prof.name, prof: compact(prof) });
    while (refs.length > 6) refs.pop();
    let saved = store.set('refs', refs);
    while (!saved && refs.length > 1) { refs.pop(); saved = store.set('refs', refs); }
    fillRefList();
    selectRef(0);
    $('refList').value = '0';
    showRefInfo(saved ? '' : '<span class="err">Could not save it on this device (storage full); it works until you reload.</span>');
    await getStreets();
  }
}

// ------------------------------------------------------------------ my rides, offline map

async function showRides() {
  const box = $('ridesList');
  box.innerHTML = '<p class="muted">Loading…</p>';
  $('dlgRides').showModal();
  const rides = await listRides();
  box.innerHTML = rides.length ? '' : '<p class="muted">No rides yet. Rides are kept here automatically while you ride.</p>';
  for (const r of rides) {
    const row = document.createElement('div');
    row.className = 'cliprow riderow';
    const when = new Date(r.start).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    row.innerHTML = `<div><b>${when}</b><br><span class="muted">${(r.dist / 1000).toFixed(2)} km · ${fmtTime(r.seconds)} · ${r.mode === 'ghost' ? 'outdoor' : 'indoor'}</span></div>`;
    const fitBtn = document.createElement('button'); fitBtn.textContent = 'Save FIT';
    fitBtn.onclick = () => downloadFor(r.S, r.mode, 'fit', new Blob([buildFit(r.S, { indoor: r.mode !== 'ghost' })], { type: 'application/vnd.ant.fit' }));
    row.append(fitBtn);
    const csvBtn = document.createElement('button'); csvBtn.textContent = 'Save CSV';           // per-second table with heart rate and DFA α1
    csvBtn.onclick = () => downloadFor(r.S, r.mode, 'csv', new Blob([csvText(r.S)], { type: 'text/csv' }));
    row.append(csvBtn);
    if (navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.fit')] })) {
      const sh = document.createElement('button'); sh.textContent = 'Share';
      sh.onclick = () => shareFile(r.S, r.mode, 'fit', buildFit(r.S, { indoor: r.mode !== 'ghost' }));
      row.append(sh);
    }
    if (r.hasGps) {
      const refBtn = document.createElement('button'); refBtn.className = 'primary'; refBtn.textContent = 'Use as reference';
      refBtn.onclick = async () => {
        try {
          const bytes = buildFit(r.S, { indoor: false });
          const prof = profileFromFit(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), { rider, name: `My ride ${when}` });
          await addRef(prof);
          if (running) toggleStart();
          newRide();                                   // the ride you were on is kept in My rides
          $('dlgRides').close(); banner(`Reference: My ride ${when}. Go to its start and tap Start to race it.`);
        } catch (e) { banner('Could not use it: ' + e.message); }
      };
      row.append(refBtn);
    }
    const del = document.createElement('button'); del.textContent = 'Delete';
    del.onclick = async () => { await deleteRide(r.id); row.remove(); };
    row.append(del);
    box.appendChild(row);
  }
}

async function showArea() {
  $('dlgArea').showModal();
  const n = await countTiles();
  $('areaInfo').textContent = n ? `${n} map squares (about 2 × 2 km each) stored on this phone.` : 'No offline map stored yet.';
}
async function getArea(km) {
  const f = live.fix || lastFix;
  if (!f) {
    if (!links.gps) toggleGps();
    $('areaInfo').textContent = 'Waiting for GPS… tap again when the GPS dot is green.';
    return;
  }
  if (!navigator.onLine) { $('areaInfo').textContent = 'No internet: do this at home on Wi-Fi.'; return; }
  $('areaInfo').textContent = 'Downloading…';
  const r = await downloadArea(f.lat, f.lon, km, (done, total, failed, note) => {
    $('areaInfo').textContent = `Downloading streets: ${done} of ${total} squares${failed ? `, ${failed} failed` : ''}… ${note || ''}` +
      ' (the free map server can be slow: keep this screen open; the nearest streets come first)';
    area.ensure(f.lat, f.lon, false).then(() => render());
  });
  $('areaInfo').textContent = `Done: streets within ${km} km stored on this phone${r.failed ? ` (${r.failed} squares failed: tap again later to fill them in)` : ''}.`;
  areaAt = null; area.tiles.clear(); area.ensure(f.lat, f.lon, false).then(() => render());
}

// A stretch of route whose 500 m surroundings are all in the saved area map
// (☰ → Download map around me) needs no streets of its own.
async function coveredBox(box) {
  const keys = tilesInBox(box);
  return (await storedTiles(keys)).size === keys.length;
}

// The saved area map along the whole route, from the device only (no download),
// so the route maps can show it under the route's own streets.
async function loadAreaAlong(r) {
  const P = r.prof, coslat = Math.cos(P.lat0 * Math.PI / 180), k = Math.max(1, Math.round(2000 / P.step));
  for (let i = 0; i < r.n; i += k) {
    if (ref !== r) return;
    await area.ensure(P.lat0 + P.y[i] / 110540, P.lon0 + P.x[i] / (coslat * 111320), false);
  }
  if (ref === r) render();
}

// Streets for the route maps: the saved area map (moved into the route's
// metres) with the route's own streets (500 m either side) on top.
let mergedKey = null, merged = null;
function mapStreets() {
  if (!ref || !ref.hasRoute) return streets;
  const key = `${ref.name}|${area.version}|${streets ? streets.ways.length : -1}`;
  if (key === mergedKey) return merged;
  mergedKey = key;
  const o = area.origin, P = ref.prof;
  let extra = [];
  if (o && area.ways.length) {
    const cr = Math.cos(P.lat0 * Math.PI / 180), fx = cr / o.cos;
    const ox = (o.lon - P.lon0) * cr * 111320, oy = (o.lat - P.lat0) * 110540;
    extra = area.ways.map(w => {
      const p = new Array(w.p.length);
      for (let i = 0; i < w.p.length; i += 2) { p[i] = Math.round(ox + w.p[i] * fx); p[i + 1] = Math.round(oy + w.p[i + 1]); }
      return { c: w.c, n: w.n, area: w.area, dim: true, p, b: [Math.round(ox + w.b[0] * fx), Math.round(oy + w.b[1]), Math.round(ox + w.b[2] * fx), Math.round(oy + w.b[3])] };
    });
  }
  const own = streets ? streets.ways : [];
  merged = own.length || extra.length ? { ways: [...extra, ...own].sort((a, b) => b.c - a.c) } : null;
  return merged;
}

async function getStreets() {
  if (!ref || !ref.hasRoute) return;
  const want = ref;
  streetsNote = 'Streets: downloading from OpenStreetMap…'; showRefInfo();
  try {
    const st = await downloadStreets(want.prof, { covered: coveredBox,
      onProgress: (d, n) => { if (ref === want && n > 6) { streetsNote = `Streets: downloading from OpenStreetMap… ${Math.round(100 * d / n)} %`; showRefInfo(); } } });
    await saveStreets(want.name, st).catch(() => {});
    if (ref === want) {
      streets = st;
      streetsNote = `Streets within 500 m of the route: ${st.ways.length} downloaded and saved on this device` +
        (st.skipped ? ` (${st.skipped} of ${st.boxes} stretches already in your saved map)` : '') + '.';
    }
  } catch (e) {
    if (ref === want) streetsNote = `<span class="err">Streets: could not download (${e.message}). Connect to the internet and tap “Download streets”.</span>`;
  }
  showRefInfo(); render();
}

// ------------------------------------------------------------------ wiring

const onHrData = d => {
  live.contact = d.contact;
  if (d.contact === false) { live.hr = null; return; }      // strap off: no reading, not a stale one
  live.hr = d.hr; live.tHr = Date.now();
  raw.add({ hr: d.hr });
  hrLog.a.push({ t: live.tHr, hr: d.hr }); if (hrLog.a.length > BEAT_CAP) hrLog.a.shift();
  const nowA = Date.now();
  for (const rr of d.rr || []) {
    raw.add({ rr_s: rr });                                 // the raw recording keeps what the strap sent
    if (!ddA.accept(rr, nowA)) continue;                   // a repeat of the previous interval: not a new beat
    dfa.add(rr, live.tRr = (live.tRr || 0) + rr);          // beat clock: sum of the R-R intervals
    covA.add(rr, nowA);
    beats.a.push({ at: Date.now(), rr }); if (beats.a.length > BEAT_CAP) beats.a.shift();
    live.rrPending.push(rr); if (live.rrPending.length > 30) live.rrPending.shift();
  }
  if (d.rr && d.rr.length) { live.alpha1 = dfa.value; live.alpha1Art = dfa.artifact; live.alpha1Ok = dfa.reliable && !covA.missing; live.tAlpha = Date.now(); tellLoss('a', covA); }
};
// once per ride and strap: say that beats are not arriving
function tellLoss(w, cov) {
  if (lossTold[w] || !cov.missing) return;
  lossTold[w] = true;
  banner(`Strap ${w.toUpperCase()} is losing beats (${Math.round(cov.share * 100)} % arrive): its α1 reads too high.` + (w === 'a' ? ' Connect another strap first, such as the Polar H10.' : ''));
  setTimeout(() => banner(''), 15000);
}
// the second strap (worn at the same time): same processing, own state, recorded as hr_b / rr_b_s in the raw log
const onHr2Data = d => {
  const b = live.b;
  b.contact = d.contact;
  if (d.contact === false) { b.hr = null; return; }
  b.hr = d.hr; b.tHr = Date.now();
  raw.add({ hr_b: d.hr });
  hrLog.b.push({ t: b.tHr, hr: d.hr }); if (hrLog.b.length > BEAT_CAP) hrLog.b.shift();
  const nowB = Date.now();
  for (const rr of d.rr || []) {
    raw.add({ rr_b_s: rr });
    if (!ddB.accept(rr, nowB)) continue;
    dfaB.add(rr, b.tRr = (b.tRr || 0) + rr);
    covB.add(rr, nowB);
    b.rrPending.push(rr); if (b.rrPending.length > 30) b.rrPending.shift();
    beats.b.push({ at: Date.now(), rr }); if (beats.b.length > BEAT_CAP) beats.b.shift();
  }
  if (d.rr && d.rr.length) { b.alpha1 = dfaB.value; b.alpha1Art = dfaB.artifact; b.alpha1Ok = dfaB.reliable && !covB.missing; b.tAlpha = Date.now(); tellLoss('b', covB); }
};
// Polar H10 ECG: kept for the ECG view, recorded in the raw log
const onEcgData = f => {
  const now = Date.now();
  if (live.ecgEnd && f.tEnd > live.ecgEnd) {                                       // real sample rate from the strap's clock
    const fs = f.samples.length * 1000 / (f.tEnd - live.ecgEnd);
    if (fs > 100 && fs < 160) live.ecgFs += (fs - live.ecgFs) * 0.1;
  }
  if (now - live.tEcg > 3000) live.ecgLong.length = 0;          // after a drop-out: no stitching
  live.ecgEnd = f.tEnd; live.tEcg = now;
  live.ecgLong.push(...f.samples);
  if (live.ecgLong.length > 7800) live.ecgLong.splice(0, live.ecgLong.length - 7800);   // 60 s
  raw.ecg(f.samples, live.ecgFs, now);
  live.ecg.push(...f.samples);
  if (live.ecg.length > 1300) live.ecg.splice(0, live.ecg.length - 1300);
};
// breathing rate from the last minute of H10 ECG, every 5 s
function updateBreath(now) {
  if (now - live.brAt < 5000 || now - live.tEcg > 3000) return;
  live.brAt = now;
  const r = breathRate(live.ecgLong, live.ecgFs);
  // shown only when two estimates in a row agree: a lone peak in noise is not a breath
  if (r && live.brLast != null && Math.abs(r.brpm - live.brLast) <= 4) { live.br = r.brpm; live.tBr = now; }
  live.brLast = r ? r.brpm : null;
}
const brFresh = () => live.br != null && Date.now() - live.tBr < 12000;
const alphaFresh = () => live.alpha1 != null && Date.now() - (live.tAlpha || 0) < 8000;
const alphaOn = () => !!(links.hr || demo);
const onCadData = d => {
  if (d.crank) { live.cadSensor = d.cadence; live.tCad = Date.now(); raw.add({ cadence: d.cadence }); }
  else if (d.wheel && !live.cadWarned) { live.cadWarned = true; banner('This sensor is in speed mode. For speed, connect it with Wheel; for cadence, switch it to cadence mode (CYCPLUS: green light) and mount it on the crank.'); }
};
const onWheelData = d => {
  if (d.wheel) {
    const circ = (rider.wheelMm || 2105) / 1000;
    live.wheelV = d.wheelRps * circ; live.wheelM += d.wheelRevs * circ; live.tWheel = Date.now();
    if (!indoorMode()) raw.add({ speed_kmh: Math.round(live.wheelV * 36) / 10 });
  } else if (d.crank && !live.wheelWarned) { live.wheelWarned = true; banner('This sensor is in cadence mode. Switch it to speed mode (CYCPLUS: blue light) and mount it on a wheel hub.'); }
};
// DFA alpha1 tile + panel
function renderAlpha() {
  const on = alphaOn(), a = alphaFresh() ? live.alpha1 : null;
  $('tAlphaTile').style.display = on ? '' : 'none';
  document.querySelector('.board').classList.toggle('alpha', on);
  if (!on) return;
  const v = $('tAlpha');
  v.textContent = a == null ? '–' : a.toFixed(2);
  v.className = 'v' + (a == null ? '' : a >= 0.75 ? ' a-green' : a >= 0.5 ? ' a-amber' : ' a-red') + (a != null && !live.alpha1Ok ? ' a-weak' : '');
  const src = links.hr?.ecg || demo && !links.hr ? 'H10 ECG' : 'R-R only';
  $('tAlphaSub').textContent = a == null ? (dfa.beats.length ? `collecting… ${Math.round(dfa.beats.length / 1.2)} s of R-R` : 'needs R-R from a strap')
    : `${covA.missing ? `${Math.round((1 - covA.share) * 100)} % of beats missing` : `${Math.round(live.alpha1Art * 100)} % artifacts`} · ${src}${live.alpha1Ok ? '' : ' · unreliable'}`;
  D.drawAlphaTrace($('alphaTrace'), S, { window: traceWin });
  D.drawAlphaPower($('alphaPow'), S);
}
// Two straps at once: pair the beats, show the differences
let strapTimer = null, strapCache = null;
// the beats / heart rates of a strap: this visit's, or (after a reload) from the raw recording if it was on
const beatList = w => {
  if (beats[w].length) return beats[w];
  const dd = new RrDedupe();                                // from the raw recording: drop the repeats the strap sent
  return raw.series(w === 'a' ? 'rr_s' : 'rr_b_s').filter(p => dd.accept(p.v, p.at)).map(p => ({ at: p.at, rr: p.v }));
};
const hrList = w => hrLog[w].length ? hrLog[w] : raw.series(w === 'a' ? 'hr' : 'hr_b').map(p => ({ t: p.at, hr: p.v }));
function strapResult(win) {
  const A = beatList('a'), B = beatList('b');
  const key = `${A.length}/${B.length}`;
  if (strapCache && strapCache.key === key) return strapCache;
  const r = alignStraps(A, B);
  strapCache = { key, r, stats: strapStats(r) };
  return strapCache;
}
function drawWatch() {
  const note = $('stWatchNote'), tab = $('stWatchTab');
  if (!watchData) { tab.innerHTML = ''; D.drawHrTraces($('stWatchC'), []); return; }
  const W = watchData.samples, fmt = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (!W.length) { note.textContent = `${watchData.name}: no heart rate in this file.`; tab.innerHTML = ''; return; }
  const rows = [], sets = [{ color: '#FFB347', label: 'watch', pts: W.map(p => [p.t, p.hr]) }];
  let any = false;
  for (const [w, label, color] of [['a', 'A', '#55D6C2'], ['b', 'B', '#D86CFF']]) {
    const ref = hrList(w);
    if (!ref.length) continue;
    sets.push({ color, label: `strap ${label}`, pts: ref.map(p => [p.t, p.hr]) });
    const c = compareHr(W, ref);
    const name = (w === 'a' ? links.hr?.name : links.hr2?.name) || `strap ${label}`;
    rows.push(c ? `<tr><td>${label} ${esc(name)}</td><td>${c.n} s</td><td>${c.lag} s</td><td>${c.mean > 0 ? '+' : ''}${c.mean.toFixed(1)}</td><td>${c.sd.toFixed(1)}</td><td>${c.mae.toFixed(1)}</td><td>${c.within5.toFixed(0)} %</td><td>${c.r == null ? '–' : c.r.toFixed(3)}</td></tr>`
      : `<tr><td>${label} ${esc(name)}</td><td colspan="7">no common time with the watch (watch ${fmt(watchData.samples[0].t)}–${fmt(W[W.length - 1].t)}, strap ${fmt(ref[0].t)}–${fmt(ref[ref.length - 1].t)})</td></tr>`);
    if (c) any = true;
  }
  note.textContent = `${watchData.name}: ${W.length} heart-rate values, ${fmt(W[0].t)}–${fmt(W[W.length - 1].t)}.${watchData.hasHrv ? ' The file also has R-R intervals (the watch was logging a strap\'s HRV): that is the strap\'s data, not the wrist sensor\'s.' : ''} Lag = how many seconds the watch is behind the strap (found by best fit); bias = watch minus strap.`;
  tab.innerHTML = rows.length ? '<tr><th>vs</th><th>common</th><th>lag</th><th>bias bpm</th><th>SD</th><th>mean abs</th><th>within 5</th><th>r</th></tr>' + rows.join('') : '<tr><td>No strap heart rate yet: connect a strap (or load the raw recording).</td></tr>';
  D.drawHrTraces($('stWatchC'), sets);
}
function showStraps() {
  const dlg = $('dlgStraps');
  const nameA = links.hr?.name || 'strap A', nameB = links.hr2?.name || 'strap B';
  const draw = () => {
    const a = beatList('a'), b = beatList('b'), now = Date.now(), win = +$('stWindow').value;
    const fresh = (x, t) => x != null && now - t < 5000;
    const cell = (v, d = 0, u = '') => v == null ? '–' : v.toFixed(d) + u;
    $('stNote').textContent = !links.hr2 ? 'Connect the second strap first (☰ → Second HR strap). Wear both straps, start the raw recording if you want the full data, and ride or sit still for a few minutes.' :
      `A = ${nameA}${links.hr?.ecg ? ' (ECG)' : ''}, B = ${nameB}${links.hr2?.ecg ? ' (ECG)' : ''}. α1 of each strap comes from its own beats.`;
    $('stTab').innerHTML = `<tr><th></th><th>A ${esc(nameA)}</th><th>B ${esc(nameB)}</th></tr>
      <tr><td>Heart rate</td><td>${cell(fresh(live.hr, live.tHr) ? live.hr : null)}</td><td>${cell(fresh(live.b.hr, live.b.tHr) ? live.b.hr : null)}</td></tr>
      <tr><td>Beats received</td><td>${a.length}</td><td>${b.length}</td></tr>
      <tr><td>Time covered by intervals</td><td>${cell(covA.share == null ? null : covA.share * 100, 0, ' %')}</td><td>${cell(covB.share == null ? null : covB.share * 100, 0, ' %')}</td></tr>
      <tr><td>Repeated intervals ignored</td><td>${ddA.dropped}</td><td>${ddB.dropped}</td></tr>
      <tr><td>DFA α1</td><td>${cell(alphaFresh() ? live.alpha1 : null, 2)}</td><td>${cell(live.b.alpha1 != null && now - live.b.tAlpha < 8000 ? live.b.alpha1 : null, 2)}</td></tr>
      <tr><td>Artifacts in the α1 window</td><td>${cell(alphaFresh() ? live.alpha1Art * 100 : null, 1, ' %')}</td><td>${cell(live.b.alpha1 != null ? live.b.alpha1Art * 100 : null, 1, ' %')}</td></tr>`;
    drawWatch();
    if (a.length < 20 || b.length < 20) { $('stStats').textContent = 'Pairing starts when both straps have sent about 20 beats.'; D.drawStrapDiff($('stDiffC'), [], { t0: 0, t1: 1 }); D.drawStrapAlpha($('stAlphaC'), S.alpha1, S.alpha1B || []); return; }
    const { r, stats: st } = strapResult(win);
    $('stStats').innerHTML = `<b>Beats paired:</b> ${st.paired} of ${Math.max(st.nA, st.nB)} (${cell(st.pairedPct, 1, ' %')}) · only in A: ${st.onlyA} · only in B: ${st.onlyB} · intervals that differ by more than 150 ms (a beat missed or added): ${st.mismatched}<br>
      <b>Interval B − A:</b> mean ${cell(st.mean, 1, ' ms')}, spread (SD) ${cell(st.sd, 1, ' ms')}, 95 % of beats within ${cell(st.p95, 1, ' ms')}, largest ${cell(st.max, 0, ' ms')} · clock shift between the straps ${(st.shift * 1000).toFixed(0)} ms`;
    const tEnd = r.pairs.length ? r.pairs[r.pairs.length - 1].t : 0;
    D.drawStrapDiff($('stDiffC'), r.pairs, win ? { t0: tEnd - win, t1: tEnd } : { t0: r.pairs[0]?.t ?? 0, t1: tEnd });
    D.drawStrapAlpha($('stAlphaC'), S.alpha1, S.alpha1B || [], { window: win || 36000 });
  };
  dlg.showModal(); draw();
  clearInterval(strapTimer); strapTimer = setInterval(() => { if (!dlg.open) { clearInterval(strapTimer); return; } draw(); }, 2000);
  $('stWindow').onchange = draw;
}
$('mStraps').onclick = () => { $('dlgMenu').close(); showStraps(); };
$('stClose').onclick = () => $('dlgStraps').close();
$('stWatchBtn').onclick = () => $('stWatchFile').click();
$('stWatchFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try { const w = watchHr(await f.arrayBuffer()); watchData = { name: f.name, samples: w.samples, hasHrv: w.hasHrv }; drawWatch(); }
  catch (err) { $('stWatchNote').textContent = `Could not read ${f.name}: ${err.message}`; }
};
$('stCsvBtn').onclick = () => {
  if (beatList('a').length < 20 || beatList('b').length < 20) { banner('Nothing to save yet: both straps need to have sent beats.'); return; }
  const csv = pairsCsv(strapResult().r, (links.hr?.name || 'A').replace(/[^\w]+/g, '_'), (links.hr2?.name || 'B').replace(/[^\w]+/g, '_'));
  download(new Blob([csv], { type: 'text/csv' }), 'csv');
};

// ECG strip dialog (Polar H10)
let ecgRaf = null;
function showEcg() {
  $('dlgEcg').showModal();
  const draw = () => {
    if (!$('dlgEcg').open) { ecgRaf = null; return; }
    const x = live.ecg, fs = live.ecgFs, fresh = Date.now() - live.tEcg < 3000;
    $('ecgNote').textContent = fresh ? `Polar H10 ECG, ${fs.toFixed(1)} Hz measured. Yellow dots = R peaks, red = interval more than 20 % off its neighbours (counted as artifact).`
      : 'No ECG. Only a Polar H10 streams ECG (an H9 or HRM strap sends R-R only). Wet the electrodes and wear the strap snugly.';
    D.drawEcg($('ecgScreen'), x, ecgPeaks(x, fs), fs, 6);
    ecgRaf = requestAnimationFrame(draw);
  };
  if (!ecgRaf) ecgRaf = requestAnimationFrame(draw);
}
$('tEcgView').onclick = $('gAlpha').onclick = showEcg;
$('ecgClose').onclick = () => $('dlgEcg').close();

// pulse oximeter: readings ~1/s, waveform several times a second
const oxOn = () => !!(links.ox || demo);
function oxNow() {
  const fresh = oxOn() && Date.now() - live.tOx < 5000;
  return { spo2: fresh ? live.spo2 : null, pr: fresh ? live.oxPr : null, pi: fresh ? live.oxPi : null };
}
const onOxData = d => {
  live.oxHex.push(d.hex); if (live.oxHex.length > 6) live.oxHex.shift();
  if (d.kind === 'reading') { live.spo2 = d.spo2; live.oxPr = d.pr; live.oxPi = d.pi; live.tOx = Date.now(); raw.add({ spo2: d.spo2, ox_pulse: d.pr, pi: d.pi }); }
  else if (d.kind === 'wave') {
    raw.wave(d.wave, d.beat);
    live.oxWave.push(...d.wave); if (live.oxWave.length > 300) live.oxWave.splice(0, live.oxWave.length - 300);
    if (d.beat) live.oxBeat = Date.now();
  }
};
let oxRaf = null, oxShowHex = false;
function showOx() {
  rawStatus();
  $('dlgOx').showModal();
  const draw = () => { if (!$('dlgOx').open) { oxRaf = null; return; } drawOx(); oxRaf = requestAnimationFrame(draw); };
  if (!oxRaf) oxRaf = requestAnimationFrame(draw);
}
// looks like the device: SpO2 in yellow, pulse in cyan, pulse bar, pleth wave
function drawOx() {
  const c = $('oxScreen'), dpr = window.devicePixelRatio || 1;
  const W = c.clientWidth, H = c.clientHeight;
  if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
  const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  const ox = oxNow(), Y = '#FFD200', C = '#19C8FF';
  const big = Math.min(H * 0.38, W * 0.16);
  const col = (x, label, v, color) => {               // small label on top, big number below it
    g.fillStyle = color; g.textBaseline = 'alphabetic';
    g.font = `600 ${Math.round(big * 0.2)}px system-ui, sans-serif`; g.textAlign = 'left';
    g.fillText(label, x, big * 0.28);
    g.font = `700 ${Math.round(big)}px system-ui, sans-serif`; g.fontVariantNumeric = 'tabular-nums';
    g.fillText(v ?? '--', x, big * 1.2);
  };
  col(W * 0.04, '%SpO₂', ox.spo2, Y);
  col(W * 0.44, 'PR bpm', ox.pr, C);
  // pulse bar (height follows the waveform) and a heart that flashes on each beat
  const wv = live.oxWave, cur = wv.length ? wv[wv.length - 1] : 0;
  const bx = W * 0.88, bw = W * 0.05, bh = big * 1.1, by = big * 0.1, n = 10;
  const lit = Math.round(Math.min(1, cur / 100) * n);
  for (let i = 0; i < n; i++) { g.fillStyle = i < lit ? C : '#0A2A36'; g.fillRect(bx, by + bh - (i + 1) * bh / n + 2, bw, bh / n - 4); }
  g.fillStyle = Date.now() - live.oxBeat < 250 ? '#FF4D4D' : '#3A1010';
  g.font = `${Math.round(big * 0.3)}px system-ui`; g.textAlign = 'center'; g.fillText('♥', bx + bw / 2, by + bh + big * 0.35);
  // PI
  g.fillStyle = Y; g.font = `600 ${Math.round(big * 0.22)}px system-ui, sans-serif`; g.textAlign = 'left';
  g.fillText(`PI ${ox.pi != null ? ox.pi.toFixed(1) + ' %' : '--'}`, W * 0.04, big * 1.6);
  if (!oxOn()) { g.fillStyle = '#888'; g.textAlign = 'right'; g.fillText('not connected', W * 0.8, big * 1.6); }
  else if (Date.now() - live.tOx > 5000) { g.fillStyle = '#888'; g.textAlign = 'right'; g.fillText('no reading – finger in?', W * 0.8, big * 1.6); }
  // pleth waveform along the bottom
  const top = big * 1.75, h = H - top - 8;
  if (wv.length > 1 && h > 20) {
    let lo = Infinity, hi = -Infinity;
    for (const v of wv) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const span = Math.max(10, hi - lo);
    g.strokeStyle = C; g.lineWidth = 2; g.beginPath();
    wv.forEach((v, i) => { const x = W * i / 299, y = top + h - (v - lo) / span * h; i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.stroke();
  }
  $('oxHex').textContent = oxShowHex ? live.oxHex.join('\n') : '';
  $('oxNote').style.display = oxOn() && Date.now() - live.tOx < 5000 ? 'none' : '';
}
const onTrainerData = d => {
  if (d.power != null) { live.power = live.watts = d.power; live.tWatts = Date.now(); }
  if (d.cadence != null) live.cadence = d.cadence;
  live.speed = d.speed ?? null; live.tPower = Date.now();
  raw.add({ power: d.power, cadence: d.cadence, speed_kmh: d.speed });
  if (d.hr && Date.now() - live.tHr > 5000) { live.hr = d.hr; live.tHr = Date.now(); }
};
const connectHr = (d, st, all) => connectHeartRate(d, st, all, onEcgData);   // a Polar H10 also streams ECG
$('btnHr').onclick = () => bt('hr', connectHr, $('btnHr'), onHrData);
const connectHr2 = async (d, st, all) => {               // the other strap: not the one already connected as strap 1
  const l = await connectHeartRate(d, st, all, onEcgData);
  if (links.hr && l.device?.id && l.device.id === links.hr.device?.id) { l.close(); throw new Error('that is the same strap as HR strap 1: choose the other one'); }
  return l;
};
const toggleHr2 = async () => {
  if (!links.hr && !links.hr2) { banner('Connect the first HR strap (HR at the top) before the second.'); return; }
  await bt('hr2', connectHr2, $('btnHr2'), onHr2Data);
  $('btnHr2').style.display = links.hr2 ? '' : 'none';
  render();
};
$('btnHr2').onclick = toggleHr2;
$('mHr2').onclick = () => { $('dlgMenu').close(); toggleHr2(); };
$('btnTrainer').onclick = () => bt('trainer', connectTrainer, $('btnTrainer'), onTrainerData);
$('btnGps').onclick = toggleGps;
$('btnCad').onclick = () => bt('cad', connectCadence, $('btnCad'), onCadData);
$('btnWheel').onclick = () => bt('wheel', connectWheel, $('btnWheel'), onWheelData);
$('mAllWheel').onclick = () => { $('dlgMenu').close(); if (links.wheel) { links.wheel.close(); links.wheel = null; } bt('wheel', connectWheel, $('btnWheel'), onWheelData, true); };
$('mAllCad').onclick = () => { $('dlgMenu').close(); if (links.cad) { links.cad.close(); links.cad = null; } bt('cad', connectCadence, $('btnCad'), onCadData, true); };
$('btnOx').onclick = () => bt('ox', connectOximeter, $('btnOx'), onOxData);
$('mAllOx').onclick = () => { $('dlgMenu').close(); if (links.ox) { links.ox.close(); links.ox = null; } bt('ox', connectOximeter, $('btnOx'), onOxData, true); };
// ------------------------------------------------------------ connect again by themselves

const AUTO = () => ({
  hr: [connectHr, $('btnHr'), onHrData], hr2: [connectHr2, $('btnHr2'), onHr2Data], trainer: [connectTrainer, $('btnTrainer'), onTrainerData],
  cad: [connectCadence, $('btnCad'), onCadData], wheel: [connectWheel, $('btnWheel'), onWheelData], ox: [connectOximeter, $('btnOx'), onOxData],
});
const autoBt = new AutoConnect({
  bluetooth: navigator.bluetooth, store,
  onWaiting: (key, on) => { const btn = AUTO()[key]?.[1]; if (btn && !links[key]) btn.dataset.state = on ? 'waiting' : 'off'; },
  connect: async (key, device) => {
    const [connect, btn, onData] = AUTO()[key];
    if (links[key]) return true;
    if (connecting.has(key) || (key === 'hr2' && !links.hr)) return false;      // the second strap comes after the first
    presetDevice(device);
    await bt(key, connect, btn, onData, false, true);
    presetDevice(null);
    if (!links[key]) btn.dataset.state = 'waiting';
    else if (key === 'hr2') { btn.style.display = ''; render(); }
    return !!links[key];
  },
});
$('mAutoBt').onclick = () => {
  $('dlgMenu').close();
  if (!autoBt.available) { banner('To connect sensors by themselves, open chrome://flags in Chrome, set "Experimental Web Platform features" and "Use the new permissions backend for Web Bluetooth" to Enabled, restart Chrome, then connect each sensor once.'); return; }
  const names = Object.values(autoBt.remembered).map(r => r.name || 'unnamed');
  banner(names.length ? `Connected again by themselves when they power up: ${names.join(', ')}. Tap a connected sensor to stop that.` : 'Connect each sensor once; from then on it connects by itself.');
};
$('mAutoBt').textContent = autoBt.available ? 'Sensor auto-connect: on' : 'Sensor auto-connect: needs a Chrome setting';
if (bluetoothAvailable()) autoBt.start().catch(() => {});

$('tOxView').onclick = $('gOx').onclick = showOx;
$('mOx').onclick = () => { $('dlgMenu').close(); showOx(); };
$('oxClose').onclick = () => $('dlgOx').close();
$('oxHexBtn').onclick = () => { oxShowHex = !oxShowHex; };

// raw recording (oximeter screen and menu)
function rawStatus() {
  const on = raw.on, n = raw.count;
  for (const b of [$('oxRec'), $('mRaw')]) { b.textContent = on ? '■ Stop raw recording' : '● Record raw data'; b.classList.toggle('stop', on); }
  const txt = !raw.rec ? 'Raw recording: every sensor value as it arrives (oximeter waveform, each SpO2 reading, each heart beat), moving or not.'
    : `Raw recording ${on ? 'running' : 'stopped'}: ${fmtTime(Math.round(raw.seconds))}, ${n.toLocaleString()} values` + (raw.lastWaveAt ? ` · waveform ${Math.round(raw.waveRate)} samples/s` : '') + '.';
  $('oxRaw').textContent = txt; $('mRawInfo').textContent = txt;
  for (const b of [$('oxRawSave'), $('mRawSave')]) b.disabled = !n;
}
let rawSaved = true;                              // the current raw recording has been written to a file
function toggleRaw() {
  if (raw.on) raw.stop();
  else if (!raw.count || rawSaved || confirm('Start a new raw recording? The previous one is replaced (save it first if you need it).')) { raw.start(); rawSaved = false; }
  rawStatus();
}
// Raw recording starts by itself when a sensor connects or the ride starts, so no ride is ever
// missing it. An earlier recording that was never saved is written to a file first.
function autoRaw() {
  if (raw.on || demo || demoGps) return;
  if (raw.count && !rawSaved) saveRaw();
  raw.start(); rawSaved = false; rawStatus();
}
// Finish: the ride (.fit and .csv) and the raw recording are saved by themselves, once.
let autosavedLen = -1;
function autoSaveRide() {
  if (replay || S.replay || demo || demoGps || S.dist.length < 120 || autosavedLen === S.wall.length) return;
  autosavedLen = S.wall.length;
  try { downloadFor(S, mode, 'fit', new Blob([buildFit(S, { indoor: indoorMode() })], { type: 'application/vnd.ant.fit' })); }
  catch (e) { banner('FIT: ' + e.message); }
  setTimeout(() => downloadFor(S, mode, 'csv', new Blob([csvText(S, steps.steps)], { type: 'text/csv' })), 500);
  if (raw.count) setTimeout(() => saveRaw(), 1000);
  setTimeout(() => { banner('Ride saved to Downloads: .fit, .csv and raw .csv'); setTimeout(() => banner(''), 8000); }, 1600);
}
function saveRaw() {
  const csv = raw.csv();
  if (!csv) return;
  const d = new Date(raw.rec.start), p2 = v => String(v).padStart(2, '0');
  const name = `RideDisplay_raw_${String(d.getFullYear()).slice(2)}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}.csv`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'application/octet-stream' })); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 600000);
  if (raw.on) raw.stop();   // saving ends the recording: the next one starts empty (this one can be saved again until then)
  rawSaved = true;
  rawStatus();
}
$('oxRec').onclick = $('mRaw').onclick = toggleRaw;
$('oxRawSave').onclick = $('mRawSave').onclick = saveRaw;
setInterval(() => { if ($('dlgOx').open || $('dlgMenu').open) rawStatus(); if (raw.on) $('rawDot').style.display = ''; else $('rawDot').style.display = 'none'; }, 1000);

// dark screen: black (the phone's OLED pixels are off), screen kept awake so
// sensors, GPS and recording carry on; double-tap to light it up again
function setDark(on) {
  $('dark').classList.toggle('show', on);
  if (on) { $('dlgMenu').open && $('dlgMenu').close(); }
}
$('gDark').onclick = () => setDark(true);
$('mDark').onclick = () => setDark(true);
let darkTap = 0;
$('dark').addEventListener('pointerdown', e => {
  e.preventDefault();
  const now = Date.now();
  if (now - darkTap < 450) { setDark(false); darkTap = 0; }
  else { darkTap = now; $('darkHint').classList.add('show'); setTimeout(() => $('darkHint').classList.remove('show'), 1500); }
});
$('mRides').onclick = () => { $('dlgMenu').close(); showRides(); };
$('ridesClose').onclick = () => $('dlgRides').close();
$('mArea').onclick = () => { $('dlgMenu').close(); showArea(); };
$('area5').onclick = () => getArea(5); $('area10').onclick = () => getArea(10);
$('areaClose').onclick = () => $('dlgArea').close();
// Simple handlebar screen is the default: the top bar with the sensor buttons never hides and the map
// stays in its own box, so nothing can get stuck under a full-screen map. Add ?full to the address for the old layout.
let peekTimer = null;
$('gPeek').onclick = () => {           // riding layout: show the top bar for a few seconds
  document.body.classList.add('peek'); clearTimeout(peekTimer);
  peekTimer = setTimeout(() => document.body.classList.remove('peek'), 6000);
};
$('ctlMode').onchange = e => setCtlMode(e.target.value);
const bump = dw => () => { fixedW = Math.max(50, Math.min(600, fixedW + dw)); store.set('fixedW', fixedW); ctlSent = { v: null, at: 0 }; control(pos, 0); render(); };
$('wDown').onclick = bump(-10); $('wUp').onclick = bump(10);
$('mAllTrainer').onclick = () => { $('dlgMenu').close(); if (links.trainer) { links.trainer.close(); links.trainer = null; } bt('trainer', connectTrainer, $('btnTrainer'), onTrainerData, true); };
$('mAllHr').onclick = () => { $('dlgMenu').close(); if (links.hr) { links.hr.close(); links.hr = null; } bt('hr', connectHr, $('btnHr'), onHrData, true); };
$('btnStart').onclick = $('gStart').onclick = toggleStart;
$('btnResync').onclick = $('gResync').onclick = resync;
$('btnBrake').onclick = toggleBrake;
$('mCsv').onclick = saveCsv;
$('btnFit').onclick = $('mFit').onclick = saveFit;
$('btnRef').onclick = () => { fillRefList(); showRefInfo(); $('refWatts').value = store.get('gpxWatts', 160); $('dlgRef').showModal(); };
$('refClose').onclick = () => $('dlgRef').close();
$('refList').onchange = e => { const v = e.target.value; if (v.startsWith('route:')) loadRoute(+v.slice(6)); else if (v.startsWith('test:')) loadTest(+v.slice(5)); else if (v.startsWith('lib:')) loadLibrary(+v.slice(4)); else selectRef(+v); };
$('refFile').onchange = e => e.target.files[0] && loadRefFile(e.target.files[0]);
$('refStreets').onclick = () => getStreets();
$('refDelete').onclick = () => {
  const i = +$('refList').value;
  if (i < 0 || !refs[i]) return;
  deleteStreets(refs[i].name);
  refs.splice(i, 1); store.set('refs', refs); fillRefList(); selectRef(refs.length ? 0 : -1);
};
$('mTeam').onclick = () => { $('dlgMenu').close(); $('teamInfo').textContent = ''; showTeam(); $('dlgTeam').showModal(); };
$('teamFile').onchange = e => addTeamFiles([...e.target.files]);
$('teamClose').onclick = () => $('dlgTeam').close();
$('mSettings').onclick = () => {
  $('dlgMenu').close();
  $('setRider').value = rider.riderKg; $('setBike').value = rider.bikeKg; $('setCda').value = rider.cda; $('setCrr').value = rider.crr; $('setWheel').value = rider.wheelMm || 2105;
  $('setIron').checked = settings.ironStops; $('setLive').checked = settings.liveStops; $('setMedia').checked = settings.mediaKeys;
  $('keyTest').textContent = 'Press the button now…';
  $('dlgSettings').showModal();
  mediaHold(true);                                                 // so a media remote shows up in the button test too
};
$('setClose').onclick = () => {
  const num = (id, lo, hi, d) => { const v = parseFloat($(id).value); return v >= lo && v <= hi ? v : d; };
  rider.riderKg = num('setRider', 30, 150, rider.riderKg); rider.bikeKg = num('setBike', 3, 40, rider.bikeKg);
  rider.cda = num('setCda', 0.15, 0.8, rider.cda); rider.crr = num('setCrr', 0.001, 0.03, rider.crr); rider.wheelMm = num('setWheel', 1000, 2500, rider.wheelMm || 2105);
  store.set('rider', { riderKg: rider.riderKg, bikeKg: rider.bikeKg, cda: rider.cda, crr: rider.crr, wheelMm: rider.wheelMm }); store.set('riderKg', rider.riderKg);
  const iron = $('setIron').checked !== settings.ironStops;
  settings.ironStops = $('setIron').checked; settings.liveStops = $('setLive').checked; settings.mediaKeys = $('setMedia').checked; store.set('settings', settings);
  outPower = new OutdoorPower(rider);
  indoor = Object.assign(new IndoorRide(rider), { dist: indoor.dist, speed: indoor.speed });
  if (iron && ref) { const i = refs.findIndex(x => x.name === ref.name); if (i >= 0) selectRef(i); }
  $('dlgSettings').close();
  mediaHold(running && !finished);
};
// Reset gap without the touch screen: volume key (if Chrome passes it on), a
// Bluetooth remote / keyboard (Enter, space, Page Down, arrows) or headset button.
// Two-button remotes (presenters: Page Down / Page Up, or arrows): one resets
// the gap, the other brakes (indoors).
const RESET_KEYS = ['AudioVolumeUp', 'VolumeUp', 'Enter', ' ', 'PageDown', 'ArrowRight', 'ArrowDown', 'MediaTrackNext', 'MediaPlayPause', 'Camera'];
const BRAKE_KEYS = ['AudioVolumeDown', 'VolumeDown', 'PageUp', 'ArrowLeft', 'ArrowUp', 'MediaTrackPrevious', 'b', 'B'];
window.addEventListener('keydown', e => {
  if ($('dlgSettings').open) { $('keyTest').textContent = `Got "${e.key}"` + (RESET_KEYS.includes(e.key) ? ' — this button resets the gap.' : BRAKE_KEYS.includes(e.key) ? ' — this button brakes (trainer / video screen).' : ' — not used.'); e.preventDefault(); return; }
  if (e.target.closest('input, select, textarea, #vProfileControls button') || document.querySelector('dialog[open]')) return;
  if (RESET_KEYS.includes(e.key) && (mode === 'ghost' || e.key !== ' ')) { e.preventDefault(); resync(); banner('Gap reset'); setTimeout(() => banner(''), 2000); }
  else if (BRAKE_KEYS.includes(e.key) && indoorMode()) { e.preventDefault(); toggleBrake(); }
});
// Media remotes (the cheap round handlebar buttons) send play/pause and next /
// previous track, not keys. Chrome only hands those to a page that is playing
// audio, so on the handlebar screen a silent loop plays while you ride.
let silent = null;
function silentWav(sec = 10, rate = 8000) {
  const n = sec * rate, b = new DataView(new ArrayBuffer(44 + n));
  const str = (o, t) => [...t].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); b.setUint32(4, 36 + n, true); str(8, 'WAVEfmt '); b.setUint32(16, 16, true);
  b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, rate, true); b.setUint32(28, rate, true);
  b.setUint16(32, 1, true); b.setUint16(34, 8, true); str(36, 'data'); b.setUint32(40, n, true);
  for (let i = 0; i < n; i++) b.setUint8(44 + i, 128);                 // 8-bit silence
  return new Blob([b], { type: 'audio/wav' });
}
function mediaHold(on) {
  if (on && settings.mediaKeys && mode === 'ghost') {
    if (!silent) { silent = new Audio(URL.createObjectURL(silentWav())); silent.loop = true; }
    silent.play().then(() => {
      if (!('mediaSession' in navigator)) return;
      try { navigator.mediaSession.metadata = new MediaMetadata({ title: 'Ride Display', artist: 'Remote button = Reset gap' }); } catch (e) { /* */ }
      navigator.mediaSession.playbackState = 'playing';
    }).catch(() => {});
  } else if (silent && !silent.paused) silent.pause();
}
function mediaPress() {
  if ($('dlgSettings').open) { $('keyTest').textContent = 'Got a media button (play/pause or track) — this button resets the gap.'; return; }
  if (mode === 'ghost') { resync(); banner('Gap reset'); setTimeout(() => banner(''), 2000); }
  silent?.play().catch(() => {});                                     // stay the active media app
}
if ('mediaSession' in navigator) for (const a of ['nexttrack', 'previoustrack', 'play', 'pause']) {
  try { navigator.mediaSession.setActionHandler(a, mediaPress); } catch (e) { /* */ }
}
window.addEventListener('pagehide', () => mediaHold(false));
const saveNow = () => { if (S && S.wall.length) saveRide(S, mode, rideState()); };
window.addEventListener('pagehide', () => links.trainer?.control?.stop());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveNow(); });
window.addEventListener('pagehide', saveNow);
$('btnMenu').onclick = () => { $('appVersion').textContent = 'Version ' + APP_VERSION; rawStatus(); $('dlgMenu').showModal(); };
$('menuClose').onclick = () => $('dlgMenu').close();
$('mTrainer').onclick = () => { setMode('trainer'); $('dlgMenu').close(); };
$('mGhost').onclick = () => { setMode('ghost'); $('dlgMenu').close(); };
$('mVideo').onclick = () => { setMode('video'); $('dlgMenu').close(); };
$('mDemo').onclick = () => { toggleDemo(); $('dlgMenu').close(); };
$('mNew').onclick = () => { newRide(); $('dlgMenu').close(); };
const toggleFull = () => {
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  else document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
};
$('mFull').onclick = () => { toggleFull(); $('dlgMenu').close(); };
$('btnFull').onclick = toggleFull;
window.addEventListener('keydown', e => { if ((e.key === 'f' || e.key === 'F') && !e.target.closest('input, select, textarea')) toggleFull(); });
$('btnMapView').onclick = e => { D.resetPan($('map')); mapView = mapView === 'all' ? 'follow' : 'all'; e.target.textContent = mapView === 'all' ? 'Follow' : 'Whole route'; render(); };
$('btnAvg').onclick = e => { avgWin = avgWin === 10 ? 30 : avgWin === 30 ? 1 : 10; e.target.textContent = `${avgWin} s`; render(); };
$('btnWin').onclick = e => { traceWin = traceWin === 600 ? 1800 : traceWin === 1800 ? 0 : 600; e.target.textContent = traceWin ? `${traceWin / 60} min` : 'whole'; render(); };
D.enablePan($('map'), () => render());
D.enablePan($('gmap'), () => render());
$('mapHome').onclick = () => { D.resetPan($('map')); render(); };
$('zHome').onclick = () => { D.resetPan($('gmap')); render(); };
$('zIn').onclick = () => { ghostSpan = Math.max(60, ghostSpan / 1.5); render(); };
$('zOut').onclick = () => { ghostSpan = Math.min(3000, ghostSpan * 1.5); render(); };
window.addEventListener('resize', () => render());
window.addEventListener('hashchange', () => { if (MODES.includes(location.hash.slice(1))) setMode(location.hash.slice(1)); });

// ------------------------------------------------------------------ start

$('ctlMode').value = ctlMode;
for (const id of ['btnHr', 'btnHr2', 'btnTrainer', 'btnCad', 'btnWheel', 'btnOx']) $(id).dataset.label = $(id).textContent;
document.body.dataset.mode = mode;
history.replaceState(null, '', '#' + mode);
video = initVideoScreen({
  get ref() { return ref; }, get streets() { return mapStreets(); }, get pos() { return pos; }, get S() { return S; },
  get running() { return running; }, get finished() { return finished; }, get clock() { return clock; },
  get steps() { return steps; }, get links() { return links; }, get live() { return live; }, get odo() { return odo; },
  get ctlMode() { return ctlMode; }, get rider() { return rider; },
  get course() { return course && ref && course.refName === ref.name ? course : null; },
  // position now, between the 1-s ticks (smooth video)
  posNow() { return live.moving && running && !finished ? pos + (live.speedNow || 0) * Math.min(1.5, (Date.now() - lastTickAt) / 1000) : pos; },
  get braking() { return braking; }, workVsGhost, teamAt: () => (ref ? teamAt(clock.seconds) : []),
  setMode, switchRef, jumpGhostTo, get replaying() { return !!replay; }, render: () => render(), banner, $, fmtTime, sign, gapClass, avgLast, last,
});
initCoursePicker({
  $, onPick: pickCourse,
  courses: () => tests.map(t => ({ ...t, url: 'workouts/' + encodeURIComponent(t.file) })),
  rides: () => library.map(r => ({ ...r, url: (r.dir || 'local-library/') + encodeURIComponent(r.file) })),
  current: () => course,
});
// The analysis screen: this ride against the course and the earlier rides of it. It opens by itself when the course is done.
const report = initReportScreen({
  $, course: () => course, rides: () => library.map(r => ({ ...r, url: (r.dir || 'local-library/') + encodeURIComponent(r.file) })),
  today: () => S && S.power.length >= 60 ? { start: S.wall[0], series: {
    power: S.power, hr: S.hr, alpha: S.alpha1.map((v, i) => (S.alpha1Ok[i] ? v : null)), ok: S.alpha1.map((v, i) => v != null && !!S.alpha1Ok[i]) } } : null,
});
function openReportAfterCourse() { if (course && !replay && !S.replay && !demo && !demoGps && indoorMode()) setTimeout(() => report.open(), 1500); }
newRide();
if (refs.length && store.get('refIndex', 0) >= 0) selectRef(Math.max(0, Math.min(refs.length - 1, store.get('refIndex', 0))));
restoreRide();
raw.restore().then(rawStatus);
document.body.classList.toggle('nobt', !bluetoothAvailable());
if (!bluetoothAvailable() && !(window.isSecureContext && mode === 'video')) banner(window.isSecureContext ? 'This browser has no Web Bluetooth — use Chrome on Android, Mac or Windows.' : 'Open this page over https:// so Bluetooth and GPS can work.');
keepScreenOn();
setInterval(tick, 1000);
resumeAntTx();
setInterval(() => { if (mode === 'ghost' && !running && ref && live.fix && Date.now() - live.tFix < 10000 && !document.hidden) render(); }, 500);
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

// for tests: run n seconds at once
window.__rideDisplay = { get course() { return course; }, onHrData, onHr2Data, beats, hrLog, showStraps, setWatch: w => { watchData = w; }, fastForward(n) { quiet = true; for (let i = 0; i < n; i++) tick(); quiet = false; render(); }, setMode, toggleDemo, toggleStart, get state() { return { S, ref, steps, clock, pos, odo, video, area, trail, refTrail, offset, outPower, settings, refs }; }, resync, restoreRide, newRide, teamAt: () => (ref ? teamAt(clock.seconds) : []), showRides, getArea, selectRef, buildFit: () => Array.from(buildFit(S, { indoor: indoorMode() })), links, live, setCtlMode };

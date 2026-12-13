// The video screen: the ride video fills the screen (360°: drag to look
// around, scroll to zoom), and the numbers, map, HR-vs-power plot and traces
// float on top. Panels can be dragged and resized; they stay where you put
// them relative to the screen, whatever the video does.
import { VideoView, VideoFollower } from './view360.js';
import { ClipNet } from './junctions.js';
import { buildClips, pairByHand, linkChapters, loadClips, saveClip, deleteClip, filesInFolder, folderPickerAvailable, saveMisc, loadMisc } from './clips.js';
import { downloadStreets, saveStreets, loadStreets } from './streets.js';
import * as D from './draw.js';
import { alphaCrossings } from './thresholds.js';
import { chooseLibrary, libraryFolder, scanLibrary, setValidated } from './library.js';
import { listOnline } from './online.js';
import { initLiveTv, PRESETS } from './livetv.js';

const DEFAULT_LAYOUT = {
  tiles: { x: 0.012, y: 0.085, w: 0.5, h: 0.2, on: false },
  program: { x: 0.3, y: 0.55, w: 0.4, h: 0.3, on: false },
  numbers: { x: 0.012, y: 0.085, w: 0.44, h: 0.17, on: true },
  elev: { x: 0.735, y: 0.25, w: 0.255, h: 0.25, on: true },
  map: { x: 0.735, y: 0.52, w: 0.255, h: 0.46, on: true },
  scatter: { x: 0.012, y: 0.6, w: 0.27, h: 0.38, on: true },
  trace: { x: 0.30, y: 0.76, w: 0.42, h: 0.22, on: false },
};

// phones (small screen, landscape): numbers on top, map and elevation on the
// right, the plots off, so the video stays visible
const PHONE_LAYOUT = {
  tiles: { x: 0.01, y: 0.12, w: 0.62, h: 0.36, on: false },
  program: { x: 0.01, y: 0.6, w: 0.3, h: 0.38, on: false },
  numbers: { x: 0.01, y: 0.12, w: 0.62, h: 0.36, on: true },
  elev: { x: 0.65, y: 0.13, w: 0.34, h: 0.365, on: true },
  map: { x: 0.65, y: 0.52, w: 0.34, h: 0.46, on: true },
  scatter: { x: 0.01, y: 0.6, w: 0.3, h: 0.38, on: false },
  trace: { x: 0.30, y: 0.76, w: 0.42, h: 0.22, on: false },
};
const isPhone = () => Math.min(window.innerWidth, window.innerHeight) < 500;

// the Float window (Chrome's document picture-in-picture): a small always-on-top
// window with the panels, over any other app (VLC, a streaming site, ...)
// from the template (982 x 680): twelve tiles on top, setting/output vs time and HR vs power below
const PIP_LAYOUT = {
  tiles: { x: 0.005, y: 0, w: 0.985, h: 0.282, on: true },
  program: { x: 0.011, y: 0.293, w: 0.479, h: 0.66, on: true },
  scatter: { x: 0.505, y: 0.293, w: 0.479, h: 0.66, on: true },
  numbers: { x: 0, y: 0, w: 1, h: 0.34, on: false },
  elev: { x: 0, y: 0.34, w: 0.58, h: 0.4, on: false },
  map: { x: 0.58, y: 0.34, w: 0.42, h: 0.66, on: false },
  trace: { x: 0, y: 0.74, w: 0.58, h: 0.26, on: false },
};

export function initVideoScreen(api) {
  // panels move into the Float window, so look in both documents
  let pipWin = null, mainLayout = null;
  const $ = id => api.$(id) || pipWin?.document.getElementById(id);
  const canUseFolders = () => folderPickerAvailable() && !/Android/i.test(navigator.userAgent);
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* */ } },
  };
  const screen = $('videoScreen');
  const view = new VideoView($('vStage'));
  const follower = new VideoFollower(view);
  let clips = [], net = null, cur = -1, choices = [], dirHandle = null, syncing = false, mapWhole = false;
  const savedLayout = store.get('videoLayout', {});
  let layout = { ...(isPhone() ? PHONE_LAYOUT : DEFAULT_LAYOUT), ...savedLayout };
  // Give the axes more room on layouts that still use the old default positions.
  const old = savedLayout.elev;
  if (old?.x === 0.735 && old.y === 0.395 && old.w === 0.255 && old.h === 0.115) {
    layout.elev = { ...DEFAULT_LAYOUT.elev, on: old.on };
  } else if (old?.x === 0.65 && old.y === 0.13 && old.w === 0.34 && old.h === 0.24) {
    layout.elev = { ...PHONE_LAYOUT.elev, on: old.on };
    const map = savedLayout.map;
    if (map?.x === 0.65 && map.y === 0.39 && map.w === 0.34 && map.h === 0.59) layout.map = { ...PHONE_LAYOUT.map, on: map.on };
  }
  const savedView = store.get('videoView', null);
  if (savedView) Object.assign(view, savedView);
  view.onViewChange = () => store.set('videoView', { yaw: view.yaw, pitch: view.pitch, fov: view.fov });

  // ---------------------------------------------------------------- panels
  const panels = [...screen.querySelectorAll('.float[data-panel]')];
  function place(p) {
    const L = layout[p.dataset.panel];
    Object.assign(p.style, { left: `${L.x * 100}%`, top: `${L.y * 100}%`, width: `${L.w * 100}%`, height: `${L.h * 100}%` });
    if (p.dataset.panel === 'numbers' && L.x < 0.4 && L.y <= 0.12) {
      p.style.top = `max(${L.y * 100}%, var(--v-controls-bottom, 0px))`;
    }
    p.style.display = L.on ? '' : 'none';
  }
  const layoutHost = () => (pipWin ? pipWin.document.getElementById('pipScreen') : screen);
  function saveLayout() { store.set(pipWin ? 'videoPipLayout2' : 'videoLayout', layout); }
  for (const p of panels) {
    place(p);
    const name = p.dataset.panel, head = p.querySelector('.fhead'), grip = p.querySelector('.grip');
    head.querySelector('.fclose').onclick = () => { layout[name] = { ...layout[name], on: false }; place(p); saveLayout(); fillPanelMenu(); };
    const drag = (el, resize) => el.addEventListener('pointerdown', e => {
      if (e.target.closest('button, #vProfileControls')) return;
      e.preventDefault(); el.setPointerCapture(e.pointerId);
      const W = layoutHost().clientWidth, H = layoutHost().clientHeight, L0 = { ...layout[name] }, x0 = e.clientX, y0 = e.clientY;
      const move = ev => {
        const dx = (ev.clientX - x0) / W, dy = (ev.clientY - y0) / H, L = { ...L0 };
        if (resize) { L.w = Math.max(0.12, Math.min(1 - L.x, L0.w + dx)); L.h = Math.max(0.1, Math.min(1 - L.y, L0.h + dy)); }
        else { L.x = Math.max(0, Math.min(1 - L.w, L0.x + dx)); L.y = Math.max(0, Math.min(1 - L.h, L0.y + dy)); }
        layout[name] = L; place(p); draw();
      };
      const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); saveLayout(); };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up);
    });
    drag(head, false); drag(grip, true);
  }
  function fillPanelMenu() {
    const box = $('vPanelList');
    box.innerHTML = '';
    for (const [name, label] of [['tiles', 'Ride vs reference (12 tiles)'], ['program', 'Power setting & output vs time'], ['numbers', 'Numbers'], ['elev', 'Elevation'], ['map', 'Map'], ['scatter', 'HR vs power'], ['trace', 'Power & HR over time']]) {
      const b = document.createElement('button');
      b.textContent = (layout[name].on ? '✓ ' : '') + label;
      b.onclick = () => { layout[name] = { ...layout[name], on: !layout[name].on }; panels.forEach(place); saveLayout(); fillPanelMenu(); draw(); };
      box.appendChild(b);
    }
  }
  $('vPanelsReset').onclick = () => { layout = JSON.parse(JSON.stringify(pipWin ? PIP_LAYOUT : isPhone() ? PHONE_LAYOUT : DEFAULT_LAYOUT)); panels.forEach(place); saveLayout(); fillPanelMenu(); draw(); };
  $('btnPanels').onclick = () => { fillPanelMenu(); $('dlgPanels').showModal(); };
  $('vPanelsClose').onclick = () => $('dlgPanels').close();
  $('btnLook').onclick = () => view.resetView(clips[cur]?.forward || 0, clips[cur]?.lookUp ?? -0.08);
  // horizon correction, per ride (all chapters)
  function updateLevel() {
    $('lvRoll').value = Math.round(view.roll * 1800 / Math.PI) / 10; $('lvTilt').value = Math.round(view.tilt * 1800 / Math.PI) / 10;
    $('lvRollV').textContent = `${(+$('lvRoll').value).toFixed(1)}°`; $('lvTiltV').textContent = `${(+$('lvTilt').value).toFixed(1)}°`;
  }
  async function saveLevel() {
    const c = clips[cur]; if (!c) return;
    for (const m of c.chapters || [c]) { m.roll = view.roll; m.tilt = view.tilt; await saveClip(m); }
  }
  $('btnLevel').onclick = () => { const b = $('vLevel'); b.style.display = b.style.display === 'flex' ? 'none' : 'flex'; updateLevel(); };
  $('lvRoll').oninput = e => { view.roll = +e.target.value * Math.PI / 180; updateLevel(); };
  $('lvTilt').oninput = e => { view.tilt = +e.target.value * Math.PI / 180; updateLevel(); };
  $('lvRoll').onchange = $('lvTilt').onchange = saveLevel;
  $('lvReset').onclick = () => { view.roll = 0; view.tilt = 0; updateLevel(); saveLevel(); };
  $('lvClose').onclick = () => { $('vLevel').style.display = 'none'; };
  $('btnForward').onclick = async () => {
    const c = clips[cur];
    if (!c) return;
    for (const m of c.chapters || [c]) { m.forward = view.yaw; await saveClip(m); }
    view.forwardYaw = view.yaw;
    api.banner(`Forward for ${c.label} saved: Look ahead now returns to this view.`);
    setTimeout(() => api.banner(''), 3000);
  };
  $('btnTurn').onclick = async () => {
    const c = clips[cur];
    if (!c) return;
    const on = !c.worldLock;
    for (const m of c.chapters || [c]) { m.worldLock = on; await saveClip(m); }
    updateTurnBtn();
  };
  function updateTurnBtn() {
    const c = clips[cur], b = $('btnTurn');
    b.textContent = c && c.worldLock ? '✓ Turn with road' : 'Turn with road';
    b.title = 'For videos exported with World Lock on: turn the view with the road';
  }
  D.enablePan($('vMap'), () => draw());
  $('mapWhole').onclick = e => { D.resetPan($('vMap')); mapWhole = !mapWhole; e.target.textContent = mapWhole ? 'Follow' : 'Whole route'; draw(); };

  // header auto-hide while riding: move the mouse or touch to bring it back
  let hideTimer = null;
  const wake = () => { document.body.classList.remove('chromeless'); clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { if (api.running && document.body.dataset.mode === 'video' && !syncing && !live.state.active) document.body.classList.add('chromeless'); }, 4000); };
  ['pointermove', 'pointerdown', 'keydown'].forEach(ev => window.addEventListener(ev, wake));

  // ---------------------------------------------------------------- live TV behind the panels
  const live = initLiveTv($('vLive'), { onChange: st => {
    document.body.classList.toggle('livetv', st.active);
    if (st.active) { document.body.classList.remove('chromeless'); $('vMsg').textContent = ''; }
    if (st.error) $('liveNote').textContent = st.error;
  } });
  $('livePresets').append(...PRESETS.map(p => Object.assign(document.createElement('button'), { textContent: p.name, onclick: () => { $('liveUrl').value = p.url; $('liveGo').click(); } })));
  $('vLiveTv').onclick = () => { $('liveUrl').value = store.get('liveTvUrl', ''); $('liveNote').textContent = live.state.active ? 'Playing now.' : ''; $('dlgLive').showModal(); };
  $('liveClose').onclick = () => $('dlgLive').close();
  $('liveStop').onclick = () => { live.stop(); $('dlgLive').close(); };
  $('liveGo').onclick = async () => {
    $('liveNote').textContent = 'Starting…';
    try { await live.play($('liveUrl').value); store.set('liveTvUrl', $('liveUrl').value.trim()); $('dlgLive').close(); }
    catch (e) { $('liveNote').textContent = e.message; }
  };
  $('liveUrl').onkeydown = e => { if (e.key === 'Enter') $('liveGo').click(); };

  // ---------------------------------------------------------------- playback and overlays
  const playback = $('vPlayback'), profile = $('vElev'), moveMe = $('vMoveMe'), opacity = $('vOpacity');
  const header = document.querySelector('header');
  const controlsSize = new ResizeObserver(() => {
    screen.style.setProperty('--v-header-height', `${header.offsetHeight}px`);
    document.body.style.setProperty('--v-controls-bottom', `${header.offsetHeight + playback.offsetHeight + 12}px`);
  });
  controlsSize.observe(header);
  controlsSize.observe(playback);
  function setOpacity() { screen.style.setProperty('--v-panel-opacity', opacity.value / 100); }
  opacity.value = store.get('videoOverlayOpacity', 58);
  setOpacity();
  opacity.oninput = setOpacity;
  opacity.onchange = () => store.set('videoOverlayOpacity', +opacity.value);

  const clamp = (value, max) => Math.max(0, Math.min(max, value));
  let pendingSeek = false;
  function activeClip() {
    const c = clips[cur];
    return c && c.ref === api.ref ? c : null;
  }
  function seekRoute(distance, moveRider) {
    if (!api.ref?.total || syncing) return;
    if (moveRider || api.replaying) pendingSeek = true;
    api.jumpGhostTo(distance, moveRider);
  }
  function skip(seconds, moveRider, from) {
    const ref = api.ref;
    if (!ref?.total || syncing) return;
    const distance = clamp(from, ref.total);
    const c = activeClip();
    const current = c?.videoTime(distance);
    if (!Number.isFinite(current) || !c.covers(distance)) {
      seekRoute(ref.distAtElapsed(ref.elapsedAt(distance) + seconds), moveRider);
      return;
    }
    // Chapter times are local to each file. Carry any remaining seconds into
    // the neighbouring file, or clamp to the first/last frame of the ride video.
    const chapters = c.chapters || [c];
    let i = chapters.indexOf(c), time = current + seconds;
    while (time < 0 && i > 0) time += chapters[--i].duration;
    while (chapters[i].duration && time > chapters[i].duration && i < chapters.length - 1) time -= chapters[i++].duration;
    seekRoute(chapters[i].distAtVideo(clamp(time, chapters[i].duration || Infinity)), moveRider);
  }
  $('vBack15').onclick = () => skip(-15, true, api.posNow());
  $('vForward15').onclick = () => skip(15, true, api.posNow());

  const MIN_DISTANCE_VIEW = 50;
  let scrubPointer = null, distanceZoom = null, distanceFrame = 0;
  function visibleDistance(ref) {
    return distanceZoom?.ref === ref ? distanceZoom.range : [0, ref?.total ?? 0];
  }
  function profileFraction(clientX) {
    const { left, width, height } = profile.getBoundingClientRect();
    const { L, R } = D.videoProfileBox(Math.round(width), Math.round(height));
    return R > L ? clamp((clientX - left - L) / (R - L), 1) : 0;
  }
  function scrub(event) {
    const [start, end] = visibleDistance(api.ref);
    seekRoute(start + (end - start) * profileFraction(event.clientX), moveMe.checked);
  }
  profile.addEventListener('wheel', event => {
    const ref = api.ref;
    if (!ref?.total || syncing || event.ctrlKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    event.preventDefault();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? profile.clientHeight : 1;
    const [start, end] = visibleDistance(ref), span = end - start;
    const ratio = profileFraction(event.clientX);
    const nextSpan = Math.min(ref.total, Math.max(MIN_DISTANCE_VIEW, span * Math.exp(event.deltaY * unit / 300)));
    if (nextSpan === span) return;
    const nextStart = clamp(start + (span - nextSpan) * ratio, ref.total - nextSpan);
    distanceZoom = nextSpan === ref.total ? null : { ref, range: [nextStart, nextStart + nextSpan] };
    wake();
    if (!distanceFrame) distanceFrame = requestAnimationFrame(() => {
      distanceFrame = 0;
      if (document.body.dataset.mode === 'video' && layout.elev.on && !syncing && chartScales) drawProfile();
    });
  }, { passive: false });
  profile.addEventListener('pointerdown', event => {
    if (scrubPointer != null || event.button !== 0 || !api.ref?.total || syncing) return;
    scrubPointer = event.pointerId;
    profile.focus({ preventScroll: true });
    profile.setPointerCapture(scrubPointer);
    scrub(event);
  });
  profile.addEventListener('pointermove', event => {
    if (event.pointerId === scrubPointer && api.ref?.total) scrub(event);
  });
  profile.addEventListener('lostpointercapture', event => {
    if (event.pointerId === scrubPointer) scrubPointer = null;
  });
  profile.addEventListener('keydown', event => {
    if (!api.ref?.total || syncing) return;
    const seconds = { ArrowLeft: -15, ArrowDown: -15, ArrowRight: 15, ArrowUp: 15 }[event.key];
    if (!seconds && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    event.stopPropagation();
    if (seconds) {
      const from = moveMe.checked ? api.posNow() : lastState?.ghost ?? 0;
      skip(seconds, moveMe.checked, from);
    } else seekRoute(event.key === 'Home' ? 0 : api.ref.total, moveMe.checked);
  });

  const riderPower = [], riderHr = [], riderGhost = [], traces = new Map(), refData = new WeakMap();
  let trace = null, riderAverage = { seconds: 0, power: [], peak: 0 };
  const average = $('vPowerAvg'), averageValue = $('vPowerAvgValue');
  average.value = store.get('videoPowerAverageSeconds', 10);
  let averageSeconds = +average.value;
  function showAverage() {
    averageValue.value = `${averageSeconds} s`;
    average.setAttribute('aria-valuetext', `${averageSeconds} seconds`);
  }
  showAverage();
  average.oninput = () => { averageSeconds = +average.value; showAverage(); draw(); };
  average.onchange = () => store.set('videoPowerAverageSeconds', averageSeconds);

  function breakPowerTrace() {
    if (trace?.length && trace[trace.length - 1] !== null) trace.push(null);
  }
  function recordRider(distance, watts, hr, ghostTime) {
    const index = riderPower.length, ref = api.ref;
    riderPower.push(watts);
    riderHr.push(hr);
    riderGhost.push(ref ? { ref, time: ghostTime } : null);
    if (!ref) { breakPowerTrace(); trace = null; return; }
    if (!traces.has(ref)) traces.set(ref, []);
    const points = traces.get(ref);
    if (points !== trace) { breakPowerTrace(); trace = points; }
    if (Number.isFinite(watts)) trace.push([Math.min(distance, ref.total), index]);
    else breakPowerTrace();
  }
  function averageData(power) {
    const values = D.averageWatts(power, averageSeconds);
    return { seconds: averageSeconds, power: values, peak: D.typicalPowerPeak(values) };
  }
  let outFor = null, outAvg = [];
  function outputAverage() {
    const P = api.S.power;
    if (outFor !== P || outAvg.length !== P.length || outAvg.seconds !== averageSeconds) { outAvg = D.averageWatts(P, averageSeconds); outAvg.seconds = averageSeconds; outFor = P; }
    return outAvg;
  }
  function referenceData(ref) {
    if (!ref?.total) return null;
    if (!refData.has(ref)) {
      const distance = [], raw = [], hr = [];
      for (let t = 0; t <= Math.ceil(ref.totalTime); t++) {
        const d = ref.distAtTime(Math.min(t, ref.totalTime));
        distance.push(d);
        if (ref.hasPower) raw.push(ref.at('p', d));
        if (ref.prof.hr) hr.push(ref.at('hr', d));
      }
      let low = Infinity, high = -Infinity;
      for (const meters of ref.prof.a || []) {
        const feet = meters / 0.3048;
        low = Math.min(low, feet); high = Math.max(high, feet);
      }
      const bottom = Math.floor(low / 25) * 25;
      const elevation = ref.hasAlt ? [bottom, Math.max(bottom + 50, Math.ceil(high / 25) * 25)] : null;
      refData.set(ref, { distance, raw, hr, elevation });
    }
    const data = refData.get(ref);
    if (data.seconds !== averageSeconds) Object.assign(data, averageData(data.raw));
    return data;
  }
  function sampleIndex(ref, time) {
    if (time >= ref.totalTime) return Math.ceil(ref.totalTime);
    return Math.max(0, Math.floor(time + 1e-6));
  }
  const TRACE_SECONDS = 600;
  function videoTrace(ghost, now) {
    if (!riderPower.length || api.S.replay) {
      const end = now + 1, start = Math.max(0, end - TRACE_SECONDS);
      return {
        power: Array(end - start).fill(null), hr: [],
        refPower: ghost?.power.slice(start, end) || [], refHr: ghost?.hr.slice(start, end) || [],
      };
    }
    const start = Math.max(0, riderPower.length - TRACE_SECONDS);
    const refPower = [], refHr = [];
    for (let i = start; i < riderGhost.length; i++) {
      const sample = riderGhost[i];
      const data = referenceData(sample?.ref);
      const t = data ? sampleIndex(sample.ref, sample.time) : 0;
      refPower.push(data?.power[t] ?? null);
      refHr.push(data?.hr[t] ?? null);
    }
    return { power: riderAverage.power.slice(start), hr: riderHr.slice(start), refPower, refHr };
  }

  const scaleHandles = [...screen.querySelectorAll('.vaxis')];
  const profileGraph = profile.parentElement;
  const scaleLimits = { elevation: [25, 60000], power: [100, 5000] };
  let chartBox = null, chartScales = null, elevationZoom = null, powerZoom = null, powerLo = 0, zoomDrag = null;
  function adjustScale(axis, range, fixLow, span, lo = null) {
    const [min, max] = scaleLimits[axis];
    span = Math.max(min, Math.min(max, span));
    if (axis === 'power') { powerZoom = span; powerLo = Math.max(0, lo ?? range[0]); }
    else elevationZoom = { ref: api.ref, range: lo != null ? [lo, lo + span] : fixLow ? [range[0], range[0] + span] : [range[1] - span, range[1]] };
    draw();
  }
  // Mouse wheel on an axis (the margins left and right of the plot): zoom that axis around
  // the pointer; with Shift (or sideways scrolling) move it up and down. In the plot the
  // wheel still zooms the distance axis.
  profileGraph.addEventListener('wheel', event => {
    if (!chartBox || !chartScales || syncing || event.ctrlKey) return;
    const rect = profile.getBoundingClientRect(), x = event.clientX - rect.left, y = event.clientY - rect.top;
    const axis = x > chartBox.R ? 'power' : x < chartBox.L ? 'elevation' : null;
    const range = axis && chartScales[axis];
    if (!range) return;
    const amount = event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) ? (event.deltaX || event.deltaY) : event.deltaY;
    if (!amount) return;
    event.preventDefault(); event.stopPropagation();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? profile.clientHeight : 1;
    const height = chartBox.B - chartBox.T, span = range[1] - range[0];
    if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      // scroll: wheel down moves the view down (towards lower values)
      adjustScale(axis, range, true, span, range[0] - amount * unit * span / height);
    } else {
      const at = range[0] + Math.max(0, Math.min(1, (chartBox.B - y) / height)) * span;       // value under the pointer
      const [min, max] = scaleLimits[axis];
      const next = Math.max(min, Math.min(max, span * Math.exp(amount * unit / 300)));
      adjustScale(axis, range, true, next, at - (at - range[0]) * next / span);
    }
    wake();
  }, { passive: false, capture: true });
  function resetScale(axis) {
    if (axis === 'power') { powerZoom = null; powerLo = 0; }
    else elevationZoom = null;
    draw();
  }
  for (const handle of scaleHandles) {
    const axis = handle.dataset.axis, mark = +handle.dataset.mark;
    const fixLow = axis === 'power' || mark === 1000;
    const [min, max] = scaleLimits[axis];
    handle.setAttribute('aria-valuemin', min);
    handle.setAttribute('aria-valuemax', max);
    handle.addEventListener('pointerdown', event => {
      if (zoomDrag || event.button !== 0 || !chartBox || syncing) return;
      handle.focus({ preventScroll: true });
      handle.setPointerCapture(event.pointerId);
      zoomDrag = { handle, pointer: event.pointerId, y: event.clientY, range: chartScales[axis], height: chartBox.B - chartBox.T };
    });
    handle.addEventListener('pointermove', event => {
      if (zoomDrag?.handle !== handle || zoomDrag.pointer !== event.pointerId) return;
      const { y, range, height } = zoomDrag, dy = event.clientY - y;
      const span = range[1] - range[0], delta = fixLow ? dy : -dy;
      const fromFixedEdge = (fixLow ? mark - range[0] : range[1] - mark) * height / span;
      // Use the plotted mark as the grip when it is visible. Edge grips still
      // zoom smoothly when their numbered mark is outside the current range.
      const nextSpan = fromFixedEdge > 2 && fromFixedEdge <= height
        ? span * fromFixedEdge / Math.max(2, fromFixedEdge - delta)
        : span * Math.exp(3 * delta / height);
      adjustScale(axis, range, fixLow, nextSpan);
    });
    handle.addEventListener('lostpointercapture', event => {
      if (zoomDrag?.pointer === event.pointerId) zoomDrag = null;
    });
    handle.addEventListener('dblclick', () => resetScale(axis));
    handle.addEventListener('keydown', event => {
      if (!['ArrowUp', 'ArrowDown', 'Home'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Home') { resetScale(axis); return; }
      const range = chartScales?.[axis];
      if (range) adjustScale(axis, range, fixLow, (range[1] - range[0]) * (event.key === 'ArrowUp' ? 0.8 : 1.25));
    });
  }
  function placeScaleHandles() {
    if (chartBox) profileGraph.style.setProperty('--v-axis-width', `${chartBox.L}px`);
    for (const handle of scaleHandles) {
      const axis = handle.dataset.axis, mark = chartBox?.marks[axis]?.[handle.dataset.mark];
      handle.hidden = !mark;
      if (!mark) continue;
      const [lo, hi] = chartScales[axis];
      handle.style.top = `${mark.y}px`;
      handle.dataset.edge = mark.edge;
      handle.setAttribute('aria-valuenow', Math.round(hi - lo));
      handle.setAttribute('aria-valuetext', `${Math.round(lo)} to ${Math.round(hi)} ${axis === 'power' ? 'watts' : 'feet'}`);
    }
  }

  // ---------------------------------------------------------------- clips
  async function refreshClips(files) {
    const known = new Map((await loadClips()).map(c => [c.id, c]));
    $('vClipNotes').textContent = 'Reading…';
    const { clips: list, notes, unmatched: un, rides } = await buildClips(files, known, api.rider, msg => { $('vClipNotes').textContent = msg; });
    clips = list; unmatched = un; rideChoices = rides;
    net = clips.length ? new ClipNet(clips) : null;
    $('vClipNotes').innerHTML = notes.map(n => `<div class="err">${n}</div>`).join('') +
      (clips.length ? `${clips.length} clip${clips.length > 1 ? 's' : ''} ready.` : unmatched.length ? '' : 'No videos found.') +
      (unmatched.length ? ` ${unmatched.length} video${unmatched.length > 1 ? 's need' : ' needs'} its ride chosen below.` : '');
    fillClipList();
    // streets for each clip (online, once), in the background: riding can start meanwhile
    (async () => {
      for (const c of clips) {
        const have = await loadStreets('clip:' + c.id);
        if (!(have && have.ways.length) && navigator.onLine && c.ref.hasRoute) {
          try { await saveStreets('clip:' + c.id, await downloadStreets(c.prof)); } catch (e) { /* later */ }
        }
      }
    })();
  }
  let unmatched = [], rideChoices = [];
  function fillClipList() {
    const box = $('vClipList');
    box.innerHTML = '';
    // videos that need their ride chosen by hand
    for (const u of unmatched) {
      const row = document.createElement('div');
      row.className = 'cliprow';
      const sel = document.createElement('select');
      sel.innerHTML = '<option value="">which ride is this?</option>' + rideChoices.map((r, k) => {
        const when = r.prof.start ? new Date(r.prof.start * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
        return `<option value="${k}">${r.file.name} — ${when}, ${(r.prof.d[r.prof.d.length - 1] / 1000).toFixed(1)} km</option>`;
      }).join('');
      row.innerHTML = `<div><b>${u.file.name}</b><br><span class="warn">${u.info.duration ? fmtMin(u.info.duration) + ' video · ' : ''}ride not found by time or name — choose it:</span></div>`;
      const ok = document.createElement('button'); ok.className = 'primary'; ok.textContent = 'Pair';
      ok.onclick = async () => {
        if (sel.value === '') return;
        const clip = await pairByHand(u.file, u.info, rideChoices[+sel.value]);
        unmatched = unmatched.filter(x => x !== u);
        clips.push(clip); linkChapters(clips); net = new ClipNet(clips);
        fillClipList();
        $('vClipNotes').textContent = `Paired ${clip.label} — now tap Sync to line it up with the route.`;
      };
      row.append(sel, ok);
      box.appendChild(row);
    }
    clips.forEach((c, i) => {
      const [a, b] = c.videoRange;
      const row = document.createElement('div');
      row.className = 'cliprow' + (i === cur ? ' current' : '');
      const when = c.prof.start ? new Date(c.prof.start * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
      row.innerHTML = `<div><b>${c.label}</b><br><span class="muted">${when} · ride ${(c.ref.total / 1000).toFixed(1)} km · ` +
        `video ${c.duration ? fmtMin(c.duration) : '?'} covers ${(Math.max(0, a) / 1000).toFixed(1)}–${(Math.min(c.ref.total, b) / 1000).toFixed(1)} km · ` +
        `${c.synced ? '<span class="good">synced</span>' : '<span class="warn">sync not checked</span>'}</span></div>`;
      const ride = document.createElement('button'); ride.className = 'primary'; ride.textContent = 'Ride this';
      ride.onclick = () => { startClip(i, Math.max(0, a)); $('dlgClips').close(); };
      const sync = document.createElement('button'); sync.textContent = 'Sync';
      sync.onclick = () => { $('dlgClips').close(); openSync(i); };
      const del = document.createElement('button'); del.textContent = 'Forget';
      del.onclick = async () => { await deleteClip(c.id); clips.splice(i, 1); net = clips.length ? new ClipNet(clips) : null; if (cur === i) cur = -1; fillClipList(); };
      row.append(ride, sync, del);
      box.appendChild(row);
    });
  }
  const fmtMin = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

  // ---------------------------------------------------------------- ride library
  async function showLibrary(ask = false) {
    if (!canUseFolders()) { $('libBox').style.display = 'none'; return; }
    const dir = await libraryFolder(ask);
    $('libOpen').style.display = dir && dir.needsPermission ? '' : 'none';
    if (!dir) { $('libNote').innerHTML = 'Choose the folder that holds your rides (for example <b>garmin</b>): every RideVideo_….mp4 in it and its subfolders is listed here, one per ride.'; return; }
    if (dir.needsPermission) { $('libOpen').textContent = `Open library (${dir.name})`; $('libNote').textContent = 'Chrome needs your OK to read the library folder again (once per visit).'; return; }
    $('libNote').textContent = 'Reading the library…';
    const rides = await scanLibrary(dir, (i, n) => { $('libNote').textContent = `Reading the library: ${i} of ${n}…`; });
    $('libNote').textContent = rides.length ? `${rides.length} ride${rides.length > 1 ? 's' : ''} in ${dir.name}. Tick validated on the ones you've checked.` : `No ride videos (RideVideo_….mp4) in ${dir.name} or its subfolders.`;
    const box = $('libList'); box.innerHTML = '';
    for (const r of rides) {
      const row = document.createElement('div'); row.className = 'cliprow librow';
      const when = r.start ? new Date(r.start * 1000).toLocaleDateString([], { dateStyle: 'medium' }) : '';
      row.innerHTML = `<div><span class="lib-title">${r.title}</span>${r.phone ? '<span class="tag">phone size</span>' : ''}<br>` +
        `<span class="muted">${when} · ${r.km.toFixed(1)} km · ${r.climb} m up · ${r.minutes} min riding · video ${r.videoMin} min, ${r.gb.toFixed(1)} GB</span></div>`;
      const v = document.createElement('label'); v.innerHTML = `<input type="checkbox" ${r.validated ? 'checked' : ''}> validated`;
      v.querySelector('input').onchange = e => setValidated(r.id, e.target.checked);
      const go = document.createElement('button'); go.className = 'primary'; go.textContent = 'Ride this';
      go.onclick = async () => {
        $('libNote').textContent = `Opening ${r.title}…`;
        await refreshClips([r.file]);
        const i = clips.findIndex(c => c.file === r.file);
        if (i < 0) { $('libNote').textContent = 'Could not open this ride video.'; return; }
        startClip(i, Math.max(0, clips[i].videoRange[0]));
        $('dlgClips').close();
      };
      row.append(v, go); box.appendChild(row);
    }
  }
  $('libChoose').onclick = async () => { try { await chooseLibrary(); await showLibrary(true); } catch (e) { if (e.name !== 'AbortError') $('libNote').textContent = e.message; } };
  $('libOpen').onclick = () => showLibrary(true);

  // ---------------------------------------------------------------- online rides (streamed)
  async function showOnline() {
    const rides = await listOnline();
    $('onlineBox').style.display = rides.length ? '' : 'none';
    if (!rides.length) return;
    $('onlineNote').textContent = 'Streamed from this site: nothing to download first.';
    const box = $('onlineList'); box.innerHTML = '';
    for (const r of rides) {
      const row = document.createElement('div'); row.className = 'cliprow librow';
      row.innerHTML = `<div><span class="lib-title"></span><br><span class="muted"></span></div>`;
      row.querySelector('.lib-title').textContent = r.title;
      row.querySelector('.muted').textContent = r.note || `${(r.file.size / 1e6).toFixed(0)} MB`;
      const go = document.createElement('button'); go.className = 'primary'; go.textContent = 'Ride this';
      go.onclick = async () => {
        $('onlineNote').textContent = `Opening ${r.title}…`;
        try { await openOnline(r); $('dlgClips').close(); }
        catch (e) { $('onlineNote').textContent = `Could not open ${r.title}: ${e.message}`; }
      };
      row.append(go); box.appendChild(row);
    }
  }

  // open a streamed ride; its forward direction (from rides/index.json) unless you've set your own
  async function openOnline(r) {
    await refreshClips([r.file]);
    const i = clips.findIndex(c => c.file === r.file);
    if (i < 0) throw new Error('no ride data in this video');
    const c = clips[i];
    if (r.forward != null && !c.forward) {
      for (const m of c.chapters || [c]) { m.forward = r.forward * Math.PI / 180; await saveClip(m); }
    }
    if (r.lookUp != null) for (const m of c.chapters || [c]) m.lookUp = r.lookUp * Math.PI / 180;
    startClip(i, Math.max(0, c.videoRange[0]));
  }

  // a link straight to one ride: …/?ride=RideVideo_….mp4#video opens it and offers the sensors
  const linked = new URLSearchParams(location.search).get('ride');
  if (linked) (async () => {
    if (location.hash !== '#video') location.hash = 'video';
    $('readyTitle').textContent = 'Opening the ride…';
    $('dlgReady').showModal();
    try {
      const r = (await listOnline()).find(x => x.file.name === linked);
      if (!r) throw new Error(`${linked} is not among the rides on this site`);
      await openOnline(r);
      // a shared ride: the trainer follows the road unless you've chosen otherwise
      if (api.ctlMode === 'off') window.__rideDisplay?.setCtlMode('grade');
      $('readyTitle').textContent = r.title;
      $('readyNote').textContent = 'Connect your trainer and heart-rate strap (Chrome asks which device), then press Start when you ride. The trainer follows the road\'s slope (Resistance: route grade).';
    } catch (e) { $('readyTitle').textContent = 'Could not open the ride'; $('readyNote').textContent = e.message; }
  })();
  const relay = (btn, target) => { $(btn).onclick = () => { $(target).click(); $(btn).textContent = $(btn).textContent.replace(/^Connect/, 'Connecting'); }; };
  relay('readyTrainer', 'btnTrainer'); relay('readyHr', 'btnHr'); relay('readyCad', 'btnCad');
  $('readyGo').onclick = () => $('dlgReady').close();

  $('btnClips').onclick = () => { fillClipList(); $('dlgClips').showModal(); showLibrary(false); showOnline(); };
  $('vClipsClose').onclick = () => $('dlgClips').close();
  // A self-contained RideVideo needs one file, not permission to a folder.
  const openRidePicker = () => {
    $('dlgMenu').close(); $('dlgClips').close();
    $('vRideFile').click();
  };
  for (const id of ['btnOpenRide', 'mOpenRide', 'vOpenRide']) $(id).onclick = openRidePicker;
  $('vRideFile').onchange = async e => {
    const files = [...e.target.files]; e.target.value = '';
    if (!files.length) return;
    api.banner('Opening ride video…');
    try {
      await refreshClips(files);
      if (clips.length === 1 && clips[0].synced) {
        api.setMode('video');
        startClip(0, Math.max(0, clips[0].videoRange[0]));
      } else {
        if (!clips.length && !unmatched.length) $('vClipNotes').textContent = 'Choose a RideVideo MP4 made by Ride Video Maker.';
        $('dlgClips').showModal();
      }
    } catch (error) {
      $('vClipNotes').textContent = `Could not open this ride: ${error.message}`;
      $('dlgClips').showModal();
    } finally { api.banner(''); }
  };
  $('vFolderOptions').hidden = !canUseFolders();
  $('vFolder').style.display = canUseFolders() ? '' : 'none';
  $('vFolder').onclick = async () => {
    try {
      dirHandle = await window.showDirectoryPicker({ id: 'ride-videos', mode: 'read' });
      await saveMisc('folder', dirHandle);
      await refreshClips(await filesInFolder(dirHandle));
    } catch (e) { if (e.name !== 'AbortError') $('vClipNotes').textContent = e.message; }
  };
  $('vFiles').onchange = async e => { await refreshClips([...e.target.files]); e.target.value = ''; };
  // reopen last folder (Chrome asks once per visit)
  $('vReopen').onclick = async () => {
    const h = await loadMisc('folder');
    if (!h) { $('vClipNotes').textContent = 'No folder chosen yet.'; return; }
    try {
      if ((await h.queryPermission({ mode: 'read' })) !== 'granted' && (await h.requestPermission({ mode: 'read' })) !== 'granted') return;
      dirHandle = h; await refreshClips(await filesInFolder(h));
    } catch (e) { $('vClipNotes').textContent = e.message; }
  };

  function applyClipView(c) { view.forwardYaw = c.forward || 0; view.roll = c.roll || 0; view.tilt = c.tilt || 0; view.grav = c.grav || null; updateLevel(); }
  function startClip(i, p) {
    // a chaptered ride: start with the chapter that covers the start point
    const g = clips[i].chapters || [clips[i]];
    const pick = g.find(m => m.covers(p)) || clips[i];
    i = clips.indexOf(pick);
    pendingSeek = false;
    cur = i; setTimeout(updateTurnBtn);
    const c = clips[i];
    view.load(c.url);
    view.resetView(c.forward || 0, c.lookUp ?? -0.08); applyClipView(c);
    api.switchRef(c.ref, p, 'clip:' + c.id);
    $('vMsg').textContent = '';
    choices = [];
    showJunction();
    draw();
  }

  // ---------------------------------------------------------------- junctions
  function showJunction() {
    const box = $('vJunction');
    if (!choices.length) { box.style.display = 'none'; return; }
    const arrow = { left: '↰', right: '↱', straight: '↑', continue: '→' };
    box.style.display = 'flex';
    box.innerHTML = `<div class="jtitle">Junction in ${Math.max(0, Math.round(choices[0].inM / 10) * 10)} m</div>`;
    const keep = document.createElement('button');
    keep.textContent = `1 · stay on ${clips[cur].label}`;
    keep.onclick = () => { choices.forEach(ch => dismissed.add(jkey(ch))); choices = []; showJunction(); };
    box.appendChild(keep);
    choices.forEach((ch, n) => {
      const b = document.createElement('button');
      b.className = 'primary';
      b.textContent = `${n + 2} · ${arrow[ch.turn]} ${ch.turn === 'continue' ? 'continue on' : 'turn ' + ch.turn + ':'} ${clips[ch.clip].label}`;
      b.onclick = () => takeTurn(ch);
      box.appendChild(b);
    });
  }
  const dismissed = new Set();                    // junctions you chose to ride past
  const jkey = ch => `${cur}:${ch.clip}:${Math.round(ch.at / 50)}`;
  function takeTurn(ch) {
    const p = net.transfer(cur, api.pos, ch.clip);
    if (p == null) return;
    ch = { ...ch };
    const lookOff = view.yaw - (clips[cur].forward || 0);      // keep where you were looking
    const g = clips[ch.clip].chapters || [clips[ch.clip]];
    const cand = g.find(m => { const q = net.transfer(cur, api.pos, clips.indexOf(m)); return q != null && m.covers(q); }) || clips[ch.clip];
    pendingSeek = false;
    cur = clips.indexOf(cand); setTimeout(updateTurnBtn);
    const c = clips[cur];
    view.load(c.url);
    view.yaw = (c.forward || 0) + lookOff; applyClipView(c);
    api.switchRef(c.ref, p, 'clip:' + c.id);
    choices = []; showJunction();
  }
  window.addEventListener('keydown', e => {
    if (document.body.dataset.mode !== 'video' || !choices.length) return;
    const n = parseInt(e.key, 10);
    if (n === 1) { choices.forEach(ch => dismissed.add(jkey(ch))); choices = []; showJunction(); }
    else if (n >= 2 && choices[n - 2]) takeTurn(choices[n - 2]);
  });

  // ---------------------------------------------------------------- sync
  // Find a recognisable spot in the video, then click it on the map.
  let syncClip = -1;
  function openSync(i) {
    syncing = true; pendingSeek = false; syncClip = i; syncChanged = false;
    const c = clips[i];
    if (cur !== i) { cur = i; view.load(c.url); api.switchRef(c.ref, Math.max(0, c.videoRange[0]), 'clip:' + c.id); }
    screen.classList.add('syncing');
    $('vSync').style.display = 'flex';
    view.video.pause();
    drawSync();
  }
  function closeSync() {
    syncing = false; screen.classList.remove('syncing'); $('vSync').style.display = 'none';
    const c = clips[syncClip];
    if (c && !api.running) api.switchRef(c.ref, Math.max(0, c.videoRange[0]), 'clip:' + c.id);   // start where the video starts
    draw();
  }
  function drawSync() {
    if (!syncing) return;
    const c = clips[syncClip], v = view.video;
    const d = c.distAtVideo(v.currentTime || 0);
    D.drawRoute($('vSyncMap'), c.ref, { you: Math.max(0, Math.min(c.ref.total, d)), view: 'all', streets: api.streets });
    $('vSyncTime').textContent = `video ${fmtMin(v.currentTime || 0)} · ride +${fmtMin(Math.max(0, c.ref.elapsedAt(d)))} · ${(d / 1000).toFixed(2)} km`;
    $('vSyncSlider').max = Math.floor(v.duration || 0);
    $('vSyncSlider').value = Math.floor(v.currentTime || 0);
  }
  const seek = dt => { const v = view.video; v.currentTime = Math.max(0, Math.min((v.duration || 0) - 0.1, v.currentTime + dt)); };
  $('vSyncBack10').onclick = () => seek(-10); $('vSyncBack1').onclick = () => seek(-1);
  $('vSyncFwd1').onclick = () => seek(1); $('vSyncFwd10').onclick = () => seek(10);
  $('vSyncPlay').onclick = () => { const v = view.video; v.playbackRate = 1; v.paused ? v.play() : v.pause(); };
  $('vSyncSlider').oninput = e => { view.video.currentTime = +e.target.value; };
  let syncChanged = false;
  $('vSyncDone').onclick = () => {
    if (!syncChanged && !clips[syncClip]?.synced) {
      $('vSyncHint').innerHTML = '<span class="warn">Not saved yet:</span> tap <b>Ride starts here</b> at the moment you started the watch, or click the matching spot on the map. Tap Done again to close anyway.';
      syncChanged = true; return;
    }
    closeSync();
  };
  // the watch recording started at this video moment (ride clock 0 s)
  $('vSyncStart').onclick = async () => {
    const c = clips[syncClip];
    c.syncAt(0, view.video.currentTime); c.synced = true; syncChanged = true;
    await saveClip(c); linkChapters(clips, c);
    $('vSyncHint').textContent = `Saved: the ride starts at video ${fmtMin(view.video.currentTime)}. Check a spot later in the ride on the map, then Done.`;
    drawSync();
  };
  view.video.addEventListener('timeupdate', () => drawSync());
  $('vSyncMap').addEventListener('click', async e => {
    const c = clips[syncClip], cv = $('vSyncMap'), map = cv._toScreen;
    if (!map) return;
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    let best = null;
    for (let i = 0; i < c.ref.n; i++) {
      const [sx, sy] = map(c.prof.x[i], c.prof.y[i]);
      const dd = (sx - x) ** 2 + (sy - y) ** 2;
      if (!best || dd < best.dd) best = { dd, d: c.prof.d[i] };
    }
    if (!best || best.dd > 40 ** 2) { $('vSyncHint').textContent = 'Click closer to the route.'; return; }
    c.syncAt(c.ref.elapsedAt(best.d), view.video.currentTime);
    c.synced = true; syncChanged = true;
    await saveClip(c); linkChapters(clips, c);
    $('vSyncHint').textContent = `Synced at this spot. Check another spot to confirm, then Done.`;
    drawSync();
  });

  // ---------------------------------------------------------------- 12 tiles: this ride vs the reference ride
  const TILES = [
    ['out', 'Watt – output'], ['cad', 'Cadence'], ['hr', 'Heart rate – this ride'], ['el', 'Time – elapsed'], ['kj', 'kJ – work generated, this ride'], ['aet', 'Aerobic threshold (BPM) – this ride'],
    ['set', 'Watt – trainer setting', 1], ['dfa', 'DFA alpha 1'], ['hrRef', 'Heart rate – ref ride', 1], ['rem', 'Time – remaining', 1], ['kjRef', 'kJ – work generated, ref ride', 1], ['ant', 'Anaerobic threshold (BPM) – this ride'],
  ];
  const tile = {};
  for (const [key, label, isRef] of TILES) {
    const box = document.createElement('div'); if (isRef) box.className = 'ref';
    const l = document.createElement('div'); l.className = 'label'; l.textContent = label;
    const v = document.createElement('div'); v.className = 'v'; v.textContent = '–';
    box.append(l, v); $('vTiles').append(box); tile[key] = v;
  }
  const hms = s => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
  let thrFor = -1, thr = { aet: null, ant: null };
  // the threshold crossings of this ride, recomputed when the ride has grown
  function zonesNow() {
    const S = api.S;
    if (S.alpha1.length !== thrFor) { thrFor = S.alpha1.length; thr = alphaCrossings(S.hr, S.alpha1, S.alpha1Ok); }
    return thr;
  }
  function fillTiles({ t, you, hr }) {
    const S = api.S, live = api.live, now = Date.now();
    const fresh = now - live.tPower < 3000, p3 = api.avgLast(S.power, 3);
    const out = api.running && p3 != null ? Math.round(p3) : fresh ? Math.round(live.power ?? 0) : null;
    const last = api.links.trainer?.control?.last;
    const set = last && last.kind === 'power' && last.ok && api.ctlMode !== 'off' ? Math.round(last.value) : null;
    const sensorFresh = now - (live.tCad || 0) < 3000;
    const cad = fresh && live.cadence != null ? Math.round(live.cadence) : sensorFresh ? live.cadSensor : null;
    const alphaOk = live.alpha1 != null && now - (live.tAlpha || 0) < 8000;
    const w = api.workVsGhost(you), kj = (api.last(S.work) ?? 0) / 1000;
    zonesNow();
    const rh = api.last(S.refHr), total = api.ref?.totalTime;
    const show = (k, v) => { tile[k].textContent = v == null || v === '' ? '–' : v; };
    show('out', out); show('set', set); show('cad', cad); show('hr', hr); show('hrRef', rh ? Math.round(rh) : null);
    show('dfa', alphaOk ? live.alpha1.toFixed(2) : null);
    show('el', hms(t)); show('rem', total ? hms(total - t) : null);
    show('kj', kj ? kj.toFixed(1) : (api.running ? '0.0' : null)); show('kjRef', w ? w.ref.toFixed(1) : null);
    show('aet', thr.aet); show('ant', thr.ant);
  }

  // ---------------------------------------------------------------- per tick / frame
  // junction choices (1 Hz)
  function onTick() {
    if (cur < 0 || !net || syncing) return;
    const p = api.pos, c = clips[cur];
    const all = net.ahead(cur, p);
    choices = all.filter(ch => !dismissed.has(jkey(ch)));
    // end of this clip: carry on automatically on a clip that continues the road
    if (p >= c.ref.total - 5) {
      const cont = all.find(ch => ch.end);
      if (cont) { takeTurn(cont); return; }
    }
    showJunction();
  }

  // every animation frame: steer the video
  view.onFrame = () => {
    if (document.body.dataset.mode !== 'video' || syncing || cur < 0) return;
    const c = clips[cur];
    if (!c || c.ref !== api.ref) return;
    const p = pendingSeek ? api.pos : api.posNow();
    // past the end (or before the start) of this chapter: switch to the chapter that has it
    if (c.chapters && c.chapters.length > 1 && !c.covers(p)) {
      let next = c.chapters.find(m => m.covers(p));
      if (!next && pendingSeek) {
        // An explicit seek can land on route points beyond both video endpoints.
        const first = c.chapters[0], last = c.chapters[c.chapters.length - 1];
        if (p < first.videoRange[0]) next = first;
        else if (p > last.videoRange[1]) next = last;
      }
      if (next && next !== c) {
        const lookYaw = view.yaw;
        cur = clips.indexOf(next); view.load(next.url); view.yaw = lookYaw; applyClipView(next);
        return;
      }
    }
    const target = c.videoTime(p);
    // video seconds per metre here, times your speed
    let dvd = (c.videoTime(p + 5) - c.videoTime(p - 5)) / 10;
    if (!Number.isFinite(dvd)) dvd = 1 / Math.max(1, api.live.speedNow || 1);
    const flow = api.running && api.live.moving ? Math.max(0, Math.min(4, dvd * (api.live.speedNow || 0))) : 0;
    if (pendingSeek && view.ready && !view.video.seeking) {
      pendingSeek = false;
      if (Number.isFinite(target)) {
        const v = view.video;
        const time = clamp(target, v.duration || Infinity);
        if (Math.abs(time - v.currentTime) > 0.02) v.currentTime = time;
      }
    }
    follower.update(target, flow);
    // video exported with World Lock: its picture keeps the direction the camera
    // had when recording started, so turn the view by how much the road has turned since
    if (c.worldLock && view.is360 && c.ref.hasRoute) {
      const want = c.heading(p) - c.heading(Math.max(0, c.distAtVideo(0)));
      let diff = Math.atan2(Math.sin(want - view.extraYaw), Math.cos(want - view.extraYaw));
      view.extraYaw += diff * 0.15;                       // smooth
    } else view.extraYaw = 0;
    const msg = follower.state === 'before' ? 'The video starts a little further on' : follower.state === 'after' ? 'End of this video'
      : follower.state === 'gap' ? 'No video for this part (the camera was off)' : '';
    if ($('vMsg').dataset.state !== follower.state) { $('vMsg').textContent = msg; $('vMsg').dataset.state = follower.state; }
  };

  // ---------------------------------------------------------------- drawing
  let lastState = null;
  function render(state) { lastState = state; draw(); }
  // the course's set power on the distance axis of the reference (same seconds)
  // The ride may start earlier or later than the program, so the first step is the anchor:
  // find where the set power first jumps, find the same jump in the reference's power, and
  // slide the green line by the difference (the start stays free).
  function firstStep(values, from, mid) {
    for (let i = from; i < values.length; i++) if (values[i] >= mid) return i;
    return -1;
  }
  const stepShift = new WeakMap();
  function setPowerShift(raw, data) {
    if (stepShift.has(raw) && stepShift.get(raw).data === data) return stepShift.get(raw).shift;
    let shift = 0;
    const base = raw[0], jump = raw.findIndex(w => Number.isFinite(w) && Math.abs(w - base) >= 30);
    if (jump > 0 && data?.raw?.length) {
      const up = raw[jump] > base, mid = (base + raw[jump]) / 2;
      const ride = [];                                           // 5 s average of the reference's power
      for (let i = 0; i < data.raw.length; i++) {
        let sum = 0, n = 0;
        for (let k = Math.max(0, i - 4); k <= i; k++) if (Number.isFinite(data.raw[k])) { sum += data.raw[k]; n++; }
        ride.push(n ? (up ? sum / n : -sum / n) : -Infinity);
      }
      const hit = firstStep(ride, 0, up ? mid : -mid);
      if (hit >= 0) shift = hit - 2 - jump;                       // -2: the average lags half its window
    }
    stepShift.set(raw, { data, shift });
    return shift;
  }
  function setPowerLine(data) {
    const raw = api.course?.raw;
    if (!raw || !data?.distance) return null;
    const shift = setPowerShift(raw, data), n = data.distance.length;
    const power = [];
    for (let i = 0; i < n; i++) { const j = i - shift; power.push(raw[j < 0 ? 0 : j] ?? raw[raw.length - 1]); }
    return n > 1 ? { distance: data.distance.slice(0, n), power } : null;
  }
  function drawProfile() {
    const ref = api.ref, { you, ghost } = lastState, data = referenceData(ref);
    const { elevation, power: [wattsLow, wattsHigh] } = chartScales, watts = wattsHigh - wattsLow;
    const rider = (traces.get(ref) || []).map(point => point && [point[0], riderAverage.power[point[1]]]);
    chartBox = D.drawElevationPlain(profile, ref, {
      you, ghost, team: api.teamAt(), rider, reference: data?.power.length ? data : null, setPower: setPowerLine(data), elevation, watts, wattsLow,
      distanceRange: visibleDistance(ref), fmtTime: api.fmtTime,
    });
    // where the ghost is on the original ride: its elapsed time and distance from the start
    const onRoute = ref?.total && ghost != null ? Math.max(0, Math.min(ghost, ref.total)) : null;
    $('vGhostTime').textContent = onRoute != null ? api.fmtTime(ref.elapsedAt(onRoute)) : '–';
    $('vGhostDist').textContent = onRoute != null ? `${(onRoute / 1000).toFixed(2)} km` : '–';
    placeScaleHandles();
  }
  function draw() {
    if (document.body.dataset.mode !== 'video' || !lastState) return;
    const { t, you, ghost, gapM, gapS, hr } = lastState;
    const S = api.S, live = api.live;
    if (layout.numbers.on) {
      const p3 = api.avgLast(S.power, 3), fresh = Date.now() - live.tPower < 3000;
      const set = (id, v) => { $(id).textContent = v; };
      const myP = api.running && p3 != null ? Math.round(p3) : fresh ? Math.round(live.power ?? 0) : null;
      // power: what the trainer is set to (ERG), else what you push
      const ctl = api.links.trainer?.control, last = ctl?.last;
      if (last && last.kind === 'power' && last.ok && api.ctlMode !== 'off') {
        set('vPowerLabel', 'Trainer set, W'); set('vPower', Math.round(last.value)); set('vTarget', myP != null ? `you ${myP} W` : '');
      } else {
        set('vPowerLabel', 'Power, W'); set('vPower', myP ?? '–');
        set('vTarget', api.ref?.hasPower && you != null ? `ghost ${Math.round(api.ref.at('p', Math.min(you, api.ref.total)))} W` : '');
      }
      // grade under your wheels (the reference route at your position)
      const gr = api.ref && api.ref.hasAlt && you != null ? api.ref.gradeFraction(Math.min(you, api.ref.total)) * 100 : null;
      set('vGrade', gr != null ? `${gr >= 0 ? '' : '−'}${Math.abs(gr).toFixed(1)} %` : '–');
      set('vGradeS', last && last.kind === 'grade' && last.ok ? `trainer ${(last.value * 100).toFixed(1)} %` : api.braking ? 'braking' : '');
      // cadence from the trainer (the cadence sensor if the trainer gives none)
      const sensorFresh = Date.now() - (live.tCad || 0) < 3000;
      if (fresh && live.cadence != null) { set('vCad', Math.round(live.cadence)); set('vCadS', sensorFresh ? `sensor ${live.cadSensor}` : 'rpm'); }
      else if (sensorFresh) { set('vCad', live.cadSensor); set('vCadS', 'sensor'); }
      else { set('vCad', '–'); set('vCadS', ''); }
      set('vHr', hr ?? '–');
      { const fresh = live.alpha1 != null && Date.now() - (live.tAlpha || 0) < 8000; set('vAlpha', fresh ? live.alpha1.toFixed(2) : '–'); set('vAlphaS', fresh ? (live.alpha1Ok ? '0.75 = threshold' : 'unreliable') : ''); }
      const rh = api.last(S.refHr); set('vHrS', rh ? `ghost ${Math.round(rh)}` : '');
      // energy: what you've put in so far minus what the original rider had at this spot
      const w = api.workVsGhost(you);
      if (w) { $('vWork').textContent = `${w.used >= 0 ? '+' : '−'}${Math.abs(w.used).toFixed(1)} kJ`; set('vWorkS', `ghost ${Math.round(w.ref)} kJ here`); }
      else { set('vWork', '–'); set('vWorkS', ''); }
      set('vSpeed', S.speed.length && api.running ? (api.last(S.speed) * 3.6).toFixed(1) : '–');
      set('vSpeedRef', api.ref && you != null ? `km/h · ghost ${api.ref.speedIcon}${api.ref.at('v', you).toFixed(1)}` : 'km/h');
      set('vTime', api.fmtTime(t));
      set('vDist', ((you ?? api.odo) / 1000).toFixed(2));                     // where you are on the route
      const g = $('vGap');
      if (api.ref && gapM != null) { g.textContent = `${api.sign(gapM)} m`; g.className = 'v ' + api.gapClass(gapM); set('vGapS', `${api.sign(gapS)} s`); }
      else { g.textContent = '–'; g.className = 'v'; set('vGapS', ''); }
    }
    if (layout.tiles.on) fillTiles(lastState);
    const ref = api.ref, canSeek = !!ref?.total;
    if (distanceZoom?.ref !== ref) distanceZoom = null;
    for (const button of ['vBack15', 'vForward15', 'vPlay', 'vMoveMe']) $(button).disabled = !canSeek;
    profile.setAttribute('aria-disabled', String(!canSeek));
    profile.setAttribute('aria-valuemax', String(Math.round(ref?.total || 0)));
    profile.setAttribute('aria-valuenow', String(Math.round(ghost ?? 0)));
    profile.setAttribute('aria-valuetext', canSeek
      ? `${((ghost ?? 0) / 1000).toFixed(2)} km, ${api.fmtTime(ref.elapsedAt(ghost ?? 0))} elapsed` : 'No ride loaded');
    if (layout.elev.on || layout.scatter.on || layout.trace.on || layout.program.on) {
      const data = referenceData(ref);
      if (riderAverage.seconds !== averageSeconds || riderAverage.power.length !== riderPower.length) riderAverage = averageData(riderPower);
      const now = data && ghost != null ? sampleIndex(ref, ref.timeAt(ghost)) : -1;
      const autoWatts = Math.max(150, Math.ceil(Math.max(data?.peak ?? 0, riderAverage.peak) / 50) * 50);
      const watts = powerZoom ?? Math.min(scaleLimits.power[1], autoWatts);
      if (elevationZoom?.ref !== ref) elevationZoom = null;
      const elevation = elevationZoom?.range ?? data?.elevation;
      chartScales = { elevation, power: powerZoom ? [powerLo, powerLo + watts] : [0, watts] };
      if (layout.elev.on) drawProfile();
      if (layout.scatter.on) D.drawScatter($('vScatter'), riderAverage.power, riderHr, riderPower.length - 1,
        { avg: averageSeconds, zones: zonesNow(), comparison: { ghost: data ? { power: data.power, hr: data.hr, now } : null, maxWatts: watts } });
      if (layout.program.on) {
        // always both: the program (the course, else the reference ride) and what you put out (from the ride itself)
        const planned = api.course?.raw || data?.raw || [];
        const out = outputAverage();
        const peak = Math.max(150, ...planned.filter(Number.isFinite), D.typicalPowerPeak(out));
        D.drawProgram($('vProgram'), { planned, output: out, now: api.S.power.length, maxWatts: powerZoom ?? Math.ceil(peak * 1.04 / 40) * 40 });
      }
      if (layout.trace.on) D.drawTrace($('vTrace'), videoTrace(data, now), { window: TRACE_SECONDS, maxWatts: watts });
    }
    const c = clips[cur];
    const vidAt = c && c.ref === api.ref && view.ready ? c.distAtVideo(view.video.currentTime) : null;
    if (layout.map.on) {
      D.drawRoute($('vMap'), api.ref, { you: you ?? 0, ghost, view: mapWhole ? 'all' : 'follow', span: 300, done: you ?? 0, streets: api.streets, videoAt: vidAt, team: api.teamAt() });
      $('vMapInfo').textContent = vidAt == null ? '' :
        `video ${fmtMin(view.video.currentTime)} = ${(vidAt / 1000).toFixed(2)} km · you ${((you ?? 0) / 1000).toFixed(2)} km · ghost ${((ghost ?? 0) / 1000).toFixed(2)} km`;
    }
  }
  const resize = new ResizeObserver(() => draw());
  resize.observe(screen);
  resize.observe(profile);
  setInterval(() => { if (document.body.dataset.mode === 'video' && !view.video.paused) draw(); }, 400);

  function enter() {
    if (!clips.length && !live.state.active) {
      $('vMsg').textContent = 'Tap Open ride video and choose your RideVideo MP4';
    }
    wake();
  }
  function leave() { dock(); live.stop(); view.video.pause(); document.body.classList.remove('chromeless'); }
  function onNewRide() {
    riderPower.length = riderHr.length = riderGhost.length = 0;
    riderAverage = { seconds: 0, power: [], peak: 0 };
    traces.clear(); trace = null;
    choices = []; dismissed.clear(); showJunction();
  }

  // ---------------------------------------------------------------- Float window
  const floatBtn = $('vFloat');
  floatBtn.hidden = !('documentPictureInPicture' in window);
  function dock() {
    if (!pipWin) return;
    const w = pipWin; pipWin = null;
    store.set('videoPipLayout2', layout);
    layout = mainLayout; mainLayout = null;
    screen.append(...panels);
    panels.forEach(place);
    floatBtn.textContent = '⧉ Float'; floatBtn.title = 'Pop the panels out into a small window that stays on top of other apps';
    try { w.close(); } catch (e) { /* already closed */ }
    draw();
  }
  async function float() {
    if (pipWin) { dock(); return; }
    const size = store.get('videoPipSize', { width: 491, height: 340 });
    let w;
    try { w = await window.documentPictureInPicture.requestWindow({ width: size.width, height: size.height }); }
    catch (e) { api.banner(`Could not open the Float window: ${e.message}`); return; }
    // the same styles as this page
    for (const sheet of document.styleSheets) {
      const st = w.document.createElement('style');
      try { st.textContent = [...sheet.cssRules].map(r => r.cssText).join('\n'); } catch (e) { continue; }
      w.document.head.append(st);
    }
    w.document.title = 'Ride Display';
    const host = w.document.createElement('div');
    host.id = 'pipScreen';
    host.style.cssText = 'position:fixed;inset:0;overflow:hidden;background:#0b0f14;--v-panel-opacity:.92';
    w.document.body.style.cssText = 'margin:0;background:#0b0f14;overflow:hidden';
    w.document.body.append(host);
    pipWin = w;
    mainLayout = layout;
    layout = { ...PIP_LAYOUT, ...store.get('videoPipLayout2', {}) };
    host.append(...panels);
    panels.forEach(place);
    floatBtn.textContent = '⧉ Dock'; floatBtn.title = 'Put the panels back on this screen';
    const ro = new w.ResizeObserver(() => { store.set('videoPipSize', { width: w.innerWidth, height: w.innerHeight }); draw(); });
    ro.observe(host);
    w.addEventListener('pagehide', () => { if (pipWin === w) dock(); });
    draw();
  }
  floatBtn.onclick = float;

  // tests
  window.__video = { get clips() { return clips; }, get cur() { return cur; }, get choices() { return choices; }, view, follower, startClip, takeTurn, refreshClips, openSync, net: () => net };
  return { render, onTick, enter, leave, onNewRide, recordRider, breakPowerTrace };
}

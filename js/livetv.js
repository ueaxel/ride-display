// Live TV under the floating panels of the video screen.
// A pasted link becomes either a YouTube embed (live streams such as PBS NewsHour
// are on YouTube), a plain video element (.m3u8 HLS, .mp4, .webm), or, as a last
// try, an iframe of the page. The panels stay on top; nothing here touches the ride.

export const PRESETS = [
  // PBS NewsHour's YouTube channel; the embed plays whatever the channel is streaming live
  { name: 'PBS NewsHour', url: 'https://www.youtube.com/channel/UC6ZFN9Tx6xh-skXCuRHCDpQ' },
];

const YT_HOSTS = /^(www\.|m\.|music\.)?youtube(-nocookie)?\.com$/;
const ID = /^[\w-]{11}$/;
const CHANNEL = /^UC[\w-]{22}$/;

// -> { kind: 'youtube'|'hls'|'file'|'page', src } or { error }
export function parseLiveSource(text) {
  let u;
  try { u = new URL(String(text || '').trim()); } catch (e) { return { error: 'That is not a web address.' }; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { error: 'Use an http(s) address.' };
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean);
  const yt = (path) => ({ kind: 'youtube', src: `https://www.youtube.com/embed/${path}${path.includes('?') ? '&' : '?'}autoplay=1&mute=1&playsinline=1&rel=0` });
  if (host === 'youtu.be' && ID.test(parts[0] || '')) return yt(parts[0]);
  if (YT_HOSTS.test(host)) {
    const v = u.searchParams.get('v');
    if (parts[0] === 'watch' && ID.test(v || '')) return yt(v);
    if ((parts[0] === 'live' || parts[0] === 'embed' || parts[0] === 'shorts') && ID.test(parts[1] || '')) return yt(parts[1]);
    if (parts[0] === 'embed' && parts[1] === 'live_stream' && CHANNEL.test(u.searchParams.get('channel') || '')) return yt(`live_stream?channel=${u.searchParams.get('channel')}`);
    if (parts[0] === 'channel' && CHANNEL.test(parts[1] || '')) return yt(`live_stream?channel=${parts[1]}`);
    return { error: 'For YouTube paste the link of the live video (watch?v=… or /live/…), or a /channel/UC… address. An @name address cannot be embedded.' };
  }
  if (/\.m3u8$/i.test(u.pathname)) return { kind: 'hls', src: u.href };
  if (/\.(mp4|webm|mov|m4v)$/i.test(u.pathname)) return { kind: 'file', src: u.href };
  return { kind: 'page', src: u.href };
}

let hlsLoading = null;
function loadHlsJs() {
  if (window.Hls) return Promise.resolve(window.Hls);
  hlsLoading ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js';
    s.onload = () => resolve(window.Hls);
    s.onerror = () => { hlsLoading = null; reject(new Error('Could not load the HLS player (needs a network).')); };
    document.head.append(s);
  });
  return hlsLoading;
}

// box: the element the picture goes into. Returns { play(text), stop(), active }.
export function initLiveTv(box, { onChange } = {}) {
  let hls = null;
  const state = { active: false, kind: '', src: '' };
  function stop() {
    if (hls) { hls.destroy(); hls = null; }
    for (const v of box.querySelectorAll('video')) { v.pause(); v.removeAttribute('src'); v.load(); }
    box.replaceChildren();
    box.hidden = true;
    Object.assign(state, { active: false, kind: '', src: '' });
    onChange?.(state);
  }
  async function play(text) {
    const s = parseLiveSource(text);
    if (s.error) throw new Error(s.error);
    stop();
    let el;
    if (s.kind === 'youtube' || s.kind === 'page') {
      el = document.createElement('iframe');
      el.allow = 'autoplay; fullscreen; picture-in-picture; encrypted-media';
      el.referrerPolicy = 'strict-origin-when-cross-origin';
      el.allowFullscreen = true;
      el.src = s.src;
    } else {
      el = document.createElement('video');
      Object.assign(el, { muted: true, autoplay: true, playsInline: true, controls: true });
      if (s.kind === 'hls' && !el.canPlayType('application/vnd.apple.mpegurl')) {
        const Hls = await loadHlsJs();
        if (!Hls?.isSupported()) throw new Error('This browser cannot play HLS streams.');
        hls = new Hls({ lowLatencyMode: true });
        hls.loadSource(s.src); hls.attachMedia(el);
        hls.on(Hls.Events.ERROR, (e, d) => { if (d.fatal) onChange?.({ ...state, error: `Stream error: ${d.details}` }); });
      } else el.src = s.src;
      el.play?.().catch(() => { /* needs a click: the controls are on */ });
    }
    box.append(el);
    box.hidden = false;
    Object.assign(state, { active: true, kind: s.kind, src: s.src });
    onChange?.(state);
    return s;
  }
  box.hidden = true;
  return { play, stop, state };
}

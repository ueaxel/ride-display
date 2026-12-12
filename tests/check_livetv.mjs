// node tests/check_livetv.mjs: pasted links become the right kind of live TV source.
import { parseLiveSource, PRESETS } from '../js/livetv.js';
let fails = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };
const kind = u => { const r = parseLiveSource(u); return r.error ? 'error' : r.kind; };
const emb = 'https://www.youtube.com/embed/';
const tail = '?autoplay=1&mute=1&playsinline=1&rel=0';
check('watch link', parseLiveSource('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5').src, emb + 'dQw4w9WgXcQ' + tail);
check('short link', parseLiveSource('https://youtu.be/dQw4w9WgXcQ?si=x').src, emb + 'dQw4w9WgXcQ' + tail);
check('/live/ link', parseLiveSource('https://www.youtube.com/live/dQw4w9WgXcQ').src, emb + 'dQw4w9WgXcQ' + tail);
check('channel link plays its live stream', parseLiveSource('https://www.youtube.com/channel/UC6ZFN9Tx6xh-skXCuRHCDpQ').src, emb + 'live_stream?channel=UC6ZFN9Tx6xh-skXCuRHCDpQ&autoplay=1&mute=1&playsinline=1&rel=0');
check('PBS NewsHour preset parses', kind(PRESETS[0].url), 'youtube');
check('@handle cannot be embedded', kind('https://www.youtube.com/@PBSNewsHour'), 'error');
check('hls', kind('https://example.com/live/index.m3u8?token=1'), 'hls');
check('mp4', kind('https://example.com/a.mp4'), 'file');
check('other page', kind('https://example.com/watch'), 'page');
check('not a url', kind('pbs news'), 'error');
check('javascript: refused', kind('javascript:alert(1)'), 'error');
process.exit(fails ? 1 : 0);

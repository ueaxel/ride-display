// node tests/check_strava.mjs: Strava stream helpers (no network): csv, targets, rate limits, streams -> .fit
import { parseCsv, targets, parseLimits, secondsToNextWindow, gpxStart, streamsToSession, sessionToFit, sanitize } from '../strava-streams/lib.mjs';
import { summarizeFit } from '../js/ridelib.js';
import { loadSeries } from '../js/ridedata.js';
let fails = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };
const near = (name, v, lo, hi) => { const ok = v >= lo && v <= hi; if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, v, `(want ${lo}..${hi})`); };

const csv = 'Activity ID,Activity Date,Activity Name,Activity Type,Filename,Average Heart Rate\n' +
  '111,"Jun 6, 2017, 9:49:32 PM","Ride, with ""quotes""",Ride,activities/111.gpx,\n' +
  '222,"Jun 7, 2017, 9:00:00 PM",Evening walk,Walk,activities/222.gpx,\n' +
  '333,"Jan 2, 2026, 1:00:00 AM",Watch ride,Ride,activities/333.fit.gz,150\n' +
  '444,"Jun 8, 2017, 8:00:00 AM","Two\nlines",Virtual Ride,activities/444.gpx,\n';
const rows = parseCsv(csv);
check('csv rows', rows.length, 4);
check('csv quotes and commas inside a field', rows[0]['Activity Name'], 'Ride, with "quotes"');
check('csv line break inside quotes', rows[3]['Activity Name'], 'Two\nlines');
check('targets: cycling rides with a .gpx only', targets(rows).map(t => t.id), ['111', '444']);
check('targets with all sports', targets(rows, { allSports: true }).map(t => t.id), ['111', '222', '444']);
check('rate limit headers', [parseLimits('100,1000'), parseLimits('7,812'), parseLimits(null)], [[100, 1000], [7, 812], []]);
near('seconds to the next 15-minute window', secondsToNextWindow(Date.UTC(2026, 0, 1, 10, 7, 30)), 440, 460);
check('gpx start', gpxStart('<gpx><metadata><time>2017-06-06T21:49:32Z</time></metadata></gpx>'), Date.UTC(2017, 5, 6, 21, 49, 32));
check('file names are safe', sanitize('a/b:c*d?  "e"'), 'a b c d e');

// streams -> .fit: 300 s ride with heart rate, power, cadence and a position
const n = 300, idx = Array.from({ length: n }, (_, i) => i);
const streams = { time: { data: idx }, distance: { data: idx.map(i => i * 6) }, velocity_smooth: { data: idx.map(() => 6) }, heartrate: { data: idx.map(i => 120 + (i % 40)) }, watts: { data: idx.map(() => 180) }, cadence: { data: idx.map(() => 85) },
  altitude: { data: idx.map(i => 10 + i / 10) }, latlng: { data: idx.map(i => [53.35, -6.26 + i * 0.00008]) } };
const start = Date.UTC(2017, 5, 6, 21, 49, 32), S = streamsToSession(streams, start), bytes = sessionToFit(S);
const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const sum = summarizeFit(buf, 'x.fit'), ser = loadSeries(buf);
check('fit from streams: start, heart rate, power, cadence, gps', [Math.abs(sum.start - start) <= 1000, sum.has.hr, sum.has.power, sum.has.cadence, sum.has.gps], [true, true, true, true, true]);
near('fit distance km', sum.km, 1.7, 1.85);
check('heart rate values survive', [ser.hr[0], ser.hr[39], ser.n], [120, 159, n]);
// a ride with no heart rate stream gives no heart rate (the script then writes a .none marker instead)
const noHr = streamsToSession({ ...streams, heartrate: undefined }, start);
check('no heart-rate stream: no heart rate in the session', noHr.hr.every(v => v == null), true);
let e1 = null; try { streamsToSession({}, start); } catch (e) { e1 = e.message; } check('no time stream is an error', e1, 'no time stream');
process.exit(fails ? 1 : 0);

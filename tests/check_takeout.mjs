// node tests/check_takeout.mjs: Takeout heart rate joined to a .gpx ride (made-up data)
import { parseHrCsv, daysFor, hrAt, joinRide, rideToFit } from '../takeout-hr/lib.mjs';
import { summarizeFit, summarizeGpx, dedupeRides } from '../js/ridelib.js';
import { loadSeries } from '../js/ridedata.js';
let fails = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };
const buffer = b => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);

check('csv: header and empty lines skipped', parseHrCsv('timestamp,beats per minute,data source\n2020-01-01T00:00:05Z,75.0,X\n\n').map(s => s.hr), [75]);
check('days: the day before is read too', daysFor(Date.UTC(2020, 0, 2, 12) / 1000, Date.UTC(2020, 0, 2, 13) / 1000), ['2020-01-01', '2020-01-02']);
check('days: a ride over midnight', daysFor(Date.UTC(2020, 0, 2, 23) / 1000, Date.UTC(2020, 0, 3, 1) / 1000), ['2020-01-01', '2020-01-02', '2020-01-03']);
check('interpolated between close samples, empty across a gap', hrAt([{ t: 0, hr: 100 }, { t: 10, hr: 110 }, { t: 100, hr: 150 }], [-1, 0, 5, 10, 50, 100, 101]), [null, 100, 105, 110, null, 150, null]);

// 10 minutes at one point per second, about 6 m/s; heart rate every 5 s for the first 6 minutes only
const start = Date.UTC(2020, 5, 1, 14, 0, 0), n = 600, idx = Array.from({ length: n }, (_, i) => i);
const gpx = `<?xml version="1.0"?><gpx><trk><name>Test ride</name><type>cycling</type><trkseg>${idx.map(i => `<trkpt lat="53.3500000" lon="${(-6.26 + i * 0.00009).toFixed(7)}"><ele>${(10 + i / 60).toFixed(1)}</ele><time>${new Date(start + i * 1000).toISOString()}</time></trkpt>`).join('')}</trkseg></trk></gpx>`;
const samples = Array.from({ length: 73 }, (_, i) => ({ t: start / 1000 + i * 5, hr: 120 + (i % 10) }));
const { S, coverage } = joinRide(gpx, [...samples].reverse());
check('coverage is the share of time with heart rate', Math.round(coverage * 100), 60);
check('heart rate on the points, none after the sensor stopped', [S.hr[0], S.hr[5], S.hr[360], S.hr[361], S.hr[599]], [120, 121, 122, null, null]);

const fit = buffer(rideToFit(S)), a = summarizeFit(fit, 'with-hr.fit'), g = summarizeGpx(gpx, 'x.gpx'), ser = loadSeries(fit);
check('fit: same start, heart rate and position, no power', [Math.abs(a.start - g.start) <= 1000, a.has.hr, a.has.gps, a.has.power, a.indoor], [true, true, true, false, false]);
check('fit: same distance as the gpx', Math.abs(a.km - g.km) < 0.01, true);
check('fit: values survive', [ser.n, ser.hr[0], ser.hr[599] ?? null, ser.power[0] ?? null], [n, 120, null, null]);
const d = dedupeRides([{ ...g, path: 'x.gpx' }, { ...a, path: 'with-hr.fit' }]);
check('one ride in the list, the copy with heart rate', [d.rides.length, d.dupes, d.rides[0].path], [1, 1, 'with-hr.fit']);
process.exit(fails ? 1 : 0);

// node tests/check_rawecg.mjs: ECG frames that arrive bunched together keep their sample order in the raw CSV;
// and the GPS odometer counts what you ride, not the wobble of standing still.
import { RawLog } from '../js/rawlog.js';
import { GpsOdometer } from '../js/ghost.js';
let fails = 0;
const check = (name, ok) => { if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name); };
const r = new RawLog();
r.on = true; r.rec = { start: 1000, t: [], col: [], val: [] };
let v = 0;
for (const at of [2000, 2560, 2700, 2710, 3800, 9000]) r.ecg(Array.from({ length: 73 }, () => v++), 130, at);   // 3rd and 4th come early
const rows = r.csv().trim().split('\n').slice(1).map(l => +l.split(',')[16]);
check('every sample is there, in the order it was sent', rows.length === v && rows.every((x, i) => x === i));
check('after seconds of silence the clock follows the arrival again', Math.abs(r.rec.t[r.rec.t.length - 1] - 8000) <= 1);
const o = new GpsOdometer();
let m = 0;
for (let i = 0; i <= 100; i++) m += o.step({ lat: 37.9 + i * 5 / 111320, lon: -122.2, acc: 4, speed: 5 });
check('100 steps of 5 m make about 500 m', Math.abs(m - 500) < 3);
let still = 0;
for (let i = 0; i < 100; i++) still += o.step({ lat: 37.9 + (500 + (i % 2)) / 111320, lon: -122.2, acc: 4, speed: 0 });
check('standing still adds nothing', still === 0);
process.exit(fails ? 1 : 0);

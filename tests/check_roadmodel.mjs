// node tests/check_roadmodel.mjs — slope from road heights, in the direction you head.
import { RoadModel, RoadSlope } from '../js/roadmodel.js';

let fails = 0;
const check = (name, ok) => { if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name); };
// a road due north: flat, 100 m up at 10 %, 100 m down, flat
const alt = y => y < 200 ? 10 : y < 300 ? 10 + (y - 200) * 0.1 : y < 400 ? 20 - (y - 300) * 0.1 : 10;
const cells = [];
for (let j = 0; j < 75; j++) cells.push(0, j, Math.round(alt(j * 8 + 4) * 10));
const model = new RoadModel({ kind: 'road-model', cell: 8, lat0: 37.8, lon0: -122.2, cells });
const fix = y => ({ lat: 37.8 + y / 111320, lon: -122.2 + 4 / model.mLon });
function ride(from, to, step) {
  const s = new RoadSlope(), out = {};
  for (let y = from, t = 0; step > 0 ? y <= to : y >= to; y += step, t += 1000) out[y] = s.update(model, fix(y), t);
  return out;
}
const north = ride(0, 600, 5), south = ride(600, 0, -5);
check('heading north: up, then down', north[250] > 0.07 && north[350] < -0.07 && Math.abs(north[100]) < 0.01);
check('heading south over the same road: up, then down', south[350] > 0.07 && south[250] < -0.07);
check('no heading yet: unknown', new RoadSlope().update(model, fix(100), 0) === null);
const s = new RoadSlope();
[100, 115].forEach((y, i) => s.update(model, fix(y), i * 1000));
check('a short GPS gap keeps the last slope, a long one does not', s.update(model, null, 4000) !== null && s.update(model, null, 20000) === null);
const far = { lat: 37.9, lon: -122.2 };
s.update(model, far, 30000);
check('where you never rode: unknown', s.update(model, { lat: far.lat + 0.0002, lon: far.lon }, 31000) === null);
let bad = false; try { new RoadModel({}); } catch (e) { bad = true; }
check('another file is refused', bad);
process.exit(fails ? 1 : 0);

// node tests/check_roadmodel.mjs — find the road and direction, slope over the metres covered.
import { RoadModel } from '../js/roadmodel.js';
import { PathFilter } from '../js/pathfilter.js';

let fails = 0;
const check = (name, ok) => { if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name); };
// a road due north: flat, 100 m up at 10 %, 100 m down, flat; stored every 5 m
const alt = y => y < 200 ? 10 : y < 300 ? 10 + (y - 200) * 0.1 : y < 400 ? 20 - (y - 300) * 0.1 : 10;
const line = [];
for (let y = 0; y <= 600; y += 5) line.push(0, y * 10, Math.round(alt(y) * 10));
const model = new RoadModel({ kind: 'road-model', version: 2, step: 5, lat0: 37.8, lon0: -122.2, rides: 1, lines: [line] });
const fix = (x, y) => ({ lat: 37.8 + y / 111320, lon: -122.2 + x / model.mLon });
const jitter = i => 6 * Math.sin(i * 2.1);                    // GPS a few metres off, both ways
function ride(lock, ys, x = () => 0) {
  const out = []; let prev = ys[0];
  ys.forEach((y, i) => { out.push({ y, g: lock.update(model, fix(x(i), y + jitter(i + 3) * 0.7), Math.abs(y - prev)) }); prev = y; });
  return out;
}
const range = (a, b, s) => Array.from({ length: Math.floor((b - a) / s) + 1 }, (_, i) => a + i * s);
const at = (out, y) => out.find(o => o.y === y).g;
const north = ride(new PathFilter(), range(0, 600, 5), jitter);
check('northwards: up, then down', at(north, 260) > 0.07 && at(north, 360) < -0.07 && Math.abs(at(north, 100)) < 0.01);
const south = ride(new PathFilter(), range(0, 600, 5).reverse(), jitter);
check('southwards over the same road: up, then down', at(south, 340) > 0.07 && at(south, 240) < -0.07);
check('the sign never flips on the climb despite GPS noise', north.filter(o => o.y > 215 && o.y < 290).every(o => o.g > 0));
check('the first metres are unknown', north[1].g === null);
const lock = new PathFilter();
ride(lock, range(0, 260, 5));
const back = ride(lock, range(150, 255, 5).reverse());
check('turning round is noticed: now downhill', back.filter(o => o.y < 215 && o.y > 205).every(o => o.g < 0) && lock.sure > 0.75);
const away = ride(new PathFilter(), range(0, 300, 5), () => 120);
check('off every line: unknown', away.every(o => o.g === null));
let msg = ''; try { new RoadModel({ kind: 'road-model', cells: [] }); } catch (e) { msg = e.message; }
check('an old model file is refused by name', /older version/.test(msg));
process.exit(fails ? 1 : 0);

// node tests/check_routeslope.mjs — slope from a reference ride: wheel moves you along it, rough GPS corrects.
import { RouteMatcher, RouteSlope } from '../js/ghost.js';
import { buildProfile, Reference } from '../js/reference.js';

let fails = 0;
const check = (name, ok) => { if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name); };
// a road due north: 200 m flat, 100 m up at 10 %, 100 m down at 10 %, 200 m flat
const alt = d => d < 200 ? 10 : d < 300 ? 10 + (d - 200) * 0.1 : d < 400 ? 20 - (d - 300) * 0.1 : 10;
const lat = m => 37.8 + m / 111320;
const records = [];
for (let d = 0, t = 0; d <= 600; d += 5, t++) records.push({ ts: t, dist: d, lat: lat(d), lon: -122.2, alt: alt(d), speed: 5, power: 150, hr: null, cadence: null });
const ref = new Reference(buildProfile(records, 5));
function ride(reverse, noise) {
  const matcher = new RouteMatcher(ref), slope = new RouteSlope(), out = [];
  for (let k = 0; k <= 120; k++) {
    const d = reverse ? 600 - k * 5 : k * 5;
    matcher.update({ lat: lat(d + noise * Math.sin(k * 1.7)), lon: -122.2, acc: 8 });
    out.push({ d, g: slope.update(ref, matcher, k ? 5 : 0), pos: slope.pos });
  }
  return out;
}
const at = (r, d) => r.find(x => x.d === d).g;
for (const noise of [0, 12]) {
  const r = ride(false, noise);
  check(`up then down, GPS off by ${noise} m`, at(r, 250) > 0.07 && at(r, 350) < -0.07 && Math.abs(at(r, 100)) < 0.01);
  check(`position within 8 m, GPS off by ${noise} m`, r.slice(10, 110).every(x => Math.abs(x.pos - x.d) < 8));
}
const back = ride(true, 0);
check('ridden the other way, the climb is still a climb', at(back, 350) > 0.07 && at(back, 250) < -0.07);
const m = new RouteMatcher(ref), s = new RouteSlope();
m.update({ lat: lat(250), lon: -122.19, acc: 8 });
check('off the route: no route slope', s.update(ref, m, 5) === null);
process.exit(fails ? 1 : 0);

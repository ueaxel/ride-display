// The reference's grade is for the way it was ridden; riding the same road the other way must flip it.
import assert from 'node:assert/strict';
import { RouteMatcher } from '../js/ghost.js';
// straight road east, 1 km, 5 m steps; lat0/lon0 at the origin
const n = 201, x = [], y = [], d = [];
for (let i = 0; i < n; i++) { x.push(i * 5); y.push(0); d.push(i * 5); }
const ref = { n, prof: { lat0: 37, lon0: -122, x, y, d, step: 5 } };
const mPerLon = 111320 * Math.cos(37 * Math.PI / 180);
const fixAt = X => ({ lat: 37, lon: -122 + X / mPerLon, acc: 5, speed: 5 });
let m = new RouteMatcher(ref);
for (let X = 100; X <= 160; X += 5) m.update(fixAt(X));
assert.equal(m.travelSense(), 1, 'riding east, the way the reference goes');
m = new RouteMatcher(ref);
for (let X = 300; X >= 240; X -= 5) m.update(fixAt(X));
assert.equal(m.travelSense(), -1, 'riding west, against the reference');
m = new RouteMatcher(ref); m.update(fixAt(100));
assert.equal(m.travelSense(), 0, 'one fix tells nothing');
console.log('ok   grade flips against the reference direction');

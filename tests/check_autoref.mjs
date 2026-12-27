// Changing the reference ride when you leave the route, and the clean-up of false dips in road heights.
import assert from 'assert/strict';
import { RidePack, AutoSwitch } from '../js/autoref.js';
import { despike } from '../js/roadmodel.js';

const lat0 = 37.8, lon0 = -122.2, M = 111320, mLon = M * Math.cos(lat0 * Math.PI / 180);
const ll = (x, y) => [lat0 + y / M, lon0 + x / mLon];
// rides every 10 m along straight pieces
const ride = (name, start, corners) => {
  const f = []; let t = 0;
  for (let c = 1; c < corners.length; c++) {
    const [ax, ay] = corners[c - 1], [bx, by] = corners[c], n = Math.hypot(bx - ax, by - ay) / 10;
    for (let i = 0; i < n; i++) f.push(Math.round((ax + (bx - ax) * i / n) * 10), Math.round((ay + (by - ay) * i / n) * 10), t++, 1000, 140, 180);
  }
  return { name, start, f };
};
const pack = new RidePack({ lat0, lon0, refs: [
  ride('turns north', 1, [[0, 0], [1000, 0], [1000, 2000], [0, 0]]),
  ride('other way', 3, [[2000, 0], [1000, 0], [0, 0], [-1000, 0]]),
  ride('turns north, newer, ends elsewhere', 2, [[0, 0], [1000, 0], [1000, 3000]]),
] });
const trail = [...Array(11)].map((_, i) => ll(1000, 100 + 15 * i));
const hits = pack.matches(trail, ll(0, 0));
assert.deepEqual(hits.map(h => pack.rides[h.k].name), ['turns north', 'turns north, newer, ends elsewhere'], 'the one that ends where you were heading comes first');
assert.ok(Math.abs(hits[0].at - 1250) <= 20, 'your place along it: ' + hits[0].at);
const east = [...Array(11)].map((_, i) => ll(300 + 15 * i, 0));
assert.ok(pack.matches(east).every(h => pack.rides[h.k].name !== 'other way'), 'a ride in the opposite direction is not used');
const prof = pack.profile(0);
assert.ok(prof.x && prof.a && prof.t && prof.d[prof.d.length - 1] > 4000, 'a full reference profile');

const a = new AutoSwitch();
let searched = [];
for (let odo = 0; odo <= 600; odo += 5) if (a.update({ lat: lat0, lon: lon0 + odo / mLon }, odo, odo > 200)) searched.push(odo);
assert.ok(searched.length && searched[0] >= 340 && searched[0] <= 360, 'looks 150 m after leaving: ' + searched);
assert.ok(searched.every((s, i) => !i || s - searched[i - 1] >= 50), 'not on every second');

// a 10 m pit in a steady 6 % climb (5 m points, decimetres) is bridged; the climb itself is left alone
const line = [];
for (let i = 0; i < 60; i++) { const pit = i >= 28 && i <= 32 ? [30, 90, 100, 80, 30][i - 28] : 0; line.push(i * 50, 0, 1000 + i * 3 - pit); }
const clean = despike(line, 5);
for (let i = 1; i < 60; i++) assert.ok(Math.abs(clean[3 * i + 2] - clean[3 * i - 1] - 3) <= 1, 'steady 6 % at ' + i + ': ' + (clean[3 * i + 2] - clean[3 * i - 1]));
console.log('autoref ok');

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildClips, Clip } from '../js/clips.js';
import { Reference, IndoorRide, loadRide, readFit } from '../js/reference.js';
import { buildFit } from '../js/fitwriter.js';
import { VideoFollower } from '../js/view360.js';

const meta = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const uuid = Buffer.from('5269646544697370b1a7e0c35e6f9a21', 'hex');
const payload = Buffer.concat([uuid, Buffer.from(JSON.stringify(meta))]);
const header = Buffer.alloc(8); header.writeUInt32BE(8 + payload.length); header.write('uuid', 4);
const file = new File([header, payload], 'RideVideo_motorcycle.mp4');
const { clips } = await buildClips([file], new Map());
assert.equal(clips.length, 1);
const c = clips[0], r = c.ref;
assert.equal(r.speedIcon, '🏍 ');
assert.equal(r.hasPower, false, 'No cycling power estimated from motorcycle speed');
assert.ok(r.hasRoute && r.hasAlt);
assert.ok(Math.abs(r.at('v', 500) - 90) < 0.1, 'Original 90 km/h is retained');
assert.ok(Math.abs(r.gradeFraction(500) - 0.02) < 0.003, '2% slope from elevation');
assert.ok(r.totalTime < r.prof.duration, 'Original stationary waits excluded from ghost moving time');
const restored = new Clip(JSON.parse(JSON.stringify(c)));
assert.equal(restored.ref.speedIcon, '🏍 ');
assert.equal(restored.ref.hasPower, false);
const patched = new Reference({ ...r.prof, p: r.prof.d.map(() => 0) });
assert.equal(patched.hasPower, false, 'Saved camera profiles never infer motor power');
assert.ok(Math.abs(c.videoTime(500) - 20) < 0.2, 'Camera time and route distance align');
const flow = (c.videoTime(505) - c.videoTime(495)) / 10 * (30 / 3.6);
assert.ok(Math.abs(flow - 1 / 3) < 0.01, '30 km/h cycling over 90 km/h recording = 1/3 playback');
const bike = new IndoorRide();
for (let i = 0; i < 60; i++) bike.step(200, 1, r.gradeFraction(bike.dist));
assert.ok(bike.speed > 1 && bike.speed < 25, 'Trainer rider progresses at cycling speed');
assert.ok(r.distAtTime(60) > bike.dist, 'Motorcycle ghost keeps original pace');

const video = { paused: false, seeking: false, duration: 120, currentTime: 20, playbackRate: 1,
  pause() { this.paused = true; }, play() { this.paused = false; return Promise.resolve(); } };
const follower = new VideoFollower({ video, ready: true });
follower.update(20.08, 0.02);
assert.equal(video.currentTime, 20.08, 'Very slow playback follows position instead of freezing');
assert.equal(video.paused, true);
follower.update(20.08, 1 / 3);
assert.equal(video.paused, false);
follower.update(20.08, 0);
assert.equal(video.paused, true);

const d = [100, 110, 120], loc = d.map(x => r.latLon(x));
const S = { wall: [1782312001000, 1782312002000, 1782312003000], power: [180, 200, 220],
  hr: [120, 121, 122], cad: [80, 81, 82], speed: [8, 9, 10], dist: [8, 17, 27],
  lat: [null, null, null], lon: [null, null, null], alt: [null, null, null],
  routeLat: loc.map(p => p[0]), routeLon: loc.map(p => p[1]), routeAlt: d.map(x => r.at('a', x)) };
const bytes = buildFit(S), buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const { records } = loadRide(buffer);
assert.deepEqual(records.map(p => p.power), S.power);
assert.deepEqual(records.map(p => p.speed), S.speed);
for (let i = 0; i < 3; i++) {
  assert.ok(Math.abs(records[i].lat - loc[i][0]) < 1e-6);
  assert.ok(Math.abs(records[i].lon - loc[i][1]) < 1e-6);
}
assert.ok([...readFit(buffer)].some(([msg, v]) => msg === 18 && v[6] === 58), 'Trainer FIT marked virtual cycling');
console.log('Passed motorcycle ghost, slope, camera sync, slow playback, persistence and location/power/speed FIT export.');

#!/usr/bin/env node
// Join Fitbit heart rate from a Google Takeout export to .gpx rides and write .fit files.
// Everything stays on this computer. See takeout-hr/README.md.
//   node takeout-hr/takeout_hr.mjs --takeout <Takeout folder> --gpx <folder of .gpx> [--out dir] [--min 20] [--dry-run]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { summarizeGpx, onlyRides } from '../js/ridelib.js';
import { parseHrCsv, daysFor, joinRide, rideToFit } from './lib.mjs';
import { sanitize } from '../strava-streams/lib.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback = null) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const takeout = opt('takeout'), gpxDir = opt('gpx'), out = opt('out', path.join(os.homedir(), 'Rides', 'takeout-hr'));
const min = Number(opt('min', '20')) / 100, dry = args.includes('--dry-run');
if (!takeout || !gpxDir) { console.error('usage: node takeout-hr/takeout_hr.mjs --takeout <Takeout folder> --gpx <folder of .gpx> [--out dir] [--min 20] [--dry-run]'); process.exit(2); }

// every heart_rate_YYYY-MM-DD.csv below the given folder (two exports may both have a day)
const days = new Map();
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name), m = /^heart_rate_(\d{4}-\d{2}-\d{2})\.csv$/.exec(e.name);
    if (e.isDirectory()) walk(p);
    else if (m) days.set(m[1], [...(days.get(m[1]) || []), p]);
  }
})(takeout);
if (!days.size) { console.error(`No heart_rate_YYYY-MM-DD.csv files below ${takeout}`); process.exit(1); }
console.log(`${days.size} days of heart rate`);

const rides = [];
let unreadable = 0;
for (const f of fs.readdirSync(gpxDir).filter(f => /\.gpx$/i.test(f))) {
  try { const text = fs.readFileSync(path.join(gpxDir, f), 'utf8'); rides.push({ ...summarizeGpx(text, f), file: f }); }
  catch { unreadable++; }
}
const { rides: cycling, other } = onlyRides(rides);
cycling.sort((a, b) => a.start - b.start);
console.log(`${cycling.length} cycling .gpx files (${other} other sports, ${unreadable} unreadable)`);

if (!dry) fs.mkdirSync(out, { recursive: true });
let written = 0, partial = 0, skipped = 0, failed = 0;
for (const r of cycling) {
  try {
    const text = fs.readFileSync(path.join(gpxDir, r.file), 'utf8');
    const t0 = r.start / 1000, samples = daysFor(t0, t0 + r.minutes * 60 + 60).flatMap(d => (days.get(d) || []).flatMap(p => parseHrCsv(fs.readFileSync(p, 'utf8'))));
    const { S, coverage } = joinRide(text, samples);
    if (coverage < min || !S.hr.some(v => v != null)) { skipped++; continue; }
    if (coverage < 0.8) partial++;
    // the date first, so the list sorts by time; the .gpx's own name (Strava: the activity id) keeps it unique
    const stamp = new Date(r.start).toISOString().slice(0, 10);
    const name = sanitize(`${stamp} ${r.name}`) + ` ${r.file.replace(/\.gpx$/i, '')}.fit`;
    if (!dry) fs.writeFileSync(path.join(out, name), rideToFit(S));
    written++;
  } catch (e) { failed++; console.log(`${r.file}: ${e.message}`); }
}
console.log(`${dry ? 'would write' : 'wrote'} ${written} .fit files (${partial} of them with heart rate for less than 80% of the ride), skipped ${skipped} with less than ${min * 100}%, ${failed} failed`);
if (!dry) console.log(out);

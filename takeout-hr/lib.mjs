// Heart rate from a Google Takeout export (Fitbit data) joined to a .gpx ride by time: pure helpers, no file access.
// See takeout-hr/README.md.
import { readGpx } from '../js/reference.js';
import { haversine } from '../js/ridelib.js';
import { buildFit } from '../js/fitwriter.js';

// heart_rate_YYYY-MM-DD.csv: "timestamp,beats per minute,data source", times in UTC -> [{ t: Unix s, hr }]
export function parseHrCsv(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const [stamp, bpm] = line.split(',');
    const t = Date.parse(stamp) / 1000, hr = parseFloat(bpm);
    if (Number.isFinite(t) && hr > 0 && hr < 250) out.push({ t, hr });
  }
  return out;
}

// the UTC dates (YYYY-MM-DD) whose files can hold samples between two Unix times (a file may run past midnight)
export function daysFor(t0, t1) {
  const out = [];
  for (let d = Math.floor(t0 / 86400) - 1; d <= Math.floor(t1 / 86400); d++) out.push(new Date(d * 86400000).toISOString().slice(0, 10));
  return out;
}

// heart rate at each of `times` (ascending, Unix s): between two samples no more than `gap` s apart it is
// interpolated; elsewhere there is none (the sensor was off or had lost the pulse)
export function hrAt(samples, times, gap = 30) {
  let k = 0;
  return times.map(t => {
    while (k + 1 < samples.length && samples[k + 1].t <= t) k++;
    const a = samples[k], b = samples[k + 1];
    if (!a) return null;
    if (a.t === t) return a.hr;
    if (!b || a.t > t || b.t - a.t > gap) return null;
    return a.hr + (b.hr - a.hr) * (t - a.t) / (b.t - a.t);
  });
}

// ride (.gpx text) + heart rate samples (any order) -> { S: session arrays for buildFit, coverage: 0..1 }
// coverage = the share of the ride's recorded seconds that have a heart rate
export function joinRide(gpxText, samples) {
  const pts = readGpx(gpxText).pts.filter(p => p.time != null);
  if (pts.length < 2) throw new Error('This .gpx has no times.');
  const t0 = pts[0].time, t1 = pts[pts.length - 1].time;
  const near = samples.filter(s => s.t >= t0 - 60 && s.t <= t1 + 60).sort((a, b) => a.t - b.t);
  const hr = hrAt(near, pts.map(p => p.time));
  // distance as Ride Compare computes it for the .gpx, so that both files count as the same ride
  const dist = [0];
  for (let i = 1; i < pts.length; i++) dist.push(dist[i - 1] + haversine([pts[i - 1].lat, pts[i - 1].lon], [pts[i].lat, pts[i].lon]));
  // speed over about +-3 s
  let a = 0, b = 0;
  const speed = pts.map((p, i) => {
    while (pts[a].time < p.time - 3) a++;
    while (b + 1 < pts.length && pts[b + 1].time <= p.time + 3) b++;
    const lo = Math.min(a, Math.max(0, i - 1)), hi = Math.max(b, i);
    const dt = pts[hi].time - pts[lo].time;
    return dt > 0 ? Math.min(60, (dist[hi] - dist[lo]) / dt) : 0;     // capped: a position jump must not overflow the field
  });
  const S = { wall: pts.map(p => p.time * 1000), hr: hr.map(v => v == null ? null : Math.round(v)), power: pts.map(() => null), cad: pts.map(() => null),
    speed, dist, lat: pts.map(p => p.lat), lon: pts.map(p => p.lon), alt: pts.map(p => p.ele) };
  // weighted by time, so uneven point spacing does not matter; pauses (> 30 s without a point) do not count
  let total = 0, have = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = pts[i].time - pts[i - 1].time;
    if (d <= 0 || d > 30) continue;
    total += d; if (S.hr[i] != null) have += d;
  }
  return { S, coverage: total ? have / total : 0 };
}

export const rideToFit = S => buildFit(S, { indoor: false });

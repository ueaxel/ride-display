// Strava heart rate (and power, cadence) for rides whose archive file has none: pure helpers, no network.
// See strava-streams/README.md.
import { buildFit } from '../js/fitwriter.js';

// ---- CSV (activities.csv in the Strava archive): quoted fields, commas and line breaks inside quotes
export function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.length > 1 || row[0] !== '') rows.push(row); row = []; }
    else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  const head = rows.shift() || [];
  return rows.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

// rides to fetch: cycling activities whose archive file is a .gpx (Strava generated it without heart rate)
const CYCLING = /^(ride|virtual ride|e-?bike ride|mountain bike ride|gravel ride|handcycle|velomobile)$/i;
export function targets(rows, { allSports = false, onlyGpx = true } = {}) {
  return rows.filter(r => r['Activity ID'] && r.Filename && (!onlyGpx || /\.gpx(\.gz)?$/i.test(r.Filename)) && (allSports || CYCLING.test(r['Activity Type'] || '')))
    .map(r => ({ id: r['Activity ID'].trim(), name: r['Activity Name'] || '', type: r['Activity Type'], file: r.Filename, date: r['Activity Date'] }));
}

// "100,1000" -> [100, 1000]
export const parseLimits = h => (h || '').split(',').map(x => parseInt(x, 10)).filter(Number.isFinite);
// seconds to wait until the next 15-minute window (Strava's short limit resets at :00, :15, :30, :45 UTC)
export const secondsToNextWindow = (now = Date.now()) => 900 - Math.floor((now / 1000) % 900) + 5;

// start time (ms) from the first <time> of a Strava GPX
export const gpxStart = text => { const m = /<time>\s*([^<\s]+)\s*<\/time>/i.exec(text); const t = m ? Date.parse(m[1]) : NaN; return Number.isFinite(t) ? t : null; };

// streams (key_by_type response: { time: { data }, heartrate: { data }, ... }) -> the session arrays buildFit takes
export function streamsToSession(streams, startMs) {
  const g = k => streams[k]?.data;
  const time = g('time');
  if (!time?.length) throw new Error('no time stream');
  const n = time.length, hr = g('heartrate'), w = g('watts'), cad = g('cadence'), dist = g('distance'), v = g('velocity_smooth'), alt = g('altitude'), ll = g('latlng');
  const S = { wall: [], power: [], hr: [], cad: [], speed: [], dist: [], lat: [], lon: [], alt: [] };
  for (let i = 0; i < n; i++) {
    S.wall.push(startMs + time[i] * 1000);
    S.hr.push(hr?.[i] > 0 ? hr[i] : null); S.power.push(w ? w[i] ?? null : null); S.cad.push(cad ? cad[i] ?? null : null);
    S.dist.push(dist ? dist[i] ?? 0 : 0); S.speed.push(v ? v[i] ?? 0 : 0);
    S.lat.push(ll?.[i]?.[0] ?? null); S.lon.push(ll?.[i]?.[1] ?? null); S.alt.push(alt ? alt[i] ?? null : null);
  }
  return S;
}
export const sessionToFit = S => buildFit(S, { indoor: false });
export const sanitize = s => String(s || '').replace(/[\/\\:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

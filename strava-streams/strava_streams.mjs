#!/usr/bin/env node
// Fetch heart rate (and power, cadence) from Strava for the rides whose archive file has none, and write them as
// .fit files into ~/Rides/strava-streams, where Ride Compare finds them. Uses your own Strava API app.
// Steps: see strava-streams/README.md.   node strava-streams/strava_streams.mjs login | run | status
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, chmodSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { createServer } from 'http';
import { execFile } from 'child_process';
import { createInterface } from 'readline';
import { parseCsv, targets, parseLimits, secondsToNextWindow, gpxStart, streamsToSession, sessionToFit, sanitize } from './lib.mjs';

const HOME = homedir(), CONF = join(HOME, '.config', 'strava-streams'), TOKEN = join(CONF, 'token.json'), PORT = 8754;
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const flag = n => process.argv.includes('--' + n);
const sleep = s => new Promise(r => setTimeout(r, s * 1000));

function ask(q, hidden = false) {
  return new Promise(res => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) { const w = rl._writeToOutput; rl._writeToOutput = s => { if (s.includes(q)) w.call(rl, s); }; }
    rl.question(q, a => { rl.close(); if (hidden) console.log(); res(a.trim()); });
  });
}
const saveToken = t => { mkdirSync(CONF, { recursive: true }); writeFileSync(TOKEN, JSON.stringify(t, null, 2)); chmodSync(TOKEN, 0o600); };

async function login() {
  const id = process.env.STRAVA_CLIENT_ID || await ask('Strava Client ID: '), secret = process.env.STRAVA_CLIENT_SECRET || await ask('Strava Client Secret (typing is hidden): ', true);
  const redirect = `http://localhost:${PORT}/callback`;
  const url = `https://www.strava.com/oauth/authorize?client_id=${encodeURIComponent(id)}&redirect_uri=${encodeURIComponent(redirect)}&response_type=code&approval_prompt=auto&scope=read,activity:read_all`;
  const code = await new Promise((resolve, reject) => {
    const srv = createServer((req, res) => {
      const u = new URL(req.url, `http://localhost:${PORT}`);
      if (u.pathname !== '/callback') { res.writeHead(404); res.end(); return; }
      const c = u.searchParams.get('code'), err = u.searchParams.get('error');
      res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(c ? '<h2>Done. You can close this tab and return to the Terminal.</h2>' : `<h2>Not authorised (${err || 'no code'}).</h2>`);
      srv.close(); c ? resolve(c) : reject(new Error('Strava did not give a code: ' + (err || 'cancelled')));
    }).listen(PORT, '127.0.0.1', () => { console.log('Opening Strava in your browser. Click Authorize.\nIf it does not open, paste this address into your browser:\n' + url + '\n'); execFile('open', [url], () => {}); });
  });
  const r = await fetch('https://www.strava.com/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: id, client_secret: secret, code, grant_type: 'authorization_code' }) });
  if (!r.ok) throw new Error(`Strava refused the code (${r.status}): ${(await r.text()).slice(0, 200)}`);
  const t = await r.json();
  saveToken({ client_id: id, client_secret: secret, access_token: t.access_token, refresh_token: t.refresh_token, expires_at: t.expires_at, athlete: t.athlete?.id });
  console.log(`Signed in. The key is kept in ${TOKEN} (only you can read it).`);
}

async function accessToken() {
  if (!existsSync(TOKEN)) throw new Error('Not signed in yet: run  node strava-streams/strava_streams.mjs login');
  let t = JSON.parse(readFileSync(TOKEN, 'utf8'));
  if (t.expires_at < Date.now() / 1000 + 120) {
    const r = await fetch('https://www.strava.com/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: t.client_id, client_secret: t.client_secret, grant_type: 'refresh_token', refresh_token: t.refresh_token }) });
    if (!r.ok) throw new Error('Could not refresh the sign-in: run login again.');
    t = { ...t, ...(await r.json()) }; saveToken(t);
  }
  return t.access_token;
}

function findFirst(dir, test, depth = 4) {          // first file/folder under dir that matches (breadth first, hidden folders skipped)
  if (!existsSync(dir)) return null;
  const entries = readdirSync(dir, { withFileTypes: true }).filter(e => !e.name.startsWith('.'));
  for (const e of entries) if (test(join(dir, e.name), e)) return join(dir, e.name);
  if (depth > 0) for (const e of entries) if (e.isDirectory()) { const r = findFirst(join(dir, e.name), test, depth - 1); if (r) return r; }
  return null;
}

async function run() {
  const root = join(HOME, 'Rides');
  const csvPath = arg('csv') || findFirst(root, (p, e) => e.isFile() && e.name === 'activities.csv');
  const actDir = arg('activities') || findFirst(root, (p, e) => e.isDirectory() && /activities/i.test(e.name) && /strava/i.test(p));
  if (!csvPath || !actDir) throw new Error(`Could not find the Strava archive under ~/Rides (activities.csv: ${csvPath || 'missing'}, activities folder: ${actDir || 'missing'}). Pass --csv and --activities.`);
  const out = arg('out', join(HOME, 'Rides', 'strava-streams')); mkdirSync(out, { recursive: true });
  const list = targets(parseCsv(readFileSync(csvPath, 'utf8')), { allSports: flag('all-sports') });
  const have = new Set(readdirSync(out).map(f => f.split(' ')[0].replace(/\.(fit|none)$/, '')));
  const todo = list.filter(t => !have.has(t.id)).slice(0, +arg('limit', 100000));
  console.log(`${list.length} rides in the archive without heart rate; ${list.length - todo.length} already done; ${todo.length} to fetch now.`);
  if (flag('dry-run') || !todo.length) return;
  let done = 0, none = 0, failed = 0;
  for (const t of todo) {
    const base = t.file.split('/').pop(); const gp = join(actDir, base);
    let start = null; try { start = gpxStart(readFileSync(gp, 'utf8').slice(0, 4000)); } catch (e) { /* file missing */ }
    if (start == null) { failed++; console.log(`  ${t.id}: no start time in ${base}, skipped`); continue; }
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await fetch(`https://www.strava.com/api/v3/activities/${t.id}/streams?keys=time,distance,latlng,altitude,velocity_smooth,heartrate,cadence,watts&key_by_type=true`, { headers: { Authorization: 'Bearer ' + await accessToken() } });
      const [lim15, limDay] = parseLimits(r.headers.get('x-ratelimit-limit')), [use15, useDay] = parseLimits(r.headers.get('x-ratelimit-usage'));
      if (r.status === 429) { console.log('  Strava asks to slow down: waiting for the next 15-minute window…'); await sleep(secondsToNextWindow()); continue; }
      if (r.status === 404) { writeFileSync(join(out, `${t.id}.none`), ''); none++; break; }
      if (!r.ok) { failed++; console.log(`  ${t.id}: Strava answered ${r.status}`); break; }
      const streams = await r.json();
      if (!streams.heartrate?.data?.length) { writeFileSync(join(out, `${t.id}.none`), ''); none++; }
      else { writeFileSync(join(out, `${t.id} ${sanitize(t.name)}.fit`), Buffer.from(sessionToFit(streamsToSession(streams, start)))); done++; }
      if (done % 10 === 0 && done) console.log(`  ${done} written so far…`);
      if (limDay && useDay >= limDay - 3) { console.log(`Daily limit reached (${useDay}/${limDay}). ${done} written. Run it again tomorrow; it carries on where it stopped.`); return; }
      if (lim15 && use15 >= lim15 - 2) { console.log(`  15-minute limit nearly reached (${use15}/${lim15}): waiting for the next window (${Math.round(secondsToNextWindow() / 60)} min)…`); await sleep(secondsToNextWindow()); }
      break;
    }
  }
  console.log(`Finished: ${done} rides written to ${out}, ${none} without heart rate on Strava, ${failed} skipped.`);
}

const cmd = process.argv[2];
try {
  if (cmd === 'login') await login();
  else if (cmd === 'run') await run();
  else if (cmd === 'status') { const out = arg('out', join(HOME, 'Rides', 'strava-streams')); const n = existsSync(out) ? readdirSync(out) : []; console.log(`${n.filter(f => f.endsWith('.fit')).length} rides written, ${n.filter(f => f.endsWith('.none')).length} without heart rate on Strava. Signed in: ${existsSync(TOKEN)}`); }
  else console.log('usage: node strava-streams/strava_streams.mjs login | run [--limit N] [--dry-run] [--all-sports] [--csv path] [--activities path] [--out path] | status');
} catch (e) { console.error('Error: ' + e.message); process.exit(1); }

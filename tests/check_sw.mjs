// node tests/check_sw.mjs — the offline cache holds every file the page loads, so one visit never mixes versions.
import fs from 'fs';
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const files = new Set([...sw.match(/const FILES = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]));
let fails = 0;
const check = (name, ok) => { if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name); };
const js = fs.readdirSync(new URL('../js/', import.meta.url)).filter(f => f.endsWith('.js'));
for (const f of js) check('precached js/' + f, files.has('js/' + f));
check('index.html precached', files.has('index.html') && files.has('./'));
check('fetch handler serves the precached set from the current cache', /PRECACHED\.has\(/.test(sw) && /caches\.open\(CACHE\)\.then\(c => c\.match/.test(sw));
check('old caches are deleted on activate', /keys\.filter\(k => k !== CACHE\)/.test(sw));
check('error responses are not cached', /if \(r\.ok\)/.test(sw));
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
check('the version carries its date and time (NNN · yymmdd_hhmm)', /APP_VERSION = '\d+ · \d{6}_\d{4} /.test(app));
process.exit(fails ? 1 : 0);

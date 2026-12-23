// node tests/check_autoconnect.mjs — remembered sensors are connected when they power up.
import { AutoConnect } from '../js/autoconnect.js';

let fails = 0;
const check = (name, ok) => { if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const store = () => { const m = {}; return { get: (k, d) => k in m ? JSON.parse(m[k]) : d, set: (k, v) => { m[k] = JSON.stringify(v); } }; };
const device = (id, ads = true) => {
  const d = new EventTarget(); Object.assign(d, { id, name: id });
  if (ads) d.watchAdvertisements = async () => {};
  return d;
};
const make = (devices, connect, st = store()) => new AutoConnect({ bluetooth: { getDevices: async () => devices }, store: st, connect, listenMs: 5000, retryMs: 20 });

{ const wheel = device('w'), st = store(), got = [], states = [];
  const a = make([wheel], async (k, d) => { got.push(k + ':' + d.id); return true; }, st);
  a.onWaiting = (k, on) => states.push(on);
  a.remember('wheel', wheel);
  await a.start(); await sleep(50);
  check('waits while the sensor is off', got.length === 0 && states.at(-1) === true);
  wheel.dispatchEvent(new Event('advertisementreceived')); await sleep(30);
  check('connects when it powers up', got.join() === 'wheel:w' && states.at(-1) === false); }
{ const cad = device('c', false); let n = 0;
  const a = make([cad], async () => ++n >= 3);
  a.remember('cad', cad); await a.start(); await sleep(200);
  check('without advertisements it keeps trying until it answers', n === 3); }
{ const hr = device('h', false); let n = 0;
  const a = make([hr], async () => { n++; return false; });
  a.remember('hr', hr); await a.start(); await sleep(50); a.forget('hr'); const before = n; await sleep(80);
  check('forgetting stops it', n === before && !('hr' in a.remembered)); }
{ let n = 0; const a = make([], async () => { n++; return true; });
  a.remember('hr', device('gone')); await a.start(); await sleep(40);
  check('a device Chrome no longer knows is left alone', n === 0); }
{ const a = new AutoConnect({ bluetooth: {}, store: store(), connect: async () => true });
  await a.start();
  check('without the Chrome feature it does nothing', !a.available); }
process.exit(fails ? 1 : 0);

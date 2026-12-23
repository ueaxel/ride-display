// node tests/check_antpower.mjs — the power broadcast against a simulated ANT stick.
import { PowerBroadcast, STALE_MS } from '../js/antpower.js';
import { Deframer, frame, MSG } from '../ant-live/js/ant.js';
import { DeviceDecoder } from '../ant-live/js/profiles.js';

let fails = 0;
const check = (name, ok) => { if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', name); };
class FakeStick {
  constructor() { this.sent = []; this.closed = false; this.de = new Deframer(); this.broken = false; }
  async open(onBytes) { this.onBytes = onBytes; }
  async write(b) { if (this.broken) throw new Error('unplugged'); this.sent.push(...this.de.push(b)); }
  async close() { this.closed = true; }
  tx() { this.onBytes(frame(MSG.CHANNEL_EVENT, [0, 1, 3])); }
}
let t = 1000;
const states = [];
const tx = new PowerBroadcast({ now: () => t, pause: async () => {}, onState: s => states.push(s) });
const stick = new FakeStick();
const dec = new DeviceDecoder({ deviceType: 11, deviceNumber: 4711, transType: 5 }, { wheel: 2.096 });
const lastWatts = () => dec.decode(stick.sent.filter(m => m.id === MSG.BROADCAST).at(-1).data.slice(1)).power;
const after = () => { stick.tx(); return lastWatts(); };

await tx.start(stick);
check('channel opened as a transmitter', stick.sent.some(m => m.id === MSG.ASSIGN && m.data[1] === 0x10) && stick.sent.some(m => m.id === 0x4B));
check('state goes on', tx.state === 'on');
check('0 W before the ride gives a value', after() === 0);
tx.set(237.6);
check('sends the estimate, rounded', after() === 238);
t += STALE_MS;
check('0 W when the ride loop stops giving values', after() === 0);
tx.set(-5);
check('never below 0', after() === 0);
await tx.stop();
check('stop resets the stick, then closes it', stick.sent.at(-1).id === MSG.RESET && stick.closed && tx.state === 'off');
const n = stick.sent.length; stick.tx();
check('nothing sent after stop', stick.sent.length === n);
const two = new FakeStick();
await tx.start(two);
two.broken = true; two.tx(); await new Promise(r => setTimeout(r, 0));
check('unplugged stick is reported and closed', tx.state === 'lost' && two.closed);
process.exit(fails ? 1 : 0);

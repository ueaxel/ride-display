// Sensors you connected before are connected again by themselves when they power up.
// Needs navigator.bluetooth.getDevices() (the devices you once chose); in Chrome on Android
// that is behind a setting. watchAdvertisements(), where there, says when one comes on;
// without it, a connection is simply tried every few seconds.
const KEY = 'btRemembered';

export class AutoConnect {
  // connect(key, device) -> true once connected; onWaiting(key, bool)
  constructor({ bluetooth, store, connect, onWaiting = () => {}, listenMs = 30000, retryMs = 8000 }) {
    Object.assign(this, { bluetooth, store, connect, onWaiting, listenMs, retryMs });
    this.waiting = new Map();                                  // key -> AbortController
  }
  get available() { return !!this.bluetooth?.getDevices; }
  get remembered() { return this.store.get(KEY, {}); }
  remember(key, device) {
    if (!device?.id) return;
    this.cancel(key);
    this.store.set(KEY, { ...this.remembered, [key]: { id: device.id, name: device.name || '' } });
  }
  forget(key) {
    this.cancel(key);
    const all = { ...this.remembered }; delete all[key]; this.store.set(KEY, all);
  }
  cancel(key) {
    const c = this.waiting.get(key);
    if (!c) return;
    this.waiting.delete(key); c.abort(); this.onWaiting(key, false);
  }
  async start() {
    if (!this.available) return;
    const devices = await this.bluetooth.getDevices();
    for (const [key, r] of Object.entries(this.remembered)) {
      const device = devices.find(d => d.id === r.id);
      if (device) this.wait(key, device);
    }
  }
  async wait(key, device) {
    this.cancel(key);
    const ctl = new AbortController();
    this.waiting.set(key, ctl); this.onWaiting(key, true);
    while (!ctl.signal.aborted) {
      await this.heard(device, ctl.signal);
      if (ctl.signal.aborted) return;
      if (await this.connect(key, device)) break;
      await pause(this.retryMs, ctl.signal);                   // on, but not ready (or in use elsewhere)
    }
    if (this.waiting.get(key) === ctl) { this.waiting.delete(key); this.onWaiting(key, false); }
  }
  // resolves when the device is heard advertising, or after a while anyway
  async heard(device, signal) {
    if (!device.watchAdvertisements) return pause(this.retryMs, signal);
    const scan = new AbortController(), stop = () => scan.abort();
    signal.addEventListener('abort', stop, { once: true });
    let onAd;
    const ad = new Promise(res => { onAd = res; device.addEventListener('advertisementreceived', onAd, { once: true }); });
    try {
      await device.watchAdvertisements({ signal: scan.signal });
      await Promise.race([ad, pause(this.listenMs, signal)]);
    } catch (e) { await pause(this.retryMs, signal); }
    finally { scan.abort(); device.removeEventListener('advertisementreceived', onAd); signal.removeEventListener('abort', stop); }
  }
}

const pause = (ms, signal) => new Promise(res => {
  if (signal.aborted) return res();
  const done = () => { clearTimeout(t); signal.removeEventListener('abort', done); res(); };
  const t = setTimeout(done, ms);
  signal.addEventListener('abort', done);
});

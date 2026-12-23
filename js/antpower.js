// The estimated power, sent to the watch as an ANT+ power meter through a USB ANT stick.
// The stick repeats the last message by itself, so this hands it a new one each time it
// reports one sent, and 0 W once the app has stopped giving a value.
import { UsbStick, Deframer, describeEvent, frame, MSG } from '../ant-live/js/ant.js';
import { masterSetup, PowerPages, broadcast, isTxEvent } from '../ant-power-test/power-tx.js';

export const STALE_MS = 5000;
const wait = ms => new Promise(r => setTimeout(r, ms));

export class PowerBroadcast {
  constructor({ onState = () => {}, now = () => Date.now(), pause = wait } = {}) {
    Object.assign(this, { onState, now, pause });
    this.stick = null; this.state = 'off'; this.watts = 0; this.at = 0;
  }
  // once a second from the ride loop
  set(watts) { this.watts = watts || 0; this.at = this.now(); }
  // what goes out now
  get value() { return this.now() - this.at < STALE_MS ? Math.max(0, Math.round(this.watts)) : 0; }
  async start(stick) {
    await this.stop();
    this.stick = stick;
    const deframer = new Deframer(), pages = new PowerPages();
    const send = () => stick.write(broadcast(pages.next(this.value))).catch(e => this.fail(stick, e));
    stick.onLost = e => this.fail(stick, e || new Error('the stick stopped answering'));
    this.change('connecting');
    try {
      await stick.open(bytes => {
        for (const m of deframer.push(bytes)) {
          if (isTxEvent(m)) { if (this.stick === stick) send(); continue; }
          const ev = describeEvent(m);
          if (ev && ev !== 'stick restarted') console.warn('ANT stick:', ev);
        }
      });
      const [reset, ...rest] = masterSetup();
      await stick.write(reset);
      await this.pause(600);                        // the stick restarts after a reset
      for (const c of rest) { await stick.write(c); await this.pause(60); }
      await stick.write(broadcast(pages.next(this.value)));
      this.change('on');
    } catch (e) { await this.fail(stick, e); throw e; }
  }
  async fail(stick, e) {
    if (this.stick !== stick) return;
    this.stick = null;
    this.change('lost', e.message);
    await stick.close();
  }
  // closing the USB connection does not stop the radio: reset the stick first
  async stop() {
    const stick = this.stick;
    this.stick = null;
    if (stick) {
      try { await stick.write(frame(MSG.RESET, [0])); } catch (e) { /* already unplugged */ }
      await stick.close();
    }
    this.change('off');
  }
  change(state, detail) { this.state = state; this.onState(state, detail); }
}

export const rememberedStick = () => UsbStick.remembered();
export const requestStick = () => UsbStick.request();

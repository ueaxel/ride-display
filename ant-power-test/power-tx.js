// An ANT+ bike power meter (power only) as the stick's master channel, so a watch can pair
// the computer or phone as a "Power" sensor. Messages only; the stick driver is ant-live/js/ant.js.
import { MSG, ANTPLUS_KEY, ANTPLUS_FREQ, frame } from '../ant-live/js/ant.js';

export const DEVICE_NUMBER = 4711;                 // the ID the watch shows
export const DEVICE_TYPE = 11;                     // bike power
const PERIOD = 8182;                               // 4.005 messages a second
const OPEN_CHANNEL = 0x4B;

export function masterSetup() {
  return [
    frame(MSG.RESET, [0]),
    frame(MSG.NETWORK_KEY, [0, ...ANTPLUS_KEY]),
    frame(MSG.ASSIGN, [0, 0x10, 0]),                // channel 0, transmit (master), network 0
    frame(MSG.CHANNEL_ID, [0, DEVICE_NUMBER & 0xFF, DEVICE_NUMBER >> 8, DEVICE_TYPE, 0x05]),
    frame(MSG.FREQ, [0, ANTPLUS_FREQ]),
    frame(0x43, [0, PERIOD & 0xFF, PERIOD >> 8]),   // message period
    frame(OPEN_CHANNEL, [0]),
  ];
}

export class PowerPages {
  constructor() { this.n = 0; this.events = 0; this.total = 0; }
  // the next 8-byte page: mostly power (0x10), now and then maker (0x50) and product (0x51)
  next(watts) {
    const slot = this.n++ % 121;
    if (slot === 119) return [0x50, 0xFF, 0xFF, 1, 0xFF, 0x00, 1, 0];       // maker 255 = development
    if (slot === 120) return [0x51, 0xFF, 0xFF, 10, DEVICE_NUMBER & 0xFF, DEVICE_NUMBER >> 8, 0, 0];
    const w = Math.max(0, Math.min(2500, Math.round(watts) || 0));
    this.events = (this.events + 1) & 0xFF;
    this.total = (this.total + w) & 0xFFFF;
    return [0x10, this.events, 0xFF, 0xFF, this.total & 0xFF, this.total >> 8, w & 0xFF, w >> 8];
  }
}

export const broadcast = page => frame(MSG.BROADCAST, [0, ...page]);
// the stick reports "a message went out" (RF event 3): time to hand it the next one
export const isTxEvent = m => m.id === MSG.CHANNEL_EVENT && m.data[1] === 0x01 && m.data[2] === 0x03;

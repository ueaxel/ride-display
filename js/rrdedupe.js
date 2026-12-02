// Some straps send heart-rate notifications more often than they have new beats and repeat the latest R-R
// interval each time (seen with a Polar H10 while it streams ECG: two notifications per second at 76 bpm,
// so about 40 % of the intervals were repeats). Counting them as beats corrupts DFA alpha1 and everything
// else built on the intervals. A beat cannot end later than the moment its packet arrives, so a repeat is
// recognised by the beat clock running ahead of the arrival clock.
//
//   cum     = sum of the accepted intervals (seconds): the time of the latest beat on the strap's own clock
//   elapsed = (arrival time - first arrival) in seconds
// An interval is accepted only if cum + rr <= elapsed + slack. After a long gap the beat clock is restarted.
export class RrDedupe {
  constructor(slack = 0.25) { this.slack = slack; this.reset(); }
  reset() { this.cum = 0; this.t0 = null; this.kept = 0; this.dropped = 0; }
  // rr: seconds, now: arrival time in ms. true = a new beat, false = a repeat
  accept(rr, now) {
    if (!(rr > 0)) return false;
    if (this.t0 === null || (now - this.t0) / 1000 - this.cum > 3) { this.t0 = now - rr * 1000; this.cum = rr; this.kept++; return true; }   // first beat, or back after a gap
    const elapsed = (now - this.t0) / 1000;
    if (this.cum + rr > elapsed + this.slack) { this.dropped++; return false; }
    this.cum += rr; this.kept++;
    return true;
  }
  // keep only the new beats of a packet: rr list in seconds
  filter(list, now) { return (list || []).filter(r => this.accept(r, now)); }
}

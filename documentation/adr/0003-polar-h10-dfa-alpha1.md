# 0003 · Polar H10 ECG and live DFA α1

Date: 2026-12-01 · Status: Accepted

## Context

Wanted: see, live, when fatigue sets in (α1 drifting down at constant watts) and track fitness
over months (the watts where α1 crosses 0.75, a proxy for the first ventilatory threshold). This
also feeds the heart-rate-kinetics work and the gap noted in `LITERATURE.md`: a per-person
threshold so riders can be compared at relative intensity. Owned strap: HRM 200 (R-R only); a
Polar H10 is being bought.

## Decision

1. **Connection** (`js/sensors.js`). `connectHeartRate` also accepts devices named `Polar…` and
   asks for the Polar measurement-data (PMD) service. If the service exists it enables
   indications on the control point, notifications on the data characteristic, and writes
   *start ECG* (130 Hz, 14 bit). Any strap without PMD (H9, HRM) keeps working with R-R only.
   `parseEcgFrame` decodes type-0 frames (timestamp of the last sample, ns since 2000-01-01;
   3-byte signed µV samples). The real sample rate is measured from frame timestamps.
2. **α1 is computed from the strap's R-R intervals, not from the ECG.** They have about 1 ms
   timing; the 130 Hz ECG has 7.7 ms steps. The ECG is for the live strip, R-peak cross-checking
   and the raw log (`ecg_uv`).
3. **Algorithm** (`js/dfa.js`). Rolling 120 s window, recomputed every 5 s. Artifact filter: beats
   more than 20 % from the median of 11 neighbours are dropped. DFA: integrate, boxes of 4 to 16
   beats (every size), non-overlapping, linear detrend, slope of log F against log n. Marked
   unreliable above 5 % artifacts or below 90 clean beats. Colour bands: 0.75 and above green,
   0.5 to 0.75 amber, below 0.5 red.
4. **Known estimator bias.** With plain linear detrending and short boxes, white noise reads
   about 0.55 to 0.6 rather than 0.5. We kept the textbook method instead of tuning to a number;
   other tools (Kubios with smoothness priors, FatMaxxer's repeated scale list) differ by a few
   hundredths. Compare values from the same tool. A cross-check against FatMaxxer's reference
   vector is still open.
5. **Storage.** Per moving second: `S.alpha1`, `S.alpha1Ok`, `S.rrArt`, `S.rr` (the beats that
   arrived), back-filled with nulls for rides saved earlier. CSV gets `dfa_alpha1` and
   `rr_artifact_pct`. The raw log gets a new last column `ecg_uv` (last, so saved recordings
   keep their column positions).
6. **.fit export** writes the beats as HRV messages (global 78, field 0 `time`, uint16, five per
   message, scale 1000 = seconds) so Runalyze and intervals.icu can compute α1 offline.
7. **Display.** Trainer tile *DFA α1* (value, artifact share, *H10 ECG* or *R-R only*), a panel
   with α1 over time (dashed 0.75 and 0.5) and α1 against watts (20 W median bins, shows the
   crossing watts), an ECG strip dialog, and an α1 number on the video screen. The panel and tile
   appear only with a strap or in demo mode. Demo mode makes up R-R intervals and ECG so every
   view can be tried without hardware.

## Consequences

- A 2-minute lag: α1 is for steady efforts and ramps, not short intervals.
- Whether PMD streaming starts reliably on a given H10 firmware, and its battery impact, still need
  checking on the real strap. Both the H10 and a browser on the same strap compete for its few
  connections.
- Science and usage: app-guide `ride-display/DFA_alpha1_Polar_H10_*.md`.
- Test: `node tests/check_dfa.mjs` (known-answer DFA on white and integrated noise, artifact filter,
  ECG frame, R-peak finder, demo behaviour, FIT HRV messages).

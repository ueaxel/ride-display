# Trainer tests: heart rate against power, and its lag

On the tablet: **No reference** → *Trainer tests (built in)*.

## Before
- No hard ride the day before.
- Same time of day, fan setting, room temperature, caffeine and meal timing each time.

## Set up
1. Connect the trainer.
2. **HR**: connect the H10 first.
3. ☰ → **Record raw data**.
4. Choose the test from the reference list.
5. Resistance: **ghost power (ERG)**. The watch may record, but must not control the trainer.

## During
- The Trainer view shows time elapsed and left, cadence, set and delivered power, heart rate, breaths per minute (an estimate from the H10 ECG), DFA α1 and their graphs.
- Pedal without stopping, at your usual cadence. The plan advances with distance, so it waits if you stop.
- Keep DFA α1 clearly above 0.5 (better around 0.75 or higher). If it drops lower, stop and lower the watts.

## After
1. Save the CSV and the raw recording.
2. Put both in `~/Rides/hr-tests/`.
3. Add a line to `~/Rides/hr-tests/log.csv`.

## Schedule
- Steady test and lag test on different days.
- Each two or three times within about two weeks (how much do the numbers vary by themselves?), then about monthly (is there a trend?).

The log and the recordings stay on your computer: this repository is public.

# Workout files for the trainer

A workout here is a normal `.fit` ride whose power is the plan. Ride Display "re-rides" it: the R200 holds the
watts of the file second by second. Build your own with `workout.mjs`.

## Use a workout

1. Connect the trainer (**Trainer**), the straps (**HR** for the first, ☰ → **Second HR strap** for the second) and, if you
   want, record raw data (☰ → **Record raw data**).
2. **No reference** → choose the `.fit` file.
3. Resistance (top bar): **ghost power (ERG)**.
4. Press **Start** and pedal. The trainer sets the watts; the screen shows the target (the ghost's power) next to yours.
   Stop with **Stop** when you cannot continue, or at the end of the plan.

The file is built with the app's own indoor physics (flat road, 76.5 kg rider + 1 kg + 10.5 kg bike), so riding
exactly the plan keeps you level with the ghost, step by step.

## The ramp test (α1 thresholds)

`Ramp_test_100-320W_20W_per_3min.fit`: 5 min at 90 W, then 100, 120 … 320 W for 3 minutes each (36 min), then 5 min
at 80 W. DFA α1 needs about two minutes of steady beats to settle, so the steps are 3 minutes. Go as far as is sensible
and stop when α1 is clearly below 0.5 or you are done. Afterwards the app's α1-against-power plot gives the watts where α1
falls through 0.75 and 0.5 (your two thresholds). Do it fresh, not after a hard day, and repeat every few weeks.

## Heart rate against power, and its lag

Both are in the app's reference list under *Trainer tests* (listed in `index.json`). Follow the checklist in [`TESTS.md`](TESTS.md).

- `HR_steady_110-190W_up_down.fit` (65 min): 10 min at 100 W, then 110, 130, 150, 170, 190 W and back down, 5 min each, 5 min at 90 W. Take the heart rate of the last 1 to 2 minutes of each step and average the up and the down value at each wattage: that cancels much of the drift. 190 W is held for 10 minutes in the middle. The 20 W steps are too small for the app's HR response panel.
- `HR_fast_steps_100-280W_16min.fit` (16 min): 2 min each at 100, 160, 200, 220, 240, 260, 280 and 100 W. A quick follow-up; it goes up to hard efforts, and 2-minute steps are short for DFA α1 to settle.
- `HR_lag_120-200W_5x3min.fit` (45 min): 10 min at 120 W, then 5 times 3 min at 200 W and 3 min at 120 W, 5 min at 100 W. For the HR response panel.

Stay below your second threshold (α1 clearly above 0.5, better around 0.75 or higher); change the watts if needed. Keep fan, room temperature and time of day the same each time.

## Make your own

```
node workouts/workout.mjs out.fit "<plan>"
```

| word | meaning |
| --- | --- |
| `10@120` | 10 minutes at 120 W |
| `ramp(100,320,20,3)` | 100, 120 … 320 W, 3 minutes each |
| `slope(100,300,20)` | a smooth ramp from 100 to 300 W over 20 minutes |
| `rep(4;4@250 4@120)` | repeat 4 times: 4 minutes at 250 W, 4 minutes at 120 W |

Examples (use your own thresholds, in watts, from the ramp test):

```
node workouts/workout.mjs easy.fit      "5@100 60@<watts just below your 0.75 point> 5@90"
node workouts/workout.mjs intervals.fit "10@120 rep(4;4@<watts at your 0.5 point> 4@120) 10@100"
```

Test: `node tests/check_workouts.mjs`.

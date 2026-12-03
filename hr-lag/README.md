# Heart-rate lag at places you ride often

How fast does your heart rate follow when the power changes at the same places on the same road? This tool reads your Rides folder, finds every pass through the places you list, and reports **delay + time constant** of the heart rate, with its noise.

```bash
node hr-lag/hr-lag.mjs
```

Run it again after adding a ride. It needs Node, nothing else.

## Set up (once)

Copy `config.example.json` to `~/Rides/hr-lag/config.json` and edit it. The config describes places on your own roads, so keep it out of this repository (the repository is public). A different path can be given as the first argument.

- `reference`, `km`: a `.fit` recorded along the road, and how many km of it to use. Rides must join this road near its start.
- `massKg`: rider, bike and gear, for the power estimate.
- `spots`: `km` along the reference, `dir` (1 power goes up, -1 down), `pedal` (true: passes with coasting are dropped). Spots with the same `group` are also fitted together.
- `extraFiles`: recordings that are not under the Rides folder.

## Which heart rate is used

- Speed, altitude and cadence come from the watch's `.fit` of the ride, so each ride needs one.
- **H10:** from a Ride Display `.fit` or raw `.csv` recorded at the same time. It is recognised by holding every beat above 140 bpm (at least 5 minutes of that are needed).
- Otherwise the strap paired to the watch. **HRM 200** heart rate is moved 2 s later: in a side-by-side ride on 2 Dec 2026 it ran about 2 s ahead of the H10.
- Rides with only wrist heart rate are left out.

## Reading the result

- Each line is one fit shared by all passes; every pass has its own baseline and gain. The **90 % range** comes from redrawing whole rides at random.
- `noise` says how far the number moves when only 1, 5 or 10 rides are pooled. A change smaller than that is not a change.
- A wide range (say 40 to 150 s) means that spot or group cannot tell the lag. Small power steps are like that.
- `results.csv`, next to the config, has every pass. Single passes are noisy.

## Limits

Power is estimated from speed, grade and cadence, without wind. The model (one delay, one time constant) is the simple form of the delay and response times of de Leeuw et al. 2025, not their method. Rises and falls are reported separately because they need not be equal.

Test: `node tests/check_hrlag.mjs`

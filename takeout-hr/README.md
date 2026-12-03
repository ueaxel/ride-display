# Heart rate from Google Takeout for old rides

Rides recorded with a phone and a Fitbit often reach Strava without heart rate: Strava's `.gpx` export has only
time, position and elevation. The heart rate can still be in your Google account. This script joins the two by
time and writes `.fit` files for Ride Compare. It runs on your computer and sends nothing anywhere.

1. At [takeout.google.com](https://takeout.google.com) export your Fitbit / Google Health data and unzip it.
   You need the `heart_rate_YYYY-MM-DD.csv` files.
2. Unzip your Strava archive's `activities` folder (the `.gpx` files).
3. Run, from the repository folder:

```bash
node takeout-hr/takeout_hr.mjs --takeout "$HOME/Downloads/Takeout" --gpx "$HOME/Rides/strava-activities"
```

The files go to `~/Rides/takeout-hr/` (`--out` changes that). Add `--dry-run` to only count. Rides with heart
rate for less than 20 % of their time are skipped (`--min`). Your original files are not changed.

In Ride Compare, pick a folder that holds both the `.gpx` rides and the new files: each ride is listed once,
and the copy with heart rate is the one kept.

## What to expect from the numbers

- The heart rate comes from a wrist sensor, which can read low or lag behind on a bike.
- Samples are a few seconds apart; gaps of more than 30 s are left empty.
- There are no beat-to-beat intervals, so no DFA α1.
- Strava's `.gpx` names no time zone; both sources use UTC.

Test: `node tests/check_takeout.mjs`.

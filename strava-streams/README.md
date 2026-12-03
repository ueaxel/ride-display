# Heart rate (power, cadence) from Strava for your older rides

**Needs a paid Strava subscription:** since June 2026 Strava's API is not open to free accounts. For heart rate that was recorded by a Fitbit, see `takeout-hr/` instead.

Strava's data archive holds the rides that did not come from a Garmin as `.gpx` files **without heart rate**,
even when Strava itself shows a heart-rate graph for them. This tool asks Strava for the recorded streams of those
rides (through your own Strava API app) and writes each ride as a `.fit` file with heart rate, power, cadence,
elevation and position into `~/Rides/strava-streams`. Ride Compare then reads them; where the same ride is also a
GPX, the file with heart rate wins (duplicates are ignored).

It runs on your Mac only. The key stays in `~/.config/strava-streams/token.json` (readable by you only); nothing
else is sent anywhere except to strava.com.

## One-time setup

1. **Create your Strava API app** at https://www.strava.com/settings/api (labels may differ a little):
   name it anything (for example "My ride export"), website `http://localhost`, and set
   **Authorization Callback Domain** to `localhost`. Strava then shows a **Client ID** and a **Client Secret**.
   Keep the secret to yourself: do not paste it into a chat or a document.
2. **Get the tool** (needs Node, which Homebrew installed for Ride Sync):

   ```
   git clone https://github.com/ueaxel/ride-display.git ~/ride-display
   cd ~/ride-display
   ```
3. **Sign in** (your browser opens; click **Authorize**):

   ```
   node strava-streams/strava_streams.mjs login
   ```
   It asks for the Client ID and the Client Secret (typing the secret is hidden).

## Fetch the rides

```
node strava-streams/strava_streams.mjs run --dry-run     # count only
node strava-streams/strava_streams.mjs run                # fetch
node strava-streams/strava_streams.mjs status
```

- It finds your archive under `~/Rides` (the folder with `activities.csv` and the folder with the activity files);
  if it cannot, pass `--csv <file>` and `--activities <folder>`.
- It takes the cycling rides that came as GPX (about 500 of your 850). `--all-sports` also takes runs, walks and hikes.
- Strava allows about 100 requests per 15 minutes and 1000 per day for a personal app. The tool reads those limits,
  waits for the next window by itself, and stops cleanly at the daily limit. About 500 rides take roughly an hour and
  a quarter. **Run it again later and it carries on where it stopped** (finished rides are not fetched twice).
- A ride Strava has no heart rate for gets an empty marker file (`<id>.none`) so it is not asked for again.

## Then

Open Ride Compare, press **Refresh** on the folder: the new `.fit` files appear with heart rate and power lanes.

Test (no network): `node tests/check_strava.mjs`.

# Ride Video Maker

Turns a bike ride into one video file for the [Ride Display](https://ueaxel.github.io/ride-display/) video screen, so you can ride it again on an indoor trainer: the video plays at your speed, the trainer follows the road's slope (or the original power), and your ghost from the original ride rides along.

**In:** a folder with
- the ride from your bike computer or watch: a **.fit** file (Garmin Connect: the activity → ⚙ → *Export Original*; a .zip is fine too after unzipping),
- the camera files recorded during the ride, straight from the camera:
  - **GoPro MAX** (360°): `GS01xxxx.360`, `GS02xxxx.360`, … (all chapters; `.LRV` / `.THM` can stay, they're ignored),
  - **GoPro HERO**: `GX01xxxx.MP4` / `GH01xxxx.MP4`, … (HERO6 and newer), or `GOPRxxxx.MP4`, `GP01xxxx.MP4`, … (HERO5 and older)

**Out:** `RideVideo_YYMMDD_HHMM.mp4` in the same folder, with the ride and the timing inside. In Ride Display: open the video screen (`#video`), **Open ride video** → choose that one file.

## Motorcycle recordings without a watch FIT

Put the original GoPro recordings in one folder. With no `.fit` present, Ride Video Maker builds the route directly from camera GPS. In the browser app, **Route source → Motorcycle — GoPro GPS** forces this mode even when a watch FIT is present. No cycling power is estimated from motorcycle speed.

The ghost keeps the recording's original speed, with a small 🏍 immediately before its displayed speed. Your trainer power, rider/bike settings and road slope determine your virtual cycling speed. The video follows your location along the road, so 30 km/h cycling over a 90 km/h recording plays at about one-third speed. **Resistance → route slope** makes the trainer follow the elevation profile. **Save FIT** records your measured power and virtual speed with route coordinates and elevation.

Camera GPS must have a consistent 3D fix. The importer discards unusable acquisition fixes, suppresses stationary GPS wander, rejects implausible jumps, and smooths altitude. Brief lower-precision elevation is interpolated between good fixes; a moving GPS gap longer than five seconds or a longer elevation-quality gap stops the import with a request for a separate GPS/FIT track. Camera GPS altitude is an approximation of road elevation, so inspect the profile before riding.

Original MAX `.360` files are converted directly. MAX2 and Fusion still need a full-length equirectangular export as described under **Cameras**. Slowing a recording also slows traffic in the picture and reduces the number of distinct frames per second; very slow riding uses position-based frame updates.

```sh
python3 make_ride_video.py "/path/to/motorcycle recordings" --camera-route
python3 make_ride_video.py "/path/to/motorcycle recordings" --camera-route --output-dir "/path/to/output"
```

`--output-dir` puts the result and conversion cache in a separate folder, leaving the source folder untouched. `--dry-run` reads GPS and reports the planned route without converting video. Camera-only quick previews work too; add `--camera-route` to `make_ride_preview.py` when a watch FIT is also present. Full-size, phone and streaming copies retain the recorded motorcycle ghost speed. The separate **share copy** export deliberately replaces original speed with a steady pace; use a normal streaming copy when retaining the motorcycle's speed matters.

## The app (easiest)

Double-click **`Ride Video Maker.command`** (or `python3 ride_video_app.py`). A page opens in your browser
(it runs on this computer only):

1. **The ride folder:** *Choose…* the folder with the watch's .fit and the GoPro files.
2. **What to make:** *Full size* (riding on this Mac / the tablet), *Streaming* (under 300 MB, to upload to
   Cloudflare and share as a link), *Phone* (to copy onto a phone). If the folder already has a ride video, it can be
   reused instead of putting it together again.
3. **Make:** progress shows on the page; *Show in Finder* when done. For a streaming copy the page also shows the
   `index.json` line and the link to send.

**Streaming quality:** *Good* (about 1.8 GB per hour) or *Small* (under 300 MB, fits the Cloudflare dashboard upload).
**Upload to Cloudflare:** fill in the *Cloudflare* box once (R2 → Manage API tokens → Create API token, Object Read &
Write for your bucket; the account ID is on the R2 overview page). The app then uploads the streaming copy (any size),
adds it to the bucket's `index.json` (looking forward, view raised for a tilted camera) and shows the link to send.
The keys stay in `~/.ride-video-maker.json`, readable by you only.

Command line, same thing: `make_ride_video.py FOLDER`, then `--stream RideVideo_….mp4` or `--phone RideVideo_….mp4`.

## Quick preview for choosing a stretch

In the browser app, choose the ride folder and tick **Quick preview**. This clears the larger export choices. If you already have a `RideVideo_….mp4`, leave **Already made: use** selected. To use the camera files, clear it and keep the FIT, original chapters, and any `.LRV` files in the folder.

The result is `RidePreview_YYMMDD_HHMM.mp4`, a silent, wide forward view at 854 × 480 and 8 fps. Open it in QuickTime, VLC, or another ordinary video player and write down the start/end positions of stretches to keep. Video is clipped to the FIT activity, joined in recording order, and camera-off gaps are skipped. A matching JSON file maps preview positions to the original recordings and FIT times. Keep it with the preview when requesting a selected stretch.

For a camera mounted facing the rider, the default **Forward** is 180°. Change it to 0° for the opposite direction. **Look up** defaults to 25°, and **Field of view** to a wide 120°. These controls compensate for the mounting direction. The preview uses a fixed view and camera tilt.

Compatible GoPro MAX `.LRV` camera previews are used automatically. With only `.360` files, the tool processes reduced-resolution cube faces directly. It can also read an existing ride video. Completed preview chapters are cached in `_ridepreview_work` for restarts. You can delete that folder after completion.

Command line, from this folder, using either the ride folder or an existing RideVideo MP4 as the source

```sh
python3 make_ride_preview.py "/path/to/ride folder"
python3 make_ride_preview.py "/path/to/RideVideo_example.mp4" --yaw 180 --pitch 25 --fov 120
```

Speed depends on the source and computer. On this Mac, one-minute samples took about one second using a camera `.LRV` and twelve seconds using full-size `.360`. Preview timestamps advance at normal playback speed. The preview is intended for selecting stretches, and high-quality exports should use the original recordings.

## What it does

1. **Timing:** reads the GPS time from the camera's own telemetry (exact, whatever the camera clock is set to), then fine-tunes it by laying the camera's GPS track over the ride's. Without a GPS fix it falls back on the camera clock (check with **Sync** in the app).
2. **360° conversion (GoPro MAX):** the `.360` format stores the picture as two lens tracks of cube faces; they are turned into one 360° (equirectangular) video, the same kind GoPro Player exports. The camera's gravity sensor is stored with the ride, so the app keeps the horizon level by itself. If full-length (untrimmed) GoPro Player exports are in the folder, those are used instead.
3. **Joining:** chapters and separate recordings become one file; gaps where the camera was off are handled by the app ("no video for this part").

## Cameras

| Camera | Files | |
|---|---|---|
| GoPro MAX | `GS01xxxx.360` | 360°: converted here, GPS sync, horizon levelling |
| GoPro MAX, single-lens mode | `GS01xxxx.MP4` | flat video, GPS sync |
| HERO5 Black – HERO11, HERO13 | `GX…` / `GH…` / `GOPR…` / `GP…` `.MP4` | flat video, GPS sync |
| HERO12 (no GPS), HERO4 and older (no telemetry) | `.MP4` | flat video, timed by the camera clock: check with **Sync** in the app |
| GoPro MAX2, Fusion, other 360° cameras | | export a full-length 360° (equirectangular) .mp4 with the camera's own software and put it next to the originals (MAX2) or use the app's **Clips** to pair it with the .fit and **Sync** it |

## Install (once)

- **Mac:** Python 3 (macOS asks to install the developer tools the first time you run `python3`; say yes) and ffmpeg: install [Homebrew](https://brew.sh), then `brew install ffmpeg`.
- **Windows / Linux:** Python 3 and ffmpeg (from your package manager or ffmpeg.org).

No other packages are needed.

## Run

- **Mac:** download this folder, double-click **Make Ride Video.command** (the first time: right-click → Open, because it's downloaded), choose the ride's folder.
- **Anywhere:** `python3 make_ride_video.py /path/to/ride-folder` (`--fit NAME.fit` if the folder holds several rides, `--dry-run` to only check the timing).

## How long, how big

Converting 360° video takes roughly as long as the ride on a recent Mac (it uses the Mac's hardware video encoder; elsewhere ffmpeg's slower software encoder). The result is large: about 25 GB for an hour of 5.4K 360° video. Joining files that need no conversion (HERO videos, GoPro Player exports) takes a minute.

## Phone-size copy

`Make Phone Version.command` (or `python3 make_ride_video.py --phone RideVideo_….mp4`) makes `RideVideo_…_phone.mp4` next to it: 2560 × 1280 H.264, about 2.7 GB per hour, with the same ride inside. Copy it onto a phone or tablet (iPhone: AirDrop → Save to Files) and open it on the video screen (Clips → pick it): no streaming needed, ▶ plays the ride.

## Share copy (for other riders)

`Make Share Version.command` (or `python3 make_ride_video.py --share RideVideo_….mp4 [--width 3840]`) makes `RideVideo_…_share.mp4` next to it, for streaming to the riders you let in:

- **Steady speed, no stops:** the video is re-cut by distance so every metre of road gets the same amount of video (at about the speed you mostly rode, 22–50 km/h). Stops at lights and junctions disappear, and nobody can tell where the original ride slowed down, stopped or rolled through. In the app it plays at the rider's own speed as always.
- **Traffic lights covered:** an object detector (YOLOX-S, Apache 2.0) looks for traffic lights three times a second over the whole 360° picture; each one, and its path between checks, gets a flat grey patch, so red or green can't be seen. Set to catch too many rather than too few, but **watch the copy once before sharing**: a light it misses stays visible. It also covers some things that only look like lights (porch lamps, signs). For a route without traffic lights add `--no-light-check`: much quicker, no patches.
- **Only the route inside:** position, distance and altitude at that steady speed. No time of day, speed, power, heart rate or cadence of your ride, and no sound.

Needs, once: `python3 -m pip install --user numpy onnxruntime`. The detector model (35 MB) downloads itself on first use into `models/`. Takes roughly as long as the ride on a recent Mac.

## Files

- `make_ride_video.py` — the tool
- `camera_route.py` — builds motorcycle reference routes from GoPro GPS without a watch FIT
- `estimate_power.py` — reads .fit files (and, run on its own, estimates power for rides recorded without a power meter: `python3 estimate_power.py RIDE.fit OUT.fit --rider-kg 75`)
- `Make Ride Video.command` — double-click starter for the Mac
- `ride_video_app.py` / `Ride Video Maker.command` — the app in your browser
- `Make Phone Version.command` — double-click: phone-size copy of a ride video
- `share_ride.py` — the share copy (steady speed, traffic lights covered, route only)
- `Make Share Version.command` — double-click: share copy of a ride video

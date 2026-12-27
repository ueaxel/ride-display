# Ride Display

One web page with three screens, plus a tool for making your own ride videos. It runs in Chrome; nothing to install.

| Screen | Device | Reads | Shows |
|---|---|---|---|
| **Trainer** (`#trainer`) | TCL tablet beside the trainer | R200 over Bluetooth (FTMS, or Cycling Power), HRM 200 strap | power, HR, cadence, route map with you and the ghost, elevation, HR vs power, power/HR over time, HR response to power steps |
| **Handlebar** (`#ghost`) | Pixel 3a on the bars | phone GPS, HRM 200 strap | gap to the ghost in metres and seconds, gauge, heading-up map, HR and speed against the original |
| **Video** (`#video`) | Mac (Chrome), or the tablet with flat videos | same as Trainer | your ride video full screen, following your position; numbers, map, HR vs power and traces floating on top |

The watch is not involved and the iPhone doesn't need to be connected. The watch keeps recording, and indoors it keeps controlling the R200 over **ANT+**. Each display listens to the same sensors over **Bluetooth**. If a sensor won't connect to the display, check that the watch is using it over ANT+ and not Bluetooth.

## ANT Live (every watch value on the Mac)

[`ant-live/`](ant-live/) shows, in real time, what Garmin watches and ANT+ sensors near the Mac send to an ANT USB stick: [open ANT Live](https://ueaxel.github.io/ride-display/ant-live/) in Chrome, plug in the stick, press **Connect ANT stick**.

- **All values** (HR, power, cadence, speed, distance, timer, altitude, ascent, position, heading, calories, averages and maxima, training effect, Pulse Ox, pressure, temperature, battery, steps): put the **AntLive** data field (Garmin repo, `AntLive/`) on a data screen and start the activity. Works on the FR265 and other Connect IQ watches.
- **Heart rate only, any Garmin watch, no app:** turn on *Broadcast Heart Rate* and switch the page to *ANT+ sensors & heart-rate broadcast*.
- That ANT+ setting also shows power meters, speed/cadence sensors, trainers and HR straps. The stick hears one network at a time ([ADR 0002](documentation/adr/0002-antlive-public-network.md)). **Record CSV** saves everything; **Raw** shows the bytes.

Why it works this way: [ADR 0001](documentation/adr/0001-ant-live-reader.md). Test: `node tests/check_ant.mjs`.

## DFA α1 (Polar H10)

Tap **HR strap** and pick a Polar H10 (an H9 or HRM strap works too, with R-R only). The trainer screen then shows a **DFA α1** tile, a panel with α1 over time and against watts, and an **▣ ECG** strip (H10 only). On the handlebar screen (phone) an α1 graph of the last 10 minutes sits over the map, as wide as the space up to the zoom buttons, with the α1 value in the bottom line. α1 = 0.75 is roughly the first threshold, 0.5 roughly the second. It is computed from the strap's beat-to-beat intervals over the last 2 minutes and refreshed every 5 s. Saved CSVs get `dfa_alpha1`, the raw recording gets `ecg_uv`, and saved `.fit` files carry the R-R intervals (HRV messages) for Runalyze or intervals.icu. Try it first with ☰ → Demo data. Explanation and papers: the app guide page *DFA α1 and the Polar H10* (`ride-display/DFA_alpha1_Polar_H10_*.md`); why: [ADR 0003](documentation/adr/0003-polar-h10-dfa-alpha1.md). Test: `node tests/check_dfa.mjs`. **Lost beats:** a strap that cannot deliver every beat (seen: the HRM 200 over Bluetooth, which sends about two intervals a second, so some are lost above about 120 bpm) makes α1 read too high without showing artifacts. When the intervals add up to less than 95 % of the time that passed (over up to 2 minutes), the app says so once, marks α1 unreliable and counts the missing share as artifacts in the saved ride. Connect the H10 first: the ride uses strap A.

## Two heart-rate straps at once (compare)

Wear both a Polar H10 and an HRM 200 (or any two straps). Connect the first with **HR** at the top, then ☰ → **Second HR strap (compare two)** and pick the other one (a chip *HR2* appears; the app refuses the same strap twice). Both feed the ride: the raw recording gets `hr_b` and `rr_b_s` next to `hr` and `rr_s`, the ride CSV gets `heart_rate_strap2` and `dfa_alpha1_strap2`, and the DFA α1 of each strap is computed from its own beats. ☰ → **Compare the two straps** shows heart rate, beats received, α1 and artifacts side by side, pairs the beats of both straps on one clock (arrival times, then a shift search of up to 0.35 s) and reports how many beats paired, which are only in one strap, and the interval difference B minus A (mean, spread, 95 % limit, largest), with a plot of the differences and the two α1 curves. **Save paired beats (CSV)** gives every beat pair for a spreadsheet. The H10 is the one with ECG; if it is strap A or B, its ECG strip and raw ECG still work. The saved `.fit` carries strap A's R-R only. **Watch:** record a Walk (or any activity) on the watch at the same time, without pairing a strap to it so it uses its wrist sensor; then in the same dialog **Add watch recording (.fit)** and the watch's heart rate is compared with each strap (lag found by best fit, bias, spread, share within 5 bpm, correlation, and the three curves). After a reload the dialog falls back to the raw recording (`hr`, `rr_s`, `hr_b`, `rr_b_s`) if it was on. Some straps (seen: a Garmin HRM 200) send two notifications per second and repeat the latest R-R interval in the one that has no new beat, so about a third of the intervals were repeats; the app now recognises a repeat because the beat clock would run ahead of the arrival clock (`js/rrdedupe.js`) and ignores it for α1 and the comparison (the raw recording still keeps what the strap sent). Tests: `node tests/check_straps.mjs`, `node tests/check_rrdedupe.mjs`.

**Where the α1 you saw ends up:** the ride keeps α1 and the artifact share for every second. The saved `.fit` now carries them as developer fields `Alpha1` and `Artifacts` (the same names the watch's alpha1 data field uses, so a file can be compared with a watch file), next to the R-R intervals (`hrv` messages). ☰ → **My rides** has a **Save CSV** next to **Save FIT** (`dfa_alpha1`, `rr_artifact_pct`, second strap columns).

## Workouts for the trainer (ramp test, intervals)

`workouts/` has a ramp test (`Ramp_test_100-320W_20W_per_3min.fit`) and `workout.mjs`, which builds a `.fit` file from a plan such as `5@90 ramp(100,320,20,3) 5@80` or `rep(4;4@250 4@120)`. Load it as the reference ride, set Resistance to *ghost power (ERG)*, and the R200 holds the file's watts second by second. See `workouts/README.md`. Three heart-rate tests (steady state, lag and fast steps) are in the reference list under *Trainer tests*: checklist in `workouts/TESTS.md`. Test: `node tests/check_workouts.mjs`.

## Heart rate for Strava's older rides

Strava's archive has no heart rate in the `.gpx` files of rides that did not come from a Garmin. If a Fitbit recorded it, `takeout-hr/` joins the heart rate from a Google Takeout export to those rides (test: `node tests/check_takeout.mjs`). If Strava itself has it, `strava-streams/` (needs a Strava subscription for the API) fetches the heart rate (and power, cadence) from Strava through your own API app and writes `.fit` files into `~/Rides/strava-streams` for Ride Compare. See `strava-streams/README.md`. Test: `node tests/check_strava.mjs`.

## Ride Compare (looking back at all rides)

Open `ride-compare/` (☰ → *Ride Compare*; on the Mac in Chrome). **Choose Rides folder** once (for example `~/Rides`): every `.fit` and `.fit.gz` (Strava's archive keeps your uploads gzipped) in it and its subfolders is read once and kept in the browser (the files are never changed; the next visit shows the map at once). All rides are thin lines on a quiet map (default *Dark, minimal*: roads as faint lines, no labels). The **Map** menu (top right) switches the style (dark or light minimal, detailed OpenStreetMap streets with house numbers, topographic with contours and relief, satellite, or no map) and the overlays *Street and place names* and *Elevation shading*. Tiles come from Esri's public map services and tile.openstreetmap.org, so the map needs a network (the lines and lists don't); the choice is remembered. Raster maps can't switch single features (buildings, house numbers) on and off, so this offers styles and overlays instead. The **top left list** shows the rides that have any part inside the current map window, each as `yymmdd_hhmm` (its start, in the time zone it was recorded in), name and distance; it follows the map as you move and zoom. Click a line (or a row) to select a ride; where several rides share a road, a list opens and stays open while you tick several of them (a **tick all** box ticks or unticks every ride in it; **Close** or Esc closes it; drag it by its title bar to move it out of the way). Rides without GPS (trainer rides without a route) are read but not shown. **Overlay charts (step 2):** tick two or more rides (or one) and a chart panel opens along the bottom. The first ticked ride is the **base** (change it in the panel). Every other ride is matched onto the base's road (within 35 m, in order, so a loop is matched in the right pass); where a ride leaves the road the line has a gap. One lane each for elevation, speed, power, heart rate, cadence and *time vs base* (seconds behind or ahead at the same spot), one colour per ride; lanes with no data are left out. The x axis is km along the base route (or each ride's own distance: switch next to *x*). *average* smooths power, speed, heart rate and cadence over 0 to 60 s. Move the pointer over a chart for a shared crosshair with each ride's value (and a dot per ride on the map; the map moves so the base ride's position under the crosshair is in the middle of the visible map above the charts: the box *map follows the crosshair* in the chart header switches that off); the wheel zooms, dragging moves, double-click resets. **Stretches and plot controls (step 3):** mark a stretch by dragging on a chart after *Mark stretch* (or hold Shift and drag, on a chart or along the base ride on the map): it is shaded on every lane and drawn thick on the map, and a panel shows for each ride the time, speed, average power, kJ, average and maximum heart rate, heart-rate drift (second half minus first half, bpm) and decoupling (change of power per heartbeat, %), plus a heart rate against power plot. *Zoom to stretch* zooms the charts to it. The plot is adjustable: drag the bar on the panel's top edge to change its height (remembered), the *Lanes* menu switches lanes on or off, the wheel zooms along the route, dragging moves, and in the left margin of a lane the wheel scales that lane's values, dragging moves them and a double-click resets them. **Beat to beat (step 5):** for rides that carry R-R intervals (a Polar H10 or other strap recorded with this app, or a watch with *Log HRV* on), the charts get a **DFA α1** lane (120 s window, hidden where more than 5 % of beats are artifacts or fewer than 90 clean beats exist, with dashed lines at 0.75 and 0.5), and *Beat interval* and *RMSSD* lanes (switched on in the *Lanes* menu). A *Beat to beat* panel (top right) shows, for the whole rides or the marked stretch, the number of beats, artifact share, average α1 and RMSSD, a Poincaré plot (each interval against the next) and **α1 against power** with the watts where α1 falls through 0.75 and 0.5 (the ramp test). The α1 maths is the same `js/dfa.js` as the live tile. **Your view is kept in the address** (`#r=…&c=…&z=…`): the selected rides, the base ride, the map centre and zoom, the average, the chart zoom, the marked stretch, the lanes switched off, and the map style and overlays. A reload (or a bookmark, or a link on the same computer) brings it back; the rides' data needs the folder again, so press the *Refresh “…”* button once per visit. This is steps 1 to 3 and 5 of the plan in the app guide (`ride-compare/Plan_*.md`). Tests: `node tests/check_ridelib.mjs`, `node tests/check_ridedata.mjs`.

**Several sources in one folder:** put the Garmin export, the Strava export and the watch folder side by side under `~/Rides`. The same ride found twice (starts within 90 s, same distance) is listed once, keeping the file with more data (heartbeat intervals, power, heart rate, position); hover a row to see where else it was found. The status line says how many duplicates were ignored and how many files could not be read (settings or damaged files). **Strava GPX rides:** the `.gpx` files of a Strava archive (rides that did not come from a Garmin: time, position, elevation, no heart rate or power) are read as well, also gzipped, so the map and the charts (elevation, speed, time against the base) cover your whole history. Runs, walks, hikes and other sports in a GPX are skipped (the status line says how many); `.tcx` files are not read. **Taking a ride off the plot:** click its coloured date in the chart legend (an × appears), which also works for rides outside the map window; **Untick all** clears them.

## Ride Video Maker (make your own ride videos)

The [`ride-video-maker`](ride-video-maker/) folder has the tool that turns a ride's .fit file and the GoPro files recorded during it into one video for the video screen: GPS time sync, GoPro MAX .360 → 360° conversion with horizon levelling, chapters joined. It runs on your own computer (Mac: double-click; anywhere: Python 3 + ffmpeg). See its [README](ride-video-maker/README.md).

Motorcycle recordings can use **GoPro GPS alone**, without a watch FIT. The ghost retains its original recorded speed, marked 🏍, while your trainer power controls your cycling progress and route slope controls resistance. Save FIT retains your measured power, virtual cycling speed and route position. See [motorcycle import](ride-video-maker/README.md#motorcycle-recordings-without-a-watch-fit) for GPS requirements and camera support.

## Live TV behind the panels

On the Video screen, **📺 Live TV** (top left) puts a live stream behind the floating panels instead of a ride video. Paste a YouTube live link (`watch?v=…`, `/live/…`, or a channel address `/channel/UC…`), an HLS `.m3u8` or an `.mp4`; the **PBS NewsHour** button fills in that channel's YouTube address and plays whatever it is streaming live. The stream starts muted (click it once for sound). Load a reference ride first if you want the ghost, map and elevation; the panels, their positions and the Opacity slider work as with a ride video. The header stays visible while a stream plays. A web page that forbids embedding (most broadcaster sites) will show blank; use its YouTube stream. HLS in Chrome loads hls.js from jsDelivr (needs a network) and the stream's server must allow cross-origin playback. Leaving the Video screen stops the stream. Test: `node tests/check_livetv.mjs`.

**⧉ Float (panels over any other app):** on the Video screen, **⧉ Float** (top left, Chrome 116 or later on Mac, Windows or ChromeOS) pops the panels out into a small always-on-top window that stays above VLC, a streaming site or any other app, also a full-screen one (try it: the window is a separate Chrome window, so it should). Drag the window to move it and its edge to resize it (size remembered). Inside it the panels can be dragged, resized and hidden like on the screen (☰ Panels), with a layout of their own (`videoPipLayout2`, Reset restores the default). The window is opaque, with a title bar. The ride-display tab must stay open, since it holds the Bluetooth links: switch to another tab or app as you like. **⧉ Dock** (or closing the window, or leaving the Video screen) puts the panels back.

**Demo rides (synthetic):** `demo-rides/` holds four made-up rides of a fictional rider (the lag test and the fast steps, on a tired and a fresh day), written by `node workouts/make_synthetic_rides.mjs` from a model of how heart rate follows power (first-order lag, drift, R-R intervals with respiratory variability, α1 falling with heart rate). They contain no real person's data, ship with the app and show up in the course picker next to rides from `local-library/`.

**My trainer rides (local, not in git):** rides kept in `local-library/` (a `.fit` per ride plus `index.json` with `file`, `name`, `program`, `date`, `note`) are listed in the reference dialog under *My trainer rides (this computer)*. The folder is excluded through `.git/info/exclude`, so heart-rate data is never pushed; on GitHub Pages the list is simply empty. Preloaded: the lag test (120-200 W, 5 × 3 min) and the fast steps (100-280 W, 16 min), each ridden on 3 and 10 Dec.

**Select course (Video screen, top bar *Course…*):** a strip of course icons (each a small plot of its power program; scroll with ‹ › or the trackpad) lists the programs in `workouts/index.json`. Click a course to highlight it, and the past rides of that course appear below, newest first, with date, time, length, average power and heart rate (from `local-library/index.json`, matched on its `program` field and ordered by `start`). Click a past ride to ride against it, or **Done** to ride the course on its own. The chosen course is remembered. For now the past ride (or the course file itself) is also the reference the trainer follows in ERG mode; the *Power setting & output vs time* panel always shows the course's program (green) and your output (yellow, from the ride itself), whichever reference you use.

**Analysis screen (after a course):** when the course is finished (indoors, a course chosen with *Course…*) the ride display opens an analysis screen by itself after 1.5 s; **📊 Analysis** (top bar, Video screen) opens it any time, and Close or Esc leaves it. It lays the ride onto the course's power blocks (a ride that started part-way through the program, or had a stop, still lines up) and compares it with every earlier ride of the same course in `local-library/` and `demo-rides/` (matched on `program`; a ride that started within 10 minutes of this one is not compared with itself). It shows, in words and numbers: heart rate at the same power, ride by ride (read off each ride's own line through its settled blocks, so a few watts more or less delivered do not count), heart rate per 100 W, the power and heart rate where DFA α1 first falls to 0.75 and 0.5, the heart-rate fall in the 60 s after the big drop, the lag after steps of 40 W or more, three plots (heart rate over the course with the power setting behind, heart rate against power, α1) and a block-by-block table. Blocks shorter than 90 s, or where the power was more than 30 W off the program, are left out and listed. Code: `js/ridereport.js` (numbers, no DOM), `js/reportscreen.js` (page). Test: `node tests/check_ridereport.mjs`.

**Aerobic and anaerobic threshold tiles:** they stay empty until DFA α1 first falls to 0.75 (aerobic) and 0.5 (anaerobic) in this ride, then show the heart rate at that moment (average of the 10 s before; α1 must be reliable, have been above the level earlier and hold below it for 5 s). Test: `node tests/check_thresholds.mjs`.

**Raw recording and saving by themselves:** the raw recording (every heartbeat and R-R interval, trainer and cadence values) starts on its own when a sensor connects or Start is pressed with one connected, so no ride lacks it; an earlier recording that was never saved is written to a file first. When you stop the ride (Stop, or the reference ride ends) of at least 2 minutes, the app downloads the ride `.fit`, the ride `.csv` and the raw `.csv` once (nothing for demo data or replays; Resume and Stop again without new data does not save twice; resume and ride on and the later Stop saves a second set with a `(1)` name). Chrome asks once whether this site may download several files: allow it.

**Zones in the heart rate vs power plot:** once α1 has crossed 0.75 and 0.5 in this ride, the plot gets a faint background: green below the aerobic threshold, amber up to the anaerobic one, red above, each edge labelled (`AeT 140 ±6`). The edges are soft: the blur on each side is the assumed error of that threshold in this ride, from how much α1 scatters around its trend near the level, turned into bpm, at most 10 bpm (the maximum while there is too little data). It shows on the Video/Float screen and the Trainer screen.

**Elevation & Power panel:** the course's set power is drawn as clean green steps behind the faint past-ride power. The mouse wheel in the plot zooms the distance axis; the wheel on the power axis (right margin) or the elevation axis (left margin) zooms that axis around the pointer, and Shift + wheel moves it up and down. Double-click an axis handle to reset. The power average, ghost ride time and ghost distance sit in one row under the plot.

## Reference ride

Tap the purple reference button and pick the original ride's `.fit` file, or the `.zip` you get from Garmin Connect → activity → ⚙ → *Export Original*, without unzipping it. This is the same file you drag into `Make Ride Repro Reference.command`. The page builds the same profile as `tools/make_reference.py`. If the ride has no power, it estimates power the same way `tools/estimate_power.py` does. Optional: *use the ride only up to … km*. The page keeps up to 6 references on the device.

### GPX routes

The same button also takes a **.gpx** file:

- **A recorded ride** (points with times, e.g. exported from Strava): used like a .fit ride, with its own times, speed and heart rate. Power is estimated when the file has none.
- **A planned route** (no times, e.g. RideWithGPS, Komoot or Strava routes): there's no original rider, so the ghost rides the route at a **steady power** you set in the dialog (*Ghost power for a planned .gpx route*, 160 W by default). Its speed comes from the grade with the same physics as the trainer (so pedalling that power keeps you level with it), between 6 and 50 km/h. The reference is named after the power, e.g. *OYJ Dublin Grade Light @ 160 W*; load it again with another power to get a faster or slower ghost.

**Built-in routes:** the `.gpx` files in [`routes/`](routes/) listed in `routes/index.json` appear in the reference list under *Routes* on every device, so you don't need to copy the file to the tablet or phone. Pick one to make it a reference. To add a route, put its .gpx in `routes/` and add a line to `routes/index.json`.

When you load a reference, the page also downloads the streets within about 500 m of the route (stretches already covered by your saved map, ☰ → *Download map around me*, are skipped) from OpenStreetMap (Overpass API) and stores them on the device. That download needs internet, so do it at home. If it fails, use **Download streets** in the same dialog.

## Riding

- **Trainer:** connect the HR strap and the trainer, then press **Start** when you start the watch. Your distance on the route comes from your power, using the same physics as `IndoorRide.mc`. The ghost is where the original ride was after the same moving time.
- **Handlebar:** connect GPS and the HR strap, then press **Start** at the spot where the original ride started. The clock runs only while you move. Your GPS position is matched onto the original route, so you don't see the speed jumps you got from GPS speed. A red *off route* label means you are on a detour, and distance is counted from GPS until you're back on the route. The distance on the free-ride screen, in the saved `.fit` and CSV and in *My rides* is what you really rode (counted from GPS), whether or not you were on the route; the ghost and gap use your position along the route.
- **Resistance** (menu in the top bar, tablet only): the tablet can set the R200's resistance over Bluetooth (FTMS):
  - *ghost power (ERG)*: the original ride's power over the next few seconds of road (between 60 and 600 W), like Ride Repro's indoor mode on the watch
  - *route grade*: the R200 simulates the slope of the route at your position
  - *fixed watts (ERG)*: a constant target, set with −10 / +10, for HR step tests
  - *watch / none*: the tablet only listens.

  Only one device can control the trainer. When the tablet controls it, don't link the trainer in the watch app (Ride Repro / HrPw), and set the watch activity's Smart Trainer option to off or Free Ride. The watch still records power and HR over ANT+.
- **Streets on the route maps:** the route's own streets (500 m either side) plus, a little dimmer underneath, your saved area map wherever you've downloaded it. References saved before v42 (200 m) are widened to 500 m automatically the next time you open them online.
- **Moving the map:** drag the map with one finger to look around, pinch to zoom and twist two fingers to turn it (mouse: drag, wheel zooms, shift + wheel turns). A compass shows north when the map isn't heading-up. **◎** (or a double-tap) puts it back on you. On the handlebar screen the map also returns to you by itself 20 s after you let go while riding.
- **Before the ride (handlebar):** tap **GPS** after loading the reference: the map shows you as a blinking **green dot**, the route's **START** flag and, when you're off the route, a dashed green line to the nearest point of the route, with the distances to both under the gap. Ride to the start and press Start, or join the route where it's nearest, press Start there and then **Reset gap**.
- **Reset gap** lines the ghost up with you again, like the Lap button on the watch. On the handlebar screen it also happens by itself when the gap reaches 20 s, ahead or behind (not while a stop is being smoothed out).
- **Handlebar map:** the route, your track and the rider dots are drawn on top of the numbers and graphs; touches go through to what is underneath.
- **Save FIT** saves the ride as a .fit activity file in Downloads. Import it at connect.garmin.com (cloud/upload icon → Import Data; the Garmin Connect phone app can't import files), or into Strava or GoldenCheetah. If the watch recorded the same ride, keep only one of the two in Garmin Connect.
- **Save CSV** (or ☰ → Save CSV) saves every second of the ride, plus the fitted power steps.
- ☰ → **Demo data** fills the screen with simulated data so you can try it without sensors.

## Video screen (computer or tablet)

**1. Prepare the videos (once per ride).** GoPro MAX `.360` files can't play in a browser. In **GoPro Player** on the Mac, export each as a **360° (equirectangular) MP4**. 4K H.264 is the safe choice; 5.6K or HEVC also play in Chrome on recent Macs. A normal flat video (or a reframed 16:9 export) works too and is lighter for the tablet.

**2. Put each video and the watch's .fit of the same ride in one folder.** You can also use the .zip from Garmin Connect *Export Original*. One ride can have several videos (GoPro splits long recordings), and every video becomes its own clip.

**3. Open it.** For a `RideVideo_….mp4`, tap **Open ride video** in the top bar or menu and choose that file. It opens directly in Video screen mode with the embedded route; no folder access or separate reference is needed. This is the normal path on Android tablets and phones. For older videos with a separate watch file, use **Clips → Older videos with a separate route file** and choose the video and matching FIT or ZIP together. Computer folder libraries remain under the collapsed **Computer folder library and separate video/FIT files** section. Streets are downloaded for each clip once (online).

**4. Sync each clip once.** In Clips, tap **Sync**. Scrub the video (−10/−1/+1/+10 s, slider) to a spot you can recognise, such as a crossing, a bridge or a turn, then click that spot on the map. The offset is saved. Check a second spot to confirm. Until you've done this, the clip shows *sync not checked* and relies on the clocks.

**5. Ride.** In Clips, tap **Ride this** (it starts where the video starts), connect HR and trainer, choose a Resistance mode and press **Start**. The video plays at the pace that matches your position on the route. It slows down where the original rider was slower than you, pauses when you stop, and jumps over the original's red-light waits.
- **360°:** drag the video to look around and scroll to zoom. The **View** button opens: **Look ahead** (turns forward again); **Set forward** (if the camera faced you, drag the view so you look along the road and press it); **Turn with road** (only for World-Lock exports); and **Level the horizon** (roll and tilt sliders for a tilted picture). All of these are saved per ride.
- **Full screen:** ⛶ in the top bar or the **F** key. Press F or Esc to leave.
- **Chapters:** the GoPro splits long recordings at 4 GB (GS01xxxx, GS02xxxx…). Export each chapter and pair them all with the same ride. They then play as one continuous video, in file-name order, and only one of them needs syncing.
- **World Lock:** export with GoPro Player's *World Lock* **off**. World Lock keeps the picture facing the direction the camera had at the start, so on a bike ride the view drifts away from the road. *Horizon Leveling* can stay on. For a video already exported with World Lock on, press **Turn with road**. The app then turns the view by how much the route has turned since the start of the video. This is saved per clip.
- **Panels:** drag a title to move its panel and use the bottom-right corner to resize it. **Panels** shows, hides, or resets the overlays. The **Opacity** slider beside **Elevation & Power** adjusts all panel backgrounds and remembers your setting.
- **Elevation & Power:** the left axis is elevation in feet and the right axis is power in watts. The reference power curve is purple and your measured power is white. Drag either elevation dot (**100** or **1,000 ft**) or the **100 W** dot vertically to zoom its axis. An arrow shows when a marked value is outside the visible range. Double-click a dot or focus it and press **Home** to restore automatic scaling.
- **Distance zoom:** hover over the profile and scroll up on the trackpad or mouse wheel to zoom around the pointer. Scroll down to widen the view. The five ticks show distance in kilometres and elapsed time since the reference ride started, including stops. Dragging the profile still seeks within the visible range.
- **Power avg:** choose a rolling average from 1 to 60 seconds beneath the profile. It applies to the power curves and both comparison plots. All three plots share the same watt range. Automatic scaling leaves isolated spikes outside the visible range, and zooming out lets you inspect them.
- **Heart rate vs power:** purple dots follow the ghost and white dots follow you. Each dot pairs heart rate with the selected power average, and older dots fade. Your dots appear when both sensor readings are available. Open **Panels** to enable the plot on a phone.
- **Power & Heart Rate:** enable this time plot in **Panels**. The ghost uses light purple for watts and darker purple for heart rate. Your lines use light grey for watts and darker grey for heart rate.
- After 4 s of riding, the top bar and the panel handles hide; move the mouse to bring them back. ☰ → **Full screen** fills the whole display.

**Junctions.** Where another clip runs along the same road as the one you're riding, the app looks ahead for where the two routes split. About 350 m before the split, it offers the choice: **1** stays on your clip, **2**, **3**… take the other clip (keys or click). Taking it switches to the other video at the same spot on the road, so the picture doesn't jump. At the end of a clip, if another clip carries on along the same road, the app continues on it automatically. So record the turns you want as separate rides (videos) that share the road before the junction.

## One ride video (automatic)

`Make Ride Video.command` (in `dev/garmin`) turns a watch ride and the GoPro recordings made during it into **one file** with everything inside: `RideVideo_YYMMDD_HHMM.mp4`. In the app, tap **Open ride video**, choose that one MP4, and ride. No pairing, no sync.

1. Put in one folder: the watch ride's `.fit`, the GoPro **originals** as they come off the card (`GS01xxxx.360`, `GS02xxxx.360` … for the MAX; `GX01xxxx.MP4` … for a HERO), and for `.360` files the **full-length** 360° exports from GoPro Player (any names; they're matched to the originals by length, so don't trim them).
2. Double-click `Make Ride Video.command` and choose the folder.
3. It reads the **GPS time** (UTC) from each original's telemetry and fine-tunes it by laying the camera's GPS track over the watch's. That's exact even when the camera clock is off. Without a GPS fix (or on a HERO12, which has no GPS), it uses the camera clock; check that ride once with **Sync**. It then joins chapters and separate recordings into one video without re-encoding, and embeds the ride. Where the camera was off, the app shows the map and says so.

Joining several pieces needs **ffmpeg** once: `brew install ffmpeg`. A single piece works without it. The file is as big as the videos together; files over 4 GB don't fit on FAT32 USB sticks.

## HR response panel

Each clear power step (≥ 40 W, held for a minute) gets a fit of the next 2 minutes of heart rate to a first-order response with a dead time: delay, then time constant τ. This is the simple form of the delay and response times in de Leeuw et al. 2025 (see the project's LITERATURE.md). Power drops also give the 60-s HR recovery. The panel shows medians of the fits with R² ≥ 0.8.

## Heart-rate lag over many rides

`node hr-lag/hr-lag.mjs` looks at the same places on a road you ride often, across all rides in `~/Rides`, and reports how fast the heart rate follows the power there (delay + time constant) and how noisy that number is. See [`hr-lag/README.md`](hr-lag/README.md). Test: `node tests/check_hrlag.mjs`.

## Hosting and riding outside

The live copy is at **https://ueaxel.github.io/ride-display/**, published from the public repo `ueaxel/ride-display`, which holds a copy of this folder. Web Bluetooth and GPS only work on an `https://` page in Chrome (Android, Mac, Windows; not iPhone).

On the Pixel, at home on Wi-Fi: open the address in Chrome, then ⋮ → **Add to Home screen**, then load the reference (this also downloads the streets). After that, the app, the reference and the streets are stored on the phone, and the ride works with no internet. GPS and Bluetooth don't need a network. Keep the page in front with the screen on: the page asks Chrome to keep the screen on, but if you switch apps or lock the phone, Chrome pauses the page.

## Tests

```
python3 Display/tests/check_reference.py   # JS profile/power vs the Python tools
node Display/tests/check_parsers.mjs        # Bluetooth packets, step fits
node Display/tests/check_roadmodel.mjs      # route lock and slope on route lines built from your rides
node Display/tests/check_autoconnect.mjs    # remembered sensors connect when they power up
node Display/tests/check_autoconnect.mjs    # remembered sensors connect when they power up
node Display/tests/check_routeslope.mjs     # slope from a reference ride, position by wheel sensor and rough GPS
node Display/tests/check_antpower.mjs       # power to the watch through an ANT stick, against a simulated stick
node Display/tests/check_power.mjs          # live outdoor power: steady state, speed noise, coasting is zero, golden values; add a saved ride CSV to replay it
node Display/tests/check_dfa.mjs            # DFA alpha1, ECG frames, R-peaks, FIT HRV messages
node Display/tests/check_straps.mjs         # two straps: beat pairing, clock shift, interval differences; watch heart rate against a strap
node Display/tests/check_ridelib.mjs        # Ride Compare: .fit summary, yymmdd_hhmm, rides in the map window, click hits
node Display/tests/check_ridedata.mjs       # Ride Compare: samples, matching onto the base road, smoothing, time vs base, stretches, R-R / alpha1 / RMSSD from a .fit
python3 Display/tests/make_video_fixtures.py /tmp/vfix && node Display/tests/check_clips.mjs /tmp/vfix   # video pairing, timing, junctions
node Display/tests/check_ridevideo.mjs RideVideo_….mp4   # a file from make_ride_video.py: embedded ride, pieces, gaps
```

## Riding without a reference (phone)

- Choose **No reference (free ride)** in the reference list (or load none): the phone screen is a **free ride**: big speed, distance and time, average speed, and a map around you that turns with your direction and shows your track so far.
- **☰ → Download map around me** (5 or 10 km) stores OpenStreetMap streets on the phone in squares of about 2 × 2 km, so the map works without internet. On rides with internet, missing squares load by themselves.
- **☰ → My rides**: every ride (outdoor or indoor) is kept on the device, saved every 30 s and when you stop, so it survives a reload. Each one has **Save FIT** (Garmin Connect / Strava), **Use as reference** (race it next time) and **Delete**. The newest 30 are kept.

## Power, work gap, stops, turn-backs (phone)

- **Power to the watch**: with a USB ANT stick on the phone (through a USB-C adapter), **☰ → Send power to watch** broadcasts the estimate as an ANT+ power meter, ID 4711; on the watch add it under Sensors & Accessories → Add New → Power. It sends the handlebar screen's estimate while a ride runs, 0 W when stopped. The watch records it as real power. Keep the app in front with the screen on: if the page stalls, the stick repeats the last value.
- **Road model**: `node road-model/build.mjs OUT.json --around LAT,LON,KM ~/Rides` builds route lines with road heights from your own `.fit` rides; load it with **☰ → Load road model**. With it loaded, a probability filter (`js/pathfilter.js`) keeps several hundred possible places and directions on those roads, moves each by the wheel sensor, weighs them by the GPS, and takes the slope from what is still believable. Turning round is only likely when you are slow. Off every line in the file no power is shown (the watch gets 0 W), and with a cadence sensor, not pedaling is 0 W. The file shows where you ride: it stays on your devices, never in this repository. A false dip or bump in the heights (steeper than 22 %, where one road passes over another) is drawn straight when the file is loaded.
- **Changing the reference by itself**: `node road-model/refs.mjs MODEL.json OUT.json ~/Rides` adds your past rides (the newest of each route) to a road-model file. With that file loaded, when you leave the reference route for 150 m the handlebar screen looks for one of them that came along the same road in the same direction, preferring one that ends where you were heading, and races it instead; the time gap carries over. **New ride** goes back to the reference you chose. Test: `node tests/check_autoref.mjs`.
- **Streets you have not ridden**: `node road-model/streets.mjs MODEL.json OUT.json CACHE_DIR` adds the streets and paths within 1 km of your rides (OpenStreetMap) with heights from the US elevation model (USGS 3DEP, so US only), so road and slope are still known when you leave your own routes. Your own rides' lines are used where you have them.
- **Sensor auto-connect**: a Bluetooth sensor you connected once is connected again by itself when it powers up (dim yellow dot while waiting). In Chrome this needs two settings in `chrome://flags` set to Enabled: *Experimental Web Platform features* and *Use the new permissions backend for Web Bluetooth*. Tapping a connected sensor disconnects it and forgets it.
- **Power 3 s**: estimated from how the bike moves (speed, change of speed, slope only from your road model, see below; without it no power is shown) with the weights in **☰ → Settings** (rider, bike, CdA, Crr). Wind is unknown: headwind reads low, tailwind high. The saved ride CSV now has `power_est_w` (the 3 s estimate, only when there is no power meter), `altitude_m`, `grade_used_pct` and `grade_source` (`map`), so a ride's power can be audited and replayed: `node tests/check_power.mjs ride.csv`. Test: `node tests/check_power.mjs`.
- **Work line** under the gap: `work` = the energy (kJ) the ghost spent riding from you to where it is (+ = you're ahead). Unlike metres it doesn't shrink when the ghost slows on a climb. `used` = how much more energy you've used than the original to get to this point.
- **Stops**: stops in the reference are smoothed out (the ghost keeps riding instead of braking for its old red lights). When you stop, the gap goes back to what it was before you slowed down once you're up to speed again. Both can be turned off in Settings.
- **Turn-backs**: a stretch of the reference ridden back and forth is shown in the reference dialog on a small map, with **Cut it out** / **Keep it**.
- **Reset gap without touching the screen**: Enter, space, Page Up/Down or arrow keys (Bluetooth remote or keyboard), headset buttons, and the volume keys if Chrome passes them on. Cheap round **handlebar media buttons** (play/pause, next track) work too: while you ride, the handlebar screen plays a silent sound so Android sends those buttons to the page instead of your music app (turn off in Settings if you want your music to keep playing). **Settings → Button test** shows what arrives.
- A ride carries on after the page reloads (within 3 h): same ride, same gap, same trail; GPS restarts by itself, the HR strap needs one tap. On the reference map your own path is drawn too (shows detours).

## Cadence sensor

**Cadence** (phone: **Cad**) connects a Bluetooth cadence sensor (Cycling Speed and Cadence, e.g. CYCPLUS). Its cadence is shown on the phone, saved in the ride and the .fit, and on the tablet it takes the place of the trainer's cadence. Dual ANT+/Bluetooth sensors work with the watch and the phone at the same time: pair the watch over **ANT+**, the phone uses Bluetooth.

## Wheel speed sensor

On the handlebar screen, **Wheel** connects a Bluetooth speed sensor on a hub (Cycling Speed and Cadence in speed mode, e.g. a second CYCPLUS switched to speed: blue light). While it is sending, speed and the distance ridden come from the wheel instead of GPS, and so does the speed in the power estimate; GPS still says where you are on the route, and slope still comes from the route or GPS altitude. If it goes silent for 3 s the app falls back to GPS. Set **Wheel, mm** in ☰ → Settings (default 2105, about 700×25C): roll 3 turns with your weight on the bike, measure, divide by 3. Indoors it is not used. It can be connected together with the cadence sensor; pair the watch over ANT+. Test: `node tests/check_parsers.mjs`.

## Pulse oximeter (SpO2)

**SpO2** (phone: **O2**) connects a Bluetooth fingertip pulse oximeter of the PC-60F family (made by Shenzhen Creative and sold as Contec, Wellue, Vibeat S6W and others; it shows up as e.g. `S5W-VU 5094`). It uses the Nordic UART service; the app reads SpO2, pulse rate and perfusion index (about once a second) and the pleth waveform. Put your finger in first: the oximeter switches its Bluetooth off a few seconds after the finger comes out, and the app reconnects when it comes back on.

The SpO2 tile (tablet) or the SpO2 number in the bottom line (phone) opens the **oximeter screen**: the device's own display, large (SpO2 in yellow, pulse in cyan, pulse bar, heartbeat, waveform). **Raw data** there shows the last packets in hex, to compare with the device. SpO2 and the oximeter's pulse are saved in the CSV (`spo2`, `ox_pulse`; not in the .fit, which has no SpO2 field Garmin Connect shows). Demo data fakes an oximeter too. Readings while pedaling hard or gripping the bars are often too low; for a real number, hold still for 30–60 s.

## Raw recording (full resolution, moving or not)

**● Record raw data** (☰ menu or the oximeter screen) records every sensor value the moment it arrives, independent of Start and of moving: the oximeter's pleth waveform (about 50 samples/s, 0–127, with beat markers), every SpO2/pulse/PI reading, every heart beat from the strap with its RR interval, trainer power/cadence/speed, cadence-sensor packets and GPS fixes. A red **● REC** shows while it runs. It is kept on the device (saved every 10 s, carries on after a reload unless nothing arrived for 30 minutes); **Save raw CSV** ends the recording and downloads it, one row per moment (`t_s, clock, pleth, beat, spo2, ox_pulse, pi, hr, rr_s, power, cadence, speed_kmh, lat, lon, gps_acc_m, alt_m`; empty = no value at that moment). A new raw recording replaces the previous one. The normal ride recording stays one row per *moving* second.

## Dark screen

**☾** (phone, next to Reset gap) or ☰ → **Dark screen** turns the page black while it stays awake, so GPS, Bluetooth and recording carry on (a page in a browser stops getting GPS, and is soon paused, when the phone's screen is really turned off). On an OLED phone such as the Pixel 3a black pixels are off, so it uses little battery. Double-tap to light it up again; remote buttons keep working.

## GoPro MAX .360 straight into a ride video

`Make Ride Video.command` now converts the GoPro MAX's own `.360` files itself (no GoPro Player export needed): put the watch `.fit` and all `.360` chapters of the ride in one folder and run it. Each chapter's two lens tracks become one 360° (equirectangular) video (ffmpeg; on a Mac with the hardware HEVC encoder, about as long as the ride), the chapters are joined, and the camera's gravity sensor is stored with the ride, so the video screen keeps the horizon level by itself (the Level sliders still fine-tune). Full-length GoPro Player exports in the folder are still used when present.

## Brake, and the trainer stops with the ride

- **Brake** (trainer and video screens; or Page Up / ← on a remote or keyboard): the virtual bike brakes hard (about 3 m/s²) and the trainer gets a light uphill instead of the descent, so a trainer with a motor stops pushing. It lets go by itself once you've stopped and pedal again, or tap it again.
- When you stop pedaling, the trainer never gets a descent (flat instead). On **Stop**, at the finish, on **New ride** or when the page closes, the trainer is set flat and sent the FTMS Stop command.
- Bluetooth remotes: Page Down / → / Enter reset the gap; Page Up / ← brake. A presenter clicker (Bluetooth, not a USB dongle on the phone) has exactly these two buttons. Settings → Button test shows what arrives.

## Team rides

**☰ → Team rides** adds more rides of the same route (.fit or .zip, several at once) to the current reference. Each one races along as a coloured dot on the map and the elevation profile, on all screens; the numbers (gap, power, work) stay those of the reference ghost. A team ride starts where it passes the reference's start, is laid onto the reference route (detours hold its position), uses the same clock as the ghost (Reset gap moves them all), and gets its stops smoothed out like the reference. Rides of another route are refused.

## Fast forward

On the video screen, drag or tap the **Elevation & Power** profile to jump to that part of the ride. You can also focus the profile and use the arrow keys or Home and End. With **me too** checked, the video, your rider, and the ghost move together. Clear the box to move only the ghost and team during your ride. Beside the **Elevation & Power** heading, **−15 s** and **+15 s** move the video and both riders together. The trainer screen uses the slider under its elevation profile.

## Play the original ride

**▶** between the skip buttons in **Elevation & Power**, or beside the trainer screen slider, plays the original ride from the ghost's position. The video, map, elevation marker, and original rider's numbers follow the replay. Playback uses moving time and leaves the trainer idle. **⏸** pauses. **Start** begins your own ride from that spot.

## Ride library (Mac) and phone-size rides

- **Clips → Ride library**: choose the folder that holds your rides once (e.g. *garmin*); every `RideVideo_….mp4` in it and its subfolders is listed, one per ride, named after its folder, with date, distance, climbing and riding time. **Ride this** opens it (full-resolution 360°, look around as before). Tick **validated** on rides you've checked: they're listed first. Chrome asks once per visit to read the folder again (**Open library**).
- **Phone-size copy**: `Make Phone Version.command` (or `make_ride_video.py --phone RideVideo_….mp4`) makes `RideVideo_…_phone.mp4`: 2560 × 1280 H.264, about 2.7 GB per hour, same ride inside. Copy it onto the phone (iPhone: AirDrop → Save to Files), open the video screen (`#video`) in Safari, **Clips** → pick it, **▶** to play the ride. Turn the phone sideways. iPhones have no Web Bluetooth, so the sensor and trainer buttons are hidden there; Play, the map, the numbers and looking around (drag) work.

"""Camera-only route telemetry, GPS quality, stops, and browser/FIT integration."""
import base64
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'ride-video-maker'))
import make_ride_video as maker
import camera_route
import ride_video_app as app


def tag(key, typ, size, repeat, data):
    return key.encode() + typ.encode() + struct.pack('>BH', size, repeat) + data + b'\0' * (-len(data) % 4)


def gps5(i, fix=3, dop=150):
    # 25 m/s on a straight 2% climb, then a five-second stop.
    travel = i if i <= 40 else i - min(5, i - 40)
    payload = tag('SCAL', 'l', 4, 5, struct.pack('>5i', 10**7, 10**7, 1000, 1000, 1000))
    payload += tag('GPSF', 'L', 4, 1, struct.pack('>I', fix))
    payload += tag('GPSP', 'S', 2, 1, struct.pack('>H', dop))
    lat, lon = 37.8 + travel * 25 / 111195, -122.3
    speed = 0 if 40 <= i < 45 else 25
    payload += tag('GPS5', 'l', 20, 1, struct.pack('>5i', round(lat * 10**7), round(lon * 10**7),
                                                 round((10 + travel * 0.5) * 1000), speed * 1000, speed * 1000))
    return tag('STRM', '\0', 1, len(payload), payload)


def piece(fix=3, dop=150):
    return {'orig': Path('GS016074.360'), 'offset': 1782312000,
            'info': {'duration': 120, 'gpmd': [(i, 1, gps5(i, fix, dop)) for i in range(121)]},
            'vinfo': {'duration': 120, 'width': 640, 'height': 320}, 'key': ('6074', 1)}


class CameraRoute(unittest.TestCase):
    def test_gps5_retains_altitude_speed_and_precision(self):
        g = maker.gpmf(gps5(20))
        self.assertAlmostEqual(g['GPS5Full'][0][2], 20)
        self.assertEqual(g['GPS5Full'][0][3], 25)
        self.assertEqual(g['GPSP'], 1.5)
        self.assertEqual(len(g['GPS5'][0]), 2)  # old sync API stays compatible

    def test_gps9_and_stream_scales(self):
        scales = [10**7, 10**7, 1000, 1000, 1000, 1, 1000, 100, 1]
        gps = tag('SCAL', 'l', 4, 9, struct.pack('>9i', *scales))
        row = struct.pack('>5iiIHH', 378000000, -1223000000, 20000, 25000, 25000, 9670, 12345000, 150, 3)
        gps += tag('GPS9', '?', 32, 1, row)
        grav = tag('SCAL', 'l', 4, 1, struct.pack('>i', 32767))
        grav += tag('GRAV', 's', 6, 1, struct.pack('>3h', 0, 32767, 0))
        payload = tag('STRM', '\0', 1, len(gps), gps) + tag('STRM', '\0', 1, len(grav), grav)
        g = maker.gpmf(payload)
        self.assertEqual(g['GPS9Full'][0], (37.8, -122.3, 20, 25, 1.5, 3))
        self.assertEqual(g['GRAV'][0], (0, 1, 0))
        off, positions = maker.camera_track({'gpmd': [(0, 1, payload)]})
        self.assertEqual(off, 946684800 + 9670 * 86400 + 12345)
        self.assertEqual(positions, [(0, 37.8, -122.3)])

    def test_bad_fixes_and_moving_gaps_are_refused(self):
        for pc in (piece(fix=2), piece(dop=900)):
            with self.assertRaisesRegex(ValueError, '3D GPS'):
                camera_route.make_camera_ride(Path('/tmp'), [pc])
        pc = piece()
        pc['info']['gpmd'] = [r for r in pc['info']['gpmd'] if not 10 <= r[0] <= 30]
        with self.assertRaisesRegex(ValueError, 'missing for'):
            camera_route.make_camera_ride(Path('/tmp'), [pc])

    def test_startup_jump_and_brief_low_precision_elevation(self):
        pc = piece()
        bad = gps5(0).replace(struct.pack('>i', 378000000), struct.pack('>i', 378100000))
        pc['info']['gpmd'][0] = (0, 1, bad)
        for i in range(10, 15):
            pc['info']['gpmd'][i] = (i, 1, gps5(i, dop=620))
        ride, _ = camera_route.make_camera_ride(Path('/tmp'), [pc])
        self.assertEqual(ride['start'], pc['offset'] + 1)
        self.assertEqual(ride['gps']['elevationInterpolated'], 5)
        self.assertLess(ride['distance'], 2900)

    def test_route_browser_playback_and_trainer_fit(self):
        with tempfile.TemporaryDirectory() as scratch:
            folder = Path(scratch)
            ride, used = camera_route.make_camera_ride(folder, [piece()])
            self.assertAlmostEqual(ride['distance'], 2875, delta=2)
            self.assertEqual(ride['vehicle'], 'motorcycle')
            self.assertEqual(maker.estimate_power.crc16(ride['data']), 0)
            fit = folder / 'reference.fit'
            fit.write_bytes(ride['data'])
            decoded = maker.read_fit(fit)
            self.assertEqual(decoded['start'], ride['start'])
            self.assertEqual(decoded['end'], ride['end'])
            used[0].update(video=folder / 'sample.mp4', method='camera GPS route')
            _, meta = maker.build(folder, ride, used, dry_run=True)
            self.assertEqual(meta['vehicle'], 'motorcycle')
            self.assertEqual(base64.b64decode(meta['fit']), ride['data'])
            (folder / 'meta.json').write_text(json.dumps(meta))
            subprocess.run(['node', str(ROOT / 'tests/check_motorcycle.mjs'), str(folder / 'meta.json')], check=True)

    def test_app_passes_explicit_motorcycle_mode(self):
        with tempfile.TemporaryDirectory() as scratch, patch.object(app, 'run_tool') as run:
            folder = Path(scratch)
            def output(args):
                (folder / 'RideVideo_sample.mp4').write_bytes(b'sample')
            run.side_effect = output
            app.work(str(folder), 'watch.fit', ['full'], None, camera_route=True)
            self.assertIsNone(app.job['error'])
            run.assert_called_once_with([str(folder), '--camera-route'])


if __name__ == '__main__':
    unittest.main()

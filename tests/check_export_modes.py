#!/usr/bin/env python3
"""Keep share export and the current phone/stream exports available together."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'ride-video-maker'))
import make_ride_video as maker
import share_ride


class ExportModes(unittest.TestCase):
    def test_phone_and_stream_dispatch(self):
        for mode, stream in [('--phone', False), ('--stream', True)]:
            with self.subTest(mode=mode), patch.object(sys, 'argv', ['maker', mode, '--good', 'ride.mp4']), \
                    patch.object(maker, 'make_phone') as export:
                maker.main()
                export.assert_called_once_with('ride.mp4', stream=stream, quality='good')

    def test_share_dispatch_keeps_export_options_out_of_file_list(self):
        args = ['maker', '--share', 'ride.mp4', '--width', '1920', '--excerpt', '1:00-2:00',
                '--piece', '1/2', 'pieces', '--no-light-check']
        with patch.object(sys, 'argv', args), patch.object(maker, 'ffmpeg_bin', return_value='ffmpeg'), \
                patch.object(share_ride, 'make_share') as export:
            maker.main()
            export.assert_called_once_with('ride.mp4', 'ffmpeg', maker.read_ride_meta,
                                          maker.mp4_info, maker.RIDE_UUID, width=1920,
                                          part=(1, 2, 'pieces'), hide_lights=False,
                                          signals_file=None, scan_all=False, excerpt=(60.0, 120.0))

    def test_share_without_input_reports_usage(self):
        with patch.object(sys, 'argv', ['maker', '--share']), self.assertRaisesRegex(SystemExit, 'usage:'):
            maker.main()


if __name__ == '__main__':
    unittest.main()

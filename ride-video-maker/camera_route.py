"""Build a reference route from original GoPro GPS, without inventing rider power.

The embedded FIT is a route carrier for Ride Display, not a completed cycling
workout. The player's separately recorded FIT contains the trainer rider's data.
"""
import math
import bisect
from pathlib import Path
import statistics
import struct

import estimate_power

FIT_EPOCH = 631065600


def samples(info):
    """Yield time in video, lat, lon, altitude, speed, DOP and fix dimension."""
    from make_ride_video import gpmf
    for start, duration, payload in info.get('gpmd') or []:
        g = gpmf(payload)
        rows = g.get('GPS9Full')
        if rows:
            for i, row in enumerate(rows):
                yield (start + duration * i / len(rows), *row)
        else:
            rows = g.get('GPS5Full') or []
            for i, row in enumerate(rows):
                lat, lon, alt, speed, _ = row
                yield (start + duration * i / len(rows), lat, lon, alt, speed,
                       g.get('GPSP'), g.get('GPSF', 0))


def metres(a, b):
    lat1, lat2 = math.radians(a['lat']), math.radians(b['lat'])
    dlat, dlon = lat2 - lat1, math.radians(b['lon'] - a['lon'])
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 12742000 * math.asin(min(1, math.sqrt(h)))


def route_fit(records):
    """Minimal, CRC-correct FIT, using enhanced speed/altitude for motor rides."""
    fields = [(253, 4, 0x86), (0, 4, 0x85), (1, 4, 0x85),
              (78, 4, 0x86), (5, 4, 0x86), (73, 4, 0x86)]
    body = bytearray(bytes([0x40, 0, 0]) + struct.pack('<HB', 20, len(fields))
                     + b''.join(bytes(f) for f in fields))
    # Timer events preserve moving time while elapsed time stays tied to video.
    body += bytes([0x41, 0, 0]) + struct.pack('<HB', 21, 3) + bytes([253, 4, 0x86, 0, 1, 0, 1, 1, 0])
    stopped = False
    for i, r in enumerate(records):
        ts = r['ts'] - FIT_EPOCH
        paused = r['speed'] < 0.7
        if i == 0 or paused != stopped:
            body += struct.pack('<BIBB', 1, ts, 0, 4 if paused else 0)
        stopped = paused
        body += struct.pack('<BIiiIII', 0, ts, round(r['lat'] * 2**31 / 180),
                            round(r['lon'] * 2**31 / 180), round((r['alt'] + 500) * 5),
                            round(r['dist'] * 100), round(r['speed'] * 1000))
    header = struct.pack('<BBHI4s', 12, 0x20, 2100, len(body), b'.FIT')
    data = header + body
    return data + struct.pack('<H', estimate_power.crc16(data))


def make_camera_ride(folder, pieces):
    """Read usable 3D fixes; reject unknown roads instead of inventing their slope."""
    from make_ride_video import say
    buckets, rejected = {}, 0
    timed = [p for p in pieces if p['offset'] is not None]
    if not timed:
        raise ValueError('No GPS time in the camera originals. A separate GPS/FIT track is needed.')
    for pc in timed:
        for t, lat, lon, alt, speed, dop, fix in samples(pc['info']):
            if (fix < 3 or (dop is not None and dop > 8) or
                    not all(math.isfinite(v) for v in (t, lat, lon, alt, speed)) or
                    not (-90 <= lat <= 90 and -180 <= lon <= 180 and -499 <= alt <= 10000 and 0 <= speed < 150)):
                rejected += 1
                continue
            utc = pc['offset'] + t
            ts = round(utc)
            r = {'ts': ts, 'lat': lat, 'lon': lon, 'alt': alt, 'speed': speed,
                 'goodAlt': dop is None or dop <= 5, 'error': abs(utc - ts)}
            if ts not in buckets or r['error'] < buckets[ts]['error']:
                buckets[ts] = r
    records = sorted(buckets.values(), key=lambda r: r['ts'])
    if len(records) < 3:
        raise ValueError('Too few usable 3D GPS fixes for a slope route. Enable GPS or supply a GPS/FIT track.')
    # A receiver can announce a 3D fix one second before its position converges.
    # Find three mutually consistent starting fixes instead of trusting the first.
    def consistent(a, b):
        dt = b['ts'] - a['ts']
        hop = metres(a, b)
        expected = (a['speed'] + b['speed']) / 2 * dt
        return dt <= 5 and hop <= max(35, expected * 2 + 15) and abs(a['alt'] - b['alt']) <= max(20, hop * 0.3)
    first = next((i for i in range(len(records) - 2)
                  if consistent(records[i], records[i + 1]) and consistent(records[i + 1], records[i + 2])), None)
    if first is None:
        raise ValueError('Camera GPS never settles to a consistent 3D route.')
    if first:
        say(f'  Skipped {first} unstable startup GPS fixes.')
        rejected += first
        records = records[first:]
    # A brief GPS spike must not add hundreds of metres or a resistance spike.
    clean = [records[0]]
    for r in records[1:]:
        prev = clean[-1]
        dt = r['ts'] - prev['ts']
        hop = metres(prev, r)
        expected = (prev['speed'] + r['speed']) / 2 * dt
        if dt <= 5 and hop > max(35, expected * 2 + 15):
            rejected += 1
            continue
        if dt > 5 and (hop > 30 or max(prev['speed'], r['speed']) >= 0.7):
            raise ValueError(f'Camera GPS is missing for {dt} seconds on a moving stretch. '
                             'Use a separate GPS/FIT track, or choose a continuously recorded stretch.')
        clean.append(r)
    if len(clean) < 3:
        raise ValueError('Too few consistent GPS positions to build a route.')
    distance = 0.0
    for i, r in enumerate(clean):
        if i:
            prev = clean[i - 1]
            hop = metres(prev, r)
            if max(prev['speed'], r['speed']) >= 0.7:
                distance += hop
            else:
                # Hold position through a stop; GPS wander is not a ridden road.
                r['lat'], r['lon'] = prev['lat'], prev['lon']
        r['dist'] = distance
    if distance < 25:
        raise ValueError('The camera GPS does not contain at least 25 metres of usable road.')
    # Median over nearby road positions rejects isolated altitude spikes.
    # The player then uses its existing distance-based elevation smoothing.
    # At DOP 5..8 retain the plausible road position but interpolate elevation
    # only across a short dip, bounded by good fixes on both sides.
    anchors = [r for r in clean if r['goodAlt']]
    times = [r['ts'] for r in anchors]
    for r in clean:
        if r['goodAlt']:
            continue
        k = bisect.bisect_left(times, r['ts'])
        if k == 0 or k == len(times) or times[k] - times[k - 1] > 10:
            raise ValueError('Camera elevation quality is poor for too long. Use a separate GPS/FIT track.')
        a, b = anchors[k - 1], anchors[k]
        r['alt'] = a['alt'] + (b['alt'] - a['alt']) * (r['ts'] - a['ts']) / (b['ts'] - a['ts'])
    alts = [r['alt'] for r in clean]
    for i, r in enumerate(clean):
        nearby = [alts[j] for j in range(max(0, i - 2), min(len(clean), i + 3))
                  if abs(clean[j]['dist'] - r['dist']) <= 50.1]
        r['alt'] = statistics.median(nearby)
    start, end = clean[0]['ts'], clean[-1]['ts']
    used = []
    for pc in sorted(timed, key=lambda p: p['offset']):
        if pc['offset'] < end and pc['offset'] + pc['info']['duration'] > start:
            pc['method'] = 'camera GPS route'
            used.append(pc)
        else:
            say(f'  {pc["orig"].name}: outside the usable GPS route; skipped')
    if not used:
        raise ValueError('No video overlaps the usable camera GPS route.')
    if rejected:
        say(f'  Ignored {rejected} unusable camera GPS samples.')
    return {'path': Path(folder) / 'GoPro_motorcycle_route.fit', 'data': route_fit(clean),
            'start': start, 'end': end, 'tz': None, 'vehicle': 'motorcycle', 'distance': distance,
            'recs': [(r['ts'], r['lat'], r['lon']) for r in clean],
            'gps': {'records': len(clean), 'rejected': rejected,
                    'elevationInterpolated': sum(not r['goodAlt'] for r in clean),
                    'elevation': 'camera GPS, smoothed'}}, used

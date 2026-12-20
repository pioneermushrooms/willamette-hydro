#!/usr/bin/env python3
"""
Rain as forecast at the time ("as issued"), for honest backtests: the NOAA GEFS control run of each day's 00Z cycle,
6-hourly basin precipitation out to 240 h, at the 13 project basins (js/weather.js BASINS: the mean of each basin's
points, the same points the live rain outlook uses). Runs in GitHub Actions (.github/workflows/fcst-history.yml);
only reduced series are kept, never the GRIB files.

  python3 scripts/fcst-history-rain.py --year 2016 [--from 2016-01-01 --to 2016-12-31] [--out data/forecast-archive/history]

Sources by date (public NOAA buckets on AWS, no key):
  .. 2019-12-31          GEFSv12 reforecast, c00, apcp_sfc_<YYYYMMDD>00_c00.grib2 (all leads, 0.25 deg)
  2020-01-01 2020-09-22  GEFS v11 operational, pgrb2a 1 deg, gec00.t00z.pgrb2afNNN (+ .idx: APCP message only)
  2020-09-23 ..          GEFS v12 operational, pgrb2sp25 0.25 deg, gec00.t00z.pgrb2s.0p25.fNNN (+ .idx)
Output: <out>/rain-<YYYY>.json.gz
  { src, model: { "<YYYY-MM-DD>": source }, codes: [13], pts: { CODE: [[lat, lon]...] }, dt_h: 6, leads_h: [6..240],
    issues: { "<YYYY-MM-DD>": { CODE: [inches per 6 h x 40] } } }   issue = that day 00Z; value k covers (6k, 6k+6] h
Resumable: days already in the file are skipped.
"""
import argparse, datetime as dt, gzip, json, os, re, sys, tempfile, time, urllib.request

import pygrib

CODES = ['HCR', 'LOP', 'DEX', 'FAL', 'GPR', 'CGR', 'BLU', 'FRN', 'COT', 'DOR', 'DET', 'BCL', 'FOS']
PTS = {  # js/weather.js BASINS[code].pts (lat, lon)
    'HCR': [[43.71, -122.42], [43.55, -122.28]], 'LOP': [[43.8, -122.55], [43.62, -122.3]], 'DEX': [[43.8, -122.55], [43.62, -122.3]],
    'FAL': [[43.95, -122.75], [43.93, -122.58]], 'GPR': [[44.45, -122.55], [44.42, -122.35]], 'CGR': [[44.13, -122.24], [43.98, -122.17]],
    'BLU': [[44.17, -122.33], [44.23, -122.24]], 'FRN': [[44.12, -123.3], [44.0, -123.38]], 'COT': [[43.72, -123.05], [43.62, -122.98]],
    'DOR': [[43.78, -122.96], [43.7, -122.75]], 'DET': [[44.72, -122.22], [44.66, -121.95]], 'BCL': [[44.75, -122.28], [44.72, -122.22]],
    'FOS': [[44.41, -122.62], [44.38, -122.4]]}
LEADS = list(range(6, 241, 6))
REFC = 'https://noaa-gefs-retrospective.s3.amazonaws.com/GEFSv12/reforecast/{y}/{d}00/c00/Days:1-10/apcp_sfc_{d}00_c00.grib2'
V11 = 'https://noaa-gefs-pds.s3.amazonaws.com/gefs.{d}/00/pgrb2a/gec00.t00z.pgrb2af{h:02d}'
V11B = 'https://noaa-gefs-pds.s3.amazonaws.com/gefs.{d}/00/pgrb2a/gec00.t00z.pgrb2af{h:03d}'
V12 = 'https://noaa-gefs-pds.s3.amazonaws.com/gefs.{d}/00/atmos/pgrb2sp25/gec00.t00z.pgrb2s.0p25.f{h:03d}'
MM_TO_IN = 1 / 25.4


def get(url, rng=None, tries=4):
    for k in range(tries):
        try:
            req = urllib.request.Request(url, headers={'Range': 'bytes=%d-%s' % (rng[0], '' if rng[1] is None else rng[1])} if rng else {})
            with urllib.request.urlopen(req, timeout=120) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001
            if k == tries - 1 or (hasattr(e, 'code') and e.code == 404):
                raise
            time.sleep(5 * (k + 1))


_IDX = {}
def point_values(msg):
    """Basin means (inches) of one GRIB message: nearest grid point to each basin point."""
    key = (msg.Ni, msg.Nj, msg.latitudeOfFirstGridPointInDegrees, msg.longitudeOfFirstGridPointInDegrees)
    if key not in _IDX:
        lat0, lon0, di = msg.latitudeOfFirstGridPointInDegrees, msg.longitudeOfFirstGridPointInDegrees, msg.iDirectionIncrementInDegrees
        dj = msg.jDirectionIncrementInDegrees
        sgn = -1 if msg['jScansPositively'] == 0 else 1
        _IDX[key] = {c: [(int(round((lat - lat0) / (sgn * dj))), int(round(((lon % 360) - lon0) / di)) % msg.Ni) for lat, lon in PTS[c]] for c in CODES}
    v = msg.values
    out = {}
    for c in CODES:
        xs = [float(v[i, j]) for i, j in _IDX[key][c]]
        out[c] = max(0.0, sum(xs) / len(xs)) * MM_TO_IN
    return out


def apcp_window(msg):
    m = re.match(r'(\d+)-(\d+)$', str(msg.stepRange))
    return (int(m.group(1)), int(m.group(2))) if m else None


def from_file(path):
    """All 6-h APCP windows in a GRIB file -> { end_hour: { CODE: in } }."""
    res = {}
    for msg in pygrib.open(path):
        if msg.shortName not in ('tp', 'apcp') and 'Precipitation' not in msg.name:
            continue
        w = apcp_window(msg)
        if w and w[1] - w[0] == 6 and w[1] % 6 == 0:
            res[w[1]] = point_values(msg)
    return res


def idx_range(idx_text, h):
    """Byte range of the 6-h APCP message ending at h, from a wgrib2-style .idx."""
    lines = idx_text.splitlines()
    for n, ln in enumerate(lines):
        if ':APCP:' in ln and ('%d-%d hour acc' % (h - 6, h)) in ln:
            start = int(ln.split(':')[1])
            end = int(lines[n + 1].split(':')[1]) - 1 if n + 1 < len(lines) else None
            return start, end
    return None


def from_ops(day, tmpl, tmpl_alt=None):
    """One lead file per 6 h: the .idx, then only the APCP message (byte range). Leads fetched 8 at a time."""
    from concurrent.futures import ThreadPoolExecutor

    def lead(h):
        url = tmpl.format(d=day.strftime('%Y%m%d'), h=h)
        try:
            idx = get(url + '.idx').decode('ascii', 'replace')
        except Exception:  # noqa: BLE001
            if not tmpl_alt:
                raise
            url = tmpl_alt.format(d=day.strftime('%Y%m%d'), h=h)
            idx = get(url + '.idx').decode('ascii', 'replace')
        r = idx_range(idx, h)
        return get(url, r) if r else None

    with ThreadPoolExecutor(8) as ex:
        blobs = list(ex.map(lead, LEADS))
    res = {}
    for b in blobs:
        if not b:
            continue
        with tempfile.NamedTemporaryFile(suffix='.grib2', delete=False) as f:
            f.write(b)
            p = f.name
        try:
            res.update(from_file(p))
        finally:
            os.unlink(p)
    return res


def one_day(day):
    if day <= dt.date(2019, 12, 31):
        src = 'GEFSv12 reforecast c00'
        with tempfile.NamedTemporaryFile(suffix='.grib2', delete=False) as f:
            f.write(get(REFC.format(y=day.year, d=day.strftime('%Y%m%d'))))
            p = f.name
        try:
            res = from_file(p)
        finally:
            os.unlink(p)
    elif day < dt.date(2020, 9, 23):
        src = 'GEFS v11 operational c00 1deg'
        res = from_ops(day, V11, V11B)
    else:
        src = 'GEFS v12 operational c00 0.25deg'
        res = from_ops(day, V12)
    series = {c: [round(res[h][c], 3) if h in res else None for h in LEADS] for c in CODES}
    return src, series, sum(1 for h in LEADS if h in res)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--year', type=int, required=True)
    ap.add_argument('--from', dest='frm')
    ap.add_argument('--to')
    ap.add_argument('--out', default='data/forecast-archive/history')
    a = ap.parse_args()
    d0 = dt.date.fromisoformat(a.frm) if a.frm else dt.date(a.year, 1, 1)
    d1 = dt.date.fromisoformat(a.to) if a.to else min(dt.date(a.year, 12, 31), dt.date.today() - dt.timedelta(days=1))
    os.makedirs(a.out, exist_ok=True)
    fn = os.path.join(a.out, 'rain-%d.json.gz' % a.year)
    doc = json.load(gzip.open(fn, 'rt')) if os.path.exists(fn) else {
        'src': 'NOAA GEFS control run, 00Z, as issued (scripts/fcst-history-rain.py); basin mean of js/weather.js points; inches per 6 h',
        'model': {}, 'codes': CODES, 'pts': PTS, 'dt_h': 6, 'leads_h': LEADS, 'issues': {}}
    day, done, fail = d0, 0, 0
    while day <= d1:
        key = day.isoformat()
        if key not in doc['issues']:
            try:
                src, series, n = one_day(day)
                if n:
                    doc['issues'][key], doc['model'][key] = series, src
                    done += 1
                print(key, src, n, 'leads', flush=True)
            except Exception as e:  # noqa: BLE001
                fail += 1
                print(key, 'failed:', e, flush=True)
            if done and done % 20 == 0:
                json.dump(doc, gzip.open(fn, 'wt'), separators=(',', ':'))
        day += dt.timedelta(days=1)
    doc['issues'] = dict(sorted(doc['issues'].items()))
    doc['model'] = dict(sorted(doc['model'].items()))
    json.dump(doc, gzip.open(fn, 'wt'), separators=(',', ':'))
    print('rain-%d: %d issues (+%d, %d failed), %.0f KB' % (a.year, len(doc['issues']), done, fail, os.path.getsize(fn) / 1024))
    return 0 if fail < 30 else 1


if __name__ == '__main__':
    sys.exit(main())

#!/usr/bin/env python3
"""
NOAA National Water Model medium-range streamflow forecasts as issued (00Z cycle, deterministic member), 6-hourly to
240 h: NWM's reservoir INFLOW at 12 project lakes and streamflow at the 8 schedule control points. Runs in GitHub
Actions (.github/workflows/fcst-history.yml); only reduced series are kept, never the netCDF files.

  python3 scripts/fcst-history-nwm.py --year 2021 [--from 2021-01-01 --to 2021-12-31] [--out data/forecast-archive/history]

Source: GCS bucket national-water-model (public), from 2018-09-17:
  nwm.<YYYYMMDD>/medium_range_mem1/nwm.t00z.medium_range.{reservoir_1,channel_rt_1}.fNNN.conus.nc   (v2.1+, 2021-04 on)
  nwm.<YYYYMMDD>/medium_range/nwm.t00z.medium_range.{reservoir,channel_rt}.fNNN.conus.nc           (before)
Reservoir files (~0.1 MB) are read whole; channel files (14 MB) by HTTP range (the streamflow chunk, ~2 MB).
Lakes are NWM lake ids (NHD waterbodies) matched by position (Big Cliff has none: its inflow is Detroit's release;
Hills Creek's lake is absent before v2.1); points are NHDPlus COMIDs from NLDI (data/routing/distances.json).
Output: <out>/nwm-<YYYY>.json.gz
  { src, lakes: { CODE: id }, points: { USGS site: comid }, dt_h: 6, leads_h: [6..240], units: 'cfs', version: { date: 'v2.0'|'v2.1+' },
    issues: { "<YYYY-MM-DD>": { CODE: [inflow cfs x 40], "<USGS site>": [flow cfs x 40] } } }
Resumable: days already in the file are skipped.
"""
import argparse, datetime as dt, gzip, io, json, os, sys, time
from concurrent.futures import ThreadPoolExecutor

import fsspec
import h5py
import numpy as np

LAKES = {'HCR': 23756364, 'LOP': 23756172, 'DEX': 23756168, 'FAL': 23756162, 'COT': 23761342, 'DOR': 23761332,
         'CGR': 23777431, 'BLU': 23777375, 'FRN': 23769069, 'DET': 23783629, 'GPR': 23788951, 'FOS': 23788981}
POINTS = {'14152000': 23751778, '14157500': 23759228, '14162500': 23772909, '14166000': 23763337,
          '14174000': 23762845, '14191000': 23791093, '14189000': 23780423, '14183000': 23780481}
LEADS = list(range(6, 241, 6))
B = 'https://storage.googleapis.com/national-water-model/nwm.{d}/'
NEW = B + 'medium_range_mem1/nwm.t00z.medium_range.{kind}_1.f{h:03d}.conus.nc'
OLD = B + 'medium_range/nwm.t00z.medium_range.{kind}.f{h:03d}.conus.nc'
CFS = 35.3146667
FIRST = dt.date(2018, 9, 17)


def scaled(var, idx):
    raw = var[:]
    sf = float(np.ravel(var.attrs.get('scale_factor', [1]))[0])
    out = {}
    for k, i in idx.items():
        v = None if i is None else float(raw[i]) * sf * CFS
        out[k] = None if v is None or v < 0 or not np.isfinite(v) else round(v, 1)
    return out


def index_of(fid, wanted):
    pos = {int(x): n for n, x in enumerate(fid)} if len(fid) < 100000 else None
    if pos is not None:
        return {k: pos.get(v) for k, v in wanted.items()}
    return {k: (int(np.where(fid == v)[0][0]) if (fid == v).any() else None) for k, v in wanted.items()}


def lead(day, h, tmpl):
    d = day.strftime('%Y%m%d')
    for attempt in range(4):
        try:
            with fsspec.open(tmpl.format(d=d, kind='reservoir', h=h), 'rb') as fh:
                f = h5py.File(io.BytesIO(fh.read()), 'r')
                lakes = scaled(f['inflow'], index_of(f['feature_id'][:], LAKES))
            with fsspec.open(tmpl.format(d=d, kind='channel_rt', h=h), 'rb', block_size=2 ** 21) as fh:
                f = h5py.File(fh, 'r')
                pts = scaled(f['streamflow'], index_of(f['feature_id'][:], POINTS))
            return h, lakes, pts
        except FileNotFoundError:
            raise
        except Exception:  # noqa: BLE001
            if attempt == 3:
                raise
            time.sleep(5 * (attempt + 1))


def one_day(day):
    fs = fsspec.filesystem('https')
    tmpl, ver = (NEW, 'v2.1+') if fs.exists(NEW.format(d=day.strftime('%Y%m%d'), kind='reservoir', h=6)) else (OLD, 'v2.0')
    with ThreadPoolExecutor(16) as ex:
        res = list(ex.map(lambda h: lead(day, h, tmpl), LEADS))
    by = {h: (lk, pt) for h, lk, pt in res}
    out = {}
    for c in LAKES:
        out[c] = [by[h][0].get(c) if h in by else None for h in LEADS]
    for s in POINTS:
        out[s] = [by[h][1].get(s) if h in by else None for h in LEADS]
    return ver, out, len(by)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--year', type=int, required=True)
    ap.add_argument('--from', dest='frm')
    ap.add_argument('--to')
    ap.add_argument('--out', default='data/forecast-archive/history')
    a = ap.parse_args()
    d0 = max(FIRST, dt.date.fromisoformat(a.frm) if a.frm else dt.date(a.year, 1, 1))
    d1 = dt.date.fromisoformat(a.to) if a.to else min(dt.date(a.year, 12, 31), dt.date.today() - dt.timedelta(days=1))
    os.makedirs(a.out, exist_ok=True)
    fn = os.path.join(a.out, 'nwm-%d.json.gz' % a.year)
    doc = json.load(gzip.open(fn, 'rt')) if os.path.exists(fn) else {
        'src': 'NOAA National Water Model medium range, 00Z deterministic member, as issued (scripts/fcst-history-nwm.py); reservoir inflow and control-point streamflow, cfs',
        'lakes': LAKES, 'points': POINTS, 'dt_h': 6, 'leads_h': LEADS, 'units': 'cfs', 'version': {}, 'issues': {}}
    day, done, fail = d0, 0, 0
    while day <= d1:
        key = day.isoformat()
        if key not in doc['issues']:
            try:
                ver, series, n = one_day(day)
                doc['issues'][key], doc['version'][key] = series, ver
                done += 1
                print(key, ver, n, 'leads', flush=True)
            except Exception as e:  # noqa: BLE001
                fail += 1
                print(key, 'failed:', repr(e)[:200], flush=True)
            if done and done % 20 == 0:
                json.dump(doc, gzip.open(fn, 'wt'), separators=(',', ':'))
        day += dt.timedelta(days=1)
    doc['issues'] = dict(sorted(doc['issues'].items()))
    doc['version'] = dict(sorted(doc['version'].items()))
    json.dump(doc, gzip.open(fn, 'wt'), separators=(',', ':'))
    print('nwm-%d: %d issues (+%d, %d failed), %.0f KB' % (a.year, len(doc['issues']), done, fail, os.path.getsize(fn) / 1024))
    return 0 if fail < 30 else 1


if __name__ == '__main__':
    sys.exit(main())

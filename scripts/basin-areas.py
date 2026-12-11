#!/usr/bin/env python3
"""
Display partition of the reservoir drainages for the geographic basin map (js/app.js geoDraw):
data/geo/project-basins.json (total drainage above each dam, nested: HCR inside LOP = DEX, DET inside BCL, GPR inside FOS)
-> data/geo/basin-areas.json:
  areas:    [{ code, rings, label? }]  incremental areas (label [lon, lat] on the largest part: where its rain is written) (each dam's own drainage minus the dams above it), no overlaps;
  outlines: { code: [rings] } each dam's total drainage outline (for the selected basin).
Borders are a shared network: the boundary lines are split into arcs between junctions, each arc simplified and
smoothed once (Chaikin), and the faces rebuilt from those arcs, so neighbouring areas meet on exactly the same edge.
Coordinates [lon, lat], 3 decimals (~100 m). Needs shapely 2 (pip install shapely). Run: python3 scripts/basin-areas.py
"""
import json, os
from shapely.geometry import shape, Polygon, MultiPolygon, LineString, mapping
from shapely.ops import unary_union, linemerge, polygonize, polylabel
from shapely.validation import make_valid

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'data', 'geo', 'project-basins.json')
OUT = os.path.join(ROOT, 'data', 'geo', 'basin-areas.json')
TOL = 0.006        # degrees (~3 px on the home map)
CHAIKIN = 2        # smoothing passes
# Dams above each dam (their drainage is cut out of its area). DEX's drainage equals LOP's and BCL's is Detroit's
# plus a sliver: neither has an area of its own, only an outline.
ABOVE = {'LOP': ['HCR'], 'DEX': ['LOP'], 'BCL': ['DET'], 'FOS': ['GPR']}
ORDER = ['HCR', 'LOP', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN', 'DET', 'BCL', 'GPR', 'FOS']   # earlier wins where two overlap


def polys(g):
    g = make_valid(g)
    if isinstance(g, Polygon): return [g]
    if isinstance(g, MultiPolygon): return list(g.geoms)
    return [x for x in getattr(g, 'geoms', []) if isinstance(x, Polygon)]


def chaikin(coords, n):
    pts = list(coords)
    for _ in range(n):
        if len(pts) < 3: break
        out = [pts[0]]
        for a, b in zip(pts[:-1], pts[1:]):
            out.append((0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]))
            out.append((0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]))
        out.append(pts[-1])
        pts = out
    return pts


def ring(coords):
    out = []
    for x, y in coords:
        q = [round(x, 3), round(y, 3)]
        if not out or out[-1] != q: out.append(q)
    return out


def main():
    src = json.load(open(SRC))
    total = {f['properties']['code']: unary_union(polys(shape(f['geometry']))) for f in src['features']}
    # incremental areas, then overlaps removed in ORDER
    areas, taken = {}, None
    for c in ORDER:
        a = total[c]
        for up in ABOVE.get(c, []): a = a.difference(total[up])
        if taken is not None: a = a.difference(taken)
        a = unary_union([p for p in polys(a) if p.area > 1e-6])
        if a.is_empty: continue
        areas[c] = a
        taken = a if taken is None else taken.union(a)
    # the shared border network: arcs between junctions, each simplified and smoothed once
    lines = unary_union([a.boundary for a in areas.values()])
    arcs = linemerge(lines)
    arcs = list(arcs.geoms) if hasattr(arcs, 'geoms') else [arcs]
    sm = []
    for ln in arcs:
        s = ln.simplify(TOL, preserve_topology=True)
        cs = list(s.coords)
        if ln.is_ring and len(cs) < 4: cs = list(ln.coords)
        sm.append(LineString(chaikin(cs, CHAIKIN)))
    faces = list(polygonize(unary_union(sm)))
    out, outl = [], {}
    for c, a in areas.items():
        mine = [f for f in faces if a.contains(f.representative_point()) or a.buffer(0).intersection(f).area > 0.5 * f.area]
        g = make_valid(unary_union(mine))
        ps = polys(g)
        big = max(ps, key=lambda p: p.area) if ps else None
        for p in ps:
            o = {'code': c, 'rings': [ring(p.exterior.coords)] + [ring(r.coords) for r in p.interiors]}
            if p is big:
                lp = polylabel(p, tolerance=0.002)
                o['label'] = [round(lp.x, 3), round(lp.y, 3)]
            out.append(o)
        areas[c] = g
    # total outlines: the union of a dam's own area and those above it
    def tot(c):
        g = areas.get(c)
        for up in ABOVE.get(c, []):
            t = tot(up)
            g = t if g is None else g.union(t)
        return g
    for c in total:
        g = tot(c)
        if g is None or g.is_empty: continue
        outl[c] = [ring(p.exterior.coords) for p in polys(g)]
    json.dump({'src': 'Display partition of data/geo/project-basins.json (scripts/basin-areas.py): incremental areas on a shared, simplified and smoothed border network.',
               'areas': out, 'outlines': outl}, open(OUT, 'w'), separators=(',', ':'))
    print('areas', len(out), 'outlines', len(outl), 'faces', len(faces), 'bytes', os.path.getsize(OUT))


if __name__ == '__main__':
    main()

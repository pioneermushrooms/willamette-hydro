#!/usr/bin/env node
/*
 * Compact real-data fixture for the schedule regression test in check.js.
 *
 *   node scripts/schedule-fixture.js CACHE [OUT]
 *     CACHE  a backtest input cache (node scripts/schedule-backtest.js --cache FILE writes one)
 *     OUT    default data/schedule/fixtures/backtest-inputs.json.gz
 *
 * Keeps what the backtest replay reads: per project the pool, release and inflow records (6-hour means), the
 * rule curve, the elevation–storage table and only the location level used as the published target; Salem and
 * Albany daily flows; the USGS stage–discharge ratings of the gages below the dams (ramp limits). Regular series are stored as { t0, dt, v } (null = gap); values are rounded to 0.01 ft /
 * 1 cfs / 1 ac-ft. Repeated times (chunk boundaries of the CWMS fetch) are dropped.
 * load(file) returns the same shape as the cache ({ today, fetchedAt, raw, ms }).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const DEFAULT_OUT = path.join(__dirname, '..', 'data', 'schedule', 'fixtures', 'backtest-inputs.json.gz');

function round(x, d) { if (x == null || !isFinite(x)) return null; const k = Math.pow(10, d); return Math.round(x * k) / k; }

// { t, v } -> { t0, dt, v } when every time is on one grid (gaps become null), else { t, v } (both rounded).
function pack(s, digits) {
  if (!s || !s.t || !s.t.length) return { t: [], v: [] };
  const t = [], v = [];
  for (let i = 0; i < s.t.length; i++) { if (t.length && s.t[i] === t[t.length - 1]) { v[v.length - 1] = s.v[i]; continue; } t.push(s.t[i]); v.push(s.v[i]); }
  const steps = {};
  for (let i = 1; i < t.length; i++) steps[t[i] - t[i - 1]] = (steps[t[i] - t[i - 1]] || 0) + 1;
  const dt = +Object.keys(steps).sort((a, b) => steps[b] - steps[a])[0];
  if (dt > 0 && t.every((x) => (x - t[0]) % dt === 0)) {
    const n = (t[t.length - 1] - t[0]) / dt + 1, out = new Array(n).fill(null);
    t.forEach((x, i) => { out[(x - t[0]) / dt] = round(v[i], digits); });
    return { t0: t[0], dt, v: out };
  }
  return { t, v: v.map((x) => round(x, digits)) };
}
function unpack(p) {
  if (!p) return { t: [], v: [] };
  if (p.t) return { t: p.t.slice(), v: p.v.slice() };
  const t = [], v = [];
  p.v.forEach((x, i) => { if (x != null) { t.push(p.t0 + i * p.dt); v.push(x); } });
  return { t, v };
}

function build(cache) {
  const H = require('../js/data.js');
  H.levels = require('../js/cwms-levels.js');
  H.layers = require('../js/layers.js');
  const projects = {};
  Object.keys(cache.raw).forEach((code) => {
    const r = cache.raw[code], tg = r.lv ? H.layers.targetFor(code, r.lv) : null;
    const lv = tg && r.lv.levels && r.lv.levels[tg.id] ? { code, levels: { [tg.id]: r.lv.levels[tg.id] } } : null;
    projects[code] = { elev: pack(r.elev, 2), out: pack(r.out, 0), inflow: pack(r.inflow, 0), rule: pack(r.rule, 2),
      rating: r.rating ? { xs: r.rating.xs.map((x) => round(x, 2)), ys: r.rating.ys.map((y) => round(y, 0)) } : null, lv };
  });
  const gages = {};
  Object.keys(cache.gages || {}).forEach((site) => { const g = cache.gages[site]; gages[site] = { xs: g.xs.map((x) => round(x, 2)), ys: g.ys.map((y) => round(y, 1)), ratingId: g.ratingId || null }; });
  return { format: 1, fetchedAt: cache.fetchedAt, today: cache.today, days: cache.days, projects, gages,
    ms: { salem: pack(cache.ms && cache.ms.salem, 0), albany: pack(cache.ms && cache.ms.albany, 0) } };
}

// Fixture file -> { today, fetchedAt, raw: { CODE: { elev, out, inflow, rule, rating, lv } }, ms }.
function load(file) {
  const f = JSON.parse(zlib.gunzipSync(fs.readFileSync(file || DEFAULT_OUT)).toString()), raw = {};
  Object.keys(f.projects).forEach((code) => {
    const p = f.projects[code];
    raw[code] = { elev: unpack(p.elev), out: unpack(p.out), inflow: unpack(p.inflow), rule: unpack(p.rule), rating: p.rating, lv: p.lv };
  });
  return { today: f.today, fetchedAt: f.fetchedAt, days: f.days, raw, gages: f.gages || {}, ms: { salem: unpack(f.ms.salem), albany: unpack(f.ms.albany) }, packed: f };
}

if (require.main === module) {
  const src = process.argv[2], out = process.argv[3] || DEFAULT_OUT;
  if (!src) { console.error('usage: node scripts/schedule-fixture.js CACHE [OUT]'); process.exit(2); }
  const doc = build(JSON.parse(zlib.gunzipSync(fs.readFileSync(src)).toString()));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, zlib.gzipSync(JSON.stringify(doc), { level: 9 }));
  console.log('wrote ' + out + ' (' + Math.round(fs.statSync(out).size / 1024) + ' KB)');
}

module.exports = { pack, unpack, build, load, DEFAULT_OUT };

#!/usr/bin/env node
/*
 * Builds data/inflowcheck/ref-2026.json.gz for the small-pool inflow comparison (scripts/inflow-smooth-eval.js):
 * USACE's daily computed inflow (<P>.Flow-In.Ave.~1Day.1Day.MIXED-COMPUTED-REV) and USGS daily mean flow at gauges
 * above the reservoirs (reference inflow, scaled by drainage area). Needs CWMS / USGS: run from GitHub Actions.
 * Shape: { from, to, usaceDaily: { CODE: { day: cfs } }, usgs: { site: { day: cfs } } }
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const H = require('../js/data.js');
const CODES = ['FRN', 'COT', 'DOR', 'BCL', 'BLU', 'FAL', 'CGR'], SITES = ['14166500', '14152500', '14154500', '14150290', '14150250', '14159200', '14161100', '14161500'];
const DAY = 864e5;
(async () => {
  const a = Date.UTC(2025, 11, 1, 8), b = Date.UTC(2026, 11, 1, 8), out = { from: a, to: b, usaceDaily: {}, usgs: {} };
  const dk = (t) => new Date(t - 8 * 3600e3).toISOString().slice(0, 10);
  for (const c of CODES) {
    for (const name of [c + '.Flow-In.Ave.~1Day.1Day.MIXED-COMPUTED-REV', c + '.Flow-In.Ave.~1Day.1Day.CBT-COMPUTED-REV', c + '.Flow-In.Ave.1Day.1Day.MIXED-COMPUTED-REV']) {
      const m = {};
      try { for (let x = a; x < b; x += 90 * DAY) { const s = await H.fetchCwms({ name, unit: 'cfs' }, x, Math.min(b, x + 90 * DAY)); s.t.forEach((t, i) => { m[dk(t - 1)] = Math.round(s.v[i]); }); } } catch (e) { console.log(c, name, e.message); }
      console.log(c, name, Object.keys(m).length);
      if (Object.keys(m).length) { out.usaceDaily[c] = { name, days: m }; break; }
    }
  }
  const j = await H.usgsFetch({ sites: SITES, codes: ['00060'], daily: true, stat: '00003', start: a, end: b }, 120000);
  ((j && j.value && j.value.timeSeries) || []).forEach((ts) => { const s = ts.sourceInfo.siteCode[0].value, m = out.usgs[s] = {}; (ts.values || []).forEach((v) => (v.value || []).forEach((p) => { const x = parseFloat(p.value); if (isFinite(x) && x >= 0) m[String(p.dateTime).slice(0, 10)] = x; })); });
  Object.keys(out.usgs).forEach((s) => console.log('USGS', s, Object.keys(out.usgs[s]).length));
  fs.mkdirSync(path.join(__dirname, '..', 'data', 'inflowcheck'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, '..', 'data', 'inflowcheck', 'ref-2026.json.gz'), zlib.gzipSync(JSON.stringify(out), { level: 9 }));
})();

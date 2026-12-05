#!/usr/bin/env node
/*
 * Builds data/temptargets/surrogate-2026.json.gz: daily USGS water temperature (max, mean) at each dam's release gauge
 * and its upstream gauges (js/temptargets.js SURROGATE), plus daily mean flow at the upstream gauges, for the
 * "release no warmer than inflow" check (check.js and the 2026 summary). Needs USGS: run from GitHub Actions.
 *   node scripts/temp-surrogate-fixture.js [startYYYY-MM-DD] [endYYYY-MM-DD]
 * Shape: { from, to, sites: { site: { tmax: { day: °C }, tmean: { day: °C }, q: { day: cfs } } } }
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const H = require('../js/data.js'); H.history = require('../js/history.js');
const TT = require('../js/temptargets.js');
(async () => {
  const a = process.argv[2] || '2026-01-01', b = process.argv[3] || new Date().toISOString().slice(0, 10);
  const sites = [];
  Object.keys(TT.SURROGATE).forEach((c) => { const s = TT.SURROGATE[c]; [s.release].concat(s.up.map((u) => u.site)).forEach((x) => { if (sites.indexOf(x) < 0) sites.push(x); }); });
  const out = { from: a, to: b, sites: {} };
  const map = (j, code, stat) => {
    const by = {};
    ((j && j.value && j.value.timeSeries) || []).forEach((ts) => {
      const site = ts.sourceInfo.siteCode[0].value;
      if (ts.variable.variableCode[0].value !== code) return;
      const opt = (((ts.variable.options || {}).option || [])[0] || {}).value || '';
      if (stat === 'max' && !/Max|00001/.test(opt)) return;
      if (stat === 'mean' && !/Mean|00003/.test(opt)) return;
      (by[site] = by[site] || {});
      (ts.values || []).forEach((v) => (v.value || []).forEach((p) => { const x = parseFloat(p.value); if (isFinite(x) && x > -999) by[site][String(p.dateTime).slice(0, 10)] = x; }));
    });
    return by;
  };
  const q = (codes, stat) => H.usgsFetch({ sites, codes, daily: true, stat, start: Date.parse(a + 'T12:00:00Z'), end: Date.parse(b + 'T12:00:00Z') }, 120000);
  const [tx, tm, qq] = [map(await q(['00010'], '00001'), '00010', 'max'), map(await q(['00010'], '00003'), '00010', 'mean'), map(await q(['00060'], '00003'), '00060', 'mean')];
  sites.forEach((s) => { out.sites[s] = { tmax: tx[s] || {}, tmean: tm[s] || {}, q: qq[s] || {} }; console.log(s, 'tmax', Object.keys(out.sites[s].tmax).length, 'tmean', Object.keys(out.sites[s].tmean).length, 'q', Object.keys(out.sites[s].q).length); });
  fs.writeFileSync(path.join(__dirname, '..', 'data', 'temptargets', 'surrogate-2026.json.gz'), zlib.gzipSync(JSON.stringify(out), { level: 9 }));
})();

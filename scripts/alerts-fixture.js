#!/usr/bin/env node
/*
 * Builds data/alerts/year-fixture.json.gz: one year of hourly USACE values per project for the alert backtest
 * (scripts/alerts-backtest.js). Needs CWMS (blocked in cloud sessions): run from GitHub Actions.
 *   node scripts/alerts-fixture.js [startISO] [endISO]      default: the 365 days before today (UTC)
 * Shape: { from, to, note, projects: { CODE: { t0, out: [cfs|null…], in: [cfs|null…], elev: [ft|null…] } } }
 *   hourly slots t0 + k h; out = last reported release at or before the hour (≤ 75 min old), in = hourly mean of
 *   USACE computed inflow, elev = last forebay reading. Whole numbers (elev to 0.01 ft).
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const H = require('../js/data.js');
const HOUR = 3600e3, DAY = 864e5;

async function raw(spec, a, b) {
  const s = { t: [], v: [] };
  for (let x = a; x < b; x += 30 * DAY) {
    const y = Math.min(b, x + 30 * DAY);
    let p = null;
    for (let k = 0; k < 3 && !p; k++) { try { p = await H.fetchCwms(spec, x, y); } catch (e) { if (k === 2) { console.log('  ' + spec.name + ' ' + new Date(x).toISOString().slice(0, 10) + ': ' + e.message); p = { t: [], v: [] }; } else await new Promise((r) => setTimeout(r, 3000)); } }
    for (let i = 0; i < p.t.length; i++) if (!s.t.length || p.t[i] > s.t[s.t.length - 1]) { s.t.push(p.t[i]); s.v.push(p.v[i]); }
  }
  return s;
}
function lastAt(s, t0, n, dec) {
  const out = []; let k = 0;
  for (let i = 0; i < n; i++) { const h = t0 + i * HOUR; while (k + 1 < s.t.length && s.t[k + 1] <= h) k++; out.push(s.t.length && s.t[k] <= h && h - s.t[k] <= 75 * 60e3 ? +s.v[k].toFixed(dec) : null); }
  return out;
}
function meanIn(s, t0, n) {   // mean of readings in (h − 1 h, h]
  const out = []; let k = 0;
  for (let i = 0; i < n; i++) { const h = t0 + i * HOUR; let sum = 0, m = 0; while (k < s.t.length && s.t[k] <= h - HOUR) k++; for (let j = k; j < s.t.length && s.t[j] <= h; j++) { sum += s.v[j]; m++; } out.push(m ? Math.round(sum / m) : null); }
  return out;
}
(async () => {
  const end = process.argv[3] ? Date.parse(process.argv[3]) : Math.floor(Date.now() / DAY) * DAY, start = process.argv[2] ? Date.parse(process.argv[2]) : end - 365 * DAY;
  const n = Math.round((end - start) / HOUR), out = { from: start, to: end, note: 'Hourly USACE CWMS values for the alert backtest (scripts/alerts-fixture.js): out = reported release, in = hourly mean of computed inflow, elev = forebay.', projects: {} };
  for (const p of H.projects) {
    const o = await raw(p.series.out, start - 2 * HOUR, end), i = await raw(p.series.inflow, start - 2 * HOUR, end), e = await raw(p.series.elev, start - 2 * HOUR, end);
    out.projects[p.code] = { t0: start, out: lastAt(o, start, n, 0), in: meanIn(i, start, n), elev: lastAt(e, start, n, 2) };
    const c = (a) => a.filter((v) => v != null).length;
    console.log(p.code + ': hours ' + n + ', out ' + c(out.projects[p.code].out) + ', in ' + c(out.projects[p.code].in) + ', elev ' + c(out.projects[p.code].elev));
  }
  fs.writeFileSync(path.join(__dirname, '..', 'data', 'alerts', 'year-fixture.json.gz'), zlib.gzipSync(JSON.stringify(out), { level: 9 }));
})();

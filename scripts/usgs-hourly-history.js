#!/usr/bin/env node
/*
 * Hourly USGS flow (00060) and gage height (00065) at the 8 control points, one calendar year per file, for the schedule
 * backtest (which otherwise has daily means only). Needs USGS (blocked in cloud sessions): run from GitHub Actions
 * (.github/workflows/usgs-hourly-history.yml).
 *   node scripts/usgs-hourly-history.js <year> [fromISO]   -> data/usgs-hourly/cp-<year>.json.gz
 *   USGS_SITES=a,b USGS_PREFIX=up node …                    other gauges (e.g. above the reservoirs) -> up-<year>.json.gz
 * Shape (as data/routing/hourly.json.gz): { from, hours, note, sites: { site: { q: [cfs|null …], h: [ft|null …] } } }
 * slot k = hour [from + k h, + 1 h); hourly means of the instantaneous values; the year runs Jan 1 to Jan 1 Pacific
 * standard time (08:00Z), or to the current hour for the current year.
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const HOUR = 3600e3, DAY = 864e5, DIR = path.join(__dirname, '..', 'data', 'usgs-hourly');
// Jasper, Goshen, Vida, Harrisburg, Albany, Salem, Jefferson, Mehama.
const SITES = process.env.USGS_SITES ? process.env.USGS_SITES.split(',') : ['14152000', '14157500', '14162500', '14166000', '14174000', '14191000', '14189000', '14183000'];
const PREFIX = process.env.USGS_PREFIX || 'cp';   // other site sets (USGS_SITES) write <prefix>-<year>.json.gz
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function yearSpan(year, fromISO, now) {
  let from = Date.UTC(year, 0, 1, 8), to = Math.min(Date.UTC(year + 1, 0, 1, 8), Math.floor(now / HOUR) * HOUR);
  if (fromISO) from = Math.max(from, Date.parse(fromISO));
  return { from: from, to: to, hours: Math.max(0, Math.round((to - from) / HOUR)) };
}

// Adds one NWIS IV JSON response into per-parameter hourly sums.
function accumulate(acc, j, from, n) {
  ((j.value && j.value.timeSeries) || []).forEach((ts) => {
    const p = ts.variable.variableCode[0].value === '00060' ? 'q' : 'h';
    (ts.values || []).forEach((blk) => (blk.value || []).forEach((r) => {
      const v = parseFloat(r.value), k = Math.floor((Date.parse(r.dateTime) - from) / HOUR);
      if (isFinite(v) && v > -999 && k >= 0 && k < n) { acc[p].s[k] += v; acc[p].c[k]++; }
    }));
  });
}
function means(a, p, n) {
  const out = new Array(n);
  for (let k = 0; k < n; k++) out[k] = a.c[k] ? (p === 'q' ? Math.round(a.s[k] / a.c[k]) : Math.round(a.s[k] / a.c[k] * 100) / 100) : null;
  return out;
}

async function getJson(url) {
  for (let k = 0; ; k++) {
    try { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); } catch (e) { if (k >= 4) throw e; await sleep(3000 * (k + 1)); }
  }
}

async function main() {
  const year = +process.argv[2];
  if (!(year >= 2007)) throw new Error('usage: usgs-hourly-history.js <year> [fromISO]');
  const span = yearSpan(year, process.argv[3], Date.now()), n = span.hours;
  const out = { from: span.from, hours: n, note: 'Hourly means of USGS instantaneous values (scripts/usgs-hourly-history.js); q cfs, h gage height ft.', sites: {} };
  let failed = 0;
  for (const site of SITES) {
    const acc = { q: { s: new Float64Array(n), c: new Uint16Array(n) }, h: { s: new Float64Array(n), c: new Uint16Array(n) } };
    for (let a = span.from; a < span.to; a += 31 * DAY) {
      const b = Math.min(span.to, a + 31 * DAY);
      const url = 'https://nwis.waterservices.usgs.gov/nwis/iv/?format=json&sites=' + site + '&parameterCd=00060,00065&startDT=' +
        new Date(a).toISOString().slice(0, 16) + 'Z&endDT=' + new Date(b).toISOString().slice(0, 16) + 'Z';
      try { accumulate(acc, await getJson(url), span.from, n); } catch (e) { failed++; console.log(site, new Date(a).toISOString().slice(0, 10), 'failed', e.message); }
    }
    out.sites[site] = { q: means(acc.q, 'q', n), h: means(acc.h, 'h', n) };
    ['q', 'h'].forEach((p) => console.log(year, site, p, out.sites[site][p].filter((v) => v != null).length + ' / ' + n + ' hours'));
  }
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, PREFIX + '-' + year + '.json.gz'), zlib.gzipSync(JSON.stringify(out), { level: 9 }));
  if (failed) console.log(failed + ' chunk(s) failed');
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { SITES, yearSpan, accumulate, means };

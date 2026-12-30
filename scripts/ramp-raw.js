#!/usr/bin/env node
/*
 * Raw (15-minute) inputs for the ramp audit v2 (scripts/ramp-audit.js). Needs CWMS and USGS: run from GitHub Actions.
 *   node scripts/ramp-raw.js [fromISO] [toISO]     -> data/analysis/ramp-raw.json.gz
 * Shape: { from, to, cwms: { CODE: { name, t: [min since from…], v: [cfs…] } },
 *          usgs: { site: { q: { t, v }, h: { t, v } } } }   every reported value, nothing aggregated.
 * cwms = the release series the site plots (js/data.js p.series.out); usgs = the gage below each dam (H.BELOW_GAGE).
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const H = require('../js/data.js');
const DAY = 864e5, MIN = 60e3, CODES = ['HCR', 'DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function retry(f) { for (let k = 0; ; k++) { try { return await f(); } catch (e) { if (k >= 3) throw e; await sleep(3000 * (k + 1)); } } }

(async () => {
  const from = Date.parse(process.argv[2] || '2025-11-30T00:00:00Z'), to = Date.parse(process.argv[3] || '2026-12-02T00:00:00Z');
  const out = { from, to, cwms: {}, usgs: {} };
  const push = (s, t, v) => { const m = Math.round((t - from) / MIN); if (!s.t.length || m > s.t[s.t.length - 1]) { s.t.push(m); s.v.push(v); } };
  for (const c of CODES) {
    const p = H.projects.find((x) => x.code === c), s = { name: p.series.out.name, t: [], v: [] };
    for (let a = from; a < to; a += 30 * DAY) {
      try { const r = await retry(() => H.fetchCwms(p.series.out, a, Math.min(to, a + 30 * DAY))); r.t.forEach((t, i) => { if (r.v[i] != null) push(s, t, r.v[i]); }); } catch (e) { console.log(c, new Date(a).toISOString().slice(0, 10), 'failed', e.message); }
    }
    out.cwms[c] = s; console.log('cwms', c, s.name, s.t.length);
  }
  for (const c of CODES) {
    const site = H.projects.find((x) => x.code === c).gage.site, g = { q: { t: [], v: [] }, h: { t: [], v: [] } };
    for (let a = from; a < to; a += 31 * DAY) {
      const url = 'https://nwis.waterservices.usgs.gov/nwis/iv/?format=json&sites=' + site + '&parameterCd=00060,00065&startDT=' +
        new Date(a).toISOString().slice(0, 16) + 'Z&endDT=' + new Date(Math.min(to, a + 31 * DAY)).toISOString().slice(0, 16) + 'Z';
      try {
        const j = await retry(async () => { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
        ((j.value && j.value.timeSeries) || []).forEach((ts) => {
          const k = ts.variable.variableCode[0].value === '00060' ? 'q' : 'h';
          (ts.values || []).forEach((b) => (b.value || []).forEach((r) => { const v = parseFloat(r.value); if (isFinite(v) && v > -999) push(g[k], Date.parse(r.dateTime), v); }));
        });
      } catch (e) { console.log(site, new Date(a).toISOString().slice(0, 10), 'failed', e.message); }
    }
    out.usgs[site] = g; console.log('usgs', c, site, 'q', g.q.t.length, 'h', g.h.t.length);
  }
  const dir = path.join(__dirname, '..', 'data', 'analysis'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ramp-raw.json.gz'), zlib.gzipSync(JSON.stringify(out), { level: 9 }));
})().catch((e) => { console.error(e); process.exit(1); });

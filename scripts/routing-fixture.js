#!/usr/bin/env node
/*
 * Builds data/routing/hourly.json.gz for the routing model fit (scripts/routing-fit.js): hourly mean USGS flow (00060)
 * and stage (00065) at the release gauges below the dams and the river gauges downstream (stage tables are fitted from
 * these pairs by scripts/routing-fit.js: USGS rating files return 403 from Actions). Needs USGS (blocked in cloud sessions): run from GitHub Actions.
 *   node scripts/routing-fixture.js [fromISO] [toISO]
 * Shape: { from, hours, note, sites: { site: { q: [cfs|null …], h: [ft|null …] } } }   slot k = hour [from + k h, + 1 h)
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const HOUR = 3600e3, DAY = 864e5, DIR = path.join(__dirname, '..', 'data', 'routing');
const SITES = {
  '14150000': ['q'], '14151000': ['q'], '14152000': ['q', 'h'], '14153500': ['q'], '14155500': ['q'], '14157500': ['q', 'h'],
  '14158050': ['h'], '14159500': ['q'], '14162200': ['q'], '14162500': ['q', 'h'], '14165500': ['q', 'h'], '14166000': ['q', 'h'],
  // McKenzie between Vida and Coburg (no USGS gauges on the Leaburg / Walterville canals): below Leaburg Dam, Walterville,
  // above Hayden Bridge, and the Mohawk River (joins above Coburg).
  '14163150': ['q'], '14163900': ['q'], '14164900': ['q'], '14165000': ['q'],
  // Santiam (phase 2): below Big Cliff (Niagara), Little North Santiam, Mehama, Greens Bridge; below Foster, Waterloo, the
  // Lebanon Santiam canal, Crabtree and Thomas creeks; Jefferson.
  '14181500': ['q'], '14182500': ['q'], '14183000': ['q', 'h'], '14184100': ['q'], '14187200': ['q'], '14187500': ['q', 'h'],
  '14187600': ['q'], '14188750': ['q'], '14188800': ['q'], '14189000': ['q', 'h'],
  // Mainstem below Harrisburg: Long Tom at Monroe, Marys, Corvallis, Calapooia, Albany, Luckiamute, Salem.
  '14170000': ['q'], '14171000': ['q'], '14171600': ['q', 'h'], '14173500': ['q'], '14174000': ['q', 'h'], '14190500': ['q'], '14191000': ['q', 'h']
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJson(url) {
  for (let k = 0; ; k++) {
    try { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); } catch (e) { if (k >= 4) throw e; await sleep(3000 * (k + 1)); }
  }
}
(async () => {
  const from = Date.parse(process.argv[2] || '2022-10-01T08:00:00Z'), to = Date.parse(process.argv[3] || '2026-12-01T08:00:00Z'), n = Math.round((to - from) / HOUR);
  const out = { from, hours: n, note: 'Hourly means of USGS instantaneous values (scripts/routing-fixture.js); q cfs, h gage height ft.', sites: {} };
  for (const site of Object.keys(SITES)) {
    const acc = {}; SITES[site].forEach((p) => { acc[p] = { s: new Float64Array(n), c: new Uint16Array(n) }; });
    for (let a = from; a < to; a += 90 * DAY) {
      const b = Math.min(to, a + 90 * DAY), codes = SITES[site].map((p) => (p === 'q' ? '00060' : '00065')).join(',');
      const url = 'https://nwis.waterservices.usgs.gov/nwis/iv/?format=json&sites=' + site + '&parameterCd=' + codes + '&startDT=' + new Date(a).toISOString().slice(0, 16) + 'Z&endDT=' + new Date(b).toISOString().slice(0, 16) + 'Z';
      let j;
      try { j = await getJson(url); } catch (e) { console.log(site, new Date(a).toISOString().slice(0, 10), 'failed', e.message); continue; }
      ((j.value && j.value.timeSeries) || []).forEach((ts) => {
        const p = ts.variable.variableCode[0].value === '00060' ? 'q' : 'h';
        if (!acc[p]) return;
        (ts.values || []).forEach((blk) => (blk.value || []).forEach((r) => {
          const v = parseFloat(r.value), t = Date.parse(r.dateTime), k = Math.floor((t - from) / HOUR);
          if (isFinite(v) && v > -999 && k >= 0 && k < n) { acc[p].s[k] += v; acc[p].c[k]++; }
        }));
      });
    }
    out.sites[site] = {};
    Object.keys(acc).forEach((p) => {
      const a = acc[p], arr = new Array(n);
      for (let k = 0; k < n; k++) arr[k] = a.c[k] ? (p === 'q' ? Math.round(a.s[k] / a.c[k]) : Math.round(a.s[k] / a.c[k] * 100) / 100) : null;
      out.sites[site][p] = arr;
      console.log(site, p, arr.filter((v) => v != null).length + ' / ' + n + ' hours');
    });
  }
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'hourly.json.gz'), zlib.gzipSync(JSON.stringify(out), { level: 9 }));

})();

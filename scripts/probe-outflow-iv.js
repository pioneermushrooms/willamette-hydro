// TEMPORARY probe (delete after use): 15-min USGS DEXO for one year + DEX computed inflow (hourly CBT) for the sub-daily check.
const fs = require('fs'), zlib = require('zlib');
const H = require('../js/data.js');
const DAY = 864e5, end = Date.parse('2026-12-03T08:00:00Z'), start = end - 366 * DAY;
const out = { usgsIv: {}, cwms: {} };
(async () => {
  for (const site of ['14150000']) {
    const t = [], v = [];
    for (let b = start; b < end; b += 60 * DAY) {
      const e = Math.min(end, b + 60 * DAY);
      const u = 'https://waterservices.usgs.gov/nwis/iv/?format=json&siteStatus=all&parameterCd=00060&sites=' + site + '&startDT=' + new Date(b).toISOString().slice(0, 16) + 'Z&endDT=' + new Date(e).toISOString().slice(0, 16) + 'Z';
      let j; for (let k = 0; ; k++) { try { const r = await fetch(u); if (!r.ok) throw new Error(r.status); j = await r.json(); break; } catch (err) { if (k > 3) throw err; await new Promise((r) => setTimeout(r, 4000)); } }
      (j.value.timeSeries[0] ? j.value.timeSeries[0].values[0].value : []).forEach((p) => { const tt = Date.parse(p.dateTime), vv = +p.value; if (isFinite(vv) && vv > -999 && (!t.length || tt > t[t.length - 1])) { t.push(tt); v.push(vv); } });
    }
    out.usgsIv[site] = { t0: t[0], t: t.map((x) => (x - t[0]) / 60000), v };
    console.log('iv', site, t.length);
  }
  for (const n of ['DEX.Flow-In.Ave.1Hour.3Hours.CBT-COMPUTED-REV', 'DEX.Flow-In.Ave.~1Day.1Day.CBT-COMPUTED-REV', 'LOP.Flow-Out.Ave.~1Day.1Day.CBT-REV']) {
    const t = [], v = [];
    for (let b = start; b < end; b += 31 * DAY) {
      const e = Math.min(end, b + 31 * DAY);
      try { const s = await H.fetchCwms({ name: n, unit: 'cfs' }, b, e); s.t.forEach((x, i) => { if ((!t.length || x > t[t.length - 1]) && (x < e || e === end)) { t.push(x); v.push(s.v[i]); } }); } catch (err) { console.log('cwms', n, 'ERR', err.message); break; }
    }
    out.cwms[n] = { t0: t[0], t: t.map((x) => (x - t[0]) / 60000), v };
    console.log('cwms', n, t.length);
  }
  fs.mkdirSync('probe-out', { recursive: true });
  fs.writeFileSync('probe-out/outflow-iv.json.gz', zlib.gzipSync(JSON.stringify(out)));
})().catch((e) => { console.log('ERR', e.stack); process.exit(1); });

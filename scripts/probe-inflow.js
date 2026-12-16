// Temporary probe: 7 days of inflow / release / pool with CWMS entry dates for all 13 dams, compact, gz + base64 in the log.
'use strict';
const H = require('../js/data.js'), zlib = require('zlib'), now = Date.now(), B = 'https://cwms-data.usace.army.mil/cwms-data/';
(async () => {
  const out = { now, s: {} };
  for (const p of H.projects) for (const [k, sp] of [['in', p.series.inflow], ['out', p.series.out], ['el', p.series.elev]]) {
    try {
      const r = await fetch(B + 'timeseries?office=NWDP&unit=' + encodeURIComponent(sp.unit) + '&name=' + encodeURIComponent(sp.name) + '&begin=' + new Date(now - 8 * 864e5).toISOString() + '&end=' + new Date(now).toISOString() + '&include-entry-date=true&page-size=20000', { headers: { Accept: 'application/json;version=2' } });
      const j = await r.json(); out.s[p.code + ':' + k] = (j.values || []).filter((x) => x[1] != null).map((x) => [Math.round(x[0] / 60e3), x[3] ? Math.round((x[3] - x[0]) / 60e3) : 0]);
    } catch (e) { console.log('failed', p.code, k, e.message); }
  }
  const b = zlib.gzipSync(JSON.stringify(out)).toString('base64');
  console.log('B64LEN', b.length); for (let i = 0; i < b.length; i += 8000) console.log('B64 ' + b.slice(i, i + 8000));
})();

// Temporary probe: CWMS entry dates (when each value was posted) for the alert series, last 31 days.
'use strict';
const fs = require('fs'), zlib = require('zlib'), H = require('../js/data.js');
const now = Date.now(), begin = now - 31 * 864e5;
(async () => {
  const out = { now, series: {} };
  for (const p of H.projects) {
    for (const [k, spec] of [['in', p.series.inflow], ['out', p.series.out]]) {
      const u = 'https://cwms-data.usace.army.mil/cwms-data/timeseries?office=NWDP&name=' + encodeURIComponent(spec.name) + '&unit=' + encodeURIComponent(spec.unit) +
        '&begin=' + new Date(begin).toISOString() + '&end=' + new Date(now).toISOString() + '&page-size=20000&include-entry-date=true';
      try {
        const r = await fetch(u, { headers: { Accept: 'application/json;version=2' } }); const j = await r.json();
        if (!out.cols) { out.cols = j['value-columns']; console.log('cols', JSON.stringify(j['value-columns'])); }
        const ei = (j['value-columns'] || []).findIndex((c) => /entry/i.test(c.name));
        const rows = (j.values || []).filter((x) => x[1] != null).map((x) => [x[0], ei >= 0 ? (typeof x[ei] === 'number' ? x[ei] : Date.parse(x[ei])) : null]);
        out.series[p.code + ':' + k] = rows;
        const lag = rows.filter((x) => x[1]).map((x) => (x[1] - x[0]) / 60e3).sort((a, b) => a - b), q = (f) => Math.round(lag[Math.floor(f * (lag.length - 1))]);
        console.log(p.code, k, spec.name, 'n', rows.length, 'lag min p50', q(0.5), 'p90', q(0.9), 'p99', q(0.99), 'max', Math.round(lag[lag.length - 1]));
      } catch (e) { console.log(p.code, k, 'failed', e.message); }
    }
  }
  fs.mkdirSync('probe-out', { recursive: true });
  fs.writeFileSync('probe-out/entry.json.gz', zlib.gzipSync(JSON.stringify(out)));
})();
// Inflow series only, compact (t/60e3 and entry lag in minutes), gz + base64 in the log for offline replay.
setTimeout(() => {}, 0);
process.on('beforeExit', () => {
  if (process.__dumped) return; process.__dumped = true;
  try {
    const o = JSON.parse(zlib.gunzipSync(fs.readFileSync('probe-out/entry.json.gz')));
    const c = {}; Object.keys(o.series).filter((k) => /:in$/.test(k)).forEach((k) => { c[k] = o.series[k].map((x) => [Math.round(x[0] / 60e3), x[1] ? Math.round((x[1] - x[0]) / 60e3) : null]); });
    const b = zlib.gzipSync(JSON.stringify({ now: o.now, s: c })).toString('base64');
    console.log('B64LEN', b.length); for (let i = 0; i < b.length; i += 8000) console.log('B64 ' + b.slice(i, i + 8000));
  } catch (e) { console.log('dump failed', e.message); }
});

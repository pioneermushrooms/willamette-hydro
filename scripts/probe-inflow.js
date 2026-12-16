// Temporary probe: every Flow-In series at LOP / GPR / DET (catalog extents) and the last 24 h of the configured ones with entry dates.
'use strict';
const H = require('../js/data.js'), now = Date.now(), B = 'https://cwms-data.usace.army.mil/cwms-data/';
const get = async (u) => { const r = await fetch(u, { headers: { Accept: 'application/json;version=2' } }); if (!r.ok) throw new Error(r.status + ' ' + u); return r.json(); };
(async () => {
  for (const c of ['LOP', 'GPR', 'DET', 'HCR']) {
    try {
      const j = await get(B + 'catalog/TIMESERIES?office=NWDP&page-size=200&include-extents=true&like=' + encodeURIComponent(c + '.Flow-In.*'));
      (j.entries || []).forEach((e) => { const x = (e.extents || [])[0] || {}; console.log('CAT', c, e.name, 'latest', x['latest-time'] || x.latestTime || '-', 'updated', x['last-update'] || x.lastUpdate || '-'); });
    } catch (e) { console.log('CAT', c, 'failed', e.message); }
  }
  for (const c of ['LOP', 'GPR', 'DET']) {
    const p = H.projects.find((x) => x.code === c);
    for (const name of [p.series.inflow.name, c + '.Flow-In.Ave.1Hour.6Hours.CBT-COMPUTED-REV', c + '.Flow-In.Ave.15Minutes.6Hours.CBT-COMPUTED-REV']) {
      try {
        const j = await get(B + 'timeseries?office=NWDP&unit=cfs&name=' + encodeURIComponent(name) + '&begin=' + new Date(now - 30 * 3600e3).toISOString() + '&end=' + new Date(now).toISOString() + '&include-entry-date=true&page-size=5000');
        const v = (j.values || []).filter((x) => x[1] != null), last = v.slice(-4).map((x) => new Date(x[0]).toISOString().slice(5, 16) + '=' + Math.round(x[1]) + '@' + (x[3] ? new Date(x[3]).toISOString().slice(5, 16) : '?'));
        console.log('TS', c, name, 'n', v.length, 'last', last.join(' '));
      } catch (e) { console.log('TS', c, name, 'failed', e.message); }
    }
  }
})();

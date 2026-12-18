'use strict';
const B = 'https://cwms-data.usace.army.mil/cwms-data/';
const get = async (u) => { try { const r = await fetch(u, { headers: { Accept: 'application/json;version=2' }, signal: AbortSignal.timeout(90000) }); return { status: r.status, body: await r.text() }; } catch (e) { return { status: 'ERR ' + e.message, body: '' }; } };
(async () => {
  for (const like of ['LOP.Flow-In.*VERSIONED*', 'SLMO.*', 'HARO.*', 'JASO.*', 'MEHO.*', 'JFFO.*', 'ALBO.*', 'GOSO.*', 'VIDO.*']) {
    const r = await get(B + 'catalog/TIMESERIES?office=NWDP&page-size=500&include-extents=true&like=' + encodeURIComponent(like));
    let j = {}; try { j = JSON.parse(r.body); } catch (e) { console.log('CAT', like, r.status); continue; }
    (j.entries || []).filter((e) => /FCST|RFC/.test(e.name)).forEach((e) => {
      const ex = e.extents || [], vs = ex.map((x) => x['version-time']).filter(Boolean).sort();
      console.log('CAT', e.name, 'versions', vs.length, vs.length ? vs[0] + ' … ' + vs[vs.length - 1] : '', 'span', ex.length ? (ex.map((x) => x['earliest-time']).sort()[0] + ' → ' + ex.map((x) => x['latest-time']).sort().pop()) : '');
    });
  }
  // an old version of the versioned series: full lead time?
  const V = 'LOP.Flow-In.Inst.~6Hours.0.RFC-VERSIONED-FCST';
  for (const vd of ['2026-09-14T15:43:23Z', '2026-10-15T15:43:00Z']) {
    const r = await get(B + 'timeseries?office=NWDP&unit=cfs&name=' + encodeURIComponent(V) + '&begin=2026-09-01T00:00:00Z&end=2027-01-10T00:00:00Z&version-date=' + vd + '&page-size=500');
    try { const j = JSON.parse(r.body), v = (j.values || []).filter((x) => x[1] != null); console.log('VER', vd, 'n', v.length, v.length ? new Date(v[0][0]).toISOString() + ' → ' + new Date(v[v.length - 1][0]).toISOString() : '', JSON.stringify(v.slice(0, 3))); } catch (e) { console.log('VER', vd, r.status, r.body.slice(0, 200)); }
  }
  // unversioned RFC-FCST in the past: values and entry dates (lead = value time − entry time)
  for (const [name, a, b] of [['LOP.Flow-In.Inst.~6Hours.0.RFC-FCST', '2015-12-05', '2015-12-12'], ['LOP.Flow-In.Inst.~6Hours.0.RFC-FCST', '2026-11-01', '2026-11-05'], ['SLMO.Flow.Inst.~6Hours.0.RFC-FCST', '2019-04-05', '2019-04-12']]) {
    const r = await get(B + 'timeseries?office=NWDP&unit=cfs&name=' + encodeURIComponent(name) + '&begin=' + a + 'T00:00:00Z&end=' + b + 'T00:00:00Z&include-entry-date=true&page-size=500');
    try { const j = JSON.parse(r.body), v = (j.values || []).filter((x) => x[1] != null), leads = v.filter((x) => x[3]).map((x) => (x[0] - (typeof x[3] === 'number' ? x[3] : Date.parse(x[3]))) / 3600e3);
      console.log('UNV', name, a, 'n', v.length, 'lead h (value time − entry): min', Math.min(...leads).toFixed(1), 'median', leads.sort((p, q) => p - q)[leads.length >> 1], 'max', Math.max(...leads).toFixed(1), JSON.stringify(v.slice(0, 2)));
    } catch (e) { console.log('UNV', name, r.status, r.body.slice(0, 200)); }
  }
})();

'use strict';
// TEMPORARY probe 3 (delete after)
const B = 'https://cwms-data.usace.army.mil/cwms-data/';
const get = async (u, acc) => { try { const r = await fetch(u, { headers: { Accept: acc || 'application/json;version=2' }, signal: AbortSignal.timeout(120000) }); return { status: r.status, body: await r.text() }; } catch (e) { return { status: 'ERR ' + e.message, body: '' }; } };
const J = (r) => { try { return JSON.parse(r.body); } catch (e) { return null; } };
const DAY = 864e5, now = Date.now(), iso = (t) => new Date(t).toISOString();
async function read(name, unit, b, e) {
  const r = await get(B + 'timeseries?office=NWDP&name=' + encodeURIComponent(name) + (unit ? '&unit=' + encodeURIComponent(unit) : '') + '&begin=' + iso(b || now - 3 * DAY) + '&end=' + iso(e || now) + '&page-size=20000'), j = J(r);
  if (!j) return r.status + ' ' + r.body.slice(0, 120);
  const v = (j.values || []).filter((x) => x[1] != null);
  return r.status + ' n=' + v.length + (v.length ? ' first ' + iso(v[0][0]).slice(0, 16) + ' last ' + iso(v[v.length - 1][0]).slice(0, 16) + ' ' + Math.round(v[v.length - 1][1] * 100) / 100 + ' ' + j.units : '');
}
(async () => {
  for (const loc of ['LOS', 'APP']) {
    const c = J(await get(B + 'catalog/TIMESERIES?office=NWDP&page-size=1000&like=' + encodeURIComponent('^' + loc + '\\.'))) || {};
    const names = (c.entries || []).map((e) => e.name).filter((n) => !/FCST|CALC|Code-|Volt|%-Full|%-In|%-Max/.test(n));
    console.log('CAT', loc, names.length, names.join(' | '));
    for (const n of names.filter((n) => /Flow-Out|Flow-Spill|Flow-Gen|Temp-Water|TDG|Flow-In/.test(n))) console.log('VAL', n, await read(n));
  }
  for (const n of ['RYGO.Flow.Inst.0.0.MIXED-REV', 'RYGO.Flow.Inst.0.0.USGS-RAW', 'RYGO.Flow.Ave.~1Day.1Day.MIXED-REV', 'GRAO.Flow.Inst.0.0.USGS-RAW', 'LOP.Flow-Out.Ave.1Hour.1Hour.CBT-REV']) console.log('GAUGE', n, await read(n), '| cfs:', await read(n, 'cfs'));
  // CWMS daily inflow history depth at Willamette projects
  for (const p of ['DET', 'LOP', 'HCR', 'GPR', 'CGR', 'FRN', 'COT', 'DOR', 'FAL', 'BLU', 'FOS', 'LOS']) {
    const c = J(await get(B + 'catalog/TIMESERIES?office=NWDP&page-size=200&include-extents=true&like=' + encodeURIComponent('^' + p + '\\.Flow-In\\.'))) || {};
    const es = (c.entries || []).map((e) => e.name + ' [' + (e.extents || []).map((x) => String(x['earliest-time']).slice(0, 10) + '..' + String(x['latest-time']).slice(0, 10)).join(',') + ']');
    console.log('INCAT', p, es.join(' | '));
    const d = es.length ? (c.entries.find((e) => /Ave\.~?1Day\.1Day/.test(e.name) && !/FCST/.test(e.name)) || {}).name : null;
    if (d) { console.log('IN1991', d, await read(d, 'cfs', Date.UTC(1991, 0, 1), Date.UTC(1991, 1, 1))); console.log('IN2005', d, await read(d, 'cfs', Date.UTC(2005, 0, 1), Date.UTC(2005, 1, 1))); }
  }
  // AWDB: reservoir storage and inflow stations, elements + medians
  const AW = 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/';
  const trips = ['14180500:OR:BOR', '14149000:OR:BOR', '14169000:OR:USGS', '14186600:OR:USGS', '14186100:OR:USGS', '14153500:OR:USGS', '14155500:OR:USGS', '14151000:OR:USGS', '14145500:OR:USGS', '14181500:OR:USGS', '14162500:OR:USGS', '14191000:OR:USGS'];
  const st = J(await get(AW + 'stations?stationTriplets=' + trips.join(',') + '&returnStationElements=true', 'application/json')) || [];
  st.forEach((s) => console.log('AWST', s.stationTriplet, s.name, (s.stationElements || []).map((e) => e.elementCode + '/' + e.durationName + ' ' + String(e.beginDate).slice(0, 4)).join(', ')));
  for (const el of ['SRDOO', 'SRDOX', 'SRVO', 'SRVOX', 'RESC', 'SRDOA']) {
    const d = J(await get(AW + 'data?stationTriplets=' + trips.join(',') + '&elements=' + el + '&duration=DAILY&beginDate=2026-12-18&endDate=2026-12-22&centralTendencyType=ALL', 'application/json'));
    console.log('AWD', el, JSON.stringify((d || []).map((s) => [s.stationTriplet, (s.data || []).map((x) => (x.values || []).slice(-1))])).slice(0, 900));
  }
  const m = J(await get(AW + 'data?stationTriplets=14169000:OR:USGS,14186600:OR:USGS&elements=SRVO&duration=MONTHLY&beginDate=2025-10-01&endDate=2026-12-01&centralTendencyType=ALL', 'application/json'));
  console.log('AWM', JSON.stringify(m).slice(0, 1500));
})();

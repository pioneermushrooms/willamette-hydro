'use strict';
// TEMPORARY probe 2 (delete after): verified value reads per office + Rogue; water-year data sources.
const B = 'https://cwms-data.usace.army.mil/cwms-data/';
const get = async (u, acc) => { try { const r = await fetch(u, { headers: { Accept: acc || 'application/json;version=2' }, signal: AbortSignal.timeout(120000) }); return { status: r.status, body: await r.text() }; } catch (e) { return { status: 'ERR ' + e.message, body: '' }; } };
const J = (r) => { try { return JSON.parse(r.body); } catch (e) { return null; } };
const DAY = 864e5, now = Date.now(), iso = (t) => new Date(t).toISOString();
const UNIT = { Elev: 'ft', Stage: 'ft', Flow: 'cfs', Temp: 'F', Stor: 'ac-ft', Precip: 'in', '%': '%' };

async function read(office, name, days) {
  const p = name.split('.')[1].split('-')[0], unit = UNIT[p];
  const u = B + 'timeseries?office=' + office + '&name=' + encodeURIComponent(name) + (unit ? '&unit=' + encodeURIComponent(unit) : '') + '&begin=' + iso(now - (days || 3) * DAY) + '&end=' + iso(now) + '&page-size=5000';
  const r = await get(u), j = J(r);
  if (!j) return { status: r.status, n: 0, err: r.body.slice(0, 160) };
  const v = (j.values || []).filter((x) => x[1] != null);
  return { status: r.status, n: v.length, total: j.total, last: v.length ? iso(v[v.length - 1][0]).slice(0, 16) + ' ' + Math.round(v[v.length - 1][1] * 100) / 100 + ' ' + (j.units || '') : '' };
}
const fmt = (r) => r.status + ' n=' + r.n + ' tot=' + r.total + ' ' + (r.last || r.err || '');

async function cwms() {
  // Control: series the site reads today.
  for (const n of ['DET.Elev-Forebay.Inst.15Minutes.0.CBT-REV', 'LOP.Flow-Out.Ave.1Hour.1Hour.CBT-REV', 'LOP.Elev-Forebay.Inst.0.0.MIXED-REV']) console.log('CTRL', n, fmt(await read('NWDP', n)));
  // Rogue: pool, inflow, outflow, temperature, TDG at LOS and APP; gauges below.
  for (const loc of ['LOS', 'APP', 'LOSO', 'RYGO', 'EGLO', 'GRAO', 'APPO', 'APRO', 'AGNO', 'CFHO', 'MCLO', 'ELKO']) {
    const c = J(await get(B + 'catalog/TIMESERIES?office=NWDP&page-size=1000&include-extents=true&like=' + encodeURIComponent('^' + loc + '\\.'))) || {};
    const names = (c.entries || []).map((e) => e.name).filter((n) => !/FCST|CALC|Code-|Volt|%-/.test(n));
    console.log('CAT', loc, names.length, names.join(' | ').slice(0, 1800));
    const want = [/\.Elev-Forebay\.Inst\.0\.0\.MIXED-REV/, /\.Elev-Forebay\.Inst\.~?1Hour/, /\.Flow-In\./, /\.Flow-Out\./, /\.Flow\.Inst\.0\.0\.MIXED-REV/, /\.Stage\.Inst\.0\.0\.MIXED-REV/, /\.Temp-Water\.Inst\.0\.0\.MIXED-REV/, /TDG/, /\.Stor\./];
    for (const re of want) {
      const hits = names.filter((n) => re.test(n)).slice(0, 3);
      for (const n of hits) console.log('VAL', n, fmt(await read('NWDP', n, 3)));
    }
  }
  // Per office: read the 3 freshest-by-catalog series, plus extents vs real data.
  const offices = J(await get(B + 'offices?has-data=true')) || [];
  for (const o of offices.map((x) => x.name)) {
    const c = J(await get(B + 'catalog/TIMESERIES?office=' + o + '&page-size=5000&include-extents=true')) || {};
    const es = (c.entries || []).map((e) => ({ n: e.name, t: Math.max.apply(null, (e.extents || []).map((x) => Date.parse(x['latest-time']) || 0).concat([0])) }))
      .filter((e) => /\.(Elev|Flow|Stage)/.test(e.n) && !/FCST/.test(e.n)).sort((a, b) => b.t - a.t);
    const pick = [es[0], es[Math.floor(es.length / 10)], es[Math.floor(es.length / 3)]].filter(Boolean);
    const out = [];
    for (const e of pick) { const r = await read(o, e.n, 10); out.push(e.n + ' cat@' + (e.t ? iso(e.t).slice(0, 10) : '-') + ' => ' + (r.n ? r.last : 'none(' + r.status + ')')); }
    const yr = es.filter((e) => e.t > now - 365 * DAY).length;
    console.log('OFF2', o, 'obsSeries', es.length, 'cat<1y', yr, '|', out.join(' | '));
  }
}

async function wateryear() {
  // SNOTEL medians and Santiam stations
  const AW = 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/';
  const st = J(await get(AW + 'stations?stateCds=OR&networkCds=SNTL&hucs=1709*&returnForecastPointMetadata=false', 'application/json')) || [];
  console.log('SNTL', st.length, st.map((s) => s.stationTriplet + ' ' + s.name + ' ' + s.elevation + ' ' + s.huc + ' ' + (s.beginDate || '').slice(0, 4)).join(' | '));
  const d = J(await get(AW + 'data?stationTriplets=619:OR:SNTL,388:OR:SNTL&elements=WTEQ,PREC&duration=DAILY&beginDate=2026-12-15&endDate=2026-12-22&centralTendencyType=MEDIAN', 'application/json'));
  console.log('MED', JSON.stringify(d).slice(0, 1500));
  const d2 = J(await get(AW + 'data?stationTriplets=619:OR:SNTL&elements=WTEQ&duration=DAILY&beginDate=2026-12-20&endDate=2026-12-22&centralTendencyType=ALL', 'application/json'));
  console.log('MED2', JSON.stringify(d2).slice(0, 800));
  const nrm = J(await get(AW + 'normals?stationTriplets=619:OR:SNTL&elements=WTEQ,PREC&durations=DAILY', 'application/json'));
  console.log('NORM', JSON.stringify(nrm).slice(0, 600));
  // NRCS water supply forecasts
  const fp = J(await get(AW + 'stations?stateCds=OR&networkCds=USGS&hucs=1709*&returnForecastPointMetadata=true', 'application/json')) || [];
  const fps = fp.filter((s) => s.forecastPoint);
  console.log('FPTS', fps.length, fps.map((s) => s.stationTriplet + ' ' + s.name).join(' | ').slice(0, 2500));
  const trip = fps.slice(0, 40).map((s) => s.stationTriplet).join(',');
  const fc = J(await get(AW + 'forecasts?stationTriplets=' + trip + '&beginPublicationDate=2026-01-01&endPublicationDate=2026-12-31', 'application/json'));
  console.log('FCST', JSON.stringify(fc).slice(0, 3000));
  const fc2 = J(await get(AW + 'forecasts?stationTriplets=14178000:OR:USGS&beginPublicationDate=2026-03-01&endPublicationDate=2026-05-31', 'application/json'));
  console.log('FCST2', JSON.stringify(fc2).slice(0, 2000));
  // Open-Meteo archive: 1991-2020 daily precip at two points (size and timing)
  const t0 = Date.now();
  const om = await get('https://archive-api.open-meteo.com/v1/archive?latitude=44.72,43.62&longitude=-122.22,-122.30&start_date=1991-01-01&end_date=2026-12-22&daily=precipitation_sum&precipitation_unit=inch&timezone=America%2FLos_Angeles', 'application/json');
  const oj = J(om); console.log('OMET', om.status, om.body.length, Date.now() - t0, 'ms', oj ? (Array.isArray(oj) ? oj.length + ' pts ' + oj[0].daily.time.length + ' days last ' + oj[0].daily.time.slice(-3) + ' ' + oj[0].daily.precipitation_sum.slice(-8) : JSON.stringify(oj).slice(0, 300)) : om.body.slice(0, 300));
  // USGS daily values: unregulated inflow gauges above the reservoirs, record start
  for (const s of ['14144800', '14144900', '14145500', '14147500', '14146500', '14158500', '14158790', '14159200', '14159500', '14161100', '14161500', '14178000', '14179000', '14185000', '14185800', '14185900', '14182500', '14154500', '14152500', '14153500', '14166500', '14166200', '14181500', '14180300']) {
    const m = J(await get('https://api.waterdata.usgs.gov/ogcapi/v0/collections/monitoring-locations/items/USGS-' + s + '?f=json', 'application/json')) || {};
    const a = J(await get('https://api.waterdata.usgs.gov/ogcapi/v0/collections/daily/items?f=json&skipGeometry=true&limit=3&sortby=time&parameter_code=00060&statistic_id=00003&monitoring_location_id=USGS-' + s, 'application/json')) || {};
    const z = J(await get('https://api.waterdata.usgs.gov/ogcapi/v0/collections/daily/items?f=json&skipGeometry=true&limit=2&sortby=-time&parameter_code=00060&statistic_id=00003&monitoring_location_id=USGS-' + s, 'application/json')) || {};
    const f = (x) => ((x.features || [])[0] || { properties: {} }).properties;
    console.log('DV', s, (m.properties && m.properties.monitoring_location_name) || '-', 'area', m.properties && m.properties.drainage_area, 'first', f(a).time, f(a).value, 'last', f(z).time, f(z).value);
  }
}

(async () => { await wateryear(); await cwms(); })();

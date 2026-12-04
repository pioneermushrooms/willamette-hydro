// TEMPORARY probe (delete after use): which USGS sites publish daily values for turbidity / temp, and what a 1-year IV pull costs.
const H = require('../js/data.js');
const API = 'https://api.waterdata.usgs.gov/ogcapi/v0/collections/';
const sites = ['14145500', '14150000', '14159500'].concat(H.stations.map((s) => s.site));
const end = new Date().toISOString().slice(0, 10), start = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
async function get(u) { const t = Date.now(); const r = await fetch(u, { signal: AbortSignal.timeout(180000) }); const s = await r.text(); return { status: r.status, s, ms: Date.now() - t }; }
(async () => {
  for (const site of [...new Set(sites)]) {
    const u = API + 'daily/items?f=csv&limit=50000&monitoring_location_id=USGS-' + site + '&parameter_code=63680,00010,00060,00065&time=' + start + '/' + end + '&properties=parameter_code,statistic_id,time';
    try { const r = await get(u); const rows = r.s.split('\n').slice(1).filter(Boolean); const c = {}; rows.forEach((l) => { const f = l.split(','); const k = f[f.length - 3] + '/' + f[f.length - 2]; c[k] = (c[k] || 0) + 1; }); console.log('DV', site, r.status, JSON.stringify(c), r.ms + 'ms'); }
    catch (e) { console.log('DV', site, 'ERR', e.message); }
    try { const r = await get(API + 'time-series-metadata/items?f=json&limit=100&monitoring_location_id=USGS-' + site + '&parameter_code=63680,00010'); const j = JSON.parse(r.s); console.log('META', site, (j.features || []).map((f) => [f.properties.parameter_code, f.properties.statistic_id, f.properties.computation_period_identifier, (f.properties.begin || '').slice(0, 10), (f.properties.end || '').slice(0, 10)].join(':')).join(' ')); }
    catch (e) { console.log('META', site, 'ERR', e.message); }
  }
  for (const site of ['14150000', '14145500']) for (const p of ['63680', '00010']) {
    const u = API + 'continuous/items?f=csv&skipGeometry=true&limit=50000&monitoring_location_id=USGS-' + site + '&parameter_code=' + p + '&time=' + encodeURIComponent(new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 19) + 'Z/' + new Date().toISOString().slice(0, 19) + 'Z') + '&properties=time,value';
    try { const r = await get(u); const rows = r.s.split('\n').slice(1).filter(Boolean); console.log('IV1y', site, p, r.status, 'rows', rows.length, 'bytes', r.s.length, r.ms + 'ms', 'first', rows[0], 'last', rows[rows.length - 1]); }
    catch (e) { console.log('IV1y', site, p, 'ERR', e.message); }
  }
  for (const site of ['14150000']) {
    const u = 'https://waterservices.usgs.gov/nwis/dv/?format=json&sites=' + site + '&parameterCd=63680,00010&startDT=' + start + '&siteStatus=all';
    try { const r = await get(u); const j = JSON.parse(r.s); console.log('legacyDV', site, (j.value.timeSeries || []).map((t) => t.variable.variableCode[0].value + '/' + t.variable.options.option[0].value + ':' + t.values[0].value.length).join(' ')); } catch (e) { console.log('legacyDV ERR', e.message); }
  }
})();

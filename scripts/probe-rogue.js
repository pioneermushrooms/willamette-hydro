'use strict';
// TEMPORARY probe (delete after): Rogue config facts.
const B = 'https://cwms-data.usace.army.mil/cwms-data/';
const get = async (u, acc) => { try { const r = await fetch(u, { headers: { Accept: acc || 'application/json;version=2' }, signal: AbortSignal.timeout(120000) }); return { status: r.status, body: await r.text() }; } catch (e) { return { status: 'ERR ' + e.message, body: '' }; } };
const J = (r) => { try { return JSON.parse(r.body); } catch (e) { return null; } };
const now = Date.now(), iso = (t) => new Date(t).toISOString();
(async () => {
  for (const p of ['LOS', 'APP']) {
    const lv = J(await get(B + 'levels?office=NWDP&level-id-mask=' + encodeURIComponent(p + '.*') + '&page-size=200&unit=EN')) || {};
    const L = lv['location-levels'] || lv.levels || lv.entries || [];
    console.log('LEVELS', p, L.length, L.map((x) => (x['location-level-id'] || x.id) + '=' + (x['constant-value'] != null ? x['constant-value'] : x['seasonal-values'] ? 'seasonal' + JSON.stringify(x['seasonal-values']).slice(0, 300) : '?') + ' ' + (x['level-units-id'] || '') + ' @' + String(x['level-date'] || '').slice(0, 10)).join(' | ').slice(0, 5000));
    const c = J(await get(B + 'catalog/TIMESERIES?office=NWDP&page-size=500&like=' + encodeURIComponent('^' + p + '\\.(Elev-RuleCurve|Elev-|Stor)'))) || {};
    console.log('RULECAT', p, (c.entries || []).map((e) => e.name).join(' | '));
    for (const n of [p + '.Elev-RuleCurve.Inst.~1Day.0.CENWP-CALC']) {
      const v = J(await get(B + 'timeseries?office=NWDP&unit=ft&name=' + encodeURIComponent(n) + '&begin=' + iso(now - 8 * 864e5) + '&end=' + iso(now + 8 * 864e5))) || {};
      const vals = (v.values || []).filter((x) => x[1] != null);
      console.log('RULE', n, vals.length, vals.slice(0, 3).map((x) => iso(x[0]).slice(0, 10) + ' ' + x[1]).join(', '));
      const y = J(await get(B + 'timeseries?office=NWDP&unit=ft&name=' + encodeURIComponent(n) + '&begin=2026-01-01T00:00:00Z&end=2027-01-01T00:00:00Z&page-size=1000')) || {};
      const yv = (y.values || []).filter((x) => x[1] != null);
      console.log('RULEYR', n, yv.length, yv.filter((x, i) => i % 15 === 0).map((x) => iso(x[0]).slice(5, 10) + ':' + x[1]).join(' '));
    }
    const rs = J(await get(B + 'ratings/spec?office=NWDP&rating-id-mask=' + encodeURIComponent(p + '.*') + '&page-size=50')) || {};
    const specs = rs.specs || rs['rating-specs'] || [];
    console.log('RATINGS', p, specs.map((s) => s['rating-id'] || s.ratingId || JSON.stringify(s).slice(0, 120)).join(' | '));
  }
  // How the Willamette ref snapshot names a rating (compare)
  const rs2 = J(await get(B + 'ratings/spec?office=NWDP&rating-id-mask=' + encodeURIComponent('DET.*') + '&page-size=20')) || {};
  console.log('RATINGS DET', (rs2.specs || []).map((s) => s['rating-id']).join(' | '));
  // NWPS metadata + thresholds
  for (const lid of ['LOSO3', 'APLO3', 'EGLO3', 'RYGO3', 'GRAO3', 'AGNO3', 'APRO3', 'ARWO3', 'ELKO3', 'MLBO3']) {
    const g = J(await get('https://api.water.noaa.gov/nwps/v1/gauges/' + lid, 'application/json')) || {};
    const fc = g.flood && g.flood.categories || {};
    console.log('NWPS', lid, g.name, 'usgs=' + (g.usgsId || ''), 'lat=' + g.latitude, 'lon=' + g.longitude, 'cat:', Object.keys(fc).map((k) => k + '=' + fc[k].stage + '/' + fc[k].flow).join(','), 'pedts=' + JSON.stringify(g.pedts || {}));
  }
  // USGS: site coords, lake gage for Lost Creek, available params
  for (const s of ['14335072', '14337600', '14339000', '14359000', '14361500', '14372300', '14362000', '14366000', '14338000', '14361900', '14335040', '14335050', '14335000', '14328000', '14330000', '14335500', '14337500', '14361000', '14362250', '14360500']) {
    const m = J(await get('https://api.waterdata.usgs.gov/ogcapi/v0/collections/monitoring-locations/items/USGS-' + s + '?f=json', 'application/json')) || {};
    const pr = m.properties || {}, g = m.geometry || {};
    const l = J(await get('https://api.waterdata.usgs.gov/ogcapi/v0/collections/latest-continuous/items?f=json&skipGeometry=true&monitoring_location_id=USGS-' + s, 'application/json')) || {};
    const d = J(await get('https://api.waterdata.usgs.gov/ogcapi/v0/collections/daily/items?f=json&skipGeometry=true&limit=1&sortby=time&parameter_code=00060&statistic_id=00003&monitoring_location_id=USGS-' + s, 'application/json')) || {};
    console.log('USGS', s, pr.monitoring_location_name || '-', 'area', pr.drainage_area, 'huc', pr.hydrologic_unit_code, 'xy', JSON.stringify(g.coordinates || null), 'dvFrom', ((d.features || [])[0] || { properties: {} }).properties.time, 'latest', (l.features || []).map((f) => f.properties.parameter_code + '=' + f.properties.value + '@' + String(f.properties.time).slice(0, 16)).join(' '));
  }
  // SNOTEL + forecast points in the Rogue (HUC 171003*)
  const AW = 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/';
  const st = J(await get(AW + 'stations?stateCds=OR&hucs=171003*&returnForecastPointMetadata=true', 'application/json')) || [];
  console.log('AWDB', st.length, st.filter((s) => /SNTL|USGS|BOR/.test(s.stationTriplet)).map((s) => s.stationTriplet + ' ' + s.name + ' ' + s.elevation + ' ' + s.huc + (s.forecastPoint ? ' FP' : '') + ' ' + String(s.beginDate).slice(0, 4) + '-' + String(s.endDate).slice(0, 4)).join(' | '));
  const st2 = J(await get(AW + 'stations?stateCds=CA&hucs=171003*&networkCds=SNTL', 'application/json')) || [];
  console.log('AWDB-CA', st2.map((s) => s.stationTriplet + ' ' + s.name + ' ' + s.elevation + ' ' + s.huc).join(' | '));
  // HUC8 outlines via NLDI / WBD
  for (const h of ['17100307', '17100308', '17100309', '17100310']) {
    const r = await get('https://hydro.nationalmap.gov/arcgis/rest/services/wbd/MapServer/4/query?where=huc8%3D%27' + h + '%27&outFields=huc8,name,areasqkm&returnGeometry=false&f=json', 'application/json');
    console.log('WBD', h, r.status, r.body.slice(0, 200));
  }
  const nl = await get('https://api.water.usgs.gov/nldi/linked-data/nwissite/USGS-14361500/basin?simplified=true&splitCatchment=false', 'application/json');
  console.log('NLDI', nl.status, nl.body.length, nl.body.slice(0, 150));
})();

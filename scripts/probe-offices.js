'use strict';
// TEMPORARY probe (delete after): which CWMS offices publish public time series, and the Rogue projects / gauges.
const B = 'https://cwms-data.usace.army.mil/cwms-data/';
const get = async (u, acc) => { try { const r = await fetch(u, { headers: { Accept: acc || 'application/json;version=2' }, signal: AbortSignal.timeout(120000) }); return { status: r.status, body: await r.text() }; } catch (e) { return { status: 'ERR ' + e.message, body: '' }; } };
const J = (r) => { try { return JSON.parse(r.body); } catch (e) { return null; } };
const DAY = 864e5, now = Date.now(), iso = (t) => new Date(t).toISOString();

async function catalogAll(office, like, maxPages) {
  let page = null, n = 0, out = [];
  for (let p = 0; p < maxPages; p++) {
    const u = B + 'catalog/TIMESERIES?office=' + office + '&page-size=5000&include-extents=true' + (like ? '&like=' + encodeURIComponent(like) : '') + (page ? '&page=' + encodeURIComponent(page) : '');
    const r = await get(u), j = J(r);
    if (!j) return { err: r.status + ' ' + r.body.slice(0, 120), out, total: null, truncated: false };
    out = out.concat(j.entries || []); n++;
    if (!j['next-page']) return { out, total: j.total, truncated: false };
    page = j['next-page'];
  }
  return { out, total: null, truncated: true };
}
const latest = (e) => Math.max.apply(null, (e.extents || []).map((x) => Date.parse(x['latest-time']) || 0).concat([0]));

async function offices() {
  const r = await get(B + 'offices?has-data=true'), j = J(r) || [];
  const list = (Array.isArray(j) ? j : j.offices || []).map((o) => o.name || o.id || o);
  console.log('OFFICES', r.status, list.length, list.join(' '));
  const pick = ['NWDP', 'NWDM', 'NWW', 'NWS', 'NWO', 'NWK', 'SPK', 'SPL', 'SPA', 'SWT', 'SWF', 'SWL', 'SWG', 'MVK', 'MVS', 'MVP', 'MVR', 'MVM', 'MVN', 'LRN', 'LRP', 'LRH', 'LRL', 'LRB', 'LRC', 'LRE', 'SAM', 'SAS', 'SAW', 'SAJ', 'SAC', 'NAB', 'NAE', 'NAN', 'NAO', 'NAP', 'POA', 'POH', 'CWMS', 'HQ'];
  const set = list.length ? Array.from(new Set(pick.filter((p) => list.indexOf(p) >= 0).concat(list))) : pick;
  for (const o of set) {
    const c = await catalogAll(o, null, 8);
    const fresh = c.out.filter((e) => latest(e) > now - 7 * DAY);
    const loc = J(await get(B + 'catalog/LOCATIONS?office=' + o + '&page-size=1')) || {};
    const lv = J(await get(B + 'levels?office=' + o + '&page-size=5')) || {};
    const rt = J(await get(B + 'ratings/spec?office=' + o + '&page-size=5')) || {};
    const locs = {}; fresh.forEach((e) => { const l = e.name.split('.')[0]; locs[l] = (locs[l] || 0) + 1; });
    const top = Object.keys(locs).sort((a, b) => locs[b] - locs[a]).slice(0, 8);
    const kinds = {}; fresh.forEach((e) => { const p = e.name.split('.')[1].split('-')[0]; kinds[p] = (kinds[p] || 0) + 1; });
    console.log('OFF', o, 'ts', c.out.length + (c.truncated ? '+' : ''), 'total', c.total, 'fresh7d', fresh.length, 'freshLocs', Object.keys(locs).length,
      'locs', loc.total, 'levels', (lv['level-values'] || lv.levels || lv.entries || []).length ? 'yes' : 'no', 'ratings', (rt.specs || rt['rating-specs'] || []).length ? 'yes' : 'no',
      'kinds', JSON.stringify(kinds).slice(0, 200), 'sample', top.join(','), c.err || '');
  }
}

async function rogue() {
  // Locations matching the Rogue projects
  for (const like of ['LOS', 'LCR', 'APP', 'APG', 'JESS', 'GRP', 'GRANTS', 'DODGE', 'AGNESS', 'RAYGOLD', 'ELK', 'ROGUE']) {
    const r = J(await get(B + 'catalog/LOCATIONS?office=NWDP&page-size=50&like=' + encodeURIComponent('^' + like)));
    const e = ((r && r.entries) || []).map((x) => x.name + (x['public-name'] ? ' (' + x['public-name'] + ')' : '') + (x['long-name'] ? ' [' + x['long-name'] + ']' : ''));
    if (e.length) console.log('LOC', like, e.slice(0, 15).join(' | '));
  }
  const r2 = J(await get(B + 'catalog/LOCATIONS?office=NWDP&page-size=5000')) || {};
  const hit = (r2.entries || []).filter((x) => /rogue|lost creek|applegate|jess|grants pass|agness|gold ray|eagle point|dodge|mcleod|elk creek|medford|central point/i.test([x['public-name'], x['long-name'], x.description].join(' ')));
  console.log('LOCHITS', hit.length, hit.slice(0, 40).map((x) => x.name + ' = ' + (x['public-name'] || '') + ' / ' + (x['long-name'] || '')).join(' | '));
  const ids = Array.from(new Set(hit.map((x) => x.name.split('-')[0]).concat(['LOS', 'APP'])));
  for (const id of ids.slice(0, 25)) {
    const c = await catalogAll('NWDP', '^' + id + '[.-]', 2);
    if (!c.out.length) continue;
    console.log('TS', id, c.out.length, c.out.slice(0, 60).map((e) => e.name + ' @' + (latest(e) ? iso(latest(e)).slice(0, 16) : '-')).join(' | '));
    // One recent value read for pool / inflow / outflow / temp / TDG
    for (const re of [/^[^.]+\.Elev[^.]*\.Inst\.15Minutes/, /^[^.]+\.Elev[^.]*\.Inst\.1Hour/, /\.Flow-In\./, /\.Flow-Out\./, /\.Flow\.Inst/, /\.Temp-Water/, /\.%-Saturation-TDG|TDG/, /\.Stage\.Inst/]) {
      const e = c.out.filter((x) => re.test(x.name)).sort((a, b) => latest(b) - latest(a))[0];
      if (!e) continue;
      const v = J(await get(B + 'timeseries?office=NWDP&name=' + encodeURIComponent(e.name) + '&begin=' + iso(now - 3 * DAY) + '&end=' + iso(now))) || {};
      const vals = (v.values || []).filter((x) => x[1] != null);
      console.log('VAL', e.name, vals.length, vals.length ? iso(vals[vals.length - 1][0]).slice(0, 16) + ' ' + vals[vals.length - 1][1] + ' ' + (v.units || '') : '');
    }
  }
  // NWPS gauges in the Rogue
  const g = J(await get('https://api.water.noaa.gov/nwps/v1/gauges?bbox.xmin=-124.3&bbox.ymin=41.9&bbox.xmax=-122.2&bbox.ymax=42.9&srid=EPSG_4326', 'application/json')) || {};
  console.log('NWPS', (g.gauges || []).length, (g.gauges || []).map((x) => x.lid + ' ' + x.name + ' usgs=' + (x.usgsId || '') + ' fcst=' + (x.pedts && x.pedts.forecast ? 'y' : 'n') + ' st=' + (x.status && x.status.observed ? x.status.observed.primary + x.status.observed.primaryUnit + '@' + x.status.observed.validTime : '')).join(' | '));
  // USGS gauges (new API): latest values
  for (const s of ['14335072', '14337500', '14337600', '14338000', '14339000', '14359000', '14361500', '14362000', '14361900', '14366000', '14372300', '14330000']) {
    const m = J(await get('https://api.waterdata.usgs.gov/ogcapi/v0/collections/monitoring-locations/items/USGS-' + s + '?f=json', 'application/json')) || {};
    const l = J(await get('https://api.waterdata.usgs.gov/ogcapi/v0/collections/latest-continuous/items?f=json&skipGeometry=true&monitoring_location_id=USGS-' + s, 'application/json')) || {};
    const pv = ((l.features) || []).map((f) => f.properties.parameter_code + '=' + f.properties.value + '@' + String(f.properties.time).slice(0, 16)).join(' ');
    console.log('USGS', s, (m.properties && m.properties.monitoring_location_name) || '-', pv);
  }
}

(async () => { await rogue(); await offices(); })();

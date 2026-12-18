// Temporary probe: control-point flood thresholds (NWPS) and 12 years of USGS daily mean / max flow.
const fs = require('fs'), zlib = require('zlib');
const CP = { jasper: ['14152000', 'JASO3'], goshen: ['14157500', 'GOSO3'], vida: ['14162500', 'VIDO3'], harrisburg: ['14166000', 'HARO3'],
  albany: ['14174000', 'ALBO3'], salem: ['14191000', 'SLMO3'], jefferson: ['14189000', 'JFFO3'], mehama: ['14183000', 'MEHO3'] };
const get = async (u, tries = 4) => { for (let i = 0; i < tries; i++) { try { const r = await fetch(u, { headers: { 'user-agent': 'willamette-hydro probe' } }); if (r.ok) return await r.text(); console.log('HTTP ' + r.status + ' ' + u); } catch (e) { console.log('ERR ' + e.message + ' ' + u); } await new Promise((s) => setTimeout(s, 3000 * (i + 1))); } return null; };
(async () => {
  const out = { fetched: new Date().toISOString(), sites: {} };
  for (const id of Object.keys(CP)) {
    const [site, lid] = CP[id], o = out.sites[id] = { site, lid };
    const g = await get('https://api.water.noaa.gov/nwps/v1/gauges/' + lid);
    if (g) { try { const j = JSON.parse(g); o.flood = j.flood && { categories: j.flood.categories, stageUnits: j.flood.stageUnits, flowUnits: j.flood.flowUnits }; o.name = j.name; } catch (e) { o.err = e.message; } }
    const rt = await get('https://api.water.noaa.gov/nwps/v1/gauges/' + lid + '/ratings?limit=10000');
    if (rt) { try { const j = JSON.parse(rt); const d = j.data || j; o.rating = Array.isArray(d) ? d.map((x) => [x.stage, x.flow]) : null; } catch (e) { o.ratingErr = rt.slice(0, 200); } }
    for (const [stat, key] of [['00003', 'mean'], ['00001', 'max']]) {
      const t = await get('https://waterservices.usgs.gov/nwis/dv/?format=json&sites=' + site + '&parameterCd=00060&statCd=' + stat + '&startDT=2014-09-20&endDT=2026-12-17');
      if (!t) continue;
      try { const j = JSON.parse(t), ts = j.value.timeSeries[0]; const v = ts ? ts.values[0].value : []; o[key] = { d0: v.length ? v[0].dateTime.slice(0, 10) : null, v: v.map((x) => { const n = +x.value; return n < 0 ? null : n; }), dates: v.map((x) => x.dateTime.slice(0, 10)) }; } catch (e) { o[key + 'Err'] = e.message; }
    }
    console.log(id, site, lid, 'cats', JSON.stringify(o.flood && o.flood.categories), 'rating', o.rating ? o.rating.length : o.ratingErr, 'mean', o.mean ? o.mean.v.length : '-', 'max', o.max ? o.max.v.length : '-');
  }
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync('out/control-points.json.gz', zlib.gzipSync(JSON.stringify(out)));
})();

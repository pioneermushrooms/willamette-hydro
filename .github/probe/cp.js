// Temporary probe -> data/schedule/control-points.json.gz: NWS flood thresholds (NWPS) and USGS daily mean / daily max
// (from instantaneous values) at the schedule's control points, 2014-2026.
const fs = require('fs'), zlib = require('zlib');
const CP = { jasper: ['14152000', 'JASO3'], goshen: ['14157500', 'GOSO3'], vida: ['14162500', 'VIDO3'], harrisburg: ['14166000', 'HARO3'],
  albany: ['14174000', 'ALBO3'], salem: ['14191000', 'SLMO3'], jefferson: ['14189000', 'JFFO3'], mehama: ['14183000', 'MEHO3'] };
const get = async (u, tries = 6) => { for (let i = 0; i < tries; i++) { try { const r = await fetch(u, { headers: { 'user-agent': 'willamette-hydro probe' } }); if (r.ok) return await r.text(); console.log('HTTP ' + r.status + ' ' + u); } catch (e) { console.log('ERR ' + e.message + ' ' + u); } await new Promise((s) => setTimeout(s, 4000 * (i + 1))); } return null; };
const day = (iso) => new Date(Date.parse(iso) - 8 * 3600e3).toISOString().slice(0, 10);
(async () => {
  const out = { src: 'NWPS flood categories; USGS daily mean (dv 00003) and daily max of instantaneous values (iv), Pacific standard days', fetched: new Date().toISOString(), sites: {} };
  for (const id of Object.keys(CP)) {
    const [site, lid] = CP[id], o = out.sites[id] = { site, lid, mean: {}, max: {} };
    const g = await get('https://api.water.noaa.gov/nwps/v1/gauges/' + lid);
    if (g) { try { const c = JSON.parse(g).flood.categories; o.cats = {}; Object.keys(c).forEach((k) => { o.cats[k] = { stage: c[k].stage, flow: c[k].flow > 0 && c[k].flow < 1000 ? c[k].flow * 1000 : c[k].flow }; }); } catch (e) { o.catsErr = e.message; } }
    const t = await get('https://waterservices.usgs.gov/nwis/dv/?format=json&sites=' + site + '&parameterCd=00060&statCd=00003&startDT=2014-09-20&endDT=2026-12-17');
    if (t) { try { const ts = JSON.parse(t).value.timeSeries[0]; (ts ? ts.values[0].value : []).forEach((x) => { const v = +x.value; if (v >= 0) o.mean[x.dateTime.slice(0, 10)] = v; }); } catch (e) { o.meanErr = e.message; } }
    for (let y = 2014; y <= 2026; y++) {
      for (const [a, b] of [[y + '-01-01', y + '-06-30'], [y + '-07-01', y + '-12-31']]) {
        if (a > '2026-12-17') continue;
        const tx = await get('https://waterservices.usgs.gov/nwis/iv/?format=json&sites=' + site + '&parameterCd=00060&startDT=' + a + '&endDT=' + b);
        if (!tx) { console.log('missing ' + site + ' ' + a); continue; }
        try { const ts = JSON.parse(tx).value.timeSeries[0]; (ts ? ts.values[0].value : []).forEach((x) => { const v = +x.value; if (!(v >= 0)) return; const d = day(x.dateTime); if (o.max[d] == null || v > o.max[d]) o.max[d] = v; }); } catch (e) { console.log('parse ' + site + ' ' + a + ' ' + e.message); }
      }
    }
    console.log(id, site, JSON.stringify(o.cats), 'mean days', Object.keys(o.mean).length, 'max days', Object.keys(o.max).length);
  }
  fs.writeFileSync('data/schedule/control-points.json.gz', zlib.gzipSync(JSON.stringify(out)));
})();

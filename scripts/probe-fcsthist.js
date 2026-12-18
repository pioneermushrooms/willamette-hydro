'use strict';
const get = async (u) => { try { const r = await fetch(u, { signal: AbortSignal.timeout(90000) }); return { status: r.status, body: await r.text() }; } catch (e) { return { status: 'ERR ' + e.message, body: '' }; } };
const IDS = /\b(LOPO3|HCRO3|DEXO3|FALO3|COTO3|DORO3|CGRO3|BLUO3|FRNO3|DETO3|BCLO3|GPRO3|FOSO3|JASO3|GOSO3|VIDO3|HARO3|ALBO3|SLMO3|JFFO3|MEHO3)\b/g;
(async () => {
  // RVF products by NWRFC over the years: which PILs, which forecast IDs, Willamette ids and PE codes
  for (const d of ['2014-01-15', '2016-01-15', '2018-01-15', '2020-01-15', '2022-01-15', '2024-01-15', '2025-12-01']) {
    const L = await get('https://mesonet.agron.iastate.edu/api/1/nws/afos/list.json?cccc=KPTR&date=' + d), pils = {};
    try { (JSON.parse(L.body).data || []).forEach((x) => { pils[x.pil] = (pils[x.pil] || 0) + 1; }); } catch (e) { /* */ }
    const rv = Object.keys(pils).filter((p) => /^RV|^RR|^HYD|^FOP/.test(p));
    let line = '## ' + d + ' KPTR pils: ' + rv.map((p) => p + '×' + pils[p]).join(' ');
    for (const pil of rv.filter((p) => /^RV/.test(p))) {
      const r = await get('https://mesonet.agron.iastate.edu/cgi-bin/afos/retrieve.py?pil=' + pil + '&sdate=' + d + '&edate=' + d.slice(0, 8) + String(+d.slice(8) + 1).padStart(2, '0') + '&fmt=text&limit=50');
      const fid = Array.from(new Set((r.body.match(/FORECAST ID IS (\S+)/g) || []).map((x) => x.split(' ').pop()))), ids = Array.from(new Set(r.body.match(IDS) || []));
      line += '\n   ' + pil + ': ' + r.body.length + ' B, forecast ids ' + fid.join(',') + ' | Willamette: ' + ids.sort().join(' ');
      const m = /\.ER (SLMO3|LOPO3|HARO3|DETO3)[^\n]*\n(?:\.E\d+[^\n]*\n){0,3}/.exec(r.body); if (m) line += '\n' + m[0];
    }
    console.log(line);
  }
  const t = await get('https://www.nwrfc.noaa.gov/misc/downloads/control.php?getjson=1');
  console.log('## NWRFC downloads control.json ' + t.status + ' ' + t.body.length + ' B\n' + t.body.slice(0, 2500));
  const ll = 'latitude=44.13&longitude=-122.24';
  for (const d of ['2023-01-15', '2023-06-01', '2023-12-01', '2024-01-02']) {
    const r = await get('https://previous-runs-api.open-meteo.com/v1/forecast?' + ll + '&hourly=precipitation_previous_day1,precipitation_previous_day5&start_date=' + d + '&end_date=' + d);
    try { const h = JSON.parse(r.body).hourly; console.log('## OM previous-runs ' + d + ': d1 ' + h.precipitation_previous_day1.filter((x) => x != null).length + '/24, d5 ' + h.precipitation_previous_day5.filter((x) => x != null).length + '/24'); } catch (e) { console.log('## OM ' + d + ' ' + r.body.slice(0, 150)); }
  }
  for (const d of ['2016-01-15', '2019-01-15', '2021-03-01']) {
    const r = await get('https://historical-forecast-api.open-meteo.com/v1/forecast?' + ll + '&hourly=precipitation&start_date=' + d + '&end_date=' + d);
    try { const h = JSON.parse(r.body).hourly; console.log('## OM historical-forecast ' + d + ': ' + h.precipitation.filter((x) => x != null).length + '/24'); } catch (e) { console.log('## OM hf ' + d + ' ' + r.body.slice(0, 150)); }
  }
})();

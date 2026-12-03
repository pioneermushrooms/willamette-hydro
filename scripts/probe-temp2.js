// TEMPORARY probe (delete after use): per-site daily water temperature for the below-dam gauges.
const fs = require('fs'), zlib = require('zlib');
const out = { dv: {}, notes: [] };
const getJ = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(r.status + ' ' + (await r.text()).slice(0, 200)); return r.json(); };
(async () => {
  for (const site of ['14145500', '14149011', '14150000', '14151000', '14152000', '14153500', '14155500', '14157500', '14159500', '14162200', '14169000', '14180520', '14181500', '14183000', '14186200', '14186700', '14187200', '14187500']) {
    try {
      const j = await getJ('https://waterservices.usgs.gov/nwis/dv/?format=json&siteStatus=all&parameterCd=00010&statCd=00001,00002,00003&startDT=2025-12-01&endDT=2026-12-02&sites=' + site);
      (j.value.timeSeries || []).forEach((ts) => {
        const st = ((ts.variable.options.option || []).find((o) => o.optionCode) || {}).optionCode, vals = ts.values[0].value.filter((x) => +x.value > -999);
        out.dv[site + ':' + st] = { name: ts.sourceInfo.siteName, d: vals.map((x) => x.dateTime.slice(0, 10)), v: vals.map((x) => +x.value) };
      });
      console.log('dv', site, (j.value.timeSeries || []).map((ts) => ((ts.variable.options.option || []).find((o) => o.optionCode) || {}).optionCode + ':' + ts.values[0].value.length).join(' '));
    } catch (e) { console.log('dv', site, 'ERR', e.message); }
  }
  fs.mkdirSync('probe-out', { recursive: true });
  fs.writeFileSync('probe-out/temp2.json.gz', zlib.gzipSync(JSON.stringify(out)));
})();

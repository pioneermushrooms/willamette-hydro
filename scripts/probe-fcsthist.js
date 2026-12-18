'use strict';
const get = async (u) => { try { const r = await fetch(u, { signal: AbortSignal.timeout(60000) }); return { status: r.status, body: await r.text() }; } catch (e) { return { status: 'ERR ' + e.message, body: '' }; } };
const IDS = /\b(LOPO3|HCRO3|DEXO3|FALO3|COTO3|DORO3|CGRO3|BLUO3|FRNO3|DETO3|BCLO3|GPRO3|FOSO3|JASO3|GOSO3|VIDO3|HARO3|ALBO3|SLMO3|JFFO3|MEHO3)\b/g;
(async () => {
  for (const d of ['2012-01-18', '2015-12-08', '2019-02-25', '2025-12-01']) {
    const r = await get('https://mesonet.agron.iastate.edu/cgi-bin/afos/retrieve.py?pil=FOPNW&sdate=' + d + '&edate=' + d.slice(0, 8) + String(+d.slice(8) + 1).padStart(2, '0') + '&fmt=text&limit=30');
    const ids = new Set((r.body.match(IDS) || [])), heads = (r.body.match(/^[A-Z]{4}\d\d KPTR \d{6}.*$/gm) || []).length;
    console.log('## FOPNW ' + d + ' → ' + r.status + ' ' + r.body.length + ' B, products ' + heads + ', ids: ' + Array.from(ids).sort().join(' '));
    const m = /(\.[AEB]R? (SLMO3|LOPO3|HARO3)[^\n]*\n(?:[^\n]*\n){0,8})/.exec(r.body); if (m) console.log(m[1].slice(0, 900));
  }
  const l = await get('https://mesonet.agron.iastate.edu/cgi-bin/afos/retrieve.py?pil=FOPNW&sdate=2015-12-08&edate=2015-12-09&fmt=text&limit=1');
  console.log('## one FOPNW product head:\n' + l.body.slice(0, 1500));
  for (const pil of ['RVFPH', 'RVFPTR']) { const r = await get('https://mesonet.agron.iastate.edu/cgi-bin/afos/retrieve.py?pil=' + pil + '&sdate=2025-12-01&edate=2025-12-02&fmt=text&limit=2'); console.log('## ' + pil + ' → ' + r.body.length + ' B ids ' + Array.from(new Set(r.body.match(IDS) || [])).join(' ') + '\n' + r.body.slice(0, 400)); }
  const dl = await get('https://www.nwrfc.noaa.gov/misc/downloads/downloads.js?version=20250605v1');
  console.log('## NWRFC downloads.js ' + dl.body.length + ' B; urls: ' + Array.from(new Set(dl.body.match(/["'](\/?[a-z_\/.-]*\.(?:cgi|php|csv|txt|py)[^"']*)["']/gi) || [])).slice(0, 25).join(' '));
  console.log(dl.body.slice(0, 1500));
  const ll = 'latitude=44.13&longitude=-122.24';
  for (const u of ['https://historical-forecast-api.open-meteo.com/v1/forecast?' + ll + '&hourly=precipitation&start_date=2021-12-01&end_date=2021-12-02',
    'https://previous-runs-api.open-meteo.com/v1/forecast?' + ll + '&hourly=precipitation_previous_day1,precipitation_previous_day3&start_date=2022-06-01&end_date=2022-06-02',
    'https://previous-runs-api.open-meteo.com/v1/forecast?' + ll + '&hourly=precipitation_previous_day1,precipitation_previous_day5&start_date=2024-02-01&end_date=2024-02-02']) {
    const r = await get(u); try { const j = JSON.parse(r.body), h = j.hourly; console.log('## OM ' + u.split('?')[0].split('//')[1].split('.')[0] + ' ' + u.match(/start_date=[\d-]+/)[0] + ': ' + Object.keys(h).filter((k) => k !== 'time').map((k) => k + ' nonnull ' + h[k].filter((x) => x != null).length + '/' + h[k].length + ' sum ' + h[k].reduce((a, b) => a + (b || 0), 0).toFixed(1)).join('; ')); } catch (e) { console.log(r.body.slice(0, 200)); }
  }
})();

// Temporary probe: historical issued-forecast sources (NWRFC, IEM NWS text archive, Open-Meteo archives).
'use strict';
const get = async (u, txt) => { try { const r = await fetch(u, { signal: AbortSignal.timeout(40000) }); const b = await r.text(); return { ok: r.ok, status: r.status, body: b }; } catch (e) { return { ok: false, status: 'ERR ' + e.message, body: '' }; } };
const show = (label, r, n) => console.log('## ' + label + ' → ' + r.status + ' ' + r.body.length + ' B\n' + r.body.slice(0, n || 600).replace(/\n{3,}/g, '\n\n'));
(async () => {
  // NWRFC
  show('NWRFC downloads index', await get('https://www.nwrfc.noaa.gov/misc/downloads/'), 1500);
  show('NWRFC textPlot LOPO3 QI', await get('https://www.nwrfc.noaa.gov/station/flowplot/textPlot.cgi?id=LOPO3&pe=QI'), 400);
  show('NWRFC flowplot archive guess', await get('https://www.nwrfc.noaa.gov/station/flowplot/textPlot.cgi?id=LOPO3&pe=QI&issue=2025-12-01'), 300);
  show('NWRFC hydrologic forecast archive page', await get('https://www.nwrfc.noaa.gov/forecast/'), 800);
  // IEM AFOS product lists: what NWRFC (KPTR) and WFO Portland (KPQR) issued on a day
  for (const [cccc, d] of [['KPTR', '2016-01-15'], ['KPTR', '2025-12-01'], ['KPQR', '2016-01-15'], ['KPQR', '2025-12-01']]) {
    const r = await get('https://mesonet.agron.iastate.edu/api/1/nws/afos/list.json?cccc=' + cccc + '&date=' + d);
    try { const j = JSON.parse(r.body), pils = {}; (j.data || []).forEach((x) => { pils[x.pil] = (pils[x.pil] || 0) + 1; }); console.log('## IEM list ' + cccc + ' ' + d + ': ' + Object.keys(pils).sort().map((p) => p + '×' + pils[p]).join(' ')); } catch (e) { show('IEM list ' + cccc + ' ' + d, r, 300); }
  }
  for (const pil of ['RVFPTR', 'RVFPQR', 'HYDPTR', 'RVDPTR', 'RRMPTR', 'FFGPTR']) {
    for (const d of ['2015-12-08', '2025-12-01']) {
      const r = await get('https://mesonet.agron.iastate.edu/cgi-bin/afos/retrieve.py?pil=' + pil + '&sdate=' + d + '&edate=' + d.slice(0, 8) + String(+d.slice(8) + 1).padStart(2, '0') + '&fmt=text&limit=3');
      const hit = /HARO3|SLMO3|ALBO3|JFFO3|MEHO3|JASO3|GOSO3|VIDO3|LOPO3|DETO3/.exec(r.body);
      console.log('## IEM ' + pil + ' ' + d + ' → ' + r.status + ' ' + r.body.length + ' B, Willamette ids: ' + (hit ? 'yes (' + hit[0] + ')' : 'no'));
      if (hit) { const i = r.body.indexOf(hit[0]); console.log(r.body.slice(Math.max(0, i - 300), i + 700)); }
    }
  }
  // Open-Meteo archives (basin point near Cougar)
  const ll = 'latitude=44.13&longitude=-122.24';
  show('OM historical-forecast 2021-06', await get('https://historical-forecast-api.open-meteo.com/v1/forecast?' + ll + '&hourly=precipitation&start_date=2021-06-01&end_date=2021-06-02'), 300);
  show('OM historical-forecast 2022-01', await get('https://historical-forecast-api.open-meteo.com/v1/forecast?' + ll + '&hourly=precipitation&start_date=2022-01-01&end_date=2022-01-02'), 300);
  show('OM previous-runs 2024-02', await get('https://previous-runs-api.open-meteo.com/v1/forecast?' + ll + '&hourly=precipitation,precipitation_previous_day1,precipitation_previous_day3,precipitation_previous_day5&start_date=2024-02-01&end_date=2024-02-02'), 500);
  show('OM previous-runs 2022-06', await get('https://previous-runs-api.open-meteo.com/v1/forecast?' + ll + '&hourly=precipitation_previous_day1&start_date=2022-06-01&end_date=2022-06-02'), 300);
  show('OM single-runs', await get('https://single-runs-api.open-meteo.com/v1/forecast?' + ll + '&hourly=precipitation&models=gfs_seamless&run=2024-02-01T00:00'), 300);
})();

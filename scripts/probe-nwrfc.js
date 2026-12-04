// TEMPORARY probe (delete after use): NWRFC verification page, download types, xml numdays.
(async () => {
  const get = async (u) => { const r = await fetch(u, { headers: { 'User-Agent': 'willamette-hydro probe (GitHub Actions)' } }); return [r.status, await r.text()]; };
  let [s, t] = await get('https://www.nwrfc.noaa.gov/verification/verify_table.cgi?id=LOPO3');
  console.log('=== verify_table', s, t.length, t.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 1500));
  [s, t] = await get('https://www.nwrfc.noaa.gov/misc/downloads/');
  console.log('=== download types', [...new Set((t.match(/type=[a-z_]+/g) || []))].join(' '));
  for (const ty of ['river_forecast', 'deterministic', 'forecast', 'rvf', 'archive']) { const m = t.match(new RegExp('[^>]{0,80}' + ty + '[^<]{0,80}', 'gi')); if (m) console.log(' ', ty, ':', m.slice(0, 4).join(' || ')); }
  [s, t] = await get('https://www.nwrfc.noaa.gov/xml/xml.cgi?id=LOPO3&pe=QI&dtype=b&numdays=60');
  const fc = (t.match(/<forecastValue[\s\S]*?<\/forecastValue>/g) || []), obs = (t.match(/<observedValue[\s\S]*?<\/observedValue>/g) || []);
  console.log('=== xml numdays=60', s, t.length, 'obs', obs.length, 'fcst', fc.length, 'first fcst', (fc[0] || '').replace(/\s+/g, ' ').slice(0, 300), 'issue tags', (t.match(/<[a-zA-Z]*[iI]ssue[^>]*>[^<]*/g) || []).slice(0, 3).join(' | '));
  [s, t] = await get('https://www.nwrfc.noaa.gov/misc/downloads/index.php?type=deterministic_forecasts&sortby=date&sortasc=false&filter=LOP');
  console.log('=== deterministic list', s, t.length, t.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 800));
})();

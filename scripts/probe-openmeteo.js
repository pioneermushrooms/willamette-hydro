// TEMPORARY probe (delete after use): archived model freezing level over the McKenzie, late-Nov 2026 storm.
(async () => {
  for (const host of ['historical-forecast-api.open-meteo.com', 'api.open-meteo.com']) {
    const u = 'https://' + host + '/v1/forecast?latitude=44.13,43.98&longitude=-122.25,-122.05&hourly=freezing_level_height,precipitation&start_date=2026-11-24&end_date=2026-11-29&timezone=GMT';
    try { const r = await fetch(u); const j = await r.json(); const a = Array.isArray(j) ? j : [j];
      a.forEach((p, k) => { const fz = p.hourly.freezing_level_height, pr = p.hourly.precipitation; const wet = fz.filter((x, i) => pr[i] > 0.5 && x != null).map((x) => x * 3.28084).sort((x, y) => x - y);
        console.log('== ' + host + ' pt' + k, 'units', JSON.stringify(p.hourly_units), 'wet hours', wet.length, 'fz ft p10/median/p90', Math.round(wet[Math.floor(wet.length * 0.1)]), Math.round(wet[wet.length >> 1]), Math.round(wet[Math.floor(wet.length * 0.9)])); });
    } catch (e) { console.log('== ' + host + ' ERR ' + e.message); }
  }
})();

// TEMPORARY probe (delete after use): Open-Meteo freezing_level_height units with and without imperial units.
(async () => {
  const B = 'https://api.open-meteo.com/v1/forecast?latitude=43.80,44.2&longitude=-122.55,-122.0&hourly=freezing_level_height,temperature_2m&timeformat=unixtime&timezone=GMT&forecast_days=1';
  for (const [lab, q] of [['imperial (as weather.js)', '&precipitation_unit=inch&temperature_unit=fahrenheit&wind_speed_unit=mph'], ['metric (no unit params)', ''], ['inch only', '&precipitation_unit=inch'], ['fahrenheit only', '&temperature_unit=fahrenheit']]) {
    const r = await fetch(B + q); const j = await r.json(); const a = Array.isArray(j) ? j : [j];
    console.log('== ' + lab, a.map((p) => 'units ' + JSON.stringify(p.hourly_units) + ' fz[0..3] ' + p.hourly.freezing_level_height.slice(0, 4).join(',') + ' T ' + p.hourly.temperature_2m.slice(0, 2).join(',') + ' elev ' + p.elevation).join(' || '));
  }
  // single-point request as in weather.js ~337
  const r = await fetch('https://api.open-meteo.com/v1/forecast?latitude=44.2&longitude=-122.0&hourly=precipitation,freezing_level_height,temperature_2m&precipitation_unit=inch&temperature_unit=fahrenheit&wind_speed_unit=mph&timeformat=unixtime&timezone=GMT&past_days=3&forecast_days=3');
  const j = await r.json(); console.log('== single point', JSON.stringify(j.hourly_units), j.hourly.freezing_level_height.slice(0, 4).join(','));
})();

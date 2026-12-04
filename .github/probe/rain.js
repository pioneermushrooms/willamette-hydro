// Temporary probe: Open-Meteo rain for the backtest year at the basin points of js/weather.js, 6-hourly per project.
// previous-runs API: precipitation as forecast 0..4 days before (honest hindcast); historical-forecast; ERA5 archive.
const W = require('../../js/weather.js');
const B = W.BASINS, codes = Object.keys(B);
const lat = [], lon = [];
codes.forEach((c) => B[c].pts.forEach((p) => { lat.push(p[0]); lon.push(p[1]); }));
const range = [['2025-11-15', '2026-03-31'], ['2026-04-01', '2026-07-31'], ['2026-08-01', '2026-12-02']];
const skip = { 'prev 2025-11-15': true };
const SIX = 6 * 3600;
async function get(url) { const r = await fetch(url); const t = await r.text(); if (!r.ok) throw new Error(r.status + ' ' + t.slice(0, 200)); return JSON.parse(t); }
function sixHourly(arr, vars) {   // arr: one result per point -> { CODE: { t0, v: { var: [...] } } }
  const out = {}; let k = 0;
  codes.forEach((c) => {
    const parts = arr.slice(k, k + B[c].pts.length); k += B[c].pts.length;
    const h = parts[0].hourly, n = h.time.length, res = {};
    vars.forEach((name) => {
      const sumLike = /precip|rain|snow/.test(name), o = [];
      for (let i = 0; i < n; i += 6) {
        let s = 0, m = 0;
        for (let j = i; j < Math.min(n, i + 6); j++) parts.forEach((p) => { const v = p.hourly[name] && p.hourly[name][j]; if (v != null && isFinite(v)) { s += +v; m++; } });
        o.push(m ? Math.round((sumLike ? s / parts.length : s / m) * 1000) / 1000 : null);
      }
      res[name] = o;
    });
    out[c] = { t0: h.time[0] * 1000, step: SIX * 1000, v: res };
  });
  return out;
}
(async () => {
  const pts = 'latitude=' + lat.join(',') + '&longitude=' + lon.join(',');
  const apis = [
    ['prev', 'https://previous-runs-api.open-meteo.com/v1/forecast', 'precipitation,precipitation_previous_day1,precipitation_previous_day2,precipitation_previous_day3,precipitation_previous_day4,freezing_level_height,freezing_level_height_previous_day2,temperature_2m'],
    ['era5', 'https://archive-api.open-meteo.com/v1/archive', 'precipitation,temperature_2m']
  ];
  for (const [key, base, vars] of apis) for (const [a, b] of range) {
    if (skip[key + ' ' + a]) continue;
    console.log('START ' + key + ' ' + a + ' ' + new Date().toISOString());
    const url = base + '?' + pts + '&hourly=' + vars + '&precipitation_unit=inch&temperature_unit=fahrenheit&timeformat=unixtime&timezone=GMT&start_date=' + a + '&end_date=' + b;
    try { const j = await get(url); const arr = Array.isArray(j) ? j : [j]; console.log('RAIN ' + JSON.stringify({ api: key, from: a, to: b, data: sixHourly(arr, vars.split(',')) })); }
    catch (e) { console.log('RAIN-FAIL ' + key + ' ' + a + ' ' + e.message); }
    await new Promise((r) => setTimeout(r, 1000));
  }
})();

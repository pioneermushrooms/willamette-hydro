// TEMPORARY probe (delete after use): js/snotel.js loadRange / basinMean against the live AWDB API.
const SN = require('../js/snotel.js');
(async () => {
  for (const y of [2006, 2016, 2021, 2024, 2026]) {
    const a = Date.UTC(y - 1, 9, 1), b = Math.min(Date.UTC(y, 8, 30), Date.now()), t = Date.now();
    const r = await SN.loadRange(a, b, { force: true });
    console.log('WY' + y, r.error || 'ok', (Date.now() - t) + 'ms', Object.keys(r.stations).map((k) => k.split(':')[0] + ':' + r.stations[k].swe.v.length).join(' '));
    for (const bs of ['Middle Fork Willamette', 'McKenzie', 'Coast Fork Willamette']) { const m = SN.basinMean(r.stations, bs); const i = m.v.indexOf(Math.max(...m.v)); console.log('WY' + y, bs, 'days', m.dates.length, 'peak', m.v[i], m.dates[i], 'stations', Math.max(...m.n)); }
  }
})();

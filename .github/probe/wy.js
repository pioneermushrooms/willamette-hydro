// Temporary probe: Willamette system conservation storage (CWMS) for the fixture year and the current season.
const H = require('../../js/data.js');
(async () => {
  for (const [name, unit] of [['Willamette.Stor-FilledCon.Inst.0.0.MIXED-COMPUTED-REV', 'ac-ft'], ['Willamette.%-FullConservation.Inst.0.0.MIXED-COMPUTED-REV', '%'], ['Willamette.Stor-AuthorizedCon.Inst.0.0.Data_Manager', 'ac-ft'], ['Willamette.Stor-FilledCon.Inst.~6Hours.0.CENWP-COMPUTED-FCST', 'ac-ft']]) {
    try {
      const s = await H.fetchCwms({ name, unit }, Date.UTC(2025, 10, 15), Date.now() + 60 * 864e5);
      const day = {}; s.t.forEach((t, i) => { const d = new Date(t - 8 * 3600e3).toISOString().slice(0, 10); (day[d] = day[d] || []).push(s.v[i]); });
      const out = Object.keys(day).sort().map((d) => [d, Math.round(day[d].reduce((a, b) => a + b, 0) / day[d].length * 10) / 10]);
      console.log('SERIES ' + JSON.stringify({ name, unit, n: s.t.length, first: s.t.length ? new Date(s.t[0]).toISOString() : null, last: s.t.length ? new Date(s.t[s.t.length - 1]).toISOString() : null, daily: out }));
    } catch (e) { console.log('SERIES-FAIL ' + name + ' ' + e.message); }
  }
})();

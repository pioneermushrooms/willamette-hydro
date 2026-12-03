// Temporary probe: Willamette system conservation storage (CWMS), raw endpoint, EN units.
(async () => {
  const names = ['Willamette.Stor-FilledCon.Inst.0.0.MIXED-COMPUTED-REV', 'Willamette.%-FullConservation.Inst.0.0.MIXED-COMPUTED-REV', 'Willamette.Stor-AuthorizedCon.Inst.0.0.Data_Manager', 'Willamette.Stor-FilledCon.Inst.~6Hours.0.CENWP-COMPUTED-FCST'];
  for (const [b, e] of [['2025-11-15T00:00:00Z', '2026-12-31T00:00:00Z'], ['2026-11-20T00:00:00Z', '2026-12-04T00:00:00Z']]) for (const name of names) {
    const u = 'https://cwms-data.usace.army.mil/cwms-data/timeseries?office=NWDP&unit=EN&page-size=50000&name=' + encodeURIComponent(name) + '&begin=' + b + '&end=' + e;
    try {
      const r = await fetch(u, { headers: { Accept: 'application/json;version=2' } }), j = await r.json(), v = (j.values || []).filter((x) => x[1] != null);
      const day = {}; v.forEach((x) => { const d = new Date(x[0] - 8 * 3600e3).toISOString().slice(0, 10); (day[d] = day[d] || []).push(x[1]); });
      console.log('SERIES ' + JSON.stringify({ name, b, status: r.status, units: j.units, total: j.total, n: v.length, daily: Object.keys(day).sort().map((d) => [d, Math.round(day[d].reduce((a, c) => a + c, 0) / day[d].length * 10) / 10]) }));
    } catch (err) { console.log('SERIES-FAIL ' + name + ' ' + err.message); }
  }
})();

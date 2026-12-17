// Temporary probe: every location level id / version at GPR and LOP (NWDP), newest versions, and injunction-like ids.
'use strict';
const B = 'https://cwms-data.usace.army.mil/cwms-data/';
(async () => {
  for (const c of ['GPR', 'LOP', 'DET', 'CGR']) {
    let page = null, all = [];
    for (let k = 0; k < 10; k++) {
      const u = B + 'levels?office=NWDP&level-id-mask=' + encodeURIComponent(c + '*') + '&page-size=500' + (page ? '&page=' + encodeURIComponent(page) : '');
      const r = await fetch(u, { headers: { Accept: 'application/json;version=2' } }); if (!r.ok) { console.log(c, 'HTTP', r.status); break; }
      const j = await r.json(); all = all.concat(j.levels || []); page = j['next-page']; if (!page) break;
    }
    const by = {};
    all.forEach((l) => { const id = l['location-level-id']; (by[id] = by[id] || []).push(l['level-date']); });
    console.log('==', c, all.length, 'level versions,', Object.keys(by).length, 'ids');
    Object.keys(by).filter((id) => !/STATS|Percentile|Count|Code|perRO|perTurbine|allROs|Area|Temp-Water|Station/.test(id)).sort().forEach((id) => {
      const d = by[id].sort(); console.log(' ', id, '| versions', d.length, '| newest', d[d.length - 1]);
    });
    all.filter((l) => /Injunction|Interim|Drawdown|IRRM|Deep|Target/i.test(l['location-level-id']) && l['level-date'] >= '2025-06').forEach((l) => {
      console.log('  NEW', l['location-level-id'], l['level-date'], 'interval', l['interval-origin'] || '', l['interval-months'] || '', 'pts', JSON.stringify((l['seasonal-values'] || []).map((s) => [s.offset ? (s.offset['calendar-offset'] || '') + '/' + (s.offset['time-offset'] || '') : '', Math.round((s.value || 0) * 3.28084 * 100) / 100])).slice(0, 600), 'const', l['constant-value'] != null ? l['constant-value'] : '', l['level-units-id'] || '');
    });
  }
})();

// TEMPORARY probe (delete after use): CWMS outlet ratings and gate locations for DET, BCL, FOS, FAL, BLU.
const H = require('../js/data.js'), R = require('../js/ratings.js');
const B = H.http.cwmsBase, A = { headers: { Accept: 'application/json' } };
(async () => {
  for (const c of ['DET', 'BCL', 'FOS', 'FAL', 'BLU']) {
    let ids = [];
    for (const u of [B + 'catalog/RATINGS?office=NWDP&like=' + encodeURIComponent(c + '*') + '&page-size=500', B + 'ratings?office=NWDP&name=' + encodeURIComponent(c + '*') + '&page-size=500']) {
      try { const j = await H.http.fetchJson(u, A, 60000, 2); const e = j.entries || j['rating-templates'] || j.ratings || []; ids = ids.concat(e.map((x) => x['rating-id'] || x.name || x.id || JSON.stringify(x).slice(0, 120))); console.log('CAT', c, u.split('?')[0].split('/').slice(-2).join('/'), e.length); } catch (err) { console.log('CAT', c, 'ERR', err.message); }
    }
    ids = [...new Set(ids)].filter((x) => /Opening|Flow/.test(x));
    for (const id of ids) {
      try { const d = R.parseCwms(await H.http.fetchJson(R.cwmsUrl(id), { headers: { Accept: H.http.cwmsAccept } }, 60000, 2));
        console.log('RT', id, d.kind, d.kind === '2d' ? 'openings ' + d.others.length + ' (' + d.others[0] + '–' + d.others[d.others.length - 1] + ') pts ' + d.curves.reduce((a, x) => a + x.xs.length, 0) : 'pts ' + (d.xs || []).length, 'units', d.units, 'eff', d.effective && new Date(d.effective).toISOString().slice(0, 10));
        if (d.kind === '2d') { const mid = d.curves[Math.floor(d.curves.length / 2)]; console.log('   sample opening', d.others[Math.floor(d.curves.length / 2)], 'elev', mid.xs[0], '→', mid.ys[0], '…', mid.xs[mid.xs.length - 1], '→', mid.ys[mid.ys.length - 1]); } }
      catch (err) { console.log('RT', id, 'ERR', err.message); }
    }
    try { const j = await H.http.fetchJson(B + 'catalog/LOCATIONS?office=NWDP&like=' + encodeURIComponent(c + '-*') + '&page-size=500', A, 60000, 2); console.log('LOC', c, (j.entries || []).map((e) => e.name || e['location-id']).filter((n) => /RO|SB|SG|Spill|Gate|Outlet|TG/i.test(n)).join(' ')); } catch (err) { console.log('LOC', c, 'ERR', err.message); }
  }
})();

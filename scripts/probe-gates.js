// Temporary probe (delete after use): how many gates per outlet structure — location names, per-gate opening
// time series in the catalog, CDA project / outlet endpoints.
const BASE = 'https://cwms-data.usace.army.mil/cwms-data/';
const get = async (u, acc) => { try { const r = await fetch(BASE + u, { headers: { Accept: acc || 'application/json' } }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = t.slice(0, 300); } return { s: r.status, j }; } catch (e) { return { s: 0, j: String(e) }; } };
const P = ['LOP', 'HCR', 'DEX', 'GPR', 'CGR', 'FRN', 'COT', 'DOR', 'DET', 'BCL', 'FOS', 'FAL', 'BLU'];
(async () => {
  for (const c of P) {
    const L = await get('locations?office=NWDP&names=' + encodeURIComponent(c + '*'), 'application/json;version=2');
    const names = Array.isArray(L.j) ? L.j.filter((x) => !/_S\d|WQ|Temp/i.test(x.name)).map((x) => x.name + (x['public-name'] ? ' [' + x['public-name'] + ']' : '') + (x.description ? ' {' + x.description + '}' : '')) : [];
    console.log('LOCS', c, L.s, JSON.stringify(names).slice(0, 2500));
    const C = await get('catalog/TIMESERIES?office=NWDP&page-size=1000&like=' + encodeURIComponent(c + '-*Opening*'), 'application/json;version=2');
    const ents = C.j && (C.j.entries || []);
    console.log('CAT', c, C.s, JSON.stringify((ents || []).map((e) => e.name)).slice(0, 2500));
    for (const u of ['projects/' + c + '?office=NWDP', 'projects/locations?office=NWDP&project-like=' + c, 'projects/NWDP/' + c + '/gate-changes', 'projects/outlets?office=NWDP&project-id=' + c, 'projects/NWDP/' + c + '/outlets']) {
      const r = await get(u); console.log('EXTRA', u, r.s, JSON.stringify(r.j).slice(0, 800));
    }
  }
})();

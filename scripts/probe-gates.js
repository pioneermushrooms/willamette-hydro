// Temporary probe (delete after use): outlet rating specs, templates, location descriptions and magnitudes.
const BASE = 'https://cwms-data.usace.army.mil/cwms-data/';
const H = { Accept: 'application/json;version=2' };
const get = async (u) => { try { const r = await fetch(BASE + u, { headers: H }); const t = await r.text(); return { s: r.status, j: (() => { try { return JSON.parse(t); } catch (e) { return t.slice(0, 400); } })() }; } catch (e) { return { s: 0, j: String(e) }; } };
const IDS = ['LOP', 'HCR', 'DEX', 'GPR', 'CGR', 'FRN'].map((c) => c + '-Spillway.Opening,Elev-Forebay;Flow.Standard.CENWP')
  .concat(['LOP', 'HCR', 'GPR', 'FRN', 'COT', 'DOR'].map((c) => c + '-RegulatingOutlets.Opening,Elev-Forebay;Flow.Standard.CENWP'))
  .concat(['CGR-RegOutlets.Opening,Elev-Forebay;Flow.Standard.CENWP', 'CGR-RegulatingOutlets-1Gate.Opening,Elev-Forebay;Flow.Standard.CENWP', 'CGR-RegulatingOutlets-2Gates.Opening,Elev-Forebay;Flow.Standard.CENWP', 'FRN-SluiceGate.Opening,Elev-Forebay;Flow.Standard.CENWP']);
(async () => {
  // All rating specs whose id mentions an outlet / gate, per project.
  for (const c of ['LOP', 'HCR', 'DEX', 'GPR', 'CGR', 'FRN', 'COT', 'DOR', 'DET', 'BCL', 'FOS', 'FAL', 'BLU']) {
    const r = await get('ratings/spec?office=NWDP&page-size=500&rating-id-mask=' + encodeURIComponent(c + '*'));
    const specs = (r.j && (r.j.specs || r.j['rating-specs'] || r.j)) || [];
    const arr = Array.isArray(specs) ? specs : (specs.specs || []);
    console.log('SPECS', c, r.s, JSON.stringify(arr.map((s) => [s['rating-id'] || s.ratingId, s.description, s['template-id']])).slice(0, 3000));
  }
  for (const id of IDS) {
    const loc = id.split('.')[0];
    const L = await get('locations/' + encodeURIComponent(loc) + '?office=NWDP');
    console.log('LOC', loc, L.s, JSON.stringify(L.j).slice(0, 700));
    const R = await get('ratings/' + encodeURIComponent(id) + '?office=NWDP');
    if (R.s !== 200) { console.log('RATING', id, R.s); continue; }
    let sr = R.j['simple-rating']; if (Array.isArray(sr)) sr = sr[sr.length - 1];
    const pts = sr && sr['rating-points'];
    const ar = Array.isArray(pts) ? pts : [];
    const opens = ar.map((o) => +o['other-ind'][0].value);
    const top = ar[ar.length - 1], tp = top && top.point, last = tp && tp[tp.length - 1];
    const midE = tp ? tp[Math.floor(tp.length / 2)] : null;
    console.log('RATING', id, 'desc=', JSON.stringify(sr && sr.description), 'units=', JSON.stringify(sr && sr['units-id']), 'openings=', opens.length, opens[0], opens[opens.length - 1],
      'maxOpen elev range', tp && tp[0].ind, last && last.ind, 'flow at top elev', last && last.dep, 'mid', midE && midE.ind, midE && midE.dep);
    const T = await get('ratings/template/' + encodeURIComponent(id.split('.').slice(1, 3).join('.').split(';')[0] + ';' + id.split(';')[1].split('.')[0] + '.' + id.split('.').slice(-2, -1)) + '?office=NWDP');
    console.log('TEMPLATE', T.s, JSON.stringify(T.j).slice(0, 500));
  }
  // Project-level location descriptions.
  for (const c of ['LOP', 'CGR', 'FRN', 'HCR', 'GPR', 'DEX', 'COT', 'DOR']) { const L = await get('locations/' + c + '?office=NWDP'); console.log('PROJ', c, L.s, JSON.stringify(L.j).slice(0, 500)); }
})();

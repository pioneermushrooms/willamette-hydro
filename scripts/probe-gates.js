// Temporary probe (delete after use): outlet rating specs, templates, location descriptions and magnitudes.
const BASE = 'https://cwms-data.usace.army.mil/cwms-data/';
const RT = require('../js/ratings.js');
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
    let sr = R.j['simple-rating']; const srl = Array.isArray(sr) ? sr[sr.length - 1] : sr;
    console.log('META', id, JSON.stringify(Object.keys(srl || {})), JSON.stringify(srl && srl.description), JSON.stringify(srl && srl['units-id']), JSON.stringify(srl && srl['rating-spec-id']));
    let d = null; try { d = RT.parseCwms(R.j); } catch (e) { console.log('PARSE', id, e.message); continue; }
    const top = d.curves[d.curves.length - 1], mid = d.curves[Math.floor(d.curves.length / 2)];
    const q = (c, e) => { const r = RT.interp(c.xs, c.ys, e); return r.y == null ? null : Math.round(r.y); };
    const E = top.xs[top.xs.length - 1];
    console.log('RATING', id, 'openings', d.others.length, JSON.stringify(d.others.slice(0, 40)), 'elev', top.xs[0], E, 'maxQ@topElev', q(top, E), 'midOpen', d.others[Math.floor(d.others.length / 2)], 'Q', q(mid, E), 'transposed', d.transposed);
    const T = await get('ratings/template/' + encodeURIComponent(id.split('.').slice(1, 3).join('.').split(';')[0] + ';' + id.split(';')[1].split('.')[0] + '.' + id.split('.').slice(-2, -1)) + '?office=NWDP');
    console.log('TEMPLATE', T.s, JSON.stringify(T.j).slice(0, 500));
  }
  for (const c of ['LOP', 'CGR', 'FRN', 'HCR']) {
    for (const u of ['projects/' + c + '?office=NWDP', 'projects/NWDP/' + c + '/locations', 'outlets?office=NWDP&project-id=' + c, 'projects/NWDP/' + c + '/outlets', 'locations?office=NWDP&names=' + encodeURIComponent(c + '*'), 'location/group?office=NWDP&include-assigned=true']) {
      const r = await get(u); console.log('EXTRA', u, r.s, JSON.stringify(r.j).slice(0, 1500));
    }
  }
  // Project-level location descriptions.
  for (const c of ['LOP', 'CGR', 'FRN', 'HCR', 'GPR', 'DEX', 'COT', 'DOR']) { const L = await get('locations/' + c + '?office=NWDP'); console.log('PROJ', c, L.s, JSON.stringify(L.j).slice(0, 500)); }
})();

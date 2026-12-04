// TEMPORARY probe (delete after use): candidate outlet rating ids for DET, BCL, FOS, FAL, BLU.
const H = require('../js/data.js'), R = require('../js/ratings.js');
const LOCS = { DET: ['Spillway', 'Spillbay', 'RegulatingOutlets', 'RegulatingOutlets-Upper', 'RegulatingOutletsUpper', 'RegulatingOutlets-Lower'], BCL: ['Spillway', 'Spillbay'], FOS: ['Spillway', 'Spillbay'],
  FAL: ['Spillway', 'RegulatingOutlets'], BLU: ['Spillway', 'RegulatingOutlets', 'RegOutlets', 'RegOutlet'] };
const T = ['.Opening,Elev-Forebay;Flow.Standard.CENWP', '.Elev-Forebay;Flow-Free.Standard.CENWP', '.Elev-Forebay,Opening;Flow.Standard.CENWP'];
(async () => {
  for (const c of Object.keys(LOCS)) for (const l of LOCS[c]) for (const t of T) {
    const id = c + '-' + l + t;
    try { const d = R.parseCwms(await H.http.fetchJson(R.cwmsUrl(id), { headers: { Accept: H.http.cwmsAccept } }, 60000, 1));
      const s = d.kind === '2d' ? 'openings ' + d.others.length + ' (' + d.others[0] + '–' + d.others[d.others.length - 1] + ' ' + (d.units || '') + ') pts ' + d.curves.reduce((a, x) => a + x.xs.length, 0) : 'pts ' + (d.xs || []).length + ' ' + (d.units || '');
      let samp = '';
      if (d.kind === '2d') { const k = Math.floor(d.curves.length / 2), cv = d.curves[k]; samp = ' | op ' + d.others[k] + ': ' + cv.xs[0] + 'ft→' + cv.ys[0] + ', ' + cv.xs[cv.xs.length - 1] + 'ft→' + cv.ys[cv.ys.length - 1] + ' cfs; max op top: ' + d.curves[d.curves.length - 1].ys.slice(-1)[0]; }
      console.log('OK ', id, d.kind, s, samp, 'eff', d.effective ? new Date(d.effective).toISOString().slice(0, 10) : '');
    } catch (err) { if (!/404/.test(err.message)) console.log('BAD', id, err.message); }
  }
})();

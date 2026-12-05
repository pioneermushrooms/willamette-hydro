// Temporary probe: every srcLinks URL the modules emit resolves to a document.
const MF = require('../../js/minflows.js'), RA = require('../../js/ramps.js'), WY = require('../../js/wateryear.js'), TT = require('../../js/temptargets.js');
const set = new Set();
Object.values(MF.LINKS).forEach((l) => set.add(l.url));
Object.values(RA.LINKS).forEach((a) => a.forEach((l) => set.add(l.url)));
WY.SRC_LINKS.forEach((l) => set.add(l.url));
[TT.LINKS.biop, TT.LINKS.tmdl].concat(Object.values(TT.LINKS.tables)).forEach((l) => set.add(l.url));
(async () => {
  for (const u of [...set].map((x) => x.split('#')[0]).filter((x, i, a) => a.indexOf(x) === i)) {
    try { const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; link-check)' } }); const b = await r.arrayBuffer();
      console.log('URL ' + r.status + ' ' + (r.headers.get('content-type') || '').split(';')[0] + ' ' + b.byteLength + ' ' + u);
    } catch (e) { console.log('URL ERR ' + u + ' ' + e.message); }
  }
})();
// run 2

// Temporary probe (delete after use): is each CWMS outlet rating per gate? Apply it per gate to the logged openings
// and compare with the reported outflow at dams without a powerhouse (FRN, COT) over the last 60 days.
const RT = require('../js/ratings.js');
const BASE = 'https://cwms-data.usace.army.mil/cwms-data/';
const getJ = async (u, acc) => { for (let k = 0; k < 4; k++) { try { const r = await fetch(BASE + u, { headers: { Accept: acc || 'application/json;version=2' } }); return r.ok ? r.json() : null; } catch (e) { await new Promise((z) => setTimeout(z, 3000)); } } return null; };
const ts = async (name, a, b) => {
  const j = await getJ('timeseries?office=NWDP&page-size=50000&name=' + encodeURIComponent(name) + '&begin=' + new Date(a).toISOString() + '&end=' + new Date(b).toISOString());
  const pts = ((j && j.values) || []).filter((v) => v[1] != null).sort((x, y) => x[0] - y[0]);
  // step function: last value at or before t (openings are logged on change); null before the first value
  return { pts, get: (t) => { let lo = 0, hi = pts.length - 1, r = null; while (lo <= hi) { const m = (lo + hi) >> 1; if (pts[m][0] <= t) { r = pts[m][1]; lo = m + 1; } else hi = m - 1; } return r; }, has: (t) => pts.length && pts[0][0] <= t };
};
const rating = async (id) => RT.parseCwms(await getJ('ratings/' + encodeURIComponent(id) + '?office=NWDP'));
const q2 = (d, o, e) => { if (!(o > 0)) return 0; const r = RT.interp2d(d, Math.min(o, d.others[d.others.length - 1]), e); return r.y == null ? null : r.y; };
(async () => {
  const b = Date.now(), a = b - 30 * 864e5;
  for (const nm of ['FRN-RO1.Opening.Inst.0.0.MIXED-REV', 'FRN-RO1.Opening.Inst.0.0.GDACS-RAW', 'COT-RO1.Opening.Inst.0.0.GDACS-RAW', 'HCR-RO1.Opening.Inst.0.0.GDACS-RAW']) { const z = await ts(nm, b - 400 * 864e5, b); console.log('SER', nm, z.pts.length, z.pts.length ? new Date(z.pts[0][0]).toISOString() + ' .. ' + new Date(z.pts[z.pts.length - 1][0]).toISOString() + ' last=' + z.pts[z.pts.length - 1][1] : ''); }
  const cases = [
    { c: 'FRN', gates: [['FRN-RegulatingOutlets', ['FRN-RO1', 'FRN-RO2', 'FRN-RO3', 'FRN-RO4']], ['FRN-SluiceGate', ['FRN-SluiceGate']]], out: 'FRN.Flow-Out.Inst.0.0.MIXED-COMPUTED-REV' },
    { c: 'COT', gates: [['COT-RegulatingOutlets', ['COT-RO1', 'COT-RO2', 'COT-RO3']]], out: 'COT.Flow-Out.Inst.0.0.MIXED-COMPUTED-REV' },
    { c: 'HCR', gates: [['HCR-RegulatingOutlets', ['HCR-RO1', 'HCR-RO2']]], out: null },
    { c: 'CGR', gates: [['CGR-RegulatingOutlets-1Gate', ['CGR-RO1', 'CGR-RO2']]], out: null }
  ];
  for (const k of cases) {
    const el = await ts(k.c + '.Elev-Forebay.Inst.0.0.MIXED-REV', a, b), out = k.out ? await ts(k.out, a, b) : new Map();
    const parts = [];
    for (const [rid, gs] of k.gates) {
      const d = await rating(rid + '.Opening,Elev-Forebay;Flow.Standard.CENWP');
      const ops = []; for (const g of gs) { let z = await ts(g + '.Opening.Inst.0.0.MIXED-REV', a - 365 * 864e5, b); if (!z.pts.length) z = await ts(g + '.Opening.Inst.0.0.GDACS-RAW', a - 365 * 864e5, b); ops.push(z); }
      parts.push({ rid, d, ops, gs });
    }
    let n = 0, sPer = 0, sTot = 0, sOut = 0, ex = [];
    for (let t = Math.ceil(a / 3600e3) * 3600e3 + 3 * 864e5; t < b; t += 3600e3) {
      const e = el.get(t); if (e == null) continue;
      if (k.out && out.get(t) == null) continue;
      let per = 0, tot = 0, ok = true, desc = [];
      for (const p of parts) {
        let sum = 0, mx = 0;
        p.ops.forEach((m, i) => { const o = m.get(t); if (o == null) ok = false; else { const q = q2(p.d, o, e); if (q == null) ok = false; else { sum += q; } mx = Math.max(mx, o || 0); desc.push(p.gs[i] + '=' + o); } });
        per += sum; tot += q2(p.d, mx, e) || 0;
      }
      if (!ok) continue;
      n++; sPer += per; sTot += tot; sOut += out.get(t) || 0;
      if (ex.length < 6 && per > 0 && n % 113 === 1) ex.push({ t: new Date(t).toISOString().slice(0, 13), elev: e, gates: desc.join(' '), perGateSum: Math.round(per), asTotalMax: Math.round(tot), reportedOut: out.get(t) });
    }
    console.log('CHECK', k.c, 'pts', el.pts.length, parts.map((p) => p.ops.map((o) => o.pts.length).join('/')).join(' '), 'n', n, 'mean per-gate sum', Math.round(sPer / n), 'mean as-total', Math.round(sTot / n), 'mean reported outflow', k.out ? Math.round(sOut / n) : '-');
    ex.forEach((e) => console.log('EX', k.c, JSON.stringify(e)));
  }
})().catch((e) => console.log('ERR', e.stack));

// Temporary probe: mid-May (10–20 May) pool elevations of the 11 storage reservoirs, every year CWMS has.
const H = require('../../js/data.js');
const CODES = ['HCR', 'LOP', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN', 'GPR', 'FOS', 'DET'];
const byCode = {}; H.projects.forEach((p) => { byCode[p.code] = p; });
const DAY = 864e5;
async function one(code, y) {
  const a = Date.UTC(y, 4, 10, 8), b = Date.UTC(y, 4, 21, 8);
  for (let k = 0; k < 3; k++) {
    try {
      const s = await H.fetchCwms(byCode[code].series.elev, a, b), v = [];
      for (let t = Date.UTC(y, 4, 10, 20); t <= Date.UTC(y, 4, 20, 20); t += DAY) {
        let sum = 0, n = 0; s.t.forEach((x, i) => { if (Math.abs(x - t) <= 12 * 3600e3) { sum += s.v[i]; n++; } });
        v.push(n ? Math.round(sum / n * 100) / 100 : null);
      }
      return { n: s.t.length, v };
    } catch (e) { if (k === 2) return { err: String(e.message || e).slice(0, 80) }; await new Promise((r) => setTimeout(r, 2000)); }
  }
}
(async () => {
  for (let y = 1960; y <= 2026; y++) {
    const row = { y };
    await Promise.all(CODES.map(async (c) => { row[c] = await one(c, y); }));
    console.log('WY ' + JSON.stringify(row));
  }
})();

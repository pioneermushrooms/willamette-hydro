// TEMPORARY probe (delete after use): NWRFC verification tables (DISCHARGE) for a year + CWMS inflow, committed to the branch.
const fs = require('fs'), zlib = require('zlib');
const H = require('../js/data.js'); H.history = require('../js/history.js');
const SITES = { HCR: ['HCRO3', 'HCDO3'], LOP: ['LOPO3'], DEX: ['DEXO3', 'LDXO3'], FAL: ['FALO3', 'FCLO3'], GPR: ['GPRO3'], CGR: ['CGRO3'], BLU: ['BLUO3'], FRN: ['FRNO3'], COT: ['COTO3'], DOR: ['DORO3'], DET: ['DETO3'], BCL: ['BCLO3'], FOS: ['FOSO3'] };
const _f = global.fetch; global.fetch = (u, o) => _f(u, Object.assign({ signal: AbortSignal.timeout(90000) }, o || {}));
function save(out) { fs.mkdirSync('probe-out', { recursive: true }); fs.writeFileSync('probe-out/verify.json.gz', zlib.gzipSync(JSON.stringify(out))); }
const text = (s) => s.replace(/<[^>]+>/g, ' ').replace(/&nbsp;?/g, ' ').replace(/\s+/g, ' ').trim();
function parse(html) {
  const leads = []; let rows = [];
  const trs = html.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
  trs.forEach((tr) => {
    const cells = (tr.match(/<td[^>]*>[\s\S]*?<\/td>/gi) || []).map(text);
    if (/Forecast Time/i.test(cells[0] || '')) { cells.slice(1).forEach((c) => leads.push(+c)); return; }
    if (/^\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d)?$/.test(cells[0] || '')) rows.push({ t: cells[0], e: cells.slice(1).map((c) => (/^-?[\d.]+$/.test(c) ? +c : null)) });
  });
  const unit = (/Error \(([^)]+)\)/.exec(text(html)) || [])[1] || null;
  return { leads, rows, unit };
}
const months = []; for (let m = 0; m < 13; m++) { const a = new Date(Date.UTC(2025, 11 + m, 1)), b = new Date(Date.UTC(2025, 12 + m, 0)); months.push([a.toISOString().slice(0, 10), b.toISOString().slice(0, 10)]); }
(async () => {
  const out = { verify: {}, inflow: {}, notes: [] };
  for (const code of Object.keys(SITES)) {
    for (const lid of SITES[code]) {
      const rows = []; let leads = null, unit = null;
      for (const [a, b] of months) {
        try {
          const r = await fetch('https://www.nwrfc.noaa.gov/verification/verify_table.cgi?id=' + lid + '&type=DISCHARGE&sdate=' + a + '&edate=' + b, { headers: { 'User-Agent': 'willamette-hydro verification copier (GitHub Actions)' } });
          const p = parse(await r.text()); if (p.leads.length) leads = p.leads; if (p.unit) unit = p.unit; rows.push(...p.rows);
        } catch (e) { out.notes.push(code + ' ' + lid + ' ' + a + ' ' + e.message); }
      }
      save(out); console.log(code, lid, 'rows', rows.length, 'unit', unit, 'leads', leads && leads.length);
      if (rows.length) { out.verify[code] = { lid, unit, leads, rows }; break; }
    }
  }
  const start = Date.UTC(2025, 10, 25), end = Date.UTC(2026, 11, 4);
  for (const p of H.projects) {
    try { const s = await H.history.cwmsChunks(p.series.inflow, start, end); out.inflow[p.code] = { name: p.series.inflow.name, t0: s.t[0], t: s.t.map((x) => (x - s.t[0]) / 60000), v: s.v.map((x) => Math.round(x)) }; console.log('inflow', p.code, s.t.length); save(out); }
    catch (e) { out.notes.push('inflow ' + p.code + ' ' + e.message); }
  }
  console.log('notes', out.notes.slice(0, 10).join(' | '));
  save(out);
})();

// TEMPORARY probe (delete after use): can verify_table.cgi serve a past month at all, given time? Raw HTML saved.
const fs = require('fs');
const U = 'https://www.nwrfc.noaa.gov/verification/verify_table.cgi?id=HCRO3&type=DISCHARGE';
const Q = { dec: '', nov: '&sdate=2026-11-01&edate=2026-11-30', jan: '&sdate=2026-01-01&edate=2026-01-31' };
fs.mkdirSync('probe-out', { recursive: true });
Promise.all(Object.keys(Q).map(async (k) => {
  const t = Date.now();
  try { const r = await fetch(U + Q[k], { signal: AbortSignal.timeout(900000), headers: { 'User-Agent': 'willamette-hydro verification copier (GitHub Actions)' } }); const s = await r.text();
    fs.writeFileSync('probe-out/' + k + '.html', s); console.log(k, r.status, s.length, 'bytes', (Date.now() - t) / 1000, 's', 'rows', (s.match(/<tr/gi) || []).length); }
  catch (e) { console.log(k, 'ERR', e.message, (Date.now() - t) / 1000, 's'); }
}));

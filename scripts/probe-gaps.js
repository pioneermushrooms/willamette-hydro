// TEMPORARY probe (delete after use): CWMS gaps, chunk duplicates, inflow series catalog.
const H = require('../js/data.js'); H.history = require('../js/history.js');
const CW = 'https://cwms-data.usace.army.mil/cwms-data';
const A = { headers: { Accept: 'application/json;version=2' } };
const j = (u) => fetch(u, A).then((r) => r.ok ? r.json() : r.text().then((t) => { throw new Error(r.status + ' ' + t.slice(0, 200)); }));
const iso = (t) => new Date(t).toISOString().slice(0, 16);
async function raw(name, unit, a, b) {
  const u = CW + '/timeseries?office=NWDP&name=' + encodeURIComponent(name) + '&unit=' + unit + '&begin=' + a + '&end=' + b + '&page-size=5000';
  try {
    const r = await j(u); const v = r.values || [];
    const nul = v.filter((x) => x[1] == null), times = v.map((x) => x[0]);
    let gaps = [];
    for (let i = 1; i < times.length; i++) if (times[i] - times[i - 1] > 3 * 3600e3) gaps.push(iso(times[i - 1]) + '→' + iso(times[i]));
    const nr = []; let st = null;
    v.forEach((x, i) => { if (x[1] == null) { if (st == null) st = x[0]; } else if (st != null) { nr.push(iso(st) + '…' + iso(v[i - 1][0])); st = null; } });
    if (st != null) nr.push(iso(st) + '…end');
    const q = {}; nul.forEach((x) => { q[x[2]] = (q[x[2]] || 0) + 1; });
    console.log(name, a.slice(0, 10), '→', b.slice(0, 10), ': rows', v.length, 'null', nul.length, 'nullQ', JSON.stringify(q), '| missing-time gaps', gaps.join(', ') || '-', '| null runs', nr.join(', ') || '-');
  } catch (e) { console.log(name, 'ERR', e.message); }
}
async function cat(like) {
  try { const r = await j(CW + '/catalog/TIMESERIES?office=NWDP&page-size=200&like=' + encodeURIComponent(like)); console.log('catalog', like, (r.entries || []).map((e) => e.name + (e.extents && e.extents[0] ? ' [' + (e.extents[0]['latest-time'] || '').slice(0, 10) + ']' : '')).join(' | ')); }
  catch (e) { console.log('catalog', like, 'ERR', e.message); }
}
function oldChunks(spec, start, end) {
  const DAY = 864e5, chunks = []; for (let b = start; b < end; b += 31 * DAY) chunks.push([b, Math.min(end, b + 31 * DAY)]);
  return Promise.all(chunks.map((c) => H.fetchCwms(spec, c[0], c[1]))).then((ps) => {
    const s = { t: [], v: [] }; ps.forEach((p) => { const m = H.history.bucketMean(p, 6 * 3600e3); s.t = s.t.concat(m.t); s.v = s.v.concat(m.v); }); return { s, ps, chunks };
  });
}
(async () => {
  const W = [['2026-06-12T00:00:00Z', '2026-06-18T00:00:00Z'], ['2026-09-03T00:00:00Z', '2026-09-07T00:00:00Z']];
  for (const [a, b] of W) for (const n of ['HCR.Elev-Forebay.Inst.0.0.MIXED-REV', 'HCR.Flow-Out.Inst.0.0.MIXED-COMPUTED-REV', 'HCR.Flow-In.Ave.15Minutes.6Hours.MIXED-COMPUTED-REV', 'DET.Elev-Forebay.Inst.0.0.MIXED-REV'])
    await raw(n, n.includes('Elev') ? 'ft' : 'cfs', a, b);
  await raw('DOR.Flow-Out.Inst.0.0.MIXED-COMPUTED-REV', 'cfs', '2026-11-03T00:00:00Z', '2026-11-11T00:00:00Z');
  await raw('DOR.Flow-In.Ave.15Minutes.6Hours.MIXED-COMPUTED-REV', 'cfs', '2026-11-03T00:00:00Z', '2026-11-11T00:00:00Z');
  await raw('DOR.Elev-Forebay.Inst.0.0.MIXED-REV', 'ft', '2026-11-03T00:00:00Z', '2026-11-11T00:00:00Z');
  await raw('FRN.Flow-Out.Inst.0.0.MIXED-COMPUTED-REV', 'cfs', '2026-09-25T00:00:00Z', '2026-10-03T00:00:00Z');
  await raw('FRN.Flow-In.Ave.15Minutes.6Hours.MIXED-COMPUTED-REV', 'cfs', '2026-09-25T00:00:00Z', '2026-10-03T00:00:00Z');
  for (const c of ['FRN', 'COT', 'BCL', 'DOR']) { await cat(c + '.Flow-In.*'); await cat(c + '.Flow-Out.*'); }
  // USGS below-dam gages over the DOR / FRN release gaps (daily means).
  for (const [site, a, b] of [['14155500', '2026-11-02', '2026-11-11'], ['14169000', '2026-09-24', '2026-10-04']]) {
    try { const r = await H.usgsFetch({ sites: [site], codes: ['00060'], daily: true, stat: '00003', start: Date.parse(a + 'T12:00:00Z'), end: Date.parse(b + 'T12:00:00Z') }, 30000);
      const s = H.history.parseUsgs(r, true)['00060']; console.log('USGS', site, s ? s.t.map((t, i) => iso(t).slice(5, 10) + ':' + s.v[i]).join(' ') : 'none'); } catch (e) { console.log('USGS', site, 'ERR', e.message); }
  }
  // Chunk duplicates: old join vs new, one year of LOP pool and FRN inflow.
  const end = Date.parse('2026-12-03T16:00:00Z'), start = end - 365 * 864e5;
  for (const p of H.projects.filter((x) => x.code === 'LOP' || x.code === 'FRN')) for (const k of ['elev', 'inflow']) {
    const o = await oldChunks(p.series[k], start, end);
    const dup = o.s.t.filter((t, i) => i && t <= o.s.t[i - 1]).length;
    const rawDup = o.ps.slice(1).filter((ps, i) => o.ps[i].t.length && ps.t.length && ps.t[0] === o.ps[i].t[o.ps[i].t.length - 1]).length;
    const n = H.history.joinChunks(o.ps, o.chunks, 6 * 3600e3);
    const ndup = n.t.filter((t, i) => i && t <= n.t[i - 1]).length;
    const dOld = H.history.bucketMean(o.s, 864e5), dNew = H.history.bucketMean(n, 864e5);
    let maxd = 0; const m = {}; dNew.t.forEach((t, i) => { m[t] = dNew.v[i]; }); dOld.t.forEach((t, i) => { if (m[t] != null) maxd = Math.max(maxd, Math.abs(m[t] - dOld.v[i])); });
    console.log('chunks', p.code, k, 'old points', o.s.t.length, 'repeated times', dup, 'raw boundary repeats', rawDup, '| new points', n.t.length, 'repeated', ndup, '| max daily-mean change', maxd.toFixed(3));
  }
})();

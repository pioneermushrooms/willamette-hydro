// TEMPORARY probe (delete after use): one year of data for the Lookout Point outflow check.
const fs = require('fs');
const H = require('../js/data.js'); H.ratings = require('../js/ratings.js'); H.weather = require('../js/weather.js');
const CW = 'https://cwms-data.usace.army.mil/cwms-data';
const ACC = { headers: { Accept: 'application/json;version=2' } };
const getJ = async (u, o) => { const r = await fetch(u, o); if (!r.ok) throw new Error(r.status + ' ' + (await r.text()).slice(0, 200)); return r.json(); };
const getT = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(r.status + ' ' + (await r.text()).slice(0, 200)); return r.text(); };
const out = { fetchedAt: Date.now(), meta: {}, cwms: {}, usgs: {}, ratings: {}, rain: null, notes: [] };
const DAY = 864e5;
const end = Date.parse('2026-12-03T08:00:00Z'), start = end - 366 * DAY;
async function cwmsRaw(name, unit) {
  const t = [], v = []; let last = -Infinity;
  for (let b = start; b < end; b += 31 * DAY) {
    const e = Math.min(end, b + 31 * DAY);
    let s; for (let k = 0; ; k++) { try { s = await H.fetchCwms({ name, unit }, b, e); break; } catch (err) { if (k >= 3) throw err; await new Promise((r) => setTimeout(r, 3000)); } }
    for (let i = 0; i < s.t.length; i++) { if (s.t[i] >= e && e < end) continue; if (s.t[i] <= last) continue; t.push(s.t[i]); v.push(+s.v[i].toFixed(3)); last = s.t[i]; }
  }
  return { t0: t[0], t: t.map((x) => (x - t[0]) / 60000), v };   // minutes from t0
}
(async () => {
  // 1. CWMS catalog
  for (const like of ['LOP.Stor.*', 'LOP.Flow-Out.*', 'LOP.Flow-In.*', 'DEX.Stor.*', 'DEX.Flow-*', 'DEX.Elev*', 'LOP.Elev-Forebay*']) {
    try { const r = await getJ(CW + '/catalog/TIMESERIES?office=NWDP&page-size=200&like=' + encodeURIComponent(like), ACC); out.meta['cat ' + like] = (r.entries || []).map((e) => e.name); }
    catch (e) { out.meta['cat ' + like] = 'ERR ' + e.message; }
  }
  try { const r = await getJ(CW + '/catalog/RATINGS?office=NWDP&page-size=200&like=' + encodeURIComponent('DEX.*'), ACC); out.meta.ratingsDEX = (r.entries || []).map((e) => e.name || e['rating-id'] || JSON.stringify(e).slice(0, 120)); } catch (e) { out.meta.ratingsDEX = 'ERR ' + e.message; }
  // 2. USGS sites near LOP / DEX (expanded site file: drainage area, coordinates)
  try { out.meta.sitesRdb = await getT('https://waterservices.usgs.gov/nwis/site/?format=rdb&bBox=-122.95,43.55,-122.15,44.05&siteType=ST&siteOutput=expanded&siteStatus=all&hasDataTypeCd=dv'); }
  catch (e) { out.meta.sitesRdb = 'ERR ' + e.message; }
  // 3. Ratings
  for (const c of ['DEX', 'LOP']) {
    try { const d = Object.assign({ group: 'storage', code: c, source: 'cwms' }, H.ratings.cwmsDefs('storage', c)[0]); const r = (await H.ratings.load(d, { force: true })).data; out.ratings[c + '.stor'] = { xs: r.xs, ys: r.ys, effective: r.effective, id: r.id }; }
    catch (e) { out.ratings[c + '.stor'] = 'ERR ' + e.message; }
  }
  try { const r = await getJ(CW + '/ratings/' + encodeURIComponent('DEX.Elev-Forebay;Area.Standard.CENWP') + '?office=NWDP', ACC); out.ratings['DEX.area'] = 'ok ' + JSON.stringify(r).slice(0, 200); } catch (e) { out.ratings['DEX.area'] = 'ERR ' + e.message; }
  // 4. CWMS series
  const ser = [['LOP.Flow-Out.Ave.1Hour.1Hour.CBT-REV', 'cfs'], ['LOP.Elev-Forebay.Inst.0.0.MIXED-REV', 'ft'], ['LOP.Stor.Inst.0.0.MIXED-COMPUTED-REV', 'ac-ft'],
    ['LOP.Flow-In.Ave.15Minutes.6Hours.CBT-COMPUTED-REV', 'cfs'], ['DEX.Elev-Forebay.Inst.0.0.MIXED-REV', 'ft'], ['DEX.Flow-Out.Inst.0.0.MIXED-COMPUTED-REV', 'cfs'],
    ['DEX.Flow-In.Ave.15Minutes.6Hours.MIXED-COMPUTED-REV', 'cfs'], ['HCR.Flow-Out.Inst.0.0.MIXED-COMPUTED-REV', 'cfs'],
    ['DEX.Stor.Inst.0.0.MIXED-COMPUTED-REV', 'ac-ft'], ['DEX.Flow-Out.Ave.1Hour.1Hour.CBT-REV', 'cfs']];
  const hourlyMean = (r) => { const m = {}; r.t.forEach((x, i) => { const k = Math.floor((r.t0 + x * 60000) / 3600e3); (m[k] = m[k] || []).push(r.v[i]); }); const ks = Object.keys(m).map(Number).sort((a, b) => a - b);
    return { t0: ks[0] * 3600e3, t: ks.map((k) => (k - ks[0]) * 60), v: ks.map((k) => +(m[k].reduce((a, b) => a + b, 0) / m[k].length).toFixed(1)), hourlyMean: true }; };
  for (const [n, u] of ser) { try { out.cwms[n] = await cwmsRaw(n, u); if (/Flow-Out\.Inst/.test(n)) out.cwms[n] = hourlyMean(out.cwms[n]); console.log('cwms', n, out.cwms[n].v.length); } catch (e) { out.cwms[n] = 'ERR ' + e.message; console.log('cwms', n, 'ERR', e.message); } }
  // 5. USGS daily means for every discharge site in the box + the lake gages
  const sites = [];
  if (typeof out.meta.sitesRdb === 'string' && !out.meta.sitesRdb.startsWith('ERR')) out.meta.sitesRdb.split('\n').forEach((l) => { const f = l.split('\t'); if (/^USGS$/.test(f[0]) && /^\d{8}$/.test(f[1])) sites.push(f[1]); });
  ['14145500', '14147500', '14148000', '14150000', '14146500', '14149000', '14149500', '14150300', '14150800', '14151000', '14152000'].forEach((s) => { if (sites.indexOf(s) < 0) sites.push(s); });
  for (let i = 0; i < sites.length; i += 10) {
    const grp = sites.slice(i, i + 10);
    try {
      const j = await getJ('https://waterservices.usgs.gov/nwis/dv/?format=json&siteStatus=all&parameterCd=00060,62614&statCd=00003,00011,00021&startDT=' + new Date(start).toISOString().slice(0, 10) + '&endDT=' + new Date(end).toISOString().slice(0, 10) + '&sites=' + grp.join(','));
      (j.value.timeSeries || []).forEach((ts) => {
        const site = ts.sourceInfo.siteCode[0].value, p = ts.variable.variableCode[0].value, st = ((ts.variable.options.option || []).find((o) => o.optionCode) || {}).optionCode;
        const vals = ts.values[0].value.filter((x) => x.value !== '-999999');
        out.usgs[site + ':' + p + ':' + st] = { name: ts.sourceInfo.siteName, d: vals.map((x) => x.dateTime.slice(0, 10)), v: vals.map((x) => +x.value), q: vals.map((x) => x.qualifiers.join('')) };
      });
    } catch (e) { out.notes.push('usgs ' + grp + ' ' + e.message); }
  }
  // 6. USGS instantaneous 14150000 for the last 120 days (hourly peaking shape) – optional
  // 7. Rain: Open-Meteo archive basin mean for LOP
  try { const r = await H.weather.loadRange('LOP', start, end); out.rain = { t: r.s.t, p: r.s.p, src: r.src }; } catch (e) { out.notes.push('rain ' + e.message); }
  fs.mkdirSync('probe-out', { recursive: true });
  fs.writeFileSync('probe-out/outflow-year.json.gz', require('zlib').gzipSync(JSON.stringify(out)));
  if (typeof out.meta.sitesRdb === 'string') console.log('SITES\n' + out.meta.sitesRdb.split('\n').filter((l) => /^USGS/.test(l)).map((l) => l.split('\t').slice(1, 3).concat(l.split('\t').slice(6, 8), l.split('\t').slice(-14)).join(' | ')).join('\n'));
  console.log('meta', JSON.stringify(out.meta, null, 0).slice(0, 6000));
  console.log('ratings', Object.keys(out.ratings).map((k) => k + ' ' + (typeof out.ratings[k] === 'string' ? out.ratings[k] : out.ratings[k].xs.length + ' pts ' + out.ratings[k].id)).join(' | '));
  console.log('usgs', Object.keys(out.usgs).map((k) => k + ' ' + out.usgs[k].v.length).join(' | '));
  console.log('notes', out.notes.join(' | '));
})().catch((e) => { console.log('ERR', e.stack); process.exit(1); });

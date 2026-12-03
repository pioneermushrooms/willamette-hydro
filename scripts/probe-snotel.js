// TEMPORARY probe (delete after use): SNOTEL 14-day WTEQ / PREC / TOBS / SNWD per station, and the site's sweDelta.
const SN = require('../js/snotel.js');
const B = 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data';
const ymd = (t) => new Date(t).toISOString().slice(0, 10);
(async () => {
  const now = Date.now();
  console.log('now', new Date(now).toISOString());
  const trip = SN.STATIONS.map((s) => s.triplet).join(',');
  const u = (el, dur, days) => B + '?stationTriplets=' + trip + '&elements=' + el + '&duration=' + dur + '&beginDate=' + ymd(now - days * 864e5) + '&endDate=' + ymd(now);
  const get = async (x) => { const r = await fetch(x); if (!r.ok) throw new Error(r.status + ' ' + (await r.text()).slice(0, 200)); return r.json(); };
  const d = await get(u('WTEQ,PREC,TOBS,TAVG,TMAX,TMIN,SNWD,PRCP', 'DAILY', 14));
  for (const st of d) {
    const name = (SN.STATIONS.find((s) => s.triplet === st.stationTriplet) || {}).name;
    console.log('== ' + st.stationTriplet + ' ' + name);
    for (const el of st.data || []) console.log('  ' + el.stationElement.elementCode + ' ' + (el.values || []).map((x) => x.date.slice(5, 10) + '=' + x.value + (x.qcFlag && x.qcFlag !== 'V' ? '/' + x.qcFlag : '') + (x.qaFlag && x.qaFlag !== 'A' ? '/' + x.qaFlag : '')).join(' '));
  }
  // What the site computes (its own 9-day request).
  const site = SN.parse(await get(SN.url(9, now)));
  for (const s of SN.STATIONS) {
    const o = site[s.triplet]; if (!o) { console.log('site', s.name, 'none'); continue; }
    const v = o.swe.v, dd = o.swe.dates, last = dd[dd.length - 1], cut = ymd(Date.parse(last + 'T00:00:00Z') - 7 * 864e5); let k = 0;
    for (let i = 0; i < dd.length; i++) if (dd[i] <= cut) k = i;
    console.log('site', s.name, 'dates', dd[0], '…', last, 'n', dd.length, 'base', dd[k], v[k], '→', v[v.length - 1], 'delta', (v[v.length - 1] - v[k]).toFixed(1));
  }
  // Hourly WTEQ / TOBS, last 3 days (late or provisional last-day readings).
  try { const h = await get(u('WTEQ,TOBS', 'HOURLY', 3));
    for (const st of h) for (const el of st.data || []) { const vs = (el.values || []).filter((x, i, a) => i % 6 === 0 || i === a.length - 1); console.log('hourly ' + st.stationTriplet + ' ' + el.stationElement.elementCode + ' ' + vs.map((x) => x.date.slice(5, 13) + '=' + x.value).join(' ')); } }
  catch (e) { console.log('hourly ERR', e.message); }
})().catch((e) => { console.log('ERR', e.message); process.exit(1); });

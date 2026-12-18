'use strict';
const B = 'https://cwms-data.usace.army.mil/cwms-data/';
const get = async (u) => { try { const r = await fetch(u, { headers: { Accept: 'application/json;version=2' }, signal: AbortSignal.timeout(90000) }); return { status: r.status, body: await r.text() }; } catch (e) { return { status: 'ERR ' + e.message, body: '' }; } };
const show = (k, r) => { try { const j = JSON.parse(r.body), v = (j.values || []).filter((x) => x[1] != null); console.log('Q', k, r.status, 'total', j.total, 'n', v.length, v.length ? new Date(v[0][0]).toISOString() + ' → ' + new Date(v[v.length - 1][0]).toISOString() + ' ' + JSON.stringify(v.slice(0, 2)) : '', j['version-date'] || ''); } catch (e) { console.log('Q', k, r.status, r.body.slice(0, 200)); } };
(async () => {
  const now = Date.now(), iso = (t) => new Date(t).toISOString();
  const N = 'LOP.Flow-In.Inst.~6Hours.0.RFC-FCST', V = 'LOP.Flow-In.Inst.~6Hours.0.RFC-VERSIONED-FCST', S = 'SLMO.Flow.Inst.~6Hours.0.RFC-FCST';
  show('unv now', await get(B + 'timeseries?office=NWDP&name=' + encodeURIComponent(N) + '&begin=' + iso(now - 2 * 864e5) + '&end=' + iso(now + 10 * 864e5)));
  show('unv now unit', await get(B + 'timeseries?office=NWDP&unit=cfs&name=' + encodeURIComponent(N) + '&begin=' + iso(now - 2 * 864e5) + '&end=' + iso(now + 10 * 864e5)));
  show('unv 2024-01', await get(B + 'timeseries?office=NWDP&name=' + encodeURIComponent(N) + '&begin=2024-01-10T00:00:00Z&end=2024-01-20T00:00:00Z'));
  show('unv 2016-01', await get(B + 'timeseries?office=NWDP&name=' + encodeURIComponent(S) + '&begin=2016-01-10T00:00:00Z&end=2016-01-20T00:00:00Z'));
  show('ver now', await get(B + 'timeseries?office=NWDP&name=' + encodeURIComponent(V) + '&begin=' + iso(now - 2 * 864e5) + '&end=' + iso(now + 10 * 864e5)));
  show('ver now vd', await get(B + 'timeseries?office=NWDP&name=' + encodeURIComponent(V) + '&begin=' + iso(now - 2 * 864e5) + '&end=' + iso(now + 10 * 864e5) + '&version-date=2026-12-18T04:41:15Z'));
  show('ver sept vd', await get(B + 'timeseries?office=NWDP&name=' + encodeURIComponent(V) + '&begin=2026-09-14T00:00:00Z&end=2026-09-25T00:00:00Z&version-date=2026-09-14T15:43:23Z'));
  show('ver sept', await get(B + 'timeseries?office=NWDP&name=' + encodeURIComponent(V) + '&begin=2026-09-14T00:00:00Z&end=2026-09-25T00:00:00Z'));
  // v1 json format, in case v2 hides forecasts
  const r = await fetch(B + 'timeseries?office=NWDP&name=' + encodeURIComponent(N) + '&begin=' + iso(now - 2 * 864e5) + '&end=' + iso(now + 10 * 864e5) + '&format=json'); console.log('V1', r.status, (await r.text()).slice(0, 300));
})();

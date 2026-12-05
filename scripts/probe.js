// Throwaway: which CWMS NWDP flow series exist per project, and which return recent data.
const codes = ['HCR','LOP','DEX','FAL','COT','DOR','CGR','BLU','FRN','DET','BCL','GPR','FOS'];
const B = 'https://cwms-data.usace.army.mil/cwms-data';
(async () => {
  for (const c of codes) {
    try {
      const r = await fetch(B + '/catalog/TIMESERIES?office=NWDP&like=' + encodeURIComponent('^' + c + '\\.Flow') + '&page-size=200', { headers: { Accept: 'application/json;version=2' } });
      const j = await r.json(); const ids = (j.entries || []).map((e) => e.name);
      console.log(c, r.status, ids.filter((n) => !/Flow-(In|Out)\./.test(n)).join(' | '));
      for (const n of ids.filter((x) => /Turb|Gen|Power|Spill|RO|Sluice|Outlet/i.test(x)).slice(0, 8)) {
        const end = new Date(), begin = new Date(Date.now() - 2 * 864e5);
        const r2 = await fetch(B + '/timeseries?office=NWDP&name=' + encodeURIComponent(n) + '&begin=' + begin.toISOString() + '&end=' + end.toISOString() + '&unit=cfs', { headers: { Accept: 'application/json;version=2' } });
        const j2 = await r2.json().catch(() => ({})); const v = (j2.values || []).filter((x) => x[1] != null);
        console.log('   ', n, r2.status, v.length, v.length ? JSON.stringify(v[v.length - 1]) : '');
      }
    } catch (e) { console.log(c, 'ERR', e.message); }
  }
})();

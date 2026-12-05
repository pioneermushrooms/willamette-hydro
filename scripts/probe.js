const B = 'https://cwms-data.usace.army.mil/cwms-data';
const names = ['DET.Flow-Out.Ave.1Hour.1Hour.CBT-REV', 'DET.Flow-Gen.Ave.1Hour.1Hour.CBT-REV', 'DET.Flow-Gen.Inst.0.0.MIXED-REV', 'DET.Flow-Gen.Ave.~1Day.1Day.CBT-REV', 'LOP.Flow-Gen.Inst.0.0.MIXED-REV', 'LOP.Flow-Out.Inst.0.0.MIXED-COMPUTED-REV', 'CGR.Flow-Gen.Ave.1Hour.1Hour.CBT-REV', 'BCL.Flow-Gen.Ave.1Hour.1Hour.CBT-RAW', 'HCR.Flow-Spill.Inst.0.0.MIXED-REV'];
(async () => {
  for (const n of names) for (const unit of ['cfs', 'EN']) {
    const end = new Date(), begin = new Date(Date.now() - 14 * 864e5);
    const r = await fetch(B + '/timeseries?office=NWDP&name=' + encodeURIComponent(n) + '&begin=' + begin.toISOString() + '&end=' + end.toISOString() + '&unit=' + unit + '&page-size=5000', { headers: { Accept: 'application/json;version=2' } });
    const j = await r.json().catch(() => ({})); const v = (j.values || []).filter((x) => x[1] != null);
    console.log(n, unit, r.status, (j.values || []).length, v.length, v.length ? JSON.stringify(v[v.length - 1]) : '', j.units || '');
  }
})();

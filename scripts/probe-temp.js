// TEMPORARY probe (delete after use): published water-temperature targets and below-dam temperature records.
const fs = require('fs'), zlib = require('zlib');
const CW = 'https://cwms-data.usace.army.mil/cwms-data';
const ACC = { headers: { Accept: 'application/json;version=2' } };
const getJ = async (u, o) => { const r = await fetch(u, o); if (!r.ok) throw new Error(r.status + ' ' + (await r.text()).slice(0, 200)); return r.json(); };
const getT = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(r.status + ' ' + (await r.text()).slice(0, 200)); return r.text(); };
const out = { levels: [], sites: '', dv: {}, listings: {}, notes: [] };
(async () => {
  // 1. CWMS location levels mentioning water temperature (all of NWDP).
  for (const mask of ['*Temp-Water*', '*Temp*']) {
    let cursor = null, n = 0;
    do {
      try {
        const j = await getJ(CW + '/levels?office=NWDP&page-size=500&level-id-mask=' + encodeURIComponent(mask) + (cursor ? '&page=' + encodeURIComponent(cursor) : ''), ACC);
        (j.levels || []).forEach((l) => { if (!out.levels.some((x) => x['location-level-id'] === l['location-level-id'] && x['level-date'] === l['level-date'])) out.levels.push(l); });
        cursor = j['next-page']; n++;
      } catch (e) { out.notes.push('levels ' + mask + ' ' + e.message); cursor = null; }
    } while (cursor && n < 20);
  }
  console.log('LEVELS', out.levels.length);
  out.levels.forEach((l) => console.log(' ', l['location-level-id'], '|', l['level-date'], '|', l['level-units-id'], '|', l['constant-value'] != null ? 'const ' + l['constant-value'] : 'seasonal ' + (l['seasonal-values'] || []).map((s) => (s['offset-months'] || 0) + 'm' + (s['offset-minutes'] || 0) + ':' + s.value).join(' ')));
  // 2. USGS sites with water temperature in the basin (Willamette above Salem + Santiam).
  try { out.sites = await getT('https://waterservices.usgs.gov/nwis/site/?format=rdb&bBox=-123.2,43.4,-121.7,44.95&siteType=ST&siteOutput=expanded&siteStatus=active&parameterCd=00010&hasDataTypeCd=dv'); }
  catch (e) { out.notes.push('sites ' + e.message); }
  const rows = out.sites.split('\n').filter((l) => /^USGS\t/.test(l)).map((l) => l.split('\t'));
  console.log('SITES 00010');
  rows.forEach((f) => console.log(' ', f[1], '|', f[2], '|', f[6], f[7], '| DA', f[29]));
  // 3. Daily max / mean water temperature, Dec 2025 – Nov 2026, for every site.
  const sites = rows.map((f) => f[1]);
  for (let i = 0; i < sites.length; i += 10) {
    const grp = sites.slice(i, i + 10);
    try {
      const j = await getJ('https://waterservices.usgs.gov/nwis/dv/?format=json&siteStatus=all&parameterCd=00010&statCd=00001,00003&startDT=2025-12-01&endDT=2026-12-02&sites=' + grp.join(','));
      (j.value.timeSeries || []).forEach((ts) => {
        const site = ts.sourceInfo.siteCode[0].value, st = ((ts.variable.options.option || []).find((o) => o.optionCode) || {}).optionCode;
        const vals = ts.values[0].value.filter((x) => +x.value > -999);
        out.dv[site + ':' + st] = { name: ts.sourceInfo.siteName, d: vals.map((x) => x.dateTime.slice(0, 10)), v: vals.map((x) => +x.value) };
      });
    } catch (e) { out.notes.push('dv ' + grp + ' ' + e.message); }
  }
  console.log('DV', Object.keys(out.dv).map((k) => k + ' ' + out.dv[k].v.length).join(' | '));
  // 4. Document folders (directory listings) for the WFOP and the Willamette TMDL.
  for (const u of ['https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/', 'https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/2025/',
    'https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/2025/final/', 'https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/2024/final/',
    'https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/2022/final/']) {
    try { const t = await getT(u); out.listings[u] = (t.match(/href="[^"]+"/g) || []).map((h) => decodeURIComponent(h.slice(6, -1))); console.log('LIST', u, out.listings[u].join(' ; ')); }
    catch (e) { console.log('LIST', u, 'ERR', e.message); }
  }
  console.log('NOTES', out.notes.join(' | '));
  fs.mkdirSync('probe-out', { recursive: true });
  fs.writeFileSync('probe-out/temp.json.gz', zlib.gzipSync(JSON.stringify(out)));
})().catch((e) => { console.log('ERR', e.stack); process.exit(1); });

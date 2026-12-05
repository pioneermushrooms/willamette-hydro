// Temporary probe: do the cited source documents resolve? (status, type, size, final URL); list the WFOP folders.
const URLS = process.argv.slice(2).length ? process.argv.slice(2) : [
  'https://www.fisheries.noaa.gov/s3/2025-05/wcro-2023-00324-willamette-valley-system-20241226.pdf',
  'https://www.fisheries.noaa.gov/s3//2025-05/wcro-2023-00324-willamette-valley-system-20241226.pdf',
  'https://www.fisheries.noaa.gov/west-coast/endangered-species-conservation/willamette-river-biological-opinion',
  'https://www.fisheries.noaa.gov/resource/document/consultation-willamette-river-basin-flood-control-project',
  'https://www.nwcouncil.org/sites/default/files/willamette_biop_final_part1_july_2008.pdf',
  'https://www.bpa.gov/-/media/Aep/efw/nepa/active/willamette-valley-system-eis/final-supp/WVS_Final_SEIS_Appendix-A.pdf',
  'https://www.oregon.gov/owrd/WRDReports/report%20(final%20Dec%202019).pdf',
  'https://www.oregon.gov/deq/FilterDocs/chpt4temp.pdf',
  'https://cms.oregon.gov/deq/FilterDocs/chpt4temp.pdf',
  'https://www.oregon.gov/deq/wq/tmdls/Pages/willamette2006.aspx',
  'https://www.nwp.usace.army.mil/WVS-EIS/',
];
const DIRS = [
  'https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/',
  'https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/2025/',
  'https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/2025/final/',
  'https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/2026/',
  'https://pweb.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/2025/',
];
const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; link-check)' };
(async () => {
  for (const u of URLS) {
    try { const r = await fetch(u, { headers: UA, redirect: 'follow' }); const b = await r.arrayBuffer();
      console.log('URL ' + r.status + ' ' + (r.headers.get('content-type') || '') + ' ' + b.byteLength + ' ' + u + (r.url !== u ? ' -> ' + r.url : ''));
    } catch (e) { console.log('URL ERR ' + u + ' ' + e.message); }
  }
  for (const d of DIRS) {
    try { const r = await fetch(d, { headers: UA }); const t = await r.text();
      console.log('DIR ' + r.status + ' ' + d);
      (t.match(/href="[^"]+"/gi) || []).map((h) => h.slice(6, -1)).filter((h) => !/^\?|^\/$/.test(h)).slice(0, 80).forEach((h) => console.log('  ' + h));
    } catch (e) { console.log('DIR ERR ' + d + ' ' + e.message); }
  }
})();

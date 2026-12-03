// Temporary probe: where USACE publishes the Willamette water-year / conservation-season designation.
// 1) CWMS location-level catalog (office NWDP) ids mentioning designation / water year / storage forecast.
// 2) SEIS Appendix A text around "Conservation Season Designation".
const { execSync } = require('child_process');
(async () => {
  for (const like of ['*Designation*', '*Water Year*', '*WaterYear*', '*Abundant*', '*Deficit*', '*System*Stor*', 'WVP*', 'WILLAMETTE*', 'WVS*']) {
    try {
      const u = 'https://cwms-data.usace.army.mil/cwms-data/levels?office=NWDP&level-id-mask=' + encodeURIComponent(like) + '&page-size=200';
      const r = await fetch(u, { headers: { Accept: 'application/json;version=2' } }); const j = await r.json();
      const ids = (j['levels'] || j['location-levels'] || []).map((x) => x['location-level-id'] || x.id || JSON.stringify(x).slice(0, 120));
      console.log('LEVELS ' + like + ' (' + r.status + '): ' + ids.slice(0, 40).join(' | '));
    } catch (e) { console.log('LEVELS ' + like + ' fail ' + e.message); }
  }
  for (const like of ['*Water Year*', '*Designation*', 'WVP*', 'Willamette*', '*System*Storage*', '*WSF*']) {
    try {
      const u = 'https://cwms-data.usace.army.mil/cwms-data/catalog/TIMESERIES?office=NWDP&like=' + encodeURIComponent(like) + '&page-size=200';
      const r = await fetch(u, { headers: { Accept: 'application/json;version=2' } }); const j = await r.json();
      console.log('TS ' + like + ' (' + r.status + '): ' + (j.entries || []).map((e) => e.name).slice(0, 40).join(' | '));
    } catch (e) { console.log('TS ' + like + ' fail ' + e.message); }
  }
  try {
    execSync('curl -sL -A "Mozilla/5.0" -o seis.pdf "https://www.bpa.gov/-/media/Aep/efw/nepa/active/willamette-valley-system-eis/final-supp/WVS_Final_SEIS_Appendix-A.pdf" && pdftotext -layout seis.pdf seis.txt');
    console.log(execSync("grep -n -i -B3 -A40 'Conservation Season Designation\\|Abundant\\|Insufficient\\|Deficit' seis.txt | head -400").toString());
  } catch (e) { console.log('SEIS fail ' + e.message); }
})();

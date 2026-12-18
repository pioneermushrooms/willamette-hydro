// Temporary probe: NWRFC forecast history via CWMS (forecast series, versions, forecast endpoints) and the Wayback Machine.
'use strict';
const B = 'https://cwms-data.usace.army.mil/cwms-data/';
const get = async (u, h) => { try { const r = await fetch(u, { headers: h || { Accept: 'application/json;version=2' }, signal: AbortSignal.timeout(60000) }); return { status: r.status, body: await r.text() }; } catch (e) { return { status: 'ERR ' + e.message, body: '' }; } };
const PRJ = ['HCR', 'LOP', 'DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN', 'DET', 'BCL', 'GPR', 'FOS'];
const CP = { JASO3: 'MFWO|JASO|Jasper', GOSO3: 'GOSO|Goshen', VIDO3: 'VIDO|Vida', HARO3: 'HARO|Harrisburg', ALBO3: 'ALBO|Albany', SLMO3: 'SLMO|Salem', JFFO3: 'JFFO|Jefferson', MEHO3: 'MEHO|Mehama' };
(async () => {
  // 1) catalog: forecast-like ids at the projects and anything named for the control points
  const found = [];
  for (const office of ['NWDP', 'NWD', 'NWDM']) {
    for (const like of PRJ.map((c) => c + '.*').concat(['*FCST*', '*RFC*', '*Fcst*'])) {
      let page = null, n = 0;
      do {
        const r = await get(B + 'catalog/TIMESERIES?office=' + office + '&page-size=1000&include-extents=true&like=' + encodeURIComponent(like) + (page ? '&page=' + encodeURIComponent(page) : ''));
        let j = {}; try { j = JSON.parse(r.body); } catch (e) { if (n === 0 && like === 'LOP.*') console.log('CAT', office, like, r.status, r.body.slice(0, 120)); break; }
        (j.entries || []).filter((e) => /RFC|FCST|Fcst|Forecast|CHPS|NWRFC/i.test(e.name)).forEach((e) => found.push([office, e.name, e.extents || []]));
        page = j['next-page']; n++;
      } while (page && n < 20);
    }
  }
  const seen = new Set();
  found.forEach(([office, name, ex]) => {
    if (seen.has(office + name)) return; seen.add(office + name);
    if (!PRJ.some((c) => name.startsWith(c + '.')) && !/WILL|SANT|MCK|JAS|GOS|VID|HAR|ALB|SLM|SALEM|JFF|MEH/i.test(name)) return;
    console.log('FC', office, name, ex.map((x) => (x['version-time'] ? 'v ' + x['version-time'] + ' ' : '') + (x['earliest-time'] || '') + ' → ' + (x['latest-time'] || '') + ' upd ' + (x['last-update'] || '')).join(' | ').slice(0, 400));
  });
  // 2) a versioned forecast series: list versions and one old issuance
  for (const name of ['LOP.Flow-In.Inst.~6Hours.0.RFC-VERSIONED-FCST', 'LOP.Flow-In.Inst.~6Hours.0.RFC-FCST']) {
    const r = await get(B + 'timeseries?office=NWDP&name=' + encodeURIComponent(name) + '&begin=2015-01-01T00:00:00Z&end=2027-01-01T00:00:00Z&page-size=20');
    console.log('TS', name, r.status, r.body.slice(0, 600));
    for (const p of ['timeseries/versions', 'timeseries/' + encodeURIComponent(name) + '/versions']) {
      const v = await get(B + p + '?office=NWDP&name=' + encodeURIComponent(name));
      console.log('VER', p, v.status, v.body.slice(0, 300));
    }
  }
  // 3) forecast endpoints
  for (const p of ['forecast-spec?office=NWDP', 'forecast-instance?office=NWDP', 'forecast-spec?office=NWD', 'forecast/spec?office=NWDP']) {
    const r = await get(B + p); console.log('FCEP', p, r.status, r.body.slice(0, 400));
  }
  // 4) Wayback: snapshots per year of NWRFC / NWPS / AHPS pages
  const urls = { 'nwrfc textPlot LOPO3': 'www.nwrfc.noaa.gov/station/flowplot/textPlot.cgi?id=LOPO3*', 'nwrfc textPlot HARO3': 'www.nwrfc.noaa.gov/station/flowplot/textPlot.cgi?id=HARO3*',
    'nwrfc textPlot SLMO3': 'www.nwrfc.noaa.gov/station/flowplot/textPlot.cgi?id=SLMO3*', 'nwrfc flowplot LOPO3': 'www.nwrfc.noaa.gov/river/station/flowplot/flowplot.cgi?lid=LOPO3*',
    'nwrfc flowplot SLMO3': 'www.nwrfc.noaa.gov/river/station/flowplot/flowplot.cgi?lid=SLMO3*', 'ahps hydrograph haro3': 'water.weather.gov/ahps2/hydrograph.php?gage=haro3*',
    'ahps hydrograph slmo3': 'water.weather.gov/ahps2/hydrograph.php?gage=slmo3*', 'ahps xml slmo3': 'water.weather.gov/ahps2/hydrograph_to_xml.php?gage=slmo3*',
    'nwps slmo3': 'water.noaa.gov/gauges/slmo3*', 'nwrfc rfc_fcst': 'www.nwrfc.noaa.gov/rfc/*' };
  for (const [k, u] of Object.entries(urls)) {
    const r = await get('https://web.archive.org/cdx/search/cdx?url=' + encodeURIComponent(u) + '&output=json&fl=timestamp,statuscode&filter=statuscode:200&limit=20000', { Accept: 'application/json' });
    let rows = []; try { rows = JSON.parse(r.body).slice(1); } catch (e) { console.log('WB', k, r.status, r.body.slice(0, 100)); continue; }
    const by = {}; rows.forEach((x) => { const y = x[0].slice(0, 4); by[y] = (by[y] || 0) + 1; });
    const storm = (a, b) => rows.filter((x) => x[0] >= a && x[0] <= b).length;
    console.log('WB', k, rows.length, JSON.stringify(by), 'storms: Dec15', storm('20151201', '20151231'), 'FebApr19', storm('20190201', '20190430'), 'Jan21', storm('20210101', '20210131'), 'Dec25', storm('20251201', '20251231'));
  }
})();

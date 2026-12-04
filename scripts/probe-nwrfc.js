// TEMPORARY probe (delete after use): does NWRFC offer past inflow forecasts?
const pages = ['https://www.nwrfc.noaa.gov/station/flowplot/textPlot.cgi?id=LOPO3&pe=QI', 'https://www.nwrfc.noaa.gov/river/station/flowplot/flowplot.cgi?lid=LOPO3',
  'https://www.nwrfc.noaa.gov/misc/downloads/', 'https://www.nwrfc.noaa.gov/misc/downloads/downloads.php', 'https://www.nwrfc.noaa.gov/verification/', 'https://www.nwrfc.noaa.gov/rfc/',
  'https://www.nwrfc.noaa.gov/station/flowplot/textPlot.cgi?id=LOPO3&pe=QI&issuedate=2026-11-20', 'https://www.nwrfc.noaa.gov/xml/xml.cgi?id=LOPO3&pe=QI&dtype=b&numdays=10',
  'https://www.nwrfc.noaa.gov/station/flowplot/flowplot.cgi?lid=LOPO3&pe=QI&archive=1', 'https://www.nwrfc.noaa.gov/water_supply/', 'https://www.nwrfc.noaa.gov/misc/downloads/downloads.php?section=rfc'];
(async () => {
  for (const u of pages) {
    try {
      const r = await fetch(u, { headers: { 'User-Agent': 'willamette-hydro probe (GitHub Actions)' } }); const t = await r.text();
      const links = [...new Set((t.match(/href="[^"]+"/gi) || []).map((h) => h.slice(6, -1)))].filter((h) => /archiv|hindcast|histor|previous|past|verif|download|csv|xml|issue|date/i.test(h));
      const forms = (t.match(/<(form|input|select)[^>]*>/gi) || []).slice(0, 30);
      console.log('\n=== ' + r.status + ' ' + u + ' (' + t.length + ' bytes)');
      console.log(' links:', links.slice(0, 60).join(' | '));
      console.log(' forms:', forms.join(' '));
      if (/xml/.test(u)) console.log(' head:', t.slice(0, 800).replace(/\s+/g, ' '));
      const m = t.match(/[^.]{0,120}(archiv|hindcast|previous forecast|past forecast)[^.]{0,160}/gi); if (m) console.log(' text:', m.slice(0, 8).join(' || '));
    } catch (e) { console.log('\n=== ERR ' + u + ' ' + e.message); }
  }
})();

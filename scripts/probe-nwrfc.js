// TEMPORARY probe (delete after use): verify_table.cgi form and script.
(async () => {
  const r = await fetch('https://www.nwrfc.noaa.gov/verification/verify_table.cgi?id=LOPO3', { headers: { 'User-Agent': 'willamette-hydro probe (GitHub Actions)' } });
  const t = await r.text();
  console.log('=== FORMS'); (t.match(/<form[\s\S]*?<\/form>/gi) || []).forEach((f) => console.log(f.replace(/\s+/g, ' ').slice(0, 3000)));
  console.log('=== INPUTS'); (t.match(/<(input|select|option|button)[^>]*>/gi) || []).forEach((x) => console.log(x));
  console.log('=== SCRIPTS'); (t.match(/<script[\s\S]*?<\/script>/gi) || []).forEach((s) => console.log(s.replace(/\s+/g, ' ').slice(0, 2500)));
  console.log('=== HEAD OF TABLE'); const i = t.indexOf('Lead Time'); console.log(t.slice(Math.max(0, i - 1500), i + 1500));
})();

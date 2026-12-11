// Temporary (probe): which site events reached level 'alert' today (Pacific), reconstructed where the sources allow.
'use strict';
const EV = require('../js/events.js'), W = require('../js/weather.js'), HZ = require('../js/hazards.js'), N = require('../js/nwps.js'), H = require('../js/data.js'), fs = require('fs');
const HOUR = 3600e3, now = Date.now();
const pacMid = (() => { const d = new Date(now - 8 * HOUR); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 8); })();
(async () => {
  const out = [];
  // rain / wind: replay the detector hour by hour over today's weather (summarize cuts at `now`)
  const wx = await W.load({ force: true });
  for (let t = pacMid + HOUR; t <= now; t += HOUR) {
    const ev = EV.detect({ at: t - HOUR, wx }, { at: t, wx }, t).filter((e) => e.level === 'alert');
    ev.forEach((e) => out.push(['~' + new Date(t).toISOString().slice(11, 16) + 'Z', e.kind, e.title, e.detail]));
  }
  // NWS warnings issued today in the site's area (the page's own filter, parseAlerts)
  try {
    const j = await H.http.fetchJson('https://api.weather.gov/alerts?area=OR&start=' + new Date(pacMid).toISOString().slice(0, 19) + 'Z', { headers: { Accept: 'application/geo+json' } }, 30000, 2);
    HZ.parseAlerts(j).filter((x) => /warning/i.test(x.event)).forEach((x) => out.push([x.onset ? new Date(x.onset).toISOString().slice(11, 16) + 'Z' : '?', 'alert', x.event, x.area]));
  } catch (e) { out.push(['-', 'alert', 'NWS history failed', e.message]); }
  // fires discovered today within 25 mi of a dam
  try { const hz = await HZ.load({ force: true }); (hz.fires || []).filter((f) => f.near && f.near.mi <= 25 && f.discovered >= pacMid).forEach((f) => out.push(['?', 'fire', 'New fire ' + f.name, f.near.mi + ' mi from ' + f.near.code])); } catch (e) { out.push(['-', 'fire', 'failed', e.message]); }
  // BPA line trips today
  try { const b = JSON.parse(fs.readFileSync('data/bpa-outages.json', 'utf8')); (b.items || []).filter((x) => Date.parse(x.out) >= pacMid && /auto/i.test(x.type || '')).forEach((x) => out.push([x.out, 'power', 'BPA line tripped: ' + x.name, x.type])); } catch (e) { out.push(['-', 'power', 'bpa file', e.message]); }
  // NWS river forecasts issued today with a minor-flood or higher peak
  try { const all = await N.loadAll({ force: true }); Object.keys(all).forEach((id) => { const g = all[id].gauge; if (!g || !g.forecast || g.forecast.issued < pacMid) return; const pk = N.forecastPeak(g, now); if (pk && ['minor', 'moderate', 'major'].indexOf(pk.category) >= 0) out.push([new Date(g.forecast.issued).toISOString().slice(11, 16) + 'Z', 'forecast', 'NWS forecast ' + id, pk.category + ' ' + pk.stage]); }); } catch (e) { out.push(['-', 'forecast', 'failed', e.message]); }
  console.log('ALERT-LEVEL EVENTS TODAY (since ' + new Date(pacMid).toISOString() + '):');
  out.forEach((r) => console.log('  ' + r.join(' | ')));
  if (!out.length) console.log('  none reconstructed');
  console.log('power outages (≥ 250 customers / utility totals) have no history: not reconstructable');
})();

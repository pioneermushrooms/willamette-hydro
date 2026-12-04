// TEMPORARY probe (delete after use): js/layers.js long-range USGS strips against the live API.
const H = require('../js/data.js'); H.history = require('../js/history.js');
const LY = require('../js/layers.js'), DAY = 864e5, end = Date.now();
const jobs = [['14150000', 'turb', 365], ['14150000', 'turb', 182], ['14159500', 'turb', 365], ['14162500', 'turb', 365], ['14150000', 'temp', 365], ['14150000', 'stage', 365], ['14158050', 'stage', 182], ['14166000', 'stage', 365], ['14166000', 'flow', 365]];
(async () => {
  for (const [site, p, d] of jobs) {
    const t = Date.now();
    try { const r = await LY.usgs(site, p, end - d * DAY, end); const s = r.s || { t: [], v: [] };
      console.log('LY', site, p, d + 'd', r.how, 'points', s.t.length, 'first', s.t.length ? new Date(s.t[0]).toISOString().slice(0, 10) : '-', 'last', s.t.length ? new Date(s.t[s.t.length - 1]).toISOString().slice(0, 10) : '-', 'range', s.t.length ? Math.min(...s.v).toFixed(1) + '–' + Math.max(...s.v).toFixed(1) : '-', (Date.now() - t) + 'ms'); }
    catch (e) { console.log('LY', site, p, 'ERR', e.message); }
  }
})();

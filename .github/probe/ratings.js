// Temporary probe: USGS stage-discharge ratings for the gages below the dams (printed as JSON lines).
const R = require('../../js/ratings.js');
const sites = ['14145500', '14150000', '14151000', '14159500', '14162200', '14187200', '14153500', '14155500', '14181500', '14183000', '14169000', '14166500'];
(async () => {
  for (const s of sites) {
    try { const e = await R.load(R.usgsDef(s)); const d = e.data; console.log('RATING ' + JSON.stringify({ site: s, ratingId: d.ratingId, shifted: d.shifted, baseOnly: d.baseOnly, xs: d.xs, ys: d.ys })); }
    catch (err) { console.log('RATING-FAIL ' + s + ' ' + err.message); }
  }
})();

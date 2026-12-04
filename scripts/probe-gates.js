// Temporary probe (delete after use): parsed outlet ratings for UI previews (compact JSON + gzip + base64 per line).
const RT = require('../js/ratings.js'), zlib = require('zlib');
const ids = ['LOP-RegulatingOutlets', 'CGR-RegulatingOutlets-1Gate', 'CGR-RegulatingOutlets-2Gates', 'FRN-SluiceGate', 'FRN-RegulatingOutlets', 'LOP-Spillway'].map((x) => x + '.Opening,Elev-Forebay;Flow.Standard.CENWP');
(async () => {
  for (const id of ids) {
    const r = await fetch('https://cwms-data.usace.army.mil/cwms-data/ratings/' + encodeURIComponent(id) + '?office=NWDP', { headers: { Accept: 'application/json;version=2' } });
    const d = RT.parseCwms(await r.json());
    console.log('RJSON ' + id + ' ' + zlib.gzipSync(JSON.stringify(d)).toString('base64'));
  }
})().catch((e) => console.log('ERR', e.stack));

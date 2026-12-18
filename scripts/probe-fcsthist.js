'use strict';
const get = async (u) => { try { const r = await fetch(u, { signal: AbortSignal.timeout(90000) }); return { status: r.status, body: await r.text() }; } catch (e) { return { status: 'ERR ' + e.message, body: '' }; } };
const IDS = /\b(LOPO3|HCRO3|DEXO3|JASO3|GOSO3|VIDO3|HARO3|ALBO3|SLMO3|JFFO3|MEHO3|EUGO3)\b/g;
(async () => {
  for (const pil of ['RVMPQR', 'RVSPQR', 'RRMPDX', 'RVAPQR', 'RVDPQR', 'RTPOR']) for (const d of ['2015-12-08', '2025-12-01']) {
    const r = await get('https://mesonet.agron.iastate.edu/cgi-bin/afos/retrieve.py?pil=' + pil + '&sdate=' + d + '&edate=' + d.slice(0, 8) + String(+d.slice(8) + 1).padStart(2, '0') + '&fmt=text&limit=3');
    const ids = Array.from(new Set(r.body.match(IDS) || []));
    console.log('## ' + pil + ' ' + d + ' → ' + r.body.length + ' B, ids ' + ids.join(' '));
    const m = /(SLMO3|HARO3|ALBO3)[^\n]*\n(?:[^\n]*\n){0,4}/.exec(r.body); if (m) console.log(m[0].slice(0, 500));
    if (!ids.length && r.body.length > 100) console.log(r.body.slice(0, 500));
  }
})();

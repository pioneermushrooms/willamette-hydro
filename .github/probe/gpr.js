// Probe: Green Peter inflow, Nov 15 – now: actual (CWMS hourly, daily means) vs what each schedule day assumed vs NWRFC.
const fs = require('fs'), zlib = require('zlib'), path = require('path');
const H = require(process.cwd() + '/js/data.js'); H.history = require(process.cwd() + '/js/history.js');
const HOUR = 3600e3, DAY = 24 * HOUR, now = Date.now(), a = Date.UTC(2026, 10, 15, 8);
const gp = H.projects.find((p) => p.code === 'GPR');
const key = (t) => new Date(t - 8 * HOUR).toISOString().slice(0, 10);
(async () => {
  const out = {};
  for (const [k, spec] of [['in', gp.series.inflow], ['out', gp.series.out], ['elev', gp.series.elev]]) {
    const parts = [], chunks = [];
    for (let s = a; s < now; s += 15 * DAY) chunks.push([s, Math.min(now, s + 15 * DAY)]);
    for (const c of chunks) parts.push(await H.fetchCwms(spec, c[0], c[1]).catch((e) => ({ t: [], v: [] })));
    out[k] = H.history.joinChunks(parts, chunks, HOUR);
    console.log(k, spec.name, out[k].t.length, 'h, last', new Date(out[k].t[out[k].t.length - 1]).toISOString());
  }
  const day = (s, d) => { let sum = 0, n = 0; s.t.forEach((t, i) => { if (key(t) === d) { sum += s.v[i]; n++; } }); return n ? Math.round(sum / n) : null; };
  // NWRFC archive: GPR forecasts issued that day, the mean of the first 24 h.
  const nw = {};
  ['2026-11', '2026-12'].forEach((m) => { try { zlib.gunzipSync(fs.readFileSync('data/inflowfc-archive/' + m + '.jsonl.gz')).toString().trim().split('\n').forEach((l) => { const r = JSON.parse(l); if (r.c !== 'GPR') return; const d = key(Date.parse(r.i)); const f24 = r.f.filter((x) => x[0] <= 24.5).map((x) => x[1]); if (f24.length) nw[d] = Math.round(f24.reduce((s, v) => s + v, 0) / f24.length); }); } catch (e) {} });
  console.log('date        actualIn  actualOut  pool   | schedule: inflowMean src  plan24hIn  release24 | NWRFC 24h');
  for (let t = a; t < now; t += DAY) {
    const d = key(t + 12 * HOUR);
    let s = null; try { s = JSON.parse(fs.readFileSync('data/schedule/' + d + '.json', 'utf8')).schedule.projects.find((p) => p.code === 'GPR'); } catch (e) {}
    const pi = s && s.expect && s.expect.I ? Math.round(s.expect.I.slice(0, 24).reduce((x, y) => x + y, 0) / 24) : null;
    const el = (() => { let v = null; out.elev.t.forEach((tt, i) => { if (key(tt) === d) v = out.elev.v[i]; }); return v == null ? null : v.toFixed(1); })();
    console.log(d, String(day(out.in, d)).padStart(8), String(day(out.out, d)).padStart(9), String(el).padStart(7), '|', s ? String(Math.round(s.inflowMean)).padStart(6) + ' ' + (s.inflowSrc || '').slice(0, 28).padEnd(28) + String(pi).padStart(7) + String(s.release24).padStart(8) : ' (no schedule file)', '|', nw[d] != null ? nw[d] : '-');
  }
})();

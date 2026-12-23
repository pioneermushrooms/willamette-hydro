/*
 * Forecast vs reality: every forecast run kept per issuance (scripts/fcst-log.js -> data/fcst-log/), the observed values on
 * the same 6-h blocks, and a verification summary. Pure helpers shared by the script, the checks and the page.
 *   Blocks are 6 h, aligned to UTC 00/06/12/18 (like data/weather/models.json blocks). A block's time is its start.
 *   Lead windows of a run issued at block start s: 24 h = blocks 0–3 ([s, s+24h)), 48 h = blocks 4–7, 72 h = blocks 8–11.
 * Browser: window.HYDRO.fcstlog. Node: module.exports.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (root.HYDRO = root.HYDRO || {}).fcstlog = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var HOUR = 3600e3, BLOCK = 6 * HOUR, LEADS = [24, 48, 72];
  var BUST = { fcstIn: 1.0, obsIn: 0.4 };   // a 24-h window forecast ≥ 1 in that got ≤ 0.4 in
  var MISS = { fcstIn: 0.25, obsIn: 1.0 };  // forecast ≤ 0.25 in, got ≥ 1 in
  var r2 = function (v) { return v == null || !isFinite(v) ? null : Math.round(v * 100) / 100; };

  function blockStart(t) { return Math.floor(t / BLOCK) * BLOCK; }
  // Hourly values from t0 -> 6-h block totals { start, v } (only whole blocks; start = first block boundary ≥ t0).
  function blocks(hourly, t0, n, how) {
    var start = Math.ceil(t0 / BLOCK) * BLOCK, off = Math.round((start - t0) / HOUR), v = [];
    for (var b = 0; b < n; b++) {
      var t = 0, k = 0;
      for (var h = 0; h < 6; h++) { var x = hourly[off + b * 6 + h]; if (x != null && isFinite(x)) { t += x; k++; } }
      v.push(k === 6 ? r2(how === 'mean' ? t / 6 : t) : (how === 'mean' && k >= 3 ? r2(t / k) : null));
    }
    return { start: start, v: v };
  }
  // Cumulative hourly curve from t0 (cum[k] = total through hour k) -> block totals on the given block grid.
  function cumBlocks(cum, t0, start, n) {
    var at = function (T) { var k = Math.round((T - t0) / HOUR) - 1; return k < 0 ? 0 : k < cum.length ? cum[k] : null; };
    var v = [];
    for (var b = 0; b < n; b++) { var a = at(start + b * BLOCK), e = at(start + (b + 1) * BLOCK); v.push(a == null || e == null ? null : r2(Math.max(0, e - a))); }
    return v;
  }
  // Median of the models' 6-h blocks, block by block.
  function medianBlocks(models) {
    var ks = Object.keys(models || {}), n = ks.length ? Math.max.apply(null, ks.map(function (m) { return models[m].length; })) : 0, out = [];
    for (var b = 0; b < n; b++) {
      var xs = ks.map(function (m) { return models[m][b]; }).filter(function (x) { return x != null; }).sort(function (a, c) { return a - c; });
      out.push(xs.length ? r2(xs.length % 2 ? xs[xs.length >> 1] : (xs[xs.length / 2 - 1] + xs[xs.length / 2]) / 2) : null);
    }
    return out;
  }
  // Observed block value at time T from { start, v } series (null when absent).
  function obsAt(o, T) { if (!o) return null; var k = Math.round((T - o.start) / BLOCK); return k >= 0 && k < o.v.length ? o.v[k] : null; }
  // Sum of a run's blocks over a lead window, and the observed sum on the same blocks (all blocks needed).
  function windowPair(run, obs, lead) {
    var f = 0, o = 0;
    for (var b = (lead - 24) / 6; b < lead / 6; b++) {
      var fv = run.v[b], ov = obsAt(obs, run.start + b * BLOCK);
      if (fv == null || ov == null) return null;
      f += fv; o += ov;
    }
    return { f: r2(f), o: r2(o), t: run.start + (lead - 24) * HOUR };
  }
  // Rain verification for one basin area: runs [{ cycle, start, v }] vs observed blocks -> per lead { n, fcst, obs, bias,
  // mae } (sums in inches; bias = forecast total / observed total), plus busts and misses on the 24-h lead.
  function verifyRain(runs, obs) {
    var out = { leads: {}, busts: [], misses: [] };
    LEADS.forEach(function (L) {
      var n = 0, sf = 0, so = 0, ae = 0;
      runs.forEach(function (r) {
        var p = windowPair(r, obs, L);
        if (!p) return;
        n++; sf += p.f; so += p.o; ae += Math.abs(p.f - p.o);
        if (L === 24 && p.f >= BUST.fcstIn && p.o <= BUST.obsIn) out.busts.push({ cycle: r.cycle, from: p.t, fcst: p.f, obs: p.o });
        if (L === 24 && p.f <= MISS.fcstIn && p.o >= MISS.obsIn) out.misses.push({ cycle: r.cycle, from: p.t, fcst: p.f, obs: p.o });
      });
      out.leads[L] = { n: n, fcst: r2(sf), obs: r2(so), bias: so > 0 ? r2(sf / so) : null, mae: n ? r2(ae / n) : null };
    });
    out.busts.sort(function (a, b) { return b.from - a.from; });
    out.misses.sort(function (a, b) { return b.from - a.from; });
    return out;
  }
  // Flow verification (inflow or river flow): issuances [{ issued, t: [ms], v: [cfs] }] vs observed 6-h mean blocks ->
  // per lead { n, bias (mean forecast / mean observed), mape (mean |error| / observed) } at the step nearest issued + lead.
  function verifyFlow(issues, obs) {
    var out = {};
    LEADS.forEach(function (L) {
      var n = 0, sf = 0, so = 0, ape = 0;
      issues.forEach(function (x) {
        var T = x.issued + L * HOUR, best = -1, bd = 3 * HOUR;
        for (var i = 0; i < x.t.length; i++) { var d = Math.abs(x.t[i] - T); if (d <= bd && x.v[i] != null) { bd = d; best = i; } }
        if (best < 0) return;
        var o = obsAt(obs, blockStart(x.t[best]));
        if (o == null || !(o > 0)) return;
        n++; sf += x.v[best]; so += o; ape += Math.abs(x.v[best] - o) / o;
      });
      out[L] = { n: n, bias: so > 0 ? r2(sf / so) : null, mape: n ? r2(ape / n) : null };
    });
    return out;
  }
  function monthOf(t) { return new Date(t).toISOString().slice(0, 7); }
  // The model cycle a weather fetch at time t served: the newest record's cycle with at ≤ t (records: rain log lines
  // { cycle, at }); null when none. Open-Meteo has no run id, so the fetch time maps to the cycle logged then.
  function cycleAt(records, t) {
    var best = null;
    (records || []).forEach(function (r) { if (r.at <= t && (!best || r.at > best.at || (r.at === best.at && r.cycle > best.cycle))) best = r; });
    return best ? best.cycle : null;
  }

  return { HOUR: HOUR, BLOCK: BLOCK, LEADS: LEADS, BUST: BUST, MISS: MISS, blockStart: blockStart, blocks: blocks, cumBlocks: cumBlocks,
    medianBlocks: medianBlocks, cycleAt: cycleAt, obsAt: obsAt, windowPair: windowPair, verifyRain: verifyRain, verifyFlow: verifyFlow, monthOf: monthOf };
});

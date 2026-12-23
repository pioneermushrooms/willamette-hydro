/*
 * Gathers the inputs of the schedule engine (js/schedule-engine.js) — the same code in the browser
 * (Schedule tab) and in Node (scripts/schedule.js). Fetching goes through the site's own modules:
 * CWMS (data.js fetchCwms, history.js cwmsChunks), USGS (data.js usgsFetch), ratings.js, cwms-levels.js
 * + layers.js (published IRRM / injunction targets), NWPS gauge metadata (NWS action flows).
 *
 * gather(H, env) -> Promise<inp>. env: { now, snap (live snapshot: projects[id].{elev,pool,out,outNow,inflow,rule}),
 *   fc (parsed NWRFC inflow forecasts: { projects: { CODE: { t, v } } }), hours, mode, ramp, ramps, tier, bounds, years,
 *   cache: { get(k), set(k, v) } (optional; history is cached per day) }
 *
 * Browser: window.HYDRO.scheduleInputs. Node: module.exports.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HYDRO.scheduleInputs = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var HOUR = 3600 * 1000, DAY = 24 * HOUR;
  var NWPS = 'https://api.water.noaa.gov/nwps/v1/gauges/';

  function dkey(t) { return new Date(t).toISOString().slice(0, 10); }

  /*
   * Release and inflow now for a project from the live snapshot, not trusting a frozen feed. USACE's CBT release / inflow
   * for Lookout Point, Green Peter and Detroit can stop for hours while the pools keep updating. When the last value is
   * more than STALE_H (release) / STALE_IN_H (inflow, 6-hour averages) old:
   *   release: the re-regulating dam below's release (USGS-continued) less the difference between the two over the day
   *            before the feed stopped (held); else the last value, flagged;
   *   inflow:  release + the pool's storage change since the feed stopped (mass balance); else the last 24 h, flagged.
   * -> { Q0, outT, inflowMean, stale: bool, note: text | null }.
   */
  // The release feed is hourly; the inflow feed is 6-hour averages (CBT-COMPUTED Ave.15Minutes.6Hours), so routinely
  // up to ~7 h old at the top of a 6-h block.
  var STALE_H = 3, STALE_IN_H = 8, AF = 3600 / 43560;
  function meanOver(s, a, b) { if (!s || !s.t) return null; var sum = 0, k = 0; for (var i = 0; i < s.t.length; i++) if (s.t[i] >= a && s.t[i] < b && s.v[i] != null) { sum += s.v[i]; k++; } return k ? sum / k : null; }
  // Each project's last release change before t0 (operable mode: the hold / no-reversal rules carry across issues):
  // the latest hour whose release differs from the hour before by ≥ max(50 cfs, 5 %), from the release record.
  function lastChanges(projects, t0) {
    var o = {};
    Object.keys(projects).forEach(function (c) {
      var s = projects[c].outHist; if (!s || !s.t || s.t.length < 2) return;
      for (var i = s.t.length - 1; i > 0; i--) {
        if (s.t[i] > t0 || s.v[i] == null || s.v[i - 1] == null) continue;
        if (t0 - s.t[i] > 3 * 24 * 3600e3) break;
        var a = s.v[i - 1], b = s.v[i];
        if (Math.abs(b - a) >= Math.max(50, 0.05 * Math.max(a, b))) { o[c] = { t: s.t[i], dir: b > a ? 1 : -1 }; break; }
      }
    });
    return o;
  }
  // data/forecast/controlpoints.json -> { pointId: { t, q (cfs), issued } } (flow steps with a value only).
  function cpForecasts(doc) {
    var out = {};
    if (!doc || !doc.points) return out;
    Object.keys(doc.points).forEach(function (site) {
      var p = doc.points[site], id = p && (p.id || (doc.ids && Object.keys(doc.ids).filter(function (k) { return doc.ids[k] === site; })[0]));
      if (!id || !p.t || !p.flow) return;
      var t = [], q = [];
      p.t.forEach(function (x, i) { if (p.flow[i] != null && isFinite(p.flow[i])) { t.push(x); q.push(p.flow[i]); } });
      if (t.length > 1) out[id] = { t: t, q: q, issued: p.issued || null, lid: p.lid || null };
    });
    return out;
  }
  function liveFlows(H, snap, code, now, rating) {
    var C = H.scheduleCore, E = H.scheduleEngine, byCode = {};
    H.projects.forEach(function (p) { byCode[p.code] = p; });
    var p = byCode[code], d = p && snap && snap.projects[p.id] || {}, outS = d.outNow || d.out, out = H.latest(outS), inS = d.inflow;
    var res = { Q0: out ? out.v : null, outT: out ? out.t : null, inflowMean: C.recentMean(inS), stale: false, note: null }, notes = [];
    var hrs = function (t) { return Math.round((now - t) / HOUR); };
    if (out && now - out.t > STALE_H * HOUR) {
      res.stale = true;
      var dc = E.FEEDS_INTO && E.FEEDS_INTO[code], dd = dc && byCode[dc] ? snap.projects[byCode[dc].id] || {} : null, dS = dd ? dd.outNow || dd.out : null, qd = H.latest(dS);
      var off = dS ? (meanOver(dS, out.t - DAY, out.t + 1) - meanOver(outS, out.t - DAY, out.t + 1)) : null;
      if (qd && now - qd.t <= STALE_H * HOUR && off != null && isFinite(off)) {
        res.Q0 = Math.max(0, Math.round(qd.v - off)); res.outT = qd.t;
        notes.push('USACE release data stopped ' + hrs(out.t) + ' h ago: release estimated from ' + byCode[dc].name + '’s ' + Math.round(qd.v) + ' cfs less the ' + Math.round(off) + ' cfs difference before it stopped');
      } else notes.push('USACE release data stopped ' + hrs(out.t) + ' h ago: its last value (' + Math.round(out.v) + ' cfs) is used');
    }
    var inLast = inS && inS.t && inS.t.length ? inS.t[inS.t.length - 1] : null;
    if (inLast != null && now - inLast > STALE_IN_H * HOUR) {
      res.stale = true; res.inStale = true;
      var P = d.pool || d.elev, e1 = H.latest(P), e0 = P ? H.interpolate(P, inLast) : null, rt = null;
      try { rt = rating && H.drawdown ? H.drawdown.makeRating(rating.xs, rating.ys) : null; } catch (e) { rt = null; }
      var dt = e1 ? (e1.t - inLast) / HOUR : 0;
      if (rt && e1 && e0 != null && dt >= STALE_IN_H && res.Q0 != null) {
        try { res.inflowMean = Math.max(0, Math.round(res.Q0 + (rt.stor(e1.v) - rt.stor(e0)) / (dt * AF))); notes.push('USACE inflow data stopped ' + hrs(inLast) + ' h ago: inflow estimated from the pool change since then and the release (' + res.inflowMean + ' cfs)'); }
        catch (e) { notes.push('USACE inflow data stopped ' + hrs(inLast) + ' h ago: its last day is used'); }
      } else notes.push('USACE inflow data stopped ' + hrs(inLast) + ' h ago: its last day is used');
    }
    res.note = notes.length ? notes.join('; ') + '.' : null;
    return res;
  }

  function gather(H, env) {
    var C = H.scheduleCore, E = H.scheduleEngine, now = env.now || Date.now(), t0 = Math.ceil(now / HOUR) * HOUR, t1 = t0 + env.hours * HOUR;
    var cache = env.cache || { get: function () { return undefined; }, set: function () {} };
    var years = env.years || 10, byCode = {};
    H.projects.forEach(function (p) { byCode[p.code] = p; });
    var cached = function (k, make) { var v = cache.get(k); if (v !== undefined) return Promise.resolve(v); return make().then(function (x) { cache.set(k, x); return x; }); };

    function rating(p) {
      var def = H.ratings.cwmsDefs('storage', p.code)[0];
      return H.ratings.load(def).then(function (e) { var d = e.data; return d.kind === '1d' ? { xs: d.xs, ys: d.ys } : null; }, function () { return null; });
    }
    // USGS stage–discharge rating of the gage below the dam (ramp limits given in ft/hr, js/ramps.js).
    function gage(p) {
      var RA = E.ramps, g = RA && RA.RULES[p.code] && RA.RULES[p.code].gage;
      if (!g || !H.ratings.usgsDef) return Promise.resolve(null);
      return H.ratings.load(H.ratings.usgsDef(g)).then(function (e) { var d = e.data; return d && d.xs && d.xs.length > 1 ? { xs: d.xs, ys: d.ys, site: g } : null; }, function () { return null; });
    }
    // 1 Nov of the conservation season (Apr–Oct; null otherwise): the mainstem season budget's floor (seasonEnd).
    var tNov = (function () { var d = new Date(t0 - 8 * HOUR), m = d.getUTCMonth(); return m >= 3 && m <= 9 ? Date.UTC(d.getUTCFullYear(), 10, 1, 20) : null; })();
    var tAhead = t1 + ((E && E.REFILL_AHEAD_D) || 21) * DAY;
    function rule(p) { return H.fetchCwms(p.series.rule, t0 - 2 * DAY, Math.max(tAhead, tNov || 0) + 2 * DAY).then(function (s) { return s; }, function () { return null; }); }
    function target(p) {
      if (!H.levels || !H.layers) return Promise.resolve(null);
      return H.levels.fetchProjectLevels(p.code).then(function (lv) {
        var tg = lv ? H.layers.targetFor(p.code, lv) : null, entry = tg ? H.levels.pick(lv, tg.id, now) : null, eNov = tg && tNov ? H.levels.pick(lv, tg.id, tNov) : null;
        var at = tg ? function (tt) { var e = H.levels.pick(lv, tg.id, tt); return e ? H.levels.evalSeasonal(e, tt) : null; } : null;
        return tg ? { label: tg.label, end: entry ? H.levels.evalSeasonal(entry, t1) : null, nov: eNov ? H.levels.evalSeasonal(eNov, tNov) : null, at: at, inForce: !!entry } : null;
      }, function () { return null; });
    }
    function hist(p) {
      return cached('sched-hist:' + p.code + ':' + dkey(t0) + ':' + env.hours + ':' + years, function () {
        var get = p.gage
          ? H.usgsFetch({ sites: [p.gage.site], codes: ['00060'], daily: true, stat: '00003', start: now - (years + 1) * 366 * DAY, end: now }, 60000).then(function (j) { return H.history.parseUsgs(j, true)['00060']; })
          : Promise.all(Array.apply(null, { length: years }).map(function (_, i) {
            var y = i + 1, a = t0 - 12 * DAY - y * 365.25 * DAY, b = t1 + 12 * DAY - y * 365.25 * DAY;
            return H.history.cwmsChunks(p.series.out, a, b).then(function (s) { return H.history.bucketMean(s, DAY); }, function () { return { t: [], v: [] }; });
          })).then(function (parts) { var s = { t: [], v: [] }; parts.forEach(function (x) { s.t = s.t.concat(x.t); s.v = s.v.concat(x.v); }); return s; });
        return get.then(function (s) { return C.windowStats(s, t0, t1, { years: years, now: now }); }, function () { return null; });
      });
    }
    function gauges() {
      var pts = E.POINTS, sites = pts.map(function (p) { return p.site; });
      var nowP = H.usgsFetch({ sites: sites, codes: ['00060'], period: 'PT6H' }, 45000).then(function (j) { return H.parseUsgs(j); }, function () { return {}; });
      var histP = cached('sched-gauges:' + dkey(t0) + ':' + env.hours + ':' + years, function () {
        return H.usgsFetch({ sites: sites, codes: ['00060'], daily: true, stat: '00003', start: now - (years + 1) * 366 * DAY, end: now }, 60000).then(function (j) {
          var by = {};
          ((j && j.value && j.value.timeSeries) || []).forEach(function (ts) {
            var site = ts.sourceInfo.siteCode[0].value, s = H.history.parseUsgs({ value: { timeSeries: [ts] } }, true)['00060'];
            if (s) by[site] = C.windowStats(s, t0, t1, { years: years, now: now });
          });
          return by;
        }, function () { return {}; });
      });
      var actP = Promise.all(pts.map(function (p) {
        if (!p.lid) return Promise.resolve(null);
        return H.http.fetchJson(NWPS + p.lid, {}, 20000, 2).then(function (j) {
          var cats = j && j.flood && j.flood.categories, cf = function (k) { var f = cats && cats[k] && +cats[k].flow; return f > 0 ? (f < 1000 ? f * 1000 : f) : null; };   // NWPS gives kcfs for some gauges
          return { action: cf('action'), minor: cf('minor') };
        }, function () { return null; });
      }));
      // NWS river forecasts at the control points (env.cpFc: data/forecast/controlpoints.json, refreshed by alerts.yml), for the flood caps.
      var fcP = Promise.resolve(cpForecasts(env.cpFc));
      return Promise.all([nowP, histP, actP, fcP]).then(function (r) {
        var out = {}, fcs = r[3] || {};
        pts.forEach(function (p, i) { var s = r[0][p.site] && r[0][p.site].flow, l = s && s.t.length ? { t: s.t[s.t.length - 1], v: s.v[s.v.length - 1] } : null; out[p.id] = { name: p.name, now: l ? l.v : null, t: l ? l.t : null, action: r[2][i] ? r[2][i].action : null, minor: r[2][i] ? r[2][i].minor : null, hist: r[1][p.site] || null, fc: fcs[p.id] && fcs[p.id].t && fcs[p.id].q ? fcs[p.id] : null }; });
        return out;
      });
    }

    // Conservation-season designation (js/wateryear.js): from 20 May the mean system storage 10–20 May (pools fetched
    // once per year), before that projected from the pools now. Sets the mainstem tier unless env.tier is given.
    function waterYear(res0) {
      var WY = H.waterYear, D = H.drawdown;
      if (!WY || !D) return Promise.resolve(null);
      var rts = {}, now0 = {}, ruleNow = {};
      codes.forEach(function (code, i) {
        var r = res0[i], p = byCode[code], d = env.snap && env.snap.projects[p.id] || {}, pool = H.latest(d.pool || d.elev);
        if (!r[0] || !WY.RULE_RANGE[code]) return;
        try { rts[code] = D.makeRating(r[0].xs, r[0].ys); } catch (e) { return; }
        now0[code] = { rt: rts[code], pool: pool ? pool.v : null };
        ruleNow[code] = { rt: rts[code], pool: r[1] && r[1].t.length ? H.interpolate(r[1], t0) : null };
      });
      var y = new Date(t0 - 8 * HOUR).getUTCFullYear(), a = Date.UTC(y, 4, 10, 7), b = Date.UTC(y, 4, 21, 7);
      var mayP = t0 >= Date.UTC(y, 4, 20, 20) ? cached('sched-wy:' + y, function () {
        return Promise.all(Object.keys(rts).map(function (code) {
          return H.fetchCwms(byCode[code].series.elev, a, b).then(function (s) { return [code, s]; }, function () { return [code, null]; });
        })).then(function (list) { var o = {}; list.forEach(function (x) { if (x[1]) o[x[0]] = x[1]; }); return o; });
      }) : Promise.resolve(null);
      return mayP.then(function (may) {
        var storageAt = function (t) {
          if (Math.abs(t - t0) < DAY) { var s0 = WY.systemStorage(now0); return s0.n >= 9 ? s0.af : null; }
          if (!may) return null;
          var pr = {}; Object.keys(rts).forEach(function (c) { pr[c] = { rt: rts[c], pool: may[c] && may[c].t.length ? H.interpolate(may[c], t) : null }; });
          var s = WY.systemStorage(pr); return s.n >= 9 ? s.af : null;
        };
        var ruleShareAt = function () { var s = WY.systemStorage(ruleNow); return s.n >= 9 && s.cap ? s.af / s.cap : null; };
        return WY.season(t0, storageAt, ruleShareAt);
      }, function () { return null; });
    }

    var codes = E.ORDER.filter(function (c) { return byCode[c]; });
    var perProject = codes.map(function (code) {
      var p = byCode[code];
      return Promise.all([rating(p), rule(p), target(p), env.bounds === 'none' ? Promise.resolve(null) : hist(p), env.ramps === 'flat' ? Promise.resolve(null) : gage(p)]);
    });
    return Promise.all([Promise.all(perProject), gauges()]).then(function (res) {
      return waterYear(res[0]).then(function (wy) { res.wy = wy; return res; });
    }).then(function (res) {
      var projects = {};
      codes.forEach(function (code, i) {
        var p = byCode[code], d = env.snap && env.snap.projects[p.id] || {}, r = res[0][i];
        var pool = H.latest(d.pool || d.elev), lf = liveFlows(H, env.snap, code, now, r[0]), rl = r[1];
        projects[code] = {
          name: p.name, fullPool: E.FULL && E.FULL[code] != null ? E.FULL[code] : null, rating: r[0], consBottom: p.cons && p.cons.storBottom != null ? p.cons.storBottom : null, pool: pool, Q0: lf.Q0, outT: lf.outT, outHist: d.outNow || d.out || null,
          poolLow: (function () { var s2 = d.pool || d.elev, m = null; if (s2 && s2.t) for (var i = 0; i < s2.t.length; i++) if (s2.t[i] >= now - 60 * DAY && s2.v[i] != null && (m == null || s2.v[i] < m)) m = s2.v[i]; return m; })(),
          dataNote: lf.note, inflowStale: lf.inStale, inflowMean: lf.inflowMean, inflowBase: lf.inStale ? null : C.inflowBase(d.inflow, t0), fc: env.fc && env.fc.projects ? env.fc.projects[code] || null : null,
          ruleNow: rl && rl.t.length ? H.interpolate(rl, t0) : null, ruleEnd: rl && rl.t.length ? H.interpolate(rl, t1) : null, ruleAhead: rl && rl.t.length && rl.t[rl.t.length - 1] >= tAhead ? H.interpolate(rl, tAhead) : null,
          pubEnd: r[2] ? r[2].end : null, pubLabel: r[2] ? r[2].label : null, hist: r[3], gage: r[4]
        };
        // A published drawdown target that has ended keeps its last value in the drawdown season (js/schedule-core.js heldPublished).
        projects[code].drawdownProgram = !!(r[2] && r[2].inForce);
        if (r[2] && r[2].at && C.heldPublished) { var hp = C.heldPublished(r[2].at, t1, projects[code].ruleEnd, pool ? pool.v : null); projects[code].pubEnd = hp ? hp.v : null; projects[code].pubHeldFrom = hp ? hp.heldFrom : null; }
        if (tNov) { var gN = C.governing(code, tNov, rl && rl.t.length ? H.interpolate(rl, tNov) : null, r[2] ? r[2].nov : null, env.mode || 'limit', null); projects[code].seasonEnd = gN ? (gN.band ? gN.band[0] : gN.v) : null; }
      });
      // Routed mainstem: load js/routing.js parameters first where they are not yet (browser).
      var routeP = env.routed && H.routing && H.routing.getParams && !H.routing.getParams() && H.routing.load ? H.routing.load().then(null, function () { return null; }) : Promise.resolve();
      return Promise.all([rainInflow(projects), routeP]).then(function () { return { t0: t0, hours: env.hours, mode: env.mode || 'limit', ramp: env.ramp || 100, ramps: env.ramps || 'rules', tier: env.tier && env.tier !== 'auto' ? env.tier : res.wy ? res.wy.tier : 'mid', waterYear: res.wy || null, bounds: env.bounds || 'flag', prev: env.prev || null, deadband: env.deadband, routed: !!env.routed, mainstemPriority: env.mainstemPriority || null, protectMode: env.protectMode || null, operable: env.operable === undefined || env.operable === true || env.operable === 'on', lastChange: lastChanges(projects, t0), projects: projects, gauges: res[1] }; });
    });
    // Inflow forecast for the storage projects from the pool-forecast model (js/poolfc.js inflowSeries: NWRFC where its
    // case is switched on, else recession + forecast rain + melt), from 10 days of basin rain plus the forecast
    // (js/weather.js loadRange). env.rainInflow === false: off. Skill: env.poolSkill, else poolFc.load().
    function rainInflow(projects) {
      var PF = H.poolFc, W = H.weather;
      if (env.rainInflow === false || !PF || !W || !W.loadRange) return Promise.resolve();
      var skillP = env.poolSkill ? Promise.resolve(env.poolSkill) : PF.load ? PF.load().then(null, function () { return null; }) : Promise.resolve(null);
      return skillP.then(function (skill) {
        // Not where the USACE inflow feed has stopped: the model would start from the frozen record (the estimate stands).
        return Promise.all(codes.filter(function (c) { return !E.FEEDS[c] && W.BASINS && W.BASINS[c] && !projects[c].inflowStale; }).map(function (code) {
          var p = byCode[code], d = env.snap && env.snap.projects[p.id] || {}, pr = projects[code];
          return W.loadRange(code, t0 - 10 * DAY, t0 + 7 * DAY).then(function (r) {
            var f = r && r.s ? PF.inflowSeries(code, { inflow: d.inflow, rain: r.s, fc: pr.fc, fcIssued: pr.fc && pr.fc.issued, skill: skill }, t0, env.hours) : null;
            if (f) pr.fcRain = { t: f.t, v: f.v, src: f.src };
            // What drove it (decision log): the rain source, when it was fetched, and the basin rain forecast for the next 72 h.
            var r72 = 0; r.s.t.forEach(function (tt, i) { if (tt > t0 && tt <= t0 + 72 * HOUR && r.s.p[i] != null) r72 += r.s.p[i]; });
            pr.rainInfo = { src: r.src || null, fetchedAt: Date.now(), next72in: Math.round(r72 * 100) / 100 };
          }, function () { /* no rain series: the NWRFC / persistence inflow stands */ });
        }));
      });
    }
  }

  /*
   * Mainstem settings for an "explore" control (the live job uses DEFAULTS): how hard the schedule pushes the Salem /
   * Albany minimums against the pools (js/schedule-engine.js PRIORITY_LAMBDA) and how Lookout Point is protected in
   * May–Sep. Labels and one-line hints for the view.
   */
  var MAINSTEM = {
    DEFAULTS: { routed: true, mainstemPriority: 'standard', protectMode: 'strict' },
    priorities: [
      { id: 'low', label: 'Pools first', hint: 'Raise releases for Salem / Albany only where it barely affects the pools.' },
      { id: 'standard', label: 'Standard (default)', hint: 'Today’s balance: Albany about as often as now, Lookout Point kept at its target in summer.' },
      { id: 'balanced', label: 'More mainstem', hint: 'Meet Albany on more dry-year days; some pools end lower.' },
      { id: 'high', label: 'Mainstem first', hint: 'Meet Albany whenever storage allows; pools pay.' }
    ],
    protect: [
      { id: 'strict', label: 'Lookout Point kept at its target (May–Sep)', hint: 'Recreation and power season.' },
      { id: 'fall', label: 'Lookout Point gives only its fall-drawdown water', hint: 'Water it releases by 1 Nov anyway.' }
    ]
  };

  return { gather: gather, NWPS: NWPS, MAINSTEM: MAINSTEM, liveFlows: liveFlows, cpForecasts: cpForecasts, STALE_H: STALE_H };
});

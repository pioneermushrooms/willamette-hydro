/*
 * Automatic Schedule view (#/schedule): a suggested release for every project for the next few days,
 * from the live pool, the rule curve (or published target), the NWRFC inflow forecast and the historical
 * operating range for this time of year. Math in js/schedule-core.js and js/drawdown.js (plan()).
 * PLANNING AID — not an operating schedule.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO, C = H.scheduleCore, D = H.drawdown, R = H.ratings;
  H.views = H.views || {};
  var HOUR = 3600 * 1000, DAY = 24 * HOUR, TZ = 'America/Los_Angeles';
  var byCode = {};
  H.projects.forEach(function (p) { byCode[p.code] = p; });

  var cfg = { days: 7, target: 'limit', bounds: 'flag', ramp: 100, years: 10 };
  try { var saved = JSON.parse(localStorage.getItem('wvhd:schedule2') || 'null'); if (saved) Object.keys(cfg).forEach(function (k) { if (saved[k] != null) cfg[k] = saved[k]; }); } catch (e) { /* defaults */ }
  function saveCfg() { try { localStorage.setItem('wvhd:schedule2', JSON.stringify(cfg)); } catch (e) { /* storage blocked */ } }

  var st = { el: null, ratings: {}, rules: {}, targets: {}, hist: {}, gaugeHist: null, fc: null, token: 0, result: null, open: {} };

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n, d) { return n == null || !isFinite(n) ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }
  function signed(n, d) { return n == null || !isFinite(n) ? '—' : (n > 0 ? '+' : n < 0 ? '−' : '±') + fmt(Math.abs(n), d); }
  var fStamp = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  var fDay = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' });
  function stamp(t) { return t == null ? '—' : fStamp.format(new Date(t)); }
  function day(t) { return t == null ? '—' : fDay.format(new Date(t)); }
  function dkey(t) { return new Date(t).toISOString().slice(0, 10); }

  // ---- Inputs ------------------------------------------------------------------------------

  function liveOf(p) {
    var snap = H.live && H.live.snap, d = snap && snap.projects[p.id];
    if (!d) return null;
    var pool = H.latest(d.pool || d.elev), out = H.latest(d.outNow || d.out), inf = H.latest(d.inflow);
    return { d: d, pool: pool, out: out, inflow: inf, inflowMean: C.recentMean(d.inflow), outMean: C.recentMean(d.outNow || d.out) };
  }

  function loadRating(code) {
    if (st.ratings[code]) return st.ratings[code];
    var def = R.cwmsDefs('storage', code)[0];
    st.ratings[code] = R.load(def).then(function (e) {
      var d = e.data;
      if (d.kind !== '1d') throw new Error('unexpected rating shape');
      return { r: D.makeRating(d.xs, d.ys), id: def.id };
    });
    st.ratings[code].catch(function () { delete st.ratings[code]; });
    return st.ratings[code];
  }

  function loadRule(p, t0, t1) {
    var k = p.code + ':' + dkey(t1);
    if (!st.rules[k]) { st.rules[k] = H.fetchCwms(p.series.rule, t0 - 2 * DAY, t1 + 2 * DAY); st.rules[k].catch(function () { delete st.rules[k]; }); }
    return st.rules[k];
  }

  function loadTarget(p) {
    if (st.targets[p.code]) return st.targets[p.code];
    st.targets[p.code] = !H.levels ? Promise.resolve(null) : H.levels.fetchProjectLevels(p.code).then(function (lv) {
      var tg = lv && H.layers ? H.layers.targetFor(p.code, lv) : null, entry = tg ? H.levels.pick(lv, tg.id, Date.now()) : null;
      return entry ? { label: tg.label, at: function (t) { return H.levels.evalSeasonal(entry, t); } } : null;
    }, function () { return null; });
    return st.targets[p.code];
  }

  // Historical daily releases for one project: the below-dam USGS gage (daily mean), else USACE outflow
  // (6-hour means -> daily) for the same calendar window in each past year. Cached per project and day.
  function histCacheGet(k) { try { var j = JSON.parse(localStorage.getItem(k) || 'null'); return j && j.day === dkey(Date.now()) ? j.stats : undefined; } catch (e) { return undefined; } }
  function histCacheSet(k, stats) { try { localStorage.setItem(k, JSON.stringify({ day: dkey(Date.now()), stats: stats })); } catch (e) { /* full or blocked */ } }
  function loadHist(p, t0, t1) {
    var k = 'wvhd:sched-hist:' + p.code + ':' + dkey(t0) + ':' + Math.round((t1 - t0) / DAY) + ':' + cfg.years;
    if (st.hist[k]) return st.hist[k];
    var cached = histCacheGet(k);
    if (cached !== undefined) return (st.hist[k] = Promise.resolve(cached));
    var now = Date.now(), src;
    var p0 = p.gage
      ? H.usgsFetch({ sites: [p.gage.site], codes: ['00060'], daily: true, stat: '00003', start: now - (cfg.years + 1) * 366 * DAY, end: now }, 60000)
        .then(function (j) { src = 'USGS ' + p.gage.site + ' daily mean'; return H.history.parseUsgs(j, true)['00060']; })
      : Promise.all(Array.apply(null, { length: cfg.years }).map(function (_, i) {
        var y = i + 1, a = t0 - 12 * DAY - y * 365.25 * DAY, b = t1 + 12 * DAY - y * 365.25 * DAY;
        return H.history.cwmsChunks(p.series.out, a, b).then(function (s) { return H.history.bucketMean(s, DAY); }, function () { return { t: [], v: [] }; });
      })).then(function (parts) {
        src = 'USACE ' + p.series.out.name + ' (daily means)';
        var s = { t: [], v: [] };
        parts.forEach(function (x) { s.t = s.t.concat(x.t); s.v = s.v.concat(x.v); });
        return s;
      });
    st.hist[k] = p0.then(function (s) {
      var w = C.windowStats(s, t0, t1, { years: cfg.years, now: now });
      var out = w ? Object.assign(w, { src: src }) : null;
      histCacheSet(k, out);
      return out;
    }, function () { delete st.hist[k]; return null; });
    return st.hist[k];
  }

  // Current flow and historical range at each control gauge (one daily request for all of them).
  function loadGauges(t0, t1) {
    var k = 'wvhd:sched-gauges:' + dkey(t0) + ':' + Math.round((t1 - t0) / DAY) + ':' + cfg.years;
    if (st.gaugeHist && st.gaugeHist.k === k) return st.gaugeHist.p;
    var cached = histCacheGet(k);
    var sites = C.CONTROL.map(function (c) { return H.stations.filter(function (s) { return s.id === c.id; })[0]; }).filter(Boolean);
    var now = Date.now();
    var p = cached !== undefined ? Promise.resolve(cached) : H.usgsFetch({ sites: sites.map(function (s) { return s.site; }), codes: ['00060'], daily: true, stat: '00003', start: now - (cfg.years + 1) * 366 * DAY, end: now }, 60000)
      .then(function (j) {
        var by = {};
        ((j && j.value && j.value.timeSeries) || []).forEach(function (ts) {
          var site = ts.sourceInfo.siteCode[0].value, one = H.history.parseUsgs({ value: { timeSeries: [ts] } }, true)['00060'];
          var s = sites.filter(function (x) { return x.site === site; })[0];
          if (s && one) by[s.id] = C.windowStats(one, t0, t1, { years: cfg.years, now: now });
        });
        histCacheSet(k, by);
        return by;
      }, function () { return {}; });
    st.gaugeHist = { k: k, p: p };
    return p;
  }

  // ---- Computing the schedule ----------------------------------------------------------------

  function compute() {
    var tok = ++st.token, t0 = Math.ceil(Date.now() / HOUR) * HOUR, n = Math.round(cfg.days * 24), t1 = t0 + n * HOUR;
    st.result = { t0: t0, t1: t1, rows: {}, loading: true, gauges: null };
    render();
    var fcP = H.inflowFc ? H.inflowFc.load().then(function (f) { return f; }, function () { return null; }) : Promise.resolve(null);
    var perProject = C.ORDER.map(function (code) {
      var p = byCode[code];
      return Promise.all([loadRating(code).then(function (x) { return x; }, function (e) { return { error: e.message || 'failed' }; }),
        loadRule(p, t0, t1).then(function (s) { return s; }, function () { return null; }), loadTarget(p),
        cfg.bounds !== 'none' ? loadHist(p, t0, t1) : Promise.resolve(null)]);
    });
    Promise.all([fcP, Promise.all(perProject), loadGauges(t0, t1)]).then(function (res) {
      if (tok !== st.token) return;
      var fc = res[0], inputs = res[1], gHist = res[2], rows = {};
      C.ORDER.forEach(function (code, i) {
        rows[code] = planOne(byCode[code], inputs[i], fc, t0, t1, n, rows);
        st.result.rows = rows;
      });
      var gauges = {};
      C.CONTROL.forEach(function (c) {
        var s = H.stations.filter(function (x) { return x.id === c.id; })[0], d = s && H.live && H.live.snap && H.live.snap.stations[s.id], l = d && H.latest(d.flow);
        gauges[c.id] = { now: l ? l.v : null, t: l ? l.t : null, stats: gHist && gHist[c.id] || null, name: s ? s.name : c.id };
      });
      var flowRows = {};
      Object.keys(rows).forEach(function (k) { var r = rows[k]; flowRows[k] = { now: r.Q0, suggested: r.suggested }; });
      st.result.gauges = gauges;
      st.result.control = C.controlPoints(flowRows, gauges);
      st.result.loading = false;
      st.result.at = Date.now();
      render();
    });
  }

  function planOne(p, inp, fc, t0, t1, n, done) {
    var lv = liveOf(p), rt = inp[0], rule = inp[1], tg = inp[2], hist = inp[3];
    var row = { code: p.code, name: p.name, hist: hist, notes: [] };
    if (!lv || !lv.pool || !lv.out) { row.error = 'No current pool or outflow reading.'; return row; }
    row.pool = lv.pool; row.Q0 = lv.out.v; row.inflowNow = lv.inflowMean;
    row.old = H.freshness(lv.pool.t) !== 'fresh' || H.freshness(lv.out.t) !== 'fresh';
    if (rt && rt.error) { row.error = 'Elevation–storage table unavailable: ' + rt.error; return row; }
    var ruleEnd = rule && rule.t.length ? H.interpolate(rule, t1) : null, pubEnd = tg ? tg.at(t1) : null;
    var tgt = C.targetElev(ruleEnd, pubEnd, cfg.target);
    row.rule = ruleEnd; row.pub = pubEnd; row.pubLabel = tg ? tg.label : null;
    if (!tgt) { row.error = 'No rule curve or published target for ' + day(t1) + '.'; return row; }
    row.target = tgt.v; row.targetWhy = tgt.why;
    // Inflow: NWRFC forecast; Dexter = Lookout Point's planned release + local inflow.
    var feed = C.FEEDS[p.code], inflow, src;
    if (feed && done[feed] && done[feed].sched) {
      var up = done[feed], local = Math.max(0, (lv.inflowMean || 0) - (up.Q0 || 0));
      inflow = up.sched.map(function (q) { return q + local; });
      src = byCode[feed].name + ' planned release + ' + fmt(local) + ' cfs local';
    } else {
      var hi = C.hourlyInflow(fc && fc.projects && fc.projects[p.code], lv.inflowMean, t0, n);
      inflow = hi.series; src = hi.source === 'forecast' ? 'NWRFC forecast' : hi.source === 'mixed' ? 'NWRFC forecast (' + Math.round(hi.fcHours / 24) + ' d), then held' : 'last 24 h mean (no forecast)';
    }
    if (inflow.some(function (x) { return x == null; })) { row.error = 'No inflow to plan with.'; return row; }
    row.inflowMean = C.mean(inflow); row.inflowSrc = src;
    // 'flag' (default): the release the target needs, flagged when outside the usual range; 'hist': limited to it.
    // Floor in every mode: never below the lowest release on record for this time of year (past N years),
    // a stand-in for minimum-flow requirements, which are not published in a machine-readable form.
    var lim = cfg.bounds === 'hist' && hist, Qmin = lim ? hist.p10 : hist ? hist.min : 0, Qmax = lim ? hist.p90 : null;
    row.floor = hist ? hist.min : null;
    if (Qmax != null && Qmax <= Qmin) Qmax = Qmin + 50;
    try {
      var rr = rt.r, S0 = rr.stor(lv.pool.v), St = rr.stor(tgt.v);
      var r = D.plan({ rating: rr, S0: S0, St: St, t0: t0, tEnd: t1, Q0: lv.out.v, inflow: inflow, ru: cfg.ramp, rd: cfg.ramp, Qmin: Qmin, Qmax: Qmax, dtHr: 1 });
      row.plan = r; row.status = r.status;
      row.suggested = C.roundFlow(r.Qp != null ? r.Qp : r.Qend);
      row.Efinal = r.Efinal; row.dS = St - S0;
      row.sched = r.schedule.map(function (x) { return x.O; });
      if (hist && row.suggested != null) row.range = row.suggested > hist.p90 ? 'high' : row.suggested < hist.p10 ? 'low' : 'in';
      if (row.range === 'high') row.notes.push('The suggested ' + fmt(row.suggested) + ' cfs is above the usual range for this time of year (' + fmt(hist.p10) + '–' + fmt(hist.p90) + ' cfs; highest ' + fmt(hist.max) + ').');
      if (row.range === 'low') row.notes.push('The suggested ' + fmt(row.suggested) + ' cfs is below the usual range for this time of year (' + fmt(hist.p10) + '–' + fmt(hist.p90) + ' cfs) but not below the lowest on record (' + fmt(hist.min) + ' cfs, used as the floor). Check the minimum-flow requirement.');
      if (r.status === 'infeasible-max') row.notes.push(lim ? 'Even at the top of the usual range (' + fmt(Qmax) + ' cfs) the pool only reaches ' + fmt(r.Efinal, 1) + ' ft by ' + day(t1) + '.' : 'At the fastest ramp the pool only reaches ' + fmt(r.Efinal, 1) + ' ft by ' + day(t1) + '.');
      if (r.status === 'infeasible-min') row.notes.push('Inflow is too low to fill to the target in this window: at ' + (lim ? 'the bottom of the usual range' : hist ? 'the lowest release for this time of year' : 'zero release') + ' (' + fmt(Qmin) + ' cfs) the pool reaches ' + fmt(r.Efinal, 1) + ' ft by ' + day(t1) + '.');
      if (r.status === 'ramp-window') row.notes.push('The ramp limit (' + fmt(cfg.ramp) + ' cfs/hr) is too slow for this window.');
    } catch (err) { row.error = err.message || 'plan failed'; }
    return row;
  }

  // ---- Rendering ---------------------------------------------------------------------------

  var STATUS = { ok: ['ok', 'Reaches target'], 'infeasible-max': ['err', 'Can’t draft to target'], 'infeasible-min': ['warn', 'Can’t fill to target'], 'ramp-window': ['err', 'Ramp too slow'] };

  function controlsHTML() {
    var opt = function (v, lab, cur) { return '<option value="' + v + '"' + (String(cur) === String(v) ? ' selected' : '') + '>' + lab + '</option>'; };
    return '<div class="sch-ctl">' +
      '<label>Planning window <select data-cfg="days">' + opt(3, '3 days', cfg.days) + opt(7, '7 days', cfg.days) + opt(14, '14 days', cfg.days) + '</select></label>' +
      '<label>Target <select data-cfg="target">' + opt('limit', 'Operating target: lower of rule curve and published IRRM / injunction target', cfg.target) + opt('rule', 'Rule curve only', cfg.target) + '</select></label>' +
      '<label>Usual release range <select data-cfg="bounds">' + opt('flag', 'Show and flag (don’t limit)', cfg.bounds) + opt('hist', 'Limit releases to it', cfg.bounds) + opt('none', 'Ignore', cfg.bounds) + '</select></label>' +
      '<label>Ramp limit <input type="number" min="10" step="10" data-cfg="ramp" value="' + cfg.ramp + '"> cfs/hr</label>' +
      '<button type="button" class="btn" data-sch="run">Recompute</button></div>';
  }

  function rowHTML(r, res) {
    if (r.error) return '<tr class="sch-err"><th>' + esc(r.name) + '</th><td colspan="9" class="na">' + esc(r.error) + '</td></tr>';
    var s = STATUS[r.status] || ['plain', r.status || '—'], ch = r.suggested != null ? r.suggested - r.Q0 : null, open = st.open[r.code];
    var h = r.hist;
    var line = '<tr class="sch-row' + (open ? ' open' : '') + '" data-sch-row="' + r.code + '" tabindex="0">' +
      '<th>' + esc(r.name) + (r.old ? ' <span class="age-chip" title="Pool or outflow reading more than 3 h old">old</span>' : '') + '</th>' +
      '<td class="mono">' + fmt(r.pool.v, 1) + '</td>' +
      '<td class="mono" title="' + esc(r.targetWhy) + '">' + fmt(r.target, 1) + ' <span class="hint">' + signed(r.target - r.pool.v, 1) + '</span></td>' +
      '<td class="mono">' + fmt(r.inflowMean) + '<span class="sch-src">' + esc(r.inflowSrc) + '</span></td>' +
      '<td class="mono">' + fmt(r.Q0) + '</td>' +
      '<td class="mono sch-sug">' + fmt(r.suggested) + '</td>' +
      '<td class="mono ' + (ch > 0 ? 'up' : ch < 0 ? 'dn' : '') + '">' + signed(ch, 0) + '</td>' +
      '<td class="mono">' + (h ? fmt(h.p10) + '–' + fmt(h.p90) : '<span class="na">—</span>') + '</td>' +
      '<td class="mono">' + fmt(r.Efinal, 1) + '</td>' +
      '<td><span class="badge ' + s[0] + '">' + s[1] + '</span>' + (r.range === 'high' ? ' <span class="badge warn" title="Suggested release is above the usual range for this time of year">above usual</span>' : r.range === 'low' ? ' <span class="badge warn" title="Suggested release is below the usual range for this time of year">below usual</span>' : '') + '</td></tr>';
    if (open) {
      var r2 = r.plan;
      line += '<tr class="sch-detail"><td colspan="10">' +
        '<p>' + esc(r2 ? r2.plain : '') + '</p>' +
        (r.notes.length ? '<ul>' + r.notes.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '') +
        '<dl class="sch-kv mono">' +
        '<div><dt>Target</dt><dd>' + fmt(r.target, 2) + ' ft at ' + esc(stamp(res.t1)) + ' (' + esc(r.targetWhy) + ')' + (r.rule != null ? ' · rule curve ' + fmt(r.rule, 2) : '') + (r.pub != null ? ' · ' + esc(r.pubLabel) + ' ' + fmt(r.pub, 2) : '') + '</dd></div>' +
        '<div><dt>Storage to move</dt><dd>' + signed(r.dS, 0) + ' ac-ft</dd></div>' +
        '<div><dt>Inflow</dt><dd>' + fmt(r.inflowMean) + ' cfs average over the window (' + esc(r.inflowSrc) + ') · last 24 h ' + fmt(r.inflowNow) + ' cfs</dd></div>' +
        '<div><dt>Historical range</dt><dd>' + (r.hist ? 'p10 ' + fmt(r.hist.p10) + ' · median ' + fmt(r.hist.p50) + ' · p90 ' + fmt(r.hist.p90) + ' cfs (' + r.hist.n + ' days, ' + r.hist.years[0] + '–' + r.hist.years[r.hist.years.length - 1] + ', ' + esc(r.hist.src || '') + ')' : 'not used') + '</dd></div>' +
        (r2 ? '<div><dt>Ramp</dt><dd>' + fmt(r.Q0) + ' → ' + fmt(r2.Qp) + ' cfs by ' + esc(stamp(r2.tPlateau)) + (r2.tRampDown ? ' · ramp toward ' + fmt(r2.Qend) + ' cfs from ' + esc(stamp(r2.tRampDown)) : '') + '</dd></div>' : '') +
        '</dl><p class="hint"><a href="#/calc">Open the Calculator</a> to adjust this project by hand (ramp limits, gates, exact times).</p></td></tr>';
    }
    return line;
  }

  function controlHTML(res) {
    if (!res.control) return '';
    return '<h3 class="sch-h">Rivers below the projects</h3>' +
      '<p class="hint">Projected flow = current flow + the release changes above it (no travel time). Compared with the gauge’s own range for this time of year (p10–p90 of daily means, past ' + cfg.years + ' years).</p>' +
      '<div class="table-scroll"><table class="ws-table sch-table"><thead><tr><th>River gauge</th><th>Now cfs</th><th>Change from releases</th><th>Projected cfs</th><th>Historical range</th><th>Check</th></tr></thead><tbody>' +
      res.control.map(function (c) {
        var g = res.gauges[c.id] || {};
        return '<tr><th>' + esc(g.name || c.id) + ' <span class="sch-src">' + esc(c.codes.join(' + ')) + '</span></th><td class="mono">' + fmt(c.now) + '</td><td class="mono">' + signed(c.delta, 0) + '</td><td class="mono">' + fmt(c.projected) + '</td>' +
          '<td class="mono">' + (c.stats ? fmt(c.stats.p10) + '–' + fmt(c.stats.p90) : '—') + '</td>' +
          '<td>' + (c.flag === 'low' ? '<span class="badge warn">Below usual</span>' : c.flag === 'high' ? '<span class="badge warn">Above usual</span>' : c.stats ? '<span class="badge ok">Within range</span>' : '<span class="na">no history</span>') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  function render() {
    if (!st.el) return;
    var res = st.result, body = st.el.querySelector('.view-body');
    var h = controlsHTML();
    h += '<p class="sch-note"><b>Planning aid, not an operating schedule.</b> Suggested steady release at each project so its pool reaches the target by the end of the window, given the expected inflow and the ramp limit, with how it compares to the usual release for this time of year. It does not know current operating orders, fish-passage operations, flood-control rules, maintenance, or hydropower commitments. Verify with the USACE Reservoir Control Center.</p>';
    if (!res) { body.innerHTML = h; return; }
    h += '<p class="hint">Window ' + esc(stamp(res.t0)) + ' → ' + esc(stamp(res.t1)) + (res.at ? ' · computed ' + esc(stamp(res.at)) : '') + (res.loading ? ' · <span class="loading">loading ratings, rule curves, forecasts and ' + cfg.years + ' years of release history…</span>' : '') + '</p>';
    var rows = C.ORDER.map(function (c) { return res.rows[c]; }).filter(Boolean);
    if (rows.length) {
      h += '<div class="table-scroll"><table class="ws-table sch-table"><thead><tr><th>Project</th><th>Pool ft</th><th title="Elevation at the end of the window, and the change from now">Target ft</th><th>Inflow cfs <span class="hint">avg, window</span></th><th>Outflow now</th><th>Suggested cfs</th><th>Change</th><th title="p10–p90 of daily releases for this time of year, past ' + cfg.years + ' years">Usual range</th><th>Ends at ft</th><th>Status</th></tr></thead><tbody>' +
        rows.map(function (r) { return rowHTML(r, res); }).join('') + '</tbody></table></div><p class="hint">Click a project for the reasoning and ramp timing.</p>';
    }
    h += controlHTML(res);
    h += '<details class="sch-method"><summary>Method and assumptions</summary><ul>' +
      '<li><b>Target</b>: ' + (cfg.target === 'limit' ? 'the lower of the CWMS rule curve and the published IRRM / injunction target at the end of the window (during the court-ordered deep drawdowns the published target, not the rule curve, is what the projects are run to). Projects in a deep drawdown with no published target (e.g. Fall Creek) will show a refill toward the rule curve.' : 'the CWMS rule curve at the end of the window.') + '</li>' +
      '<li><b>Floor</b>: the suggestion never goes below the lowest daily release on record for this time of year (past ' + cfg.years + ' years), a stand-in for minimum-flow requirements.</li>' +
      '<li><b>Storage</b>: the published CWMS elevation–storage table for each project (the same one the Calculator uses).</li>' +
      '<li><b>Inflow</b>: the NWRFC inflow forecast hour by hour (held at its last value past its end); projects NWRFC does not forecast use the mean of the last 24 h of USACE computed inflow. Dexter gets Lookout Point’s planned release plus its current local inflow.</li>' +
      '<li><b>Usual release range</b>: p10–p90 of daily mean releases in the same calendar window (±10 days) over the past ' + cfg.years + ' years — the below-dam USGS gage where there is one, otherwise USACE outflow. It reflects how the project has been run, not its legal minimum or maximum. By default the suggestion is the release the target needs and is flagged when outside this range; “Limit releases to it” keeps the suggestion inside.</li>' +
      '<li><b>Release</b>: js/drawdown.js plan(): ramp from today’s outflow to a steady release (at most ' + fmt(cfg.ramp) + ' cfs/hr), held, then eased to the inflow at the end, chosen by bisection so the ending storage equals the target. Simulated hourly.</li>' +
      '<li><b>Rivers</b>: today’s gauge flow plus the release changes above it; no routing, no tributary forecast.</li></ul></details>';
    body.innerHTML = h;
  }

  function bind() {
    st.el.addEventListener('change', function (e) {
      var k = e.target.getAttribute('data-cfg');
      if (!k) return;
      cfg[k] = k === 'days' || k === 'ramp' ? +e.target.value : e.target.value;
      saveCfg(); compute();
    });
    st.el.addEventListener('click', function (e) {
      if (e.target.closest('[data-sch="run"]')) { compute(); return; }
      var row = e.target.closest('[data-sch-row]');
      if (row) { var c = row.getAttribute('data-sch-row'); st.open[c] = !st.open[c]; render(); }
    });
    st.el.addEventListener('keydown', function (e) {
      var row = e.target.closest && e.target.closest('[data-sch-row]');
      if (row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); var c = row.getAttribute('data-sch-row'); st.open[c] = !st.open[c]; render(); }
    });
    // Recompute when fresh live data arrive (at most every 10 min).
    document.addEventListener('hydro:data', function () {
      if (H.router && H.router.current() === 'schedule' && st.result && !st.result.loading && Date.now() - (st.result.at || 0) > 10 * 60000) compute();
    });
  }

  H.views.schedule = {
    title: 'Automatic Schedule',
    render: function (el) {
      st.el = el; bind();
      var go = function () { if (H.live && H.live.snap) compute(); else setTimeout(go, 800); };
      render(); go();
    }
  };
})(typeof self !== 'undefined' ? self : this);

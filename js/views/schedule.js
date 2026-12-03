/*
 * Automatic Schedule view (#/schedule).
 *   1. Today's schedule, issued at 00:00 Pacific by the daily job (data/schedule/latest.json, written by
 *      scripts/schedule.js): project · from · to · outflow, whole hours; reasons beneath; the 12:00 check;
 *      Confirm (remembered in this browser).
 *   2. Recompute now from live data (same engine, in the browser).
 *   3. Backtest of last year (data/schedule/backtest.json, written by scripts/schedule-backtest.js).
 * Engine: js/schedule-engine.js; inputs: js/schedule-inputs.js; minimum flows: js/minflows.js.
 * PLANNING AID — not an operating schedule.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO, E = H.scheduleEngine;
  H.views = H.views || {};
  var TZ = 'America/Los_Angeles', HOUR = 3600 * 1000;

  var cfg = { hours: 168, mode: 'limit', ramps: 'rules', ramp: 100, tier: 'mid', bounds: 'flag', years: 10 };
  try { var sv = JSON.parse(localStorage.getItem('wvhd:schedule3') || 'null'); if (sv) Object.keys(cfg).forEach(function (k) { if (sv[k] != null) cfg[k] = sv[k]; }); } catch (e) { /* defaults */ }
  function saveCfg() { try { localStorage.setItem('wvhd:schedule3', JSON.stringify(cfg)); } catch (e) { /* blocked */ } }
  var st = { el: null, issued: null, issuedErr: null, live: null, liveBusy: false, back: null };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n, d) { return n == null || !isFinite(n) ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }
  function signed(n, d) { return n == null || !isFinite(n) ? '—' : (n > 0 ? '+' : n < 0 ? '−' : '±') + fmt(Math.abs(n), d); }
  var fHM = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  var fDay = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' });
  var fStamp = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  var fDate = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  function hm(t, t0) { if (t0 != null && t - t0 >= 24 * HOUR) return '24:00'; return fHM.format(new Date(t)).replace(/^24/, '00'); }
  function day(t) { return fDay.format(new Date(t)); }
  function stamp(t) { return t == null ? '—' : fStamp.format(new Date(t)); }
  function today() { return fDate.format(new Date()); }

  // ---- The schedule table + reasons (issued or live) -------------------------------------------

  function scheduleHTML(s) {
    var rows = [];
    s.projects.forEach(function (p) {
      if (p.error) { rows.push('<tr class="sc2-first"><th>' + esc(p.name) + '</th><td colspan="3" class="na">' + esc(p.error) + '</td></tr>'); return; }
      p.steps.forEach(function (x, i) {
        var q = x.q0 === x.q1 ? fmt(x.q0) : fmt(x.q0) + ' → ' + fmt(x.q1);
        rows.push('<tr' + (i === 0 ? ' class="sc2-first"' : '') + '><th>' + (i === 0 ? esc(p.name) : '') + '</th><td class="mono">' + hm(x.from) + '</td><td class="mono">' + hm(x.to, s.t0) + '</td><td class="mono sc2-q' + (x.q0 !== x.q1 ? ' ramp' : '') + '">' + q + '</td></tr>');
      });
    });
    var h = '<div class="table-scroll"><table class="ws-table sc2-table"><thead><tr><th>Project</th><th>From</th><th>To</th><th>Outflow cfs</th></tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
    // Reasons, concise: one line per project, then the basin.
    var lines = s.projects.filter(function (p) { return !p.error; }).map(function (p) {
      var why = (p.target < p.pool - 0.05 ? 'Draft ' : p.target > p.pool + 0.05 ? 'Fill ' : 'Hold ') + fmt(p.pool, 1) + ' → ' + fmt(p.target, 1) + ' ft (' + esc(p.targetWhy) + ') by ' + day(s.t1) +
        '; inflow ' + fmt(p.inflowMean) + ' cfs (' + esc(p.inflowSrc) + '); minimum ' + fmt(p.floor) + ' cfs' +
        (p.ramp ? '; ramp ' + esc(p.ramp.text) : '') + '.';
      var extra = (p.reasons || []).join(' ');
      return '<li><b>' + esc(p.name) + '</b> — ' + why + (extra ? ' <span class="sc2-x">' + esc(extra) + '</span>' : '') + '</li>';
    });
    var b = s.basin || {}, pts = (b.points || []).filter(function (x) { return x.projected != null; });
    var river = pts.map(function (x) { return esc(x.name.replace('Willamette at ', '').replace('Middle Fork at ', '').replace('Coast Fork near ', '').replace('McKenzie near ', '')) + ' ' + fmt(x.projected) + (x.minimum ? ' (min ' + fmt(x.minimum) + ')' : '') + (x.arrives ? ' <span class="hint">by ' + esc(day(x.arrives)) + ' ' + hm(x.arrives) + '</span>' : '') + (x.flag ? ' <span class="badge warn">' + esc(x.flag) + '</span>' : ''); }).join(' · ');
    h += '<div class="sc2-why"><h4>Why</h4><ul>' + lines.join('') + ((b.notes || []).length ? b.notes.map(function (n) { return '<li class="sc2-basin">' + esc(n) + '</li>'; }).join('') : '<li class="sc2-basin">Basin: river checkpoints stay above their minimums and below NWS action flows with these releases.</li>') + '</ul>' +
      (river ? '<p class="sc2-river"><b>Rivers once today’s releases arrive (cfs):</b> ' + river + '</p>' : '') + '</div>';
    return h;
  }

  function checkHTML(doc) {
    var c = doc.check;
    if (!c) return '<p class="sc2-note">12:00 check: not run yet (the daily job checks the schedule against live data at noon).</p>';
    var rows = c.projects.map(function (x) {
      var a = x.action || (x.onTrack ? 'on track' : 'change');
      var act = a === 'on track' ? '<span class="badge ok">On track</span>' : a === 'hold' ? '<span class="badge plain" title="Off the expected path, but the re-plan is within the dead band: recent changes are still taking effect">Hold — effects arriving</span>' : '<span class="badge warn">Change to ' + fmt(x.newRelease) + ' cfs</span>';
      return '<tr><th>' + esc(x.name) + '</th><td class="mono">' + fmt(x.expectE, 1) + ' / ' + fmt(x.pool, 1) + ' <span class="hint">' + signed(x.dE, 1) + '</span></td><td class="mono">' + fmt(x.expectQ) + ' / ' + fmt(x.Q) + ' <span class="hint">' + signed(x.dQ, 0) + '</span></td><td>' + act + '</td></tr>';
    }).join('');
    var off = c.projects.filter(function (x) { return (x.action || (x.onTrack ? 'on track' : 'change')) === 'change'; }).length;
    return '<h4 class="sc2-h">12:00 check — ' + esc(stamp(c.at)) + ' · ' + (off ? off + ' project' + (off > 1 ? 's' : '') + ' need a change' : 'no changes needed') + '</h4>' +
      '<div class="table-scroll"><table class="ws-table sc2-table"><thead><tr><th>Project</th><th>Pool ft expected / now</th><th>Outflow cfs scheduled / now</th><th>Action</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<p class="hint">On track = pool inside its band around where the schedule expected it at noon: max(0.5 ft, one day of the flow band over the pool area), at most 2 ft; Dexter and Big Cliff inside their power pool. The outflow difference is shown but never decides. Off its band: hold if keeping the scheduled release still ends within the band of the target (or the re-plan is within the flow band, max(200 cfs, 15%), of it); “Change to” only when keeping it would miss the target by more than the band and the re-plan does better.</p>';
  }

  function confirmHTML(doc) {
    var k = 'wvhd:sched-confirm:' + doc.date, v = null;
    try { v = localStorage.getItem(k); } catch (e) { /* blocked */ }
    return '<div class="sc2-confirm">' + (v ? '<span class="badge ok">Confirmed by you ' + esc(stamp(+v)) + '</span> <button type="button" class="btn small" data-sc2="unconfirm">Undo</button>'
      : '<button type="button" class="btn" data-sc2="confirm">Confirm this schedule</button> <span class="hint">recorded in this browser</span>') + '</div>';
  }

  function methodsHTML() {
    var M = H.minflows;
    return '<details class="sc2-method"><summary>Methods</summary><ul>' +
      '<li><b>When</b>: a GitHub Actions job builds the schedule at 00:00 Pacific and checks it at 12:00 (GitHub may start it up to an hour late). Times are whole hours.</li>' +
      '<li><b>Target</b>: the lower of the CWMS rule curve and the published IRRM / injunction target at the end of a 7-day window (the deep-drawdown targets govern when they exist).</li>' +
      '<li><b>Minimum release</b>: ' + esc(M.SRC_TRIB) + ' (semi-monthly; two levels where the storage reservoir is above or below 90% of its rule curve; the Detroit/Big Cliff level applies to the Big Cliff release, Green Peter/Foster to the Foster release), and project operating minimums (1,350 cfs Lookout Point/Dexter; 50 cfs Green Peter dam discharge). Where none is published, the lowest release on record for the date.</li>' +
      '<li><b>Inflow</b>: NWRFC inflow forecast hour by hour (held past its end); else the last 24 h. Dexter, Big Cliff and Foster get the schedule of the reservoir above them (Lookout Point, Detroit, Green Peter) plus local inflow; water for the river is taken from that reservoir’s storage and passes through them. Hills Creek → Lookout Point is not chained (Lookout Point uses the NWRFC forecast).</li>' +
      '<li><b>Release</b>: ramp-limited steady release that brings the pool to the target by the end of the window (the Calculator’s planner, js/drawdown.js), not below the minimum.</li>' +
      '<li><b>Ramping</b>: the published limits below each dam — 2025 Willamette Fish Operations Plan tables (Big Cliff NS-3, Foster SS-3, Cougar MCK-2, Blue River MCK-3, Hills Creek MFW-2, Fall Creek MFW-3, Dexter MFW-4) and the WVS SEIS / 2008 BiOp down-ramping goal of 0.1 ft/hr at night and 0.2 ft/hr by day at the gage below the dam (0.1 ft/hr all day 1 Jan–31 Mar), at most 1 ft (Dexter 0.5 ft) or 50% of the flow per 24 h, below each project’s threshold flow; faster flood-season rates above it (NMFS 2024 BiOp RPA 2.2 keeps these). Gage-height limits are converted to cfs through the USGS stage–discharge rating of that gage. Lookout Point, Green Peter and Detroit peak into re-regulating reservoirs and have no limit of their own. The plan ramps at the night rate; where nothing is published (up-ramps at Cottage Grove, Dorena, Fern Ridge) the Ramp setting applies. Flood operations and emergencies may ramp faster.</li>' +
      '<li><b>Response time</b>: a release change reaches the river points hours to days later (estimated from river distance at about 3 mph: Jasper ~3 h from Dexter, Harrisburg ~14 h, Albany ~30 h, Salem ~40 h; Mehama ~5 h from Big Cliff, Jefferson ~14 h and Salem ~20 h from Big Cliff and Foster). Each point is projected from the release that is reaching it now, so changes already on their way are not corrected twice. The schedule plans over 7 days, ramps within each dam’s limits, and keeps yesterday’s planned release when today’s plan is within 100 cfs / 10% of it, so it does not chase effects that have not arrived yet; minimum flows and flood limits override immediately.</li>' +
      '<li><b>Basin</b>: Jasper, Goshen, Vida, Coburg, Harrisburg, Albany, Mehama, Jefferson and Salem projected as current flow + release changes above them once they arrive. Albany and Salem minimums: ' + esc(M.SRC_MAIN) + ' (Apr–Oct, by water-supply forecast; the 80–100% tier unless set otherwise) and ' + esc(M.SRC_NAV) + ' (Nov–Mar). If short, releases are raised where storage is spare, each reservoir giving only its share of stored water to last until 1 Nov (pools may end below target); the Santiam joins below Albany, so it helps Salem only; above the NWS action flow, releases are cut where they can be.</li>' +
      '<li><b>Not modeled</b>: flood-control evacuation rules, travel time within reservoirs, hydropower, maintenance, Sep 1–Oct 15 spawning maximums, the BiOp’s 7-day averaging and every-two-weeks level selection. Planning aid — confirm with the USACE Reservoir Control Center.</li></ul></details>';
  }

  // ---- Live recompute ------------------------------------------------------------------------

  function liveControls() {
    var opt = function (v, lab, cur) { return '<option value="' + v + '"' + (String(cur) === String(v) ? ' selected' : '') + '>' + lab + '</option>'; };
    return '<div class="sch-ctl">' +
      '<label>Window <select data-cfg="hours">' + opt(72, '3 days', cfg.hours) + opt(168, '7 days', cfg.hours) + opt(336, '14 days', cfg.hours) + '</select></label>' +
      '<label>Target <select data-cfg="mode">' + opt('limit', 'Lower of rule curve and IRRM / injunction', cfg.mode) + opt('rule', 'Rule curve only', cfg.mode) + '</select></label>' +
      '<label>Water-supply forecast <select data-cfg="tier">' + opt('low', '< 80% of average', cfg.tier) + opt('mid', '80–100%', cfg.tier) + opt('high', '> 100%', cfg.tier) + '</select></label>' +
      '<label>Ramping <select data-cfg="ramps">' + opt('rules', 'Published limits per dam', cfg.ramps) + opt('flat', 'One rate for all', cfg.ramps) + '</select></label>' +
      '<label title="The rate for all projects with “One rate for all”; otherwise only where no limit is published">Ramp <input type="number" min="10" step="10" data-cfg="ramp" value="' + cfg.ramp + '"> cfs/hr</label>' +
      '<button type="button" class="btn" data-sc2="live">Recompute now</button></div>';
  }
  function runLive() {
    if (!H.live || !H.live.snap) { st.live = { error: 'Live data still loading.' }; render(); return; }
    st.liveBusy = true; render();
    var fcP = H.inflowFc ? H.inflowFc.load().catch(function () { return null; }) : Promise.resolve(null);
    var mem = {};
    fcP.then(function (fc) {
      return H.scheduleInputs.gather(H, Object.assign({ now: Date.now(), snap: H.live.snap, fc: fc, cache: {
        get: function (k) { if (k in mem) return mem[k]; try { var j = JSON.parse(localStorage.getItem('wvhd:' + k) || 'null'); return j && j.day === today() ? j.v : undefined; } catch (e) { return undefined; } },
        set: function (k, v) { mem[k] = v; try { localStorage.setItem('wvhd:' + k, JSON.stringify({ day: today(), v: v })); } catch (e) { /* full */ } } } }, cfg));
    }).then(function (inp) { st.live = { s: E.build(inp), at: Date.now() }; }, function (e) { st.live = { error: e.message || 'failed' }; })
      .then(function () { st.liveBusy = false; render(); });
  }

  // ---- Backtest ------------------------------------------------------------------------------

  function backtestHTML() {
    var b = st.back;
    if (!b) return '<p class="na">No backtest published yet (scripts/schedule-backtest.js writes data/schedule/backtest.json).</p>';
    if (b.error) return '<p class="na">Backtest unavailable: ' + esc(b.error) + '</p>';
    var rows = b.projects.map(function (p) {
      return '<tr><th>' + esc(p.name) + '</th><td class="mono">' + fmt(p.days) + '</td><td class="mono">' + fmt(p.releaseMAE) + '</td><td class="mono">' + signed(p.releaseBias, 0) + '</td><td class="mono">' + fmt(p.within15 * 100) + '%</td>' +
        '<td class="mono">' + fmt(p.simTargetErr, 1) + '</td><td class="mono">' + fmt(p.actTargetErr, 1) + '</td><td class="mono">' + fmt(p.minMet * 100) + '%</td><td class="mono">' + fmt(p.actMinMet * 100) + '%</td></tr>';
    }).join('');
    var bs = b.basin || {};
    return '<p class="hint">' + esc(b.period) + ' · each day planned at 00:00 with only the data available then (inflow = last 24 h; forecasts from that time were not archived), then scored against what happened. Generated ' + esc(stamp(Date.parse(b.generatedAt))) + '.</p>' +
      '<div class="table-scroll"><table class="ws-table sc2-table"><thead><tr><th>Project</th><th>Days</th><th title="Mean absolute difference between the suggested release and USACE’s actual release that day">Release vs actual, MAE cfs</th><th>Bias</th><th>Within 15%</th><th title="Mean |pool − target| at the end of each 7-day window if the suggestions had been followed (simulated with the inflow that actually came)">Target miss if followed, ft</th><th title="Mean |actual pool − target| at the same times">Actual target miss, ft</th><th>Min flow met (suggested)</th><th>Min flow met (actual)</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      (bs.salem ? '<p class="sc2-river"><b>Salem minimum met</b>: ' + fmt(bs.salem.actual * 100) + '% of days actually; ' + fmt(bs.salem.suggested * 100) + '% with the suggested releases. <b>Albany</b>: ' + fmt(bs.albany.actual * 100) + '% / ' + fmt(bs.albany.suggested * 100) + '%.</p>' : '') +
      (b.notes ? '<ul class="sc2-notes">' + b.notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>' : '');
  }

  // ---- Page -----------------------------------------------------------------------------------

  function render() {
    if (!st.el) return;
    var body = st.el.querySelector('.view-body'), h = '';
    h += '<p class="sch-note"><b>Planning aid, not an operating schedule.</b> Suggested outflow for each project from the targets, published minimum flows, the forecast, and the river downstream. Verify with the USACE Reservoir Control Center.</p>';
    var doc = st.issued;
    if (st.issuedErr && !doc) h += '<p class="na">No issued schedule yet (' + esc(st.issuedErr) + '). The daily job publishes one at 00:00 Pacific; meanwhile use “Recompute now” below.</p>';
    else if (!doc) h += '<p class="na loading">Loading today’s schedule…</p>';
    else {
      var s = doc.schedule, isToday = doc.date === today();
      h += '<h3 class="sc2-title">Schedule for ' + esc(day(s.t0)) + ' <span class="hint">issued ' + esc(stamp(Date.parse(doc.issuedAt))) + (isToday ? '' : ' — not today’s; the next is issued at 00:00') + '</span></h3>';
      h += scheduleHTML(s) + checkHTML(doc) + confirmHTML(doc);
    }
    h += methodsHTML();
    h += '<details class="sc2-sec"' + (st.live || st.liveBusy ? ' open' : '') + '><summary>Recompute now from live data</summary>' + liveControls() +
      (st.liveBusy ? '<p class="na loading">Gathering ratings, rule curves, targets, forecasts, river flows and 10 years of history…</p>' : st.live ? (st.live.error ? '<p class="na">' + esc(st.live.error) + '</p>' : '<p class="hint">Computed ' + esc(stamp(st.live.at)) + ' from ' + esc(stamp(st.live.s.t0)) + '.</p>' + scheduleHTML(st.live.s)) : '') + '</details>';
    h += '<details class="sc2-sec"><summary>Backtest: last year, day by day</summary>' + backtestHTML() + '</details>';
    body.innerHTML = h;
  }

  function load() {
    H.http.fetchJson('data/schedule/latest.json?t=' + Math.floor(Date.now() / 300000), { cache: 'no-store' }, 15000, 1)
      .then(function (j) { st.issued = j; st.issuedErr = null; }, function (e) { st.issuedErr = /404/.test(e.message) ? 'not published yet' : e.message; })
      .then(render);
    H.http.fetchJson('data/schedule/backtest.json?t=' + Math.floor(Date.now() / 3600000), {}, 15000, 1)
      .then(function (j) { st.back = j; }, function () { st.back = null; }).then(render);
  }

  function bind() {
    st.el.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-sc2]');
      if (!b) return;
      var a = b.getAttribute('data-sc2'), k = st.issued ? 'wvhd:sched-confirm:' + st.issued.date : null;
      if (a === 'live') runLive();
      else if (a === 'confirm' && k) { try { localStorage.setItem(k, String(Date.now())); } catch (x) { /* blocked */ } render(); }
      else if (a === 'unconfirm' && k) { try { localStorage.removeItem(k); } catch (x) { /* blocked */ } render(); }
    });
    st.el.addEventListener('change', function (e) {
      var k = e.target.getAttribute && e.target.getAttribute('data-cfg');
      if (!k) return;
      cfg[k] = k === 'hours' || k === 'ramp' ? +e.target.value : e.target.value;
      saveCfg();
    });
    document.addEventListener('hydro:route', function (e) { if (e.detail && e.detail.route === 'schedule') load(); });
  }

  H.views.schedule = { title: 'Automatic Schedule', render: function (el) { st.el = el; bind(); render(); load(); } };
})(typeof self !== 'undefined' ? self : this);

/*
 * Automatic Schedule view (#/schedule).
 *   1. Today's schedule, issued at 00:00 Pacific by the daily job (data/schedule/latest.json, written by
 *      scripts/schedule.js), answer first: one dense row per project (status, now → by 24:00, change, why, river
 *      checkpoints); a row opens its hourly steps, reasons, minimum, ramp limits and 12:00 check. Reference only,
 *      no sign-off.
 *   2. Options · recompute now from live data (same engine, in the browser), collapsed.
 *   3. Backtest of last year (data/schedule/backtest.json, written by scripts/schedule-backtest.js), collapsed.
 * Engine: js/schedule-engine.js; inputs: js/schedule-inputs.js; minimum flows: js/minflows.js.
 * PLANNING AID — not an operating schedule.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO, E = H.scheduleEngine;
  H.views = H.views || {};
  var TZ = 'America/Los_Angeles', HOUR = 3600 * 1000;

  var cfg = { hours: 168, mode: 'limit', ramps: 'rules', ramp: 100, tier: 'auto', bounds: 'flag', years: 10, routed: true, mainstemPriority: 'standard', protectMode: 'strict', operable: 'on' };
  try { var sv = JSON.parse(localStorage.getItem('wvhd:schedule3') || 'null'); if (sv) Object.keys(cfg).forEach(function (k) { if (sv[k] != null) cfg[k] = sv[k]; }); } catch (e) { /* defaults */ }
  function saveCfg() { try { localStorage.setItem('wvhd:schedule3', JSON.stringify(cfg)); } catch (e) { /* blocked */ } }
  var st = { el: null, issued: null, issuedErr: null, live: null, liveBusy: false, back: null, open: {}, scores: null };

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

  // ---- Summary (answer first) + detail on demand (issued or live) -------------------------------

  // Status light: the board's own (H.boardStatus: today's governing target, stale wins, same colours). Before live
  // data has loaded, only what the schedule itself knows: no data / stale from its pool reading time, else pending.
  function statusOf(p) {
    if (p.error || p.pool == null) return { level: 'low', label: 'No data' };
    var b = H.boardStatus ? H.boardStatus(p.code) : null;
    if (b && b.level !== 'pending') return { level: b.level, label: b.label + (b.reason ? ': ' + b.reason : '') };
    var f = H.freshness ? H.freshness(p.poolT) : 'fresh';
    if (f === 'very-stale' || f === 'none') return { level: 'low', label: 'No pool reading for more than 12 h' };
    if (f === 'stale') return { level: 'stale', label: 'Stale: last pool reading ' + stamp(p.poolT) };
    return { level: 'pending', label: 'Status loads with the live data' };
  }
  // The four mainstem checkpoints the summary reports, with short names.
  var KEY_PTS = [['salem', 'Salem'], ['albany', 'Albany'], ['mehama', 'Mehama'], ['jefferson', 'Jefferson']];
  function riskOf(x) { return x.flag === 'below minimum' || x.flag === 'above action'; }
  function riverCell(p, pts) {
    var out = [];
    KEY_PTS.forEach(function (k) {
      var x = pts.filter(function (y) { return y.id === k[0] && (y.codes || []).indexOf(p.code) >= 0 && y.projected != null; })[0];
      if (!x) return;
      var r = riskOf(x);
      out.push('<span class="sc3-pt' + (r ? ' risk' : '') + '" title="' + esc(x.name + ': ' + fmt(x.projected) + ' cfs once today’s releases arrive' + (x.minimum ? '; minimum ' + fmt(x.minimum) : '') + (x.action ? '; NWS action ' + fmt(x.action) : '') + (x.flag ? ' — ' + x.flag : '')) + '">' + k[1] + (r ? ' ⚠' : ' ✓') + '</span>');
    });
    return out.length ? out.join(' ') : '<span class="na">—</span>';
  }
  function shortWhy(p) {
    var dir = p.target < p.pool - 0.05 ? 'Draft' : p.target > p.pool + 0.05 ? 'Fill' : 'Hold', tw = p.targetAssumed ? 'assumed' : (/inj/i.test(p.targetWhy) ? 'injunction' : /irrm/i.test(p.targetWhy) ? 'IRRM' : 'rule') + (/held since/.test(p.targetWhy || '') ? ', held' : '');
    var atMin = p.release24 != null && p.floor != null && p.release24 <= p.floor + 1;
    return dir + ' to ' + fmt(p.target, 1) + ' (' + tw + ')' + (atMin ? ' · at minimum' : '');
  }
  // A target the schedule assumed (no published target in force): a small tag; the reason is in its tooltip.
  function asmTag(p) { return p.targetAssumed ? ' <span class="sc3-asm" title="' + esc(p.targetWhy || 'assumed target') + '">assumed</span>' : ''; }
  function checkFor(doc, p) { var c = doc && doc.check; return c ? c.projects.filter(function (x) { return x.code ? x.code === p.code : x.name === p.name; })[0] || null : null; }
  function actionOf(x) { return x.action || (x.onTrack ? 'on track' : 'change'); }

  function detailHTML(s, p, ck) {
    var steps = p.steps.map(function (x) { return '<span class="mono">' + hm(x.from) + '–' + hm(x.to, s.t0) + '</span> ' + (x.q0 === x.q1 ? '<b>' + fmt(x.q0) + '</b>' : fmt(x.q0) + ' → <b>' + fmt(x.q1) + '</b>'); }).join(' · ');
    var kv = function (k, v) { return '<div><dt>' + k + '</dt><dd>' + v + '</dd></div>'; };
    var h = '<dl class="sc3-kv">' +
      kv('Steps (cfs)', steps) +
      kv('Pool → target', fmt(p.pool, 1) + ' → ' + fmt(p.target, 1) + ' ft' + asmTag(p) + ' (' + esc(p.targetWhy) + ') by ' + esc(day(s.t1)) + (p.Efinal != null ? '; ends ' + fmt(p.Efinal, 1) + ' ft' : '')) +
      kv('Inflow', fmt(p.inflowMean) + ' cfs (' + esc(p.inflowSrc) + ')') +
      kv('Minimum', fmt(p.floor) + ' cfs <span class="hint">' + esc(p.floorSrc || '') + (p.floorNote ? ' · ' + esc(p.floorNote) : '') + minLinks(p.floorSrc) + '</span>') +
      (p.ramp ? kv('Ramp', esc(p.ramp.text) + ruleCite(p.code, p.ramp.srcLinks)) : '') +
      (p.cap ? kv('Maximum', fmt(p.cap.cfs) + ' cfs' + (p.cap.kept ? '' : ' <span class="hint">exceeded to reach the target</span>') + ruleCite(p.code, p.cap.srcLinks)) : '') +
      ((p.reasons || []).length ? kv('Note', '<span class="sc2-x">' + esc(p.reasons.join(' ')) + '</span>') : '') +
      stripHTML(p.code) +
      (tempSum(p.code) ? kv('Water temp, 30 d', esc(tempSumText(tempSum(p.code)))) : '') +
      (ck ? kv('12:00 check', 'pool ' + fmt(ck.expectE, 1) + ' expected / ' + fmt(ck.pool, 1) + ' now (' + signed(ck.dE, 1) + ' ft) · outflow ' + fmt(ck.expectQ) + ' / ' + fmt(ck.Q) + ' (' + signed(ck.dQ, 0) + ')') : '') +
      '</dl>';
    return h;
  }

  // ---- Accuracy (js/schedule-score.js, data/schedule/scores.json): outcome grades of past issued schedules ------

  var GL = { hit: 'H', close: 'C', miss: 'M' };
  function lastGrade(code) {
    var d = st.scores && st.scores.days, i = d ? d.length - 1 : -1;
    for (; i >= 0; i--) { var g = d[i].projects && d[i].projects[code]; if (g && g.g) return { date: d[i].date, g: g }; }
    return null;
  }
  function md(date) { var m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(date || ''); return m ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m[2] - 1] + ' ' + +m[3] : date; }
  function gradeTip(code, x) {
    var g = x.g, band = g.b != null ? '±' + fmt(g.b, 2) + ' ft' : 'its power pool';
    return md(x.date) + ': ' + g.g + ' — pool ended ' + signed(g.err, 2) + ' ft from the expected (band ' + band + (g.dev === 0 && g.err ? '; closer to the target than planned counts as on plan' : '') + ')' +
      ' · release ' + (g.agree ? 'agreed with' : 'differed from') + ' USACE’s (' + signed(g.dq, 0) + ' cfs; band ' + fmt(g.bf) + ')' +
      (g.model != null ? ' · model error ' + signed(g.model, 2) + ' ft (pool predicted from USACE’s actual releases − actual)' : '');
  }
  function gradeCell(code) {
    var x = lastGrade(code);
    if (!x) return '<span class="na">—</span>';
    return '<span class="sc3-g ' + x.g.g + '" title="' + esc(gradeTip(code, x)) + '">' + GL[x.g.g] + '</span>';
  }
  // 30-day hit share over all projects (each graded project-day counts once).
  function hit30() {
    var s30 = st.scores && st.scores.summary && st.scores.summary.d30, n = 0, h = 0, c = 0, m = 0;
    if (!s30) return null;
    Object.keys(s30.projects).forEach(function (k) { var p = s30.projects[k]; n += p.n; h += p.hit * p.n; c += p.close * p.n; m += p.miss * p.n; });
    return n ? { hit: h / n, close: c / n, miss: m / n, n: n, from: s30.from, to: s30.to, pts: s30.points || {} } : null;
  }
  function scoreLine() {
    var a = hit30();
    if (!a) return '';
    var pts = Object.keys(a.pts).map(function (k) { return k.charAt(0).toUpperCase() + k.slice(1) + ' minimum met ' + Math.round(100 * a.pts[k].met) + '%'; }).join(', ');
    return '<span class="sc3-sep">·</span><span class="sc3-acc" title="' + esc('Graded ' + md(a.from) + '–' + md(a.to) + ' (' + a.n + ' project-days): hit ' + Math.round(100 * a.hit) + '%, close ' + Math.round(100 * a.close) + '%, miss ' + Math.round(100 * a.miss) + '%. A grade compares the actual pool at 24:00 with the pool the schedule expected: hit within the pool band (max(0.5 ft, one day of the flow band over the pool area), at most 2 ft; Dexter and Big Cliff inside their power pool), close within twice it.' + (pts ? ' ' + pts + '.' : '')) + '">30-day: <b>' + Math.round(100 * a.hit) + '% hit</b></span>';
  }
  // ---- Conservation-season (water-year) designation (js/wateryear.js; scores.json waterYear, schedule.waterYear) ----
  // The issued schedule's when it has one (Apr–Oct); otherwise the latest season in the scores (e.g. Nov–Mar: last season's).
  function wyInfo(s) {
    var w = s && s.waterYear;
    if (w && w.designation) return { year: w.year, d: w.designation, status: w.status, src: w.src };
    var ys = st.scores && st.scores.waterYear && st.scores.waterYear.years, k = ys ? Object.keys(ys).sort().pop() : null;
    return k && ys[k].designation ? { year: +k, d: ys[k].designation, status: ys[k].status, asOf: ys[k].asOf, past: true, src: st.scores.waterYear.src } : null;
  }
  function wyTip(w) {
    return 'Mid-May reservoir storage (approx.)' + (w.status === 'provisional' ? ', provisional' : '') + (w.past ? '. Last season; none Nov–Mar' : '') +
      '.\nSets the lower Salem / Albany minimum.';
  }
  // "SEIS 2-12 ↗" (App. A Table 2-12) after the designation (js/wateryear.js SRC_LINKS).
  function wyCite() { var l = H.waterYear && H.waterYear.SRC_LINKS; return l && l.length && H.cite ? ' <span class="hint">' + H.cite.links(l.map(function (x) { return { text: 'SEIS 2-12', url: x.url }; })) + '</span>' : ''; }
  // Insufficient / deficit years in amber text; abundant / adequate plain.
  function wySpan(w, pre) {
    return '<span class="sc3-wy' + (w.d === 'insufficient' || w.d === 'deficit' ? ' dry' : '') + '" title="' + esc(wyTip(w)) + '">' + (pre || '') + '<b>' + esc(w.d) + '</b>' + (w.status === 'provisional' ? ' <span class="hint">prov.</span>' : '') + '</span>' + wyCite();
  }

  // ---- Water temperature below the dams (scores.json days[].temp, summary.d30.temp) ------------------------
  // Deviation from the published target in °C (+ warm / − cold, 0 inside): more telling than hit / miss, since most
  // dams run warm most of the season. Shaded like the board's Temp column: (|Δ| / 3 °C)², text colour only.
  function lastTemp(code) {
    var d = st.scores && st.scores.days, i = d ? d.length - 1 : -1;
    // Grades against the 2006 TMDL targets (k 'tmdl') are not shown: those targets were superseded in 2024–25.
    for (; i >= 0; i--) { var g = d[i].temp && d[i].temp[code]; if (g && g.d != null && g.k !== 'tmdl') return { date: d[i].date, g: g }; }
    return null;
  }
  function tempSum(code) { var s30 = st.scores && st.scores.summary && st.scores.summary.d30, t = s30 && s30.temp ? s30.temp[code] || null : null; return t && t.kind === 'tmdl' ? null : t; }
  function tempSumText(t) {
    return 'warm ' + Math.round(100 * t.warm) + '%' + (t.kind === 'surrogate' ? '' : ' · cold ' + Math.round(100 * t.cold) + '%') + ' of days' + (t.outC != null ? ' · median ' + fmt(t.outC, 1) + ' °C off' : '');
  }
  function tempCell(code) {
    var x = lastTemp(code), dd0 = st.scores && st.scores.days && st.scores.days.length ? st.scores.days[st.scores.days.length - 1].date : null;
    // Older than a week before the latest graded day: out of season (TMDL targets end in November) -> no figure.
    if (x && dd0 && Date.parse(dd0) - Date.parse(x.date) > 7 * 864e5) return '<span class="na" title="' + esc('No target now (last ' + md(x.date) + ': ' + signed(x.g.d, 1) + ' °C)') + '">—</span>';
    if (!x) return '<span class="na" title="' + (H.tempSurrogate && H.tempSurrogate.TMDL_ONLY.indexOf(code) >= 0 ? 'Not graded yet (2025 TMDL: release vs inflow + allowance)' : 'No temperature target') + '">—</span>';
    var sur = x.g.k === 'surrogate', dd = sur ? Math.max(0, x.g.d) : x.g.d, w = Math.min(1, Math.pow(Math.abs(dd) / 3, 2)), t = tempSum(code), ts = t ? tempSumText(t) : '';
    // 2025 TMDL dams: release 7DADM vs inflow 7DADM + allowance (warm only).
    var tip = sur ? md(x.date) + ': release 7DADM ' + fmt(x.g.v, 1) + ' °C, ' + (dd > 0 ? fmt(dd, 1) + ' °C above' : 'not above') + ' inflow + allowance (' + fmt(x.g.i, 1) + ' °C)' + (ts ? '\nLast 30 days: ' + ts : '')
      : md(x.date) + ': ' + fmt(x.g.v, 1) + ' °C, ' + (dd > 0 ? fmt(dd, 1) + ' °C above target' : dd < 0 ? fmt(-dd, 1) + ' °C below target' : 'within target') + (ts ? '\nLast 30 days: ' + ts : '');
    return '<span class="sc3-tc mono' + (dd > 0 ? ' tp-warm' : dd < 0 ? ' tp-cold' : '') + '"' + (w ? ' style="--tt:' + w.toFixed(2) + '"' : '') + ' title="' + esc(tip) + '">' + (dd ? signed(dd, 1) : '0') + '</span>';
  }

  // Expanded row: the last 30 graded days as a strip, and the 30-day shares.
  function stripHTML(code) {
    var d = st.scores && st.scores.days;
    if (!d) return '';
    var cells = d.slice(-30).map(function (x) { var g = x.projects && x.projects[code]; return g && g.g ? '<i class="sc3-gs ' + g.g + '" title="' + esc(gradeTip(code, { date: x.date, g: g })) + '"></i>' : '<i class="sc3-gs none" title="' + esc(md(x.date)) + ': not graded"></i>'; }).join('');
    var p = st.scores.summary && st.scores.summary.d30 && st.scores.summary.d30.projects[code];
    return '<div><dt>Last 30 days</dt><dd><span class="sc3-strip">' + cells + '</span>' + (p ? ' <span class="hint">hit ' + Math.round(100 * p.hit) + '% · close ' + Math.round(100 * p.close) + '% · miss ' + Math.round(100 * p.miss) + '% · median pool error ' + fmt(p.poolErr, 2) + ' ft · release agreed ' + Math.round(100 * p.agree) + '% · model ' + fmt(p.model, 2) + ' ft</span>' : '') + '</dd></div>';
  }

  // One dense row per project: status · project · now → by 24:00 · change · last grade · why · river. Click a row
  // for its hourly steps, the full reasoning, the minimum, ramp limits and the 12:00 check.
  function summaryHTML(s, doc, key) {
    var pts = (s.basin && s.basin.points) || [];
    var rows = s.projects.map(function (p) {
      var stt = statusOf(p), id = key + ':' + p.code;
      if (p.error) return '<tr class="sc3-row"><td><span class="light low" title="No data"></span></td><th>' + esc(p.name) + '</th><td colspan="6" class="na">' + esc(p.error) + '</td></tr>';
      var d = p.release24 - p.Q0, ck = checkFor(doc, p), a = ck ? actionOf(ck) : null;
      var act = a === 'revised' ? ' <span class="badge warn" title="' + esc('12:00 check revised the issue: ' + (ck.why || '')) + '">noon: revised</span>' : a === 'watch' ? ' <span class="badge plain" title="12:00 check: off its band, within the re-issue rule">noon: watch</span>' :
        a === 'change' ? ' <span class="badge warn" title="12:00 check: off track; re-planned release">noon: ' + fmt(ck.newRelease) + '</span>' : a === 'hold' ? ' <span class="badge plain" title="12:00 check: off the expected path, but the re-plan is within the dead band; recent changes are still taking effect">noon: hold</span>' : '';
      var op = !!st.open[id];
      return '<tr class="sc3-row' + (op ? ' open' : '') + '" data-sc3-row="' + esc(id) + '" tabindex="0" aria-expanded="' + op + '"><td><span class="light ' + stt.level + '" title="' + esc(stt.label) + '"></span></td>' +
        '<th>' + esc(p.name) + '</th><td class="mono num">' + fmt(p.Q0) + ' → <b class="sc3-sug">' + fmt(p.release24) + '</b></td>' +
        '<td class="mono num ' + (d > 0.5 ? 'up' : d < -0.5 ? 'dn' : '') + '">' + signed(d, 0) + '</td><td class="sc3-gc">' + gradeCell(p.code) + '</td><td class="num">' + tempCell(p.code) + '</td><td class="sc3-why"' + (p.targetAssumed ? ' title="' + esc(p.targetWhy) + '"' : '') + '>' + esc(shortWhy(p)) + ((p.reasons || []).length ? ' <span class="sc2-x" title="' + esc(p.reasons.join(' ')) + '">⚠</span>' : '') + act + '</td><td class="sc3-riv">' + riverCell(p, pts) + '</td></tr>' +
        '<tr class="sc3-detail" data-sc3-detail="' + esc(id) + '"' + (op ? '' : ' hidden') + '><td></td><td colspan="7">' + detailHTML(s, p, ck) + '</td></tr>';
    }).join('');
    var h = '<div class="table-scroll sc3-scroll"><table class="ws-table sc3-table"><thead><tr><th class="sc3-l" aria-label="Status"></th><th>Project</th><th class="num">Now → by 24:00 cfs</th><th class="num">Change</th><th title="Latest graded day: H hit · C close · M miss (pool at 24:00 vs the schedule’s expected pool)">Last</th><th class="num" title="Latest day’s water temperature outside its target, °C (+ warm, − cold)">Temp Δ°C</th><th>Why</th><th>River</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
    // The basin once, in one line: each checkpoint's projected flow (minimum, risk).
    var b = s.basin || {}, river = pts.filter(function (x) { return x.projected != null; }).map(function (x) {
      return '<span class="sc3-bp' + (riskOf(x) ? ' risk' : '') + '">' + esc(x.name.replace(/^(Willamette at|Middle Fork at|Coast Fork near|McKenzie near|North Santiam at|Santiam at) /, '')) + ' ' + fmt(x.projected) + (x.minimum ? ' <span class="hint">min ' + fmt(x.minimum) + '</span>' : '') + (x.flag ? ' <span class="badge ' + (riskOf(x) ? 'warn' : 'plain') + '">' + esc(x.flag) + '</span>' : '') + '</span>';
    }).join(' · ');
    if (river) h += '<p class="sc3-basin"><b>Rivers once today’s releases arrive, cfs:</b> ' + river + '</p>';
    h += mainstemHTML(b, key);
    if ((b.notes || []).length) h += '<ul class="sc3-notes">' + b.notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>';
    return h;
  }

  // ---- Salem / Albany (basin-wide schedule; js/schedule-engine.js basin.points[].routed, basin.supply, basin.settings) ----
  var MS = function () { return H.scheduleInputs && H.scheduleInputs.MAINSTEM; };
  // The settings a schedule was built with, when they differ from the defaults: "Exploration: Mainstem first · LOP fall".
  function settingsTag(set) {
    var M = MS(); if (!set || !M) return '';
    var D = M.DEFAULTS, lab = function (list, id) { var x = list.filter(function (o) { return o.id === id; })[0]; return x ? x.label.replace(/ \(default\)$/, '') : id; };
    if (set.priority === D.mainstemPriority && set.protect === D.protectMode && set.routed === D.routed) return '';
    return '<span class="badge warn sc3-expl" title="Built with settings other than the issued schedule’s">Exploration: ' + esc(lab(M.priorities, set.priority) + ' · ' + (set.protect === 'fall' ? 'LOP fall water only' : 'LOP at target')) + '</span>';
  }
  // Routed daily means at Albany / Salem against the minimum, and the dams supplying the shortfall with why.
  function mainstemHTML(b, key) {
    var pts = (b.points || []).filter(function (x) { return x.routed && x.routed.length && (x.id === 'albany' || x.id === 'salem'); });
    var sup = b.supply || [];
    if (!pts.length && !sup.length) return '';
    var rows = pts.map(function (x) {
      var days = x.routed.slice(0, 4).map(function (v, i) {
        var low = x.minimum && v < x.minimum;
        return '<span class="sc3-md' + (low ? ' low' : '') + '" title="' + esc((i === 0 ? 'Today (mostly flow already on its way)' : 'Day ' + i) + ': ' + fmt(v) + ' cfs daily mean' + (x.minimum ? (low ? ', below' : ', above') + ' the ' + fmt(x.minimum) + ' cfs minimum' : '')) + '">' + (i === 0 ? 'today' : '+' + i + 'd') + ' <b>' + fmt(v) + '</b></span>';
      }).join('');
      return '<div class="sc3-ms"><b>' + esc(x.id === 'albany' ? 'Albany' : 'Salem') + '</b> <span class="hint">routed daily mean' + (x.minimum ? ', min ' + fmt(x.minimum) : '') + '</span> ' + days + '</div>';
    }).join('');
    // Grouped by what it is for ("Albany minimum 4,500 cfs (day 2)"), each dam once with its reason.
    var groups = [];
    sup = sup.slice().sort(function (a, c) { return (c.cfs || 0) - (a.cfs || 0); });
    sup.forEach(function (x) { var k = (x.for || '').replace(/ \(routed\)/, ''), g = groups.filter(function (q) { return q.k === k; })[0]; if (!g) groups.push(g = { k: k, xs: [] }); g.xs.push(x); });
    var list = sup.length ? groups.map(function (g) {
      return (g.k ? '<p class="sc3-for">For the ' + esc(g.k) + ':</p>' : '') + '<ul class="sc3-sup">' + g.xs.map(function (x) { return '<li><b>' + esc(x.name) + '</b> <span class="mono up">+' + fmt(x.cfs) + ' cfs</span> <span class="hint">' + esc(x.why) + '</span></li>'; }).join('') + '</ul>';
    }).join('') : '<p class="hint sc3-sup0">No extra release needed for Salem / Albany.</p>';
    return '<div class="sc3-main"><div class="sc3-mh"><b>Salem / Albany</b>' + settingsTag(b.settings) + (key === 'i' ? exploreHTML() : '') + '</div>' + rows + list + '</div>';
  }
  // Explore: re-run with another mainstem priority / Lookout Point mode (the result opens below as an exploration).
  function exploreHTML() {
    var M = MS(); if (!M) return '';
    var opt = function (o, cur) { return '<option value="' + esc(o.id) + '" title="' + esc(o.hint) + '"' + (o.id === cur ? ' selected' : '') + '>' + esc(o.label) + '</option>'; };
    return '<span class="sc3-explore"><span class="sc3-exl">Explore</span><select data-cfg="mainstemPriority" aria-label="Mainstem priority" title="' + esc(COST) + '">' + M.priorities.map(function (o) { return opt(o, cfg.mainstemPriority); }).join('') + '</select>' +
      '<select data-cfg="protectMode" aria-label="Lookout Point">' + M.protect.map(function (o) { return opt(o, cfg.protectMode); }).join('') + '</select>' +
      '<button type="button" class="btn small" data-sc2="explore">Run</button></span>';
  }
  var COST = 'Last 12 years, Albany minimum met / total pool miss vs today:\nStandard 90.5 % / +9.9 ft\nPools first ~86 % / +2 ft\nMore mainstem ~94 % / +17 ft\nMainstem first ~97 %';

  // Header line for the 12:00 check (details per project are in each row).
  function checkLine(doc) {
    var c = doc.check;
    if (!c) return '<span class="hint" title="The daily job checks the schedule against live data at noon">12:00 check not run yet</span>';
    var off = c.projects.filter(function (x) { return actionOf(x) === 'change'; }).length, rev = c.projects.filter(function (x) { return x.action === 'revised'; }).length, wat = c.projects.filter(function (x) { return x.action === 'watch'; }).length;
    if (rev || wat) return '<span title="Watch: off its band, within the re-issue rule. Revised: the issue changed for that project (and its pass-through partner).">12:00 check: ' + [rev ? '<b class="sc3-chg">' + rev + ' revised</b>' : '', wat ? wat + ' watch' : ''].filter(Boolean).join(' · ') + '</span>';
    return '<span title="On track = pool inside its band around where the schedule expected it at noon: max(0.5 ft, one day of the flow band over the pool area), at most 2 ft; Dexter and Big Cliff inside their power pool. The outflow difference is shown but never decides. Off its band: hold if keeping the scheduled release still ends within the band of the target (or the re-plan is within the flow band, max(200 cfs, 15%), of it); change (noon: cfs in the row) only when keeping it would miss the target by more than the band and the re-plan does better.">12:00 check ' + esc(hm(c.at)) + ': ' +
      (off ? '<b class="sc3-chg">' + off + ' change' + (off > 1 ? 's' : '') + '</b>' : 'no changes') + '</span>';
  }

  // " · " + source links (srcLinks) and the "2026" tag where the project's rules changed (js/ramps.js CHANGES).
  function ruleCite(code, links) {
    var C = H.cite, R = H.ramps;
    if (!C) return '';
    var tag = R && R.CHANGES ? C.changeTag(R.CHANGES, code) : '';
    return links && links.length ? ' <span class="hint">· ' + C.linksTagged(links, tag) + '</span>' : tag;
  }
  // A source name as a link to its document (srcLinks from js/minflows.js / js/wateryear.js), or plain text.
  function srcA(text, l) { return H.cite && l && l.url ? H.cite.link(text, l.url) : esc(text); }
  // Links for a minimum-flow source text in a schedule row (rows are stored as text): the table it names.
  function minLinks(src) {
    var L = H.minflows && H.minflows.LINKS, l = !L || !src ? null : /Table 2\.3-5/.test(src) ? L.trib : /Table 2\.3-3/.test(src) ? L.main : /House Document 531/.test(src) ? L.nav : null;
    return l && H.cite ? ' · ' + H.cite.link(l.text, l.url) : '';
  }
  function methodsHTML() {
    var M = H.minflows, WL = H.waterYear && H.waterYear.SRC_LINKS && H.waterYear.SRC_LINKS[0], ML = M.LINKS || {};
    return '<details class="sc2-method"><summary>Methods</summary><ul>' +
      '<li><b>When</b>: a GitHub Actions job builds the schedule at 00:00 Pacific and checks it at 12:00 (GitHub may start it up to an hour late). Times are whole hours.</li>' +
      '<li><b>Target</b>: the lower of the CWMS rule curve and the published IRRM / injunction target at the end of a 7-day window (the deep-drawdown targets govern when they exist); Dexter and Big Cliff hold inside their power pools; Cougar 1 Apr–30 Sep refills to at least 1,571 ft for its temperature tower (WFOP delayed refill) and holds above it. Mainstem minimums follow USACE’s conservation-season designation (deficit / insufficient / adequate / abundant, from mid-May system storage; ' + srcA('SEIS App. A Table 2-12', WL) + '), computed here from the reservoirs.</li>' +
      '<li><b>Minimum release</b>: ' + srcA(M.SRC_TRIB, ML.trib) + ' (semi-monthly; two levels where the storage reservoir is above or below 90% of its rule curve; the Detroit/Big Cliff level applies to the Big Cliff release, Green Peter/Foster to the Foster release), and project operating minimums (1,350 cfs Lookout Point/Dexter; 50 cfs Green Peter dam discharge). Where none is published, the lowest release on record for the date.</li>' +
      '<li><b>Inflow</b>: NWRFC inflow forecast hour by hour (held past its end); else the last 24 h. Dexter, Big Cliff and Foster get the schedule of the reservoir above them (Lookout Point, Detroit, Green Peter) plus local inflow; water for the river is taken from that reservoir’s storage and passes through them. Hills Creek → Lookout Point is not chained (Lookout Point uses the NWRFC forecast).</li>' +
      '<li><b>Release</b>: ramp-limited steady release that brings the pool to the target by the end of the window (the Calculator’s planner, js/drawdown.js), not below the minimum.</li>' +
      '<li><b>Ramping</b>: the published limits below each dam — 2025 Willamette Fish Operations Plan tables (Big Cliff NS-3, Foster SS-3, Cougar MCK-2, Blue River MCK-3, Hills Creek MFW-2, Fall Creek MFW-3, Dexter MFW-4) and the WVS SEIS / 2008 BiOp down-ramping goal of 0.1 ft/hr at night and 0.2 ft/hr by day at the gage below the dam (0.1 ft/hr all day 1 Jan–31 Mar), at most 1 ft (Dexter 0.5 ft) or 50% of the flow per 24 h, below each project’s threshold flow; faster flood-season rates above it (NMFS 2024 BiOp RPA 2.2 keeps these). Gage-height limits are converted to cfs through the USGS stage–discharge rating of that gage. Lookout Point, Green Peter and Detroit peak into re-regulating reservoirs and have no limit of their own. The plan ramps at the night rate; where nothing is published (up-ramps at Cottage Grove, Dorena, Fern Ridge) the Ramp setting applies. Flood operations and emergencies may ramp faster.</li>' +
      '<li><b>Response time</b>: a release change reaches the river points hours to days later (estimated from river distance at about 3 mph: Jasper ~3 h from Dexter, Harrisburg ~14 h, Albany ~30 h, Salem ~40 h; Mehama ~5 h from Big Cliff, Jefferson ~14 h and Salem ~20 h from Big Cliff and Foster). Each point is projected from the release that is reaching it now, so changes already on their way are not corrected twice. The schedule plans over 7 days, ramps within each dam’s limits, and keeps yesterday’s planned release when today’s plan is within 100 cfs / 10% of it, so it does not chase effects that have not arrived yet; minimum flows and flood limits override immediately.</li>' +
      '<li><b>Basin</b>: Jasper, Goshen, Vida, Coburg, Harrisburg, Albany, Mehama, Jefferson and Salem projected as current flow + release changes above them once they arrive. Albany and Salem minimums: ' + srcA(M.SRC_MAIN, ML.main) + ' (Apr–Oct, by water-supply forecast; the 80–100% tier unless set otherwise) and ' + srcA(M.SRC_NAV, ML.nav) + ' (Nov–Mar). If short, releases are raised where storage is spare, each reservoir giving only its share of stored water to last until 1 Nov (pools may end below target); the Santiam joins below Albany, so it helps Salem only; above the NWS action flow, releases are cut where they can be.</li>' +
      '<li><b>Not modeled</b>: flood-control evacuation rules, travel time within reservoirs, hydropower, maintenance, Sep 1–Oct 15 spawning maximums, the BiOp’s 7-day averaging and every-two-weeks level selection. Planning aid — confirm with the USACE Reservoir Control Center.</li></ul></details>';
  }

  // ---- Live recompute ------------------------------------------------------------------------

  function liveControls() {
    var opt = function (v, lab, cur) { return '<option value="' + v + '"' + (String(cur) === String(v) ? ' selected' : '') + '>' + lab + '</option>'; };
    return '<div class="sch-ctl">' +
      '<label>Window <select data-cfg="hours">' + opt(72, '3 days', cfg.hours) + opt(168, '7 days', cfg.hours) + opt(336, '14 days', cfg.hours) + '</select></label>' +
      '<label>Target <select data-cfg="mode">' + opt('limit', 'Lower of rule curve and IRRM / injunction', cfg.mode) + opt('rule', 'Rule curve only', cfg.mode) + '</select></label>' +
      '<label>Water-supply forecast <select data-cfg="tier">' + opt('auto', 'From the season designation', cfg.tier) + opt('low', '< 80% of average', cfg.tier) + opt('mid', '80–100%', cfg.tier) + opt('high', '> 100%', cfg.tier) + '</select></label>' +
      '<label title="Operable: changes at 08:00 / 16:00 in gate steps, held at least 8 h, no reversal within 24 h, never above the highest recorded release. Unconstrained: the raw plan (research)">Plan <select data-cfg="operable">' + opt('on', 'Operable', cfg.operable || 'on') + opt('off', 'Unconstrained (research)', cfg.operable || 'on') + '</select></label>' +
      '<label>Ramping <select data-cfg="ramps">' + opt('rules', 'Published limits per dam', cfg.ramps) + opt('flat', 'One rate for all', cfg.ramps) + '</select></label>' +
      '<label title="The rate for all projects with “One rate for all”; otherwise only where no limit is published">Ramp <input type="number" min="10" step="10" data-cfg="ramp" value="' + cfg.ramp + '"> cfs/hr</label>' +
      '<button type="button" class="btn" data-sc2="live">Recompute now</button></div>';
  }
  function runLive() {
    if (!H.live || !H.live.snap) { st.live = { error: 'Live data still loading.' }; render(); return; }
    st.liveBusy = true; render();
    var fcP = H.inflowFc ? H.inflowFc.load().catch(function () { return null; }) : Promise.resolve(null);
    var cpP = typeof fetch === 'function' ? fetch('data/forecast/controlpoints.json', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }) : Promise.resolve(null);
    var mem = {};
    Promise.all([fcP, cpP]).then(function (fx) {
      var fc = fx[0];
      return H.scheduleInputs.gather(H, Object.assign({ now: Date.now(), snap: H.live.snap, fc: fc, cpFc: fx[1], cache: {
        get: function (k) { if (k in mem) return mem[k]; try { var j = JSON.parse(localStorage.getItem('wvhd:' + k) || 'null'); return j && j.day === today() ? j.v : undefined; } catch (e) { return undefined; } },
        set: function (k, v) { mem[k] = v; try { localStorage.setItem('wvhd:' + k, JSON.stringify({ day: today(), v: v })); } catch (e) { /* full */ } } } }, cfg));
    }).then(function (inp) { st.live = { s: E.build(inp), at: Date.now() }; }, function (e) { st.live = { error: e.message || 'failed' }; })
      .then(function () { st.liveBusy = false; render(); if (st.explored) { var d = st.el.querySelector('details.sc2-sec[open]'); if (d && d.scrollIntoView) d.scrollIntoView({ block: 'start' }); } });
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
      (bs.salem ? '<p class="sc2-river"><b>Salem minimum met</b>' + (wyInfo(null) ? ' (' + wySpan(wyInfo(null), 'water supply ') + ')' : '') + ': ' + fmt(bs.salem.actual * 100) + '% of days actually; ' + fmt(bs.salem.suggested * 100) + '% with the suggested releases. <b>Albany</b>: ' + fmt(bs.albany.actual * 100) + '% / ' + fmt(bs.albany.suggested * 100) + '%.</p>' : '') +
      (b.notes ? '<ul class="sc2-notes">' + b.notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>' : '');
  }

  // ---- Page -----------------------------------------------------------------------------------

  // ---- Twice-weekly issue (data/schedule/issue.json) ----
  // "Issued Mon Dec 14 · next Thu Dec 17 · revised Wed (GPR, FOS)", the reasons on hover.
  function wd(date) { return date ? fDay.format(new Date(date + 'T20:00:00Z')).replace(',', '') : ''; }
  function issueLine(doc) {
    var iss = st.iss, si = doc && doc.schedule && doc.schedule.issue, date = iss ? iss.date : si && si.date, next = iss ? iss.nextIssue : si && si.next, rv = iss ? iss.revised : si && si.revised;
    if (!date) return '';
    var why = rv && rv.why ? Object.keys(rv.why).map(function (k) { return k + ': ' + rv.why[k]; }).join('\n') : '';
    return '<span class="sc3-iss">Issued ' + esc(wd(date)) + (next ? ' · next ' + esc(wd(next)) : '') +
      (rv ? ' · <b class="sc3-rev" tabindex="0" title="' + esc('Revised ' + rv.day + (why ? ':\n' + why : '')) + '">revised ' + esc(rv.day) + (rv.codes && rv.codes.length ? ' (' + esc(rv.codes.join(', ')) + ')' : '') + '</b>' : '') + '</span>';
  }
  // The issue's release changes, one block per day of its cover; today marked, past days dimmed, "no changes" days kept.
  function changesHTML() {
    var iss = st.iss;
    if (!iss || !iss.cover || !iss.changesByDay) return '';
    var td = today(), rv = iss.revised, revCodes = rv && rv.codes || [], h = '', past = [], pastN = 0;
    for (var t = iss.cover.from; t < iss.cover.to; t += 24 * HOUR) {
      var key = fDate.format(new Date(t + 12 * HOUR)), list = iss.changesByDay[key] || [], cls = key === td ? ' today' : key < td ? ' past' : '';
      if (key < td) { past.push(wd(key).slice(0, 3)); pastN += list.length; }
      h += '<div class="sc3-day' + cls + '"><div class="sc3-dh">' + esc(day(t + 12 * HOUR)) + (key === td ? ' <span class="hint">today</span>' : '') + '</div>' +
        (list.length ? '<ul>' + list.map(function (c) {
          var r = revCodes.indexOf(c.code) >= 0 && rv && key >= rv.date;
          return '<li class="mono' + (r ? ' rev' : '') + '"' + (r ? ' title="Revised ' + esc(rv.day) + '"' : '') + '><b>' + esc(c.code) + '</b> ' + hm(c.from) + '–' + hm(c.to) + ' · ' + fmt(c.q0) + ' → ' + fmt(c.q1) + ' cfs</li>';
        }).join('') + '</ul>' : '<p class="hint">no changes</p>') + '</div>';
    }
    // Phone: the past days fold into one line ("Mon–Tue: 5 changes ▸") that opens them.
    var pl = past.length ? '<button type="button" class="sc3-pastl" data-sc3-past aria-expanded="' + !!st.showPast + '">' + esc(past[0] + (past.length > 1 ? '–' + past[past.length - 1] : '')) + ': ' + pastN + ' change' + (pastN === 1 ? '' : 's') + ' ' + (st.showPast ? '▾' : '▸') + '</button>' : '';
    return '<div class="sc3-days' + (st.showPast ? ' show-past' : '') + '" aria-label="Release changes by day">' + pl + h + '</div>';
  }

  function render() {
    if (!st.el) return;
    var body = st.el.querySelector('.view-body'), h = '';
    var doc = st.issued;
    if (st.issuedErr && !doc) h += '<p class="na">No issued schedule yet (' + esc(st.issuedErr) + '). The daily job publishes one at 00:00 Pacific; meanwhile open “Options · recompute from live data”.</p>';
    else if (!doc) h += '<p class="na loading">Loading today’s schedule…</p>';
    else {
      var s = doc.schedule, isToday = doc.date === today();
      var il = issueLine(doc);
      h += '<div class="sc3-head"><h3>Suggested releases · ' + esc(day(s.t0)) + '</h3>' + (il || '<span class="hint">issued ' + esc(hm(Date.parse(doc.issuedAt))) + '</span>') + (isToday ? '' : '<span class="hint"> — not today’s</span>') +
        '<span class="sc3-sep">·</span>' + checkLine(doc) + scoreLine() + (wyInfo(s) ? '<span class="sc3-sep">·</span>' + wySpan(wyInfo(s), 'Water supply ' + wyInfo(s).year + ': ') : '') + '</div>';
      h += changesHTML() + summaryHTML(s, doc, 'i');
    }
    h += '<p class="sc3-aid"><b>Planning aid</b>, not an operating schedule: from the targets, published minimum flows, the forecast and the river downstream. Verify with the USACE Reservoir Control Center. Click a row for its hourly steps and reasons.</p>';
    h += '<details class="sc2-sec"' + (st.live || st.liveBusy ? ' open' : '') + '><summary>Options · recompute from live data</summary>' + liveControls() +
      (st.liveBusy ? '<p class="na loading">Gathering ratings, rule curves, targets, forecasts, river flows and 10 years of history…</p>' : st.live ? (st.live.error ? '<p class="na">' + esc(st.live.error) + '</p>' : '<p class="hint">Computed ' + esc(stamp(st.live.at)) + ' from ' + esc(stamp(st.live.s.t0)) + '.' + (settingsTag(st.live.s.basin && st.live.s.basin.settings) ? ' Not the issued schedule.' : '') + '</p>' + summaryHTML(st.live.s, null, 'l')) : '') + '</details>';
    h += methodsHTML();
    h += '<details class="sc2-sec"><summary>Backtest: last year, day by day</summary>' + backtestHTML() + '</details>';
    body.innerHTML = h;
  }

  function load() {
    H.http.fetchJson('data/schedule/latest.json?t=' + Math.floor(Date.now() / 300000), { cache: 'no-store' }, 15000, 1)
      .then(function (j) { st.issued = j; st.issuedErr = null; }, function (e) { st.issuedErr = /404/.test(e.message) ? 'not published yet' : e.message; })
      .then(render);
    H.http.fetchJson('data/schedule/issue.json?t=' + Math.floor(Date.now() / 300000), { cache: 'no-store' }, 15000, 1)
      .then(function (j) { st.iss = j; }, function () { st.iss = null; }).then(render);
    if (H.scheduleScores) H.scheduleScores.load().then(function (j) { st.scores = j; }, function () { st.scores = null; }).then(render);
    H.http.fetchJson('data/schedule/backtest.json?t=' + Math.floor(Date.now() / 3600000), {}, 15000, 1)
      .then(function (j) { st.back = j; }, function () { st.back = null; }).then(render);
  }

  function toggleRow(row) {
    var id = row.getAttribute('data-sc3-row'), d = st.el.querySelector('[data-sc3-detail="' + id + '"]');
    if (!d) return;
    d.hidden = !d.hidden;
    st.open[id] = !d.hidden;
    row.setAttribute('aria-expanded', String(!d.hidden));
    row.classList.toggle('open', !d.hidden);
  }

  function bind() {
    st.el.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('[data-sc3-past]')) { st.showPast = !st.showPast; render(); return; }
      var row = e.target.closest && e.target.closest('[data-sc3-row]');
      if (row) { toggleRow(row); return; }
      var b = e.target.closest && e.target.closest('[data-sc2]');
      if (!b) return;
      if (b.getAttribute('data-sc2') === 'live' || b.getAttribute('data-sc2') === 'explore') { st.explored = b.getAttribute('data-sc2') === 'explore'; runLive(); }
    });
    st.el.addEventListener('keydown', function (e) {
      var row = e.target.closest && e.target.closest('[data-sc3-row]');
      if (row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleRow(row); }
    });
    st.el.addEventListener('change', function (e) {
      var k = e.target.getAttribute && e.target.getAttribute('data-cfg');
      if (!k) return;
      cfg[k] = k === 'hours' || k === 'ramp' ? +e.target.value : e.target.value;
      saveCfg();
    });
    document.addEventListener('hydro:route', function (e) { if (e.detail && e.detail.route === 'schedule') load(); });
    document.addEventListener('hydro:data', function () { if (st.el && st.issued && !st.el.closest('[hidden]')) render(); });   // lights follow the board
  }

  H.views.schedule = { title: 'Automatic Schedule', render: function (el) { st.el = el; bind(); render(); load(); }, _statusOf: statusOf, _shortWhy: shortWhy, _riverCell: riverCell, _setScores: function (j) { st.scores = j; }, _gradeCell: gradeCell, _scoreLine: scoreLine, _strip: stripHTML };
})(typeof self !== 'undefined' ? self : this);

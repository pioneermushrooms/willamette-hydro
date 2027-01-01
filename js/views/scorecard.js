/*
 * Scorecard (#/scorecard): how each project did in one year — pool in its band, May 15 refill, minimum flow met,
 * ramp-limit breaches, temperature rule met, peak release — with Salem / Albany and the water-supply class.
 * Data: data/scorecards/index.json (per year summary: sparklines, ranks) and data/scorecards/<year>.json (detail).
 * Each value is shaded only against the project's own years: amber when among its worst third. Tooltips: n, the
 * rank among the years and the worst event.
 * Browser: window.HYDRO.views.scorecard (pure helpers exposed with a leading underscore for check.js).
 */
(function (root) {
  'use strict';
  var H = root.HYDRO;
  H.views = H.views || {};
  var GROUPS = [['Middle Fork', ['HCR', 'LOP', 'DEX', 'FAL']], ['Coast Fork', ['COT', 'DOR']], ['McKenzie', ['CGR', 'BLU']], ['Long Tom', ['FRN']],
    ['N Santiam', ['DET', 'BCL']], ['S Santiam', ['GPR', 'FOS']]];
  // Columns: key in index.json (sparkline, rank) or only in the year file; better: 'hi' | 'lo' | null (information only).
  // Columns. ach: graded against the upper bound that year (what was physically possible; actual ≤ bound); else absolute,
  // ranked among its own years.
  var COLS = [
    { k: 'pool', lab: 'Pool in band', unit: '%', better: 'hi', ach: true, tip: 'Days in band around the target: actual / reachable' },
    { k: 'refill', lab: 'Refill May 15', unit: '', better: 'lo', ach: true, tip: 'May 15 pool and its share of the possible refill (minimum releases only from Feb 1)' },
    { k: 'min', lab: 'Minimum met', unit: '%', better: 'hi', ach: true, tip: 'Days the minimum release was met: actual / possible' },
    { k: 'ramps', lab: 'Ramp breaches', unit: '', better: 'lo', tip: 'Hours the release changed faster than the ramp limit' },
    { k: 'temp', lab: 'Temp rule met', unit: '%', better: 'hi', tip: 'In-season days meeting the temperature rule' },
    { k: 'peak', lab: 'Peak release', unit: 'cfs', better: null, tip: 'Highest daily mean release' }
  ];
  var SHORT = 0.75;   // amber when actual is below 75 % of the bound (benchmark score < 0.75)
  var SCORE_KEY = { pool: 'pool', refill: 'refill', min: 'minimum', ramps: 'ramps', temp: 'temp' };
  var st = { el: null, idx: null, year: null, doc: {}, err: null };
  var DRY = { deficit: 1, insufficient: 1 };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n, d) { return n == null || !isFinite(n) ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }
  function md(date) { var m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(date || ''); return m ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m[2] - 1] + ' ' + +m[3] : ''; }
  function name(code) { var p = H.projects.filter(function (x) { return x.code === code; })[0]; return p ? p.name : code; }

  // One metric's value for a project in a year file (refill / peak) or the index summary (the rest).
  function valueOf(k, code, year) {
    if (k === 'refill' || k === 'peak') {
      var p = st.doc[year] && st.doc[year].projects && st.doc[year].projects[code];
      if (!p) return null;
      return k === 'refill' ? (p.refill ? p.refill.belowRule : null) : (p.peaks && p.peaks.releaseDay ? p.peaks.releaseDay.cfs : null);
    }
    var s = st.idx && st.idx.summary[year] && st.idx.summary[year].projects[code];
    return s ? s[k] : null;
  }
  // Rank of `year` among the project's years (1 = best) and whether it is in the worst third. -> { rank, n, worst } | null.
  function rankOf(vals, v, better) {
    if (v == null || !better) return null;
    var xs = vals.filter(function (x) { return x != null; });
    if (xs.length < 3) return null;
    var r = 1 + xs.filter(function (x) { return better === 'hi' ? x > v : x < v; }).length;
    return { rank: r, n: xs.length, worst: r > Math.ceil(xs.length * 2 / 3) };
  }
  // Sparkline of the median across projects per year (index metrics), the chosen year marked.
  function spark(k) {
    if (!st.idx) return '';
    var ys = st.idx.years, v = ys.map(function (y) {
      var a = Object.keys(st.idx.summary[y].projects).map(function (c) { return st.idx.summary[y].projects[c][k]; }).filter(function (x) { return x != null; }).sort(function (a, b) { return a - b; });
      return a.length ? a[Math.floor(a.length / 2)] : null;
    });
    var ok = v.filter(function (x) { return x != null; });
    if (ok.length < 2) return '';
    var lo = Math.min.apply(null, ok), hi = Math.max.apply(null, ok), W = 64, Hh = 14, x = function (i) { return 1 + i * (W - 2) / (ys.length - 1); }, y = function (z) { return Hh - 2 - (hi === lo ? 0.5 : (z - lo) / (hi - lo)) * (Hh - 4); };
    var d = '', pen = false;
    v.forEach(function (z, i) { if (z == null) { pen = false; return; } d += (pen ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(z).toFixed(1); pen = true; });
    var i0 = ys.indexOf(st.year), m = i0 >= 0 && v[i0] != null ? '<circle cx="' + x(i0).toFixed(1) + '" cy="' + y(v[i0]).toFixed(1) + '" r="2"/>' : '';
    return '<svg class="sc-spark" width="' + W + '" height="' + Hh + '" viewBox="0 0 ' + W + ' ' + Hh + '" aria-hidden="true"><path d="' + d + '"/>' + m + '</svg>';
  }
  // Sparkline of the basin composite per year, the chosen year marked.
  function sparkBasin() {
    if (!st.idx) return '';
    var ys = st.idx.years, v = ys.map(function (y) { return st.idx.summary[y] ? st.idx.summary[y].composite : null; }), ok = v.filter(function (x) { return x != null; });
    if (ok.length < 2) return '';
    var lo = Math.min.apply(null, ok), hi = Math.max.apply(null, ok), W = 64, Hh = 14, x = function (i) { return 1 + i * (W - 2) / (ys.length - 1); }, y = function (z) { return Hh - 2 - (hi === lo ? 0.5 : (z - lo) / (hi - lo)) * (Hh - 4); };
    var d = '', pen = false;
    v.forEach(function (z, i) { if (z == null) { pen = false; return; } d += (pen ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(z).toFixed(1); pen = true; });
    var i0 = ys.indexOf(st.year), m = i0 >= 0 && v[i0] != null ? '<circle cx="' + x(i0).toFixed(1) + '" cy="' + y(v[i0]).toFixed(1) + '" r="2"/>' : '';
    return '<svg class="sc-spark" width="' + W + '" height="' + Hh + '" viewBox="0 0 ' + W + ' ' + Hh + '" aria-hidden="true"><title>Basin score ' + ys[0] + '–' + ys[ys.length - 1] + '</title><path d="' + d + '"/>' + m + '</svg>';
  }
  function signed(n) { return n == null ? '' : (n > 0 ? '+' : n < 0 ? '−' : '±') + Math.abs(n); }
  // Composite 0–100 and how it compares with the years of the same water-supply class. -> cell html.
  // What the ± beside each score is measured against, named once in the column header.
  function scoreVs(sup) {
    if (!sup) return '';
    return sup.classMean != null ? '± vs ' + esc(sup.class) + '-yr avg' : '± vs expected';
  }
  // A score from the index summary: the basin's (code null) or a project's.
  function compOf(y, code) {
    var sy = st.idx && st.idx.summary[y];
    return !sy ? null : code ? (sy.projects && sy.projects[code] ? sy.projects[code].composite : null) : sy.composite;
  }
  // Composite 0–100 next to the average of the other years with the same water supply (or, when it is the only such
  // year, the score expected from May 15 storage). Tooltip: the class years and their scores.
  function scoreCell(bm, sup, code) {
    if (!bm || bm.composite == null) return '<td class="num na">—</td>';
    var byClass = sup && sup.classMean != null, d = sup ? (byClass ? sup.vsClass : sup.vsExpected) : null;
    var bad = d != null && d <= -5, good = d != null && d >= 5;
    var sub = d == null ? '' : signed(d);   // the comparison is named once, in the column header
    var tip = !sup ? '' : (byClass ? signed(d) + ' vs the average of the other ' + sup.class + ' years · rank ' + sup.rank + '\n' : 'Only ' + sup.class + ' year: expected from May 15 storage ' + sup.expected + ' (' + signed(d) + ')\n') +
      sup.class.charAt(0).toUpperCase() + sup.class.slice(1) + ' years: ' + (sup.classYears || []).map(function (y) { var v = y === st.year ? bm.composite : compOf(y, code); return y + ' ' + (v == null ? '—' : v); }).join(' · ');
    return '<td class="num mono sc-score' + (bad ? ' sc-bad' : good ? ' sc-good' : '') + '" title="' + esc(tip) + '"><b>' + bm.composite + '</b>' + (sub ? ' <span class="sc-delta">' + sub + '</span>' : '') + '</td>';
  }
  // Salem / Albany: minimum met, actual / possible (amber 5 points or more short).
  function mainsCell(lab, m) {
    var v = m ? m.actual : null, ach = m ? m.bound : null, bad = v != null && ach ? v / ach < SHORT || ach - v >= 5 : false;
    return '<span class="' + (bad ? 'sc-bad' : '') + '" title="' + lab + ' minimum met: actual / possible' + (m && m.modelPlan != null ? ' · model plan ' + fmt(m.modelPlan, 1) : '') + '">' + lab + ' ' + fmt(v, 1) + ' <span class="sc-ach">/ ' + fmt(ach, 1) + '</span></span>';
  }
  // Tooltip detail from the year file.
  function detail(k, code) {
    var p = st.doc[st.year] && st.doc[st.year].projects && st.doc[st.year].projects[code];
    if (!p) return '';
    if (k === 'pool' && p.pool) return 'Median ' + fmt(p.pool.medianOff, 1) + ' ft off · worst ' + fmt(p.pool.maxOff && p.pool.maxOff.ft, 1) + ' ft (' + md(p.pool.maxOff && p.pool.maxOff.date) + ') · n ' + p.pool.n;
    if (k === 'refill' && p.refill) return 'May 15 pool ' + fmt(p.refill.pool, 1) + ' ft · rule ' + fmt(p.refill.rule, 1) + ' · target ' + fmt(p.refill.target, 1) + ' ft';
    if (k === 'min' && p.minimum) return (p.minimum.worst ? 'Worst ' + fmt(p.minimum.worst.short) + ' cfs short (' + md(p.minimum.worst.date) + ')' : 'Always met') + ' · n ' + p.minimum.n;
    if (k === 'ramps' && p.ramps && !p.ramps.unrestricted) return p.ramps.up + ' up, ' + p.ramps.down + ' down on ' + p.ramps.days + ' days' + (p.ramps.worst ? ' · worst ' + fmt(p.ramps.worst.ratio, 1) + '× the limit (' + md(p.ramps.worst.date) + ')' : '');
    if (k === 'temp' && p.temp) return 'Close ' + fmt(p.temp.close, 0) + ' % · miss ' + fmt(p.temp.miss, 0) + ' % · n ' + p.temp.n;
    if (k === 'peak' && p.peaks && p.peaks.releaseDay) return md(p.peaks.releaseDay.date) + (p.peaks.releaseHour ? ' · hourly ' + fmt(p.peaks.releaseHour.cfs) + ' cfs' : '');
    return '';
  }
  // Actual vs the upper bound for one metric (plan: the schedule engine's replay, for the tooltip). -> {…} | null
  function achOf(k, code) {
    var p = st.doc[st.year] && st.doc[st.year].projects && st.doc[st.year].projects[code], bm = p && p.benchmark;
    if (!bm) return null;
    var sc = bm.scores ? bm.scores[SCORE_KEY[k]] : null;
    if (k === 'pool' && bm.pool) return { v: bm.pool.actual, a: bm.pool.bound, plan: bm.pool.modelPlan, score: sc, out: bm.reach ? bm.reach.daysOutOfReach : 0 };
    if (k === 'min' && bm.minimum) return { v: bm.minimum.actual, a: bm.minimum.bound, plan: bm.minimum.modelPlan, score: sc };
    if (k === 'refill' && bm.refill && bm.refill.actual != null && bm.refill.bound != null) return { v: bm.refill.actual, a: bm.refill.bound, plan: bm.refill.modelPlan, score: sc, target: bm.refill.target, feb1: bm.refill.feb1 };
    return null;
  }
  // Amber: a % metric under 75 % of its bound and ≥ 5 points short; refill with a score under 0.75.
  function isShort(k, x) {
    if (!x) return false;
    if (k === 'refill') return x.score != null && x.score < SHORT;
    return x.v != null && x.a != null && x.a > 0 && x.v / x.a < SHORT && x.a - x.v >= 5;
  }
  function cell(c, code) {
    var p = st.doc[st.year] && st.doc[st.year].projects && st.doc[st.year].projects[code];
    if (c.k === 'ramps' && p && p.ramps && p.ramps.unrestricted) return '<td class="num na" title="Re-regulated below: no limit of its own">no limit</td>';
    var x = c.ach ? achOf(c.k, code) : null, short = isShort(c.k, x);
    if (x && c.k === 'refill') {
      var t1 = ['Feb 1 ' + fmt(x.feb1, 1) + ' → May 15 ' + fmt(x.v, 1) + ' ft', 'Possible ' + fmt(x.a, 1) + ' ft (minimum releases only) · target ' + fmt(x.target, 1) + ' ft', x.plan != null ? 'Model plan ' + fmt(x.plan, 1) + ' ft' : ''].filter(Boolean).join('\n');
      return '<td class="num mono' + (short ? ' sc-bad' : '') + '" title="' + esc(t1) + '">' + fmt(x.v, 1) + ' <span class="sc-ach">ft</span>' + (x.score != null ? ' · ' + Math.round(x.score * 100) + ' %' : '') + '<small>possible ' + fmt(x.a, 1) + ' · target ' + fmt(x.target, 0) + '</small></td>';
    }
    if (x && x.v != null) {
      var t2 = [detail(c.k, code), (c.k === 'pool' ? 'Reachable ' : 'Possible ') + fmt(x.a, 1) + ' %' + (x.plan != null ? ' · model plan ' + fmt(x.plan, 1) + ' %' : '')].filter(Boolean).join('\n');
      return '<td class="num mono' + (short ? ' sc-bad' : '') + '" title="' + esc(t2) + '">' + fmt(x.v, 1) + ' <span class="sc-ach">/ ' + fmt(x.a, 1) + '</span>' +
        (x.out ? '<small class="sc-out" title="Target above the highest pool reachable releasing only minimums">out of reach ' + x.out + ' d</small>' : '') + '</td>';
    }
    var v = valueOf(c.k, code, st.year);
    if (v == null) return '<td class="num na">—</td>';
    var all = (st.idx ? st.idx.years : []).map(function (y) { return valueOf(c.k, code, y); }), r = c.ach ? null : rankOf(all, v, c.better);
    var tip = [detail(c.k, code), r ? 'Rank ' + r.rank + ' of ' + r.n + ' years' : ''].filter(Boolean).join('\n');
    return '<td class="num mono' + (r && r.worst ? ' sc-bad' : '') + '" title="' + esc(tip) + '">' + fmt(v, c.unit === '%' || c.unit === 'ft' ? 1 : 0) + '</td>';
  }

  // Notes the page adds ahead of the year file's: how the bounds read, and whether meeting the minimum was always possible.
  function pageNotes(doc) {
    if (!doc || !doc.projects) return [];
    var out = ['Each metric is graded against an upper bound: what was physically possible that year with the inflow that came (actual ≤ bound). The bounds are generous, so scores sit lower than a plain pass rate would.'];
    var mins = [];
    Object.keys(doc.projects).forEach(function (c) { var m = doc.projects[c].benchmark && doc.projects[c].benchmark.minimum; if (m && m.bound != null) mins.push(m.bound); });
    var bb = doc.basin && doc.basin.benchmark;
    if (bb && bb.salem) mins.push(bb.salem.bound);
    if (bb && bb.albany) mins.push(bb.albany.bound);
    if (mins.length && mins.every(function (b) { return b >= 100; })) out.push('Minimum flows: 100 % possible at every project and at Salem / Albany this year, so every miss was an operating choice.');
    return out;
  }

  function render() {
    if (!st.el) return;
    var body = st.el.querySelector('.view-body');
    if (!st.idx) { body.innerHTML = st.err ? '<p class="na">Scorecards unavailable (' + esc(st.err) + ').</p>' : '<p class="na loading">Loading scorecards…</p>'; return; }
    var ys = st.idx.years, s = st.idx.summary[st.year] || {}, doc = st.doc[st.year], bb = doc && doc.basin, bbm = bb && bb.benchmark;
    var h = '<div class="sc-years" role="group" aria-label="Year">' + ys.map(function (y) {
      var d = st.idx.summary[y] && st.idx.summary[y].designation;
      return '<button type="button" class="chip small' + (d && DRY[d] ? ' sc-dry' : '') + '" data-sc-year="' + y + '" aria-pressed="' + (y === st.year) + '" title="' + esc((d || 'no designation') + ' water year') + '">' + y + '</button>';
    }).join('') + '</div>';
    h += '<p class="sc-cap">' + st.year + (doc && doc.period ? ' · ' + esc(doc.period) : '') + (s.days ? ' · ' + s.days + ' days' : '') +
      (s.designation ? ' · water supply <b class="' + (DRY[s.designation] ? 'sc-bad' : '') + '">' + esc(s.designation) + '</b>' : '') +
      ' · <span class="hint">actual / reachable; amber: well under what was possible (ramps, temp: worst third of own years)</span></p>';
    h += '<div class="sc-scroll"><table class="sc-table"><thead><tr><th>Project</th><th class="num" title="0–100: each metric as a share of what was possible, weighted. ± vs the average of the other years with the same water supply (or, for the only such year, the score expected from May 15 storage)">Score <span class="hint">' + scoreVs(bb && bb.supply) + '</span><br>' + sparkBasin() + '</th>' + COLS.map(function (c) {
      return '<th class="num" title="' + esc(c.tip + (c.better ? (c.better === 'hi' ? ' (higher is better)' : ' (lower is better)') : '')) + '">' + c.lab + (c.unit ? ' <span class="hint">' + c.unit + '</span>' : '') +
        (c.ach ? '<br><span class="hint">' + (c.k === 'refill' ? 'pool · % of possible' : c.k === 'pool' ? 'actual / reachable' : 'actual / possible') + '</span>' : c.k === 'peak' ? '' : '<br>' + spark(c.k)) + '</th>';
    }).join('') + '</tr></thead><tbody>';
    if (bbm) h += '<tr class="sc-basinrow"><th><b>Basin</b> <span class="sc-nm">all projects</span></th>' + scoreCell(bbm, bb.supply, null) +
      '<td class="num mono" title="' + esc('Mean share of days in band across the storage projects: actual / reachable. All in band at once: ' + fmt(bbm.allInBandActual, 1) + ' % of days (reachable ' + fmt(bbm.allReachable, 1) + ' %)') + '">' + fmt(bbm.meanInBandActual, 1) + ' <span class="sc-ach">/ ' + fmt(bbm.meanReachable, 1) + '</span></td><td></td>' +
      '<td class="num mono sc-mains" colspan="2">' + mainsCell('Salem', bbm.salem) + mainsCell('Albany', bbm.albany) + '</td><td colspan="2"></td></tr>';
    GROUPS.forEach(function (g) {
      h += '<tr class="sc-grp"><th colspan="' + (COLS.length + 2) + '">' + g[0] + '</th></tr>';
      g[1].forEach(function (code) { var pp = doc && doc.projects && doc.projects[code]; h += '<tr><th><b>' + code + '</b> <span class="sc-nm">' + esc(name(code)) + '</span></th>' + scoreCell(pp && pp.benchmark, pp && pp.supply, code) + COLS.map(function (c) { return cell(c, code); }).join('') + '</tr>'; });
    });
    h += '</tbody></table></div>';
    var b = doc && doc.basin;
    h += '<p class="sc-basin">' + (bbm ? '' : '<b>Mainstem minimum met:</b> Salem ' + fmt(s.salem, 1) + ' % · Albany ' + fmt(s.albany, 1) + ' % · ') +
      (b && b.salem7 ? 'Salem 7-day minimum met ' + fmt(b.salem7.met, 1) + ' %' : '') + (b && b.storage15May && b.storage15May.af ? ' · storage May 15 ' + fmt(b.storage15May.af / 1000) + ' k ac-ft' : '') + '</p>';
    h += '<p class="hint sc-cav">Years before 2024 are graded against the 2024 BiOp minimums and today’s temperature rules; ramps against the WFOP 2025 tables.' + (st.year === ys[ys.length - 1] ? ' ' + st.year + ' is to date.' : '') + '</p>';
    var notes = pageNotes(doc).concat(doc && doc.notes ? doc.notes : []);
    if (notes.length) h += '<details class="sc-notes"><summary>How it is graded (' + notes.length + ' notes)</summary><ul>' + notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul></details>';
    body.innerHTML = h;
  }

  // The year to open on: the latest complete one (its summary covers every day through 31 Dec), else the year before
  // the last (the last is then the partial current one). -> year | undefined
  function defaultYear(j) {
    var ys = (j && j.years) || [], sm = (j && j.summary) || {};
    for (var i = ys.length - 1; i >= 0; i--) {
      var y = ys[i], n = Date.UTC(y + 1, 0, 1) / 864e5 - Date.UTC(y, 0, 1) / 864e5;
      if (sm[y] && sm[y].days >= n) return y;
    }
    return ys.length > 1 ? ys[ys.length - 2] : ys[0];
  }
  function getJSON(f) { return H.http.fetchJson('data/scorecards/' + f + '?t=' + Math.floor(Date.now() / 3600000), {}, 15000, 1); }
  // The year file, then the others in the background (refill / peak ranks need every year).
  function loadYear(y) {
    if (st.doc[y]) return Promise.resolve(st.doc[y]);
    return getJSON(y + '.json').then(function (d) { st.doc[y] = d; return d; }, function () { st.doc[y] = null; return null; });
  }
  function load() {
    getJSON('index.json').then(function (j) {
      st.idx = j; st.year = st.year && j.years.indexOf(st.year) >= 0 ? st.year : defaultYear(j);
      render();
      loadYear(st.year).then(render).then(function () { return Promise.all(j.years.map(loadYear)); }).then(render);
    }, function (e) { st.err = e.message; render(); });
  }

  H.views.scorecard = {
    title: 'Scorecard',
    render: function (el) {
      st.el = el;
      el.addEventListener('click', function (e) { var b = e.target.closest && e.target.closest('[data-sc-year]'); if (b) { st.year = +b.getAttribute('data-sc-year'); render(); loadYear(st.year).then(render); } });
      render(); load();
    },
    _st: st, _defaultYear: defaultYear, _rankOf: rankOf, _valueOf: valueOf, _COLS: COLS, _GROUPS: GROUPS
  };
})(typeof self !== 'undefined' ? self : this);

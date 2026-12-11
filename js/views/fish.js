/*
 * Fish (#/fish): adult fish counts that matter for the Willamette projects.
 *  - Willamette Falls (DART, from ODFW video counts): this year vs the previous 10 years, per species — to date,
 *    % of average, monthly bars against the 10-year range; a selected species gets the cumulative-to-date chart and the
 *    annual counts since 1971 (ODFW annual sheet, then DART).
 *  - Dam traps: Foster (ODFW monthly sheets) to the latest month vs earlier years to the same month; Minto year-to-date.
 * Data: data/fish/wff-summary.json, wff-<year>.json, wf-annual.json, foster-<year>.json, minto.json (scripts by the data
 * session, refreshed by fish.yml).
 * Browser: window.HYDRO.views.fish (pure helpers exposed with a leading underscore for check.js).
 */
(function (root) {
  'use strict';
  var H = root.HYDRO = root.HYDRO || {};
  H.views = H.views || {};
  var DIR = 'data/fish/', MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var ORDER = ['springChinook', 'fallChinook', 'coho', 'steelhead'];   // jacks fold under their adult row (key + 'Jack')
  var FOSTER = ['springChinook', 'summerSteelhead', 'winterSteelhead'], FOSTER_SUB = { springChinook: [['springChinookJack', 'jacks'], ['springChinookMiniJack', 'mini-jacks']] };
  var st = { el: null, sum: null, sel: 'springChinook', daily: {}, annual: null, foster: {}, minto: null, err: null };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n) { return n == null || !isFinite(n) ? '—' : Math.round(n).toLocaleString('en-US'); }
  function md(date) { var m = /^(\d{4})-(\d\d)(?:-(\d\d))?$/.exec(date || ''); return m ? MON[+m[2] - 1] + (m[3] ? ' ' + +m[3] : ' ' + m[1]) : ''; }
  function getJSON(url) { return fetch(url, { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(url + ' ' + r.status); return r.json(); }); }
  function pctClass(p) { return p == null ? '' : p >= 110 ? 'fi-hi' : p < 75 ? 'fi-lo' : ''; }

  // Running total by day of year; a missing day (null) adds nothing, a correction (negative) is kept.
  function cumulative(arr) { var s = 0, out = []; (arr || []).forEach(function (v) { if (v != null && isFinite(v)) s += v; out.push(s); }); return out; }
  // Per day of year: mean, min and max of the cumulative counts across years (each year's last value carried to day 366).
  function cumBand(list) {
    var n = 366, avg = [], lo = [], hi = [];
    var cums = list.map(function (a) { var c = cumulative(a); while (c.length < n) c.push(c.length ? c[c.length - 1] : 0); return c; });
    for (var i = 0; i < n; i++) {
      var vs = cums.map(function (c) { return c[i]; });
      avg.push(vs.reduce(function (a, b) { return a + b; }, 0) / (vs.length || 1)); lo.push(Math.min.apply(null, vs)); hi.push(Math.max.apply(null, vs));
    }
    return { avg: avg, lo: lo, hi: hi };
  }
  // Annual Falls count for a species: ODFW annual sheet (1971–), then DART annual totals for later years.
  function annualSeries(key, odfw, dart) {
    var out = {}, map = { steelhead: ['winterSteelhead', 'summerSteelhead'] };
    Object.keys((odfw && odfw.years) || {}).forEach(function (y) {
      var r = odfw.years[y], ks = map[key] || [key], v = 0, any = false;
      ks.forEach(function (k) { if (r[k] != null) { v += r[k]; any = true; } });
      if (any) out[y] = v;
    });
    Object.keys(dart || {}).forEach(function (y) { if (out[y] == null && dart[y][key] != null) out[y] = dart[y][key]; });
    return Object.keys(out).sort().map(function (y) { return { y: +y, v: out[y] }; });
  }
  // Foster: a year's counts from Jan 1 to the end of month m (from the daily trap-processing rows).
  function fosterTo(doc, m) {
    var t = {};
    (doc.daily || []).forEach(function (r) { if (+r.date.slice(5, 7) <= m) Object.keys(r).forEach(function (k) { if (k !== 'date') t[k] = (t[k] || 0) + r[k]; }); });
    return t;
  }
  // Earlier years usable for a to-month comparison: sheets through at least month m with none missing up to m.
  function fosterComplete(doc, m) {
    var th = /^(\d{4})-(\d\d)$/.exec(doc.through || ''), miss = (doc.missingMonths || []).filter(function (x) { return x <= m; });
    return !!th && (+th[2] >= m) && !miss.length;
  }

  // ---- Willamette Falls table ----
  function monthBars(s, asOfMonth) {
    var W = 300, Hh = 30, bw = 19, gap = 6, top = 0;
    for (var i = 0; i < 12; i++) top = Math.max(top, s.max10[i] || 0, s.months[i] || 0);
    if (!top) top = 1;
    var y = function (v) { return Hh - 1 - (v / top) * (Hh - 3); }, h = '';
    for (var m = 0; m < 12; m++) {
      var x = m * (bw + gap) + 2, v = s.months[m];
      if (s.max10[m] > 0) h += '<rect class="fi-rng" x="' + x + '" y="' + y(s.max10[m]).toFixed(1) + '" width="' + bw + '" height="' + Math.max(1, y(s.min10[m]) - y(s.max10[m])).toFixed(1) + '"/>';
      if (v != null && v > 0) h += '<rect class="fi-bar' + (m === asOfMonth ? ' fi-part' : '') + '" x="' + (x + 2) + '" y="' + y(v).toFixed(1) + '" width="' + (bw - 4) + '" height="' + Math.max(1, Hh - 1 - y(v)).toFixed(1) + '"/>';
      if (s.avg10[m] > 0) h += '<line class="fi-avg" x1="' + x + '" x2="' + (x + bw) + '" y1="' + y(s.avg10[m]).toFixed(1) + '" y2="' + y(s.avg10[m]).toFixed(1) + '"/>';
      h += '<title>' + MON[m] + ': ' + fmt(v) + ' · 10-yr avg ' + fmt(s.avg10[m]) + ' (' + fmt(s.min10[m]) + '–' + fmt(s.max10[m]) + ')</title>';
    }
    var lab = MON.map(function (n, k) { return '<text x="' + (k * (bw + gap) + 2 + bw / 2) + '" y="' + (Hh + 9) + '">' + n[0] + '</text>'; }).join('');
    return '<svg class="fi-mon" viewBox="0 0 ' + W + ' ' + (Hh + 11) + '" aria-hidden="true">' + h + lab + '</svg>';
  }
  function fallsTable() {
    var S = st.sum, am = +S.asOf.slice(5, 7) - 1;
    var rows = ORDER.filter(function (k) { return S.species[k]; }).map(function (k) {
      var s = S.species[k], j = S.species[k + 'Jack'], on = k === st.sel;
      var sub = function (v, cls) { return j ? '<small class="fi-jk' + (cls ? ' ' + cls : '') + '">' + v + '</small>' : ''; };
      var tip = j ? ' title="Jacks: ' + fmt(j.toDate) + ' to date · 10-yr avg ' + fmt(j.avg10ToDate) + (j.pctOfAvg == null ? '' : ' · ' + j.pctOfAvg + ' % of avg') + '"' : '';
      return '<tr class="fi-row' + (on ? ' on' : '') + '" data-fi-sp="' + k + '" tabindex="0" aria-selected="' + on + '"' + tip + '>' +
        '<th scope="row">' + esc(s.label.replace(/ \(adults\)$/, '')) + sub('jacks') + '</th>' +
        '<td class="mono">' + fmt(s.toDate) + sub(j && fmt(j.toDate)) + '</td><td class="mono fi-dim">' + fmt(s.avg10ToDate) + sub(j && fmt(j.avg10ToDate)) + '</td>' +
        '<td class="mono ' + pctClass(s.pctOfAvg) + '"><b>' + (s.pctOfAvg == null ? '—' : s.pctOfAvg + ' %') + '</b>' + sub(j && (j.pctOfAvg == null ? '—' : j.pctOfAvg + ' %'), j && pctClass(j.pctOfAvg)) + '</td>' +
        '<td class="fi-mcell">' + monthBars(s, am) + '</td></tr>';
    }).join('');
    return '<table class="fi-table fi-wf"><thead><tr><th>Species</th><th class="mono">' + S.year + ' to ' + md(S.asOf) + '</th><th class="mono">10-yr avg</th><th class="mono">% of avg</th>' +
      '<th>By month <span class="fi-key"><i class="k-bar"></i>' + S.year + ' <i class="k-avg"></i>avg <i class="k-rng"></i>' + S.years10[0] + '–' + S.years10[1] + ' range</span></th></tr></thead><tbody>' + rows + '</tbody></table>';
  }

  // ---- Selected species: cumulative chart and annual counts ----
  function path(pts) { return pts.map(function (p, i) { return (i ? 'L' : 'M') + p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(''); }
  function cumChart() {
    var S = st.sum, k = st.sel, s = S.species[k], yrs = [], y0 = S.years10[0], y1 = S.years10[1];
    for (var y = y0; y <= y1; y++) if (st.daily[y]) yrs.push(st.daily[y].species[k]);
    var cur = st.daily[S.year], last = st.daily[S.year - 1];
    if (!cur || yrs.length < 3) return '<p class="na">Loading daily counts…</p>';
    var band = cumBand(yrs), c = cumulative(cur.species[k]), lc = last ? cumulative(last.species[k]) : null;
    var doy = Math.round((Date.parse(S.asOf) - Date.UTC(S.year, 0, 1)) / 864e5), W = 560, Hh = 170, L = 52, R = 70, T = 8, B = 20;
    c = c.slice(0, doy + 1);
    var top = Math.max(band.hi[365], c[c.length - 1] || 0, lc ? lc[lc.length - 1] : 0) * 1.05 || 1;
    var X = function (d) { return L + d / 365 * (W - L - R); }, Y = function (v) { return T + (1 - v / top) * (Hh - T - B); };
    var area = path(band.hi.map(function (v, d) { return [X(d), Y(v)]; })) + path(band.lo.map(function (v, d) { return [X(d), Y(v)]; }).reverse()).replace(/^M/, 'L') + 'Z';
    var grid = '', step = Math.pow(10, Math.floor(Math.log(top) / Math.LN10)), g;
    if (top / step < 3) step /= 2;
    for (g = 0; g <= top; g += step) grid += '<line class="fi-grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + Y(g).toFixed(1) + '" y2="' + Y(g).toFixed(1) + '"/><text class="fi-ax" x="' + (L - 4) + '" y="' + (Y(g) + 3).toFixed(1) + '" text-anchor="end">' + (g >= 1000 ? (g / 1000) + 'k' : g) + '</text>';
    var mt = MON.map(function (n, m) { var d = Math.round((Date.UTC(2001, m, 1) - Date.UTC(2001, 0, 1)) / 864e5); return '<text class="fi-ax" x="' + X(d + 14).toFixed(1) + '" y="' + (Hh - 5) + '" text-anchor="middle">' + n + '</text><line class="fi-grid" x1="' + X(d).toFixed(1) + '" x2="' + X(d).toFixed(1) + '" y1="' + T + '" y2="' + (Hh - B) + '"/>'; }).join('');
    var endY = Y(c[c.length - 1] || 0), avgY = Y(band.avg[doy]);
    var lbl = '<text class="fi-end" x="' + (X(doy) + 5).toFixed(1) + '" y="' + (endY + 4).toFixed(1) + '">' + fmt(c[c.length - 1]) + '</text>' +
      '<text class="fi-endp ' + pctClass(s.pctOfAvg) + '" x="' + (X(doy) + 5).toFixed(1) + '" y="' + (endY + 16).toFixed(1) + '">' + (s.pctOfAvg == null ? '' : s.pctOfAvg + ' % of avg') + '</text>';
    return '<svg class="fi-cum" viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="' + esc(s.label) + ' cumulative count">' + grid + mt +
      '<path class="fi-band" d="' + area + '"/><path class="fi-avgl" d="' + path(band.avg.map(function (v, d) { return [X(d), Y(v)]; })) + '"/>' +
      (lc ? '<path class="fi-last" d="' + path(lc.map(function (v, d) { return [X(d), Y(v)]; })) + '"/>' : '') +
      '<path class="fi-cur" d="' + path(c.map(function (v, d) { return [X(d), Y(v)]; })) + '"/><circle class="fi-dot" cx="' + X(doy).toFixed(1) + '" cy="' + endY.toFixed(1) + '" r="3"/>' +
      '<circle class="fi-adot" cx="' + X(doy).toFixed(1) + '" cy="' + avgY.toFixed(1) + '" r="2.5"/>' + lbl + '</svg>' +
      '<div class="fi-key fi-key2"><i class="k-cur"></i>' + S.year + ' <i class="k-last"></i>' + (S.year - 1) + ' <i class="k-avgl"></i>10-yr avg <i class="k-rng"></i>' + y0 + '–' + y1 + ' range</div>';
  }
  function annualChart() {
    if (!st.annual) return '<p class="na">Loading annual counts…</p>';
    var S = st.sum, ser = annualSeries(st.sel, st.annual, S.annual), W = 560, Hh = 120, L = 52, R = 10, T = 8, B = 18;
    if (!ser.length) return '<p class="na">No annual counts for this species.</p>';
    var ya = ser[0].y, yb = S.year, top = Math.max.apply(null, ser.map(function (p) { return p.v; })) * 1.05 || 1, bw = (W - L - R) / (yb - ya + 1);
    var X = function (y) { return L + (y - ya) * bw; }, Y = function (v) { return T + (1 - v / top) * (Hh - T - B); }, h = '';
    var step = Math.pow(10, Math.floor(Math.log(top) / Math.LN10)), g;
    if (top / step < 3) step /= 2;
    for (g = 0; g <= top; g += step) h += '<line class="fi-grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + Y(g).toFixed(1) + '" y2="' + Y(g).toFixed(1) + '"/><text class="fi-ax" x="' + (L - 4) + '" y="' + (Y(g) + 3).toFixed(1) + '" text-anchor="end">' + (g >= 1000 ? (g / 1000) + 'k' : g) + '</text>';
    ser.forEach(function (p) {
      var part = p.y === S.year;
      h += '<rect class="fi-yr' + (part ? ' fi-part' : '') + '" x="' + (X(p.y) + 0.5).toFixed(1) + '" y="' + Y(p.v).toFixed(1) + '" width="' + Math.max(1, bw - 1.5).toFixed(1) + '" height="' + (Hh - B - Y(p.v)).toFixed(1) + '"><title>' + p.y + ': ' + fmt(p.v) + (part ? ' (to ' + md(S.asOf) + ')' : '') + '</title></rect>';
    });
    for (g = Math.ceil(ya / 10) * 10; g <= yb; g += 10) h += '<text class="fi-ax" x="' + (X(g) + bw / 2).toFixed(1) + '" y="' + (Hh - 4) + '" text-anchor="middle">' + g + '</text>';
    return '<svg class="fi-ann" viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="Annual counts">' + h + '</svg>';
  }
  function selPanel() {
    var s = st.sum.species[st.sel];
    return '<div class="fi-sel"><div class="fi-selc"><h4>' + esc(s.label) + ' · cumulative since Jan 1</h4>' + cumChart() + '</div>' +
      '<div class="fi-selc"><h4>' + esc(s.label) + ' · per year since ' + (st.annual ? annualSeries(st.sel, st.annual, st.sum.annual)[0].y : '') + '</h4>' + annualChart() + '</div></div>';
  }

  // ---- Dam traps ----
  function fosterCard() {
    var yrs = Object.keys(st.foster).map(Number).sort(), cy = yrs[yrs.length - 1];
    if (!cy) return '<div class="fi-trap"><h3>Foster Dam trap <small>S. Santiam</small></h3><p class="na">Loading…</p></div>';
    var d = st.foster[cy], m = +((/-(\d\d)$/.exec(d.through) || [0, 12])[1]), now = fosterTo(d, m), prev = [];
    yrs.slice(0, -1).forEach(function (y) { if (fosterComplete(st.foster[y], m)) prev.push(fosterTo(st.foster[y], m)); });
    var lab = d.labels || {};
    var rows = FOSTER.filter(function (k) { return now[k] != null || (d.cum || {})[k] != null || prev.some(function (p) { return p[k]; }); }).map(function (k) {
      var one = function (key) {
        var avg = prev.length ? prev.reduce(function (a, p) { return a + (p[key] || 0); }, 0) / prev.length : null, v = now[key] || 0, pc = avg ? Math.round(v / avg * 100) : null;
        return { v: v, avg: avg, pc: pc, cum: (d.cum || {})[key] };
      };
      var a = one(k), subs = (FOSTER_SUB[k] || []).map(function (x) { var o = one(x[0]); o.lab = x[1]; return o; });
      var sub = function (f) { return subs.map(function (o) { return '<small class="fi-jk' + (f === 'pc' ? ' ' + pctClass(o.pc) : '') + '">' + (f === 'lab' ? o.lab : f === 'pc' ? (o.pc == null ? '—' : o.pc + ' %') : fmt(o[f])) + '</small>'; }).join(''); };
      var tip = subs.length ? ' title="' + subs.map(function (o) { return o.lab + ': ' + fmt(o.v) + ' (avg ' + fmt(o.avg) + ')'; }).join(' · ') + '"' : '';
      return '<tr' + tip + '><th scope="row">' + esc((lab[k] || k).replace(/ \(adults\)$/, '')) + sub('lab') + '</th><td class="mono">' + fmt(a.v) + sub('v') + '</td><td class="mono fi-dim">' + fmt(a.avg) + sub('avg') +
        '</td><td class="mono ' + pctClass(a.pc) + '">' + (a.pc == null ? '—' : a.pc + ' %') + sub('pc') + '</td><td class="mono fi-dim">' + fmt(a.cum) + sub('cum') + '</td></tr>';
    }).join('');
    return '<div class="fi-trap"><h3>Foster Dam trap <small>S. Santiam · through ' + md(d.through) + '</small></h3>' +
      '<table class="fi-table fi-t2"><thead><tr><th>Species</th><th class="mono">' + cy + ' to ' + MON[m - 1] + '</th><th class="mono" title="Earlier years to the same month (' + prev.length + ' complete years)">Avg ' + yrs[0] + '–' + (cy - 1) + '</th><th class="mono">% of avg</th><th class="mono" title="Running totals as printed on ODFW\'s sheet; steelhead carry over from the previous run">ODFW cum.</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<p class="fi-src">ODFW monthly sheets · posted after each month</p></div>';
  }
  function mintoCard() {
    var M = st.minto;
    if (!M) return '<div class="fi-trap"><h3>Minto facility <small>N. Santiam</small></h3><p class="na">Loading…</p></div>';
    var a = M.periods[0], b = M.periods[1], labs = Object.keys(a.counts);
    var rows = labs.map(function (l) { return '<tr><th scope="row">' + esc(l.replace(/ -- /, ', ').replace(/^Spring chinook/, 'Spring Chinook')) + '</th><td class="mono">' + fmt(a.counts[l]) + '</td>' + (b ? '<td class="mono fi-dim">' + fmt(b.counts[l]) + '</td>' : '') + '</tr>'; }).join('');
    return '<div class="fi-trap"><h3>Minto facility <small>N. Santiam · year to date</small></h3>' +
      '<table class="fi-table fi-t2"><thead><tr><th>Species</th><th class="mono">' + a.from.slice(0, 4) + ' to ' + md(a.to) + '</th>' + (b ? '<th class="mono">' + b.from.slice(0, 4) + ' to ' + md(b.to) + '</th>' : '') + '</tr></thead><tbody>' + rows + '</tbody></table>' +
      '<p class="fi-src">ODFW · updated irregularly</p></div>';
  }

  function render() {
    if (!st.el) return;
    if (st.err && !st.sum) { st.el.innerHTML = '<p class="na">Fish counts did not load (' + esc(st.err) + ').</p>'; return; }
    if (!st.sum) { st.el.innerHTML = '<p class="na">Loading fish counts…</p>'; return; }
    var S = st.sum;
    st.el.innerHTML =
      '<div class="fi-sec"><h3>Willamette Falls <small>counts through ' + md(S.asOf) + ' ' + S.year + ' · vs ' + S.years10[0] + '–' + S.years10[1] + '</small></h3>' +
      '<div class="fi-scroll">' + fallsTable() + '</div>' + selPanel() +
      '<p class="fi-src">DART, from ODFW video counts · provisional · daily, about 3 days behind</p></div>' +
      '<div class="fi-sec"><h3>Dam traps</h3><div class="fi-traps">' + fosterCard() + mintoCard() + '</div></div>';
  }

  function loadDaily() {
    var S = st.sum, ys = [];
    for (var y = S.years10[0]; y <= S.year; y++) if (!st.daily[y]) ys.push(y);
    return Promise.all(ys.map(function (y) { return getJSON(DIR + 'wff-' + y + '.json').then(function (d) { st.daily[y] = d; }, function () { /* a missing year narrows the band */ }); }));
  }
  function loadFoster() {
    var cy = (st.sum && st.sum.year) || new Date().getFullYear(), ys = [];
    for (var y = 2018; y <= cy; y++) ys.push(y);
    return Promise.all(ys.map(function (y) { return getJSON(DIR + 'foster-' + y + '.json').then(function (d) { st.foster[y] = d; }, function () { /* not published */ }); }));
  }

  H.views.fish = {
    title: 'Fish counts',
    render: function (el) {
      st.el = el.querySelector('.view-body') || el;
      render();
      st.el.addEventListener('click', function (e) { var r = e.target.closest('[data-fi-sp]'); if (r) { st.sel = r.getAttribute('data-fi-sp'); render(); } });
      st.el.addEventListener('keydown', function (e) { var r = e.target.closest('[data-fi-sp]'); if (r && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); st.sel = r.getAttribute('data-fi-sp'); render(); var f = st.el.querySelector('[data-fi-sp="' + st.sel + '"]'); if (f) f.focus(); } });
      getJSON(DIR + 'wff-summary.json').then(function (s) {
        st.sum = s; render();
        loadDaily().then(render);
        loadFoster().then(render);
        getJSON(DIR + 'wf-annual.json').then(function (a) { st.annual = a; render(); }, function () { /* annual sheet optional */ });
        getJSON(DIR + 'minto.json').then(function (m) { st.minto = m; render(); }, function () { /* optional */ });
      }, function (e) { st.err = e.message; render(); });
    },
    _cumulative: cumulative, _cumBand: cumBand, _annualSeries: annualSeries, _fosterTo: fosterTo, _fosterComplete: fosterComplete, _monthBars: monthBars, _st: st
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = H.views.fish;
})(typeof self !== 'undefined' ? self : this);

/*
 * Compare view (#/compare): small multiples of 2–8 sites on one time axis, all live.
 * Each panel: pool elevation (rule curve as an edge label when out of range), inflow / outflow, and basin rain
 * (past and forecast). One shared legend, range buttons and a shared crosshair. Sites in the URL (#/compare?s=DET,LOP)
 * and in localStorage. Data: the live snapshot and weather the Overview already loads (HYDRO.live) — no extra fetches
 * for 24 h / 3 d / 7 d.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO;
  H.views = H.views || {};
  var HOUR = 3600e3, DAY = 24 * HOUR, KEY = 'wvhd:compare';
  var RANGES = [['24h', '24 h', 24], ['3d', '3 d', 72], ['7d', '7 d', 168]];
  var DEFAULT = ['DET', 'GPR', 'LOP', 'CGR'];
  var byCode = {};
  H.projects.forEach(function (p) { byCode[p.code] = p; });
  var st = { el: null, sites: null, range: '3d', t: null, obs: null };

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n, d) { return n == null || !isFinite(n) ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }
  function signed(n, d) { return n == null || !isFinite(n) ? '—' : (n > 0 ? '+' : n < 0 ? '−' : '±') + fmt(Math.abs(n), d); }
  var fT = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

  // ---- Site selection: URL ?s=, else localStorage, else a default -----------------------------------
  function readSites() {
    var m = /[?&]s=([A-Z,]+)/.exec(location.hash), list = m ? m[1].split(',') : null;
    if (!list) { try { list = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { list = null; } }
    list = (list || DEFAULT).filter(function (c) { return byCode[c]; });
    return list.length ? list.slice(0, 8) : DEFAULT.slice();
  }
  function saveSites() {
    try { localStorage.setItem(KEY, JSON.stringify(st.sites)); } catch (e) { /* storage blocked */ }
    var h = '#/compare?s=' + st.sites.join(',');
    if (location.hash !== h) history.replaceState(null, '', h);
  }

  // ---- Data from the live snapshot -------------------------------------------------------------------
  function projData(p) { var L = H.live && H.live.snap; return L && L.projects ? L.projects[p.id] : null; }
  function poolOf(d) { return d && (d.poolNow || d.pool); }
  function slice(s, a, b) {
    if (!s || !s.t) return null;
    var t = [], v = [];
    for (var i = 0; i < s.t.length; i++) if (s.t[i] >= a && s.t[i] <= b && s.v[i] != null) { t.push(s.t[i]); v.push(s.v[i]); }
    return t.length ? { t: t, v: v } : null;
  }
  function rainOf(code, a, b) {
    var w = H.live && H.live.wx, s = w && w.basins && w.basins[code];
    if (!s) return null;
    var t = [], v = [];
    for (var i = 0; i < s.t.length; i++) if (s.t[i] > a && s.t[i] <= b) { t.push(s.t[i]); v.push(s.p[i] || 0); }
    return { t: t, v: v };
  }
  function at(s, t) {
    if (!s || !s.t.length) return null;
    var best = null, bd = Infinity;
    for (var i = 0; i < s.t.length; i++) { var dd = Math.abs(s.t[i] - t); if (dd < bd) { bd = dd; best = s.v[i]; } }
    return bd <= 3 * HOUR ? best : null;
  }

  // ---- One panel ----------------------------------------------------------------------------------------
  var W = 520, PH = 92, FH = 38, RH = 26, GAP = 6, ML = 46, MR = 8;
  function panel(code, a, b, now) {
    var p = byCode[code], d = projData(p);
    var pool = slice(poolOf(d), a, now), rule = slice(d && d.rule, a, now), inn = slice(d && d.inflow, a, now), out = slice(d && (d.outNow || d.out), a, now);
    var rain = rainOf(code, a, b);
    var x = function (t) { return ML + (t - a) / (b - a) * (W - ML - MR); };
    var svg = '<svg class="cp-svg" viewBox="0 0 ' + W + ' ' + (PH + FH + RH + 2 * GAP + 14) + '" preserveAspectRatio="none" data-cp="' + code + '">';
    // Pool, scaled to the data (rule curve only if it fits: js/app.js trendScale idea).
    var top = 4, edge = '';
    if (pool) {
      var lo = Math.min.apply(null, pool.v), hi = Math.max.apply(null, pool.v);
      if (hi - lo < 1) { var c = (lo + hi) / 2; lo = c - 0.5; hi = c + 0.5; }
      var cap = 3 * (hi - lo), rl = rule ? rule.v[rule.v.length - 1] : null;
      if (rule) { var ra = Math.min(lo, Math.min.apply(null, rule.v)), rb = Math.max(hi, Math.max.apply(null, rule.v)); if (rb - ra <= cap) { lo = ra; hi = rb; } else edge = 'RULE ' + fmt(rl, 1) + ' ' + (rl > hi ? '↑' : '↓'); }
      var pad = (hi - lo) * 0.1; lo -= pad; hi += pad;
      var y = function (v) { return top + (1 - (v - lo) / (hi - lo)) * PH; };
      svg += '<text class="cp-ax" x="' + (ML - 4) + '" y="' + (top + 8) + '" text-anchor="end">' + fmt(hi, 1) + '</text><text class="cp-ax" x="' + (ML - 4) + '" y="' + (top + PH) + '" text-anchor="end">' + fmt(lo, 1) + '</text>';
      if (rule && !edge) svg += '<path class="cp-rule" d="' + rule.t.map(function (t, i) { return (i ? 'L' : 'M') + x(t).toFixed(1) + ' ' + y(rule.v[i]).toFixed(1); }).join('') + '"/>';
      svg += '<path class="cp-pool" d="' + pool.t.map(function (t, i) { return (i ? 'L' : 'M') + x(t).toFixed(1) + ' ' + y(pool.v[i]).toFixed(1); }).join('') + '"/>';
      if (edge) svg += '<text class="cp-edge" x="' + (W - MR - 2) + '" y="' + (rl > hi ? top + 9 : top + PH - 3) + '" text-anchor="end">' + edge + ' ft</text>';
    } else svg += '<text class="cp-na" x="' + (W / 2) + '" y="' + (top + PH / 2) + '" text-anchor="middle">no pool data</text>';
    // Inflow / outflow on a shared cfs scale.
    var fy0 = top + PH + GAP, fv = [].concat(inn ? inn.v : [], out ? out.v : []);
    if (fv.length) {
      var fmax = Math.max.apply(null, fv) * 1.1 || 1, fmin = Math.min(0, Math.min.apply(null, fv));
      var fy = function (v) { return fy0 + (1 - (v - fmin) / (fmax - fmin)) * FH; };
      [[inn, 'cp-in'], [out, 'cp-out']].forEach(function (q) { if (q[0]) svg += '<path class="' + q[1] + '" d="' + q[0].t.map(function (t, i) { return (i ? 'L' : 'M') + x(t).toFixed(1) + ' ' + fy(q[0].v[i]).toFixed(1); }).join('') + '"/>'; });
      svg += '<text class="cp-ax" x="' + (ML - 4) + '" y="' + (fy0 + 8) + '" text-anchor="end">' + fmt(fmax, 0) + '</text>';
    }
    // Rain bars (past solid, forecast faded).
    var ry0 = fy0 + FH + GAP;
    if (rain && rain.t.length) {
      var rmax = Math.max(0.05, Math.max.apply(null, rain.v)), bw = Math.max(1, (W - ML - MR) * HOUR / (b - a) - 0.5);
      rain.t.forEach(function (t, i) { if (!(rain.v[i] > 0)) return; var h = rain.v[i] / rmax * RH; svg += '<rect class="cp-rain' + (t > now ? ' fc' : '') + '" x="' + (x(t) - bw).toFixed(1) + '" y="' + (ry0 + RH - h).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) + '"/>'; });
      svg += '<text class="cp-ax" x="' + (ML - 4) + '" y="' + (ry0 + 8) + '" text-anchor="end">' + fmt(rmax, 2) + '</text>';
    }
    svg += '<line class="cp-base" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + (ry0 + RH) + '" y2="' + (ry0 + RH) + '"/>';
    svg += '<line class="cp-now" x1="' + x(now).toFixed(1) + '" x2="' + x(now).toFixed(1) + '" y1="' + top + '" y2="' + (ry0 + RH) + '"/>';
    svg += '<line class="cp-cross" x1="0" x2="0" y1="' + top + '" y2="' + (ry0 + RH) + '" style="display:none"/>';
    svg += '<rect class="cp-hit" x="' + ML + '" y="0" width="' + (W - ML - MR) + '" height="' + (ry0 + RH) + '" fill="transparent"/></svg>';
    var lp = pool && pool.v[pool.v.length - 1], li = inn && inn.v[inn.v.length - 1], lo2 = out && out.v[out.v.length - 1], rl2 = rule && rule.v[rule.v.length - 1];
    var r24 = rainOf(code, now - DAY, now), n24 = rainOf(code, now, now + DAY), sum = function (s) { return s ? s.v.reduce(function (q, v) { return q + v; }, 0) : null; };
    var vals = '<span><i>Pool</i> <b>' + fmt(lp, 1) + '</b> ft</span><span><i>vs rule</i> ' + signed(lp != null && rl2 != null ? lp - rl2 : null, 1) + '</span>' +
      '<span><i>In</i> ' + fmt(li, 0) + '</span><span><i>Out</i> ' + fmt(lo2, 0) + ' cfs</span><span><i>Rain</i> ' + fmt(sum(r24), 2) + ' → ' + fmt(sum(n24), 2) + ' in</span>';
    return '<article class="cp-panel" data-cp-code="' + code + '"><header><h3>' + esc(p.name) + '</h3><div class="cp-vals mono" data-cp-vals>' + vals + '</div></header>' + svg + '</article>';
  }

  // ---- Page -----------------------------------------------------------------------------------------------
  function render() {
    if (!st.el) return;
    var now = Date.now(), rg = RANGES.filter(function (r) { return r[0] === st.range; })[0], a = now - rg[2] * HOUR, b = now + DAY;
    st.win = [a, b];
    var chips = H.projects.map(function (p) { var on = st.sites.indexOf(p.code) >= 0; return '<button type="button" class="chip small" data-cp-site="' + p.code + '" aria-pressed="' + on + '" title="' + esc(p.name) + '">' + p.code + '</button>'; }).join('');
    var h = '<div class="cp-bar"><div class="cp-sites">' + chips + '</div><div class="cp-range">' + RANGES.map(function (r) { return '<button type="button" class="chip small" data-cp-range="' + r[0] + '" aria-pressed="' + (r[0] === st.range) + '">' + r[1] + '</button>'; }).join('') + '</div></div>' +
      '<p class="cp-legend"><span><i class="lg-pool"></i>Pool ft</span><span><i class="lg-in"></i>Inflow</span><span><i class="lg-out"></i>Outflow cfs</span><span><i class="lg-rain"></i>Basin rain in/h (faded: forecast)</span><span class="cp-time mono" data-cp-time></span></p>' +
      '<div class="cp-grid">' + st.sites.map(function (c) { return panel(c, a, b, now); }).join('') + '</div>';
    st.el.querySelector('.view-body').innerHTML = h;
  }

  // Shared crosshair: one time for every panel; each header shows the values at that time.
  function cross(t) {
    var a = st.win[0], b = st.win[1];
    st.el.querySelectorAll('.cp-panel').forEach(function (el) {
      var code = el.getAttribute('data-cp-code'), ln = el.querySelector('.cp-cross'), x = ML + (t - a) / (b - a) * (W - ML - MR);
      if (t == null) { ln.style.display = 'none'; return; }
      ln.setAttribute('x1', x); ln.setAttribute('x2', x); ln.style.display = '';
      var d = projData(byCode[code]), v = function (s) { return at(s, t); };
      var vals = el.querySelector('[data-cp-vals]');
      if (t <= Date.now()) vals.innerHTML = '<span><i>Pool</i> <b>' + fmt(v(poolOf(d)), 1) + '</b> ft</span><span><i>In</i> ' + fmt(v(d && d.inflow), 0) + '</span><span><i>Out</i> ' + fmt(v(d && (d.outNow || d.out)), 0) + ' cfs</span>';
    });
    var tt = st.el.querySelector('[data-cp-time]');
    if (tt) tt.textContent = t == null ? '' : fT.format(new Date(t));
  }

  function bind() {
    st.el.addEventListener('click', function (e) {
      var s = e.target.closest('[data-cp-site]'), r = e.target.closest('[data-cp-range]');
      if (s) {
        var c = s.getAttribute('data-cp-site'), i = st.sites.indexOf(c);
        if (i >= 0) { if (st.sites.length > 1) st.sites.splice(i, 1); } else if (st.sites.length < 8) st.sites.push(c);
        saveSites(); render();
      }
      if (r) { st.range = r.getAttribute('data-cp-range'); render(); }
    });
    st.el.addEventListener('mousemove', function (e) {
      var svg = e.target.closest && e.target.closest('.cp-svg');
      if (!svg) return;
      var bb = svg.getBoundingClientRect(), fx = (e.clientX - bb.left) / bb.width * W;
      if (fx < ML || fx > W - MR) return;
      cross(st.win[0] + (fx - ML) / (W - ML - MR) * (st.win[1] - st.win[0]));
    });
    st.el.addEventListener('mouseleave', function () { cross(null); render(); });
    document.addEventListener('hydro:data', function () { if (!st.el.hidden) render(); });
  }

  H.views.compare = { title: 'Compare', render: function (el) { st.el = el; st.sites = readSites(); saveSites(); bind(); render(); } };
})(typeof self !== 'undefined' ? self : this);

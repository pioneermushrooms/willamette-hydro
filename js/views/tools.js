/*
 * Tools (#/tools; #/tables and #/calc land here): small calculator cards for one site.
 * Site picker grouped by valley and river; a "now" line (H.live); rating cards (pool ↔ storage and area, gate
 * opening ↔ flow, spillway free flow, gauge stage ↔ flow) from js/ratings.js; the planner cards (level at a time,
 * target by a time, volume · flow · time) from js/views/calc.js, mounted into the same grid.
 * Each card: inputs, one answer, Show graph / Show table (collapsed). Sources and method in the card's "i" tooltip.
 * Layout: the site picker (pill groups by river); one summary card (the pool box there feeds every card); the cards in
 * three groups (Storage | Releases · gates, Downstream), each folded to its header line with its key result until opened
 * (remembered per browser); two columns on wide screens.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO, R = H.ratings;
  H.views = H.views || {};

  var byCode = {}, stBySite = {}, siteOf = {};
  H.projects.forEach(function (p) { byCode[p.code] = p; });
  H.stations.forEach(function (s) { stBySite[s.site] = s; });
  R.SITES.forEach(function (s) { siteOf[s.site] = s; });

  // Valley -> river -> dams, then that river's gauges (by H.stations short name).
  var PICK = [
    ['Willamette', [['Middle Fork', ['HCR', 'LOP', 'DEX', 'FAL'], ['JASPER']], ['Coast Fork / Row', ['COT', 'DOR'], ['GOSHEN']],
      ['McKenzie', ['CGR', 'BLU'], ['VIDA', 'LEABURG', 'COBURG']], ['Long Tom', ['FRN'], ['MONROE']], ['Mainstem', [], ['EUGENE', 'HARRISBURG', 'ALBANY', 'SALEM']]]],
    ['Santiam', [['North', ['DET', 'BCL'], ['MEHAMA']], ['South', ['GPR', 'FOS'], []], ['Santiam', [], ['JEFFERSON']]]]
  ];
  // Another basin (js/basin-ui.js): one group, its rivers in config order, each with its dams and gauges.
  if (H.basinId && H.basinId() !== 'willamette') {
    var rivers = [];
    H.projects.concat(H.stations).forEach(function (e) { if (rivers.indexOf(e.river) < 0) rivers.push(e.river); });
    PICK = [[H.basinName(), rivers.map(function (rv) {
      return [rv, H.projects.filter(function (p) { return p.river === rv; }).map(function (p) { return p.code; }), H.stations.filter(function (x) { return x.river === rv; }).map(function (x) { return x.short; })];
    })]];
  }
  var KEY = 'wvhd:tools-site';
  var st = { el: null, sel: H.projects[0].code, open: {}, in: {}, ent: {}, gq: null, gop: null, gn: 1, gmode: 'flow', gsrc: null, gkey: null, pool: null, stg: {}, saved: {} };
  // The pool every card uses: the one typed in the now line, else the live pool (ft) or null.
  function poolNow() { if (st.pool != null && isFinite(st.pool)) return st.pool; var v = nowVals(); return v && v.pool ? +v.pool.v.toFixed(2) : null; }

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n, d) { return n == null || !isFinite(n) ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }
  function signed(n) { return (n > 0 ? '+' : n < 0 ? '−' : '±') + fmt(Math.abs(n)); }
  var fHM = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  var fMD = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric' });
  function isDam() { return !!byCode[st.sel]; }
  function gaugeSite() {   // the selected river gauge, or the gauge below the selected dam (for a peaking dam, below the next one)
    if (!isDam()) { var s = H.stations.filter(function (x) { return x.short === st.sel; })[0]; return s ? s.site : null; }
    var r = H.ramps && H.ramps.RULES[st.sel], g = r && (r.gage || (r.below && H.ramps.RULES[r.below] && H.ramps.RULES[r.below].gage));
    return st.gsite && siteOf[st.gsite] ? st.gsite : g || null;
  }

  // ---- Live ---------------------------------------------------------------------------------------------
  function nowVals() {
    var snap = H.live && H.live.snap, p = byCode[st.sel], d = snap && p && snap.projects[p.id];
    if (!d) return null;
    var v = { pool: H.latest(d.pool || d.elev), out: H.latest(d.outNow || d.out), inn: H.latest(d.inflow), rule: d.rule && d.rule.t && d.rule.t.length ? H.ruleToday(d.rule) : null };
    return v.pool || v.out || v.inn ? v : null;
  }
  function liveVal(x, txt) { var f = x && H.freshness ? H.freshness(x.t) : 'fresh'; return x ? '<b class="' + (f === 'stale' || f === 'very-stale' ? 'stale' : '') + '" title="' + fHM.format(new Date(x.t)) + '">' + txt + '</b>' : '<b>—</b>'; }
  // One compact summary card for the selected site, in the Compare panels' style: the name, then label / value cells.
  function cell(label, val, title) { return '<span class="tl-cv"' + (title ? ' title="' + esc(title) + '"' : '') + '><i>' + label + '</i>' + val + '</span>'; }
  function sumCard(name, cells, t) {
    return '<section class="tl-sum"><b class="tl-nm">' + esc(name) + '</b><div class="tl-sum-v">' + cells + '</div>' +
      '<span class="tl-age mono">' + (t ? fHM.format(new Date(t)) : '') + '<span class="tl-saved" data-tl-saved></span></span></section>';
  }
  function nowLine() {
    if (!isDam()) {
      var s = H.stations.filter(function (x) { return x.short === st.sel; })[0], d = s && H.live && H.live.snap && H.live.snap.stations[s.id];
      var q = d && H.latest(d.flow), h = d && H.latest(d.stage);
      return sumCard(s ? s.name : st.sel, q || h ? cell('Flow', liveVal(q, q && fmt(q.v)), 'Flow now, cfs') + cell('Stage', liveVal(h, h && fmt(h.v, 2)), 'Gage height now, ft') : '<span class="na">no live data</span>', q || h ? (q || h).t : null);
    }
    var v = nowVals(), p = byCode[st.sel];
    if (!v) return sumCard(p.name, '<span class="na">no live data</span>', null);
    var net = v.inn && v.out ? v.inn.v - v.out.v : null, dr = v.pool && v.rule ? v.pool.v - v.rule.v : null;
    return sumCard(p.name, cell('Pool', poolField(v), 'Pool used by every card, ft; type another to try it') +
      (v.rule ? cell('vs rule', '<b class="' + (dr != null && (dr < -H.SETTINGS.ruleBelowFt || dr > H.SETTINGS.ruleAboveFt) ? 'warn' : '') + '">' + (dr == null ? '—' : (dr > 0 ? '+' : dr < 0 ? '−' : '±') + fmt(Math.abs(dr), 1)) + '</b>', 'Pool minus the rule curve (' + fmt(v.rule.v, 1) + ' ft), ft') : '') +
      cell('In', liveVal(v.inn, v.inn && fmt(v.inn.v)), 'Inflow, 6-h average, cfs') + cell('Out', liveVal(v.out, v.out && fmt(v.out.v)), 'Outflow, cfs') +
      cell('Net', net == null ? '<b>—</b>' : '<b class="' + (net > 0 ? 'up' : net < 0 ? 'dn' : '') + '">' + signed(net) + '</b>', 'Inflow − outflow, cfs'), (v.pool || v.out || v.inn).t);
  }
  // The pool field: live pool, or the value typed (used by every card); "live …" puts the live value back.
  function poolField(v) {
    var live = v && v.pool ? v.pool.v : null, typed = st.pool != null && isFinite(st.pool);
    return '<input class="tl-pool' + (typed ? ' typed' : '') + '" data-tl-pool inputmode="decimal" aria-label="Pool for the cards (ft)" title="Pool used by every card; type another to try it" value="' +
      (typed ? st.pool : live != null ? live.toFixed(2) : '') + '">' + (typed && live != null ? '<button type="button" class="tl-b tl-live" data-tl-pool-live title="Back to the live pool (' + fmt(live, 2) + ' ft)">live</button>' : '');
  }

  // ---- Ratings ---------------------------------------------------------------------------------------------
  // st.ent[id] = entry | 'loading' | { err }. Loads once; repaints the card when it arrives.
  function rating(def, card) {
    if (!def) return null;
    var e = st.ent[def.id];
    if (e && e !== 'loading') return e.err ? null : e;
    if (!e) {
      st.ent[def.id] = 'loading';
      R.load(def).then(function (x) { st.ent[def.id] = x; paint(card); }, function (err) { st.ent[def.id] = { err: err.message || 'failed' }; paint(card); });
    }
    return null;
  }
  function ratingErr(def) { var e = def && st.ent[def.id]; return e && e.err ? e.err : null; }
  function savedTag(entries) {
    var at = null;
    entries.forEach(function (e) { if (e && e.saved && e.saved.at) at = at == null ? e.saved.at : Math.min(at, e.saved.at); });
    return at == null ? '' : 'saved ' + fMD.format(new Date(at));
  }
  function interp(d, x) { return R.interp(d.xs, d.ys, x).y; }
  function inverse(d, y) { return R.inverse(d.xs, d.ys, y).x; }

  // ---- Card shell -----------------------------------------------------------------------------------------
  // body: inputs + answer; xs: toggles offered ('graph' | 'table'); info: source / method (tooltip only).
  function card(id, title, info, body, xs, wide) {
    return '<section class="tl-card' + (wide ? ' tl-wide' : '') + '" data-tl-card="' + id + '"><div class="tl-h"><h3>' + title + '</h3>' +
      (info ? H.cite.info(info, 'About ' + title.replace(/<[^>]+>/g, '')) : '') + '<span class="tl-tag mono" data-tl-tag></span></div>' +
      '<div data-tl-body>' + body + '</div>' +
      '<div class="tl-ans" data-tl-ans aria-live="polite"></div>' +
      (xs && xs.length ? '<div class="tl-btns">' + xs.map(function (k) { return '<button type="button" class="tl-b" data-tl-x="' + id + '|' + k + '" aria-pressed="false">Show ' + k + '</button>'; }).join('') + '</div>' : '') +
      '<div class="tl-xbox" data-tl-xbox></div></section>';
  }
  function inp(id, label, val, w) { return '<label class="tl-f">' + label + '<input data-tl-in="' + id + '" inputmode="decimal" value="' + (val == null ? '' : esc(val)) + '"' + (w ? ' style="width:' + w + '"' : '') + '></label>'; }
  function seg(name, opts, cur) { return '<span class="tl-seg" role="group">' + opts.map(function (o) { return '<button type="button" data-tl-seg="' + name + '|' + o[0] + '" aria-pressed="' + (o[0] === cur) + '">' + o[1] + '</button>'; }).join('') + '</span>'; }
  function num(id) { var v = st.in[id]; if (v == null || v === '') return null; var n = +String(v).replace(/,/g, ''); return isFinite(n) ? n : null; }

  // ---- Small chart / table (inside a card) ------------------------------------------------------------------
  function miniChart(lines, mark, xl, yl) {
    var W = 360, Hh = 150, ml = 46, mr = 8, mt = 8, mb = 26, xs = [], ys = [];
    lines.forEach(function (l) { xs = xs.concat(l.xs); ys = ys.concat(l.ys); });
    if (!xs.length) return '<p class="na">No points.</p>';
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    if (x1 === x0) x1 = x0 + 1; if (y1 === y0) y1 = y0 + 1;
    var X = function (v) { return ml + (v - x0) / (x1 - x0) * (W - ml - mr); }, Y = function (v) { return mt + (1 - (v - y0) / (y1 - y0)) * (Hh - mt - mb); };
    var s = '<svg class="tl-svg" viewBox="0 0 ' + W + ' ' + Hh + '" width="100%" role="img" aria-label="' + esc(yl + ' vs ' + xl) + '"><g class="tl-ax"><line x1="' + ml + '" y1="' + mt + '" x2="' + ml + '" y2="' + (Hh - mb) + '"/><line x1="' + ml + '" y1="' + (Hh - mb) + '" x2="' + (W - mr) + '" y2="' + (Hh - mb) + '"/>' +
      '<text x="' + (ml - 4) + '" y="' + (mt + 8) + '" text-anchor="end">' + fmt(y1, y1 < 100 ? 1 : 0) + '</text><text x="' + (ml - 4) + '" y="' + (Hh - mb) + '" text-anchor="end">' + fmt(y0, y0 < 100 ? 1 : 0) + '</text>' +
      '<text x="' + ml + '" y="' + (Hh - 12) + '">' + fmt(x0, x0 < 100 ? 1 : 0) + '</text><text x="' + (W - mr) + '" y="' + (Hh - 12) + '" text-anchor="end">' + fmt(x1, x1 < 100 ? 1 : 0) + '</text>' +
      '<text x="' + ((ml + W - mr) / 2) + '" y="' + (Hh - 2) + '" text-anchor="middle">' + esc(xl) + '</text><text x="' + (ml - 4) + '" y="' + ((mt + Hh - mb) / 2) + '" text-anchor="end">' + esc(yl) + '</text></g>';
    lines.forEach(function (l) { s += '<path class="tl-line' + (l.faint ? ' faint' : '') + '" d="' + l.xs.map(function (v, i) { return (i ? 'L' : 'M') + X(v).toFixed(1) + ' ' + Y(l.ys[i]).toFixed(1); }).join('') + '"/>'; });
    if (mark && mark.x != null && mark.y != null && isFinite(mark.x) && isFinite(mark.y)) s += '<circle class="tl-mark" cx="' + X(mark.x).toFixed(1) + '" cy="' + Y(mark.y).toFixed(1) + '" r="3.5"/>';
    return s + '</svg>';
  }
  // A short scrollable table (rows [[cells]], the row nearest `hl` highlighted) with its CSV.
  function miniTable(head, rows, hlIndex, csvName) {
    return '<div class="tl-tbl"><table><thead><tr>' + head.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rows.map(function (r, i) { return '<tr' + (i === hlIndex ? ' class="hl"' : '') + '>' + r.map(function (c) { return '<td>' + c + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table></div>' +
      '<button type="button" class="tl-b" data-tl-csv="' + esc(csvName) + '">⇩ CSV</button>';
  }
  function scrollHl(box) { var t = box.querySelector('.tl-tbl'), r = t && t.querySelector('tr.hl'); if (t && r) t.scrollTop = Math.max(0, r.offsetTop - t.clientHeight / 2); }
  function download(name, head, rows) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([R.toCSV(head, rows)], { type: 'text/csv' }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }

  // ---- Card: pool ↔ storage (and area) --------------------------------------------------------------------
  var C = {};
  C.stor = {
    title: 'Pool ↔ storage', xs: ['graph', 'table'],
    info: function () { return 'CWMS elevation–storage and elevation–area ratings (' + esc(st.sel) + '), linear between points.'; },
    defs: function () { return [R.cwmsDefs('storage', st.sel)[0], R.cwmsDefs('area', st.sel)[0] || null]; },
    body: function () { return '<div class="tl-in">' + (st.in.stMode === 'stor' ? inp('stE', 'Storage (ac-ft)', st.in.stE) : '') + seg('stMode', [['elev', 'pool → storage'], ['stor', 'storage → pool']], st.in.stMode || 'elev') + '</div>'; },
    calc: function () {
      var ds = C.stor.defs(), s = rating(ds[0], 'stor'), a = rating(ds[1], 'stor');
      if (!s) return { msg: ratingErr(ds[0]) ? 'Rating unavailable: ' + ratingErr(ds[0]) : 'Loading rating…' };
      var rev = st.in.stMode === 'stor', x = rev ? num('stE') : poolNow();
      if (x == null) return { msg: rev ? 'Enter a storage.' : 'Enter a pool (top line).', ents: [s, a] };
      var d = s.data, e = rev ? inverse(d, x) : x, sv = rev ? x : interp(d, x);
      if (e == null || sv == null || !isFinite(sv)) return { msg: 'Outside the rating (' + fmt(d.xs[0], 1) + '–' + fmt(d.xs[d.xs.length - 1], 1) + ' ft).', ents: [s, a] };
      var ar = a && a.data && a.data.xs ? interp(a.data, e) : null;
      return { html: rev ? 'Pool <b>' + fmt(e, 2) + ' ft</b>' : fmt(e, 2) + ' ft → <b>' + fmt(sv) + ' ac-ft</b>' + (ar != null && isFinite(ar) ? ' · area ' + fmt(ar) + ' ac' : ''), x: e, y: sv, d: d, ents: [s, a] };
    },
    graph: function (r) { return miniChart([{ xs: r.d.xs, ys: r.d.ys }], { x: r.x, y: r.y }, 'pool (ft)', 'ac-ft'); },
    table: function (r) { var d = r.d, i = R.nearestIndex(d.xs, r.x); return miniTable(['Pool ft', 'Storage ac-ft'], d.xs.map(function (x, k) { return [fmt(x, 2), fmt(d.ys[k])]; }), i, st.sel + '-elev-storage.csv'); },
    csv: function (r) { return [['Elevation ft', 'Storage ac-ft'], r.d.xs.map(function (x, k) { return [x, r.d.ys[k]]; })]; }
  };

  // ---- Card: spillway free flow ------------------------------------------------------------------------------
  C.spill = {
    title: 'Spillway free flow', xs: ['graph', 'table'],
    info: function () { return 'CWMS free-flow spillway rating (' + esc(st.sel) + '-Spillway): flow over the crest with the gates fully out of the water.'; },
    def: function () { return R.cwmsDefs('outlet', st.sel).filter(function (d) { return d.key === 'spillway'; })[0] || null; },
    body: function () { return ''; },
    calc: function () {
      var def = C.spill.def(), e = rating(def, 'gate');   // shown on the gate card's "Spillway (free)" tab
      if (!def) return { msg: 'No free-flow spillway rating.' };
      if (!e) return { msg: ratingErr(def) ? 'Rating unavailable: ' + ratingErr(def) : 'Loading rating…' };
      var d = e.data, x = poolNow();
      var crest = null; for (var i = 0; i < d.ys.length; i++) if (d.ys[i] > 0) { crest = d.xs[Math.max(0, i - 1)]; break; }
      if (x == null) return { msg: 'Enter a pool (top line).', ents: [e] };
      var q = x < d.xs[0] ? 0 : x > d.xs[d.xs.length - 1] ? null : interp(d, x);
      if (q == null) return { msg: 'Above the rating (' + fmt(d.xs[d.xs.length - 1], 1) + ' ft).', ents: [e] };
      return { html: 'Free flow at ' + fmt(x, 2) + ' ft → <b>' + fmt(q) + ' cfs</b>' + (crest != null ? ' · crest ' + fmt(crest, 1) + ' ft' : ''), x: x, y: q, d: d, ents: [e] };
    },
    graph: function (r) { return miniChart([{ xs: r.d.xs, ys: r.d.ys }], { x: r.x, y: r.y }, 'pool (ft)', 'cfs'); },
    table: function (r) { return miniTable(['Pool ft', 'Flow cfs'], r.d.xs.map(function (x, k) { return [fmt(x, 2), fmt(r.d.ys[k])]; }), R.nearestIndex(r.d.xs, r.x), st.sel + '-spillway.csv'); },
    csv: function (r) { return [['Elevation ft', 'Flow cfs'], r.d.xs.map(function (x, k) { return [x, r.d.ys[k]]; })]; }
  };

  // ---- Card: gauge stage ↔ flow (USGS) --------------------------------------------------------------------------
  C.gauge = {
    title: 'Gauge stage ↔ flow', xs: ['graph', 'table'],
    info: function () { var s = gaugeSite(); return 'USGS stage–discharge rating (exsa, current shifts) for ' + (s ? H.cite.link('USGS ' + s, 'https://waterdata.usgs.gov/monitoring-location/' + s + '/') : 'the gauge') + '.'; },
    body: function () {
      var s = gaugeSite(), opts = R.SITES.map(function (x) { return '<option value="' + x.site + '"' + (x.site === s ? ' selected' : '') + '>' + esc(x.name) + '</option>'; }).join('');
      var cur = s && gaugeNow(s);
      return '<div class="tl-in"><label class="tl-f">Gauge<select data-tl-sel="gsite">' + opts + '</select></label>' +
        inp('gaH', st.in.gaMode === 'flow' ? 'Flow (cfs)' : 'Stage (ft)', st.in.gaH != null ? st.in.gaH : cur ? (st.in.gaMode === 'flow' ? Math.round(cur.q) : cur.h != null ? cur.h.toFixed(2) : '') : '') +
        seg('gaMode', [['stage', '→ flow'], ['flow', '← from flow']], st.in.gaMode || 'stage') + '</div>';
    },
    calc: function () {
      var s = gaugeSite();
      if (!s) return { msg: 'No gauge below this dam.' };
      var def = R.usgsDef(s), e = rating(def, 'gauge');
      if (!e) return { msg: ratingErr(def) ? 'Rating unavailable: ' + ratingErr(def) : 'Loading rating…' };
      var d = e.data, x = num('gaH'), fl = st.in.gaMode === 'flow';
      if (x == null) { var c = gaugeNow(s); x = !c ? null : fl ? c.q : c.h != null ? c.h : c.q != null ? inverse(d, c.q) : null; }
      if (x == null) return { msg: 'Enter a value.', ents: [e] };
      var h = fl ? inverse(d, x) : x, q = fl ? x : interp(d, x);
      if (h == null || q == null || !isFinite(q)) return { msg: 'Outside the rating.', ents: [e] };
      return { html: fl ? 'Stage <b>' + fmt(h, 2) + ' ft</b>' : '<b>' + fmt(q) + ' cfs</b>', x: h, y: q, d: d, ents: [e], tag: 'USGS ' + s, fill: ['gaH', fl ? Math.round(q) : h.toFixed(2)] };
    },
    graph: function (r) { return miniChart([{ xs: r.d.xs, ys: r.d.ys }], { x: r.x, y: r.y }, 'stage (ft)', 'cfs'); },
    table: function (r) { return miniTable(['Stage ft', 'Flow cfs'], r.d.xs.map(function (x, k) { return [fmt(x, 2), fmt(r.d.ys[k])]; }), R.nearestIndex(r.d.xs, r.x), 'USGS-' + gaugeSite() + '-rating.csv'); },
    csv: function (r) { return [['Gage height ft', 'Discharge cfs'], r.d.xs.map(function (x, k) { return [x, r.d.ys[k]]; })]; }
  };
  // Current reading at a gauge: a river station, or the below-dam gage series of the project it belongs to.
  function gaugeNow(site) {
    var snap = H.live && H.live.snap, s = stBySite[site];
    if (!snap) return null;
    if (s) { var d = snap.stations[s.id], q = d && H.latest(d.flow), h = d && H.latest(d.stage); return q || h ? { q: q && q.v, h: h && h.v } : null; }
    // Below a dam: its gage flow, else its release (the gage reads the release plus little else).
    var below = siteOf[site] && siteOf[site].below, p = below && byCode[below], pd = p && snap.projects[p.id], g = pd && (H.latest(pd.gage) || H.latest(pd.outNow || pd.out));
    return g ? { q: g.v, h: null } : null;
  }

  // ---- Card: gate opening ↔ flow (2-D outlet ratings) ----------------------------------------------------------
  // Regulating outlets / sluice first (the day-to-day structures), spillway gates last.
  function gateDefs() { var ds = R.cwmsDefs('outlet', st.sel).filter(function (d) { return d.o && /Opening/.test(d.id); }); return ds.filter(function (d) { return d.key !== 'spillwayGated'; }).concat(ds.filter(function (d) { return d.key === 'spillwayGated'; })); }
  function gateDef() { var ds = gateDefs(); return ds.filter(function (d) { return d.key === st.gkey; })[0] || ds[0] || null; }
  // The free (ungated) spillway is the gate card's last tab.
  function freeOn() { return st.gkey === 'spillFree' && !!C.spill.def(); }
  function gInfo() { var d = gateDef(); return d ? R.gateInfo(d.key, st.sel) : { n: null, total: false }; }
  function gN() { var g = gInfo(); return g.total ? 1 : Math.max(1, Math.min(g.n || 12, st.gn || 1)); }
  function gateWord(n) { return n === 1 ? 'gate' : 'gates'; }
  var SHORT = { spillwayGated: 'Spillway gates', ro: 'Reg. outlets', roUpper: 'Upper ROs', roBlu1: 'RO, 1 gate', roBlu2: 'ROs, both', roCgr: 'Reg. outlets', ro1: 'RO, 1 gate', ro2: 'ROs, both', sluice: 'Sluice gate' };
  C.gate = {
    title: 'Gate opening ↔ flow', xs: ['graph', 'table'], wide: true,
    info: function () {
      var g = gInfo(), r = H.ramps && H.ramps.RULES[st.sel], below = r && r.unrestricted && H.ramps.RULES[r.below], rr = below || r;
      var mf = H.minflows && H.minflows.projectMin ? H.minflows.projectMin(st.sel, Date.now()) : null, cites = [];
      if (rr && rr.cite) cites.push('Ramp limits: ' + (H.ramps.LINKS && H.ramps.LINKS[r.unrestricted ? r.below : st.sel] ? H.cite.links(H.ramps.LINKS[r.unrestricted ? r.below : st.sel]) : H.cite.esc(rr.cite)));
      if (mf && mf.cfs > 0) cites.push('Minimum flow: ' + H.cite.of(mf, (mf.src || '').replace(/ \(row from.*$/, '')));
      return 'CWMS 2-D outlet rating, ' + (g.total ? 'covering all gates' : 'per gate, equal openings') + '. Assumes all flow through this outlet: powerhouse flow is not published by CWMS, so it is not subtracted. ' +
        'Gage change from the USGS rating below the dam.' + (cites.length ? '<br>' + cites.join('<br>') : '');
    },
    body: function () {
      var ds = gateDefs(), d = gateDef(), g = gInfo(), n = gN(), v = nowVals(), free = !!C.spill.def();
      if (!ds.length && !free) return '<p class="na">No outlet rating published.</p>';
      var tabs = ds.map(function (x) { var gi = R.gateInfo(x.key, st.sel); return [x.key, (SHORT[x.key] || x.label) + (gi.n && !gi.total ? ' (' + gi.n + ')' : '')]; }).concat(free ? [['spillFree', 'Spillway (free)']] : []);
      var chips = tabs.length > 1 ? '<div class="tl-in tl-chips">' + seg('gkey', tabs, freeOn() || !d ? 'spillFree' : d.key) + '</div>' : '';
      if (freeOn() || !d) return chips;
      var gsel = g.total ? '<span class="tl-fixed">all</span>' : g.n === 1 ? '<span class="tl-fixed">1</span>' : '<input data-tl-in="gn" inputmode="numeric" value="' + n + '" style="width:3.5em">';
      return chips + '<div class="tl-in"><label class="tl-f">Gates' + gsel + '</label>' + seg('gmode', [['flow', 'flow → opening'], ['open', 'opening → flow']], st.gmode) +
        (st.gmode === 'open' ? inp('gop', 'Opening (ft)', st.gop) : inp('gq', 'Flow (cfs)', st.gq)) + '</div>' +
        (v && (v.inn || v.out) ? '<div class="tl-btns">' + (v.inn ? '<button type="button" class="tl-b act" data-tl-gmatch="in" title="Opening that passes the current inflow at the current pool">Match inflow ' + fmt(v.inn.v) + '</button>' : '') +
          (v.out ? '<button type="button" class="tl-b act" data-tl-gmatch="out" title="Opening that passes today’s total release through this outlet">Use current out ' + fmt(v.out.v) + '</button>' +
            '<button type="button" class="tl-b act" data-tl-gmatch="max-up" title="Largest increase allowed in the next hour">Max up</button>' +
            '<button type="button" class="tl-b act" data-tl-gmatch="max-down" title="Largest decrease allowed in the next hour">Max down</button>' : '') + '</div>' : '');
    },
    calc: function () {
      if (freeOn() || (!gateDef() && C.spill.def())) return C.spill.calc();
      var def = gateDef();
      if (!def) return { msg: '' };
      var e = rating(def, 'gate');
      if (!e) return { msg: ratingErr(def) ? 'Rating unavailable: ' + ratingErr(def) : 'Loading rating…' };
      var d = e.data, g = gInfo(), n = gN(), E = poolNow(), who = g.total ? 'all gates' : n + ' ' + gateWord(n);
      if (E == null) return { msg: 'Enter a pool (top line).', ents: [e] };
      var cap = R.gateCalc(d, E, n, 'flow', null, g.total);
      if (cap.out === 'no-curve' || cap.qMaxAll == null) return { msg: fmt(E, 1) + ' ft is outside the rating.', ents: [e] };
      var full = 'Full open ' + fmt(cap.qMaxAll) + ' cfs (' + fmt(cap.oMax, 1) + ' ft)', curve = R.openingCurve(d, E);
      var base = { d: d, E: E, n: n, g: g, curve: curve, ents: [e] };
      if (st.gmode === 'open') {
        if (st.gop == null || st.gop === '') return Object.assign(base, { msg: 'Enter an opening.', sub: full });
        var r = R.gateCalc(d, E, n, 'open', +st.gop, g.total);
        if (r.out === 'above') return Object.assign(base, { msg: 'Largest rated opening ' + fmt(r.oMax, 2) + ' ft.', sub: full });
        return Object.assign(base, { html: who + ' at ' + fmt(+st.gop, 2) + ' ft → <b>' + fmt(r.flow) + ' cfs</b>', sub: full + ctxLines(r.flow), op: +st.gop, q: r.flow });
      }
      var mx = /^max-/.test(st.gsrc || '') ? maxFor(st.gsrc.slice(4), cap.qMaxAll) : null;
      if (mx && mx.waiting) return Object.assign(base, { msg: 'Loading the gauge rating…', sub: full });
      if (mx) { st.gq = Math.round(mx.q1); var gi = st.el && st.el.querySelector('[data-tl-in="gq"]'); if (gi && document.activeElement !== gi) gi.value = st.gq; }
      var q = st.gq == null || st.gq === '' || !isFinite(+st.gq) ? null : +st.gq;
      if (q == null) return Object.assign(base, { msg: 'Enter a flow.', sub: full });
      var rq = R.gateCalc(d, E, n, 'flow', q, g.total), lead = mx ? (mx.dir === 'up' ? 'Max up' : 'Max down') + ' (1 h): ' + fmt(mx.q0) + ' → ' + fmt(q) + ' cfs'
        : st.gsrc === 'in' ? 'Match inflow ' + fmt(q) + ' cfs' : st.gsrc === 'out' ? 'Current out ' + fmt(q) + ' cfs' : fmt(q) + ' cfs';
      if (mx) full = maxLine(mx) + '<br>' + full;
      if (rq.out === 'above') return Object.assign(base, { html: '<span class="warntext">' + lead + ': max <b>' + fmt(rq.qMaxAll) + ' cfs</b> fully open</span>', sub: ctxLines(rq.qMaxAll), op: rq.oMax, q: rq.qMaxAll });
      return Object.assign(base, { html: lead + ' → ' + who + ' at <b>' + fmt(rq.opening, 2) + ' ft</b>' + (n > 1 && !g.total ? ' each' : ''), sub: full + ctxLines(q), op: rq.opening, q: q });
    },
    graph: function (r) {
      if (!r.curve) return C.spill.graph(r);
      var c = r.curve, lines = [];
      for (var k = 1; k <= (r.g.total ? 1 : Math.max(r.n, 1)); k++) lines.push({ xs: c.o, ys: c.q.map(function (v) { return v * (r.g.total ? 1 : k); }), faint: k !== r.n });
      return miniChart(lines, r.op != null ? { x: r.op, y: r.q } : null, 'opening per gate (ft)', 'cfs');
    },
    table: function (r) {
      if (!r.curve) return C.spill.table(r);
      var c = r.curve, k = r.g.total ? 1 : r.n, i = r.op != null ? R.nearestIndex(c.o, r.op) : -1;
      return miniTable(['Opening ft', (r.g.total ? 'All gates' : k + ' ' + gateWord(k)) + ' cfs'], c.o.map(function (o, j) { return [fmt(o, 2), fmt(c.q[j] * k)]; }), i, st.sel + '-' + gateDef().key + '-at-' + r.E + 'ft.csv');
    },
    csv: function (r) { if (!r.curve) return C.spill.csv(r); var c = r.curve, k = r.g.total ? 1 : r.n; return [['Opening ft', 'Flow cfs (' + k + ' gates, ' + r.E + ' ft)'], c.o.map(function (o, j) { return [o, c.q[j] * k]; })]; }
  };
  // "Max up" / "Max down": the largest change in the next hour from the current release (js/gate-context.js maxStep).
  function maxFor(dir, qFull) {
    var v = nowVals(), G = H.gateContext;
    if (!G || !v || !v.out) return null;
    var code = st.sel, r = H.ramps && H.ramps.RULES[code], stage = r && r.gage ? stageFor(r.gage) : null, now = Date.now();
    var mf = H.minflows && H.minflows.projectMin ? H.minflows.projectMin(code, now) : null;
    var m = G.maxStep(code, v.out.v, dir, now, stage, { qFull: qFull, qMin: mf && mf.cfs > 0 ? mf.cfs : 0 });
    m.q0 = v.out.v; m.mf = mf; m.rule = r; m.waiting = !!(r && r.gage && st.stg[r.gage] === 'loading' && m.limit && m.limit.noRating);
    return m;
  }
  // " · " + the ramp-limit source links (js/ramps.js LINKS), or its short cite as text, and the "2026" tag where
  // the project's rules changed (js/ramps.js CHANGES).
  function rampCite(r, links) {
    var tag = H.ramps && H.ramps.CHANGES ? H.cite.changeTag(H.ramps.CHANGES, st.sel) : '';
    return links && links.length ? ' · ' + H.cite.linksTagged(links, tag) : (r && r.cite ? ' · ' + esc(r.cite) : '') + tag;
  }
  // One-time notice above the Tools page when the ramp tables changed edition; dismissed per browser.
  var NOTICE_KEY = 'wvhd:notice:wfop2026';
  function noticeHTML() {
    var cs = H.ramps && H.ramps.CHANGES;
    if (!cs || !cs.length) return '';
    try { if (localStorage.getItem(NOTICE_KEY)) return ''; } catch (e) { /* storage blocked: show it */ }
    var yr = (cs[0].eff || '').slice(0, 4);
    return '<p class="tl-notice" data-tl-notice>Ramp tables updated to the ' + esc(yr) + ' WFOP (from ' + esc(H.cite.dateText(cs[0].eff)) + ') · <a href="#/docs/changes">what changed</a>' +
      '<button type="button" class="tl-notice-x" data-tl-notice-x aria-label="Dismiss">×</button></p>';
  }
  // Which limit binds, e.g. "limit: 0.1 ft/hr night · WFOP 2025 MCK-3 ↗ · day rate 0.2 ft/hr from 07:12".
  function maxLine(m) {
    var G = H.gateContext, r = m.rule || {}, cite = rampCite(r, m.srcLinks), txt;
    if (m.into) return 'No ramp limit here (re-regulated by ' + esc(byCode[m.into] ? byCode[m.into].name : m.into) + ')' + (m.bind === 'min' ? ' · limited by the minimum ' + fmt(m.mf.cfs) + ' cfs · ' + H.cite.of(m.mf, H.cite.minLabel(m.mf).label) : m.bind === 'full' ? ' · limited by full open' : '');
    if (m.waiting) return 'Loading the gauge rating…';
    var rate = m.limit && m.limit.band ? G.rateText(m.limit) + (m.limit.unit !== 'cfs' && m.limit.cfs != null ? ' (≈ ' + fmt(m.limit.cfs) + ' cfs)' : '') + (m.next ? (m.limit.night ? ' night' : ' day') : '') : null;
    var set = r.low || {};
    if (m.bind === 'hour') txt = 'limit: ' + rate + cite;
    else if (m.bind === 'day-ft') txt = 'limit: ≤ ' + (m.dir === 'up' ? set.upDayFt : set.downDayFt) + ' ft/24 h' + cite;
    else if (m.bind === 'day-frac') txt = 'limit: ≤ ' + Math.round((set.downDayFrac || 0.5) * 100) + '%/24 h' + cite;
    else if (m.bind === 'min') txt = 'limited by the minimum ' + fmt(m.mf.cfs) + ' cfs · ' + H.cite.of(m.mf, H.cite.minLabel(m.mf).label);
    else if (m.bind === 'full') txt = 'limited by full open' + (rate ? ' (ramp ' + rate + ')' : m.none ? ' (no published ' + m.dir + '-ramp limit)' : '');
    else txt = m.none ? 'no published ' + m.dir + '-ramp limit' : 'down to 0 cfs';
    if (Math.abs(m.dq) < 0.5) txt = (m.bind === 'min' ? 'Already at the minimum' : m.bind === 'full' ? 'Already fully open' : 'No change allowed') + ' · ' + txt;
    if (m.next && m.bind === 'hour') txt += ' · ' + (m.next.day ? 'day' : 'night') + ' rate ' + G.rateText(m.next.limit) + ' from ' + fHM.format(new Date(m.next.t));
    return '<span class="tl-max">' + txt + '</span>';
  }
  // Under the gate answer: release change → gage height below the dam, ramp limit and time at it, minimum flow.
  function ctxLines(q1) {
    var v = nowVals(), G = H.gateContext;
    if (!G || !v || !v.out || q1 == null) return '';
    var code = st.sel, q0 = v.out.v, r = H.ramps && H.ramps.RULES[code];
    if (Math.abs(q1 - q0) < 0.5) return '<br>Same as the current release';
    var stage = r && r.gage ? stageFor(r.gage) : null, c = G.context(code, q0, q1, Date.now(), stage), out = [];
    var rel = 'Release <b>' + signed(c.dq) + ' cfs</b>';
    if (c.into) out.push(rel + ' · into ' + esc(byCode[c.into] ? byCode[c.into].name : c.into) + ' pool');
    else {
      out.push(rel + (c.gage ? ' → gage <b>' + (c.gage.dh >= 0 ? '+' : '−') + fmt(Math.abs(c.gage.dh), 2) + ' ft</b> (' + esc(c.gage.name) + ' ≈ ' + fmt(c.gage.h0, 2) + ' → ' + fmt(c.gage.h1, 2) + ')' : r && r.gage ? ' → gage …' : ''));
      var L = c.limit;
      if (/^max-/.test(st.gsrc || '')) { /* the Max line above names the limit */ }
      else if (L.none) out.push('No published ' + c.dir + '-ramp limit');
      else {
        var nT = G.rateText(L.night), dT = G.rateText(L.day), tm = c.time && c.time.hours != null ? ' · ≈ ' + G.durText(c.time.hours) + ' at the limit' + (c.time.steps > 1 ? ' (' + c.time.steps + ' steps)' : '') : '';
        out.push('<span class="' + (L.over ? 'warntext' : '') + '" title="' + esc(L.src) + '">' + (c.dir === 'up' ? 'Up' : 'Down') + '-ramp ' + G.rateText(L.now) + ' now' + (nT !== dT && dT ? ' (night ' + nT + ', day ' + dT + ')' : '') + (L.dailyText ? ' · ' + L.dailyText : '') + '</span>' + tm + rampCite(L, L.srcLinks));
      }
    }
    if (c.min && c.min.below) {
      var ml = H.cite.minLabel(c.min);
      out.push('<span class="warntext">Below ' + (/BiOp/.test(ml.label) ? 'BiOp ' : '') + 'minimum ' + fmt(c.min.cfs) + ' cfs' + (ml.period ? ' (' + ml.period + ')' : '') + '</span> · ' + H.cite.of(c.min, ml.label));
    }
    return '<br>' + out.join('<br>');
  }
  function stageFor(site) {
    var c = st.stg[site];
    if (c && c !== 'loading') return c === 'err' ? null : c;
    if (!c) {
      st.stg[site] = 'loading';
      R.load(R.usgsDef(site)).then(function (e) { st.stg[site] = H.ramps.stage({ xs: e.data.xs, ys: e.data.ys }, 0) || 'err'; paint('gate'); }, function () { st.stg[site] = 'err'; paint('gate'); });
    }
    return null;
  }

  // ---- Page ----------------------------------------------------------------------------------------------------
  // Two lines: dams grouped by river (small labels), then the river gauges.
  var PICK_SHORT = { 'Coast Fork / Row': 'Coast Fork', North: 'N Santiam', South: 'S Santiam' };
  function pickerHTML() {
    var btn = function (k, label, title, cls) { return '<button type="button" class="tl-s' + (cls ? ' ' + cls : '') + '" data-tl-site="' + k + '" aria-pressed="' + (k === st.sel) + '" title="' + esc(title) + '">' + esc(label) + '</button>'; };
    var dams = '', gauges = '';
    PICK.forEach(function (v) {
      v[1].forEach(function (r) {
        if (r[1].length) dams += '<span class="tl-pgw"><span class="tl-grp">' + esc(PICK_SHORT[r[0]] || r[0]) + '</span><span class="tl-pg">' + r[1].map(function (c) { return btn(c, c, byCode[c].name); }).join('') + '</span></span>';
        r[2].forEach(function (sh) { var s = H.stations.filter(function (x) { return x.short === sh; })[0]; if (s) gauges += btn(sh, sh.charAt(0) + sh.slice(1).toLowerCase(), s.name, 'g'); });
      });
    });
    return '<nav class="tl-sites" aria-label="Site"><div class="tl-prow">' + dams + '</div><div class="tl-prow"><span class="tl-pgw"><span class="tl-grp">Gauges</span><span class="tl-pg">' + gauges + '</span></span></div></nav>';
  }
  // ---- Groups and folding cards ---------------------------------------------------------------------------------
  // Cards sit in three groups (Storage, Releases · gates, Downstream). Each folds to its header line with its key result;
  // open ones are remembered per browser (all folded at first).
  var FOLD_KEY = 'wvhd:tools-open';
  function grp(title, inner) { return '<section class="tl-grp2"><h2 class="tl-gh">' + title + '</h2>' + inner + '</section>'; }
  function foldMap() { var m = null; try { m = JSON.parse(root.localStorage.getItem(FOLD_KEY) || 'null'); } catch (e) { m = null; } return m && typeof m === 'object' ? m : {}; }
  function foldId(c) { return c.getAttribute('data-tl-card') || (c.hasAttribute('data-tm') ? 'tm' : c.id) || ''; }
  // Every card in the grid: the header is the toggle (caret, key result), the rest shows only when open.
  function foldSetup() {
    var m = foldMap();
    Array.prototype.forEach.call(st.el.querySelectorAll('[data-tl-grid] .tl-card'), function (c) {
      var h = c.querySelector('.tl-h'), id = foldId(c); if (!h || !id) return;
      if (!h.querySelector('.tl-car')) { h.insertAdjacentHTML('afterbegin', '<span class="tl-car" aria-hidden="true"></span>'); h.insertAdjacentHTML('beforeend', '<span class="tl-key mono" data-tl-key></span>'); }
      h.setAttribute('role', 'button'); h.setAttribute('tabindex', '0');
      foldSet(c, !!m[id], false);
    });
  }
  function foldSet(c, open, save) {
    c.classList.toggle('folded', !open);
    var h = c.querySelector('.tl-h'); if (h) h.setAttribute('aria-expanded', String(open));
    if (save) { var m = foldMap(); m[foldId(c)] = open; try { root.localStorage.setItem(FOLD_KEY, JSON.stringify(m)); } catch (e) { /* not remembered */ } }
    if (open && c.hasAttribute('data-tm')) ttFill();
  }
  function foldToggle(h) { var c = h.closest('.tl-card'); if (c) foldSet(c, c.classList.contains('folded'), true); }
  function cardOf(k) { return card(k, C[k].title, C[k].info(), C[k].body(), C[k].xs, false); }
  // ---- Travel times (js/travelmap.js; hours from the routing fit), collapsed by default ----
  var TT_GO = 'wvhd:tools-tt-go', tt = { html: null, busy: false, err: false };
  function ttHTML() {
    if (!H.travelMap || !H.routing) return '';
    return '<section class="tl-card tm-card" data-tm><div class="tl-h"><h3>Travel times</h3><span class="tl-tag mono">dams → Salem, hours</span></div><div class="tm-body" data-tm-body>' +
      (tt.html || '<p class="na">' + (tt.err ? 'Routing tables did not load.' : 'Loading…') + '</p>') + '</div></section>';
  }
  function ttFill() {
    var d = st.el && st.el.querySelector('[data-tm]');
    if (!d || d.classList.contains('folded')) return;
    if (tt.html) { var b = d.querySelector('[data-tm-body]'); if (b.innerHTML !== tt.html) b.innerHTML = tt.html; return; }
    if (tt.busy || tt.err) return;
    tt.busy = true;
    Promise.all([H.routing.load(), H.http.fetchJson('data/routing/distances.json', {}, 15000, 1).then(null, function () { return null; })]).then(function (r) {
      tt.busy = false; tt.html = H.travelMap.html(H.routing.getParams() || r[0], r[1]); ttFill();
    }, function () { tt.busy = false; tt.err = true; var b = st.el.querySelector('[data-tm-body]'); if (b) b.innerHTML = '<p class="na">Routing tables did not load.</p>'; });
  }
  // Arriving from a "travel times" link: open River and the card, and bring it into view.
  function ttGo() {
    var go = false; try { go = root.sessionStorage.getItem(TT_GO) === '1'; root.sessionStorage.removeItem(TT_GO); } catch (e) { go = false; }
    var d = go && st.el && st.el.querySelector('[data-tm]');
    if (!d) return;
    foldSet(d, true, true);
    if (d.scrollIntoView) d.scrollIntoView({ block: 'start' });
  }
  // Rating cards on the page (the free spillway is the gate card's last tab).
  var DAM_CARDS = ['gate', 'gauge', 'stor'];
  function render() {
    if (!st.el) return;
    var cards = isDam() ? DAM_CARDS : ['gauge'], body;
    if (isDam()) {
      body = '<div class="tl-cols" data-tl-grid><div class="tl-col">' + grp('Storage', cardOf('stor') + '<div data-calc-slot="whatif"></div><div data-calc-slot="plan"></div><div data-calc-slot="vol"></div>') + '</div>' +
        '<div class="tl-col">' + grp('Releases · gates', cardOf('gate')) + grp('Downstream', cardOf('gauge') + ttHTML()) + '</div></div><div class="tl-calc" data-tl-calc hidden></div>';
    } else body = '<div class="tl-cols one" data-tl-grid><div class="tl-col">' + grp('Downstream', cardOf('gauge') + ttHTML()) + '</div></div>';
    st.el.querySelector('.view-body').innerHTML = noticeHTML() + pickerHTML() + '<div data-tl-now>' + nowLine() + '</div>' + body;
    cards.forEach(paint);
    if (isDam() && C.spill.def()) rating(C.spill.def(), 'gate');   // the "Spillway (free)" tab answers at once
    ttFill(); ttGo();
    var cv = st.el.querySelector('[data-tl-calc]');
    if (cv && H.views.calc && H.views.calc.mount) H.views.calc.mount(cv, st.sel, st.el.querySelector('[data-tl-grid]'));
    foldSetup(); cards.forEach(paintKey);
  }
  // The key result in a folded card's header: the card's answer as one short line.
  function paintKey(k) {
    var el = st.el && st.el.querySelector('[data-tl-card="' + k + '"]'), key = el && el.querySelector('[data-tl-key]'), a = el && el.querySelector('[data-tl-ans] .tl-a');
    if (!key) return;
    var t = a ? a.textContent.replace(/\s+/g, ' ').trim() : '';
    key.textContent = t.length > 48 ? t.slice(0, 47) + '…' : t; key.classList.toggle('na', !!(a && a.classList.contains('na')));
  }
  // The rating date once, in the now line, when a saved copy (data/ref) is in use.
  function paintSaved() {
    var at = null; Object.keys(st.saved).forEach(function (k) { if (st.saved[k] != null) at = at == null ? st.saved[k] : Math.min(at, st.saved[k]); });
    var el = st.el && st.el.querySelector('[data-tl-saved]');
    if (el) el.textContent = at == null ? '' : ' · ratings saved ' + fMD.format(new Date(at));
  }
  // Answer, sub-lines, tag and any open graph / table of one card, in place.
  function paint(k) {
    var el = st.el && st.el.querySelector('[data-tl-card="' + k + '"]');
    if (!el || !C[k]) return;
    var r = C[k].calc() || {}, ans = el.querySelector('[data-tl-ans]'), tag = el.querySelector('[data-tl-tag]'), xb = el.querySelector('[data-tl-xbox]');
    ans.innerHTML = (r.html ? '<p class="tl-a">' + r.html + '</p>' : r.msg ? '<p class="tl-a na">' + esc(r.msg) + '</p>' : '') + (r.sub ? '<p class="tl-sub">' + r.sub + '</p>' : '');
    paintKey(k);
    var sv = savedTag(r.ents || []); st.saved[k] = sv ? Math.min.apply(null, (r.ents || []).filter(function (e) { return e && e.saved && e.saved.at; }).map(function (e) { return e.saved.at; })) : null;
    tag.textContent = r.tag || '';
    paintSaved();
    if (r.fill && st.in[r.fill[0]] == null) { var fi = el.querySelector('[data-tl-in="' + r.fill[0] + '"]'); if (fi && fi.value === '' && document.activeElement !== fi) fi.value = r.fill[1]; }
    st.res = st.res || {}; st.res[k] = r;
    var open = (C[k].xs || []).filter(function (x) { return st.open[k + '|' + x]; });
    xb.innerHTML = r.d && open.length ? open.map(function (x) { return '<div class="tl-x">' + C[k][x](r) + '</div>'; }).join('') : '';
    el.querySelectorAll('[data-tl-x]').forEach(function (b) { var on = !!st.open[b.getAttribute('data-tl-x')]; b.setAttribute('aria-pressed', on); b.textContent = (on ? 'Hide ' : 'Show ') + b.getAttribute('data-tl-x').split('|')[1]; });
    scrollHl(xb);
  }
  // After typing a pool: the "live …" button beside the field (added / removed in place, the field is not rebuilt).
  function poolLiveBtn(inpEl) {
    var old = inpEl.parentNode.querySelector('[data-tl-pool-live]'), v = nowVals(), live = v && v.pool ? v.pool.v : null;
    if (old) { if (old.previousSibling && old.previousSibling.nodeType === 3) old.previousSibling.remove(); old.remove(); }
    if (st.pool == null || live == null) return;
    inpEl.insertAdjacentHTML('afterend', ' <button type="button" class="tl-b" data-tl-pool-live title="Back to the live pool">live ' + fmt(live, 2) + '</button>');
  }
  // Pool for the cards: null = live. Repaints the now line and the cards that use it.
  function setPool(v) {
    st.pool = v;
    var n = st.el && st.el.querySelector('[data-tl-now]'); if (n) { n.innerHTML = nowLine(); paintSaved(); }
    ['gate', 'stor'].forEach(paint);
  }
  function rebody(k) { var el = st.el.querySelector('[data-tl-card="' + k + '"] [data-tl-body]'); if (el) el.innerHTML = C[k].body(); paint(k); }
  function select(k) {
    st.sel = k; st.in = {}; st.gq = null; st.gop = null; st.gsrc = null; st.gkey = null; st.pool = null; st.gsite = null; st.gn = 1; st.saved = {};
    try { root.localStorage.setItem(KEY, k); } catch (e) { /* storage blocked */ }
    if (history.replaceState) history.replaceState(null, '', '#/tools?s=' + k);
    render();
  }
  function readSel() {
    var m = /[?&]s=([A-Za-z]+)/.exec(location.hash), k = m ? m[1].toUpperCase() : null, ok = function (x) { return x && (byCode[x] || H.stations.some(function (s) { return s.short === x; })); };
    if (!ok(k)) { try { k = root.localStorage.getItem(KEY); } catch (e) { k = null; } }
    return ok(k) ? k : 'LOP';
  }
  function bind() {
    // a card's header line opens / folds it (not its "i" or other controls); Enter / Space too
    st.el.addEventListener('click', function (e) {
      var h = e.target.closest && e.target.closest('[data-tl-grid] .tl-card > .tl-h');
      if (h && !e.target.closest('button, a, input, select, label, [tabindex]:not(.tl-h)')) foldToggle(h);
    });
    st.el.addEventListener('keydown', function (e) {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[data-tl-grid] .tl-card > .tl-h')) { e.preventDefault(); foldToggle(e.target); }
    });
    document.addEventListener('hydro:route', function (e) { if (e.detail && e.detail.route === 'tools') ttGo(); });
    st.el.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('[data-tl-notice-x]')) {
        try { localStorage.setItem(NOTICE_KEY, String(Date.now())); } catch (er) { /* not remembered */ }
        var nb = st.el.querySelector('[data-tl-notice]'); if (nb) nb.remove();
        return;
      }
      var b = e.target.closest ? e.target.closest('button') : null;
      if (!b) return;
      var a;
      if ((a = b.getAttribute('data-tl-site'))) select(a);
      else if (b.hasAttribute('data-tl-pool-live')) setPool(null);
      else if ((a = b.getAttribute('data-tl-x'))) { st.open[a] = !st.open[a]; paint(a.split('|')[0]); }
      else if ((a = b.getAttribute('data-tl-seg'))) {
        var p = a.split('|');
        if (p[0] === 'gkey') { st.gkey = p[1]; st.gn = 1; rebody('gate'); }
        else if (p[0] === 'gmode') { st.gmode = p[1]; st.gsrc = null; rebody('gate'); }
        else { st.in[p[0]] = p[1]; delete st.in[p[0] === 'stMode' ? 'stE' : 'gaH']; rebody(p[0] === 'stMode' ? 'stor' : 'gauge'); }
      } else if ((a = b.getAttribute('data-tl-gmatch'))) {
        var v = nowVals(), q = v && (a === 'in' ? v.inn : v.out);
        if (/^max-/.test(a) && v && v.out) q = v.out;
        if (q) { st.gmode = 'flow'; st.gq = Math.round(q.v); st.gsrc = a; if (st.gkey === 'spillFree') st.gkey = null; if (st.pool != null) setPool(null); rebody('gate'); }
      } else if ((a = b.getAttribute('data-tl-csv'))) {
        var k = b.closest('[data-tl-card]').getAttribute('data-tl-card'), r = st.res && st.res[k];
        if (r && r.d) { var t = C[k].csv(r); download(a, t[0], t[1]); }
      }
    });
    st.el.addEventListener('input', function (e) {
      if (e.target.hasAttribute && e.target.hasAttribute('data-tl-pool')) { var pv = +String(e.target.value).replace(/,/g, ''); st.pool = e.target.value.trim() === '' || !isFinite(pv) ? null : pv; e.target.classList.toggle('typed', st.pool != null); ['gate', 'stor'].forEach(paint); return; }
      var id = e.target.getAttribute && e.target.getAttribute('data-tl-in');
      if (!id) return;
      var card = e.target.closest('[data-tl-card]'), k = card && card.getAttribute('data-tl-card');
      if (id === 'gq') { st.gq = e.target.value; st.gsrc = null; } else if (id === 'gop') st.gop = e.target.value;
      else if (id === 'gn') st.gn = Math.max(1, Math.round(+e.target.value || 1));
      st.in[id] = e.target.value;
      if (k) paint(k);
    });
    st.el.addEventListener('change', function (e) {
      if (e.target.hasAttribute && e.target.hasAttribute('data-tl-pool')) { poolLiveBtn(e.target); return; }   // done typing: "live …" to go back
      if (e.target.getAttribute && e.target.getAttribute('data-tl-sel') === 'gsite') { st.gsite = e.target.value; delete st.in.gaH; rebody('gauge'); }
    });
    // New live values: the now line and the cards' prefilled values (fields the user typed keep their value).
    document.addEventListener('hydro:data', function () {
      if (!st.el || st.el.hidden) return;
      var n = st.el.querySelector('[data-tl-now]'), pf = n && n.querySelector('[data-tl-pool]');
      if (n && document.activeElement !== pf) { n.innerHTML = nowLine(); paintSaved(); }
      (isDam() ? DAM_CARDS : ['gauge']).forEach(function (k) { var ae = document.activeElement; if (!(ae && ae.closest && ae.closest('[data-tl-card="' + k + '"]'))) rebody(k); });
    });
  }

  H.views.tools = { title: 'Tools', render: function (el) { st.el = el; st.sel = readSel(); bind(); render(); },
    _st: st, _PICK: PICK, _gaugeSite: gaugeSite, _C: C };
  // Other views link to a USGS rating: select its gauge card.
  H.tables = { openUsgs: function (site) { location.hash = '#/tools'; var s = stBySite[site]; if (s) select(s.short); else { st.gsite = site; if (st.el) rebody('gauge'); } } };
})(typeof self !== 'undefined' ? self : this);

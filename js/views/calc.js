/*
 * Planner cards on the Tools page (#/tools): level at a time, target by a time, volume · flow · time. Math in js/drawdown.js; elevation–storage
 * from the published CWMS rating (js/ratings.js, cached 7 days); current pool, outflow and
 * computed inflow from HYDRO.live; rule curve from CWMS for the planning window; minimum outflow
 * prefilled from the BiOp table (js/minflows.js).
 * PLANNING AID — verify against the water control manual and current operating orders.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO, R = H.ratings, D = H.drawdown;
  H.views = H.views || {};

  var TZ = 'America/Los_Angeles';
  var HOUR = 3600 * 1000, DAY = 24 * HOUR;
  var byCode = {};
  H.projects.forEach(function (p) { byCode[p.code] = p; });

  var st = { el: null, code: 'LOP', rating: null, ratingInfo: null, ratingErr: null, token: 0, rule: null, plan: null, qminEdited: false, qminTok: 0 };

  // ---- Formatting ------------------------------------------------------------

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n, d) { return n == null || !isFinite(n) ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }
  var fStamp = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  function stamp(t) { return t == null ? '—' : fStamp.format(new Date(t)); }
  var fParts = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  function wall(t) { var o = {}; fParts.formatToParts(new Date(t)).forEach(function (p) { o[p.type] = p.value; }); return o.year + '-' + o.month + '-' + o.day + 'T' + (o.hour === '24' ? '00' : o.hour) + ':' + o.minute; }
  // "YYYY-MM-DDTHH:MM" read as Pacific wall-clock time -> epoch ms (null if invalid).
  function pacific(str) {
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(str || '');
    if (!m) return null;
    for (var off = 7; off <= 8; off++) {
      var t = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4] + off, +m[5]);
      if (wall(t) === m[0].slice(0, 16)) return t;
    }
    return null;
  }
  function val(id) { var el = st.el.querySelector('#' + id); return el ? el.value.trim() : ''; }
  function numv(id) { var v = val(id).replace(/,/g, ''); return v === '' || !isFinite(+v) ? null : +v; }

  // ---- Live values -----------------------------------------------------------

  function live(code) {
    var p = byCode[code], snap = H.live && H.live.snap, d = snap && snap.projects[p.id];
    var L = function (k) { return d && H.latest(d[k]); };
    var pool = d && H.latest(d.pool || d.elev), out = d && H.latest(d.outNow || d.out);   // USACE, carried on by USGS gages when it lags
    return { elev: pool, out: out, inflow: L('inflow'), inflowEst: inflowEstimate(d && d.inflow), rule: d && d.rule };
  }

  // "<name> now: pool … · outflow … · computed inflow …", each value followed by its source link.
  function liveLine(p, lv) {
    var S = function (k) { return H.srcLink && p.series[k] ? H.srcLink({ cwms: p.series[k].name, unit: p.series[k].unit }) : ''; };
    return esc(p.name) + ' now: pool ' + (lv.elev ? fmt(lv.elev.v, 2) + ' ft' : '—') + S('elev') + ' · outflow ' + (lv.out ? fmt(lv.out.v) + ' cfs' : '—') + S('out') +
      ' · computed inflow ' + (lv.inflow ? fmt(lv.inflow.v) + ' cfs' : '—') + S('inflow') + (lv.elev ? ' · ' + esc(stamp(lv.elev.t)) : '');
  }

  /*
   * Inflow to plan with. USACE "computed inflow" is outflow + storage change, so pool-reading noise
   * swings single values by hundreds of cfs (even below zero on small reservoirs such as Blue River).
   * Use the mean of the last 24 h of it, never below 0. Returns { v, n, latest, t } or null.
   */
  function inflowEstimate(s) {
    if (!s || !s.t || !s.t.length) return null;
    var tEnd = s.t[s.t.length - 1], sum = 0, n = 0;
    for (var i = s.t.length - 1; i >= 0 && s.t[i] > tEnd - 24 * HOUR; i--) { sum += s.v[i]; n++; }
    return { v: Math.max(0, Math.round(sum / n)), n: n, latest: s.v[s.v.length - 1], t: tEnd };
  }

  // ---- Rating ------------------------------------------------------------------

  function loadRating() {
    var tok = ++st.token, def = R.cwmsDefs('storage', st.code)[0];
    st.rating = null; st.ratingErr = null; st.ratingInfo = null;
    renderRating();
    st.ratingP = R.load(def).then(function (e) {
      if (tok !== st.token) return;
      var d = e.data;
      if (d.kind !== '1d') throw new Error('unexpected rating shape');
      if (d.units && !/^ft;ac-ft$/i.test(d.units)) throw new Error('rating units are ' + d.units + ', expected ft;ac-ft');
      st.rating = D.makeRating(d.xs, d.ys);
      st.ratingInfo = { id: def.id, effective: d.effective, n: d.xs.length, url: e.url, saved: e.saved || null };
      renderRating();
      updateDir();
      fillQmin(false);   // the high / low level is judged on storage
    }).catch(function (err) {
      if (tok !== st.token) return;
      st.ratingErr = err.message || 'failed';
      renderRating();
    });
  }

  // The rating's state as the card's corner tag: "saved Dec 4" offline, an error, or nothing.
  function renderRating() {
    var el = st.el && st.el.querySelector('#dd-rating');
    if (!el) return;
    if (st.ratingErr) { el.textContent = 'table unavailable'; el.title = st.ratingErr; return; }
    if (!st.rating) { el.textContent = 'loading…'; return; }
    var i = st.ratingInfo;
    el.textContent = i.saved && i.saved.at ? 'saved ' + new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric' }).format(new Date(i.saved.at)) : '';
    el.title = i.id + ' · ' + i.n + ' points';
  }

  // ---- Layout ------------------------------------------------------------------

  // sz: 'n' (a number, ~10 ch), 'dt' (date-time), 'list' (a list of flows), 'sel' (a select); none = full width.
  function field(id, label, attrs, hint, sz) {
    return '<label class="field dd-f' + (sz ? ' dd-' + sz : '') + '"><span class="field-label">' + label + '</span><input id="' + id + '" ' + (attrs || 'inputmode="decimal"') + '>' +
      (hint ? '<span class="dd-hint">' + hint + '</span>' : '') + '</label>';
  }
  function sel(id, label, options, sz) { return '<label class="field dd-f dd-' + (sz || 'sel') + '"><span class="field-label">' + label + '</span><select id="' + id + '">' + options + '</select></label>'; }
  // A row of fields under one group name (Start, Target, Flows, Limits…).
  function row(name, inner) { return '<div class="dd-row"><span class="dd-rl">' + name + '</span><div class="dd-fs">' + inner + '</div></div>'; }
  function more(inner) { return '<details class="dd-more"><summary>More options</summary><div class="dd-rows">' + inner + '</div></details>'; }

  // Planner cards for the Tools page (#/tools): level at a time, target by a time, volume · flow · time. Primary inputs
  // on the card; the rest under "More inputs"; method and sources in the card's "i" tooltip.
  var CARDS = [['whatif', 'Level at a time'], ['plan', 'Target by a time'], ['vol', 'Volume · flow · time']];
  function cardHead(title, info, extra) {
    return '<div class="tl-h"><h3>' + title + '</h3>' + (H.cite ? H.cite.info(esc(info) + citesFor(st.code), 'About ' + title) : '') + (extra || '<span class="tl-tag mono"></span>') + '</div>';
  }
  // Citation links (ramp rule, minimum flow) for the planner popovers; links where the source records carry a url.
  function citesFor(code) {
    if (!H.cite) return '';
    var r = H.ramps && H.ramps.RULES && H.ramps.RULES[code], rr = r && r.unrestricted ? H.ramps.RULES[r.below] : r, m = H.minflows && H.minflows.projectMin ? H.minflows.projectMin(code, Date.now()) : null, out = [];
    if (rr && rr.cite) out.push('Ramp limits: ' + (H.ramps.LINKS && H.ramps.LINKS[r.unrestricted ? r.below : code] ? H.cite.links(H.ramps.LINKS[r.unrestricted ? r.below : code]) : H.cite.esc(rr.cite)));
    if (m && m.cfs > 0) out.push('Minimum flow: ' + H.cite.of(m, (m.src || '').replace(/ \(row from.*$/, '')));
    return out.length ? '<br>' + out.join('<br>') : '';
  }
  // The minimum's citation after a below-minimum warning: "· 2024 BiOp Table 2.3-5 ↗" (a link where the record has a url).
  function minCite(t) {
    var m = H.minflows && H.minflows.projectMin ? H.minflows.projectMin(st.code, t) : null;
    if (!m || !(m.cfs > 0) || !H.cite) return '';
    var ml = H.cite.minLabel(m);
    return ' <span class="dd-cite">' + fmt(m.cfs) + ' cfs' + (ml.period ? ' (' + esc(ml.period) + ')' : '') + ' · ' + H.cite.of(m, ml.label) + '</span>';
  }
  function moreIn(inner) { return '<details class="dd-more tl-more"><summary>More inputs</summary><div class="dd-rows">' + inner + '</div></details>'; }

  function render() {
    var lv = live(st.code), rf = rulesFor(st.code), rd = rampDefaults(st.code, 'cfs');
    var now = Date.now(), start = Math.ceil(now / HOUR) * HOUR, nowQ = wall(Math.floor(now / (15 * 60000)) * 15 * 60000);
    var poolV = lv.elev ? lv.elev.v.toFixed(2) : '';
    st.root.innerHTML =
      // Level at a time (what-if)
      '<section class="tl-card dd-card" id="calc-whatif">' + cardHead('Level at a time', 'Pool at a chosen time if these flows are held (lists give one answer per combination). Storage steps through the CWMS elevation–storage table; optional ramp at the published limits (night rate) and NWRFC inflow.', '<span class="tl-tag mono" id="dd-rating"></span>') +
      '<div class="tl-in">' + field('w-t1', 'At', 'type="datetime-local" step="900" value="' + wall(start + 2 * DAY) + '"', '', 'dt') +
        field('w-in', 'In (cfs)', 'inputmode="decimal" value="' + (lv.inflowEst ? lv.inflowEst.v : '') + '"', '', 'n') +
        field('w-out', 'Out (cfs)', 'inputmode="decimal" placeholder="1500, 2000" value="' + (lv.out ? Math.round(lv.out.v) : '') + '"', '', 'list') + '</div>' +
      moreIn(row('Start', field('w-e0', 'Pool ft', 'inputmode="decimal" value="' + poolV + '"', '', 'n') +
          field('w-t0', 'Time', 'type="datetime-local" step="900" value="' + nowQ + '"', '', 'dt') + field('w-hr', 'or hours', 'inputmode="decimal" placeholder="—"', '', 'n')) +
        row('Release', '<label class="field dd-f dd-chk dd-fw"><span><input type="checkbox" id="w-ramp"> ramp from the current outflow at the published limits</span>' +
          '<span class="dd-hint" id="w-ramp-src">' + (rf ? esc(rf.cite) + ', night rate' : FEEDS_INTO[st.code] ? 'no limit of its own: step change' : 'no published rule: step change') + '</span></label>' +
          field('w-q0', 'Outflow now cfs', 'inputmode="decimal" value="' + (lv.out ? Math.round(lv.out.v) : '') + '"', '', 'n')) +
        row('Inflow', '<label class="field dd-f dd-chk dd-fw"><span><input type="checkbox" id="w-fc"> move toward the NWRFC forecast</span></label>' +
          '<label class="field dd-f dd-chk dd-fw"><span><input type="checkbox" id="w-rec" checked> after a storm, add a line with the inflow receding</span></label>')) +
      '<div class="dd-actions"><button type="button" class="btn" id="w-go">Project pool</button> <button type="button" class="tl-b" id="w-cur">Use now</button> <span class="dd-hint" id="w-cur-msg"></span></div>' +
      '<div class="dd-out" id="w-out-box" aria-live="polite"></div></section>' +

      // Target by a time (planner)
      '<section class="tl-card dd-card" id="calc-plan">' + cardHead('Target by a time', 'Ramp-limited release that brings the pool to a target by a time (drawdown or fill); or, with “When”, when the target is reached at the current rate. Ramp limits from js/ramps.js (WFOP 2025 / SEIS); minimum outflow from the 2024 BiOp; rule curve and published targets from CWMS.') +
      '<div class="tl-in">' + field('c2-tv', 'Target', 'inputmode="decimal"', '', 'n') +
        sel('c2-tk', 'Unit', '<option value="elev">ft</option><option value="stor">ac-ft</option>', 'sel') +
        field('c2-t1', 'By', 'type="datetime-local" step="900" value="' + wall(start + 2 * DAY) + '"', '', 'dt') + '</div>' +
      '<div class="tl-in">' + sel('c2-tsrc', 'From', '<option value="rule">Rule curve</option><option value="interim" disabled>Published target (loading…)</option><option value="limit">Lower of the two</option>', 'selw') +
        '<div class="field dd-f dd-btnf"><span class="field-label">&nbsp;</span><button type="button" class="tl-b" id="c2-rule">Set target</button></div></div>' +
      '<span class="dd-hint dd-fw" id="c2-rule-msg"></span>' +
      moreIn(row('Start', field('c2-e0', 'Pool ft', 'inputmode="decimal" value="' + poolV + '"', '', 'n') +
          field('c2-t0', 'Time', 'type="datetime-local" step="900" value="' + wall(start) + '"', '', 'dt') +
          field('c2-q0', 'Outflow now cfs', 'inputmode="decimal" value="' + (lv.out ? Math.round(lv.out.v) : '') + '"', '', 'n')) +
        row('Inflow', sel('c2-im', 'Type', '<option value="const">Constant</option><option value="series">Hourly series (paste)</option>', 'sel') +
          field('c2-ic', 'cfs', 'inputmode="decimal" value="' + (lv.inflowEst ? lv.inflowEst.v : '') + '"', lv.inflowEst ? '24-h mean now' : '', 'n') +
          '<label class="field dd-f dd-fw" id="c2-is-wrap" hidden><span class="field-label">Hourly inflow (cfs), one value per line from the start time</span><textarea id="c2-is" rows="4" placeholder="900&#10;920&#10;950"></textarea></label>') +
        row('Limits', field('c2-ru', '<span class="dd-ru-l">Ramp up cfs/hr</span>', 'inputmode="decimal" value="' + rd.up + '"', '', 'n') +
          field('c2-rd', '<span class="dd-rd-l">Ramp down cfs/hr</span>', 'inputmode="decimal" value="' + rd.down + '"', '', 'n') +
          '<label class="field dd-f dd-n"><span class="field-label">Min out cfs</span><input id="c2-qmin" inputmode="decimal" placeholder="none"><span class="dd-hint" id="c2-qmin-src">blank = none</span></label>' +
          field('c2-qmax', 'Max out cfs', 'inputmode="decimal" placeholder="none"', '', 'n') +
          '<span class="dd-hint dd-fw" id="c2-ramp-src">' + rd.src + '</span>') +
        row('Ramps', sel('c2-rmode', 'Ramp limits in', '<option value="cfs">Flow (cfs per hour)</option><option value="stage"' + (RAMP_GAGE[st.code] ? '' : ' disabled') + '>Gage height (ft per hour)' + (RAMP_GAGE[st.code] ? ' · ' + RAMP_GAGE[st.code].name.split(' · ')[0] : st.code === 'FRN' ? ' · FRNO not published' : ' · no gage set') + '</option>' +
          '<option value="rules"' + (rf ? '' : ' disabled') + '>Published rules (flow-dependent)' + (rf ? ' · ' + esc(rf.cite) : ' · none at this dam') + '</option>', 'sel') + stageFields()) +
        row('Ending', field('c2-qe', 'Ending outflow cfs', 'inputmode="decimal" placeholder="= inflow"', '', 'n')) +
        row('Steps', sel('c2-dt', 'Time step', '<option value="1">1 hr</option><option value="0.5">30 min</option><option value="0.25">15 min</option>', 'sel') +
          sel('c2-rt', 'Round plateau to', '<option value="">No rounding</option><option value="25">25 cfs</option><option value="50">50 cfs</option><option value="100">100 cfs</option>', 'sel')) +
        gateFields()) +
      '<div class="dd-actions"><button type="button" class="btn" id="c2-go">' + PLAN_LABEL[null] + '</button> <button type="button" class="tl-b" id="c2-when" title="Outflow and inflow held: when is the target reached?">When?</button> <button type="button" class="tl-b" id="c2-cur">Use now</button> <span class="dd-hint" id="c2-cur-msg"></span></div>' +
      '<div class="dd-out" id="c2-out-box" aria-live="polite"></div></section>' +

      // Volume · flow · time
      '<section class="tl-card dd-card" id="calc-vol">' + cardHead('Volume · flow · time', 'Any two of volume, net flow and duration give the third (1 cfs for 1 day = 1.9835 ac-ft); with a start pool, the pool change through the elevation–storage table.') +
      '<div class="tl-in">' + field('c1-vol', 'Volume (ac-ft)', 'inputmode="decimal" placeholder="—"', '', 'n') + field('c1-net', 'Net out (cfs)', 'inputmode="decimal" placeholder="out − in"', '', 'n') +
        field('c1-hr', 'Hours', 'inputmode="decimal"', '', 'n') + '</div>' +
      moreIn(row('Flow', field('c1-out', 'or Outflow', 'inputmode="decimal"', '', 'n') + field('c1-in', 'Inflow', 'inputmode="decimal"', '', 'n')) +
        row('Time', field('c1-t1', 'or Until', 'type="datetime-local" step="900"', '', 'dt') + field('c1-t0', 'From', 'type="datetime-local" step="900" value="' + nowQ + '"', '', 'dt')) +
        row('Pool', field('c1-e0', 'Start ft', 'inputmode="decimal" value="' + poolV + '"', '', 'n'))) +
      '<div class="dd-actions"><button type="button" class="btn" id="c1-go">Calculate</button> <button type="button" class="tl-b" id="c1-cur">Use now</button> <span class="dd-hint" id="c1-cur-msg"></span></div>' +
      '<div class="dd-out" id="c1-out-box" aria-live="polite"></div></section>';
    renderRating();
    updateDir();
    fillQmin(false);
  }
  // A result: the one-line answer, everything else (summary, steps, charts, schedule) behind "Show details".
  function fold(h) {
    var i = h.indexOf('</p>');
    if (i < 0 || i + 4 >= h.length) return h;
    return h.slice(0, i + 4) + '<details class="tl-more tl-res"><summary>Show graph · table</summary>' + h.slice(i + 4) + '</details>';
  }

  // ---- Direction: drawdown or fill (button label follows the entered target) ----------

  var PLAN_LABEL = { drawdown: 'Plan drawdown', fill: 'Plan fill', hold: 'Plan hold', 'null': 'Plan drawdown / fill' };
  // 'drawdown' | 'fill' | 'hold' from the current elevation and the target, or null when either is missing.
  function planDir() {
    var e0 = numv('c2-e0'), tv = numv('c2-tv');
    if (e0 == null || tv == null) return null;
    if (val('c2-tk') !== 'stor') return D.direction(e0, tv, 0.005);
    if (!st.rating) return null;
    try { return D.direction(st.rating.stor(e0), tv, 1); } catch (e) { return null; }
  }
  function updateDir() {
    var b = st.el && st.el.querySelector('#c2-go');
    if (b) b.textContent = PLAN_LABEL[planDir()];
  }

  // ---- Ramp defaults (js/ramps.js) ----------------------------------------------------
  // H.ramps.get(code) -> { up, down, unit: 'cfs' | 'ft', src, downDay, ... } or null (peaking dams, which release
  // into a re-regulating reservoir). Defaults where nothing applies: 100 cfs/hr, 0.2 ft/hr. src is HTML for the
  // line under the ramp fields: the citation, the day/night rule, and what is this site's default rather than a
  // published limit.
  var FEEDS_INTO = { LOP: 'DEX', DET: 'BCL', GPR: 'FOS' };
  function rampDefaults(code, unit) {
    var t = H.ramps && typeof H.ramps.get === 'function' ? H.ramps.get(code) : null;
    var def = unit === 'ft' ? 0.2 : 100, u = unit === 'ft' ? 'ft/hr' : 'cfs/hr', below = FEEDS_INTO[code];
    if (!t) return { up: def, down: def, src: below && byCode[below] ? 'No ramp limit of its own; re-regulated by ' + esc(byCode[below].name) + ' (its limits apply below it) · ' + def + ' ' + u + ' is this site’s default' : '' };
    var tu = t.unit || 'cfs';
    if (tu !== unit) return { up: def, down: def, src: 'Published limits are in ' + (tu === 'ft' ? 'ft/hr of gage height' : 'cfs/hr') + ' (' + esc(t.src || '') + '): choose ' + (tu === 'ft' ? '“Gage height”' : '“Flow”') + ' or “Published rules” to use them · ' + def + ' ' + u + ' is this site’s default' };
    var dn = t.downDay != null && t.downDay !== t.down ? 'down ' + t.down + ' ' + u + ' at night, ' + t.downDay + ' by day (the night rate is used; NMFS asks for it all day 1 Jan–31 Mar)' : '';
    return { up: t.up > 0 ? t.up : def, down: t.down > 0 ? t.down : def,
      src: 'Default: ' + esc(t.up > 0 ? t.src || '' : (t.src || '').replace(/; no published up limit/, '')) + (dn ? ' · ' + esc(dn) : '') + (t.up > 0 ? '' : ' · up ' + def + ' ' + u + ' is this site’s default, not a published limit') };
  }
  // Flow-dependent published rules for "Ramp limits in: Published rules" (js/ramps.js model()); null where the dam
  // has none of its own.
  function rulesFor(code) {
    var r = H.ramps && H.ramps.RULES && H.ramps.RULES[code];
    return r && !r.unrestricted && typeof H.ramps.model === 'function' ? r : null;
  }
  function rulesText(code) {
    var r = rulesFor(code), d = r && H.ramps.describe ? H.ramps.describe(code, numv('c2-q0') || 0, null, null) : null;
    if (!r) return '';
    var dl = r.low || {}, daily = [dl.downDayFt ? 'down ≤ ' + dl.downDayFt + ' ft/day' : '', dl.downDayFrac ? 'down ≤ ' + Math.round(dl.downDayFrac * 100) + '%/day' : '', dl.upDayFt ? 'up ≤ ' + dl.upDayFt + ' ft/day' : ''].filter(Boolean);
    return 'Published rules: ' + esc(d ? d.text : '') + ' · planned with the day / night rates by the clock' + (daily.length ? ' and the daily limits (' + daily.join(', ') + ')' : '') + ' · ' + esc(r.src) + (r.note ? ' · ' + esc(r.note) : '');
  }
  // Resolves the js/ramps.js ramp model for the selected dam, with its gage's USGS rating where the rule is in ft.
  // t0 (ms): the plan's start — the limits follow the clock (day / night, daily limits) from it (js/ramps.js timed()).
  function rulesModel(t0) {
    var code = st.code, r = rulesFor(code);
    if (!r) return Promise.reject(new Error('no published ramp rule of its own at ' + byCode[code].name));
    var mk = function (stage) { return H.ramps.timed && t0 != null ? H.ramps.timed(code, stage, 100, t0) : H.ramps.model(code, stage, 100); };
    if (!r.gage) return Promise.resolve(mk(null));
    return R.load(R.usgsDef(r.gage)).then(function (e) {
      var sm = H.ramps.stage({ xs: e.data.xs, ys: e.data.ys }, numv('c2-ro') || 0);
      if (!sm) throw new Error('no rating points for USGS ' + r.gage);
      return mk(sm);
    });
  }
  function setRampMode(mode) {
    var stg = mode === 'stage', rules = mode === 'rules', rdf = rampDefaults(st.code, stg ? 'ft' : 'cfs');
    st.el.querySelectorAll('.dd-stage').forEach(function (el) { el.hidden = !(stg || (rules && rulesFor(st.code).gage)); });
    st.el.querySelector('.dd-ru-l').textContent = 'Max ramp-up (' + (stg ? 'ft' : 'cfs') + '/hr)';
    st.el.querySelector('.dd-rd-l').textContent = 'Max ramp-down (' + (stg ? 'ft' : 'cfs') + '/hr)';
    ['c2-ru', 'c2-rd'].forEach(function (id) { var el = st.el.querySelector('#' + id); el.disabled = rules; el.value = id === 'c2-ru' ? rdf.up : rdf.down; });
    st.el.querySelector('#c2-ramp-src').innerHTML = rules ? rulesText(st.code) : rdf.src;
  }

  // ---- Minimum outflow from the BiOp table (js/minflows.js) ------------------------------

  // Level (high = pool at or above 90% of the rule curve, in storage) as the schedule decides it: from the
  // storage project upstream of a re-regulating dam (DEX <- LOP, BCL <- DET, FOS <- GPR). Resolves true / false /
  // null (unknown: js/minflows.js then uses the higher, conservative level).
  var FEEDS = { DEX: 'LOP', BCL: 'DET', FOS: 'GPR' };
  function minLevel(code, t) {
    var src = FEEDS[code] || code, p = byCode[src], snap = H.live && H.live.snap, d = p && snap && snap.projects[p.id];
    var pool = d && H.latest(d.pool || d.elev), rule = d && d.rule && d.rule.t && d.rule.t.length ? H.interpolate(d.rule, t) : null;
    if (!pool || rule == null) return Promise.resolve(null);
    var useRt = function (rt) { try { return rt.stor(pool.v) >= 0.9 * rt.stor(rule); } catch (e) { return null; } };
    if (src === st.code && st.rating) return Promise.resolve(useRt(st.rating));
    var def = R.cwmsDefs('storage', src)[0];
    if (!def) return Promise.resolve(null);
    return R.load(def).then(function (e) { return e.data && e.data.kind === '1d' ? useRt(D.makeRating(e.data.xs, e.data.ys)) : null; }, function () { return null; });
  }
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  // Short source line, e.g. "BiOp min · Dec · pool ≥ 90% of rule · 1,440 cfs".
  function minSrcText(m, t) {
    if (!m) return 'no published minimum for this project; blank = none';
    if (!m.cfs) return 'no minimum at this dam: ' + m.note;
    var mon = MON[+wall(t).slice(5, 7) - 1];
    var lvl = m.level === 'high' ? ' · pool ≥ 90% of rule' : m.level === 'low' ? ' · pool < 90% of rule' : '';
    var op = m.op && m.biop != null && m.op > m.biop ? ' (project operating min; BiOp ' + fmt(m.biop) + ')' : '';
    return (m.wfop ? 'WFOP min' : m.biop != null ? 'BiOp min' : 'Operating min') + ' · ' + mon + lvl + ' · ' + fmt(m.cfs) + ' cfs' + op;
  }
  // Prefill the min outflow from the BiOp table for the project and the start date. force: overwrite a value the
  // user typed (Use current conditions).
  function fillQmin(force) {
    var M = H.minflows, code = st.code, t = pacific(val('c2-t0')) || Date.now(), tok = ++st.qminTok;
    if (!M || !st.el) return;
    if (force) st.qminEdited = false;
    minLevel(code, t).then(function (high) {
      if (tok !== st.qminTok || code !== st.code || !st.el) return;
      st.qminLevel = { code: code, high: high };
      var m = M.projectMin(code, t, high), el = st.el.querySelector('#c2-qmin'), hint = st.el.querySelector('#c2-qmin-src');
      if (!el) return;
      var text = minSrcText(m, t);
      if (st.qminEdited) {
        hint.innerHTML = 'your value · ' + esc(text) + (m && m.cfs ? ' <button type="button" class="dd-linkbtn" id="c2-qmin-reset">use it</button>' : '');
        return;
      }
      el.value = m && m.cfs ? m.cfs : '';
      hint.innerHTML = esc(text) + (m && H.cite && H.cite.urlOf(m) ? ' · ' + H.cite.of(m) : '');
      hint.title = m ? m.src + (m.note ? '. ' + m.note : '') : '';
    });
  }

  // ---- Ramp limits in gage height (USGS stage–discharge ratings, js/ratings.js) ----------

  // The USGS gage immediately downstream of each dam (where a release reaches a reservoir first, the
  // gage below that next dam). Fern Ridge: FRNO (Long Tom below the dam) has no public USGS gage height /
  // rating set here, so gage-height ramping is not offered there.
  var RAMP_GAGE = {
    HCR: { site: '14145500', name: 'HCRO · MF Willamette abv Salt Crk nr Oakridge', note: 'immediately below Hills Creek Dam' },
    LOP: { site: '14150000', name: 'DEXO · MF Willamette nr Dexter', note: 'Lookout Point releases into Dexter Reservoir; first gage is below Dexter Dam' },
    DEX: { site: '14150000', name: 'DEXO · MF Willamette nr Dexter', note: 'immediately below Dexter Dam' },
    FAL: { site: '14151000', name: 'FALO · Fall Creek blw Winberry Crk nr Fall Creek', note: 'immediately below Fall Creek Dam' },
    CGR: { site: '14159500', name: 'CGRO · SF McKenzie nr Rainbow', note: 'immediately below Cougar Dam' },
    BLU: { site: '14162200', name: 'BLUO · Blue River blw Blue River Dam', note: 'immediately below Blue River Dam' },
    GPR: { site: '14187200', name: 'FOSO · South Santiam at Foster', note: 'Green Peter releases into Foster Lake; first gage is below Foster Dam' },
    COT: { site: '14153500', name: 'COTO · Coast Fork Willamette blw Cottage Grove Dam', note: 'immediately below Cottage Grove Dam' },
    DOR: { site: '14155500', name: 'DORO · Row River nr Cottage Grove', note: 'immediately below Dorena Dam' },
    DET: { site: '14181500', name: 'NIAO · North Santiam at Niagara', note: 'Detroit releases into Big Cliff; first gage is below Big Cliff Dam' },
    BCL: { site: '14181500', name: 'NIAO · North Santiam at Niagara', note: 'a few miles below Big Cliff Dam' },
    FOS: { site: '14187200', name: 'FOSO · South Santiam at Foster', note: 'immediately below Foster Dam' }
  };
  function stageFields() {
    var g = RAMP_GAGE[st.code];
    return '<div class="field dd-f dd-stage dd-wide" hidden><span class="field-label">Gage for the ramp limit</span>' +
      (g ? '<span class="dd-gage mono">' + esc(g.name) + ' · USGS ' + g.site + ' <a href="https://waterdata.usgs.gov/monitoring-location/' + g.site + '/" target="_blank" rel="noopener">↗</a> · <a href="#/tables" data-open-rating="' + g.site + '">table ▸</a></span>' +
        '<span class="dd-hint">' + esc(g.note) + '; its USGS stage–discharge rating converts gage height ↔ flow</span>'
        : '<span class="na">' + (st.code === 'FRN' ? 'FRNO (Long Tom below Fern Ridge Dam): no public USGS gage height or rating is set for it, so ramp limits stay in cfs.' : 'No gage immediately below ' + esc(byCode[st.code].name) + ' is set, so ramp limits stay in cfs.') + '</span>') + '</div>' +
      (g ? '<label class="field dd-f dd-stage" hidden><span class="field-label">Other flow at the gage (cfs)</span><input id="c2-ro" inputmode="decimal" value="0">' +
        '<span class="dd-hint">tributaries between the dam and the gage; gage flow = release + this</span></label>' : '');
  }
  // Resolves null (cfs ramps) or a js/drawdown.js stage model from the chosen gage's rating.
  function stageRating() {
    if (val('c2-rmode') !== 'stage') return Promise.resolve(null);
    var g = RAMP_GAGE[st.code];
    if (!g) return Promise.reject(new Error('no gage immediately below ' + byCode[st.code].name + ' is set'));
    var site = g.site;
    return R.load(R.usgsDef(site)).then(function (e) {
      var d = e.data;
      if (!d.xs || d.xs.length < 2) throw new Error('no rating points for USGS ' + site);
      var src = 'USGS ' + site + ' stage–discharge rating' + (d.ratingId ? ' ' + d.ratingId : '') + (d.shifted ? ', shifts ' + d.shifted : '');
      return D.stageFromRating(d.xs, d.ys, numv('c2-ro'), g.name + ' (USGS ' + site + ')', src);
    });
  }

  // ---- Gate settings (2-D outlet ratings, js/ratings.js) -----------------------------

  // Gated structures only: 2-D ratings with an opening (the free-flow spillway has no gate to set).
  function gateDefs() { return R.cwmsDefs('outlet', st.code).filter(function (d) { return d.o && /Opening/.test(d.id); }); }
  function gateDef() { var k = val('c2-gk'); return gateDefs().filter(function (d) { return d.key === k; })[0] || null; }

  function gateFields() {
    var defs = gateDefs();
    var opts = '<option value="">None (flows only)</option>' + defs.map(function (d) { return '<option value="' + d.key + '">' + esc(d.label) + '</option>'; }).join('');
    return row('Gates', defs.length ?
        '<label class="field dd-f dd-sel"><span class="field-label">Release through</span><select id="c2-gk">' + opts + '</select></label>' +
        field('c2-ph', 'Other release cfs', 'inputmode="decimal" value="0"', 'e.g. powerhouse', 'n') +
        field('c2-gn', 'Gates opened', 'inputmode="numeric" value="1"', 'equally', 'n') +
        '<label class="field dd-f dd-sel"><span class="field-label">Trim during holds at</span><select id="c2-gt"><option value="0.1">0.1 ft drift</option><option value="0.05">0.05 ft drift</option><option value="0.25">0.25 ft drift</option><option value="0.5">0.5 ft drift</option></select></label>' +
        '<span class="dd-hint dd-fw">Published CWMS 2-D ratings (opening × pool elevation → flow); the gate step while ramping comes from the ramp limit; the rating’s flow is per gate unless its name says otherwise.</span>'
      : '<p class="na dd-fw">No gate ratings are catalogued on this site for ' + esc(byCode[st.code].name) + '.</p>');
  }

  // Gate change list under the summary.
  function gateSection(r, gs) {
    if (!r.gate) return '';
    if (r.gate.error) return '<p class="dd-err">Gate rating unavailable (' + esc(r.gate.def.label) + '): ' + esc(r.gate.error) + '</p>';
    var u = esc(r.gate.def.ou || 'ft'), label = esc(r.gate.def.label.replace(/ \(2-D\)$/, ''));
    var per = r.dtHr === 1 ? 'hour' : r.dtHr * 60 + ' min';
    var atMax = gs.rows.filter(function (g) { return g.status === 'max'; }).length, noElev = gs.rows.filter(function (g) { return g.status === 'elev'; }).length;
    var sgn = function (v, d) { return (v > 0 ? '+' : v < 0 ? '−' : '±') + fmt(Math.abs(v), d); };
    var span = function (a, b, d) { return Math.abs(a - b) < 0.005 ? fmt(a, d) : fmt(a, d) + '–' + fmt(b, d); };
    // The gate step is set by the ramp limit, not chosen: report it.
    var rate = function (up) { var v = up ? r.ru : r.rd; if (r.rampLabel) return esc(r.rampLabel); return r.stage ? fmt(v, 2) + ' ft/hr gage height at ' + esc(r.stage.label.split(' (')[0]) : fmt(v) + ' cfs/hr'; };
    var stepLine = function (st2, up) {
      return st2 ? '<li>Ramping ' + (up ? 'up' : 'down') + ' at ' + rate(up) + ': <b>' + (up ? '+' : '−') + span(st2.min, st2.max, 2) + ' ' + u + '</b> of gate per ' + per +
        ' (pool ' + span(st2.eMin, st2.eMax, 2) + ' ft)</li>' : '';
    };
    var items = gs.changes.map(function (c) {
      var row = r.schedule[c.i], g = gs.rows[c.i], qtxt = fmt(g.q) + ' cfs' + (gs.gates > 1 ? ' per gate × ' + gs.gates : '');
      var head = '<li class="dd-g-' + c.kind + '"><b>' + esc(stamp(row.t)) + '</b> — ';
      var tail = (g.status === 'max' ? ' <span class="badge warn">FULL OPENING</span>' : '') + '</li>';
      if (c.kind === 'start') return head + 'set to <b>' + fmt(c.opening, 2) + ' ' + u + '</b> · ' + qtxt + ' at ' + fmt(row.E, 2) + ' ft' + tail;
      if (c.kind === 'trim') return head + 'trim to <b>' + fmt(c.opening, 2) + ' ' + u + '</b> (' + sgn(c.change, 2) + ') · holds ' + qtxt + ' as the pool ' + (c.change > 0 ? 'falls' : 'rises') + ' to ' + fmt(row.E, 2) + ' ft' + tail;
      return head + (c.change > 0 ? 'open' : 'close') + ' to <b>' + fmt(c.opening, 2) + ' ' + u + '</b> (' + sgn(c.change, 2) + ') · ' + qtxt + ' (' + sgn(c.dq / gs.gates, 0) + ' cfs) at ' + fmt(row.E, 2) + ' ft' + tail;
    });
    var nr = gs.changes.filter(function (c) { return c.kind === 'ramp'; }).length, nt = gs.changes.filter(function (c) { return c.kind === 'trim'; }).length;
    return '<h3 class="dd-ch">Gate changes · ' + label + '</h3>' +
      '<p class="hint">Gate step set by the ramp limit: on each ramp step the opening changes by whatever passes that step’s ramp-limited flow change at that step’s pool elevation (' + esc(r.gate.def.id) + ').' +
      (gs.gates > 1 ? ' ' + gs.gates + ' gates opened equally.' : '') + (gs.powerhouse ? ' ' + fmt(gs.powerhouse) + ' cfs released elsewhere.' : '') + '</p>' +
      '<ul class="dd-gstep">' + stepLine(gs.steps.up, true) + stepLine(gs.steps.down, false) + '</ul>' +
      '<p class="hint">' + (1 + nr + nt) + ' settings: start, ' + nr + ' ramp step' + (nr === 1 ? '' : 's') + ', ' + nt + ' trim' + (nt === 1 ? '' : 's') +
      ' (during holds the same flow needs a little more opening as the pool falls; a trim is listed once that reaches ' + fmt(gs.trim, 2) + ' ' + u + ').</p>' +
      (atMax ? '<p class="dd-err">' + atMax + ' step' + (atMax > 1 ? 's' : '') + ' need more than this structure passes at full opening: add gates or other release.</p>' : '') +
      (noElev ? '<p class="dd-err">' + noElev + ' step' + (noElev > 1 ? 's are' : ' is') + ' at a pool elevation outside the gate rating.</p>' : '') +
      '<ol class="dd-gates mono">' + items.join('') + '</ol>';
  }


  // ---- "Use current conditions": latest live pool, outflow and USACE computed inflow -------

  function useCurrent(which) {
    var lv = live(st.code), msg = st.el.querySelector('#' + which + '-cur-msg');
    var set = function (id, v) { var el = st.el.querySelector('#' + id); if (el && v != null) el.value = v; };
    if (!lv.elev && !lv.out && !lv.inflow) { msg.textContent = H.live ? 'No live readings for ' + byCode[st.code].name + '.' : 'Live data not loaded yet; try again in a moment.'; return; }
    var e = lv.elev && lv.elev.v.toFixed(2), o = lv.out && Math.round(lv.out.v), ie = lv.inflowEst, i = ie ? ie.v : null;
    if (which === 'w') {
      set('w-e0', e); set('w-q0', o); set('w-in', i);
      set('w-t0', wall(Math.floor(Date.now() / (15 * 60000)) * 15 * 60000));
    } else if (which === 'c1') {
      set('c1-e0', e); set('c1-out', o); set('c1-in', i);
      set('c1-t0', wall(Math.floor(Date.now() / (15 * 60000)) * 15 * 60000));
      set('c1-net', '');   // net flow now comes from outflow − inflow
    } else {
      set('c2-e0', e); set('c2-q0', o);
      if (i != null) {
        st.el.querySelector('#c2-im').value = 'const';
        st.el.querySelector('#c2-is-wrap').hidden = true;
        st.el.querySelector('#c2-ic').closest('label').hidden = false;
        set('c2-ic', i);
      }
      set('c2-t0', wall(Math.floor(Date.now() / (15 * 60000)) * 15 * 60000));
      fillQmin(true);
      updateDir();
    }
    var t = lv.elev ? lv.elev.t : (lv.out || lv.inflow).t;
    msg.textContent = 'Filled from live readings at ' + stamp(t) + ': pool ' + (e || '—') + ' ft · outflow ' + (o == null ? '—' : fmt(o)) + ' cfs · inflow ' + (i == null ? '—' : fmt(i)) + ' cfs' +
      (ie ? ' (24-h mean of USACE computed inflow' + (ie.latest < 0 ? '; the latest value, ' + fmt(ie.latest) + ' cfs, is storage-change noise' : '') + (ie.v === 0 && ie.latest !== 0 ? '; mean below 0, so 0 used' : '') + ')' : '') + '.';
  }

  // ---- Calculator 1 --------------------------------------------------------------

  function runC1() {
    var box = st.el.querySelector('#c1-out-box');
    try {
      var e0 = numv('c1-e0');
      if (e0 != null && !st.rating) throw new Error(st.ratingErr ? 'Elevation–storage table unavailable: ' + st.ratingErr : 'Elevation–storage table still loading.');
      // Duration from a target date: hours from the start to the target.
      var hrs = numv('c1-hr'), t0 = pacific(val('c1-t0')), t1 = pacific(val('c1-t1')), fromDate = false;
      if (t1 != null) {
        if (hrs != null) throw new Error('Enter a duration or a target date, not both.');
        if (t0 == null) throw new Error('Enter the start time.');
        if (t1 <= t0) throw new Error('The target date must be after the start.');
        hrs = (t1 - t0) / HOUR; fromDate = true;
      }
      var r = D.convert({ volume: numv('c1-vol'), netFlow: numv('c1-net'), outflow: numv('c1-out'), inflow: numv('c1-in'), hours: hrs, startElev: e0, rating: st.rating });
      if (fromDate) r.steps.unshift('Duration = ' + stamp(t0) + ' → ' + stamp(t1) + ' = ' + fmt(hrs, 2) + ' hr');
      var tEnd = t0 != null ? t0 + r.hours * HOUR : null;
      // Answer first: the quantity that was worked out, then the pool change.
      var solved = numv('c1-vol') == null ? 'Volume <b>' + fmt(r.volume, 0) + ' ac-ft</b>' + (r.volume < 0 ? ' (stored)' : '')
        : numv('c1-net') == null && (numv('c1-out') == null || numv('c1-in') == null) ? 'Net flow <b>' + fmt(r.netFlow, 0) + ' cfs</b>'
          : 'Takes <b>' + fmt(r.hours, 2) + ' hr</b>' + (r.hours >= 48 ? ' (' + fmt(r.hours / 24, 1) + ' days)' : '') + (tEnd != null ? ' → ends <b>' + esc(stamp(tEnd)) + '</b>' : '');
      box.innerHTML = fold('<p class="dd-answer">' + solved + (r.elev ? ' · pool ' + fmt(r.elev.start, 2) + ' → <b>' + fmt(r.elev.end, 2) + ' ft</b>' : '') + '</p>' +
        '<dl class="dd-sum mono">' +
        '<div><dt>Volume</dt><dd>' + fmt(r.volume, 1) + ' ac-ft</dd></div>' +
        '<div><dt>Net flow</dt><dd>' + fmt(r.netFlow, 1) + ' cfs</dd></div>' +
        '<div><dt>Duration</dt><dd>' + fmt(r.hours, 2) + ' hr' + (r.hours >= 48 ? ' (' + fmt(r.hours / 24, 2) + ' days)' : '') + '</dd></div>' +
        (tEnd != null ? '<div><dt>' + (fromDate ? 'Target date' : 'Ends') + '</dt><dd>' + esc(stamp(tEnd)) + '</dd></div>' : '') +
        (r.elev ? '<div><dt>Elevation</dt><dd>' + fmt(r.elev.start, 2) + ' → ' + fmt(r.elev.end, 2) + ' ft (' + (r.elev.change >= 0 ? '+' : '−') + fmt(Math.abs(r.elev.change), 2) + ')</dd></div>' : '') +
        '</dl><ol class="dd-steps mono">' + r.steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' + labelLine());
    } catch (err) {
      box.innerHTML = '<p class="dd-err">' + esc(err.message) + '</p>';
    }
  }

  function labelLine() { return '<p class="dd-plabel">' + esc(D.LABEL) + '</p>'; }

  // ---- Calculator 2 --------------------------------------------------------------

  // Rule curve for [t0, t1] from CWMS (daily values, linearly joined like the rest of the site).
  function ruleFor(t0, t1) {
    var p = byCode[st.code], key = st.code + ':' + t0 + ':' + t1;
    if (st.rule && st.rule.key === key) return Promise.resolve(st.rule.s);
    return H.fetchCwms(p.series.rule, t0 - 2 * DAY, t1 + 2 * DAY).then(function (s) { st.rule = { key: key, s: s }; return s; });
  }

  // Published interim / injunction elevation target for the project (CWMS levels via js/layers.js).
  function loadTarget() {
    var code = st.code;
    st.tgt = { code: code, loading: true };
    var done = function (lv) {
      if (st.code !== code) return;
      var tg = lv && H.layers ? H.layers.targetFor(code, lv) : null, entry = tg ? H.levels.pick(lv, tg.id, Date.now()) : null;
      st.tgt = { code: code, entry: entry, label: tg ? tg.label : null, id: tg ? tg.id : null };
      var opt = st.el && st.el.querySelector('#c2-tsrc option[value="interim"]');
      if (opt) {
        opt.disabled = !entry;
        opt.textContent = entry ? 'Published ' + tg.label.toLowerCase() : 'Published interim / injunction target (none published for ' + byCode[code].name + ')';
      }
    };
    if (!H.levels) return done(null);
    H.levels.fetchProjectLevels(code).then(done, function () { done(null); });
  }
  function targetAt(t) {
    var g = st.tgt;
    if (!g || g.code !== st.code || !g.entry) return null;
    return H.levels.evalSeasonal(g.entry, t);
  }

  // Target elevation at the target time: rule curve, published interim/injunction target, or the
  // lower (more limiting) of the two.
  function useRule() {
    var msg = st.el.querySelector('#c2-rule-msg'), t1 = pacific(val('c2-t1')), t0 = pacific(val('c2-t0')), src = val('c2-tsrc') || 'rule';
    if (t1 == null) { msg.textContent = 'Set the target time first.'; return; }
    msg.textContent = 'Loading rule curve…';
    ruleFor(t0 || t1, t1).then(function (s) { return H.interpolate(s, t1); }, function () { return null; }).then(function (rv) {
      var tv = targetAt(t1), label = st.tgt && st.tgt.label ? st.tgt.label : 'Published target';
      var parts = [rv == null ? 'Rule curve: none published for that time' : 'Rule curve ' + fmt(rv, 2) + ' ft',
        tv == null ? label + ': none for that time' : label + ' ' + fmt(tv, 2) + ' ft'];
      var use = null, why = '';
      if (src === 'rule') { use = rv; why = 'rule curve'; }
      else if (src === 'interim') { use = tv; why = label.toLowerCase(); }
      else if (rv != null && tv != null) { use = Math.min(rv, tv); why = (tv < rv ? label.toLowerCase() : 'rule curve') + ', the lower and more limiting'; }
      else { use = rv != null ? rv : tv; why = rv != null ? 'rule curve (no published target then)' : label.toLowerCase() + ' (no rule curve then)'; }
      if (use == null) { msg.textContent = parts.join(' · ') + '. Nothing to set.'; return; }
      st.el.querySelector('#c2-tk').value = 'elev';
      st.el.querySelector('#c2-tv').value = use.toFixed(2);
      updateDir();
      msg.textContent = parts.join(' · ') + ' at ' + stamp(t1) + ' → using ' + fmt(use, 2) + ' ft (' + why + ').';
    });
  }


  function runC2() {
    var box = st.el.querySelector('#c2-out-box');
    var fail = function (m) { box.innerHTML = '<p class="dd-err">' + esc(m) + '</p>'; };
    if (!st.rating) return fail(st.ratingErr ? 'Elevation–storage table unavailable: ' + st.ratingErr : 'Elevation–storage table still loading.');
    var t0 = pacific(val('c2-t0')), t1 = pacific(val('c2-t1'));
    if (t0 == null || t1 == null) return fail('Enter the start and target times.');
    var opts;
    try {
      var e0 = numv('c2-e0'), tv = numv('c2-tv');
      if (e0 == null) throw new Error('Enter the current elevation.');
      if (tv == null) throw new Error('Enter a target elevation or storage.');
      var inflow;
      if (val('c2-im') === 'series') {
        inflow = D.parseSeries(val('c2-is'));
        if (!inflow.length) throw new Error('Paste at least one hourly inflow value.');
      } else {
        inflow = numv('c2-ic');
        if (inflow == null) throw new Error('Enter the inflow.');
      }
      var St = val('c2-tk') === 'stor' ? tv : st.rating.stor(tv);
      if (val('c2-tk') === 'stor') st.rating.elev(St); // range check
      opts = {
        rating: st.rating, S0: st.rating.stor(e0), St: St, t0: t0, tEnd: t1, Q0: numv('c2-q0'), inflow: inflow,
        ru: numv('c2-ru'), rd: numv('c2-rd'), Qmin: numv('c2-qmin'), Qmax: numv('c2-qmax'), Qend: numv('c2-qe'),
        dtHr: +val('c2-dt'), roundTo: numv('c2-rt')
      };
    } catch (err) { return fail(err.message); }
    var rules = val('c2-rmode') === 'rules';
    box.innerHTML = '<p class="na loading">' + (val('c2-rmode') !== 'cfs' ? 'Loading the stage–discharge rating…' : 'Planning…') + '</p>';
    var token = st.runToken = (st.runToken || 0) + 1;
    (rules ? rulesModel(t0) : stageRating()).then(function (m) {
      if (token !== st.runToken) return;
      try {
        if (rules) { opts.rampModel = m; opts.rampLabel = 'the published limits (' + rulesFor(st.code).cite + (m.timed ? ', day / night rates and daily limits)' : ', night rate)'); opts.ru = opts.rd = 1; }
        else opts.stage = m;
        st.plan = D.plan(opts);
      } catch (err) { return fail(err.message); }
      finishC2(t0, t1);
    }, function (err) { if (token === st.runToken) fail((rules ? 'Published ramp rule unavailable: ' : 'Stage–discharge rating unavailable: ') + (err.message || 'failed')); });
  }

  function finishC2(t0, t1) {
    var box = st.el.querySelector('#c2-out-box');
    box.innerHTML = '<p class="na loading">Loading rule curve…</p>';
    var r = st.plan, gdef = gateDef(), gopts = { powerhouse: numv('c2-ph'), gates: numv('c2-gn'), trim: +val('c2-gt') };
    var gateP = !gdef ? Promise.resolve(null) : R.load(gdef).then(function (e) {
      var d = e.data;
      if (d.kind !== '2d') throw new Error('not a 2-D gate rating');
      if (d.units && !/cfs/i.test(d.units)) throw new Error('rating units are ' + d.units + ', expected flow in cfs');
      return { def: gdef, data: d, g: D.gateSchedule(r.schedule, d, gopts), saved: e.saved || null };
    }).catch(function (err) { return { def: gdef, error: err.message || 'failed' }; });
    Promise.all([ruleFor(t0, t1).then(function (s) { return s; }, function () { return null; }), gateP]).then(function (res) {
      var rule = res[0];
      if (st.plan !== r) return;
      r.schedule.forEach(function (row) { row.rule = rule ? H.interpolate(rule, row.t) : null; row.tgt = targetAt(row.t); });
      r.tgtLabel = st.tgt && st.tgt.code === st.code && st.tgt.entry ? st.tgt.label : null;
      r.gate = res[1];
      r.saved = H.ref ? H.ref.notes([['rating', st.ratingInfo && st.ratingInfo.saved], ['rule curve', rule && rule.saved], ['gate rating', r.gate && r.gate.saved]]) : '';
      renderPlan(r, !!(rule && rule.t.length));
    });
  }

  /*
   * "At the current rate": nothing changes — outflow stays at Q0, inflow as entered — so when does the pool reach
   * the target? The target is the Target value field if filled, otherwise the moving target picked in "Target from"
   * (rule curve, published target, or the lower of the two). Steps hourly for up to 120 days through the
   * elevation–storage table. Also gives the straight-line answer from the pool's observed ft/hr trend.
   */
  var WHEN_DAYS = 120;
  function runWhen() {
    var box = st.el.querySelector('#c2-out-box'), fail = function (m) { box.innerHTML = '<p class="dd-err">' + esc(m) + '</p>'; };
    if (!st.rating) return fail(st.ratingErr ? 'Elevation–storage table unavailable: ' + st.ratingErr : 'Elevation–storage table still loading.');
    var t0 = pacific(val('c2-t0')) || Math.ceil(Date.now() / HOUR) * HOUR, e0 = numv('c2-e0'), q0 = numv('c2-q0'), tv = numv('c2-tv');
    if (e0 == null) return fail('Enter the current elevation (or press Use current conditions).');
    if (q0 == null) return fail('Enter the current outflow Q0 (or press Use current conditions).');
    var inflow;
    try {
      if (val('c2-im') === 'series') { inflow = D.parseSeries(val('c2-is')); if (!inflow.length) throw new Error('Paste at least one hourly inflow value.'); }
      else { inflow = numv('c2-ic'); if (inflow == null) throw new Error('Enter the inflow.'); }
    } catch (err) { return fail(err.message); }
    var fixed = null;
    try { if (tv != null) fixed = val('c2-tk') === 'stor' ? st.rating.elev(tv) : tv; } catch (err) { return fail(err.message); }
    var src = val('c2-tsrc') || 'rule', t1 = t0 + WHEN_DAYS * DAY, label = st.tgt && st.tgt.label ? st.tgt.label : 'Published target';
    box.innerHTML = '<p class="na loading">Working it out…</p>';
    var ruleP = fixed != null ? Promise.resolve(null) : ruleFor(t0, t1).then(function (s) { return s; }, function () { return null; });
    ruleP.then(function (rule) {
      var tgtAt = function (t) {
        if (fixed != null) return fixed;
        var rv = rule && rule.t.length ? H.interpolate(rule, t) : null, pv = targetAt(t);
        return src === 'rule' ? rv : src === 'interim' ? pv : rv != null && pv != null ? Math.min(rv, pv) : rv != null ? rv : pv;
      };
      var what = fixed != null ? 'target ' + fmt(fixed, 2) + ' ft' : src === 'rule' ? 'the rule curve' : src === 'interim' ? label.toLowerCase() : 'the lower of the rule curve and ' + label.toLowerCase();
      var g0 = tgtAt(t0);
      if (g0 == null) return fail('No ' + what + ' available for this project; enter a Target value.');
      var AFH = 3600 / 43560, S = st.rating.stor(e0), side = e0 >= g0 ? 1 : -1, hit = null, end = null, daily = [], E = e0;
      for (var h = 0; h <= WHEN_DAYS * 24; h++) {
        var t = t0 + h * HOUR, g = tgtAt(t);
        if (h % 24 === 0) daily.push({ t: t, E: E, g: g });
        if (g != null && (E - g) * side <= 0) { hit = { t: t, E: E, g: g }; break; }
        var I = typeof inflow === 'number' ? inflow : inflow[Math.min(h, inflow.length - 1)];
        S += (I - q0) * AFH;
        try { E = st.rating.elev(S); } catch (err) { end = { t: t + HOUR, why: S < st.rating.storMin ? 'the bottom' : 'the top' }; break; }
      }
      var Ilab = typeof inflow === 'number' ? fmt(inflow) + ' cfs' : 'the pasted hourly series (last value held)', net = typeof inflow === 'number' ? inflow - q0 : null;
      var d = H.live && H.live.snap && H.live.snap.projects[byCode[st.code].id], pr = d && H.poolRate && H.poolRate(d.pool || d.elev);
      var trend = '';
      if (pr && Math.abs(pr.v) > 0.0005) {
        var hrs = (fixed != null ? fixed : g0) - e0, th = hrs / pr.v;
        trend = '<div><dt>Observed trend</dt><dd>' + (pr.v > 0 ? '+' : '−') + fmt(Math.abs(pr.v), 3) + ' ft/hr' + (th > 0 && th < WHEN_DAYS * 24 ? ' → ' + esc(stamp(t0 + th * HOUR)) + ' (straight line' + (fixed == null ? ', to today’s value' : '') + ')' : ' → moving away from the target') + '</dd></div>';
      }
      var head = hit
        ? '<p class="dd-answer"><span class="badge ok">REACHED</span> <b>' + esc(stamp(hit.t)) + '</b> at ' + fmt(hit.E, 2) + ' ft</p><p class="dd-plain">Holding ' + fmt(q0) + ' cfs out with ' + esc(Ilab) + ' in, the pool reaches ' + esc(what) + ' in ' + fmt((hit.t - t0) / HOUR, 0) + ' h (' + fmt((hit.t - t0) / DAY, 1) + ' days), at ' + fmt(hit.E, 2) + ' ft.</p>'
        : end ? '<p class="dd-answer"><span class="badge err">HITS ' + end.why.toUpperCase() + ' OF THE TABLE</span> ' + esc(stamp(end.t)) + '</p><p class="dd-plain">The pool reaches ' + end.why + ' of the elevation–storage table at ' + esc(stamp(end.t)) + ' before it meets ' + esc(what) + '.</p>'
        : '<p class="dd-answer"><span class="badge warn">NOT WITHIN ' + WHEN_DAYS + ' DAYS</span> at the current rate</p><p class="dd-plain">At ' + fmt(q0) + ' cfs out and ' + esc(Ilab) + ' in, the pool ' + (net == null ? 'does not reach' : net === 0 ? 'holds and never reaches' : (net > 0 ? 'rises' : 'falls') + ' but does not reach') + ' ' + esc(what) + ' within ' + WHEN_DAYS + ' days' + (fixed == null ? ' (the target moves too)' : '') + '.</p>';
      var h2 = head + '<dl class="dd-sum mono">' +
        '<div><dt>Held outflow</dt><dd>' + fmt(q0) + ' cfs</dd></div><div><dt>Inflow</dt><dd>' + esc(Ilab) + '</dd></div>' +
        (net != null ? '<div><dt>Net</dt><dd>' + (net > 0 ? '+' : net < 0 ? '−' : '±') + fmt(Math.abs(net)) + ' cfs · ' + (net > 0 ? '+' : net < 0 ? '−' : '±') + fmt(Math.abs(net) * 1.9835) + ' ac-ft/day</dd></div>' : '') +
        '<div><dt>Target</dt><dd>' + esc(what) + (fixed == null ? ' (now ' + fmt(g0, 2) + ' ft)' : '') + '</dd></div>' + trend + '</dl>';
      h2 += '<div class="table-scroll dd-table"><table><thead><tr><th>Day (PT)</th><th>Elev ft</th><th>Target ft</th><th>Pool − target</th></tr></thead><tbody>' +
        daily.concat(hit ? [hit] : []).map(function (x) { return '<tr><td>' + esc(stamp(x.t)) + '</td><td>' + fmt(x.E, 2) + '</td><td>' + fmt(x.g, 2) + '</td><td>' + (x.g == null ? '—' : (x.E - x.g >= 0 ? '+' : '−') + fmt(Math.abs(x.E - x.g), 2)) + '</td></tr>'; }).join('') + '</tbody></table></div>';
      h2 += '<p class="hint">Nothing changes: the outflow stays at Q0 and the inflow as entered; storage steps hourly through the CWMS elevation–storage table. No target time is needed. ' + (fixed == null ? 'With no Target value entered, the moving target from “Target from” is used. ' : '') + 'The observed trend is the straight-line slope of the last 6 h of pool readings.</p>' + labelLine();
      box.innerHTML = fold(h2);
    });
  }

  function renderPlan(r, hasRule) {
    var box = st.el.querySelector('#c2-out-box'), s = r.badge || D.statusText(r.status, r.dir), net = -r.netReleased;
    var kv = function (k, v) { return '<div><dt>' + k + '</dt><dd>' + v + '</dd></div>'; };
    // Answer first: feasible or not, where the pool ends and when.
    var tgtE = st.rating.elev(r.St), ans = r.status === 'ok' ? 'Pool reaches <b>' + fmt(r.Efinal, 2) + ' ft</b> by <b>' + esc(stamp(r.tEnd)) + '</b> · plateau ' + fmt(r.Qp, 0) + ' cfs'
      : r.status === 'ramp-window' ? 'Ramps alone take longer than the window: pool <b>' + fmt(r.Efinal, 2) + ' ft</b> at ' + esc(stamp(r.tEnd))
        : s[2] ? 'Pool only <b>' + fmt(r.Efinal, 2) + ' ft</b> at ' + esc(stamp(r.tEnd)) + ' (target ' + fmt(tgtE, 2) + ')' + (r.earliest ? ' · earliest <b>' + esc(stamp(r.earliest)) + '</b>' : ' · not within 90 days')
          : 'Pool <b>' + fmt(r.Efinal, 2) + ' ft</b> at ' + esc(stamp(r.tEnd)) + ', past the ' + fmt(tgtE, 2) + ' ft target';
    var h = '<p class="dd-answer"><span class="badge ' + s[0] + '">' + s[1] + '</span> ' + ans + (r.belowMin.length ? ' <span class="badge warn">BELOW MIN OUTFLOW</span>' + minCite(r.schedule[r.belowMin[0]].t) : '') + '</p>';
    h += '<p class="dd-plain">' + esc(r.plain) + '</p>';
    if (r.saved) h += '<p class="hint"><span class="badge plain">' + esc(r.saved) + '</span></p>';
    if (r.stage) h += '<p class="hint">Ramp limits apply to gage height at ' + esc(r.stage.label) + ', converted to flow with the ' + esc(r.stage.src) + ' (gage flow = release + other flow; travel time not modelled). Rating: <a href="#/tables" data-open-rating="' + esc((r.stage.label.match(/USGS (\d{8})/) || [])[1] || '') + '">' + esc(r.stage.label.split(' · ')[0]) + ' stage–discharge rating ▸ Tools</a> · <a href="https://waterdata.usgs.gov/monitoring-location/' + esc((r.stage.label.match(/USGS (\d{8})/) || [])[1] || '') + '/" target="_blank" rel="noopener">USGS gage page ↗</a>.</p>';
    if (r.messages.length) h += '<ul class="dd-msgs">' + r.messages.map(function (m) { return '<li>' + esc(m) + '</li>'; }).join('') + '</ul>';
    h += '<dl class="dd-sum mono">' +
      kv('Plateau flow', r.Qp == null ? '—' : fmt(r.Qp, r.Qp % 1 ? 1 : 0) + ' cfs') +
      kv('Plateau reached', stamp(r.tPlateau)) +
      kv('Begin final ramp', stamp(r.tRampDown) + (r.Qp != null && Math.abs(r.Qp - r.Qend) >= 0.5 ? (r.Qp > r.Qend ? ' (down)' : ' (up)') : '')) +
      kv('Ending outflow', fmt(r.Qend) + ' cfs' + (r.QendRaised != null ? ' (min outflow)' : r.QendCapped != null ? ' (max outflow)' : r.QendDefault ? ' (inflow at target)' : '')) +
      (r.tPass != null ? kv('Target passed', stamp(r.tPass)) : '') +
      kv('Ramp limits', r.rampLabel ? esc(r.rampLabel) : r.stage ? fmt(r.ru, 2) + ' ft/hr up · ' + fmt(r.rd, 2) + ' ft/hr down at ' + esc(r.stage.label) : fmt(r.ru) + ' cfs/hr up · ' + fmt(r.rd) + ' cfs/hr down') +
      kv('Final elevation', fmt(r.Efinal, 2) + ' ft') +
      kv('Final storage', fmt(r.Sfinal) + ' ac-ft (target ' + fmt(r.St) + ')') +
      kv('Total released', fmt(r.released) + ' ac-ft') +
      kv('Net storage change', (net > 0.5 ? '+' : net < -0.5 ? '−' : '±') + fmt(Math.abs(net)) + ' ac-ft' + (r.dir === 'fill' ? ' (fill)' : r.dir === 'drawdown' ? ' (drawdown)' : '')) +
      (s[2] ? kv('Elevation at deadline', fmt(r.Efinal, 2) + ' ft') + kv('Earliest time for target', r.earliest ? stamp(r.earliest) : 'not within 90 days') : '') +
      '</dl>';
    h += '<h3 class="dd-ch">Elevation' + (hasRule ? ' vs rule curve' : '') + ' (ft)</h3>' + chart(r, 'elev', hasRule);
    h += '<h3 class="dd-ch">Outflow / inflow (cfs)</h3>' + chart(r, 'flow');
    var below = {};
    r.belowMin.forEach(function (i) { below[i] = true; });
    var gs = r.gate && r.gate.g, gdec = 2;
    var gcell = function (gr) {
      if (!gr) return '<td></td><td></td>';
      var flag = { max: ' ▲ at full opening', low: ' (below rated openings)', elev: '', closed: ' closed' }[gr.status] || '';
      return '<td' + (gr.status === 'max' ? ' class="dd-gmax"' : '') + '>' + (gr.opening == null ? '—' : fmt(gr.opening, gdec)) + esc(flag) + '</td>' +
        '<td>' + (gr.change == null || !gr.change ? '' : (gr.change > 0 ? '+' : '−') + fmt(Math.abs(gr.change), gdec)) + '</td>';
    };
    var rows = r.schedule.map(function (x, i) {
      return '<tr' + (below[i] ? ' class="dd-below"' : '') + '><td>' + stamp(x.t) + '</td><td>' + fmt(x.O) + '</td><td>' + fmt(x.I) + '</td><td>' + fmt(x.net) + '</td><td>' + fmt(x.S) + '</td><td>' + fmt(x.E, 2) + '</td>' + (r.stage ? '<td>' + fmt(x.h, 2) + '</td>' : '') +
        (hasRule ? '<td>' + fmt(x.rule, 2) + '</td>' : '') + (r.tgtLabel ? '<td>' + fmt(x.tgt, 2) + '</td>' : '') + (gs ? gcell(gs.rows[i]) : '') + '</tr>';
    }).join('');
    h += gateSection(r, gs);
    h += '<div class="rt-table-head"><h3 class="dd-ch">Schedule (' + (r.dtHr === 1 ? 'hourly' : r.dtHr * 60 + '-min') + ')</h3><button type="button" class="btn" id="c2-csv">Download CSV</button></div>' +
      '<div class="table-scroll dd-table"><table><thead><tr><th>Time (PT)</th><th>Outflow cfs</th><th>Inflow cfs</th><th>Net cfs</th><th>Storage ac-ft</th><th>Elev ft</th>' + (r.stage ? '<th>Gage ht ft</th>' : '') + (hasRule ? '<th>Rule curve ft</th>' : '') + (r.tgtLabel ? '<th>' + esc(r.tgtLabel) + ' ft</th>' : '') + (gs ? '<th>Gate opening ' + esc(r.gate.def.ou || 'ft') + '</th><th>Change</th>' : '') + '</tr></thead><tbody>' + rows + '</tbody></table></div>';
    h += '<p class="hint">Outflow is held for each step from its start time; storage S[i+1] = S[i] + (I − O) × 0.082645 × Δt hr. Elevations from the CWMS elevation–storage table.' + (hasRule ? ' Rule curve: ' + esc(byCode[st.code].series.rule.name) + ', daily, linearly joined.' : ' Rule curve not available for this window.') + '</p>' + labelLine();
    box.innerHTML = fold(h);
  }

  function csv() {
    var r = st.plan;
    if (!r) return;
    var gs = r.gate && r.gate.g;
    var rows = r.schedule.map(function (x, i) {
      var row = [wall(x.t).replace('T', ' '), Math.round(x.O), Math.round(x.I), Math.round(x.net), Math.round(x.S), x.E == null ? '' : x.E.toFixed(2), x.rule == null ? '' : x.rule.toFixed(2), x.h == null ? '' : x.h.toFixed(2), x.tgt == null ? '' : x.tgt.toFixed(2)];
      if (gs) { var g = gs.rows[i]; row.push(g.opening == null ? '' : g.opening, g.change == null ? '' : +g.change.toFixed(4), g.status); }
      return row;
    });
    rows.push([D.LABEL]);
    var text = R.toCSV(['time_pt', 'outflow_cfs', 'inflow_cfs', 'net_cfs', 'storage_acft', 'elev_ft', 'rule_curve_ft', 'gage_height_ft', 'published_target_ft'].concat(gs ? ['gate_opening_' + (r.gate.def.ou || 'ft'), 'gate_change', 'gate_status'] : []), rows);
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
    a.download = st.code + '-' + (r.dir || 'storage') + '-plan.csv';
    document.body.appendChild(a); a.click(); a.remove();
  }

  // ---- Calculator 3: what-if pool level at a time -----------------------------------

  // Inflow that starts at I0 and moves to the NWRFC forecast over 12 h, then follows it (last value held).
  function fcInflow(I0, fc, t0) {
    var at = function (t) {
      var f = t >= fc.t[fc.t.length - 1] ? fc.v[fc.v.length - 1] : t <= fc.t[0] ? fc.v[0] : H.interpolate(fc, t);
      var w = Math.min(1, Math.max(0, (t - t0) / (12 * HOUR)));
      return (1 - w) * I0 + w * f;
    };
    return { label: fmt(I0) + ' → NWRFC', at: at };
  }

  // After a storm (inflow > 2 × the dam's typical inflow, data/geo/flowrange.json p50) the inflow recedes toward the
  // typical value with a 7-day time constant (as mcp/tools.js time_to_target); not where the inflow is another dam's release.
  var RECEDE_K = 168, NO_RECEDE = { DEX: 1, BCL: 1, FOS: 1 }, FR = { p: null };
  function typicalIn(code) {
    if (!FR.p) FR.p = H.http ? H.http.fetchJson(H.basinDir() + 'geo/flowrange.json', {}, 15000, 1).then(function (j) { return j; }, function () { FR.p = null; return null; }) : Promise.resolve(null);
    return FR.p.then(function (j) { var v = j && j.p50 && j.p50['in:' + code]; return v != null && v > 0 ? v : null; });
  }
  function recedingInflow(I0, B, t0, code) {
    if (B == null || NO_RECEDE[code] || !(I0 > 2 * B)) return null;
    return { label: fmt(I0) + ' receding', at: function (t) { return B + (I0 - B) * Math.exp(-Math.max(0, t - t0) / HOUR / RECEDE_K); } };
  }

  function runWhatIf() {
    var box = st.el.querySelector('#w-out-box'), fail = function (m) { box.innerHTML = '<p class="dd-err">' + esc(m) + '</p>'; };
    if (!st.rating) return fail(st.ratingErr ? 'Elevation–storage table unavailable: ' + st.ratingErr : 'Elevation–storage table still loading.');
    var t0 = pacific(val('w-t0')), t1 = pacific(val('w-t1')), hrs = numv('w-hr'), e0 = numv('w-e0'), outs, ins;
    try {
      if (t0 == null) throw new Error('Enter the start time.');
      if (hrs != null) { if (!(hrs > 0)) throw new Error('The duration must be more than 0 h.'); t1 = t0 + hrs * HOUR; }
      if (t1 == null) throw new Error('Enter the time to project to, or a duration.');
      if (e0 == null) throw new Error('Enter the start pool (or press Use current conditions).');
      outs = D.parseList(val('w-out')); ins = D.parseList(val('w-in'));
      if (!outs.length) throw new Error('Enter one or more outflows, e.g. 1500, 2000, 2500.');
      if (!ins.length) throw new Error('Enter the inflow (or press Use current conditions).');
      if (outs.length * ins.length > 12) throw new Error('At most 12 combinations (outflows × inflows).');
      st.rating.stor(e0);
    } catch (err) { return fail(err.message); }
    var code = st.code, ramp = st.el.querySelector('#w-ramp').checked, useFc = st.el.querySelector('#w-fc').checked, recEl = st.el.querySelector('#w-rec'), useRec = !useFc && recEl && recEl.checked;
    box.innerHTML = '<p class="na loading">Working it out…</p>';
    var tok = st.wTok = (st.wTok || 0) + 1;
    var rmP = ramp && rulesFor(code) ? rulesModel(t0).then(function (m) { return m; }, function () { return null; }) : Promise.resolve(null);
    var fcP = useFc && H.inflowFc ? H.inflowFc.load().then(function (r) { return r && r.projects && r.projects[code] || null; }, function () { return null; }) : Promise.resolve(null);
    var ruleP = ruleFor(t0, t1).then(function (x) { return x && x.t && x.t.length ? x : null; }, function () { return null; });
    var recP = useRec && !NO_RECEDE[code] ? typicalIn(code) : Promise.resolve(null);
    Promise.all([rmP, fcP, ruleP, recP]).then(function (res) {
      if (tok !== st.wTok || code !== st.code) return;
      var rm = res[0], fc = res[1], rule = res[2], typ = res[3], notes = [];
      if (ramp && !rm) notes.push(rulesFor(code) ? 'Published ramp rule unavailable; step change used.' : FEEDS_INTO[code] ? byCode[code].name + ' has no ramp limit of its own (re-regulated by ' + byCode[FEEDS_INTO[code]].name + '); step change used.' : 'No published ramp rule; step change used.');
      if (useFc && !fc) notes.push('No NWRFC inflow forecast for ' + byCode[code].name + '; constant inflow used.');
      var q0 = numv('w-q0');
      if (rm && q0 == null) { rm = null; notes.push('No current outflow Q0 to ramp from; step change used.'); }
      var inflows = fc ? ins.map(function (I0) { return fcInflow(I0, fc, t0); }) : ins, rec = [];
      if (!fc && typ != null) ins.forEach(function (I0) { var ri = recedingInflow(I0, typ, t0, code); if (ri && (inflows.length + rec.length + 1) * outs.length <= 12) rec.push(ri); });
      inflows = inflows.concat(rec);
      var tgtLabel = st.tgt && st.tgt.code === code && st.tgt.label ? st.tgt.label : null;
      var gov = function (t) {
        var rv = rule ? H.interpolate(rule, t) : null, pv = targetAt(t);
        return rv != null && pv != null ? Math.min(rv, pv) : rv != null ? rv : pv;
      };
      var r;
      try { r = D.whatIf({ rating: st.rating, S0: st.rating.stor(e0), t0: t0, t1: t1, outflows: outs, inflows: inflows, Q0: q0, rampModel: rm, targetAt: gov }); }
      catch (err) { return fail(err.message); }
      r.tgtName = rule && tgtLabel ? 'lower of rule curve and ' + tgtLabel.toLowerCase() : rule ? 'rule curve' : tgtLabel ? tgtLabel.toLowerCase() : null;
      r.notes = notes; r.ramp = rm ? rulesFor(code).cite : null; r.fc = !!fc; r.rec = rec.length ? typ : null; r.gov = gov; r.t0 = t0; r.t1 = t1;
      renderWhatIf(r, ins.length > 1 || !!fc || rec.length > 0);
    });
  }

  function renderWhatIf(r, byInflow) {
    var box = st.el.querySelector('#w-out-box'), sc = r.scenarios;
    var lab = function (x) { return fmt(x.O) + ' out' + (byInflow ? ' · ' + (typeof x.I === 'number' ? fmt(x.I) + ' in' : esc(x.I)) : ''); };
    // Answer first: "At Fri 18:00: 1,500 out → 913.4 ft · 2,000 → 911.8 · 2,500 → 910.2" (one group per inflow).
    var groups = [], seen = {};
    sc.forEach(function (x) { var k = String(x.I); if (!seen[k]) { seen[k] = []; groups.push({ I: x.I, list: seen[k] }); } seen[k].push(x); });
    var answer = groups.map(function (g) {
      return (byInflow ? (typeof g.I === 'number' ? fmt(g.I) + ' in: ' : esc(g.I) + ': ') : '') + g.list.map(function (x, i) { return (i ? fmt(x.O) : fmt(x.O) + ' out') + ' → <b>' + (x.E1 == null ? 'off the table' : fmt(x.E1, 1) + (i ? '' : ' ft')) + '</b>'; }).join(' · ');
    }).join('<br>');
    var h = '<p class="dd-answer">At ' + esc(stamp(r.t1)) + ': ' + answer + '</p>';
    if (r.notes.length) h += '<ul class="dd-msgs">' + r.notes.map(function (m) { return '<li>' + esc(m) + '</li>'; }).join('') + '</ul>';
    var sgn = function (v, d) { return v == null ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '±') + fmt(Math.abs(v), d); };
    h += '<div class="table-scroll dd-table dd-wtable"><table><thead><tr><th>Scenario</th><th>Elev ft</th><th>Change</th><th>vs target</th><th>Crosses</th></tr></thead><tbody>' +
      sc.map(function (x, i) {
        var cr = x.cross ? '<span title="' + (x.cross.dir === 'below' ? 'falls below' : 'rises above') + ' the target at ' + esc(stamp(x.cross.t)) + '">' + (x.cross.dir === 'below' ? '↓ ' : '↑ ') + esc(D.fmtClock(x.cross.t, r.t0)) + '</span>' : x.g0 == null ? '—' : 'no';
        return '<tr><th><i class="dd-wk dd-w' + (i % 6) + '"></i>' + lab(x) + '</th><td>' + (x.E1 == null ? 'off table ' + esc(stamp(x.outOfTable)) : fmt(x.E1, 2)) + '</td><td>' + sgn(x.dE, 2) + '</td><td>' + sgn(x.vs, 2) + '</td><td>' + cr + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    h += whatIfChart(r);
    h += '<p class="hint">Nothing is scheduled: each outflow is held' + (r.ramp ? ' after ramping from Q0 at the published limits (' + esc(r.ramp) + ', night rate)' : ' from the start (step change)') +
      ', inflow ' + (r.fc ? 'moves to the NWRFC forecast over 12 h' : 'is constant' + (r.rec != null ? ' (receding lines: inflow receding after the storm toward the typical ' + fmt(r.rec) + ' cfs, 7-day time constant)' : '')) + '; storage through the CWMS elevation–storage table (' + (r.ramped || r.fc || r.rec != null ? fmt(r.dtHr * 60) + '-min steps' : 'exact for constant flows') + '). ' +
      (r.tgtName ? 'Target: ' + esc(r.tgtName) + ' at each time.' : 'No rule curve or published target available for the window.') + '</p>' + labelLine();
    box.innerHTML = fold(h);
  }

  function whatIfChart(r) {
    var W = Math.max(300, Math.min(1100, (st.el.querySelector('#w-out-box').clientWidth || 700) - 4)), Hh = 200, t0 = r.t0, t1 = r.t1;
    var tg = [];
    for (var t = t0; t <= t1 + 1; t += Math.max(HOUR, (t1 - t0) / 200)) { var g = r.gov(t); tg.push({ t: t, E: g }); }
    var all = [];
    r.scenarios.forEach(function (x) { x.pts.forEach(function (p) { if (p.E != null) all.push(p.E); }); });
    tg.forEach(function (p) { if (p.E != null) all.push(p.E); });
    if (!all.length) return '';
    var lo = Math.min.apply(null, all), hi = Math.max.apply(null, all), pad = (hi - lo || 1) * 0.08;
    lo -= pad; hi += pad;
    var step = niceStep(hi - lo, 4), dec = step < 1 ? (step < 0.1 ? 2 : 1) : 0;
    var ml = 12 + 7 * fmt(hi, dec).length, mr = 10, mt = 8, mb = 22, pw = W - ml - mr, ph = Hh - mt - mb;
    var x = function (tt) { return ml + (tt - t0) / (t1 - t0) * pw; }, y = function (v) { return mt + (1 - (v - lo) / (hi - lo)) * ph; };
    var s = '<g class="axis">';
    for (var v = Math.ceil(lo / step) * step; v <= hi; v += step) s += '<line x1="' + ml + '" x2="' + (W - mr) + '" y1="' + y(v).toFixed(1) + '" y2="' + y(v).toFixed(1) + '"/><text x="' + (ml - 6) + '" y="' + (y(v) + 3.5).toFixed(1) + '" text-anchor="end">' + fmt(v, dec) + '</text>';
    var spanH = (t1 - t0) / HOUR, every = spanH <= 36 ? 6 : spanH <= 96 ? 12 : 24 * Math.ceil(spanH / 24 / 8);
    for (var tt = Math.ceil(t0 / HOUR) * HOUR; tt <= t1; tt += HOUR) {
      var w = wall(tt), hr = +w.slice(11, 13);
      if (hr % Math.min(every, 24) || (every > 24 && Math.round((tt - t0) / DAY) % (every / 24))) continue;
      s += '<text x="' + x(tt).toFixed(1) + '" y="' + (Hh - 6) + '" text-anchor="middle">' + (hr === 0 ? w.slice(5, 10).replace('-', '/') : w.slice(11, 16)) + '</text>';
    }
    s += '</g>';
    var path = function (pts) { var d = '', pen = false; pts.forEach(function (p) { if (p.E == null) { pen = false; return; } d += (pen ? 'L' : 'M') + x(p.t).toFixed(1) + ' ' + y(p.E).toFixed(1); pen = true; }); return d; };
    if (tg.some(function (p) { return p.E != null; })) s += '<path class="dd-l-rule" d="' + path(tg) + '"/>';
    r.scenarios.forEach(function (sc, i) { s += '<path class="dd-wl dd-w' + (i % 6) + '" d="' + path(sc.pts) + '"/>'; });
    return '<div class="dd-chart"><svg viewBox="0 0 ' + W + ' ' + Hh + '" width="100%" role="img" aria-label="Projected pool for each scenario">' + s + '</svg></div>' +
      (r.tgtName ? '<div class="rt-legend"><span><i class="dd-k-rule"></i>Target (' + esc(r.tgtName) + ')</span><span>colours as in the table</span></div>' : '');
  }

  // ---- Charts (inline SVG, same palette as the Trend Recorder) ----------------------

  function niceStep(span, n) { var raw = span / n, m = Math.pow(10, Math.floor(Math.log10(raw))), x = raw / m; return (x < 1.5 ? 1 : x < 3 ? 2 : x < 7 ? 5 : 10) * m; }

  function chart(r, kind, hasRule) {
    var rows = r.schedule, W = Math.max(300, Math.min(1100, (st.el.querySelector('#c2-out-box').clientWidth || 700) - 4)), Hh = 220;
    var lines = kind === 'elev'
      ? [{ v: rows.map(function (x) { return x.E; }), cls: 'dd-l-elev' }].concat(hasRule ? [{ v: rows.map(function (x) { return x.rule; }), cls: 'dd-l-rule' }] : [])
        .concat(r.tgtLabel ? [{ v: rows.map(function (x) { return x.tgt; }), cls: 'dd-l-pubtgt' }] : [])
        .concat([{ v: rows.map(function () { return st.rating.elev(r.St); }), cls: 'dd-l-target' }])
      : [{ v: rows.map(function (x) { return x.O; }), cls: 'dd-l-out' }, { v: rows.map(function (x) { return x.I; }), cls: 'dd-l-in' }];
    var all = [].concat.apply([], lines.map(function (l) { return l.v; })).filter(function (v) { return v != null && isFinite(v); });
    if (!all.length) return '<p class="na">No values to chart.</p>';
    var lo = Math.min.apply(null, all), hi = Math.max.apply(null, all), pad = (hi - lo || Math.abs(hi) * 0.01 || 1) * 0.1;
    lo -= pad; hi += pad;
    var step = niceStep(hi - lo, 4), dec = step < 1 ? (step < 0.1 ? 2 : 1) : 0;
    var ml = 12 + 7 * fmt(hi, dec).length, mr = 12, mt = 10, mb = 24, pw = W - ml - mr, ph = Hh - mt - mb;
    var t0 = rows[0].t, t1 = rows[rows.length - 1].t;
    var x = function (t) { return ml + ((t - t0) / (t1 - t0 || 1)) * pw; }, y = function (v) { return mt + (1 - (v - lo) / (hi - lo)) * ph; };
    var s = '<g class="axis">';
    for (var v = Math.ceil(lo / step) * step; v <= hi; v += step) s += '<line x1="' + ml + '" x2="' + (W - mr) + '" y1="' + y(v).toFixed(1) + '" y2="' + y(v).toFixed(1) + '"/><text x="' + (ml - 6) + '" y="' + (y(v) + 3.5).toFixed(1) + '" text-anchor="end">' + fmt(v, dec) + '</text>';
    var spanH = (t1 - t0) / HOUR, every = spanH <= 36 ? 6 : spanH <= 96 ? 12 : 24 * Math.ceil(spanH / 24 / 8);
    for (var tt = Math.ceil(t0 / HOUR) * HOUR; tt <= t1; tt += HOUR) {
      var w = wall(tt), hr = +w.slice(11, 13);
      if (hr % Math.min(every, 24) || (every > 24 && Math.round((tt - t0) / DAY) % (every / 24))) continue;
      var lab = hr === 0 ? w.slice(5, 10).replace('-', '/') : w.slice(11, 16);
      s += '<line x1="' + x(tt).toFixed(1) + '" x2="' + x(tt).toFixed(1) + '" y1="' + mt + '" y2="' + (mt + ph) + '" style="opacity:.5"/><text x="' + x(tt).toFixed(1) + '" y="' + (Hh - 7) + '" text-anchor="middle">' + lab + '</text>';
    }
    s += '</g>';
    lines.forEach(function (l) {
      var d = '', pen = false;
      l.v.forEach(function (v, i) { if (v == null || !isFinite(v)) { pen = false; return; } d += (pen ? 'L' : 'M') + x(rows[i].t).toFixed(1) + ' ' + y(v).toFixed(1); pen = true; });
      s += '<path class="' + l.cls + '" d="' + d + '"/>';
    });
    var legend = kind === 'elev'
      ? '<span><i class="dd-k-elev"></i>Planned elevation</span>' + (hasRule ? '<span><i class="dd-k-rule"></i>USACE rule curve</span>' : '') + (r.tgtLabel ? '<span><i class="dd-k-pubtgt"></i>' + esc(r.tgtLabel) + ' (published)</span>' : '') + '<span><i class="dd-k-target"></i>Your target</span>'
      : '<span><i class="dd-k-out"></i>Planned outflow</span><span><i class="dd-k-in"></i>Inflow</span>';
    return '<div class="dd-chart"><svg viewBox="0 0 ' + W + ' ' + Hh + '" width="100%" role="img" aria-label="' + (kind === 'elev' ? 'Planned elevation' : 'Planned outflow and inflow') + ' over time">' + s + '</svg></div><div class="rt-legend">' + legend + '</div>';
  }

  /*
   * Before a calculation: fill any empty current-condition field from the live readings (and say which), then
   * wait for the elevation–storage table if it is still downloading instead of failing.
   *   c1: starting elevation only (the other inputs are "any two" and stay the user's choice).
   *   c2: current elevation, current outflow and constant inflow.
   */
  function fillEmpty(which) {
    var lv = live(st.code), filled = [];
    var put = function (id, v, label) { var el = st.el.querySelector('#' + id); if (el && !el.closest('[hidden]') && el.value.trim() === '' && v != null) { el.value = v; filled.push(label); } };
    if (which === 'c1') put('c1-e0', lv.elev && lv.elev.v.toFixed(2), 'pool ' + (lv.elev ? fmt(lv.elev.v, 2) + ' ft' : ''));
    else if (which === 'w') {
      put('w-e0', lv.elev && lv.elev.v.toFixed(2), 'pool ' + (lv.elev ? fmt(lv.elev.v, 2) + ' ft' : ''));
      put('w-in', lv.inflowEst && lv.inflowEst.v, 'inflow ' + (lv.inflowEst ? fmt(lv.inflowEst.v) + ' cfs (24-h mean)' : ''));
      if (st.el.querySelector('#w-ramp').checked) put('w-q0', lv.out && Math.round(lv.out.v), 'outflow ' + (lv.out ? fmt(lv.out.v) + ' cfs' : ''));
    } else {
      put('c2-e0', lv.elev && lv.elev.v.toFixed(2), 'pool ' + (lv.elev ? fmt(lv.elev.v, 2) + ' ft' : ''));
      put('c2-q0', lv.out && Math.round(lv.out.v), 'outflow ' + (lv.out ? fmt(lv.out.v) + ' cfs' : ''));
      if (val('c2-im') !== 'series') put('c2-ic', lv.inflowEst && lv.inflowEst.v, 'inflow ' + (lv.inflowEst ? fmt(lv.inflowEst.v) + ' cfs (24-h mean)' : ''));
      // Min outflow from the BiOp table, unless the user cleared it on purpose (blank = no minimum).
      var m = !st.qminEdited && H.minflows ? H.minflows.projectMin(st.code, pacific(val('c2-t0')) || Date.now(), st.qminLevel && st.qminLevel.code === st.code ? st.qminLevel.high : null) : null;
      if (m && m.cfs) put('c2-qmin', m.cfs, 'min outflow ' + fmt(m.cfs) + ' cfs (' + (m.biop != null ? 'BiOp' : 'operating min') + ')');
      updateDir();
    }
    return { filled: filled, t: lv.elev ? lv.elev.t : lv.out ? lv.out.t : null };
  }
  function ready(which, run) {
    var f = fillEmpty(which), msg = st.el.querySelector('#' + which + '-cur-msg');
    if (msg) msg.textContent = f.filled.length ? 'Empty fields filled with current conditions' + (f.t ? ' (' + stamp(f.t) + ')' : '') + ': ' + f.filled.join(' · ') + '.'
      : !H.live ? 'Live readings not loaded yet — enter values, or wait a moment and try again.' : '';
    if (st.rating || st.ratingErr || !st.ratingP) return run();
    var box = st.el.querySelector('#' + which + '-out-box');
    if (box) box.innerHTML = '<p class="na loading">Loading the elevation–storage table…</p>';
    var code = st.code;
    st.ratingP.then(function () { if (st.code === code) run(); }, function () { if (st.code === code) run(); });
  }

  // ---- Wiring --------------------------------------------------------------------

  function bind() {
    st.el.addEventListener('click', function (e) {
      if (e.target.id === 'c2-qmin-reset') { fillQmin(true); return; }
      if (e.target.id === 'c1-go') ready('c1', runC1);
      else if (e.target.id === 'c2-go') ready('c2', runC2);
      else if (e.target.id === 'c2-rule') useRule();
      else if (e.target.id === 'c2-when') ready('c2', runWhen);
      else if (e.target.id === 'c1-cur' || e.target.id === 'c2-cur') useCurrent(e.target.id.slice(0, 2));
      else if (e.target.id === 'w-cur') useCurrent('w');
      else if (e.target.id === 'w-go') ready('w', runWhatIf);
      else if (e.target.closest('[data-open-rating]') && H.tables) { e.preventDefault(); H.tables.openUsgs(e.target.closest('[data-open-rating]').getAttribute('data-open-rating')); }
      else if (e.target.id === 'c2-csv') csv();
    });
    st.el.addEventListener('input', function (e) {
      if (e.target.id === 'c2-qmin') st.qminEdited = true;
      if (/^c2-(e0|tv|tk)$/.test(e.target.id)) updateDir();
    });
    st.el.addEventListener('change', function (e) {
      if (e.target.id === 'c2-tk') updateDir();
      if (e.target.id === 'c2-t0') fillQmin(false);
      if (e.target.id === 'c2-rmode') setRampMode(e.target.value);
      if (e.target.id === 'c2-q0' && val('c2-rmode') === 'rules') st.el.querySelector('#c2-ramp-src').innerHTML = rulesText(st.code);
      if (e.target.id === 'c2-im') {
        var series = e.target.value === 'series';
        st.el.querySelector('#c2-is-wrap').hidden = !series;
        st.el.querySelector('#c2-ic').closest('label').hidden = series;
      }
    });
    if (st.docBound) return;
    st.docBound = true;
    // Fill live defaults once the first poll lands (only into fields still empty).
    document.addEventListener('hydro:data', function () {
      if (!st.el) return;
      var lv = live(st.code);
      [['c1-e0', lv.elev && lv.elev.v.toFixed(2)], ['c2-e0', lv.elev && lv.elev.v.toFixed(2)], ['c2-q0', lv.out && Math.round(lv.out.v)],
        ['c2-ic', lv.inflowEst && lv.inflowEst.v], ['w-e0', lv.elev && lv.elev.v.toFixed(2)], ['w-in', lv.inflowEst && lv.inflowEst.v], ['w-out', lv.out && Math.round(lv.out.v)],
        ['w-q0', lv.out && Math.round(lv.out.v)]].forEach(function (f) {
        var el = st.el.querySelector('#' + f[0]);
        if (el && el.value === '' && f[1] != null) el.value = f[1];
      });
      var lb = st.el.querySelector('.dd-live');
      if (lb && lv.elev) lb.innerHTML = liveLine(byCode[st.code], lv);
      fillQmin(false);
      updateDir();
    });
  }

  // Mounted by the Tools page (js/views/tools.js) into its card grid, for one project.
  // host (optional): an element holding [data-calc-slot="whatif|plan|vol"] slots; the three cards move into them and the
  // host becomes the root for lookups and events (the Tools page's sections).
  H.calc = {
    mount: function (el, code, host) {
      st.el = st.root = el;
      if (byCode[code]) { if (code !== st.code) { st.plan = null; st.rule = null; st.qminEdited = false; } st.code = code; }
      render();
      if (host) {
        ['whatif', 'plan', 'vol'].forEach(function (x) {
          var slot = host.querySelector('[data-calc-slot="' + x + '"]'), c = el.querySelector('#calc-' + x);
          if (slot && c) slot.appendChild(c);
        });
        st.el = host;
      }
      bind();
      loadRating();
      loadTarget();
    }
  };
  H.views.calc = {
    title: 'Calculator',
    mount: H.calc.mount,
    _pacific: pacific,
    _minSrcText: minSrcText,
    _rampDefaults: rampDefaults,
    _rulesFor: rulesFor,
    _fcInflow: fcInflow,
    _recedingInflow: recedingInflow
  };
})(typeof self !== 'undefined' ? self : this);

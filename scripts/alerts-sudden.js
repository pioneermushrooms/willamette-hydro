/*
 * Sudden-change alerts, run by scripts/alerts.js evaluate() (owner: "I just need the alert as soon as it occurs … no
 * need for a constant alert for net difference"). Two kinds per project, each sent once per event:
 *
 *   surge  inflow jumps above its recent baseline by ≥ cfs (and ≥ frac × baseline). Baseline = the higher of the median
 *          of the readings 2–6 h back and the median of the readings 23–25 h back (the same hour yesterday: USACE's
 *          computed inflow at the peaking plants swings with the daily peaking; a daily swing is not a surge). Below a
 *          dam that is fed by another (LOP ← HCR, DEX ← LOP, BCL ← DET, FOS ← GPR) the upstream release (6-h mean an hour earlier, as
 *          USACE's 6-h computed inflow) is taken off first, so an upstream release change is not a surge (the release
 *          alerts cover it). Re-armed when the inflow is back within cfs / 2 of the baseline, ≥ quietHours after the
 *          alert. With basin rain over the last 12 h known (live runs) and under rainIn, the jump is sent as a suspect
 *          gage reading instead. In a storm several dams surge within hours: only the first rings; surges in the next
 *          STORM_HOURS arrive silently (ntfy priority 2).
 *   gage   a reading that cannot be right: inflow (or release) at or below −negCfs where its 6-h median was ≥ negCfs / 2
 *          ("Hills Creek inflow suspect: 450 → −100 cfs in 1 h (gage?)"; re-armed at ≥ 0), or the same value for
 *          flatHours (re-armed when it changes). Missing data (gapHours for the 15-min series, gapHoursHourly for the hourly
 *          computed inflows, seen on GAP_RUNS consecutive runs: USACE posts late now and then) is collected over all
 *          projects into one message (key 'gap'; a USACE outage is one alert, not 13); a quiet 'data back' note
 *          (key 'gapback') follows when an alerted dam's data returns.
 *
 * Inputs (scripts/alerts.js): inflow / release { CODE: {t, v} } (15-min USACE values, ≥ 26 h), upstream { CODE: {t, v} }
 * (the feeding dam's release), rainPast { CODE: inches in the last 12 h } (optional). Pure: state is changed in place
 * on the copy evaluate() passes.
 */
'use strict';

const HOUR = 3600e3;
const STORM_HOURS = 6;
const GAP_RUNS = 2;   // a missing-data gap must be seen on this many consecutive runs before it is sent
const F = require('./ntfy-format.js');
// Median spacing of a series' last readings, minutes (15 for the 15-min series, 60 for the hourly computed inflows).
// Is anything from the dam current: its pool or its release reading within lim? Pure.
function feedFresh(inputs, code, now, lim) {
  return ['elev', 'release'].some((k) => { const s = inputs[k] && inputs[k][code]; return s && s.t && s.t.length && now - s.t[s.t.length - 1] < lim; });
}
function stepMin(s) {
  const d = []; for (let i = Math.max(1, s.t.length - 8); i < s.t.length; i++) d.push(s.t[i] - s.t[i - 1]);
  return d.length ? median(d) / 60e3 : 15;
}
const UP_LAG = 1;   // h: the release shows in the computed inflow below about an hour later (year replay: DEX / BCL / FOS quietest at 1 h)
const UPSTREAM = { LOP: 'HCR', DEX: 'LOP', BCL: 'DET', FOS: 'GPR' };
const fmt = (v) => Math.round(v).toLocaleString('en-US');
const sgn = (v) => (v < 0 ? '−' : '') + fmt(Math.abs(v));

function median(a) {
  const s = a.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
// Value of {t, v} at time t: the last reading at or before t, no older than maxAge (default 75 min). Index-hinted.
function at(s, t, maxAge) {
  if (!s || !s.t || !s.t.length) return null;
  let lo = 0, hi = s.t.length - 1;
  if (s.t[0] > t) return null;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (s.t[m] <= t) lo = m; else hi = m - 1; }
  return t - s.t[lo] <= (maxAge || 75 * 60e3) && s.v[lo] != null && isFinite(s.v[lo]) ? s.v[lo] : null;
}
// Mean of a {t, v} series over (t − hours, t] (null when fewer than 3 readings).
function meanOver(s, t, hours) {
  if (!s || !s.t) return null;
  let sum = 0, n = 0;
  for (let i = s.t.length - 1; i >= 0 && s.t[i] > t - hours * HOUR; i--) if (s.t[i] <= t && s.v[i] != null && isFinite(s.v[i])) { sum += s.v[i]; n++; }
  return n >= 3 ? sum / n : null;
}
// Inflow less the feeding dam's release (6-h mean). Readings without an upstream value are left out.
function localSeries(inS, upS) {
  if (!upS) return inS;
  const out = { t: [], v: [] };
  inS.t.forEach((t, i) => { const u = meanOver(upS, t - UP_LAG * HOUR, 6); if (u != null && inS.v[i] != null) { out.t.push(t); out.v.push(inS.v[i] - u); } });
  return out;
}
// Baseline at time t: max(median 2–6 h back, median 23–25 h back). Null when the recent median is missing.
function baseline(s, t) {
  const b6 = median([2, 3, 4, 5, 6].map((h) => at(s, t - h * HOUR)));
  if (b6 == null) return null;
  const y = median([23, 24, 25].map((h) => at(s, t - h * HOUR)));
  return y == null ? b6 : Math.max(b6, y);
}

/*
 * Surge state machine over the readings of s newer than st.t (at most the last 3 h). Returns the alert
 * { t, v, base, onset, d } or null; updates st. onset = the first reading in the rise at ≥ 25 % of the threshold.
 */
// A release step at any of `rels` ({t, v} series) of ≥ thr between consecutive hours within the 2 h up to t.
function releaseStep(rels, t, thr) {
  return (rels || []).some((r) => [0, 1, 2].some((h) => { const a = at(r, t - h * HOUR), b = at(r, t - (h + 1) * HOUR); return a != null && b != null && Math.abs(a - b) >= thr; }));
}
// e.steep (off by default; measured, not yet chosen): also fire on a rise of ≥ cfs / 2 within 1 h from a reading ≥ 0
// (a jump back from a negative one is a gage recovering), before the baseline
// test passes; e.releaseFilter: not when a release step (same / feeding dam, rels) of that size came in the 2 h before.
function surgeStep(s, e, st, rels) {
  let hit = null;
  for (let i = 0; i < s.t.length; i++) {
    const t = s.t[i], v = s.v[i];
    if (t <= (st.t || 0) || t < s.t[s.t.length - 1] - 3 * HOUR || v == null) continue;
    st.t = t;
    const b = baseline(s, t);
    if (b == null) continue;
    const thr = Math.max(e.cfs, e.frac * Math.abs(b));
    if (st.active) { if (v - b < thr / 2 && t - st.at >= e.quietHours * HOUR) st.active = false; continue; }
    if (v - b >= thr) {
      let o = i;
      while (o > 0 && s.t[i] - s.t[o - 1] <= 6 * HOUR && s.v[o - 1] != null && s.v[o - 1] - b >= 0.25 * thr) o--;
      hit = { t, v, base: b, onset: s.t[o], d: v - b };
      Object.assign(st, { active: true, at: t, onset: s.t[o], base: Math.round(b), v: Math.round(v), trigger: 'baseline' });
    } else if (e.steep) {
      const p = at(s, t - HOUR, 30 * 60e3);
      if (p != null && p >= 0 && v - p >= e.cfs / 2 && !(e.releaseFilter && releaseStep(rels, t, e.cfs / 2))) {
        hit = { t, v, base: b, onset: t - HOUR, d: v - p, from: p, steep: true };
        Object.assign(st, { active: true, at: t, onset: t - HOUR, base: Math.round(b), v: Math.round(v), from: Math.round(p), trigger: 'steep' });
      }
    }
  }
  return hit;
}

// Reading ≤ −negCfs where the 6-h median was ≥ negCfs / 2 (clearly positive); re-armed at ≥ 0. Returns { t, from, v,
// mins } or null: from = the reading 1 h before when it was ≥ 0 (mins 60), else the 6-h median (mins null).
function negStep(s, e, st) {
  let hit = null;
  for (let i = 0; i < s.t.length; i++) {
    const t = s.t[i], v = s.v[i];
    if (t <= (st.t || 0) || t < s.t[s.t.length - 1] - 3 * HOUR || v == null) continue;
    st.t = t;
    if (st.active) { if (v >= 0) st.active = false; continue; }
    const b = median([1, 2, 3, 4, 5, 6].map((h) => at(s, t - h * HOUR)));
    if (v <= -e.negCfs && b != null && b >= e.negCfs / 2) {
      const from = at(s, t - HOUR, 30 * 60e3), ok = from != null && from >= 0;
      hit = { t, v, from: ok ? from : b, mins: ok ? 60 : null };
      Object.assign(st, { active: true, at: t, v: Math.round(v) });
    }
  }
  return hit;
}

// The last reading unchanged for ≥ flatHours (≥ 4 readings). Returns { since, v } or null.
function flatRun(s, hours) {
  const n = s && s.t ? s.t.length : 0;
  if (n < 4) return null;
  const v = s.v[n - 1];
  let i = n - 1;
  while (i > 0 && s.v[i - 1] === v) i--;
  return v != null && s.t[n - 1] - s.t[i] >= hours * HOUR && n - i >= 4 ? { since: s.t[i], v } : null;
}

/*
 * The sudden-change alerts due now. eff(type, code) → settings; nm(code) → name; link(code) → click URL; hhmm(t).
 * Returns msgs; state (evaluate()'s copy) is updated in place.
 */
function evaluate(inputs, state, now, eff, nm, link, hhmm) {
  const msgs = [], gaps = [];
  const codes = Object.keys(Object.assign({}, inputs.inflow, inputs.release)).sort();
  codes.forEach((code) => {
    const es = eff('surge', code), eg = eff('gage', code), inS = inputs.inflow && inputs.inflow[code];
    if (es.on && inS && inS.t && inS.t.length) {
      const up = UPSTREAM[code], loc = up ? localSeries(inS, inputs.upstream && inputs.upstream[code]) : inS;
      const key = 'surge:' + code, st = Object.assign({}, state[key]), h = (!up || (inputs.upstream && inputs.upstream[code])) ? surgeStep(loc, es, st, [inputs.release && inputs.release[code], up && inputs.upstream && inputs.upstream[code]].filter(Boolean)) : null;
      state[key] = st;
      if (h) {
        const rp = inputs.rainPast && inputs.rainPast[code], dry = rp != null && rp < es.rainIn;
        const span = h.steep ? '1 h' : F.dur(h.t - h.onset), lead = up ? 'Local in ' : 'In ', from = h.steep ? h.from : h.base;
        const head = [lead + F.fmt(from) + ' → ' + F.fmt(h.v) + ' cfs', F.signed(h.v - from) + ' cfs in ' + span];
        msgs.push(dry
          ? { key, kind: 'gage', title: F.title(nm(code), 'inflow suspect'), message: F.body(head.concat(['No rain in 12 h', 'Gage or data error?'], F.context(inputs, code, { noRain: true }), [F.time(h.t)])), click: link(code), tags: ['grey_question'], priority: 3 }
          : { key, kind: 'surge', title: F.title(nm(code), (up ? 'local ' : '') + (h.steep ? 'inflow rising fast' : 'inflow surge')), message: F.body(head.concat(F.context(inputs, code), [F.time(h.t)])), click: link(code), tags: ['ocean'], priority: 4, steep: !!h.steep });
      }
    }
    if (!eg.on) return;
    const key = 'gage:' + code, st = Object.assign({}, state[key]), parts = [];
    [['inflow', inS], ['release', inputs.release && inputs.release[code]]].forEach(([what, s]) => {
      if (!s || !s.t || !s.t.length) return;
      const ns = Object.assign({}, st[what]), h = negStep(s, eg, ns);
      st[what] = ns;
      if (h) parts.push({ what, lines: [(what === 'inflow' ? 'In ' : 'Out ') + F.minus(h.from) + ' → ' + F.minus(h.v) + ' cfs' + (h.mins ? ' in 1 h' : '')] });
    });
    if (inS && inS.t && inS.t.length) {
      const f = flatRun(inS, eg.flatHours);
      if (f && !st.flat) { parts.push({ what: 'inflow', lines: ['In stuck at ' + F.minus(f.v) + ' cfs', 'Since ' + F.time(f.since)] }); st.flat = true; }
      else if (!f) st.flat = false;
      // Missing data = nothing new from the dam at all: inflow AND pool AND outflow stale. USACE's computed inflow alone
      // stalls now and then (LOP / GPR / DET overnight 2026-12-16) while the pool and release keep coming; that is
      // not a feed failure (the page and data/glance.json show an estimate from pool + outflow meanwhile).
      const last = inS.t[inS.t.length - 1], hourly = stepMin(inS) >= 50, lim = (hourly ? eg.gapHoursHourly : eg.gapHours) * HOUR;
      if (now - last >= lim && !feedFresh(inputs, code, now, lim)) gaps.push({ code, last });
    } else if (inS && inS.t && !feedFresh(inputs, code, now, eg.gapHours * HOUR)) gaps.push({ code, last: null });   // fetched, nothing in the window
    state[key] = st;
    if (parts.length) msgs.push({ key, kind: 'gage', title: F.title(nm(code), parts[0].what + ' suspect'), message: F.body([].concat(...parts.map((x) => x.lines), ['Gage or data error?', F.time(now)])), click: link(code), tags: ['grey_question'], priority: 3 });
  });
  // Storms raise several dams within hours: the first surge rings (priority 4); surges within STORM_HOURS after a
  // ringing one arrive silently (priority 2), still one message each.
  msgs.filter((m) => m.kind === 'surge').forEach((m) => {
    const L = state.surgeLoud;
    if (L && now - L.at < STORM_HOURS * HOUR) m.priority = 2; else state.surgeLoud = { at: now, code: m.key.slice(6) };
  });
  // Missing inflow (USACE posts late now and then: a gap must last GAP_RUNS runs, past gapHours, or gapHoursHourly for
  // the hourly series): one message for all dams newly out; a quiet "data back" note when an alerted dam's data returns.
  // state from before 2026-12-16 counted inflow-only stalls: start over silently (no "data back" for those)
  const G = Object.assign({ codes: [], pending: {}, since: {} }, state.gap && state.gap.v === 2 ? state.gap : {}), outNow = {}, msgsGap = [];
  gaps.forEach((g) => { outNow[g.code] = g; });
  const pending = {}; Object.keys(outNow).forEach((c) => { pending[c] = (G.pending[c] || 0) + 1; });
  const fresh = Object.keys(outNow).filter((c) => pending[c] >= GAP_RUNS && G.codes.indexOf(c) < 0).sort().map((c) => outNow[c]);
  const back = G.codes.filter((c) => !outNow[c]).sort();
  if (fresh.length) {
    const lastT = fresh.map((g) => g.last).filter((x) => x != null), newest = lastT.length ? Math.max.apply(null, lastT) : null;
    const many = fresh.length >= 3, names = fresh.map((g) => many ? g.code : nm(g.code));
    msgsGap.push({ key: 'gap', kind: 'gage', title: many ? 'USACE data · stalled' : F.title(fresh.length === 1 ? nm(fresh[0].code) : 'USACE data', 'no USACE data'),
      message: F.body([].concat(fresh.length > 1 ? F.wrap('No data: ', names) : [], newest != null ? ['Last reading ' + F.time(newest), F.dur(now - newest) + ' ago'] : ['No reading in 30 h'], [F.time(now)])),
      click: link(fresh[0].code), tags: ['grey_question'], priority: 2 });
  }
  if (back.length) {
    const many = back.length >= 3, lastOf = (c) => { const s = inputs.inflow && inputs.inflow[c]; return s && s.t && s.t.length ? s.t[s.t.length - 1] : null; };
    const t0 = Math.min.apply(null, back.map((c) => G.since[c] || now)), lt = back.map(lastOf).filter((x) => x != null);
    msgsGap.push({ key: 'gapback', kind: 'gage', title: back.length === 1 ? F.title(nm(back[0]), 'data back') : 'USACE data · back',
      message: F.body([].concat(back.length > 1 ? F.wrap('Data back: ', many ? back : back.map(nm)) : [], lt.length ? ['Latest reading ' + F.time(Math.max.apply(null, lt))] : [], ['Back after ' + F.dur(now - t0)], [F.time(now)])),
      click: link(back[0]), tags: ['white_check_mark'], priority: 2 });
    state.gapback = { at: now, codes: back };
  }
  const codesNow = G.codes.filter((c) => outNow[c]).concat(fresh.map((g) => g.code)).sort(), since = {};
  codesNow.forEach((c) => { since[c] = G.since[c] || now; });
  state.gap = { v: 2, codes: codesNow, pending, since, at: fresh.length ? now : G.at || now };
  msgs.push(...msgsGap);
  return msgs;
}

module.exports = { feedFresh, stepMin, GAP_RUNS, releaseStep, STORM_HOURS, UPSTREAM, median, at, meanOver, localSeries, baseline, surgeStep, negStep, flatRun, evaluate };

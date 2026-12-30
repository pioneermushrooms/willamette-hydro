/*
 * Alert settings model (data/alerts/config.json), shared by the setup page (#/alerts) and check.js.
 * Defaults + per-site overrides: a project's value for a type is defaults[type] with projects[code][type] laid over it;
 * rain basins and flood gauges use the top-level rain / flood values with rain.overrides[basin] / flood.overrides[id].
 * Overrides equal to the default are dropped, so the file only lists real differences.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.HYDRO = root.HYDRO || {};
  root.HYDRO.alertsConfig = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CATS = ['action', 'minor', 'moderate', 'major'];
  // Field specs: kind, limits, and the default when the file has none.
  // Field specs as in scripts/alerts.js (normalize / SPEC): kind, limits, default.
  var SPEC = {
    release: { on: { kind: 'bool', def: true }, pct: { kind: 'num', min: 0.01, max: 5, def: 0.2 }, cfs: { kind: 'num', min: 1, max: 1e6, def: 200 }, meanHours: { kind: 'int', min: 1, max: 48, def: 1 } },
    net: { on: { kind: 'bool', def: false }, cfs: { kind: 'num', min: 1, max: 1e6, def: 2000 }, holdHours: { kind: 'int', min: 1, max: 48, def: 2 }, meanHours: { kind: 'int', min: 1, max: 48, def: 1 } },
    netAccel: { on: { kind: 'bool', def: false }, cfsPerHour: { kind: 'num', min: 1, max: 1e6, def: 300 }, hours: { kind: 'int', min: 1, max: 24, def: 3 }, meanHours: { kind: 'int', min: 1, max: 48, def: 1 } },
    // Inflow / outflow divergence accelerating (rate over `hours` ≥ cfsPerHour and ≥ ratio × the window before).
    diverge: { on: { kind: 'bool', def: false }, cfsPerHour: { kind: 'num', min: 1, max: 1e6, def: 100 }, ratio: { kind: 'num', min: 1, max: 10, def: 2 }, hours: { kind: 'int', min: 1, max: 12, def: 3 }, meanHours: { kind: 'int', min: 1, max: 48, def: 1 }, direction: { kind: 'choice', values: ['fill', 'draft', 'both'], def: 'fill' } },
    // Net changes sign (a filling pool starts drafting, or the reverse).
    netFlip: { on: { kind: 'bool', def: true }, minCfs: { kind: 'num', min: 1, max: 1e6, def: 200 }, pct: { kind: 'num', min: 0, max: 1, def: 0.1 }, holdHours: { kind: 'int', min: 1, max: 48, def: 2 }, meanHours: { kind: 'int', min: 1, max: 48, def: 1 }, quietHours: { kind: 'int', min: 0, max: 72, def: 6 } },
    // Sudden changes (scripts/alerts-sudden.js): inflow jump over its recent baseline; impossible / stuck / missing readings.
    surge: { on: { kind: 'bool', def: false }, cfs: { kind: 'num', min: 1, max: 1e6, def: 500 }, frac: { kind: 'num', min: 0, max: 5, def: 0.2 }, quietHours: { kind: 'int', min: 0, max: 72, def: 6 }, rainIn: { kind: 'num', min: 0, max: 5, def: 0.05 }, steep: { kind: 'bool', def: false }, releaseFilter: { kind: 'bool', def: false } },
    gage: { on: { kind: 'bool', def: false }, negCfs: { kind: 'num', min: 1, max: 1e6, def: 100 }, flatHours: { kind: 'int', min: 2, max: 72, def: 12 }, gapHours: { kind: 'int', min: 1, max: 48, def: 4 }, gapHoursHourly: { kind: 'int', min: 1, max: 48, def: 6 } },
    rain: { on: { kind: 'bool', def: true }, in24: { kind: 'num', min: 0.01, max: 50, def: 1 }, in72: { kind: 'num', min: 0.01, max: 100, def: 2 } },
    flood: { on: { kind: 'bool', def: true }, category: { kind: 'cat', def: 'action' } },
    // Forecast alert (scripts/alerts-forecast.js): the pool forecast passes the governing target within `hours`.
    poolfc: { on: { kind: 'bool', def: false }, hours: { kind: 'int', min: 6, max: 120, def: 36 }, confidence: { kind: 'choice', values: ['line', 'band'], def: 'line' } },
    // Ramp-limit alert (scripts/alerts-ramp.js): the release changed faster than the published ramp limit (js/ramps.js).
    ramp: { on: { kind: 'bool', def: true } }
  };
  // Forecast updates during an active alert, top level only (scripts/alerts.js): rain re-alerts when its 24-h or 72-h
  // forecast rises by both riseIn and riseFrac; downgrade sends a note when it eases; flood re-alerts when the crest rises riseFt.
  var RISE = {
    rain: { riseIn: { kind: 'num', min: 0.01, max: 20, def: 0.5 }, riseFrac: { kind: 'num', min: 0.05, max: 10, def: 0.5 }, downgrade: { kind: 'bool', def: true } },
    flood: { riseFt: { kind: 'num', min: 0.05, max: 20, def: 0.5 } }
  };
  var NO_FLIP = ['DEX', 'BCL'];   // re-regulating pools (scripts/alerts.js)
  var PROJECT_TYPES = ['release', 'net', 'netAccel', 'diverge', 'netFlip', 'surge', 'gage', 'poolfc', 'ramp'];
  // On by default but following a dam's mute (every other type off): netFlip and ramp (scripts/alerts.js eff()).
  var AUTO_TYPES = ['netFlip', 'ramp'];
  // Dams with a ramp-limit alert (scripts/alerts-ramp.js DAMS): rules in js/ramps.js; LOP is unrestricted, the Santiam not included.
  var RAMP_DAMS = ['HCR', 'DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN'];

  function clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }
  function own(o, k) { return o != null && Object.prototype.hasOwnProperty.call(o, k); }

  // Fill in the new structure around an older file. Legacy release.pct / cfs seed defaults.release.
  // Morning brief (scripts/brief.js normalizeBrief has the same rules): { on, hour 0–23 Pacific, sections (ordered
  // subset of BRIEF_SECTIONS = line order), offFt, fastFt (> 0) }.
  var BRIEF_SECTIONS = ['releases', 'pools', 'rain', 'crests', 'mainstem', 'alerts'];
  var BRIEF_DEF = { on: true, hour: 6, offFt: 5, fastFt: 1.5 };
  function briefProblems(b) {
    var e = [];
    if (b == null) return e;
    if (typeof b !== 'object' || Array.isArray(b)) return ['Morning brief: not an object'];
    if (own(b, 'on') && typeof b.on !== 'boolean') e.push('Morning brief on: not true / false');
    if (own(b, 'hour') && !(typeof b.hour === 'number' && Math.round(b.hour) === b.hour && b.hour >= 0 && b.hour <= 23)) e.push('Morning brief hour: 0–23');
    ['offFt', 'fastFt'].forEach(function (k) { if (own(b, k) && !(typeof b[k] === 'number' && b[k] > 0 && b[k] < 200)) e.push('Morning brief ' + k + ': a positive number'); });
    if (own(b, 'sections') && !(Array.isArray(b.sections) && b.sections.every(function (x) { return BRIEF_SECTIONS.indexOf(x) >= 0; }))) e.push('Morning brief sections: from ' + BRIEF_SECTIONS.join(', '));
    return e;
  }

  // The site's event feed sent to the phone (scripts/alerts-events.js): { on, alert, watch, kinds: { rain … forecast } },
  // top level only. Release / net-flow changes have their own alerts and are not kinds here.
  var EVENT_KINDS = ['rain', 'wind', 'fire', 'alert', 'power', 'forecast'];
  var EVENTS_DEF = { on: true, alert: true, watch: false };
  function eventsProblems(e) {
    var out = [];
    if (e == null) return out;
    if (typeof e !== 'object' || Array.isArray(e)) return ['Site events: not an object'];
    Object.keys(e).forEach(function (k) {
      if (k === 'kinds') return;
      if (!own(EVENTS_DEF, k)) out.push('Site events: unknown setting "' + k + '"');
      else if (typeof e[k] !== 'boolean') out.push('Site events ' + k + ': not true / false');
    });
    if (e.kinds != null) {
      if (typeof e.kinds !== 'object' || Array.isArray(e.kinds)) out.push('Site events kinds: not an object');
      else Object.keys(e.kinds).forEach(function (k) {
        if (EVENT_KINDS.indexOf(k) < 0) out.push('Site events: unknown kind "' + k + '"' + (k === 'release' || k === 'net' ? ' (covered by the release / net-flow alerts)' : ''));
        else if (typeof e.kinds[k] !== 'boolean') out.push('Site events kind ' + k + ': not true / false');
      });
    }
    return out;
  }
  // NWS mainstem forecast alert (Salem / Albany below their minimum within `days`): { on, days 1–10 }.
  var MSFC_DEF = { on: false, days: 5 };
  function msfcProblems(m) {
    var e = [];
    if (m == null) return e;
    if (typeof m !== 'object' || Array.isArray(m)) return ['Mainstem forecast: not an object'];
    if (own(m, 'on') && typeof m.on !== 'boolean') e.push('Mainstem forecast on: not true / false');
    if (own(m, 'days') && !(typeof m.days === 'number' && Math.round(m.days) === m.days && m.days >= 1 && m.days <= 10)) e.push('Mainstem forecast days: 1–10');
    return e;
  }
  // Pool-forecast alerts do not apply to the re-regulating power pools.
  var NO_POOLFC = ['DEX', 'BCL'];

  function normalize(cfg0) {
    var c = clone(cfg0) || {};
    c.release = c.release || {};
    c.rain = c.rain || {};
    c.flood = c.flood || {};
    c.defaults = c.defaults || {};
    PROJECT_TYPES.forEach(function (t) {
      var d = c.defaults[t] = c.defaults[t] || {};
      Object.keys(SPEC[t]).forEach(function (f) {
        if (!own(d, f)) d[f] = t === 'release' && f !== 'on' && own(c.release, f) ? c.release[f] : SPEC[t][f].def;
      });
    });
    c.projects = c.projects || {};
    ['rain', 'flood'].forEach(function (t) {
      Object.keys(SPEC[t]).forEach(function (f) { if (!own(c[t], f)) c[t][f] = SPEC[t][f].def; });
      Object.keys(RISE[t]).forEach(function (f) { if (!own(c[t], f)) c[t][f] = RISE[t][f].def; });
      c[t].overrides = c[t].overrides || {};
    });
    if (c.mainstemFc == null || (typeof c.mainstemFc === 'object' && !Array.isArray(c.mainstemFc))) {
      var ms = c.mainstemFc = c.mainstemFc || {};
      Object.keys(MSFC_DEF).forEach(function (k) { if (!own(ms, k)) ms[k] = MSFC_DEF[k]; });
    }
    if (c.events == null || (typeof c.events === 'object' && !Array.isArray(c.events))) {
      var ev = c.events = c.events || {};
      Object.keys(EVENTS_DEF).forEach(function (k) { if (!own(ev, k)) ev[k] = EVENTS_DEF[k]; });
      if (ev.kinds == null || typeof ev.kinds !== 'object' || Array.isArray(ev.kinds)) ev.kinds = ev.kinds == null ? {} : ev.kinds;
      if (typeof ev.kinds === 'object' && !Array.isArray(ev.kinds)) EVENT_KINDS.forEach(function (k) { if (!own(ev.kinds, k)) ev.kinds[k] = true; });
    }
    if (c.brief == null || (typeof c.brief === 'object' && !Array.isArray(c.brief))) {
      var b = c.brief = c.brief || {};
      Object.keys(BRIEF_DEF).forEach(function (k) { if (!own(b, k)) b[k] = BRIEF_DEF[k]; });
      if (!own(b, 'sections')) b.sections = BRIEF_SECTIONS.slice();
    }
    return c;
  }

  // Where a group's defaults live: projects -> defaults[type]; rain / flood -> the top-level block.
  function baseOf(c, group, type) { return group === 'project' ? c.defaults[type] : c[group]; }
  function overOf(c, group, key, type, make) {
    if (group === 'project') {
      if (make) { c.projects[key] = c.projects[key] || {}; c.projects[key][type] = c.projects[key][type] || {}; }
      return c.projects[key] && c.projects[key][type];
    }
    if (make) c[group].overrides[key] = c[group].overrides[key] || {};
    return c[group].overrides[key];
  }
  function fieldsOf(group, type) { return Object.keys(SPEC[group === 'project' ? type : group]); }

  // Effective setting for one site (key null: the defaults).
  function effective(c, group, key, type) {
    var base = baseOf(c, group, type), out = {};
    fieldsOf(group, type).forEach(function (f) { out[f] = base[f]; });
    var o = key == null ? null : overOf(c, group, key, type);
    if (o) Object.keys(o).forEach(function (f) { out[f] = o[f]; });
    if (group === 'project' && type === 'netFlip' && key != null) {   // as scripts/alerts.js eff()
      var oo = o || {}, pc = c.projects && c.projects[key];
      if (out.on && oo.on !== true && (NO_FLIP.indexOf(key) >= 0 || (pc && PROJECT_TYPES.every(function (t) { return AUTO_TYPES.indexOf(t) >= 0 || !effective(c, group, key, t).on; })))) out.on = false;
      if (!own(oo, 'meanHours')) out.meanHours = Math.max(out.meanHours || 1, effective(c, group, key, 'release').meanHours || 1);
    }
    if (group === 'project' && type === 'ramp' && key != null) {   // as scripts/alerts.js eff(): the ramp dams only; a muted dam stays muted
      var ro = o || {}, rpc = c.projects && c.projects[key];
      if (out.on && ro.on !== true && (RAMP_DAMS.indexOf(key) < 0 || (rpc && PROJECT_TYPES.every(function (t) { return AUTO_TYPES.indexOf(t) >= 0 || !effective(c, group, key, t).on; })))) out.on = false;
      if (RAMP_DAMS.indexOf(key) < 0) out.on = false;
    }
    return out;
  }
  function isOverridden(c, group, key, type, field) { var o = key == null ? null : overOf(c, group, key, type); return !!o && own(o, field); }

  // Set one value. key null sets the default (and drops overrides that now equal it); an override equal to the
  // default is removed, and empty override objects with it.
  function setValue(c, group, key, type, field, value) {
    if (key == null) {
      baseOf(c, group, type)[field] = value;
      var all = group === 'project' ? Object.keys(c.projects) : Object.keys(c[group].overrides);
      all.forEach(function (k) { var o = overOf(c, group, k, type); if (o && own(o, field) && o[field] === value) delete o[field]; });
    } else if (baseOf(c, group, type)[field] === value) {
      var o2 = overOf(c, group, key, type);
      if (o2) delete o2[field];
    } else overOf(c, group, key, type, true)[field] = value;
    prune(c);
  }
  function resetSite(c, group, key) {
    if (group === 'project') delete c.projects[key]; else delete c[group].overrides[key];
  }
  function prune(c) {
    Object.keys(c.projects).forEach(function (k) {
      Object.keys(c.projects[k]).forEach(function (t) { if (!Object.keys(c.projects[k][t]).length) delete c.projects[k][t]; });
      if (!Object.keys(c.projects[k]).length) delete c.projects[k];
    });
    ['rain', 'flood'].forEach(function (g) { Object.keys(c[g].overrides).forEach(function (k) { if (!Object.keys(c[g].overrides[k]).length) delete c[g].overrides[k]; }); });
  }

  function checkField(spec, v) {
    if (spec.kind === 'bool') return typeof v === 'boolean';
    if (spec.kind === 'cat') return CATS.indexOf(v) >= 0;
    if (spec.kind === 'choice') return spec.values.indexOf(v) >= 0;
    if (typeof v !== 'number' || !isFinite(v) || v < spec.min || v > spec.max) return false;
    return spec.kind !== 'int' || Math.round(v) === v;
  }
  // -> list of problems (empty when the file can be saved). known: { projects: [codes], rain: [basins], flood: [ids] }.
  function validate(c, known) {
    var errs = [], chk = function (where, spec, obj) {
      Object.keys(obj || {}).forEach(function (f) {
        if (!spec[f]) errs.push(where + ': unknown setting "' + f + '"');
        else if (!checkField(spec[f], obj[f])) errs.push(where + ' ' + f + ': ' + JSON.stringify(obj[f]) + ' is not valid');
      });
    };
    PROJECT_TYPES.forEach(function (t) { chk('Defaults ' + t, SPEC[t], c.defaults && c.defaults[t]); });
    Object.keys(c.projects || {}).forEach(function (k) {
      if (known && known.projects && known.projects.indexOf(k) < 0) errs.push('Unknown project ' + k);
      Object.keys(c.projects[k]).forEach(function (t) { if (!SPEC[t] || PROJECT_TYPES.indexOf(t) < 0) errs.push(k + ': unknown alert type ' + t); else chk(k + ' ' + t, SPEC[t], c.projects[k][t]); });
    });
    ['rain', 'flood'].forEach(function (g) {
      var top = {};
      Object.keys(SPEC[g]).forEach(function (f) { if (c[g] && own(c[g], f)) top[f] = c[g][f]; });
      chk('Defaults ' + g, SPEC[g], top);
      var rise = {};
      Object.keys(RISE[g]).forEach(function (f) { if (c[g] && own(c[g], f)) rise[f] = c[g][f]; });
      chk('Forecast rise ' + g, RISE[g], rise);
      Object.keys((c[g] && c[g].overrides) || {}).forEach(function (k) {
        if (known && known[g] && known[g].indexOf(k) < 0) errs.push('Unknown ' + (g === 'rain' ? 'basin' : 'gauge') + ' ' + k);
        chk(k, SPEC[g], c[g].overrides[k]);
      });
    });
    errs = errs.concat(briefProblems(c.brief), msfcProblems(c.mainstemFc), eventsProblems(c.events));
    if (c.rain && c.rain.in72 < c.rain.in24) errs.push('Rain defaults: 72 h total is below the 24 h one');
    return errs;
  }

  // File text: 2-space JSON. A file that still has the old top-level release.pct / cfs keeps them in step with the
  // defaults, so an older alerts.js reads the same values.
  function serialize(c) {
    var o = clone(c);
    if (o.release && own(o.release, 'pct')) o.release.pct = o.defaults.release.pct;
    if (o.release && own(o.release, 'cfs')) o.release.cfs = o.defaults.release.cfs;
    return JSON.stringify(o, null, 2) + '\n';
  }

  // ---- Changes, for "N unsaved" and for re-applying edits on top of a newer file (save conflict) ----
  function flatten(o, pre, out) {
    out = out || {};
    if (o !== null && typeof o === 'object' && !Array.isArray(o)) Object.keys(o).forEach(function (k) { flatten(o[k], pre ? pre + '\u0001' + k : k, out); });
    else out[pre] = JSON.stringify(o);
    return out;
  }
  // -> [{ path: [..], value | del: true }] from a to b.
  function changes(a, b) {
    var fa = flatten(a), fb = flatten(b), out = [];
    Object.keys(fb).forEach(function (p) { if (fa[p] !== fb[p]) out.push({ path: p.split('\u0001'), value: JSON.parse(fb[p]) }); });
    Object.keys(fa).forEach(function (p) { if (!(p in fb)) out.push({ path: p.split('\u0001'), del: true }); });
    return out;
  }
  function applyChanges(c0, list) {
    var c = clone(c0);
    list.forEach(function (ch) {
      var o = c, p = ch.path;
      for (var i = 0; i < p.length - 1; i++) {
        if (o[p[i]] == null || typeof o[p[i]] !== 'object') { if (ch.del) return; o[p[i]] = {}; }
        o = o[p[i]];
      }
      if (ch.del) delete o[p[p.length - 1]]; else o[p[p.length - 1]] = ch.value;
    });
    return c;
  }

  // ---- Backtest preview: alerts per month at a setting, from data/alerts/backtest.json rows -----------------
  // Exact row -> { n, approx: false }. Rows that differ from the setting in one threshold only -> linear between the
  // two nearest (clamped) -> approx. Otherwise the nearest row by relative distance -> approx. No rows -> null.
  function rate(rows, eff, spec) {
    if (!rows || !rows.length) return null;
    // Rows may leave out a field at its default (e.g. meanHours 1).
    if (spec) rows = rows.map(function (r) { var o = {}; Object.keys(spec).forEach(function (k) { if (spec[k].kind !== 'bool') o[k] = own(r, k) ? r[k] : spec[k].def; }); Object.keys(r).forEach(function (k) { if (!own(o, k)) o[k] = r[k]; }); return o; });
    var keys = Object.keys(rows[0]).filter(function (k) { return k !== 'perMonth' && typeof rows[0][k] === 'number' && typeof eff[k] === 'number'; });
    var cats = Object.keys(rows[0]).filter(function (k) { return k !== 'perMonth' && typeof rows[0][k] === 'string'; });
    var pool = rows.filter(function (r) { return cats.every(function (k) { return r[k] === eff[k]; }); });
    if (!pool.length) return null;
    var same = function (r, skip) { return keys.every(function (k) { return k === skip || Math.abs(r[k] - eff[k]) < 1e-9; }); };
    var ex = pool.filter(function (r) { return same(r, null); })[0];
    if (ex) return { n: ex.perMonth, approx: false, row: ex };
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i], line = pool.filter(function (r) { return same(r, k); }).sort(function (a, b) { return a[k] - b[k]; });
      if (line.length >= 2) {
        var v = eff[k];
        if (v <= line[0][k]) return { n: line[0].perMonth, approx: true };
        if (v >= line[line.length - 1][k]) return { n: line[line.length - 1].perMonth, approx: true };
        for (var j = 1; j < line.length; j++) if (line[j][k] >= v) {
          var a = line[j - 1], b = line[j], f = (v - a[k]) / (b[k] - a[k]);
          return { n: a.perMonth + f * (b.perMonth - a.perMonth), approx: true };
        }
      }
    }
    var best = null, bd = Infinity;
    pool.forEach(function (r) { var d = 0; keys.forEach(function (q) { d += Math.abs(Math.log((r[q] || 1e-9) / (eff[q] || 1e-9))); }); if (d < bd) { bd = d; best = r; } });
    return best ? { n: best.perMonth, approx: true } : null;
  }
  function rateFor(bt, group, key, type, eff) {
    if (!bt) return null;
    var rows = group === 'project' ? bt.projects && bt.projects[key] && bt.projects[key][type] : bt[group] && bt[group][key];
    return rate(rows, eff, SPEC[group === 'project' ? type : group]);
  }
  // The backtest's suggestion for a project and type (lowest threshold at <= 2 alerts a month), or null.
  function suggested(bt, key, type) { var p = bt && bt.projects && bt.projects[key]; return (p && p.suggested && p.suggested[type]) || null; }
  /*
   * Forecast-alert backtest (data/alerts/forecast-backtest.json) for a project at { hours, confidence }: the run with
   * those hours and confidence, else the nearest hours with the same confidence (approx: true). -> { perMonth,
   * falseAlarm, warned, realCrossings, hours, confidence, approx } or null.
   */
  function fcRate(fbt, code, eff) {
    var runs = (fbt && fbt.runs || []).filter(function (r) { return r.confidence === eff.confidence && r.projects && r.projects[code]; });
    if (!runs.length) return null;
    var best = runs.slice().sort(function (a, b) { return Math.abs(a.hours - eff.hours) - Math.abs(b.hours - eff.hours) || a.hours - b.hours; })[0], p = best.projects[code];
    return { perMonth: p.perMonth, falseAlarm: p.falseAlarm, warned: p.warned, realCrossings: p.realCrossings, hours: best.hours, confidence: best.confidence, approx: best.hours !== eff.hours };
  }
  function hasRates(bt, group) { var g = bt && (group === 'project' ? bt.projects : bt[group]); return !!g && Object.keys(g).length > 0; }

  return { CATS: CATS, SPEC: SPEC, PROJECT_TYPES: PROJECT_TYPES, normalize: normalize, effective: effective, isOverridden: isOverridden,
    setValue: setValue, resetSite: resetSite, validate: validate, serialize: serialize, changes: changes, applyChanges: applyChanges,
    rate: rate, rateFor: rateFor, suggested: suggested, hasRates: hasRates, BRIEF_SECTIONS: BRIEF_SECTIONS, BRIEF_DEF: BRIEF_DEF, EVENT_KINDS: EVENT_KINDS, EVENTS_DEF: EVENTS_DEF, RISE: RISE, MSFC_DEF: MSFC_DEF, NO_POOLFC: NO_POOLFC, fcRate: fcRate, RAMP_DAMS: RAMP_DAMS };
});

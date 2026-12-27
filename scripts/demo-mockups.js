#!/usr/bin/env node
/*
 * Mock-ups of the Power BI report described in demo/powerbi/README.md (5 pages + the first guide steps), rendered as
 * HTML in Power BI's look and screenshotted at 1600×900 with Playwright. Numbers come from the published tables
 * (data/demo/*.csv, scripts/demo-export.js), aggregated the way each page's DAX measure would. Not Power BI output.
 *
 *   node scripts/demo-mockups.js [--out DIR] [--tour DIR]   -> DIR/powerbi-page-1.png … -9.png, powerbi-guide.png (default docs/previews)
 *   Pages 2–5 (capabilities tour) use the live-site screenshots of scripts/demo-tour.js (--tour, default data/demo-tour).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..'), D = path.join(ROOT, 'data', 'demo');
const OUT = process.argv.indexOf('--out') > 0 ? path.resolve(process.argv[process.argv.indexOf('--out') + 1]) : path.join(ROOT, 'docs', 'previews');

// ---- CSV ----------------------------------------------------------------------------------------------------------
function csv(name) {
  const txt = fs.readFileSync(path.join(D, name + '.csv'), 'utf8').trim(), rows = [];
  let i = 0, row = [], cell = '', q = false;
  for (; i < txt.length; i++) {
    const c = txt[i];
    if (q) { if (c === '"') { if (txt[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c;
  }
  row.push(cell); rows.push(row);
  const h = rows.shift();
  return rows.map((r) => { const o = {}; h.forEach((k, j) => { const v = r[j]; o[k] = v === '' ? null : (/^-?\d+(\.\d+)?$/.test(v) ? +v : v); }); return o; });
}
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pct = (v, d) => (v == null ? '' : (v * 100).toFixed(d == null ? 1 : d) + '%');
const num = (v, d) => (v == null ? '' : Number(v).toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }));

const LOC = csv('dim_location'), NAME = {}; LOC.forEach((l) => { NAME[l.location_id] = l.name; });
const DAMS = LOC.filter((l) => l.location_type === 'dam').sort((a, b) => a.sort_order - b.sort_order).map((l) => l.location_id);
const POINTS = LOC.filter((l) => l.location_type === 'control point').sort((a, b) => a.sort_order - b.sort_order).map((l) => l.location_id);
const SRC = {}; csv('dim_source').forEach((s) => { SRC[s.source_id] = s; });

// ---- Measures, computed as the DAX in demo/powerbi/measures.js would ------------------------------------------------
const sched = csv('fact_schedule_daily'), pool = csv('fact_pool_target_daily');
const minMet = (f) => { const r = sched.filter((x) => x.min_applies === 1 && f(x)); return r.length ? r.filter((x) => x.min_met === 1).length / r.length : null; };
const inBand = (f) => { const r = pool.filter((x) => x.miss_ft != null && f(x)); return r.length ? r.filter((x) => x.miss_ft <= 2).length / r.length : null; };
const sc = csv('fact_scorecard').filter((x) => x.window === 'WY2015-2026'), MET = csv('dim_metric');
const flood = csv('fact_flood_days_yearly'), fsk = csv('fact_forecast_skill'), noise = csv('fact_alert_noise'), cross = csv('fact_pool_crossings'), alerts = csv('fact_alert_events');
const feats = csv('dim_feature').sort((a, b) => a.sort_order - b.sort_order), fm = csv('fact_feature_metrics');
const S = JSON.parse(fs.readFileSync(path.join(D, 'summary.json'), 'utf8'));
const wMae = (f) => { const r = fsk.filter((x) => x.mae != null && f(x)); const n = r.reduce((a, x) => a + x.n, 0); return n ? r.reduce((a, x) => a + x.n * x.mae, 0) / n : null; };
const wMape = (f) => { const r = fsk.filter((x) => x.mape != null && f(x)); const n = r.reduce((a, x) => a + x.n, 0); return n ? r.reduce((a, x) => a + x.n * x.mape, 0) / n : null; };

// ---- Power BI look --------------------------------------------------------------------------------------------------
const C = { us: '#8A8886', eng: '#118DFF', hind: '#12239E', ink: '#252423', soft: '#605E5C', grid: '#EDEBE9', good: '#1AAB40', bad: '#D64554' };
const CSS = `
*{box-sizing:border-box}body{margin:0;background:#E9E9E9;font-family:"Segoe UI",Inter,"DejaVu Sans",sans-serif;color:${C.ink}}
.frame{width:1600px;height:900px;display:flex;flex-direction:column;background:#E9E9E9}
.canvas{flex:1;margin:14px 14px 0;background:#fff;box-shadow:0 0 0 1px #d6d6d6;position:relative;overflow:hidden;padding:18px 22px}
.tabs{height:44px;display:flex;align-items:center;gap:2px;padding:0 14px;font-size:13px;color:${C.soft};white-space:nowrap}
.tab{padding:8px 11px;font-size:12px;background:#F3F2F1;border:1px solid #d6d6d6;border-top:none}.tab.on{background:#fff;color:${C.ink};font-weight:600;border-bottom:3px solid #F2C811}
.mock{margin-left:auto;font-size:12px;color:#7a7a7a}
.title{font-size:22px;font-weight:600;margin:0 0 2px}.sub{font-size:12.5px;color:${C.soft};margin:0 0 12px}
.grid{display:grid;gap:12px}
.v{border:1px solid #E1DFDD;background:#fff;padding:10px 12px;position:relative;overflow:hidden}
.vt{font-size:13.5px;font-weight:600;margin:0 0 2px}.vs{font-size:11px;color:${C.soft};margin:0 0 6px}
.card{display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center}
.card .big{font-size:40px;font-weight:300;line-height:1.1;font-variant-numeric:tabular-nums}.card .lab{font-size:12.5px;color:${C.soft};margin-top:4px}
.card .ref{font-size:12px;margin-top:6px;color:${C.soft}}.card.con{outline:2px solid ${C.bad};outline-offset:-2px}
.tag{display:inline-block;font-size:10.5px;padding:1px 6px;border-radius:2px;background:#F3F2F1;color:${C.soft};border:1px solid #E1DFDD}
.tag.hind{border-style:dashed}.tag.sim{background:#FFF4CE;border-color:#F2C811;color:#5c4a00}
table{border-collapse:collapse;width:100%;font-size:12px;font-variant-numeric:tabular-nums}
th{text-align:left;font-weight:600;padding:5px 6px;border-bottom:1px solid #C8C6C4;background:#fff;white-space:nowrap}
td{padding:4px 6px;border-bottom:1px solid #F3F2F1;vertical-align:top}td.n,th.n{text-align:right}
tr:nth-child(even) td{background:#FAF9F8}
.leg{display:flex;gap:14px;font-size:11.5px;color:${C.soft};flex-wrap:wrap;margin:0 0 4px}.leg i{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:5px;vertical-align:-1px}
.slicer{font-size:12.5px}.slicer .h{font-weight:600;margin-bottom:6px}.slicer label{display:flex;align-items:center;gap:7px;padding:2px 0;color:${C.ink}}
.slicer .b{width:13px;height:13px;border:1px solid #8A8886;display:inline-block;flex:none}.slicer .b.on{background:${C.ink};border-color:${C.ink};box-shadow:inset 0 0 0 2px #fff}
.scroll{position:absolute;right:3px;top:44px;width:6px;height:40%;background:#C8C6C4;border-radius:3px}
.tight td{padding:2px 6px}.tight th{padding:3px 6px}
.ed{font-family:Consolas,"JetBrains Mono","DejaVu Sans Mono",monospace;font-size:12.5px;line-height:1.55;white-space:pre-wrap;word-break:break-word;color:#1e1e1e}
.kw{color:#0000ff}.fn{color:#795e26}.st{color:#a31515}.cm{color:#008000}.nb{color:#098658}
`;
const TABS = ['Overview', 'Tour: live ops', 'Tour: forecasts', 'Tour: tools', 'Tour: planning', 'Features', 'Schedule vs USACE', 'Forecast skill', 'Alerts'];
function page(n, body, title) {
  const tabs = TABS.map((t) => '<div class="tab' + (t === n ? ' on' : '') + '">' + t + '</div>').join('');
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc(title) + '</title><style>' + CSS + '</style></head><body><div class="frame"><div class="canvas">' + body + '</div><div class="tabs">' + tabs +
    '<div class="mock">Mock-up of the Power BI report · real numbers (data/demo) and live-site screenshots · ' + S.generated + '</div></div></div></body></html>';
}
const legend = (items) => '<div class="leg">' + items.map(([n, c, dash]) => '<span><i style="background:' + (dash ? 'repeating-linear-gradient(45deg,' + c + ' 0 2px,#fff 2px 4px)' : c) + '"></i>' + esc(n) + '</span>').join('') + '</div>';
const visual = (t, sub, inner, style) => '<div class="v" style="' + (style || '') + '"><div class="vt">' + esc(t) + '</div>' + (sub ? '<div class="vs">' + sub + '</div>' : '') + inner + '</div>';
const card = (big, lab, ref, con) => '<div class="v card' + (con ? ' con' : '') + '"><div class="big">' + big + '</div><div class="lab">' + lab + '</div>' + (ref ? '<div class="ref">' + ref + '</div>' : '') + '</div>';

// SVG: clustered horizontal bars. cats [label], series [{name,color,vals,hatch}], fmt
function hbars(cats, series, fmt, w, h, max, naText) {
  const L = 118, R = 58, T = 4, rowH = (h - T) / cats.length, bh = Math.min(9, (rowH - 4) / series.length);
  max = max || Math.max(...series.flatMap((s) => s.vals.filter((v) => v != null)));
  let s = '<svg width="' + w + '" height="' + h + '" font-size="11" font-family="Segoe UI,Inter,sans-serif"><defs>' + series.map((x, k) => x.hatch ? '<pattern id="h' + k + x.color.slice(1) + '" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="2" height="4" fill="' + x.color + '"/></pattern>' : '').join('') + '</defs>';
  [0.25, 0.5, 0.75, 1].forEach((f) => { const x = L + (w - L - R) * f; s += '<line x1="' + x + '" x2="' + x + '" y1="' + T + '" y2="' + h + '" stroke="' + C.grid + '"/>'; });
  cats.forEach((c, i) => {
    const y0 = T + i * rowH, gh = bh * series.length;
    s += '<text x="' + (L - 6) + '" y="' + (y0 + rowH / 2 + 4) + '" text-anchor="end" fill="' + C.ink + '">' + esc(c) + '</text>';
    if (naText && series.every((x) => x.vals[i] == null)) s += '<text x="' + (L + 4) + '" y="' + (y0 + rowH / 2 + 4) + '" fill="' + C.soft + '" font-size="10.5" font-style="italic">' + esc(naText) + '</text>';
    series.forEach((x, k) => { const v = x.vals[i]; if (v == null) return; const y = y0 + (rowH - gh) / 2 + k * bh, bw = Math.max(1, (w - L - R) * v / max);
      s += '<rect x="' + L + '" y="' + y + '" width="' + bw + '" height="' + (bh - 1.5) + '" fill="' + (x.hatch ? 'url(#h' + k + x.color.slice(1) + ')' : x.color) + '"' + (x.hatch ? ' stroke="' + x.color + '" stroke-width=".6"' : '') + '/>';
      s += '<text x="' + (L + bw + 4) + '" y="' + (y + bh - 2) + '" fill="' + C.soft + '" font-size="10">' + fmt(v) + '</text>'; });
  });
  return s + '</svg>';
}
// SVG: clustered vertical columns
function vcols(cats, series, fmt, w, h) {
  const L = 34, B = 34, T = 14, max = Math.max(...series.flatMap((s) => s.vals.filter((v) => v != null))) * 1.12, cw = (w - L) / cats.length, bw = Math.min(16, (cw - 10) / series.length);
  let s = '<svg width="' + w + '" height="' + h + '" font-size="11" font-family="Segoe UI,Inter,sans-serif"><defs>' + series.map((x, k) => x.hatch ? '<pattern id="v' + k + '" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="2" height="4" fill="' + x.color + '"/></pattern>' : '').join('') + '</defs>';
  const tick = Math.pow(10, Math.floor(Math.log10(max))) * (max / Math.pow(10, Math.floor(Math.log10(max))) > 5 ? 2 : 1);
  for (let v = 0; v <= max; v += tick) { const y = h - B - (h - B - T) * v / max; s += '<line x1="' + L + '" x2="' + w + '" y1="' + y + '" y2="' + y + '" stroke="' + C.grid + '"/><text x="' + (L - 5) + '" y="' + (y + 4) + '" text-anchor="end" fill="' + C.soft + '" font-size="10">' + v + '</text>'; }
  cats.forEach((c, i) => { const x0 = L + i * cw + (cw - bw * series.length) / 2;
    series.forEach((x, k) => { const v = x.vals[i]; if (v == null) return; const bh2 = (h - B - T) * v / max, x1 = x0 + k * bw;
      s += '<rect x="' + x1 + '" y="' + (h - B - bh2) + '" width="' + (bw - 2) + '" height="' + bh2 + '" fill="' + (x.hatch ? 'url(#v' + k + ')' : x.color) + '"' + (x.hatch ? ' stroke="' + x.color + '" stroke-width=".6"' : '') + '/><text x="' + (x1 + bw / 2 - 1) + '" y="' + (h - B - bh2 - 3) + '" text-anchor="middle" font-size="9.5" fill="' + C.soft + '">' + fmt(v) + '</text>'; });
    s += '<text x="' + (L + i * cw + cw / 2) + '" y="' + (h - B + 15) + '" text-anchor="middle" fill="' + C.ink + '">' + esc(c) + '</text>'; });
  return s + '</svg>';
}
// SVG: line chart. xs [labels], series [{name,color,vals,dash}]
function lines(xs, series, fmt, w, h, yMin, yMax) {
  const L = 40, B = 26, T = 10, R = 54, all = series.flatMap((s) => s.vals.filter((v) => v != null)), max = yMax != null ? yMax : Math.max(...all) * 1.08, min = yMin == null ? 0 : yMin;
  const X = (i) => L + (w - L - R) * (xs.length === 1 ? 0.5 : i / (xs.length - 1)), Y = (v) => h - B - (h - B - T) * (v - min) / (max - min);
  let s = '<svg width="' + w + '" height="' + h + '" font-size="11" font-family="Segoe UI,Inter,sans-serif">';
  for (let k = 0; k <= 4; k++) { const v = min + (max - min) * k / 4, y = Y(v); s += '<line x1="' + L + '" x2="' + (w - R) + '" y1="' + y + '" y2="' + y + '" stroke="' + C.grid + '"/><text x="' + (L - 5) + '" y="' + (y + 4) + '" text-anchor="end" fill="' + C.soft + '" font-size="10">' + fmt(v) + '</text>'; }
  xs.forEach((x, i) => { s += '<text x="' + X(i) + '" y="' + (h - B + 16) + '" text-anchor="middle" fill="' + C.ink + '">' + esc(x) + '</text>'; });
  series.forEach((x) => { const pts = x.vals.map((v, i) => v == null ? null : [X(i), Y(v)]).filter(Boolean);
    s += '<polyline fill="none" stroke="' + x.color + '" stroke-width="2.2"' + (x.dash ? ' stroke-dasharray="5 4"' : '') + ' points="' + pts.map((p) => p.join(',')).join(' ') + '"/>';
    pts.forEach((p) => { s += '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="3.2" fill="' + x.color + '"/>'; });
    const lp = pts[pts.length - 1]; s += '<text x="' + (lp[0] + 6) + '" y="' + (lp[1] + 4) + '" font-size="10.5" fill="' + x.color + '">' + fmt(x.vals[x.vals.length - 1]) + '</text>'; });
  return s + '</svg>';
}
const slicer = (h, items, on) => '<div class="slicer"><div class="h">' + esc(h) + '</div>' + items.map((t) => '<label><span class="b' + (on === 'all' || (on || []).indexOf(t) >= 0 ? ' on' : '') + '"></span>' + esc(t) + '</label>').join('') + '</div>';

// ---- Page 1 · Overview ------------------------------------------------------------------------------------------------
function page1() {
  const fc24 = (S.fc || []).filter((x) => x.lead === 24)[0] || {}, al = S.alerts || {};
  const cards = [
    card(pct(S.daily.minMet.engine_operable), '% Min Flow Met (Schedule) <span class="tag sim">Prototype · simulated</span>', 'USACE recorded ' + pct(S.daily.minMet.usace)),
    card(pct(S.mainstem.albany[1]), 'Albany mainstem minimum met <span class="tag sim">simulated</span>', 'USACE recorded ' + pct(S.mainstem.albany[0])),
    card(num(fc24.ours, 2) + ' ft', 'Pool forecast error, 24 h <span class="tag">hindcast</span>', 'Assume no change: ' + num(fc24.persistence, 2) + ' ft'),
    card(pct(al.warned / al.crossings, 0), 'Target crossings warned ≥ 6 h ahead <span class="tag">hindcast</span>', 'median ' + al.medianLeadH + ' h ahead · ' + pct(1 - al.confirmed / al.alerts, 0) + ' false alarms'),
    card(num(S.floodTotals.action[1]), 'Flood action days, 12 yr (Schedule) <span class="tag sim">simulated</span>', '<b style="color:' + C.bad + '">USACE did better: ' + num(S.floodTotals.action[0]) + '</b>', true)
  ].join('');
  const rows = feats.map((f) => '<tr><td style="font-weight:600;white-space:nowrap">' + esc(f.feature) + '</td><td>' + esc(f.question) + '</td><td>' + esc(f.replaces) + '</td><td>' + (f.has_outcome_metric ? 'outcome metric' : 'counts only') + '</td></tr>').join('');
  return page('Overview', '<div class="title">Willamette Hydro: what it does for daily operations</div><div class="sub">Prototype, not validated: backtests, hindcasts and live logs from the project. Not official USACE data. Comparisons with USACE are findings to check with operators.</div>' +
    '<div class="grid" style="grid-template-columns:repeat(5,1fr);height:150px">' + cards + '</div>' +
    '<div class="grid" style="margin-top:12px">' + visual('Features', 'dim_feature · sorted by sort_order', '<div style="height:462px;overflow:hidden"><table><tr><th>feature</th><th>question</th><th>replaces</th><th>evidence</th></tr>' + rows + '</table></div><div class="scroll"></div>') + '</div>', 'Overview');
}

// ---- Page 2 · Features and evidence -------------------------------------------------------------------------------------
function page2() {
  const nOut = feats.filter((f) => f.has_outcome_metric).length;
  const fmtV = (m, v) => { if (v == null) return ''; if (/share/.test(m.unit || '')) return pct(v); if (m.unit === 'alerts/month') return num(v, 1); return num(v, Math.abs(v) < 10 && v % 1 ? 2 : 0); };
  const pick = fm.filter((m) => m.kind !== 'count' && m.kind !== 'upcoming');
  const rows = pick.slice(0, 22).map((m) => { const f = feats.filter((x) => x.feature_id === m.feature_id)[0];
    const imp = m.baseline == null || m.value == null ? null : m.better === 'higher' ? m.value - m.baseline : m.better === 'lower' ? m.baseline - m.value : null;
    return '<tr><td style="white-space:nowrap">' + esc(f.feature) + '</td><td>' + esc(m.metric) + '</td><td class="n">' + fmtV(m, m.value) + '</td><td class="n">' + fmtV(m, m.baseline) + '</td><td>' + esc(m.baseline_label || '') + '</td><td class="n" style="color:' + (imp == null ? C.ink : imp > 0 ? C.good : C.bad) + ';font-weight:600">' + (imp == null ? '' : (imp > 0 ? '+' : '') + fmtV(m, imp)) + '</td><td><span class="tag' + (/hindsight/.test(m.kind) ? ' hind' : /simulated/.test(m.kind) ? ' sim' : '') + '">' + esc(m.kind) + '</span></td></tr>'; }).join('');
  return page('Features', '<div class="title">Features and evidence</div><div class="sub">Each feature\'s metric against its baseline. Green = better than the baseline, red = worse. Kind says what the number is.</div>' +
    '<div class="grid" style="grid-template-columns:230px 1fr;height:740px">' +
    '<div class="grid" style="grid-template-rows:auto auto 1fr">' + card(nOut, 'Features With Outcome Evidence', 'of ' + feats.length + ' features') + card(fm.filter((m) => m.kind === 'count').length, 'count-only rows', 'labelled "count"') +
    visual('', '', slicer('feature', feats.map((f) => f.feature), 'all')) + '</div>' +
    visual('Feature metrics', 'fact_feature_metrics · Improvement vs Baseline with font-colour rules', '<table><tr><th>feature</th><th>metric</th><th class="n">Feature Value</th><th class="n">Feature Baseline</th><th>baseline_label</th><th class="n">Improvement vs Baseline</th><th>kind</th></tr>' + rows + '</table><div class="scroll" style="height:30%"></div>') + '</div>', 'Features and evidence');
}

// ---- Page 3 · Schedule vs USACE -----------------------------------------------------------------------------------------
function page3() {
  const mU = DAMS.map((c) => minMet((x) => x.location_id === c && x.source_id === 'usace')), mE = DAMS.map((c) => minMet((x) => x.location_id === c && x.source_id === 'engine_operable'));
  const bU = DAMS.map((c) => inBand((x) => x.location_id === c && x.source_id === 'usace')), bE = DAMS.map((c) => inBand((x) => x.location_id === c && x.source_id === 'engine_operable'));
  const names = DAMS.map((c) => NAME[c]);
  const fl = (s) => POINTS.map((p) => flood.filter((x) => x.location_id === p && x.source_id === s).reduce((a, x) => a + (x.action_days || 0), 0));
  const years = [...new Set(sched.map((x) => x.date.slice(0, 4)))].sort();
  const yU = years.map((y) => minMet((x) => x.date.slice(0, 4) === y && x.source_id === 'usace')), yE = years.map((y) => minMet((x) => x.date.slice(0, 4) === y && x.source_id === 'engine_operable'));
  // Matrix: Scorecard Value per metric (sum for days/hours, else average over locations), WY2015-2026
  const mets = ['min_flow_met', 'mainstem_min_met', 'may15_below_rule_ft', 'summer_shortfall_ft', 'drawdown_days_held', 'over_full_days', 'flood_action_days', 'release_changes_per_day'];
  const val = (m, s) => { const u = (MET.filter((x) => x.metric_id === m)[0] || {}).unit, r = sc.filter((x) => x.metric_id === m && x.source_id === s); if (!r.length) return null; const t = r.reduce((a, x) => a + x.value, 0); return /days|hours/.test(u) && u !== 'share of days' ? t : t / r.length; };
  const mrows = mets.map((m) => { const md = MET.filter((x) => x.metric_id === m)[0], us = val(m, 'usace'), en = val(m, 'engine_operable'), hi = val(m, 'hindsight');
    const f = (v) => v == null ? '' : /share/.test(md.unit) ? pct(v) : num(v, v < 20 && v % 1 ? 1 : 0);
    const who = md.better === 'context' ? 'not graded' : (md.better === 'higher') === (en > us) ? 'Schedule (simulated)' : 'USACE';
    return '<tr><td>' + esc(md.metric_name) + '</td><td class="n">' + f(us) + '</td><td class="n">' + f(en) + '</td><td class="n" style="color:' + C.soft + '">' + f(hi) + '</td><td style="font-weight:600;color:' + (who === 'USACE' ? C.bad : who === 'not graded' ? C.soft : C.good) + '">' + who + '</td></tr>'; }).join('');
  const LG = legend([['USACE recorded', C.us], ['Schedule · ' + SRC.engine_operable.honesty_label, C.eng]]);
  return page('Schedule vs USACE', '<div class="title">Schedule vs USACE, WY2015–2026</div><div class="sub">The suggested operable schedule replayed each day with the forecasts known then; pools simulated. Findings to check, not a judgement of USACE.</div>' +
    '<div class="grid" style="grid-template-columns:1fr 1fr 1.25fr;grid-template-rows:410px 316px">' +
    visual('% Min Flow Met by dam', '', LG + hbars(names, [{ color: C.us, vals: mU }, { color: C.eng, vals: mE }], (v) => pct(v, 0), 470, 350, 1, 'no minimum at the dam (set at Big Cliff)')) +
    visual('% Within Band (2 ft) by dam', 'mixed: several dams worse in the schedule', LG + hbars(names, [{ color: C.us, vals: bU }, { color: C.eng, vals: bE }], (v) => pct(v, 0), 470, 334, 1)) +
    visual('Scorecard: who scored better', 'fact_scorecard · window WY2015-2026 · averages over dams, days summed', '<table><tr><th>metric_name</th><th class="n">USACE</th><th class="n">Schedule</th><th class="n">Hindsight <span class="tag hind">not achievable</span></th><th>Who Scored Better</th></tr>' + mrows + '</table>') +
    visual('Where USACE did better: flood action days by control point', 'No river forecast in the schedule; hindsight = perfect forecast, not achievable', legend([['USACE recorded', C.us], ['Schedule · simulated', C.eng], ['Hindsight · upper bound, not achievable', C.hind, true]]) +
      vcols(POINTS.map((p) => NAME[p].replace(/ \(.*/, '')), [{ color: C.us, vals: fl('usace') }, { color: C.eng, vals: fl('engine_operable') }, { color: C.hind, vals: fl('hindsight'), hatch: true }], (v) => num(v), 940, 236), 'grid-column:1 / span 2') +
    visual('% Min Flow Met by year', '', LG + lines(years, [{ color: C.us, vals: yU }, { color: C.eng, vals: yE }], (v) => pct(v, 0), 560, 252, 0.5, 1)) + '</div>', 'Schedule vs USACE');
}

// ---- Page 4 · Forecasts ---------------------------------------------------------------------------------------------------
function page4() {
  const leads = [6, 24, 72, 120], P = (x) => x.forecast_of === 'Pool elevation (ft)' && x.conditions === 'all';
  const ours = leads.map((l) => wMae((x) => P(x) && x.lead_h === l && x.source_id === 'fc_pool')), per = leads.map((l) => wMae((x) => P(x) && x.lead_h === l && x.source_id === 'fc_persistence')), perf = leads.map((l) => wMae((x) => P(x) && x.lead_h === l && x.source_id === 'fc_perfect_rain'));
  const skill = (c, l) => { const o = wMae((x) => P(x) && x.location_id === c && x.lead_h === l && x.source_id === 'fc_pool'), p = wMae((x) => P(x) && x.location_id === c && x.lead_h === l && x.source_id === 'fc_persistence'); return o != null && p ? 1 - o / p : null; };
  const bg = (v) => v == null ? '#fff' : v >= 0 ? 'rgba(26,171,64,' + Math.min(0.85, 0.12 + v) + ')' : 'rgba(214,69,84,' + Math.min(0.85, 0.15 - v) + ')';
  const mat = '<table style="font-size:11px" class="tight"><tr><th>dam</th>' + leads.map((l) => '<th class="n">' + l + ' h</th>').join('') + '</tr>' + DAMS.map((c) => '<tr><td>' + esc(NAME[c]) + '</td>' + leads.map((l) => { const v = skill(c, l); return '<td class="n" style="background:' + bg(v) + '">' + (v == null ? '' : pct(v, 0)) + '</td>'; }).join('') + '</tr>').join('') + '</table>';
  const ext = [['nwrfc', 'Reservoir inflow (cfs)'], ['nwps', 'River flow at control point (cfs)']].map(([s, f]) => '<tr><td>' + esc(SRC[s].source_name) + '</td>' + [24, 48, 72].map((l) => '<td class="n">' + pct(wMape((x) => x.source_id === s && x.forecast_of === f && x.lead_h === l), 0) + '</td>').join('') + '</tr>').join('');
  const rain = fm.filter((m) => m.feature_id === 'F06' && /Heavy-rain/.test(m.metric));
  const TF = (x) => x.forecast_of === 'Reservoir inflow, trend forecast (cfs)' && x.conditions === 'rising limb' && x.lead_h === 6;
  const tdams = [...new Set(fsk.filter(TF).map((x) => x.location_id))];
  const trend = tdams.length ? visual('Trend forecast, rising storms, 6 h ahead', '<span class="tag sim">' + esc(SRC.fc_trendfc.honesty_label) + '</span> inflow MAE (cfs), test years 2023–2026', legend([['Persistence', C.us], ['Trend, no rain forecast', C.eng], ['With the rain that fell · not achievable', C.hind, true]]) +
    hbars(tdams.map((c) => NAME[c]), [{ color: C.us, vals: tdams.map((c) => wMae((x) => TF(x) && x.location_id === c && x.source_id === 'fc_persistence')) }, { color: C.eng, vals: tdams.map((c) => wMae((x) => TF(x) && x.location_id === c && x.source_id === 'fc_trendfc')) }, { color: C.hind, hatch: true, vals: tdams.map((c) => wMae((x) => TF(x) && x.location_id === c && x.source_id === 'fc_trendfc_perfect')) }], (v) => num(v), 520, 250)) :
    visual('Trend forecast', '', '<div class="vs">Upcoming: its backtest is not on the data branch yet.</div>');
  return page('Forecast skill', '<div class="title">Forecasts</div><div class="sub">Pool-elevation forecast hindcast every 6 h, Nov 2025 – Nov 2026, rain as forecast at the time. Persistence = assume no change.</div>' +
    '<div class="grid" style="grid-template-columns:150px 1fr 1fr;grid-template-rows:372px 354px">' +
    visual('', '', slicer('conditions', ['all', 'wet', 'dry', 'storm'], ['all'])) +
    visual('Pool forecast error by lead time (ft, MAE)', 'forecast_of = Pool elevation (ft)', legend([['MAE Ours · prototype', C.eng], ['MAE Persistence', C.us], ['MAE Perfect Rain · not achievable', C.hind, true]]) + lines(leads.map((l) => l + ' h'), [{ color: C.us, vals: per }, { color: C.eng, vals: ours }, { color: C.hind, vals: perf, dash: true }], (v) => num(v, 2), 640, 300)) +
    visual('Skill vs Persistence, by dam and lead', '1 − ours ÷ persistence; green = better than assuming no change', mat) +
    '<div class="grid" style="grid-column:1 / span 2;grid-template-columns:1.5fr 1fr 1fr">' + visual('External forecasts, last 30 days only', 'External MAPE, verified by this project', '<table><tr><th>source</th><th class="n">24 h</th><th class="n">48 h</th><th class="n">72 h</th></tr>' + ext + '</table>') +
      rain.map((m) => card(pct(m.value, 0), esc(m.metric) + ' <span class="tag">hindcast</span>', esc(m.note || ''))).join('') + '</div>' + trend + '</div>', 'Forecasts');
}

// ---- Page 5 · Alerts -------------------------------------------------------------------------------------------------------
function page5() {
  const al = S.alerts, types = ['release', 'surge', 'gage', 'netFlip', 'diverge'], tcol = { release: '#118DFF', surge: '#E66C37', gage: '#6B007B', netFlip: '#E044A7', diverge: '#744EC2' };
  const cur = noise.filter((x) => x.current_setting === 1), total = cur.reduce((a, x) => a + x.per_month, 0);
  const dams = DAMS.filter((c) => cur.some((x) => x.location_id === c));
  const per = dams.map((c) => types.map((t) => cur.filter((x) => x.location_id === c && x.alert_type === t).reduce((a, x) => a + x.per_month, 0)));
  const max = Math.max(...per.map((r) => r.reduce((a, b) => a + b, 0)));
  // stacked bars
  const W = 462, H = 300, L = 104, rowH = H / dams.length;
  let st = '<svg width="' + W + '" height="' + H + '" font-size="11" font-family="Segoe UI,Inter,sans-serif">';
  dams.forEach((c, i) => { let x = L; const y = i * rowH + rowH * 0.2; st += '<text x="' + (L - 6) + '" y="' + (y + rowH * 0.45) + '" text-anchor="end" fill="' + C.ink + '">' + esc(NAME[c]) + '</text>';
    per[i].forEach((v, k) => { const w = (W - L - 40) * v / max; if (w > 0) st += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + rowH * 0.6 + '" fill="' + tcol[types[k]] + '"/>'; x += w; });
    st += '<text x="' + (x + 4) + '" y="' + (y + rowH * 0.45) + '" fill="' + C.soft + '" font-size="10">' + num(per[i].reduce((a, b) => a + b, 0), 1) + '</text>'; });
  st += '</svg>';
  const cd = DAMS.filter((c) => cross.some((x) => x.location_id === c)), warned = cd.map((c) => { const r = cross.filter((x) => x.location_id === c); return r.filter((x) => x.warned === 1).length / r.length; });
  const ev = alerts.slice(0, 14).map((a) => '<tr><td>' + a.date + '</td><td>' + esc(NAME[a.location_id]) + '</td><td>' + a.direction + '</td><td>' + (a.confirmed ? '1' : '<span style="color:' + C.bad + '">0</span>') + '</td><td class="n">' + (a.lead_h == null ? '' : a.lead_h) + '</td></tr>').join('');
  return page('Alerts', '<div class="title">Alerts</div><div class="sub">Phone alerts replayed over a year at today\'s settings, and the pool-forecast alert hindcast. Today there is no automatic alert for these; the baseline is noticing it on the day.</div>' +
    '<div class="grid" style="grid-template-columns:repeat(4,1fr);height:128px">' + card(num(total, 1), 'Alerts per Month (Today\'s Settings) <span class="tag">backtest</span>', 'all types, ' + dams.length + ' dams') + card(pct(al.warned / al.crossings, 0), '% Crossings Warned <span class="tag">hindcast</span>', al.warned + ' of ' + al.crossings) + card(al.medianLeadH + ' h', 'Median Alert Lead', 'before the pool crossed its target') + card(pct(1 - al.confirmed / al.alerts, 0), 'False Alarm Rate', '<b style="color:' + C.bad + '">a cost: ' + (al.alerts - al.confirmed) + ' of ' + al.alerts + ' alerts</b>', true) + '</div>' +
    '<div class="grid" style="grid-template-columns:1fr 1fr 1fr;margin-top:12px;height:586px">' +
    visual('Alerts per month by dam and type', 'fact_alert_noise · current_setting = 1 · GPR, DET, BCL, FOS muted by choice', legend(types.map((t) => [t, tcol[t]])) + st) +
    visual('% Crossings Warned by dam', 'warned ≥ 6 h before the crossing', hbars(cd.map((c) => NAME[c]), [{ color: C.eng, vals: warned }], (v) => pct(v, 0), 480, 420, 1) + '<div class="vs" style="margin-top:6px">Foster: most crossings missed (its pool moves fast).</div>') +
    visual('Alert events', 'fact_alert_events', '<table><tr><th>date</th><th>dam</th><th>direction</th><th>confirmed</th><th class="n">lead_h</th></tr>' + ev + '</table><div class="scroll" style="height:22%"></div>') + '</div>', 'Alerts');
}

// ---- Build facts (counted from this checkout and the data branch at render time) -----------------------------------------
const TOUR = process.argv.indexOf('--tour') > 0 ? path.resolve(process.argv[process.argv.indexOf('--tour') + 1]) : path.join(ROOT, 'data', 'demo-tour');
function buildFacts() {
  const cnt = (d, re) => { try { return fs.readdirSync(path.join(ROOT, d)).filter((f) => re.test(f)).length; } catch (e) { return 0; } };
  let checks = null; try { const out = require('child_process').execFileSync(process.execPath, [path.join(ROOT, 'check.js')], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000 }); const m = /(\d+) passed, (\d+) failed/.exec(out); if (m) checks = +m[1]; } catch (e) { const m = /(\d+) passed/.exec(String(e.stdout || '')); if (m) checks = +m[1]; }
  const g = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'glance.json'), 'utf8')), rg = fs.existsSync(path.join(ROOT, 'data', 'rogue', 'glance.json')) ? JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'rogue', 'glance.json'), 'utf8')) : { dams: [], gauges: [] };
  const wy = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'schedule', 'wateryear.json'), 'utf8')), wyYears = Object.keys(wy.years || {}).sort();
  let fishFrom = null; try { const a = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'fish', 'wf-annual.json'), 'utf8')); const ys = Object.keys(a.years || {}).map(Number).filter(isFinite); if (ys.length) fishFrom = Math.min.apply(null, ys); } catch (e) { /* none */ }
  return [
    ['Code modules (js/)', cnt('js', /\.js$/) + cnt('js/views', /\.js$/) + cnt('js/basins', /\.js$/), 'ES5, no build step, no framework'],
    ['Scripts (scripts/)', cnt('scripts', /\.(js|py|sh)$/), 'data feeds, backtests, alerts, exports'],
    ['Automated checks', checks == null ? '—' : num(checks), 'node check.js, on every push and pull request (CI)'],
    ['GitHub workflows', cnt('.github/workflows', /\.ya?ml$/), 'data refresh, alerts, schedule, tests, Pages'],
    ['Data publishers', 11, 'USACE CWMS · USGS · NOAA NWRFC · NOAA NWPS · NWS · Open-Meteo · BPA · NRCS SNOTEL · ODFW fish counts · wildfire · power outages'],
    ['Sites on the boards', (g.dams || []).length + ' dams · ' + (g.gauges || []).length + ' gauges', 'Willamette; Rogue: ' + (rg.dams || []).length + ' dams · ' + (rg.gauges || []).length + ' gauges'],
    ['Years of history', 'WY2015–2026', 'daily schedule replay; storage-year designations since ' + wyYears[0] + (fishFrom ? '; fish counts since ' + fishFrom : '')],
    ['Update cadence', '5 min', 'board polls every 5 min · alerts every 15 min · BPA ~30 min · schedule daily 00:00 + noon check · backtest monthly']
  ];
}
const factsHtml = (F, compact) => '<table class="tight" style="font-size:' + (compact ? 11.5 : 12.5) + 'px">' + F.map(([k, v, n]) => '<tr><td style="color:' + C.soft + ';white-space:nowrap">' + esc(k) + '</td><td class="n" style="font-weight:600;white-space:nowrap;font-size:' + (compact ? 14 : 16) + 'px">' + esc(v) + '</td><td style="color:' + C.soft + ';font-size:11px">' + esc(n) + '</td></tr>').join('') + '</table>';

// ---- Tour tiles ----------------------------------------------------------------------------------------------------------------
const metric = (fid, re) => fm.filter((m) => m.feature_id === fid && re.test(m.metric))[0] || null;
const kindTag = (k) => '<span class="tag' + (/hindsight/.test(k) ? ' hind' : /simulated|prototype/.test(k) ? ' sim' : '') + '">' + esc(k) + '</span>';
function mText(m, fmt) { if (!m) return ''; const f = fmt || ((v) => (/share/.test(m.unit || '') ? pct(v, 0) : num(v, Math.abs(v) < 10 && v % 1 ? 2 : 0) + (/cfs|ft|hours/.test(m.unit || '') ? ' ' + m.unit.replace(/ \(MAE\)/, '') : ''))); return f(m.value) + (m.baseline != null ? ' vs ' + f(m.baseline) + (m.baseline_label ? ' ' + m.baseline_label : '') : ''); }
const PORTRAIT = ['phone'];
function tile(img, title, answers, key, kind, opts) {
  opts = opts || {};
  const src = path.join(TOUR, 'tour-' + img + '.png'), has = fs.existsSync(src);
  // Shape: a much wider or taller image than the tile is letterboxed (contain); otherwise it fills the tile from the top.
  let fit = 'cover';
  if (has) { const buf = fs.readFileSync(src), w = buf.readUInt32BE(16), h = buf.readUInt32BE(20), ar = w / h; if (ar > 3.2 || PORTRAIT.indexOf(img) >= 0) { fit = 'contain'; opts.pos = opts.pos || 'center'; } }
  // opts.crop [x, y, w, h] (fractions of the image): show only that region, scaled to fill the tile.
  const pic = !has ? '' : opts.crop ? '<div style="width:100%;height:100%;background:url(\'file://' + src + '\') no-repeat;background-size:' + (100 / opts.crop[2]) + '% ' + (100 / opts.crop[3]) + '%;background-position:' + (opts.crop[0] / (1 - opts.crop[2]) * 100) + '% ' + (opts.crop[1] / (1 - opts.crop[3]) * 100) + '%"></div>'
    : '<img src="file://' + src + '" style="width:100%;height:100%;object-fit:' + fit + ';object-position:' + (opts.pos || 'top left') + ';display:block">';
  return '<div class="v tile" style="padding:0;display:flex;flex-direction:column;' + (opts.span ? 'grid-column:span ' + opts.span + ';' : '') + (opts.rows ? 'grid-row:span ' + opts.rows + ';' : '') + '">' +
    '<div style="flex:1;min-height:0;background:#0d1117;overflow:hidden">' + (has ? pic : '<div style="color:#999;padding:20px;font-size:12px">screenshot ' + esc(img) + ' missing</div>') + '</div>' +
    '<div style="padding:7px 10px 8px;border-top:1px solid #E1DFDD"><div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline"><div class="vt" style="margin:0">' + esc(title) + '</div>' + (key ? '<div style="font-size:13px;font-weight:700;white-space:nowrap;color:' + C.eng + '">' + key + '</div>' : '') + '</div>' +
    '<div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><div class="vs" style="margin:2px 0 0">' + esc(answers) + '</div>' + (kind ? kindTag(kind) : '') + '</div></div></div>';
}
function textTile(title, rows, opts) {
  opts = opts || {};
  return '<div class="v" style="' + (opts.span ? 'grid-column:span ' + opts.span + ';' : '') + (opts.rows ? 'grid-row:span ' + opts.rows + ';' : '') + '"><div class="vt">' + esc(title) + '</div>' + rows + '</div>';
}
const tourPage = (tab, title, sub, cols, rows, tiles) => page(tab, '<div class="title">' + esc(title) + '</div><div class="sub">' + sub + '</div><div class="grid" style="grid-template-columns:' + cols + ';grid-template-rows:' + rows + ';height:742px">' + tiles.join('') + '</div>', tab);

function overview(F) {
  const fc24 = (S.fc || []).filter((x) => x.lead === 24)[0] || {}, al = S.alerts || {};
  const kpi = [
    card((F[5][1] || '').split(' · ')[0], 'live, refreshed every 5 min <span class="tag">count</span>', (F[5][1] || '').split(' · ')[1] + ' · stale readings flagged after 3 h'),
    card(num(fc24.ours, 2) + ' ft', 'Pool forecast error, 24 h <span class="tag">hindcast</span>', 'Assume no change: ' + num(fc24.persistence, 2) + ' ft'),
    card(pct(al.warned / al.crossings, 0), 'Target crossings warned ≥ 6 h <span class="tag">hindcast</span>', 'median ' + al.medianLeadH + ' h ahead · ' + pct(1 - al.confirmed / al.alerts, 0) + ' false alarms'),
    card(pct(S.daily.minMet.engine_operable), 'Min flow met, schedule <span class="tag sim">simulated</span>', 'USACE recorded ' + pct(S.daily.minMet.usace)),
    card(num(S.floodTotals.action[1]), 'Flood action days, schedule <span class="tag sim">simulated</span>', '<b style="color:' + C.bad + '">USACE did better: ' + num(S.floodTotals.action[0]) + '</b>', true)
  ];
  return page('Overview', '<div class="title">Willamette Hydro: what it does for daily operations</div><div class="sub">One live board for the 13 USACE Willamette reservoirs and the rivers below them, plus forecasts, phone alerts, calculators, an assistant and a suggested operable schedule. Prototype, not validated; not official USACE data. Comparisons with USACE are findings to check with operators.</div>' +
    '<div class="grid" style="grid-template-columns:1.55fr 1fr;grid-template-rows:540px 190px">' +
    tile('board', 'The live board', 'Where every pool sits against its governing target, with net flow, ft/hr and freshness', null, null, { rows: 1 }) +
    textTile('Build facts', factsHtml(F, true)) +
    '<div class="grid" style="grid-column:span 2;grid-template-columns:repeat(5,1fr)">' + kpi.join('') + '</div></div>', 'Overview');
}
function tour1() {
  return tourPage('Tour: live ops', 'Capabilities tour 1 · Live operations', 'Screenshots of the live site (' + tourStamp() + '). What each view answers, and one number for it.', '1.25fr 1fr 1fr', '1fr 1fr', [
    tile('reservoirs', 'Reservoir board', 'Pool vs governing target, in/out/net cfs, ft/hr, gage, temp, TDG, rain: one row per dam', '13 dams', 'count', { span: 1 }),
    tile('map', 'Basin map: geographic or schematic', 'Lakes, rivers and control points, with 72-h rain by sub-basin and river-stage colours', '13 sub-basins', 'count'),
    tile('totals', 'Basin balance and area status', 'Basin inflow, release, net and storage in one line; wildfire, NWS alerts, power outages', '11 publishers', 'count'),
    tile('phone', 'Phone layout', 'The same board on a phone, for the duty operator away from a desk', null, null),
    tile('rogue', 'Second basin: the Rogue', 'The same code serves another basin from a config file', (metric('F17', /dams/) || {}).value + ' dams · ' + (metric('F17', /gauges/) || {}).value + ' gauges', 'count'),
    tile('snow', 'Snowpack and wet / dry year', 'Is the year running wet or dry for rain, runoff and snow?', 'WY ' + ((metric('F13', /basin index/) || {}).metric || '').replace(/\D+/g, ' ').trim().split(' ')[0] + ': ' + ((metric('F13', /basin index/) || {}).value) + ' % of normal', 'live')
  ]);
}
function tour2() {
  const rain = metric('F06', /1 day ahead/), pool = metric('F05', /24 h/), tr = metric('F19', /Rising-limb/), nw = metric('F07', /NWRFC/), rt = metric('F08', /Albany/);
  return tourPage('Tour: forecasts', 'Capabilities tour 2 · Weather and forecasts', 'Rain, snow line, atmospheric rivers, pool and inflow forecasts, and how far each forecast can be trusted.', '1.2fr 1fr 1fr', '1fr 1fr', [
    tile('rain', '16-day rain card', 'Rain coming to each sub-basin, model spread, snow line, AR strength and the earlier runs it replaced', rain ? pct(rain.value, 0) + ' heavy-rain days called 1 day out' : '', 'hindcast'),
    tile('trend', 'Trend card: pool forecast and trend line', 'Where each pool will be in 6 h – 5 days, with the target and the release held' + (tourBeforeTrend() ? ' (screenshot taken before the trend line went live at 09:18 UTC)' : ''), pool ? mText(pool) : '', 'hindcast'),
    tile('weather', 'Weather tab', 'Model-by-model rain, ensembles and the atmospheric-river signal for the whole basin', null, null),
    tile('forecasts', 'Forecasts tab: forecast vs what happened', 'How the NWRFC, NWS river and rain forecasts have done in the last 30 days', nw ? 'NWRFC 24 h: ' + pct(nw.value, 0) + ' error' : '', 'live verification'),
    tile('compare', 'Compare monitoring view', 'Several dams\' pools, flows and NWRFC inflow forecasts side by side, with what-if releases', rt ? 'Albany 24 h: ' + num(rt.value) + ' vs ' + num(rt.baseline) + ' cfs' : '', 'held-out validation'),
    textTile('Rain-driven trend forecast', '<div class="vs">' + kindTag(tr ? 'validated prototype · live since 2026-12-27' : 'upcoming') + '</div>' + (tr ? '<div style="font-size:30px;font-weight:300;margin:6px 0">' + num(tr.value) + ' <span style="font-size:16px;color:' + C.soft + '">vs ' + num(tr.baseline) + ' cfs</span></div><div class="vs">Inflow error 6 h ahead in rising storms, 7 dams, no rain forecast, vs persistence (test years 2023–2026). With perfect rain: ' + num((metric('F19', /perfect rain/) || {}).value) + ' cfs <span class="tag hind">hindsight</span>. Switched off at Fall Creek, Detroit, Green Peter, where it did not help.</div>' : '<div class="vs">Backtest not on the data branch yet.</div>'))
  ]);
}
function tour3() {
  const ref = metric('F10', /ratings/), tools = metric('F15', /tools/), con = metric('F16', /contracts/), noise = metric('F02', /all types/);
  return tourPage('Tour: tools', 'Capabilities tour 3 · Tools, assistant and access', 'Calculators that replace spreadsheets, an assistant that answers in plain words, and the same numbers on phones and in other tools.', '1fr 1fr 1fr', '1fr 1fr', [
    tile('tools', 'Tools: drawdown / fill, ratings, travel times', 'What release reaches the target by a date; when a change arrives downstream', ref ? num(ref.value) + ' published tables saved' : '', 'count', { crop: [0, 0, 0.56, 1] }),
    tile('gatecalc', 'Gate-height calculator (dock)', 'What gate opening gives this flow, from the published rating tables', null, null, { crop: [0.55, 0.48, 0.45, 0.52] }),
    tile('assistant', 'Chat assistant over the MCP tools', 'Ask "how long until Lookout Point reaches target at this release?"', tools ? tools.value + ' read-only tools' : '', 'count', { crop: [0.55, 0.2, 0.45, 0.65] }),
    tile('alerts', 'Phone alerts (ntfy) setup', 'Release changes, surges, stuck gages, pool-target crossings, sent to the phone', noise ? num(noise.value, 1) + ' alerts a month' : '', 'backtest'),
    tile('install', 'Add to phone: PWA and widget', 'The board as an app and a home-screen widget', null, null),
    tile('glance', 'Glance view and data contracts', 'One-screen summary fed by a published JSON contract other tools can read', con ? con.value + ' JSON contracts' : '', 'count', { pos: 'top center' })
  ]);
}
function tour4(F) {
  const ic = metric('F09', /correlation/), neg = metric('F09', /negative/), ramp = metric('F04', /ramp limit/), sch = metric('F03', /minimum flow met, all dams/);
  const dq = '<table class="tight" style="font-size:12px"><tr><td>USACE computed inflow vs gauged inflow</td><td class="n" style="font-weight:600">r ' + (ic ? ic.value : '') + '</td></tr><tr><td>Hours of negative computed inflow (' + (neg ? neg.metric.match(/\(([A-Z]+)\)/)[1] : '') + ')</td><td class="n" style="font-weight:600">' + (neg ? pct(neg.value, 0) : '') + '</td></tr><tr><td>' + esc(ramp ? ramp.metric.replace('Hours flagged above the published ramp limit in the record', 'Hours above the published ramp limit') : '') + '</td><td class="n" style="font-weight:600">' + (ramp ? num(ramp.value) : '') + '</td></tr></table><div class="vs" style="margin-top:6px">Findings to check with operators, not violations: USACE may have had reasons. ' + kindTag('record check') + '</div>';
  return tourPage('Tour: planning', 'Capabilities tour 4 · Planning, environment and reliability', 'The suggested schedule and its record, yearly scorecards, fish and temperature, and the engineering that keeps the numbers honest.', '1fr 1fr 1fr', '1fr 1fr', [
    tile('schedule', 'Suggested operable schedule', '7-day releases that keep minimums, ramps and targets, in steps operators can carry out', sch ? pct(sch.value, 1) + ' vs ' + pct(sch.baseline, 1) + ' min met' : '', 'backtest (simulated)'),
    tile('scorecard', 'Yearly scorecards', 'How each dam did on pool vs target, refill, minimums, ramps and temperature', (metric('F11', /Years/) || {}).value + ' years', 'count'),
    tile('fish', 'Fish counts and temperature targets', 'Fish passage at Willamette Falls and Foster; temperature criteria below the dams', (metric('F14', /Years/) || {}).value + ' years daily', 'count'),
    tile('sources', 'Sources and reliability', 'Every series with its publisher and age; saved copies when a feed fails', F[3][1] + ' workflows', 'count'),
    textTile('Data-quality findings', dq),
    textTile('Reliability engineering', '<ul style="font-size:12px;margin:4px 0;padding-left:18px;line-height:1.5"><li>Generated data on its own branch, published with the code by Pages</li><li>Saved copies of ratings, levels and rule curves when CWMS fails; USGS lake gages carry pools when USACE lags</li><li>Stale readings age visibly (amber 3 h, red 12 h)</li><li>Alert job and API time limits; retries; capped parallel requests</li><li>' + esc(F[2][1]) + ' automated checks and a browser smoke test on every push (CI)</li>' + (tourFallback() ? '<li><b>Seen during these screenshots:</b> the USGS Water Data API started answering HTTP 429 (rate limit); the board switched to the legacy USGS service by itself and stayed LIVE</li>' : '') + '</ul>' + kindTag('count'))
  ]);
}
function tourFallback() { try { const t = fs.readFileSync(path.join(TOUR, 'tour-log.txt'), 'utf8'); return /HTTP 429/.test(t) && /legacy \(fallback\)/.test(t) && /LIVE/.test(t); } catch (e) { return false; } }
function tourBeforeTrend() { try { const t = Date.parse(fs.readFileSync(path.join(TOUR, 'tour-log.txt'), 'utf8').split(' ')[0]); return t < Date.parse('2026-12-27T09:18:00Z'); } catch (e) { return false; } }
function tourStamp() { try { return fs.readFileSync(path.join(TOUR, 'tour-log.txt'), 'utf8').split('\n')[0].replace(/T(\d\d:\d\d).*?Z/, ' $1 UTC'); } catch (e) { return 'date unknown'; } }

// ---- Guide: Power Query paste + DAX measures ---------------------------------------------------------------------------------
function guide() {
  const pq = fs.readFileSync(path.join(ROOT, 'demo', 'powerbi', 'power-query.m'), 'utf8');
  const block = pq.split('\n// ')[1].split('\n\n')[0];   // dim_date block
  const hl = (s) => esc(s).replace(/\b(let|in|type|meta)\b/g, '<span class="kw">$1</span>').replace(/(Csv\.Document|Web\.Contents|Table\.PromoteHeaders|Table\.TransformColumnTypes|Int64\.Type|QuoteStyle\.Csv)/g, '<span class="fn">$1</span>').replace(/(&quot;[^&]*?&quot;)/g, '<span class="st">$1</span>');
  const code = block.split('\n').slice(1).join('\n').replace(/, \{"year".*\}\}, "en-US"\)/, ', {"year", Int64.Type}, …}, "en-US")');
  const MS = require('../demo/powerbi/measures.js'), want = ['% Within Band (Schedule)', '% Min Flow Met (Schedule)', 'Skill vs Persistence', 'Who Scored Better'];
  const dh = (s) => esc(s).replace(/\b(VAR|RETURN|TRUE)\b/g, '<span class="kw">$1</span>').replace(/\b(CALCULATE|COUNTROWS|FILTER|DIVIDE|IF|ISBLANK|NOT|SWITCH|SELECTEDVALUE)\b/g, '<span class="fn">$1</span>').replace(/(&quot;[^&]*?&quot;)/g, '<span class="st">$1</span>');
  const meas = want.map((n) => MS.filter((m) => m.name === n)[0]).filter(Boolean).map((m) => '<div style="margin-bottom:10px"><div class="cm">// ' + esc(m.doc.split('\n')[0]) + '</div>' + dh(m.name + ' =\n' + m.expr.trim().split('\n').map((l) => '    ' + l).join('\n')) + '</div>').join('');
  const queries = ['BaseUrl'].concat(Object.keys(require('./demo-export.js').TABLES));
  const body = '<div style="display:grid;grid-template-columns:1.05fr 1fr;gap:16px;height:100%">' +
    '<div class="v" style="padding:0;display:flex;flex-direction:column"><div style="background:#F3F2F1;padding:8px 12px;font-size:13px;border-bottom:1px solid #E1DFDD"><b>Power Query Editor</b> · step 2: one paste into the Queries pane</div>' +
    '<div style="display:grid;grid-template-columns:210px 1fr;flex:1;min-height:0"><div style="border-right:1px solid #E1DFDD;padding:8px 10px;font-size:12.5px"><div style="font-weight:600;margin-bottom:6px">Queries [15]</div>' +
    queries.map((q, i) => '<div style="padding:3px 6px;' + (q === 'dim_date' ? 'background:#DEECF9;' : '') + '">' + (i === 0 ? '⚙ ' : '▦ ') + esc(q) + '</div>').join('') + '</div>' +
    '<div style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;min-height:0"><div style="font-size:12px;color:' + C.soft + '">Advanced Editor: dim_date (as pasted)</div><div class="ed" style="border:1px solid #E1DFDD;padding:10px;flex:none;font-size:11.5px">' + hl(code).replace(/\[Delimiter.*?\]/, '[Delimiter = <span class="st">","</span>, …]') + '</div>' +
    '<div style="font-size:12px;color:' + C.soft + '">Preview</div><table style="font-size:11.5px;white-space:nowrap"><tr><th>date</th><th>year</th><th>month</th><th>month_name</th><th>water_year</th><th>operating_season</th></tr>' +
    csv('dim_date').slice(0, 6).map((d) => '<tr><td>' + d.date + '</td><td>' + d.year + '</td><td>' + d.month + '</td><td>' + d.month_name + '</td><td>' + d.water_year + '</td><td>' + esc(d.operating_season) + '</td></tr>').join('') + '</table>' +
    '<div style="font-size:12px;margin-top:auto;padding:8px;background:#FFF4CE;border:1px solid #F2C811">Connection: <b>Anonymous</b> · privacy level <b>Public</b> · then <b>Home → Close &amp; Apply</b></div></div></div></div>' +
    '<div class="v" style="padding:0;display:flex;flex-direction:column"><div style="background:#F3F2F1;padding:8px 12px;font-size:13px;border-bottom:1px solid #E1DFDD"><b>New measure</b> · step 4: paste from measures.dax (4 of 43)</div>' +
    '<div class="ed" style="padding:12px 14px;font-size:12px;flex:1;overflow:hidden">' + meas + '</div></div></div>';
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><style>' + CSS + '</style></head><body><div class="frame"><div class="canvas" style="background:#FAF9F8">' + body + '</div><div class="tabs"><div class="mock" style="margin-left:0">Mock-up of the first guide steps (demo/powerbi/README.md, steps 2 and 4) · code taken from demo/powerbi/power-query.m and measures.dax</div></div></div></body></html>';
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const F = buildFacts(), pages = [overview(F), tour1(), tour2(), tour3(), tour4(F), page2(), page3(), page4(), page5()], tmp = path.join(ROOT, '.cache', 'demo-mockups');
  fs.mkdirSync(tmp, { recursive: true });
  const { chromium } = require('playwright'), b = await chromium.launch();
  const shots = pages.map((h, i) => ['powerbi-page-' + (i + 1), h]).concat([['powerbi-guide', guide()]]);
  for (const [name, html] of shots) {
    const f = path.join(tmp, name + '.html'); fs.writeFileSync(f, html);
    const p = await b.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 2 });
    await p.goto('file://' + f); await p.screenshot({ path: path.join(OUT, name + '.png') }); await p.close();
    console.log('  ' + path.relative(ROOT, path.join(OUT, name + '.png')));
  }
  await b.close();
}
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });

#!/usr/bin/env node
/*
 * Fish counts for the Fish page (data/fish/). Run from GitHub Actions (fish.yml): the sources are not reachable from
 * cloud sessions, and the ODFW files send no CORS header. PDFs are read with poppler's pdftotext.
 *
 *   node scripts/fish-fetch.js dart [YEAR …]   Willamette Falls daily counts (Columbia Basin Research DART, from ODFW's
 *                                              video counts) -> data/fish/wff-YYYY.json; default: this year (+ last
 *                                              year in January). Then rebuilds wff-summary.json.
 *   node scripts/fish-fetch.js summary         wff-summary.json from the wff-YYYY.json files
 *   node scripts/fish-fetch.js foster          Foster Dam trap, ODFW monthly PDFs -> data/fish/foster-YYYY.json
 *   node scripts/fish-fetch.js minto           Minto fish facility year-to-date tables (ODFW page) -> data/fish/minto.json
 *   node scripts/fish-fetch.js wfannual        Willamette Falls annual totals since 1971 (ODFW PDF) -> data/fish/wf-annual.json
 *
 * The parsers are pure and exported for check.js.
 */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const DIR = path.join(__dirname, '..', 'data', 'fish');
const DART = 'https://www.cbr.washington.edu/dart/cs/php/rpt/adult_daily.php?sc=1&outputFormat=csv&proj=WFF&span=no&startdate=1/1&enddate=12/31&run=&year=';
const ODFW = { wff: 'https://myodfw.com/willamette-falls-fish-counts', foster: 'https://myodfw.com/fish-counts-foster-dam', minto: 'https://myodfw.com/minto-fish-facility-counts' };
const DAY = 864e5;

// ---- Willamette Falls daily (DART CSV) ---------------------------------------------------------------------------------
// Species keys: Chinook by DART's run flag (Sp / Fa) on the day; steelhead is one column (winter and summer runs
// together — ODFW separates them by appearance, not by date); lamprey (LmpryDay) is empty at the Falls.
const WFF_SPECIES = {
  springChinook: 'Spring Chinook (adults)', springChinookJack: 'Spring Chinook jacks', fallChinook: 'Fall Chinook (adults)', fallChinookJack: 'Fall Chinook jacks',
  coho: 'Coho (adults)', cohoJack: 'Coho jacks', steelhead: 'Steelhead (winter + summer)'
};
function splitCsv(line) { return line.split(',').map((s) => s.trim().replace(/^"|"$/g, '')); }
function dayIndex(year, iso) { return Math.round((Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(year, 0, 1)) / DAY); }
function isLeap(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }
// -> { year, days, species: { key: [count|null by day of year] }, tempC: [], last: 'YYYY-MM-DD' | null }. A day with no
// row, or with no run flag, is missing (null) — DART leaves outages blank, the same as zero counts.
function parseDart(csv, year) {
  const lines = csv.split(/\r?\n/).filter((l) => l.trim());
  const hi = lines.findIndex((l) => /^Project,Date,/.test(l));
  if (hi < 0) throw new Error('DART: no header row');
  const H = splitCsv(lines[hi]), col = (n) => H.indexOf(n), n = isLeap(year) ? 366 : 365;
  const need = ['Date', 'Chinook Run', 'Chin', 'JChin', 'Stlhd', 'Coho', 'JCoho'];
  need.forEach((k) => { if (col(k) < 0) throw new Error('DART: missing column ' + k); });
  const sp = {}; Object.keys(WFF_SPECIES).forEach((k) => { sp[k] = new Array(n).fill(null); });
  const temp = new Array(n).fill(null); let last = null;
  const num = (s) => (s === '' || s == null ? 0 : +s);
  lines.slice(hi + 1).forEach((l) => {
    const c = splitCsv(l);
    if (c[0] !== 'Willamette Falls' || !/^\d{4}-\d\d-\d\d$/.test(c[col('Date')] || '')) return;
    const d = c[col('Date')], k = dayIndex(year, d), run = c[col('Chinook Run')];
    if (k < 0 || k >= n || !run) return;
    const chin = num(c[col('Chin')]), jchin = num(c[col('JChin')]), fall = run === 'Fa';
    sp.springChinook[k] = fall ? 0 : chin; sp.springChinookJack[k] = fall ? 0 : jchin;
    sp.fallChinook[k] = fall ? chin : 0; sp.fallChinookJack[k] = fall ? jchin : 0;
    sp.coho[k] = num(c[col('Coho')]); sp.cohoJack[k] = num(c[col('JCoho')]); sp.steelhead[k] = num(c[col('Stlhd')]);
    const tc = col('TempC') >= 0 ? c[col('TempC')] : '';
    if (tc !== '' && isFinite(+tc)) temp[k] = +tc;
    const any = ['Chin', 'JChin', 'Stlhd', 'Coho', 'JCoho'].some((x) => c[col(x)] !== '');
    if (any && (!last || d > last)) last = d;
  });
  return { year, days: n, species: sp, tempC: temp, last };
}

// Month totals (12, null when the month has no data) for one species array of a year.
function monthTotals(arr, year) {
  const out = [];
  for (let m = 0; m < 12; m++) {
    const a = dayIndex(year, year + '-' + String(m + 1).padStart(2, '0') + '-01'), b = m === 11 ? arr.length : dayIndex(year, year + '-' + String(m + 2).padStart(2, '0') + '-01');
    let s = 0, any = false;
    for (let k = a; k < b; k++) if (arr[k] != null) { s += arr[k]; any = true; }
    out.push(any ? s : null);
  }
  return out;
}
function sumTo(arr, k) { let s = 0; for (let i = 0; i <= k && i < arr.length; i++) if (arr[i] != null) s += arr[i]; return s; }

/*
 * Summary for the page: per species, this year's monthly totals vs the 10 previous years (average, min, max), and the
 * count to date vs the 10-year average to the same day of the year. files: { year: parseDart-shaped doc }.
 */
function summarize(files, year) {
  const cur = files[year];
  if (!cur) throw new Error('summary: no data for ' + year);
  const asOf = cur.last, kAsOf = asOf ? dayIndex(year, asOf) : -1;
  const prev = []; for (let y = year - 10; y < year; y++) if (files[y]) prev.push(y);
  const out = { year, asOf, years10: prev.length ? [prev[0], prev[prev.length - 1]] : null, species: {}, annual: {} };
  Object.keys(WFF_SPECIES).forEach((key) => {
    const mine = monthTotals(cur.species[key], year), hist = prev.map((y) => monthTotals(files[y].species[key], y));
    const stat = (f) => mine.map((_, m) => { const v = hist.map((h) => h[m]).filter((x) => x != null); return v.length ? f(v) : null; });
    // a month after asOf is not shown for this year
    const shown = mine.map((v, m) => (asOf && m > +asOf.slice(5, 7) - 1 ? null : v));
    const toDate = prev.map((y) => sumTo(files[y].species[key], Math.min(kAsOf, files[y].days - 1)));
    const avgTo = toDate.length ? Math.round(toDate.reduce((a, b) => a + b, 0) / toDate.length) : null, mineTo = kAsOf >= 0 ? sumTo(cur.species[key], kAsOf) : null;
    out.species[key] = {
      label: WFF_SPECIES[key], months: shown,
      avg10: stat((v) => Math.round(v.reduce((a, b) => a + b, 0) / v.length)), min10: stat((v) => Math.min.apply(null, v)), max10: stat((v) => Math.max.apply(null, v)),
      toDate: mineTo, avg10ToDate: avgTo, pctOfAvg: avgTo ? Math.round(100 * mineTo / avgTo) : null
    };
  });
  Object.keys(files).sort().forEach((y) => { const f = files[y], o = {}; Object.keys(WFF_SPECIES).forEach((k) => { o[k] = f.species[k].reduce((a, v) => a + (v || 0), 0); }); out.annual[y] = o; });
  return out;
}

// ---- Foster Dam (ODFW monthly PDF, pdftotext -bbox) --------------------------------------------------------------------
const FOSTER_SPECIES = ['springChinook', 'springChinookJack', 'springChinookMiniJack', 'summerSteelhead', 'winterSteelhead'];
const FOSTER_LABELS = { outplantedChinook: 'Chinook released above the dams', outplantedWinterSteelhead: 'Winter steelhead released above the dams', springChinook: 'Spring Chinook (adults)', springChinookJack: 'Spring Chinook jacks', springChinookMiniJack: 'Spring Chinook mini-jacks', summerSteelhead: 'Summer steelhead', winterSteelhead: 'Winter steelhead' };
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
function bboxWords(html) {
  const out = [], re = /<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g; let m;
  while ((m = re.exec(html))) out.push({ x0: +m[1], y0: +m[2], x1: +m[3], y1: +m[4], t: m[5].replace(/&amp;/g, '&') });
  return out;
}
/*
 * One month's sheet -> { year, month (1–12), carry: { sp: cum at the start }, days: { day: { sp: count } }, end: { sp: cum },
 * mismatches }. The numbers are right-aligned but drift from the header words, so columns are found from the numbers:
 * x clusters; a cumulative column is the one whose value grows by the daily value to its left (or that carries over);
 * cumulative columns map to the five species in order (order-preserving match to the header "Cum." words).
 */
function parseFoster(html) {
  const W = bboxWords(html), find = (t) => W.find((w) => w.t === t);
  const mw = W.find((w) => /^Month/.test(w.t)), yw = find('Year'), dw = find('Date');
  if (!mw || !yw || !dw) throw new Error('Foster: header not found');
  const sameLine = (a, b) => Math.abs((a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2) < 6;
  // the month name follows "Month" (older sheets run them together: "MonthJuly")
  const glued = mw.t.slice(5).toLowerCase(), monthName = MONTHS.indexOf(glued) >= 0 ? glued : ((W.filter((w) => sameLine(w, mw) && w.x0 > mw.x0 && w !== mw && MONTHS.indexOf(w.t.toLowerCase()) >= 0)[0] || {}).t || '').toLowerCase();
  const yearW = W.filter((w) => sameLine(w, yw) && w.x0 > yw.x0 && /^\d{4}$/.test(w.t))[0];
  if (!monthName || !yearW) throw new Error('Foster: month / year not found');
  const cums = W.filter((w) => w.t === 'Cum.').sort((a, b) => a.x1 - b.x1);
  // 2018–2019 sheets add outplanting columns (Chinook and winter steelhead released above the dams)
  const slots = cums.length === 7 ? FOSTER_SPECIES.concat(['outplantedChinook', 'outplantedWinterSteelhead']) : FOSTER_SPECIES;
  if (cums.length !== slots.length) throw new Error('Foster: expected 5 (or 7) "Cum." headers, found ' + cums.length);
  const headY = Math.max.apply(null, cums.map((w) => w.y1));
  const dayW = W.filter((w) => /^\d{1,2}$/.test(w.t) && +w.t >= 1 && +w.t <= 31 && w.x1 <= dw.x1 + 3 && w.y0 > headY);
  const rows = dayW.map((w) => ({ day: +w.t, y: (w.y0 + w.y1) / 2 })).sort((a, b) => a.y - b.y);
  if (!rows.length) throw new Error('Foster: no day rows');
  const nums = W.filter((w) => /^[\d,]+$/.test(w.t) && w.x0 > dw.x1 + 3 && w.y0 > headY - 1 && dayW.indexOf(w) < 0).map((w) => ({ x: w.x1, y: (w.y0 + w.y1) / 2, v: +w.t.replace(/,/g, '') }));
  // row of each number: a day row within 5 px, else the carry-over row (between the header and day 1)
  nums.forEach((n) => { const r = rows.find((r) => Math.abs(r.y - n.y) < 5); n.row = r ? r.day : n.y < rows[0].y - 3 ? 0 : -1; });
  const cells = nums.filter((n) => n.row >= 0);
  // x clusters (right edges within 3 px)
  const xs = cells.map((c) => c.x).sort((a, b) => a - b), cl = [];
  xs.forEach((x) => { if (!cl.length || x - cl[cl.length - 1].hi > 3) cl.push({ lo: x, hi: x }); else cl[cl.length - 1].hi = x; });
  const clusterOf = (x) => cl.findIndex((c) => x >= c.lo - 0.01 && x <= c.hi + 0.01);
  const col = cl.map(() => ({}));
  cells.forEach((c) => { col[clusterOf(c.x)][c.row] = c.v; });
  // pair daily -> cumulative (left to right)
  const kind = cl.map(() => null);
  for (let i = 0; i < cl.length; i++) {
    if (kind[i]) continue;
    const C = col[i], D = col[i + 1], rowsC = Object.keys(C).map(Number).filter((r) => r > 0);
    const isPair = D && !C[0] && rowsC.length && rowsC.every((r) => D[r] != null && C[r] <= D[r]) && (() => {
      // testable rows: D's previous value (carry or an earlier row) known
      const dr = Object.keys(D).map(Number).sort((a, b) => a - b);
      // the sheets have arithmetic slips (June 2026: 348 + 319 printed as 668, and a 2 on a cumulative that rose by 1):
      // the layout (daily left of its cumulative, never larger, on the same rows) carries it when half the rows add up
      let test = 0, ok = 0;
      rowsC.forEach((r) => { const p = dr.filter((x) => x < r).pop(); if (p != null) { test++; if (D[r] - D[p] === C[r]) ok++; } });
      return test <= 1 || ok * 2 >= test;
    })();
    if (isPair) { kind[i] = 'daily'; kind[i + 1] = 'cum'; i++; } else kind[i] = 'cum';
  }
  // A daily count whose cumulative cell was left blank (May 2025: one jack) looks like a column of its own: a
  // 'cumulative' with no carry-over just left of one with a carry-over is that column's daily.
  for (let i = cl.length - 2; i >= 0 && kind.filter((k) => k === 'cum').length > slots.length; i--) {
    if (kind[i] === 'cum' && kind[i + 1] === 'cum' && col[i][0] == null && col[i + 1][0] != null) kind[i] = 'daily';
  }
  if (process.env.FISH_DEBUG) cl.forEach((c, i) => console.log('cluster', c.lo.toFixed(1), c.hi.toFixed(1), kind[i], JSON.stringify(col[i])));
  const cumIdx = kind.map((k, i) => (k === 'cum' ? i : -1)).filter((i) => i >= 0);
  if (cumIdx.length > slots.length) throw new Error('Foster: ' + cumIdx.length + ' cumulative columns');
  // order-preserving match of cumulative clusters to the 5 header "Cum." positions (min total distance)
  const H = cums.map((w) => w.x1), K = cumIdx.map((i) => cl[i].hi);
  const memo = {}, best = (a, b) => {
    if (a === K.length) return { cost: 0, map: [] };
    if (H.length - b < K.length - a) return { cost: Infinity, map: [] };
    const key = a + ',' + b; if (memo[key]) return memo[key];
    const take = best(a + 1, b + 1), skip = best(a, b + 1), tc = Math.abs(K[a] - H[b]) + take.cost;
    return (memo[key] = tc <= skip.cost ? { cost: tc, map: [b].concat(take.map) } : skip);
  };
  const slot = best(0, 0).map;
  const out = { year: +yearW.t, month: MONTHS.indexOf(monthName) + 1, carry: {}, days: {}, end: {}, mismatches: 0 };
  cumIdx.forEach((ci, j) => {
    const sp = slots[slot[j]], D = col[ci], di = kind[ci - 1] === 'daily' ? ci - 1 : -1, C = di >= 0 ? col[di] : {};
    if (D[0] != null) out.carry[sp] = D[0];
    const rr = Array.from(new Set(Object.keys(D).concat(Object.keys(C)).map(Number))).filter((r) => r > 0).sort((a, b) => a - b);
    rr.forEach((r) => { if (C[r] != null) { (out.days[r] = out.days[r] || {})[sp] = C[r]; } });
    // running cumulative: the printed one, else the last one plus the day's count; a day's count should be the change
    let prev = D[0] != null ? D[0] : null;
    rr.forEach((r) => {
      if (D[r] != null) { if (prev != null && C[r] != null && D[r] - prev !== C[r]) out.mismatches++; prev = D[r]; }
      else if (C[r] != null) prev = (prev || 0) + C[r];
    });
    if (prev != null) out.end[sp] = prev;
  });
  return out;
}
// Year file from its month sheets -> { year, months: { 'MM': sheet }, ytd: { sp: n }, daily: [{ date, sp… }] }.
function fosterYear(year, sheets) {
  const months = {}, daily = [];
  sheets.filter((s) => s.year === year).sort((a, b) => a.month - b.month).forEach((s) => {
    const k = String(s.month).padStart(2, '0'), old = months[k];
    // the same month posted twice: keep the sheet that reaches further
    const reach = (x) => Object.keys(x.days).length + Object.values(x.end).reduce((a, v) => a + (v || 0), 0);
    if (!old || reach(s) > reach(old)) months[k] = { carry: s.carry, days: s.days, end: s.end, mismatches: s.mismatches };
  });
  Object.keys(months).sort().forEach((m) => Object.keys(months[m].days).map(Number).sort((a, b) => a - b).forEach((d) => daily.push(Object.assign({ date: year + '-' + m + '-' + String(d).padStart(2, '0') }, months[m].days[d]))));
  // cum: the latest cumulative as printed (ODFW's running totals: steelhead carry over from the previous run, so this is
  // not a calendar-year count); yearTotal: the sum of this year's daily counts (months without a sheet are missing).
  const cum = {}, yearTotal = {}, lastM = Object.keys(months).sort().pop();
  if (lastM) Object.keys(FOSTER_LABELS).forEach((sp) => { const e = months[lastM].end[sp]; if (e != null) cum[sp] = e; });
  daily.forEach((d) => Object.keys(d).forEach((k) => { if (k !== 'date') yearTotal[k] = (yearTotal[k] || 0) + d[k]; }));
  const have = Object.keys(months).sort(), missing = [];
  for (let m = 1; m <= (lastM ? +lastM : 0); m++) if (have.indexOf(String(m).padStart(2, '0')) < 0) missing.push(m);
  return { year, through: lastM ? year + '-' + lastM : null, missingMonths: missing, cum, yearTotal, months, daily };
}

// ---- Minto (ODFW page: year-to-date tables) ----------------------------------------------------------------------------
// -> [{ from: 'YYYY-MM-DD', to: 'YYYY-MM-DD', counts: { label: n } }], newest first as on the page.
function parseMinto(html) {
  const out = [], re = /<h3>\s*Fish Counts\s*-(?:&nbsp;|\s)*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*to\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*<\/h3>\s*<table[\s\S]*?<\/table>/g; let m;
  const iso = (mo, d, y) => y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  while ((m = re.exec(html))) {
    const counts = {}, rr = /<tr[^>]*>\s*<td[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/g; let r;
    while ((r = rr.exec(m[0]))) {
      const label = r[1].replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim(), v = r[2].replace(/<[^>]*>/g, '').replace(/[,\s]/g, '');
      if (label && /^\d+$/.test(v)) counts[label] = +v;
    }
    if (Object.keys(counts).length) out.push({ from: iso(m[1], m[2], m[3]), to: iso(m[4], m[5], m[6]), counts });
  }
  return out;
}

// ---- Willamette Falls annual totals (ODFW PDF, pdftotext -layout) -----------------------------------------------------
// Rows: YEAR, spring Chinook adults, jacks, [minis], total (= adults + jacks), fall Chinook adults, jacks, total, coho
// adults, jacks, total, winter steelhead early, late, total, summer steelhead, [chum], YEAR (a footnote digit may follow
// the first YEAR). Early years have no minis. The published values are kept as printed; rows whose own totals do not
// add up (a few, by 1–100 fish) are listed in `sumsOff`.
function parseWfAnnual(text) {
  const years = {}, skipped = [], sumsOff = {}, toN = (s) => +s.replace(/,/g, '');
  text.split('\n').forEach((line) => {
    let t = line.trim().split(/\s+/);
    if (!/^(19|20)\d\d$/.test(t[0]) || t[t.length - 1] !== t[0]) return;
    if (/^\d$/.test(t[1]) && /^[\d,]{4,}$/.test(t[2] || '')) t = [t[0]].concat(t.slice(2));   // footnote marker
    const v = t.slice(1, -1);
    if (!v.every((x) => /^[\d,]+$/.test(x)) || v.length < 13 || v.length > 15) { skipped.push(+t[0]); return; }
    const n = v.map(toN), near = (x, y) => Math.abs(x - y) <= Math.max(2, 0.01 * y);
    // minis present when the third value is not (about) adults + jacks
    const hasMinis = v.length === 15 || (v.length === 14 && !near(n[2], n[0] + n[1]));
    let i = 0;
    const a = n[i++], j = n[i++], minis = hasMinis ? n[i++] : null, tot = n[i++];
    const fa = n[i++], fj = n[i++], ft = n[i++], ca = n[i++], cj = n[i++], ct = n[i++], we = n[i++], wl = n[i++], wt = n[i++], su = n[i++];
    const chum = i < n.length ? n[i++] : null;
    const off = [];
    if (tot !== a + j) off.push('spring Chinook'); if (ft !== fa + fj) off.push('fall Chinook'); if (ct !== ca + cj) off.push('coho'); if (wt !== we + wl) off.push('winter steelhead');
    if (!near(tot, a + j) || !near(ft, fa + fj) || !near(wt, we + wl) || Math.abs(ct - (ca + cj)) > 150) { skipped.push(+t[0]); return; }
    if (off.length) sumsOff[t[0]] = off;
    years[t[0]] = { springChinook: a, springChinookJack: j, springChinookMiniJack: minis, springChinookTotal: tot, fallChinook: fa, fallChinookJack: fj, coho: ca, cohoJack: cj, cohoTotal: ct, winterSteelheadEarly: we, winterSteelheadLate: wl, winterSteelhead: wt, summerSteelhead: su, chum };
  });
  return { years, skipped: Array.from(new Set(skipped)), sumsOff };
}

// ---- fetching (Actions only) -------------------------------------------------------------------------------------------
async function get(url, binary) {
  for (let k = 0; ; k++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (willamette-hydro data fetch)' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return binary ? Buffer.from(await r.arrayBuffer()) : await r.text();
    } catch (e) { if (k >= 3) throw new Error(url + ': ' + e.message); await new Promise((res) => setTimeout(res, 3000 * (k + 1))); }
  }
}
function pdfText(buf, mode) {
  const f = path.join(os.tmpdir(), 'fish-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.pdf');
  fs.writeFileSync(f, buf);
  try { return cp.execFileSync('pdftotext', [mode, f, '-'], { encoding: 'utf8', maxBuffer: 64 << 20 }); } finally { fs.unlinkSync(f); }
}
const pdfLinks = (html) => Array.from(new Set((html.match(/href="[^"]+\.pdf"/g) || []).map((h) => h.slice(6, -1)).map((u) => (/^https?:/.test(u) ? u : 'https://myodfw.com' + u))));
const write = (name, obj) => { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(path.join(DIR, name), JSON.stringify(obj) + '\n'); console.log('wrote data/fish/' + name); };
const readJson = (name) => { try { return JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8')); } catch (e) { return null; } };
const today = () => new Date(Date.now() - 8 * 3600e3);

function loadWff() {
  const files = {};
  fs.readdirSync(DIR).filter((f) => /^wff-\d{4}\.json$/.test(f)).forEach((f) => { const j = readJson(f), sp = {}; Object.keys(j.species).forEach((k) => { sp[k] = j.species[k]; }); files[j.year] = { year: j.year, days: j.species.coho.length, species: sp, last: j.last }; });
  return files;
}
// The summary's year: the latest year with a counted day (a new year's file with no count yet does not replace it). Pure.
function summaryYear(files) { const ys = Object.keys(files).map(Number).filter((y) => files[y].last); return ys.length ? Math.max.apply(null, ys) : null; }
function writeSummary() {
  const files = loadWff(), year = summaryYear(files);
  if (year == null) throw new Error('summary: no year with counts');
  write('wff-summary.json', Object.assign({ src: 'Columbia Basin Research DART (University of Washington), from ODFW video counts at Willamette Falls; provisional', generated: new Date().toISOString() }, summarize(files, year)));
}

async function main(argv) {
  const cmd = argv[0];
  if (cmd === 'dart') {
    const t = today(), y = t.getUTCFullYear(), years = argv.length > 1 ? argv.slice(1).map(Number) : (t.getUTCMonth() === 0 ? [y - 1, y] : [y]);
    let failed = 0;
    for (const year of years) {
      let d;
      // one year failing (e.g. on 1 Jan DART has no table for the new year yet) does not stop the others or the summary
      try { d = parseDart(await get(DART + year), year); } catch (e) { const fresh = year === y && t.getUTCMonth() === 0; console.log(year + ': ' + (fresh ? 'no data yet (' + e.message + ')' : 'failed: ' + e.message)); if (!fresh) failed++; continue; }
      write('wff-' + year + '.json', { src: 'Columbia Basin Research DART (University of Washington), adult daily counts, Willamette Falls (from ODFW); provisional', url: DART + year, fetched: new Date().toISOString(), year, last: d.last, labels: WFF_SPECIES, species: d.species, tempC: d.tempC });
      console.log(year, 'last', d.last, 'spring Chinook', d.species.springChinook.reduce((a, v) => a + (v || 0), 0), 'steelhead', d.species.steelhead.reduce((a, v) => a + (v || 0), 0), 'coho', d.species.coho.reduce((a, v) => a + (v || 0), 0));
    }
    writeSummary();
    if (failed) throw new Error(failed + ' year(s) failed');
  } else if (cmd === 'summary') writeSummary();
  else if (cmd === 'foster') {
    const links = pdfLinks(await get(ODFW.foster)), sheets = [];
    for (const u of links) {
      try { const s = parseFoster(pdfText(await get(u, true), '-bbox')); s.url = u; sheets.push(s); console.log('foster', s.year, s.month, 'days', Object.keys(s.days).length, 'mismatches', s.mismatches, u.split('/').pop()); }
      catch (e) { console.log('foster skipped', u.split('/').pop(), e.message); }
    }
    Array.from(new Set(sheets.map((s) => s.year))).forEach((y) => {
      const f = fosterYear(y, sheets);
      write('foster-' + y + '.json', Object.assign({ src: 'ODFW, Foster Dam fish counts (monthly sheets, posted after each month)', page: ODFW.foster, fetched: new Date().toISOString(), labels: FOSTER_LABELS }, f));
    });
  } else if (cmd === 'minto') {
    const periods = parseMinto(await get(ODFW.minto));
    if (!periods.length) throw new Error('Minto: no tables found');
    // keep earlier snapshots the page has since replaced
    const old = readJson('minto.json'), seen = {}, all = periods.concat((old && old.periods) || []).filter((p) => { const k = p.from + p.to; if (seen[k]) return false; seen[k] = 1; return true; });
    all.sort((a, b) => (a.to < b.to ? 1 : -1));
    write('minto.json', { src: 'ODFW, Minto fish facility counts (year-to-date totals, updated irregularly)', page: ODFW.minto, fetched: new Date().toISOString(), periods: all });
  } else if (cmd === 'wfannual') {
    const link = pdfLinks(await get(ODFW.wff)).find((u) => /annual_counts/i.test(u));
    if (!link) throw new Error('annual counts PDF not linked');
    const r = parseWfAnnual(pdfText(await get(link, true), '-layout'));
    if (r.skipped.length) console.log('skipped rows (did not add up):', r.skipped.join(', '));
    write('wf-annual.json', { src: 'ODFW, Willamette Falls annual fish passage counts', url: link, fetched: new Date().toISOString(), note: 'Spring Chinook total = adults + jacks (mini-jacks counted separately). Winter steelhead: early Nov 1–Feb 15, late Feb 16–May 31. Values as published; sumsOff lists rows whose printed totals differ from their parts.', skipped: r.skipped, sumsOff: r.sumsOff, years: r.years });
  } else throw new Error('usage: fish-fetch.js dart [YEAR…] | summary | foster | minto | wfannual');
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { summaryYear, WFF_SPECIES, FOSTER_SPECIES, FOSTER_LABELS, MONTHS, parseDart, monthTotals, summarize, parseFoster, fosterYear, parseMinto, parseWfAnnual, bboxWords, dayIndex };

/*
 * Phone notification layout, shared by every alert (scripts/alerts*.js, brief.js): mobile first.
 *   title  "<site> · <what happened>"            e.g. "Cougar · inflow surge"
 *   body   short lines, one fact each, ≤ WIDTH characters where practical, units on every number, the time last:
 *            In 1,618 → 2,227 cfs
 *            +609 cfs in 1 h
 *            Out 1,300 cfs
 *            Pool 1,506.3 ft
 *            Rain 12h 0.4 in · next 24h 1.2 in
 *            07:15 PT
 * Pure helpers (check.js).
 */
'use strict';

const WIDTH = 40;
const fmt = (v) => Math.round(v).toLocaleString('en-US');
const minus = (v) => (v < 0 ? '−' : '') + fmt(Math.abs(v));                                   // −100, 1,234
const signed = (v) => (v > 0 ? '+' : v < 0 ? '−' : '±') + fmt(Math.abs(v));                   // +609, −862
const ft1 = (v) => (v < 0 ? '−' : '') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const sft = (v) => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v).toFixed(1);                // +1.3
const pac = (t, o) => new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: 'America/Los_Angeles', hourCycle: 'h23' }, o)).format(t);
const time = (t) => pac(t, { hour: '2-digit', minute: '2-digit' }) + ' PT';                     // 07:15 PT
const dayTime = (t) => pac(t, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) + ' PT'; // Tue 16:00 PT
// A duration: "15 min", "45 min", "2 h", "1.5 h", "26 h".
function dur(ms) {
  const m = Math.round(ms / 60e3);
  if (m < 60) return Math.max(15, Math.round(m / 15) * 15) + ' min';
  const h = m / 60;
  return (h < 10 && Math.abs(h - Math.round(h)) >= 0.25 ? h.toFixed(1) : String(Math.round(h))) + ' h';
}
const title = (site, what) => site + ' · ' + what;
const body = (lines) => lines.filter((x) => x != null && x !== '').join('\n');
// Items joined with ', ' over as many lines as needed, the first starting with `lead`.
function wrap(lead, items, width) {
  const w = width || WIDTH, out = [];
  let cur = lead;
  items.forEach((x, i) => {
    const add = (i ? ', ' : '') + x;
    if (cur.length + add.length > w && cur !== lead) { out.push(cur + ','); cur = x; } else cur += add;
  });
  out.push(cur);
  return out;
}
// Context lines for a dam from the run's inputs: release, pool, basin rain (past 12 h / next 24 h).
function context(inputs, code, opts) {
  const o = opts || {}, L = [], last = (s) => (s && s.t && s.t.length ? s.v[s.v.length - 1] : null);
  const out = last(inputs.release && inputs.release[code]); if (out != null && !o.noOut) L.push('Out ' + fmt(out) + ' cfs');
  const pool = last(inputs.elev && inputs.elev[code]); if (pool != null) L.push('Pool ' + ft1(pool) + ' ft');
  const rp = inputs.rainPast && inputs.rainPast[code], rn = inputs.rain && inputs.rain[code] && inputs.rain[code].next24;
  if (!o.noRain && (rp != null || rn != null)) L.push('Rain ' + [rp != null ? '12h ' + rp.toFixed(1) + ' in' : null, rn != null ? 'next 24h ' + rn.toFixed(1) + ' in' : null].filter(Boolean).join(' · '));
  return L;
}
const longest = (message) => String(message || '').split('\n').reduce((m, l) => Math.max(m, l.length), 0);

module.exports = { WIDTH, fmt, minus, signed, ft1, sft, pac, time, dayTime, dur, title, body, wrap, context, longest };

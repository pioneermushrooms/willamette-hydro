'use strict';
/*
 * Willamette Hydro MCP tools, transport-agnostic: each tool is { name, title, description, input, run(args, ctx) }.
 * server.js registers them with the MCP SDK over stdio; a Cloudflare Worker can register the same list later.
 * input is a plain spec ({ key: { type, description, enum?, optional? } }) so this file needs no npm packages and
 * check.js can run it in CI without installing anything.
 *
 * Every answer carries units, data times (UTC ISO + Pacific), its sources and the "provisional, not official" note.
 * The numbers come from the site's own modules (js/drawdown.js, js/ratings.js, js/cwms-levels.js, js/layers.js,
 * js/schedule-core.js, js/routing.js), so they match what the pages show.
 */
const X = require('./lib/hydro.js');
const { H, D, SC, HOUR, DAY, round, fmtPT, iso, ms, stamp } = X;

const signed = (v, d) => v == null ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(round(v, d || 0)).toLocaleString('en-US');
const num = (v, d) => v == null ? '—' : round(v, d || 0).toLocaleString('en-US');

// Rain basins as the site groups them (glance.json / Weather page).
const BASIN_GROUPS = {
  'Middle Fork Willamette': ['HCR', 'LOP', 'FAL'],
  'Coast Fork / Row River': ['COT', 'DOR'],
  'McKenzie': ['CGR', 'BLU'],
  'Long Tom': ['FRN'],
  'North Santiam': ['DET'],
  'South Santiam': ['GPR', 'FOS']
};
const BASIN_ALIASES = { 'middle fork': 'Middle Fork Willamette', 'coast fork': 'Coast Fork / Row River', 'row': 'Coast Fork / Row River', 'row river': 'Coast Fork / Row River', 'mckenzie': 'McKenzie', 'long tom': 'Long Tom', 'north santiam': 'North Santiam', 'south santiam': 'South Santiam', 'santiam': 'North Santiam' };

// ---- Shared pieces -----------------------------------------------------------------------

// Resolve a target argument to { label, kind, at(t) -> ft | null }.
async function targetSpec(ctx, code, target, d, a, b) {
  const T = await ctx.targets(code, a, b);
  if (target == null || target === '' || target === 'governing') {
    return { kind: 'governing', label: 'governing target', at: (t) => { const g = T.governing(t, d.pool); return g ? g.v : null; }, describe: (t) => T.governing(t, d.pool), T };
  }
  if (target === 'rule' || target === 'rule curve') return { kind: 'rule', label: 'USACE rule curve', at: T.rule, describe: (t) => ({ v: T.rule(t), kind: 'rule', label: 'USACE rule curve' }), T };
  if (target === 'schedule') {
    if (d.scheduleTarget == null) throw new Error('No issued schedule target for ' + code + '.');
    return { kind: 'schedule', label: 'issued schedule target', at: () => d.scheduleTarget, describe: () => ({ v: d.scheduleTarget, kind: 'schedule', label: 'issued schedule target' }), T };
  }
  const v = +target;
  if (!isFinite(v)) throw new Error('target must be governing, rule, schedule or an elevation in ft.');
  return { kind: 'elevation', label: num(v, 2) + ' ft', at: () => v, describe: () => ({ v: v, kind: 'elevation', label: 'elevation you gave' }), T };
}

function poolDirection(net) { return net == null ? null : net > 0 ? 'filling' : net < 0 ? 'drafting' : 'steady'; }

// NWRFC inflow forecast mean over [a, b] (cfs), or null.
async function nwrfcMean(ctx, code, a, b) {
  const v = await ctx.source.tryGet('data/inflow-fcst.json');
  const p = v && v.data && v.data.projects && v.data.projects[code];
  if (!p || !p.fcst || !p.fcst.length) return null;
  ctx.note(v, 'NWRFC reservoir inflow forecast (data/inflow-fcst.json)');
  const s = { t: p.fcst.map((x) => x[0]), v: p.fcst.map((x) => x[1]) };
  if (s.t[s.t.length - 1] < a) return null;
  let sum = 0, k = 0;
  for (let t = Math.max(a, s.t[0]); t <= b && t <= s.t[s.t.length - 1]; t += HOUR) { const y = H.interpolate(s, t); if (y != null && isFinite(y)) { sum += y; k++; } }
  if (!k) return null;
  return { mean: sum / k, issued: p.issued, coversTo: s.t[s.t.length - 1], partial: s.t[s.t.length - 1] < b };
}

// ---- Tools ---------------------------------------------------------------------------

const TOOLS = [];
const BASIN_INPUT = { type: 'string', optional: true, enum: X.BASIN_IDS(), description: 'willamette (default) or rogue. Inferred from the project when omitted.' };
const WHY_NOT = { get_morning_brief: 'the morning brief covers the Willamette only', get_schedule: 'the suggested schedule is built for the Willamette only', get_tdg: 'no public TDG series outside Dexter and Cougar', travel_time: 'no routing fit for this basin yet', get_inflow_forecast: 'no NWRFC inflow forecast archived for this basin yet' };
function tool(def) { def.input = Object.assign({}, def.input, { basin: BASIN_INPUT }); TOOLS.push(def); }

tool({
  name: 'list_projects',
  title: 'List the reservoirs (Willamette, Rogue)',
  description: 'The USACE projects by basin (Willamette: 13; Rogue: Lost Creek, Applegate): code, name, river, whether they store water, and which dam feeds a re-regulating dam. Use the codes with the other tools.',
  input: {},
  units: {},
  async run(a, ctx) {
    const feeds = SC.FEEDS || {};
    ctx.note({ from: 'code', url: 'js/data.js' }, 'Willamette Hydro project table (js/data.js)');
    const ids = a.basin ? [a._basin] : X.BASIN_IDS();
    const list = [];
    ids.forEach((b) => X.basinProjects(b).forEach((p) => list.push({ basin: b, code: p.code, name: p.name, river: p.river, storage: !X.NO_STORAGE[p.code], reRegulating: !!X.NO_STORAGE[p.code], fedBy: (b === 'willamette' && feeds[p.code]) || null, minimumReleaseCfs: p.minRelease ? p.minRelease.cfs : undefined })));
    return { basins: ids.map((b) => ({ id: b, name: X.basinCfg(b).name, projects: X.basinProjects(b).length })), summary: list.map((p) => p.code + ' ' + p.name + ' (' + (p.basin !== 'willamette' ? p.basin + ' basin, ' : '') + p.river + (p.fedBy ? '; re-regulates ' + p.fedBy : '') + ')').join('; '), projects: list };
  }
});

tool({
  name: 'get_reservoir_status',
  title: 'Reservoir status: pool, rate, inflow / outflow / net, vs target',
  description: 'Current pool elevation, its rate of change (ft/hr), inflow, outflow and net flow (cfs), each with its data time and staleness, plus the governing target (rule curve or the published injunction / IRRM target when lower) and the pool vs it. Omit project for every dam in the basin.',
  input: { project: { type: 'string', optional: true, description: 'Project code or name, e.g. DET or Detroit. Omit for all dams.' } },
  units: { pool: 'ft (NGVD29 project datum)', ftHr: 'ft/hr', inflow: 'cfs', outflow: 'cfs', net: 'cfs (inflow − outflow; + = filling)', target: 'ft', storage: 'ac-ft', percentFull: '% of conservation storage (USACE teacup)' },
  async run(a, ctx) {
    const now = ctx.now();
    const codes = a.project ? [X.project(a.project, a._basin).code] : X.basinProjects(a._basin).map((p) => p.code);
    const out = [];
    for (const code of codes) {
      const d = await ctx.dam(code, a._basin);
      if (d.missing) { out.push({ code: code, error: 'Not in the live snapshot.' }); continue; }
      const T = await ctx.targets(code, now, now);
      const g = T.governing(now, d.pool), r = T.rule(now), pub = T.published(now);
      let storage = null, pct = null;
      try { const rt = (await ctx.rating(code)).rt; storage = round(rt.stor(d.pool)); const p = X.basinProjects(a._basin).find((x) => x.code === code); const pf = H.percentFull(p, storage); pct = pf ? round(pf.pct, 1) : null; } catch (e) { /* out of table */ }
      out.push(Object.assign({}, d, {
        direction: poolDirection(d.net), storage: storage, percentFull: pct,
        target: g ? { v: round(g.v, 2), kind: g.kind, label: g.label, band: g.band || null } : null,
        vsTarget: g && d.pool != null ? round(d.pool - g.v, 2) : null,
        ruleCurve: r != null ? round(r, 2) : null, publishedTarget: pub ? { v: round(pub.v, 2), label: pub.label } : null
      }));
    }
    const line = (x) => x.error ? x.code + ': ' + x.error :
      x.name + ' (' + x.code + '): pool ' + num(x.pool, 2) + ' ft at ' + x.poolTime.pt + (x.poolTime.stale ? ' [STALE ' + x.poolTime.ageHours + ' h]' : '') +
      ', ' + (x.ftHr == null ? 'rate n/a' : signed(x.ftHr, 2) + ' ft/hr') +
      '; inflow ' + num(x.inflow) + ' cfs' + (x.inflowTime.stale ? ' [stale ' + x.inflowTime.ageHours + ' h]' : '') +
      ', outflow ' + num(x.outflow) + ' cfs' + (x.outflowTime.stale ? ' [stale ' + x.outflowTime.ageHours + ' h]' : '') +
      ', net ' + signed(x.net) + ' cfs (' + (x.direction || 'n/a') + ')' +
      (x.target ? '; target ' + num(x.target.v, 1) + ' ft (' + x.target.label + '), pool ' + signed(x.vsTarget, 1) + ' ft vs target' : '');
    return { summary: out.map(line).join('\n'), dams: out };
  }
});

tool({
  name: 'get_governing_target',
  title: 'Governing target and why',
  description: 'The elevation a dam is judged against on a date: the USACE rule curve, the published injunction / IRRM target, which one governs (the lower) and why; Dexter / Big Cliff use their power-pool band. Also the issued schedule\'s target (it may hold an ended drawdown target or assume a hold).',
  input: {
    project: { type: 'string', description: 'Project code or name.' },
    date: { type: 'string', optional: true, description: 'YYYY-MM-DD (default today, Pacific).' }
  },
  units: { elevations: 'ft (project datum)' },
  async run(a, ctx) {
    const p = X.project(a.project, a._basin), now = ctx.now();
    let t = now;
    if (a.date) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(a.date); if (!m) throw new Error('date must be YYYY-MM-DD.'); t = X.ptMidnight(+m[1], +m[2], +m[3]) + 12 * HOUR; }
    const d = await ctx.dam(p.code, a._basin);
    const T = await ctx.targets(p.code, t, t);
    const r = T.rule(t), pub = T.published(t), g = T.governing(t, d.pool);
    const s = await ctx.schedule();
    const sp = s && s.data && s.data.schedule && (s.data.schedule.projects || []).find((x) => x.code === p.code);
    const sched = sp && Math.abs(t - now) < DAY ? { v: sp.target, why: sp.targetWhy, assumed: !!sp.targetAssumed, issued: s.data.issuedAt || null } : null;
    const why = g ? (g.kind === 'published' ? 'The published ' + pub.label + ' (' + num(pub.v, 1) + ' ft) is below the rule curve (' + num(r, 1) + ' ft), so it governs.' :
      g.kind === 'power-pool' ? 'Re-regulating pool: judged against its power-pool band ' + g.band.join('–') + ' ft.' :
      a._basin !== 'willamette' && !pub ? 'No injunction / IRRM targets in the ' + X.basinCfg(a._basin).name + ' basin; the USACE rule curve governs.' : pub ? 'The rule curve (' + num(r, 1) + ' ft) is at or below the published ' + pub.label + ' (' + num(pub.v, 1) + ' ft), so the rule curve governs.' : 'No published target in force; the rule curve governs.') : 'No rule curve or target available.';
    return {
      summary: p.name + ' on ' + fmtPT(t).replace(/,\s*\d+:\d+.*$/, '') + ': governing target ' + (g ? num(g.v, 1) + ' ft' : 'n/a') + '. ' + why +
        (sched && sched.v != null ? ' Issued schedule target: ' + num(sched.v, 1) + ' ft (' + sched.why + (sched.assumed ? ', assumed' : '') + ').' : ''),
      project: p.code, date: iso(t), ruleCurve: r != null ? round(r, 2) : null, publishedTarget: pub ? { v: round(pub.v, 2), label: pub.label } : null,
      governing: g ? { v: round(g.v, 2), kind: g.kind, label: g.label, band: g.band || null } : null, why: why, scheduleTarget: sched
    };
  }
});

tool({
  name: 'time_to_target',
  title: 'When will the pool reach the target at current flows?',
  description: 'At the current (or given) inflow and outflow, how long until the pool reaches the governing target, the rule curve, the schedule target or an elevation. Uses the CWMS elevation–storage table; a moving rule curve is followed day by day (the calculator\'s what-if method). Flows are held constant.',
  input: {
    project: { type: 'string', description: 'Project code or name.' },
    target: { type: 'string', optional: true, description: 'governing (default), rule, schedule, or an elevation in ft such as 1450.' },
    inflow_cfs: { type: 'number', optional: true, description: 'Inflow to assume (default: latest reported).' },
    outflow_cfs: { type: 'number', optional: true, description: 'Outflow to assume (default: latest reported).' },
    horizon_days: { type: 'number', optional: true, description: 'How far ahead to look (default 60, max 366).' }
  },
  units: { elevations: 'ft', flows: 'cfs', storage: 'ac-ft', hours: 'h' },
  async run(a, ctx) {
    const p = X.project(a.project, a._basin), now = ctx.now(), d = await ctx.dam(p.code, a._basin);
    if (d.missing || d.pool == null) throw new Error('No current pool for ' + p.code + '.');
    const I = a.inflow_cfs != null ? +a.inflow_cfs : d.inflow, O = a.outflow_cfs != null ? +a.outflow_cfs : d.outflow;
    if (I == null || O == null) throw new Error('Inflow or outflow unavailable; pass inflow_cfs / outflow_cfs.');
    const days = Math.min(366, Math.max(1, +a.horizon_days || 60)), t1 = now + days * DAY;
    const { rt, id } = await ctx.rating(p.code);
    const tg = await targetSpec(ctx, p.code, a.target, d, now, t1);
    const E0 = d.pool, S0 = rt.stor(E0), Enow = tg.at(now), net = I - O;
    let fixed = null;
    if (Enow != null) {
      const dS = rt.stor(Enow) - S0;
      if (Math.abs(dS) < 1) fixed = { hours: 0, note: 'Pool is at the target now.' };
      else if (net === 0 || Math.sign(dS) !== Math.sign(net)) fixed = { hours: null, note: 'At these flows the pool moves ' + (net === 0 ? 'nowhere' : 'away from') + ' today\'s target (' + num(Enow, 1) + ' ft is ' + (dS > 0 ? 'above' : 'below') + ' the pool).' };
      else { const h = dS / (net * D.AF_PER_CFS_HR); fixed = { hours: round(h, 1), at: iso(now + h * HOUR), atPT: fmtPT(now + h * HOUR), storageChange: round(dS) }; }
    }
    const w = D.whatIf({ rating: rt, S0: S0, t0: now, t1: t1, outflows: [O], inflows: [I], targetAt: tg.at, dtHr: 1 });
    const sc = w.scenarios[0];
    const cross = sc.cross ? { at: iso(sc.cross.t), atPT: fmtPT(sc.cross.t), hours: round((sc.cross.t - now) / HOUR, 1), elevation: round(sc.cross.E, 2), poolEnds: sc.cross.dir + ' the target' } : null;
    const out = sc.outOfTable && (!sc.cross || sc.outOfTable < sc.cross.t) ? { at: iso(sc.outOfTable), atPT: fmtPT(sc.outOfTable), note: 'Pool leaves the elevation–storage table (empty or above the top of the table) at these flows.' } : null;
    // After a storm (inflow > 2 × the typical inflow for the date) held flows overstate the coming fill: the inflow is
    // also projected receding toward the typical value (time constant RECEDE_K h; backtest 2015–2026 post-storm days,
    // scripts/massbal-backtest.js: 7-day pool error LOP 8.7 → 7.7 ft, CGR 15.5 → 13.0, DET 14.4 → 11.7). Not where the
    // inflow is another dam's release (DEX, BCL, FOS), nor with a given inflow.
    let receding = null;
    const base = d.netTypical, RECEDE_K = 168;
    if (a.inflow_cfs == null && base != null && base > 0 && I > 2 * base && ['DEX', 'BCL', 'FOS'].indexOf(p.code) < 0) {
      let S = S0, hit = null;
      for (let h = 1; h <= days * 24 && !hit; h++) {
        const ih = base + (I - base) * Math.exp(-h / RECEDE_K), Eh = tg.at(now + h * HOUR);
        S += (ih - O) * D.AF_PER_CFS_HR;
        let Ep; try { Ep = rt.elev(Math.max(rt.storMin, Math.min(rt.storMax, S))); } catch (e) { break; }
        if (Eh != null && Math.sign(Ep - Eh) !== Math.sign(E0 - (Enow != null ? Enow : Eh))) hit = { at: iso(now + h * HOUR), atPT: fmtPT(now + h * HOUR), hours: h, elevation: round(Ep, 2) };
      }
      receding = { towardCfs: round(base), timeConstantH: RECEDE_K, crossing: hit, note: 'inflow receding from ' + num(I) + ' toward the typical ' + num(base) + ' cfs (time constant ' + RECEDE_K / 24 + ' days), outflow held' };
    }
    let summary = p.name + ': pool ' + num(E0, 2) + ' ft (' + d.poolTime.pt + '), inflow ' + num(I) + ' − outflow ' + num(O) + ' = net ' + signed(net) + ' cfs. ';
    if (cross) summary += 'Reaches the ' + tg.label + ' (' + num(cross.elevation, 1) + ' ft) in ' + num(cross.hours, 1) + ' h, about ' + cross.atPT + '.';
    else if (fixed && fixed.hours === 0) summary += fixed.note;
    else summary += 'Does not reach the ' + tg.label + ' within ' + days + ' days at these flows' + (fixed && fixed.note ? ' — ' + fixed.note : '') + '.';
    if (out) summary += ' ' + out.note;
    if (receding) summary += ' After the storm the inflow is falling: with it ' + receding.note.replace(/^inflow/, 'receding') + ', ' + (receding.crossing ? 'it reaches the ' + tg.label + ' about ' + receding.crossing.atPT + ' (' + num(receding.crossing.hours / 24, 1) + ' days)' : 'it does not reach the ' + tg.label + ' within ' + days + ' days') + ' — likelier than the held-flow answer.';
    if (tg.kind !== 'elevation' && tg.kind !== 'schedule' && fixed && fixed.hours != null && cross && Math.abs(fixed.hours - cross.hours) > 6) summary += ' (Against today\'s value held fixed: ' + num(fixed.hours, 1) + ' h; the target moves.)';
    return {
      summary: summary, project: p.code, pool: { ft: E0, time: d.poolTime, storage: round(S0) }, inflowCfs: I, outflowCfs: O, netCfs: net,
      flowsFrom: { inflow: a.inflow_cfs != null ? 'given' : 'latest reported (' + (d.inflowTime.pt || 'n/a') + ')', outflow: a.outflow_cfs != null ? 'given' : 'latest reported (' + (d.outflowTime.pt || 'n/a') + ')' },
      target: { kind: tg.kind, label: tg.label, nowFt: Enow != null ? round(Enow, 2) : null, detail: tg.describe(now) },
      crossing: cross, fixedTargetEstimate: fixed, leavesTable: out, horizonDays: days, rating: id, receding: receding,
      method: 'Constant flows; storage from the CWMS elevation–storage table; target followed hour by hour (js/drawdown.js whatIf).'
    };
  }
});

tool({
  name: 'required_outflow',
  title: 'What outflow reaches a target by a deadline?',
  description: 'The constant outflow (and net flow) that brings the pool to the governing target, rule curve, schedule target or a given elevation by a deadline, at the current or forecast inflow. Same arithmetic as the site\'s Storage / Drawdown calculator (volume ÷ time with the CWMS elevation–storage table). Ramp-rate limits are not applied.',
  input: {
    project: { type: 'string', description: 'Project code or name.' },
    target: { type: 'string', optional: true, description: 'governing (default), rule, schedule, or an elevation in ft.' },
    by: { type: 'string', optional: true, description: 'Deadline: ISO date-time, YYYY-MM-DD (end of that day, Pacific), today or tomorrow.' },
    hours: { type: 'number', optional: true, description: 'Deadline as hours from now (instead of by).' },
    inflow_cfs: { type: 'number', optional: true, description: 'Inflow to assume (overrides inflow_source).' },
    inflow_source: { type: 'string', optional: true, enum: ['current', 'nwrfc'], description: 'current (default): latest reported inflow; nwrfc: mean NWRFC forecast inflow over the window.' }
  },
  units: { elevations: 'ft', flows: 'cfs', volume: 'ac-ft (+ = net release)', hours: 'h' },
  async run(a, ctx) {
    const p = X.project(a.project, a._basin), now = ctx.now(), d = await ctx.dam(p.code, a._basin);
    if (d.missing || d.pool == null) throw new Error('No current pool for ' + p.code + '.');
    const dl = X.parseWhen(a.by, a.hours, now);
    if (dl.t <= now + 0.25 * HOUR) throw new Error('The deadline must be at least 15 minutes from now.');
    const Hh = (dl.t - now) / HOUR;
    const { rt, id } = await ctx.rating(p.code);
    const tg = await targetSpec(ctx, p.code, a.target, d, now, dl.t);
    const Et = tg.at(dl.t);
    if (Et == null) throw new Error('No ' + tg.label + ' value at the deadline.');
    let I, Isrc;
    if (a.inflow_cfs != null) { I = +a.inflow_cfs; Isrc = 'given'; }
    else if (a.inflow_source === 'nwrfc') {
      const f = await nwrfcMean(ctx, p.code, now, dl.t);
      if (!f) throw new Error('No NWRFC inflow forecast covers ' + p.code + ' now; use inflow_source current or inflow_cfs.');
      I = f.mean; Isrc = 'NWRFC forecast mean (issued ' + fmtPT(ms(f.issued)) + ')' + (f.partial ? ', forecast ends ' + fmtPT(f.coversTo) + ' — mean of the covered part' : '');
    } else { I = d.inflow; Isrc = 'latest reported (' + d.inflowTime.pt + ')'; }
    if (I == null) throw new Error('Inflow unavailable; pass inflow_cfs.');
    const conv = D.convert({ volume: rt.stor(d.pool) - rt.stor(Et), hours: Hh, startElev: d.pool, rating: rt });
    const Oreq = I + conv.netFlow;
    const s = await ctx.schedule();
    const sp = s && s.data && s.data.schedule && (s.data.schedule.projects || []).find((x) => x.code === p.code);
    const minimum = sp && sp.minimum != null ? sp.minimum : p.minRelease ? p.minRelease.cfs : null;
    const warnings = [];
    let reachAtZero = null;
    if (Oreq < 0) {
      try { reachAtZero = rt.elev(rt.stor(d.pool) + I * Hh * D.AF_PER_CFS_HR); } catch (e) { reachAtZero = null; }
      warnings.push('Not reachable by the deadline: even with zero outflow the pool only reaches ' + (reachAtZero != null ? num(reachAtZero, 1) + ' ft, ' + num(Et - reachAtZero, 1) + ' ft short' : 'the top of the table') + '.');
    } else if (minimum != null && Oreq < minimum) warnings.push('Below the ' + num(minimum) + ' cfs minimum outflow (' + (sp ? sp.floorSrc || 'BiOp / WFOP' : p.minRelease ? 'approximate: ' + p.minRelease.src : '') + ').');
    if (Oreq >= 0 && d.outflow != null && Math.abs(Oreq - d.outflow) > 1000) warnings.push('A ' + signed(Oreq - d.outflow) + ' cfs change from the current ' + num(d.outflow) + ' cfs; ramp-rate limits would slow it (see the Tools › Calculator planner).');
    return {
      summary: Oreq < 0 ? p.name + ': ' + num(Et, 1) + ' ft' + (tg.kind === 'elevation' ? '' : ' (' + tg.label + ')') + ' by ' + dl.label + ' from ' + num(d.pool, 2) + ' ft at ' + num(I) + ' cfs inflow: ' + warnings.join(' ') :
        p.name + ': to reach ' + num(Et, 1) + ' ft' + (tg.kind === 'elevation' ? '' : ' (' + tg.label + ')') + ' by ' + dl.label + (a.hours != null ? '' : ' (' + num(Hh, 1) + ' h)') + ' from ' + num(d.pool, 2) + ' ft, hold outflow ≈ ' + num(Math.max(0, Oreq), -1) + ' cfs at ' + num(I) + ' cfs inflow (net ' + signed(conv.netFlow, -1) + ' cfs; ' + (Oreq - (d.outflow || 0) >= 0 ? 'up ' : 'down ') + num(Math.abs(Oreq - (d.outflow || 0)), -1) + ' from ' + num(d.outflow) + ' cfs now).' + (warnings.length ? ' ' + warnings.join(' ') : ''),
      project: p.code, from: { ft: d.pool, time: d.poolTime }, target: { ft: round(Et, 2), kind: tg.kind, label: tg.label, detail: tg.describe(dl.t) },
      deadline: { t: iso(dl.t), pt: fmtPT(dl.t), hours: round(Hh, 2), read: dl.label },
      inflowCfs: round(I), inflowFrom: Isrc, requiredOutflowCfs: round(Oreq), requiredNetReleaseCfs: round(conv.netFlow), volumeAcFt: round(conv.volume),
      currentOutflowCfs: d.outflow, minimumOutflowCfs: minimum, reachableAtZeroOutflowFt: reachAtZero != null ? round(reachAtZero, 2) : null, steps: conv.steps, warnings: warnings, rating: id,
      method: 'Calculator 1 (js/drawdown.js convert): net release = Δstorage × 43,560 ÷ (hours × 3,600); outflow = inflow + net release. Constant flows; no ramp limits.'
    };
  }
});

tool({
  name: 'get_rain_outlook',
  title: 'Basin rain outlook: next 24 h, 72 h, 7 days',
  description: 'Forecast basin-average rain (in) above each dam: median of six weather models with their spread, and the pooled ensemble (ECMWF, GEFS, ICON, GEM) 10th–90th percentiles and chance of ≥ 1 in. Area: a project code / name or a basin (Middle Fork, Coast Fork, McKenzie, Long Tom, North Santiam, South Santiam). Omit for all basins.',
  input: { area: { type: 'string', optional: true, description: 'Project or basin name; omit for all.' } },
  units: { rain: 'in (basin average)', freezingLevel: 'ft' },
  async run(a, ctx) {
    if (a._basin !== 'willamette') {
      const g = await ctx.glance(a._basin), rain = g.data.rain || {}, cfg = X.basinCfg(a._basin);
      let names = Object.keys(rain);
      if (!names.length) throw new Error('No rain outlook in the latest ' + cfg.name + ' snapshot (' + fmtPT(ms(g.data.generated)) + '): the weather fetch missed this update. Try again after the next one (~15 min).');
      if (a.area && !a.basin) { const pr = X.project(a.area, a._basin), r = cfg.rain && cfg.rain[pr.code]; if (r) names = names.filter((n) => n === r.name); }
      const rows = names.map((n) => ({ basin: n, models: { next24: rain[n].next24, next72: rain[n].next72 } }));
      return { summary: cfg.name + ' basin rain forecast (snapshot ' + fmtPT(ms(g.data.generated)) + '; model median, no spread or 7-day total for this basin yet):\n' + rows.map((r) => r.basin + ': next 24 h ' + num(r.models.next24, 2) + ' in, 72 h ' + num(r.models.next72, 2) + ' in').join('\n'), generated: g.data.generated, basins: rows };
    }
    const m = await ctx.source.get('data/weather/models.json'); ctx.note(m, 'Open-Meteo weather models (data/weather/models.json; CC BY 4.0)');
    const e = await ctx.source.tryGet('data/weather/ensemble.json'); if (e) ctx.note(e, 'Open-Meteo ensembles (data/weather/ensemble.json; CC BY 4.0)');
    let codes;
    if (!a.area) codes = Object.keys(BASIN_GROUPS).map((k) => BASIN_GROUPS[k][0]).concat(['GPR']).filter((c, i, arr) => arr.indexOf(c) === i);
    else {
      const s = String(a.area).toLowerCase().trim(), g = BASIN_ALIASES[s] || Object.keys(BASIN_GROUPS).find((k) => k.toLowerCase() === s);
      codes = g ? BASIN_GROUPS[g] : [X.project(a.area).code];
    }
    const rows = codes.map((c) => {
      const mb = m.data.basins[c], eb = e && e.data.basins[c], p = H.projects.find((x) => x.code === c);
      if (!mb) return { code: c, error: 'no forecast' };
      return {
        code: c, basin: 'above ' + p.name, models: { next24: mb.t24, next72: mb.t72, next7d: mb.t168, agree24: mb.agree24 && mb.agree24.label, agree72: mb.agree72 && mb.agree72.label, range72: mb.agree72 ? [mb.agree72.min, mb.agree72.max] : null, byModel: mb.models },
        ensemble: eb ? { members: eb.members, next24: eb.t24, next72: eb.t72, next7d: eb.t168 } : null
      };
    });
    const line = (r) => r.error ? r.code + ': ' + r.error : r.basin + ' (' + r.code + '): next 24 h ' + num(r.models.next24, 2) + ' in, 72 h ' + num(r.models.next72, 2) + ' in (models ' + (r.models.agree72 || '?') + (r.models.range72 ? ', ' + r.models.range72.join('–') + ' in' : '') + '), 7 d ' + num(r.models.next7d, 2) + ' in' +
      (r.ensemble && r.ensemble.next72 ? '; ensemble 72 h ' + r.ensemble.next72.p10 + '–' + r.ensemble.next72.p90 + ' in (p10–p90), ' + Math.round((r.ensemble.next72.pOver1in || 0) * 100) + '% chance ≥ 1 in' : '');
    return { summary: 'Rain forecast from ' + fmtPT(ms(m.data.t0)) + ' (generated ' + fmtPT(ms(m.data.generated)) + '):\n' + rows.map(line).join('\n'), generated: m.data.generated, from: iso(m.data.t0), modelRuns: m.data.runs, basins: rows };
  }
});

tool({
  name: 'get_alerts',
  title: 'Active alerts',
  description: 'The site\'s current alert count and latest alerts (release changes, inflow surges, gage problems, heavy rain, NWS events, outages), plus active NWS river warnings.',
  input: {},
  units: {},
  async run(a, ctx) {
    const g = await ctx.glance(a._basin), now = ctx.now(), al = g.data.alerts || {};
    const latest = (al.latest || []).map((x) => ({ title: x.title, at: x.at, pt: fmtPT(ms(x.at)), ageHours: X.ageH(x.at, now) }));
    return { summary: (al.active || 0) + ' active alert(s). Latest: ' + (latest.map((x) => x.title + ' (' + x.pt + ')').join('; ') || 'none') + '. NWS: ' + ((g.data.nws || []).length ? g.data.nws.map((x) => x.title || x.event || JSON.stringify(x)).join('; ') : 'no active river warnings') + '.', active: al.active || 0, latest: latest, nws: g.data.nws || [], snapshot: g.data.generated, page: X.SITE + '#/alerts' };
  }
});

tool({
  name: 'get_river_conditions',
  title: 'River gauges: flow, stage, NWS level and forecast peak',
  description: 'Flow (cfs), stage (ft) and NWS flood level at the river gauges below the dams (Jasper, Goshen, Vida, Harrisburg, Albany, Salem, Jefferson, Mehama, …), with the latest NWS forecast peak and its time where NWS forecasts the point. Omit gauge for all.',
  input: { gauge: { type: 'string', optional: true, description: 'USGS site number or name, e.g. 14191000 or Salem.' } },
  units: { flow: 'cfs', stage: 'ft', thresholds: 'ft / cfs (NWS action, minor, moderate, major)' },
  async run(a, ctx) {
    const g = await ctx.glance(a._basin), now = ctx.now();
    const cpf = X.basinFile(a._basin, 'forecast/controlpoints.json'), cp = await ctx.source.tryGet(cpf); if (cp) ctx.note(cp, 'NWS NWPS control-point forecasts (' + cpf + ')');
    let list = g.data.gauges || [];
    if (a.gauge) { const s = String(a.gauge).toLowerCase(); list = list.filter((x) => x.id === a.gauge || String(x.name).toLowerCase().indexOf(s) >= 0); if (!list.length) throw new Error('No gauge matches "' + a.gauge + '". Gauges: ' + (g.data.gauges || []).map((x) => x.id + ' ' + x.name).join(', ')); }
    const rows = list.map((x) => {
      const f = cp && cp.data.points && cp.data.points[x.id];
      let fc = null;
      if (f && f.t && f.t.length) {
        const vals = f.stage && f.stage.some((v) => v != null) ? f.stage : f.flow;
        let k = -1;
        for (let i = 0; i < f.t.length; i++) if (f.t[i] >= now - HOUR && vals[i] != null && (k < 0 || vals[i] > vals[k])) k = i;
        let first = -1; for (let i = 0; i < f.t.length; i++) if (f.t[i] >= now - HOUR && vals[i] != null) { first = i; break; }
        if (k >= 0) fc = { falling: k === first, issued: f.issued != null ? iso(ms(f.issued)) : null, issuedPT: fmtPT(ms(f.issued)), peakStageFt: f.stage ? f.stage[k] : null, peakFlowCfs: f.flow ? f.flow[k] : null, peakAt: iso(f.t[k]), peakPT: fmtPT(f.t[k]), thresholds: f.thresholds || null, lid: f.lid };
      }
      return { id: x.id, name: x.name, flowCfs: x.cfs, stageFt: x.stageFt, nwsLevel: x.level, time: stamp(x.t, now, 3), forecast: fc };
    });
    const line = (r) => r.name + ': ' + num(r.flowCfs) + ' cfs' + (r.stageFt != null ? ', ' + num(r.stageFt, 2) + ' ft' : '') + ' (' + (r.nwsLevel || 'none') + ', ' + r.time.pt + ')' +
      (r.forecast ? '; NWS forecast peak ' + (r.forecast.peakStageFt != null ? num(r.forecast.peakStageFt, 1) + ' ft / ' : '') + num(r.forecast.peakFlowCfs) + ' cfs ' + (r.forecast.falling ? '(now; falling after) ' : '') + r.forecast.peakPT + (r.forecast.thresholds && r.forecast.thresholds.action ? ' (action ' + num(r.forecast.thresholds.action.stage, 1) + ' ft)' : '') : '');
    return { summary: rows.map(line).join('\n'), gauges: rows, snapshot: g.data.generated };
  }
});

tool({
  name: 'travel_time',
  basins: ['willamette'],
  title: 'Travel time of a release change to downstream gauges',
  description: 'When a release change at a dam arrives at each downstream gauge (hours until half of the change has arrived, and 90 %), and how much of it arrives (cfs, ft of stage where rated), from the site\'s fitted routing model (lag + linear reservoirs). Optionally a single gauge.',
  input: {
    project: { type: 'string', description: 'Dam code or name (releases from LOP / HCR route through Dexter, DET through Big Cliff, GPR through Foster).' },
    gauge: { type: 'string', optional: true, description: 'USGS site number or name to report only that gauge, e.g. Salem.' },
    change_cfs: { type: 'number', optional: true, description: 'Release change (default +1000 cfs).' },
    ramp_hours: { type: 'number', optional: true, description: 'Hours over which the change is ramped (default 0 = step).' }
  },
  units: { time: 'h after the change starts', flow: 'cfs', stage: 'ft' },
  async run(a, ctx) {
    const p = X.project(a.project, a._basin), now = ctx.now(), RT = X.ROUTING, rp = await ctx.routing();
    const dq = a.change_cfs != null ? +a.change_cfs : 1000, ramp = +a.ramp_hours || 0;
    const res = RT.delta(p.code, dq, now, ramp, { hours: 168, params: rp.params, ratings: rp.ratings });
    if (!res) throw new Error('No routing for ' + p.code + '.');
    let sites = Object.keys(res);
    if (a.gauge) { const s = String(a.gauge).toLowerCase(); sites = sites.filter((k) => k === a.gauge || String(res[k].name).toLowerCase().indexOf(s) >= 0); if (!sites.length) throw new Error('Gauge "' + a.gauge + '" is not downstream of ' + p.name + '. Downstream: ' + Object.keys(res).map((k) => res[k].name).join(', ')); }
    const t0 = Math.floor(now / HOUR) * HOUR;
    const rows = sites.map((k) => {
      const r = res[k], fin = r.dq[r.dq.length - 1];
      let h90 = null; for (let i = 0; i < r.dq.length && h90 == null; i++) if (fin && Math.abs(r.dq[i]) >= 0.9 * Math.abs(fin)) h90 = i + 1;
      return { site: k, name: r.name, halfArrivesH: r.lagH, ninetyPctH: h90, halfArrivesPT: r.lagH != null ? fmtPT(t0 + r.lagH * HOUR) : null, arrivingCfs: fin, stageChangeFt: r.dstage[r.dstage.length - 1] };
    }).sort((x, y) => (x.halfArrivesH || 1e9) - (y.halfArrivesH || 1e9));
    return {
      summary: signed(dq) + ' cfs at ' + p.name + (ramp ? ' (ramped over ' + ramp + ' h)' : '') + ' starting now: ' + rows.map((r) => r.name + ' half in ' + num(r.halfArrivesH) + ' h (~' + r.halfArrivesPT + '), 90% in ' + num(r.ninetyPctH) + ' h, ' + signed(r.arrivingCfs) + ' cfs' + (r.stageChangeFt != null ? ' / ' + signed(r.stageChangeFt, 2) + ' ft' : '')).join('; ') + '.',
      project: p.code, changeCfs: dq, rampHours: ramp, start: iso(t0), gauges: rows,
      method: 'js/routing.js delta(): fitted lag + n linear reservoirs per reach (data/routing/params.json); tributary inflow unchanged.'
    };
  }
});

tool({
  name: 'get_schedule',
  basins: ['willamette'],
  title: 'Today\'s suggested release schedule (planning aid)',
  description: 'The site\'s issued release schedule in force today: 24-h release, the target it aims for and why, the minimum flow, the pool expected at the end, and reasons. A SIMULATION / planning aid, not USACE\'s operating schedule.',
  input: { project: { type: 'string', optional: true, description: 'Project code or name; omit for all.' } },
  units: { release: 'cfs (24-h mean)', elevations: 'ft' },
  async run(a, ctx) {
    const s = await ctx.schedule();
    if (!s) throw new Error('No issued schedule found.');
    const sch = s.data.schedule || {};
    let ps = sch.projects || [];
    if (a.project) { const c = X.project(a.project, a._basin).code; ps = ps.filter((x) => x.code === c); }
    const rows = ps.map((x) => ({ code: x.code, name: x.name, release24Cfs: x.release24, target: x.target, targetWhy: x.targetWhy, targetAssumed: !!x.targetAssumed, minimumCfs: x.minimum, minimumSource: x.floorSrc, poolNow: x.pool, poolEndFt: x.Efinal, reached: x.reached, status: x.status, inflowMeanCfs: x.inflowMean != null ? round(x.inflowMean) : null, inflowSource: x.inflowSrc, reasons: (x.reasons || []).slice(0, 4) }));
    return {
      summary: 'Schedule for ' + s.data.date + ' (issued ' + fmtPT(ms(s.data.issuedAt)) + '; planning aid, not USACE\'s schedule):\n' + rows.map((r) => r.name + ': release ' + num(r.release24Cfs, -1) + ' cfs, target ' + num(r.target, 1) + ' ft (' + r.targetWhy + (r.targetAssumed ? ', assumed' : '') + '), minimum ' + num(r.minimumCfs) + ' cfs, pool ' + num(r.poolNow, 1) + ' → ' + num(r.poolEndFt, 1) + ' ft').join('\n'),
      date: s.data.date, issuedAt: s.data.issuedAt, check: s.data.check ? { at: s.data.check.at || null } : null, projects: rows, page: X.SITE + '#/schedule'
    };
  }
});

tool({
  name: 'get_inflow_forecast',
  basins: ['willamette'],
  title: 'NWRFC inflow forecast for a reservoir',
  description: 'The NWS Northwest River Forecast Center inflow forecast for a reservoir: issue time, mean inflow over the next 24 / 72 h, peak and when, and the last observed values.',
  input: { project: { type: 'string', description: 'Project code or name (11 reservoirs have NWRFC forecasts; not Dexter or Big Cliff).' } },
  units: { inflow: 'cfs' },
  async run(a, ctx) {
    const p = X.project(a.project, a._basin), now = ctx.now();
    const v = await ctx.source.get('data/inflow-fcst.json'); ctx.note(v, 'NWRFC reservoir inflow forecast (data/inflow-fcst.json)');
    const f = v.data.projects && v.data.projects[p.code];
    if (!f || !f.fcst || !f.fcst.length) throw new Error('No NWRFC inflow forecast for ' + p.name + '.');
    const m24 = await nwrfcMean(ctx, p.code, now, now + 24 * HOUR), m72 = await nwrfcMean(ctx, p.code, now, now + 72 * HOUR);
    let k = 0; f.fcst.forEach((x, i) => { if (x[1] > f.fcst[k][1]) k = i; });
    return {
      summary: p.name + ' NWRFC inflow forecast (issued ' + fmtPT(ms(f.issued)) + '): next 24 h ≈ ' + num(m24 && m24.mean, -1) + ' cfs, 72 h ≈ ' + num(m72 && m72.mean, -1) + ' cfs; peak ' + num(f.fcst[k][1], -1) + ' cfs ' + fmtPT(f.fcst[k][0]) + '; runs to ' + fmtPT(f.fcst[f.fcst.length - 1][0]) + '.',
      project: p.code, lid: f.lid, issued: f.issued, mean24Cfs: m24 ? round(m24.mean) : null, mean72Cfs: m72 ? round(m72.mean) : null,
      peak: { cfs: round(f.fcst[k][1]), at: iso(f.fcst[k][0]), pt: fmtPT(f.fcst[k][0]) }, observed: (f.obs || []).map((x) => ({ t: iso(x[0]), cfs: x[1] })), forecast: f.fcst.map((x) => ({ t: iso(x[0]), cfs: round(x[1]) })), fetched: v.data.fetchedAt
    };
  }
});

tool({
  name: 'get_tdg',
  basins: ['willamette'],
  title: 'Total dissolved gas below Dexter and Cougar (live)',
  description: 'Latest total dissolved gas (% saturation) in the tailwater below Dexter and Cougar, the only Willamette projects with public TDG series, read live from USACE CWMS, with the 24-h maximum. 110 % is the Oregon / EPA reference line, not a compliance finding.',
  input: {},
  units: { tdg: '% saturation' },
  async run(a, ctx) {
    const TDG = require('../js/tdg.js');
    const now = ctx.now(), all = await TDG.loadAll(now);
    const rows = Object.keys(all).map((code) => {
      const e = all[code], s = e.series;
      if (!s || !s.t.length) return { code: code, error: e.error || 'no data' };
      const last = s.t.length - 1, from = s.t[last] - DAY;
      let max = -Infinity; s.t.forEach((t, i) => { if (t >= from && s.v[i] > max) max = s.v[i]; });
      return { code: code, label: s.label, latest: s.v[last], time: stamp(s.t[last], now, 3), max24h: max, seriesId: s.name };
    });
    ctx.note({ from: 'live', url: 'https://cwms-data.usace.army.mil/cwms-data/timeseries' }, 'USACE CWMS TDG series (live)');
    return { summary: rows.map((r) => r.error ? r.code + ': ' + r.error + ' (live CWMS fetch; it may be blocked from this machine)' : r.label + ': ' + num(r.latest, 1) + '% at ' + r.time.pt + ', 24-h max ' + num(r.max24h, 1) + '% (110% reference)').join('\n'), projects: rows, reference: TDG.REF_LABEL };
  }
});

tool({
  name: 'get_morning_brief',
  basins: ['willamette'],
  title: 'The morning brief',
  description: 'The site\'s morning brief for the Willamette reservoirs and rivers, written once a day at about 6 AM Pacific: overnight release changes, pools, rain, crests at or above action, mainstem flows (Salem, Albany) and alerts. Latest by default; pass day (YYYY-MM-DD, last 30 days) for an earlier one.',
  input: { day: { type: 'string', optional: true, description: 'YYYY-MM-DD (Pacific) for an earlier brief; omit for the latest.' } },
  units: {},
  async run(a, ctx) {
    const now = ctx.now();
    if (a.day != null && !/^\d{4}-\d{2}-\d{2}$/.test(String(a.day))) throw new Error('day must be YYYY-MM-DD.');
    const file = a.day ? 'data/brief/archive/' + a.day + '.json' : 'data/brief/latest.json';
    const v = await ctx.source.tryGet(file);
    const b = v && v.data;
    if (!b || typeof b.text !== 'string' || !b.text.trim()) {
      throw new Error(a.day ? 'No morning brief for ' + a.day + ' (the archive keeps the last 30 days).' : 'No morning brief has been published yet. Try get_reservoir_status, get_alerts or get_rain_outlook instead.');
    }
    ctx.note(v, 'Willamette Hydro morning brief (' + file + ')');
    const at = ms(b.generatedAt), age = X.ageH(b.generatedAt, now), stale = !a.day && age != null && age > 26;
    // items: [{ section: releases|pools|rain|crests|mainstem|alerts, head, lines[] }] (flatten to text exactly)
    const items = (Array.isArray(b.items) ? b.items : []).slice(0, 30).filter((x) => x && typeof x === 'object').map((x) => ({
      section: x.section || null, head: String(x.head || '').slice(0, 200), lines: (Array.isArray(x.lines) ? x.lines : []).slice(0, 30).map((l) => String(l).slice(0, 300))
    }));
    const text = b.text.length > 3000 ? b.text.slice(0, 2999) + '…' : b.text;
    return {
      summary: (b.title || 'Morning brief' + (b.day ? ' for ' + b.day : '')) + ' (written ' + (fmtPT(at) || 'time unknown') + (age != null ? ', ' + age + ' h ago' : '') + (stale ? '; more than a day old: today\'s brief has not been written yet' : '') + '):\n' + text,
      title: b.title || null, generatedAt: b.generatedAt || null, day: b.day || null, ageHours: age, stale: stale, text: text, items: items,
      link: typeof b.link === 'string' && b.link.indexOf(X.SITE) === 0 ? b.link : null
    };
  }
});

// ---- Runner (shared by server.js, the tests and a future Worker) ---------------------------

async function call(name, args, ctx) {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) throw new Error('Unknown tool ' + name);
  args = Object.assign({}, args || {});
  Object.keys(t.input).forEach((k) => { if (!t.input[k].optional && (args[k] == null || args[k] === '')) throw new Error('Missing ' + k + '.'); });
  args._basin = X.resolveBasin(args);
  if (t.basins && t.basins.indexOf(args._basin) < 0) throw new Error(name + ' is not available for the ' + X.basinCfg(args._basin).name + ' basin (' + (WHY_NOT[name] || 'Willamette only') + ').');
  ctx.sources();   // reset
  const r = await t.run(args, ctx);
  return Object.assign({ tool: name, basin: args._basin }, r, { units: t.units, asOf: new Date(ctx.now()).toISOString(), sources: ctx.sources(), provisional: X.PROVISIONAL, site: X.SITE });
}

// MCP text content: the summary first, then the full JSON.
function asText(r) { return r.summary + '\n\n' + X.PROVISIONAL + '\n\n```json\n' + JSON.stringify(r, null, 1) + '\n```'; }

module.exports = { TOOLS, call, asText, createContext: X.createContext, BASIN_GROUPS };

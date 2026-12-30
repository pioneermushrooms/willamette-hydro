'use strict';
/*
 * MCP tool tests against this checkout's data (no network, no npm packages): every tool returns a sane answer
 * with units, data times, sources and the provisional note, and the drawdown answers agree with js/drawdown.js.
 *   node mcp/test.js            standalone
 *   node check.js               runs these too (OFFLINE_ASYNC)
 * The clock is pinned to the snapshot's own time (data/glance.json "generated"), so staleness is deterministic.
 */
const path = require('path');
const fs = require('fs');
const T = require('./tools.js');
const X = require('./lib/hydro.js');
const { createSource } = require('./lib/source.js');

async function run(check) {
  // live snapshot, or the pinned healthy one while USACE is down (test/glance-fixture.js): same assertions either way
  const GF = require('../test/glance-fixture.js'), glance = GF.glance('data/glance.json');
  const now = Date.parse(glance.generated);
  const ctx = T.createContext(createSource({ mode: 'local', readLocal: GF.readLocal }), { now: now });
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const call = async (name, args) => { try { return await T.call(name, args, ctx); } catch (e) { return { error: e.message }; } };
  const envelope = (r) => r && !r.error && typeof r.summary === 'string' && r.summary.length > 10 && /not official/.test(r.provisional) && r.units && Array.isArray(r.sources) && r.asOf === new Date(now).toISOString();

  check(T.TOOLS.length === 13 && T.TOOLS.every((t) => /^[a-z_]+$/.test(t.name) && t.description.length > 40 && t.input && typeof t.run === 'function'),
    'mcp: 13 tools, each with a name, description, input spec and run()');
  check(T.TOOLS.every((t) => Object.keys(t.input).every((k) => ['string', 'number', 'boolean'].indexOf(t.input[k].type) >= 0 && t.input[k].description)),
    'mcp: every input has a type and a description (server.js turns them into zod schemas)');

  const lp = await call('list_projects', { basin: 'willamette' });
  check(envelope(lp) && lp.projects.length === 13 && lp.projects.filter((p) => !p.storage).map((p) => p.code).sort().join() === 'BCL,DEX' && lp.projects.find((p) => p.code === 'DEX').fedBy === 'LOP',
    'mcp list_projects: 13 projects, Dexter and Big Cliff re-regulating, DEX fed by LOP');

  const st = await call('get_reservoir_status', { project: 'Detroit' }), d = st.dams && st.dams[0];
  check(envelope(st) && d.code === 'DET' && isNum(d.pool) && d.pool > 1100 && d.pool < 1600 && isNum(d.net) && d.net === d.inflow - d.outflow && d.poolTime.t && typeof d.poolTime.stale === 'boolean' && d.target && isNum(d.target.v) && isNum(d.vsTarget) && Math.abs(d.vsTarget - (d.pool - d.target.v)) < 0.02,
    'mcp get_reservoir_status: Detroit pool, net = in − out, data time + staleness, governing target and pool vs it');
  check(/^Detroit \(DET\): pool [\d,.]+ ft at .+(PST|PDT)/.test(st.summary) && st.sources.some((s) => /glance/.test(s.what)) && st.sources.some((s) => /rating/.test(s.what)),
    'mcp get_reservoir_status: one-line summary in Pacific time; sources name the snapshot and the rating');
  const all = await call('get_reservoir_status', {});
  check(envelope(all) && all.dams.length === 13 && all.dams.filter((x) => !x.error).length >= 12, 'mcp get_reservoir_status: all 13 dams without a project');
  check((await call('get_reservoir_status', { project: 'Nowhere' })).error.indexOf('Unknown project') === 0 && X.project('detroit lake').code === 'DET' && X.project('Green Peter').code === 'GPR' && X.project('fos').code === 'FOS',
    'mcp: projects resolve by code or name (Detroit Lake, Green Peter, fos); unknown names list the choices');

  const gt = await call('get_governing_target', { project: 'DET' }), gx = await call('get_governing_target', { project: 'DEX' });
  check(envelope(gt) && isNum(gt.ruleCurve) && gt.governing && (gt.governing.kind === 'rule' || gt.governing.kind === 'published') &&
    (gt.publishedTarget && gt.publishedTarget.v < gt.ruleCurve ? gt.governing.v === gt.publishedTarget.v : gt.governing.v === gt.ruleCurve) && gt.why.length > 20,
    'mcp get_governing_target: the lower of rule curve and published target governs, with the reason');
  check(envelope(gx) && gx.governing.kind === 'power-pool' && gx.governing.band.join() === '690,695', 'mcp get_governing_target: Dexter judged against its 690–695 ft power-pool band');
  const gd = await call('get_governing_target', { project: 'FOS', date: '2027-05-15' });
  check(envelope(gd) && isNum(gd.ruleCurve) && gd.scheduleTarget === null, 'mcp get_governing_target: a future date (rule curve repeats yearly; no schedule target off today)');

  // time_to_target: an elevation target, checked against plain storage arithmetic.
  const sd = st.dams[0], rt = (await ctx.rating('DET')).rt;
  const tgtUp = Math.round(sd.pool) + 2, tt = await call('time_to_target', { project: 'DET', target: String(tgtUp), inflow_cfs: 3000, outflow_cfs: 1000 });
  const expectH = (rt.stor(tgtUp) - rt.stor(sd.pool)) / (2000 * X.D.AF_PER_CFS_HR);
  check(envelope(tt) && tt.crossing && Math.abs(tt.crossing.hours - expectH) < 1.01 && Math.abs(tt.fixedTargetEstimate.hours - expectH) < 0.06 && tt.netCfs === 2000,
    'mcp time_to_target: 2,000 cfs net fill to pool + 2 ft takes ΔS ÷ (net × 0.0826) hours (' + (tt.crossing ? tt.crossing.hours : '?') + ' vs ' + expectH.toFixed(1) + ')');
  const away = await call('time_to_target', { project: 'DET', target: String(tgtUp), inflow_cfs: 1000, outflow_cfs: 3000, horizon_days: 5 });
  check(envelope(away) && away.crossing === null && away.fixedTargetEstimate.hours === null && /away from/.test(away.summary), 'mcp time_to_target: flows moving the pool away from the target say so');
  const tg = await call('time_to_target', { project: 'LOP' });
  check(envelope(tg) && tg.target.kind === 'governing' && isNum(tg.target.nowFt), 'mcp time_to_target: defaults to the governing target and the reported flows');

  // After a storm (inflow > 2 × typical): also the answer with the inflow receding — later than the held-flow one.
  const ctxS = Object.assign({}, ctx, { dam: async (c, b) => Object.assign(await ctx.dam(c, b), { inflow: 9000, outflow: 1200, netTypical: 1500 }) });
  const lopNow = await ctx.dam('LOP'), ts = await T.call('time_to_target', { project: 'LOP', target: String(Math.round(lopNow.pool) + 10) }, ctxS).catch((e) => ({ error: e.message }));
  const tq = await T.call('time_to_target', { project: 'LOP', target: String(Math.round(lopNow.pool) + 10), inflow_cfs: 9000, outflow_cfs: 1200 }, ctxS).catch((e) => ({ error: e.message }));
  check(ts && ts.crossing && ts.receding && ts.receding.crossing && ts.receding.crossing.hours > ts.crossing.hours && ts.receding.towardCfs === 1500 && /After the storm the inflow is falling/.test(ts.summary) && tq && tq.receding === null,
    'mcp time_to_target: after a storm it also gives the answer with the inflow receding toward the typical value (later than held flows); not with a given inflow — got ' + (ts && ts.crossing ? ts.crossing.hours : ts && ts.error) + ' vs ' + (ts && ts.receding && ts.receding.crossing ? ts.receding.crossing.hours : '-'));

  // required_outflow: agrees with js/drawdown.js convert (Calculator 1).
  const ro = await call('required_outflow', { project: 'DET', target: String(Math.round(sd.pool) - 5), hours: 48, inflow_cfs: 2000 });
  const net = (rt.stor(sd.pool) - rt.stor(Math.round(sd.pool) - 5)) * 43560 / (48 * 3600);
  check(envelope(ro) && Math.abs(ro.requiredNetReleaseCfs - net) <= 1 && Math.abs(ro.requiredOutflowCfs - (2000 + net)) <= 1 && ro.steps.length >= 2 && ro.deadline.hours === 48,
    'mcp required_outflow: outflow = inflow + Δstorage × 43,560 ÷ (h × 3,600), as the calculator (' + ro.requiredOutflowCfs + ' cfs)');
  const ri = await call('required_outflow', { project: 'DET', target: String(Math.round(sd.pool) + 30), hours: 6, inflow_cfs: 500 });
  check(envelope(ri) && ri.requiredOutflowCfs < 0 && /Not reachable/.test(ri.warnings.join(' ')), 'mcp required_outflow: a fill out of reach even at zero outflow is flagged');
  const rn = await call('required_outflow', { project: 'HCR', by: 'tomorrow', inflow_source: 'nwrfc' });
  check(rn.error ? /NWRFC/.test(rn.error) : envelope(rn) && /NWRFC/.test(rn.inflowFrom) && rn.deadline.hours > 24 && rn.deadline.hours <= 48,
    'mcp required_outflow: by "tomorrow" = end of tomorrow Pacific; NWRFC mean inflow over the window');
  const dl = X.parseWhen('2026-12-24', null, Date.UTC(2026, 11, 23, 12));
  check(dl.t === Date.UTC(2026, 11, 25, 8) && X.parseWhen(null, 12, 0).t === 12 * 3600e3 && X.ptMidnight(2026, 7, 4) === Date.UTC(2026, 6, 4, 7),
    'mcp: a bare date means the end of that day, 24:00 Pacific (PST and PDT)');

  const rain = await call('get_rain_outlook', { area: 'North Santiam' }), rall = await call('get_rain_outlook', {});
  const rb = rain.basins && rain.basins[0];
  check(envelope(rain) && rb.code === 'DET' && isNum(rb.models.next24) && isNum(rb.models.next72) && rb.models.next72 >= rb.models.next24 && (!rb.ensemble || rb.ensemble.next72.p10 <= rb.ensemble.next72.p90) && /CC BY/.test(rain.sources.map((s) => s.what).join()),
    'mcp get_rain_outlook: North Santiam 24 h ≤ 72 h, ensemble p10 ≤ p90, Open-Meteo credited');
  check(envelope(rall) && rall.basins.length >= 6 && (await call('get_rain_outlook', { area: 'Cougar' })).basins[0].code === 'CGR', 'mcp get_rain_outlook: all basins, or one by dam name');

  const al = await call('get_alerts', {});
  check(envelope(al) && isNum(al.active) && Array.isArray(al.latest), 'mcp get_alerts: count and latest alerts');

  const rv = await call('get_river_conditions', { gauge: 'Salem' });
  check(envelope(rv) && rv.gauges.length === 1 && rv.gauges[0].id === '14191000' && isNum(rv.gauges[0].flowCfs) && (!rv.gauges[0].forecast || Date.parse(rv.gauges[0].forecast.peakAt) >= now - 3600e3),
    'mcp get_river_conditions: Salem flow / stage; the forecast peak is never in the past');

  const tr = await call('travel_time', { project: 'DET', gauge: 'Salem' }), tl = await call('travel_time', { project: 'LOP' });
  check(envelope(tr) && tr.gauges.length === 1 && tr.gauges[0].halfArrivesH > 12 && tr.gauges[0].halfArrivesH < 72 && Math.abs(tr.gauges[0].arrivingCfs - 1000) < 100,
    'mcp travel_time: Detroit → Salem half arrives in 12–72 h, ~all of +1,000 cfs arrives (' + (tr.gauges ? tr.gauges[0].halfArrivesH : '?') + ' h)');
  check(envelope(tl) && tl.gauges.length >= 4 && tl.gauges.every((g, i, a) => !i || g.halfArrivesH >= a[i - 1].halfArrivesH) && tl.gauges[0].name.indexOf('Jasper') >= 0,
    'mcp travel_time: Lookout Point reaches Jasper first, then the mainstem in order');

  const sc = await call('get_schedule', { project: 'GPR' });
  check(envelope(sc) && sc.projects.length === 1 && isNum(sc.projects[0].release24Cfs) && /planning aid/.test(sc.summary), 'mcp get_schedule: the issued schedule, labelled a planning aid');

  const inf = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'inflow-fcst.json'), 'utf8')).projects || {};
  const withFc = Object.keys(inf).find((c) => inf[c].fcst && inf[c].fcst.length > 4);
  const fc = withFc ? await call('get_inflow_forecast', { project: withFc }) : null, fx = await call('get_inflow_forecast', { project: 'BCL' });
  check((!withFc || (envelope(fc) && fc.forecast.length > 4 && isNum(fc.peak.cfs))) && fx.error && /No NWRFC/.test(fx.error), 'mcp get_inflow_forecast: a reservoir\'s NWRFC forecast (' + withFc + '); Big Cliff has none');

  // ---- Basins: willamette (default) and rogue (js/basins/rogue.js; data/rogue/) ----
  check(T.TOOLS.every((t) => t.input.basin && t.input.basin.optional && t.input.basin.enum.indexOf('rogue') >= 0), 'mcp basins: every tool takes an optional basin (willamette | rogue)');
  const rg = await call('get_reservoir_status', { basin: 'rogue' }), rl = await call('get_reservoir_status', { project: 'Lost Creek' });
  check(envelope(rg) && rg.basin === 'rogue' && rg.dams.map((x) => x.code).join() === 'LOS,APP' && rl.basin === 'rogue' && rl.dams[0].code === 'LOS' && rl.dams[0].target && rl.dams[0].target.kind === 'rule',
    'mcp basins: Rogue status (LOS, APP) by basin or inferred from a Rogue project; the rule curve is its target');
  check(st.basin === 'willamette' && (await call('get_reservoir_status', { project: 'DET', basin: 'rogue' })).error.indexOf('in the Rogue basin') > 0 && (await call('get_reservoir_status', { basin: 'nile' })).error.indexOf('Unknown basin') === 0,
    'mcp basins: Willamette stays the default; a project outside the given basin or an unknown basin is refused');
  const lpAll = await call('list_projects', {}), lpR = await call('list_projects', { basin: 'rogue' });
  check(lpAll.projects.length === 15 && lpR.projects.length === 2 && lpR.projects[0].minimumReleaseCfs === 900, 'mcp basins: list_projects lists both basins (13 + 2), or one');
  const rgt = await call('get_governing_target', { project: 'APP' });
  check(envelope(rgt) && rgt.governing && rgt.governing.kind === 'rule' && /No injunction/.test(rgt.why), 'mcp basins: Rogue governing target = rule curve (no injunction / IRRM targets there)');
  const rto = await call('required_outflow', { project: 'LOS', target: String(Math.round(rl.dams[0].pool) - 3), hours: 72, inflow_cfs: 1000 });
  check(envelope(rto) && isNum(rto.requiredOutflowCfs) && rto.requiredOutflowCfs > 1000 && rto.minimumOutflowCfs === 900 && isNum((await call('time_to_target', { project: 'LOS', target: String(Math.round(rl.dams[0].pool) + 1), inflow_cfs: 2000, outflow_cfs: 900 })).crossing.hours),
    'mcp basins: Lost Creek drawdown / fill arithmetic works (its rating\'s stray bottom point dropped); approximate 900 cfs minimum');
  // The bot rewrites data/rogue/glance.json every ~15 min: a run can miss the rain or a gauge, and gauge order is not a
  // contract. Expectations follow the snapshot in this checkout.
  const rogueSnap = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'rogue', 'glance.json'), 'utf8'));
  const rainAreas = Object.keys(rogueSnap.rain || {}).length, rr = await call('get_rain_outlook', { basin: 'rogue' });
  check(rainAreas ? envelope(rr) && rr.basins.length === rainAreas && rr.basins.every((b) => isNum(b.models.next24) && isNum(b.models.next72)) : /No rain outlook in the latest Rogue snapshot/.test(rr.error || ''),
    'mcp basins: Rogue rain, one row per area in the snapshot (' + rainAreas + '), or a plain "no rain outlook" answer when the snapshot has none');
  const gp = (rogueSnap.gauges || []).find((g) => g.id === '14361500') || (rogueSnap.gauges || [])[0];
  const rv2 = gp ? await call('get_river_conditions', { basin: 'rogue', gauge: gp.id }) : null;
  check(!gp || (envelope(rv2) && rv2.gauges.length === 1 && rv2.gauges[0].id === gp.id && rv2.basin === 'rogue'),
    'mcp basins: a Rogue river gauge by its USGS id (' + (gp ? gp.name : 'none in the snapshot') + '), whatever the order in the snapshot');
  const named = gp && gp.id === '14361500' ? await call('get_river_conditions', { basin: 'rogue', gauge: 'Grants Pass' }) : null;
  check(!named || (named.gauges.length === 1 && named.gauges[0].id === '14361500'), 'mcp basins: a gauge by name returns only the matches (Grants Pass)');
  const na = await Promise.all(['get_schedule', 'get_tdg', 'travel_time', 'get_inflow_forecast'].map((n) => call(n, { basin: 'rogue', project: 'LOS' })));
  check(na.every((r) => r.error && /not available for the Rogue basin/.test(r.error)), 'mcp basins: schedule, TDG, travel time and NWRFC inflow answer "not available for the Rogue basin"');

  // ---- Morning brief (data/brief/latest.json and archive/<day>.json on the data branch; the data session's contract) ----
  {
    const repoRead = (rel) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', rel), 'utf8'));
    const mk = (hoursAgo, day) => ({ generatedAt: new Date(now - hoursAgo * 3600e3).toISOString(), day: day, title: 'Willamette · brief Wed, Dec 30', text: 'Releases overnight\nHCR 800 → 500 cfs\nCrests ≥ action: none\nAlerts\nHeavy rain McK',
      items: [{ section: 'releases', head: 'Releases overnight', lines: ['HCR 800 → 500 cfs'] }, { section: 'crests', head: 'Crests ≥ action: none', lines: [] }, { section: 'alerts', head: 'Alerts', lines: ['Heavy rain McK'] }],
      link: 'https://pioneermushrooms.github.io/willamette-hydro/#/compare?s=HCR&r=3d' });
    const files = { 'data/brief/latest.json': mk(2, '2026-12-30'), 'data/brief/archive/2026-12-28.json': mk(50, '2026-12-28') };
    const src = (over) => createSource({ mode: 'local', readLocal: (rel) => { const f = Object.assign({}, files, over || {}); if (rel in f) { if (f[rel] === null) throw new Error('missing'); return f[rel]; } if (/brief\//.test(rel)) throw new Error('missing'); return repoRead(rel); } });
    const bctx = T.createContext(src(), { now: now });
    const br = await T.call('get_morning_brief', {}, bctx);
    const flat = br.items.map((x) => [x.head].concat(x.lines).join('\n')).join('\n');
    check(/^Willamette · brief Wed, Dec 30 \(written .+, 2 h ago\):\nReleases overnight/.test(br.summary) && br.items.length === 3 && br.items[1].lines.length === 0 && br.items[0].section === 'releases' && flat === br.text && br.stale === false && /#\/compare/.test(br.link) && br.sources.some((x) => /brief/.test(x.what)),
      'mcp get_morning_brief: title, text, written time and age, items { section, head, lines } that flatten to the text, the site link');
    const ar = await T.call('get_morning_brief', { day: '2026-12-28' }, bctx);
    let noDay = null; try { await T.call('get_morning_brief', { day: '2026-11-01' }, bctx); } catch (e) { noDay = e.message; }
    let badDay = null; try { await T.call('get_morning_brief', { day: 'yesterday' }, bctx); } catch (e) { badDay = e.message; }
    check(ar.day === '2026-12-28' && ar.stale === false && /No morning brief for 2026-11-01/.test(noDay || '') && /YYYY-MM-DD/.test(badDay || ''), 'mcp get_morning_brief: an earlier day from the 30-day archive; a missing or malformed day says so');
    const old = await T.call('get_morning_brief', {}, T.createContext(src({ 'data/brief/latest.json': mk(27, '2026-12-29') }), { now: now }));
    let missing = null; try { await T.call('get_morning_brief', {}, T.createContext(src({ 'data/brief/latest.json': null }), { now: now })); } catch (e) { missing = e.message; }
    let rogue = null; try { await T.call('get_morning_brief', { basin: 'rogue' }, bctx); } catch (e) { rogue = e.message; }
    const offsite = await T.call('get_morning_brief', {}, T.createContext(src({ 'data/brief/latest.json': Object.assign(mk(1, '2026-12-30'), { link: 'https://evil.example/x' }) }), { now: now }));
    check(old.stale === true && /has not been written yet/.test(old.summary) && /No morning brief has been published yet/.test(missing || '') && /not available for the Rogue basin/.test(rogue || '') && offsite.link === null,
      'mcp get_morning_brief: stale after 26 h; plain answer when none is published; Willamette only; a link off the site is dropped');
  }

  check(typeof T.asText(lp) === 'string' && T.asText(lp).indexOf('```json') > 0 && T.asText(lp).indexOf('not official') > 0, 'mcp: text content = summary, provisional note, then the JSON');
  check(fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8').indexOf('claude mcp add') >= 0, 'mcp: README has the claude mcp add setup');

  // Remote reads go to the branch `data` (main holds no data/ since the data-branch cutover): 'data/x' -> <data branch>/x
  const seen = [], fake = (u) => { seen.push(u); return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: 1 }) }); };
  const rs = createSource({ mode: 'remote', fetch: fake, readLocal: () => { throw new Error('no local'); } });
  const got = await rs.get('data/weather/models.json');
  const ps = createSource({ mode: 'remote', base: 'https://example.org/site/', fetch: fake, readLocal: () => { throw new Error('no local'); } });
  await ps.get('data/glance.json');
  check(got.from === 'remote' && seen[0] === 'https://raw.githubusercontent.com/pioneermushrooms/willamette-hydro/data/weather/models.json' && seen[1] === 'https://example.org/site/data/glance.json' &&
    !/\/main\//.test(seen[0]), 'mcp source: remote reads come from the branch data (data/ prefix dropped), a custom base keeps data/ paths');
}

module.exports = { run };

if (require.main === module) {
  let pass = 0, fail = 0;
  run((c, m) => { if (c) pass++; else { fail++; console.error('  FAIL ' + m); } }).then(() => {
    console.log(pass + ' passed, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
  }, (e) => { console.error(e); process.exit(1); });
}

// Temporary probe: live grading path (CWMS / USGS fetch + gradeSchedule) on the issued 2026-12-03 schedule,
// shifted back two days so its day has ended.
const fs = require('fs'), H = require('../../js/data.js'), SC = require('../../scripts/schedule-score.js');
(async () => {
  const doc = JSON.parse(fs.readFileSync('data/schedule/2026-12-03.json', 'utf8')), s = doc.schedule, sh = 2 * 864e5;
  s.t0 -= sh; s.t1 -= sh; (s.basin.points || []).forEach((p) => { if (p.arrives) p.arrives -= sh; });
  const t = Date.now();
  const A = await SC._liveActuals(H, s.t0, s.t0 + 864e5 + 3600e3);
  console.log('fetched in ' + (Date.now() - t) + ' ms');
  const g = SC.gradeSchedule(s, A, Date.now());
  console.log(JSON.stringify(g, null, 1));
})().catch((e) => { console.error(e.stack); process.exit(1); });
// rerun

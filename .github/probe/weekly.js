// Probe: summarise the files the weekly schedule job wrote (runner disk only; nothing committed).
const fs = require('fs'), D = 'data/schedule/';
const iss = JSON.parse(fs.readFileSync(D + 'issue.json', 'utf8'));
const f = (t) => new Date(t).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
console.log('ISSUE', iss.date, 'next', iss.nextIssue, 'cover', f(iss.cover.from), '→', f(iss.cover.to), 'revised', JSON.stringify(iss.revised), 'sources', JSON.stringify(iss.sources));
iss.schedule.projects.forEach((p) => console.log(' ', p.code, p.error ? 'ERR ' + p.error : 'Q0 ' + Math.round(p.Q0) + ' → 24h ' + p.release24 + ' | pool ' + (p.pool && p.pool.toFixed ? p.pool.toFixed(1) : p.pool) + ' target ' + (p.target || 0).toFixed(1) + ' end ' + (p.Efinal || 0).toFixed(1) + ' | expect ' + p.expect.E.length + ' h | changes ' + (p.changes || []).length + ' | inflow ' + p.inflowSrc + (p.held ? ' | held' : '')));
Object.keys(iss.changesByDay).sort().forEach((d) => console.log(' DAY', d, iss.changesByDay[d].map((c) => c.code + ' ' + f(c.from).split(', ')[1] + '–' + f(c.to).split(', ')[1] + ' ' + c.q0 + '→' + c.q1).join(' · ')));
const day = JSON.parse(fs.readFileSync(D + 'latest.json', 'utf8'));
console.log('DAY FILE', day.date, 'dayAt', day.dayAt || '-', 'issue', JSON.stringify(day.schedule.issue));
day.schedule.projects.forEach((p) => console.log(' ', p.code, p.error ? 'ERR' : p.release24 + ' cfs, E24 ' + p.expect.E[24] + ', steps ' + p.steps.length + ', ' + (p.reasons || [])[0]));
if (day.check) { console.log('CHECK', JSON.stringify(day.check.reissue || null)); day.check.projects.forEach((x) => console.log(' ', x.code, x.action, x.why || '', 'pool', x.pool, 'exp', x.expectE)); }
// run 2: issue expect over the cover

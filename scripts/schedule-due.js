#!/usr/bin/env node
/*
 * Is the Automatic Schedule job due? Exit 0 = due, 1 = not. For a frequent, reliable trigger (the alerts workflow, run
 * every 15 min from an external timer) to start schedule.yml when GitHub's own cron is late or skips a run.
 * Due when today's (Pacific) file data/schedule/<date>.json is missing — an issue (Mon / Thu) or the day file — or, from
 * 12:00 Pacific, when it has no noon check yet.
 *
 *   node scripts/schedule-due.js [--now ISO]
 */
'use strict';
const fs = require('fs'), path = require('path');
const { pacific } = require('./schedule.js');

function due(now, dir) {
  const p = pacific(now);
  let doc = null; try { doc = JSON.parse(fs.readFileSync(path.join(dir, p.date + '.json'), 'utf8')); } catch (e) { doc = null; }
  if (!doc) return { due: true, why: 'no schedule file for ' + p.date };
  if (p.hour >= 12 && !doc.check) return { due: true, why: 'no noon check for ' + p.date };
  return { due: false, why: p.date + ' written' + (doc.check ? ' and checked' : '') };
}

if (require.main === module) {
  const i = process.argv.indexOf('--now'), now = i > 0 ? Date.parse(process.argv[i + 1]) : Date.now();
  const r = due(now, path.join(__dirname, '..', 'data', 'schedule'));
  console.log((r.due ? 'due: ' : 'not due: ') + r.why);
  process.exit(r.due ? 0 : 1);
}
module.exports = { due };

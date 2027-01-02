#!/usr/bin/env node
/*
 * Screenshots of the live dashboard for the demo's "Capabilities tour" (scripts/demo-mockups.js). Serves this
 * checkout (with the branch `data` at data/) and opens each view in Chromium at 2×, against the real APIs, so it runs
 * in GitHub Actions (the cloud sandbox blocks CWMS / USGS / Open-Meteo); --offline blocks them, for testing layout.
 *
 *   node scripts/demo-tour.js [--out DIR] [--offline] [--only name,name]   -> DIR/tour-<name>.png (default .cache/demo-tour)
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const arg = (k) => (process.argv.indexOf(k) > 0 ? process.argv[process.argv.indexOf(k) + 1] : null);
const OUT = path.resolve(arg('--out') || path.join(ROOT, '.cache', 'demo-tour'));
const OFFLINE = process.argv.includes('--offline'), ONLY = arg('--only') ? arg('--only').split(',') : null;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.csv': 'text/csv', '.gz': 'application/gzip', '.webmanifest': 'application/manifest+json' };

// name, route, selector to capture (null = viewport), wait ms, optional action(page), viewport
const SHOTS = [
  ['board', '#/overview', null, 9000],
  ['reservoirs', '#/overview', '#res-list', 1000],
  ['totals', '#/overview', '#totals', 500],
  ['status', '#/overview', '#status-cards', 500],
  ['map', '#/overview', '#basin-top', 1500],
  ['rain', '#/overview', '#ov-rain', 1500],
  ['trend', '#/overview/detroit', '#trends', 7000],
  ['snow', '#/overview', '#snow', 1000],
  ['compare', '#/compare', 'section[data-view="compare"]', 7000],
  ['forecasts', '#/weather/history', 'section[data-view="weather"] [data-wx-pane="history"]', 6000],
  ['weather', '#/weather', 'section[data-view="weather"]', 6000],
  ['tools', '#/tools', 'section[data-view="tools"]', 6000],
  ['schedule', '#/schedule', 'section[data-view="schedule"]', 5000],
  ['scorecard', '#/scorecard', 'section[data-view="scorecard"]', 4000],
  ['alerts', '#/alerts', 'section[data-view="alerts"]', 4000],
  ['fish', '#/fish', 'section[data-view="fish"]', 4000],
  ['sources', '#/sources', 'section[data-view="sources"]', 4000],
  ['install', '#/install', 'section[data-view="install"]', 3000],
  ['glance', '#/glance', null, 5000, null, { width: 390, height: 844 }],
  ['phone', '#/overview', null, 8000, null, { width: 390, height: 844 }],
  ['gatecalc', '#/overview', null, 9000, async (p) => { const b = await p.$('[data-as="calc"]'); if (!b) return; await b.click(); await p.waitForTimeout(800);
    const opts = await p.$$eval('#as-calc select[data-c="site"] option', (o) => o.map((x) => x.value).filter(Boolean)); if (opts.length) { await p.selectOption('#as-calc select[data-c="site"]', opts.indexOf('DEX') >= 0 ? 'DEX' : opts[0]); await p.waitForTimeout(2500); } }],
  ['assistant', '#/overview', null, 6000, async (p) => { const b = await p.$('[data-as="chat"]'); if (b) { await b.click(); await p.waitForTimeout(1500); } }],
  ['rogue', '?basin=rogue#/overview', null, 8000]
];

function serve() {
  const srv = http.createServer((req, res) => {
    const u = decodeURIComponent(req.url.split('?')[0]), f = path.join(ROOT, u === '/' ? 'index.html' : u);
    if (!f.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
    fs.readFile(fs.existsSync(f) && fs.statSync(f).isDirectory() ? path.join(f, 'index.html') : f, (err, buf) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
      res.end(buf);
    });
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv)));
}

(async () => {
  const { chromium } = require('playwright');
  fs.mkdirSync(OUT, { recursive: true });
  const srv = await serve(), base = 'http://127.0.0.1:' + srv.address().port + '/';
  const b = await chromium.launch(), log = [];
  for (const [name, route, sel, wait, act, vp] of SHOTS) {
    if (ONLY && ONLY.indexOf(name) < 0) continue;
    const ctx = await b.newContext({ viewport: vp || { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'dark', serviceWorkers: 'block' });
    const p = await ctx.newPage(), errs = [], net = {};
    p.on('pageerror', (e) => errs.push(e.message));
    const host = (u) => { try { return new URL(u).host; } catch (e) { return '?'; } };
    p.on('requestfailed', (r) => { const h = host(r.url()); if (h.indexOf('127.0.0.1') < 0) (net[h] = net[h] || { ok: 0, bad: 0, why: '' }).bad++, net[h].why = (r.failure() || {}).errorText || ''; });
    p.on('response', (r) => { const h = host(r.url()); if (h.indexOf('127.0.0.1') >= 0) return; const o = net[h] = net[h] || { ok: 0, bad: 0, why: '' }; if (r.status() < 400) o.ok++; else { o.bad++; o.why = 'HTTP ' + r.status(); } });
    if (OFFLINE) await p.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    // The chat Worker is never called: the tour shows the panel, not a model answer.
    await p.route(/workers\.dev|openai|openrouter/, (r) => r.abort());
    try {
      await p.goto(base + route, { waitUntil: 'domcontentloaded', timeout: 60000 });
      // The board draws after one full snapshot of every feed (CWMS, USGS…): wait for the status to leave CONNECTING.
      const t0 = Date.now();
      if (!OFFLINE) await p.waitForFunction(() => { const l = document.getElementById('live-label'); return l && /LIVE|PARTIAL|OFFLINE|UPDATING/.test(l.textContent); }, null, { timeout: 150000 }).catch(() => log.push(name + ': still CONNECTING after 150 s'));
      const status = await p.evaluate(() => { const l = document.getElementById('live-label'), b = document.getElementById('feed-badges'); return (l ? l.textContent : '') + ' ' + (b ? b.textContent.replace(/\s+/g, ' ').slice(0, 160) : ''); }).catch(() => '');
      log.push(name + ': status after ' + Math.round((Date.now() - t0) / 1000) + ' s: ' + status);
      await p.waitForTimeout(wait);
      if (act) await act(p);
      const file = path.join(OUT, 'tour-' + name + '.png');
      if (sel) { const el = await p.$(sel); if (el) await el.screenshot({ path: file }); else log.push(name + ': no ' + sel); }
      else await p.screenshot({ path: file });
      log.push(name + ' ok' + (errs.length ? ' (page errors: ' + errs.slice(0, 2).join(' | ') + ')' : '') + ' · net ' + Object.keys(net).map((h) => h + ' ' + net[h].ok + '/' + net[h].bad + (net[h].bad ? ' ' + net[h].why : '')).join(', '));
    } catch (e) { log.push(name + ' failed: ' + e.message.split('\n')[0]); }
    await ctx.close();
  }
  await b.close(); srv.close();
  fs.writeFileSync(path.join(OUT, 'tour-log.txt'), new Date().toISOString() + (OFFLINE ? ' offline' : ' live') + '\n' + log.join('\n') + '\n');
  console.log(log.join('\n'));
})();

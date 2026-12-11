#!/usr/bin/env node
/*
 * Browser smoke test: serves the repo, opens every page in one session with every outside API blocked (and once more
 * with the APIs answering empty), and fails on any page error (uncaught exception or unhandled rejection).
 * Needs Playwright with Chromium (CI installs it; see .github/workflows/check.yml).
 *
 *   node scripts/smoke.js [--wait ms]
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.csv': 'text/csv', '.gz': 'application/gzip' };
const WAIT = +(process.argv[process.argv.indexOf('--wait') + 1] || 0) || 2500;

// Routes from js/router.js, plus a deep link and the hidden diagnostic view.
function routes() {
  const src = fs.readFileSync(path.join(ROOT, 'js', 'router.js'), 'utf8');
  const list = JSON.parse(/var ROUTES = (\[[^\]]*\])/.exec(src)[1].replace(/'/g, '"'));
  return list.map((r) => '#/' + r).concat(['#/overview/detroit', '#/x-outflow', '#/overview']);
}

function serve() {
  const srv = http.createServer((req, res) => {
    const u = decodeURIComponent(req.url.split('?')[0]), f = path.join(ROOT, u === '/' ? 'index.html' : u);
    if (!f.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
    fs.readFile(f, (err, buf) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
      res.end(buf);
    });
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv)));
}

async function pass(browser, base, mode) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => (mode === 'blocked' ? r.abort() : r.fulfill({ status: 200, contentType: 'application/json', body: '{}', headers: { 'Access-Control-Allow-Origin': '*' } })));
  const seen = [];
  for (const h of routes()) {
    const before = errs.length;
    if (!seen.length) await page.goto(base + '/' + h); else await page.evaluate((x) => { location.hash = x; }, h);
    await page.waitForTimeout(WAIT);
    seen.push(h + (errs.length > before ? ' ✗ ' + errs.slice(before).join(' | ') : ' ok'));
  }
  // A redraw after everything has (not) loaded, as the board does on its timer.
  await page.evaluate(() => { location.hash = '#/overview'; window.dispatchEvent(new Event('resize')); });
  await page.waitForTimeout(500);
  await page.close();
  return { mode, errs, seen };
}

(async () => {
  let chromium;
  try { chromium = require('playwright').chromium; } catch (e) { console.error('smoke: Playwright not installed'); process.exit(2); }
  const srv = await serve(), base = 'http://127.0.0.1:' + srv.address().port;
  const browser = await chromium.launch();
  let failed = 0;
  try {
    for (const mode of ['blocked', 'empty']) {
      const r = await pass(browser, base, mode);
      console.log('APIs ' + mode + ':\n  ' + r.seen.join('\n  '));
      if (r.errs.length) { failed += r.errs.length; console.log('  page errors: ' + r.errs.length); }
    }
  } finally { await browser.close(); srv.close(); }
  console.log(failed ? 'smoke: ' + failed + ' page error(s)' : 'smoke: no page errors');
  process.exit(failed ? 1 : 0);
})();

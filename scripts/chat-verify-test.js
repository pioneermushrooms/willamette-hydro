#!/usr/bin/env node
/*
 * Browser test of the chat's Cloudflare Turnstile check (js/assistant.js token()), each case in a fresh browser profile
 * (no sessionStorage, no cookies), with a mocked Turnstile script, a mocked Worker and a fake clock:
 *   interactive — the challenge needs the person for 25 s, then passes: no timeout, no reset meanwhile, one post, a reply
 *   error       — Turnstile reports an error: "Verification failed (300030)" at once, with "Try again"
 *   blocked     — the script cannot load: "Verification blocked by this browser or network"; Try again loads it again
 *   silent      — the widget never asks nor answers: "Verification didn't finish" after 20 s
 *   pass        — an invisible pass: a reply, then a second question rides on the session (no new check)
 * Needs Playwright with Chromium (as scripts/smoke.js).   node scripts/chat-verify-test.js
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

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

// The mocked Turnstile: window.__TS selects the behaviour; resets while a challenge shows are counted.
const TS_MOCK = `(function () {
  var w = null, asked = false;
  window.__tsLog = { renders: 0, executes: 0, resetsWhileAsked: 0 };
  window.turnstile = {
    render: function (el, o) { window.__tsLog.renders++; w = { el: el, o: o }; return 'w1'; },
    reset: function () { if (asked) window.__tsLog.resetsWhileAsked++; },
    execute: function () {
      window.__tsLog.executes++;
      var o = w.o, mode = window.__TS || 'pass', cb = function (k, a) { if (typeof o[k] === 'function') o[k](a); };
      if (mode === 'pass' || mode === 'blocked') setTimeout(function () { cb('callback', 'tok-pass'); }, 300);   // blocked: once the script loads, it passes
      if (mode === 'error') setTimeout(function () { cb('error-callback', '300030'); }, 300);
      if (mode === 'interactive') setTimeout(function () {
        asked = true; w.el.insertAdjacentHTML('beforeend', '<div class="ts-mock" style="height:65px;border:1px solid #888;display:flex;align-items:center;padding:0 12px;color:#ddd">[ ] Verify you are human</div>');
        cb('before-interactive-callback');
        setTimeout(function () { asked = false; cb('after-interactive-callback'); cb('callback', 'tok-human'); }, 25000);
      }, 200);
    }
  };
})();`;

async function scenario(browser, base, mode, out) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });   // a fresh profile
  const pg = await ctx.newPage(), errs = [], posts = [];
  let scriptLoads = 0;
  pg.on('pageerror', (e) => errs.push(e.message));
  await pg.clock.install();
  await pg.addInitScript((m) => { window.__TS = m; }, mode);
  await pg.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
  await pg.route(/js\/assistant-config\.js/, (r) => r.fulfill({ contentType: 'text/javascript',
    body: "(function(root){var H=root.HYDRO=root.HYDRO||{};H.ASSIST={endpoint:'https://assist.test/chat',turnstileSiteKey:'k',avatar:1};if(typeof module==='object'&&module.exports)module.exports=H.ASSIST;})(typeof self!=='undefined'?self:this);" }));
  await pg.route(/challenges\.cloudflare\.com\/turnstile/, (r) => { scriptLoads++; return mode === 'blocked' && scriptLoads === 1 ? r.abort() : r.fulfill({ contentType: 'text/javascript', body: TS_MOCK }); });
  await pg.route(/assist\.test\//, (r) => {
    const H = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type,x-chat-passcode' }, u = r.request().url();
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: H });
    if (/\/config$/.test(u)) return r.fulfill({ headers: H, contentType: 'application/json', body: JSON.stringify({ enabled: true, turnstileSiteKey: 'k', passcodeRequired: false }) });
    const b = JSON.parse(r.request().postData() || '{}'); posts.push({ token: b.turnstile, session: b.session });
    if (!b.turnstile && !b.session) return r.fulfill({ status: 401, headers: H, contentType: 'application/json', body: JSON.stringify({ error: { code: 'turnstile_required', message: 'verify' } }) });
    return r.fulfill({ headers: H, contentType: 'application/json', body: JSON.stringify({ reply: 'Lookout Point is at **768.4 ft**.', session: 's1', tools: [], sources: [] }) });
  });
  // the fake clock in small steps with real pauses, so network answers (config, script, Worker) land in between
  const adv = async (ms) => { for (let t = 0; t < ms; t += 250) { await pg.clock.runFor(Math.min(250, ms - t)); await pg.waitForTimeout(25); } };
  await pg.goto(base + '/#/overview');
  await adv(1500);
  await pg.click('.as-fish'); await adv(300);
  const ask = async (q) => { await pg.fill('#as-chat textarea', q); await pg.press('#as-chat textarea', 'Enter'); };
  const state = () => pg.evaluate(() => ({ note: (document.querySelector('#as-chat .as-note.as-warn') || {}).textContent || '', reply: [...document.querySelectorAll('#as-chat .as-m.as-a:not(.as-think)')].map((e) => e.textContent).join(' | '),
    shown: document.querySelector('#as-chat .as-ts').classList.contains('as-ts-on'), busy: !!document.querySelector('#as-chat .as-think'), retry: !!document.querySelector('#as-chat [data-retry]'), log: window.__tsLog || null }));
  const R = { mode, ok: true, why: [] }, need = (c, why) => { if (!c) { R.ok = false; R.why.push(why); } };
  const shot = async (nm) => { if (out) await pg.locator('#as-chat').screenshot({ path: path.join(out, 'chat-verify-' + nm + '.png') }); };
  await ask('How full is Lookout Point?');
  if (mode === 'interactive') {
    await adv(1000); let s = await state(); await shot('challenge');
    need(s.shown && s.busy && !s.note, 'the challenge box shows while it waits');
    await adv(21000); s = await state();
    need(s.shown && s.busy && !s.note, 'no timeout at 22 s while the challenge shows');
    await adv(5000); s = await state(); await shot('passed');
    need(!s.shown && /768\.4/.test(s.reply) && !s.note, 'the reply after the person passes');
    need(s.log.resetsWhileAsked === 0 && s.log.executes === 1, 'no reset during the challenge, one check');
    need(posts.length === 1 && posts[0].token === 'tok-human', 'one post, with the token');
  } else if (mode === 'error') {
    await adv(800); const s = await state(); await shot('error');
    need(s.note.indexOf('Verification failed (300030)') === 0 && s.retry && !s.busy, 'the error code at once, with Try again');
    need(posts.length === 0, 'nothing posted without a token');
  } else if (mode === 'blocked') {
    await adv(800); let s = await state(); await shot('blocked');
    need(s.note.indexOf('Verification blocked by this browser or network') === 0 && s.retry, 'blocked: its own note, with Try again');
    if (s.retry) { await pg.click('#as-chat [data-retry]'); await adv(1000); s = await state(); }
    need(scriptLoads === 2 && /768\.4/.test(s.reply), 'Try again loads the script again and gets a reply');
  } else if (mode === 'silent') {
    await adv(19000); let s = await state();
    need(s.busy && !s.note, 'still waiting before 20 s');
    await adv(1500); s = await state(); await shot('timeout');
    need(s.note.indexOf('Verification didn\'t finish') === 0 && s.retry, 'timeout note after 20 s, with Try again');
  } else if (mode === 'pass') {
    await adv(1000); let s = await state();
    need(/768\.4/.test(s.reply) && !s.shown, 'an invisible pass gives a reply');
    await ask('And Detroit?'); await adv(500); s = await state();
    need(posts.length === 2 && posts[1].session === 's1' && !posts[1].token && s.log.executes === 1, 'the next question uses the session, no new check');
  }
  need(!errs.length, 'no page errors: ' + errs.join(' | '));
  await ctx.close();
  return R;
}

(async () => {
  let chromium;
  try { ({ chromium } = require('playwright')); } catch (e) { console.log('chat-verify: playwright not installed, skipped'); return; }
  const srv = await serve(), base = 'http://127.0.0.1:' + srv.address().port, out = process.env.SHOTS || null;
  const browser = await chromium.launch();
  let bad = 0;
  for (const m of (process.env.ONLY ? [process.env.ONLY] : ['interactive', 'error', 'blocked', 'silent', 'pass'])) {
    const r = await scenario(browser, base, m, out);
    console.log('  ' + m + (r.ok ? ' ok' : ' FAILED: ' + r.why.join('; ')));
    if (!r.ok) bad++;
  }
  await browser.close(); srv.close();
  console.log(bad ? 'chat-verify: ' + bad + ' failed' : 'chat-verify: all passed');
  process.exitCode = bad ? 1 : 0;
})();

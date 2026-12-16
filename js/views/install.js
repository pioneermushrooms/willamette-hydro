/*
 * Add to phone (#/install): how to put the site on a phone's home screen. It opens at #/glance (manifest.webmanifest).
 *  - Android (Chrome): an Install button when Chrome offers the prompt (js/pwa.js keeps it), else "⋮ → Add to Home screen".
 *  - iPhone / iPad (Safari): Share → Add to Home Screen (iOS has no install prompt); only that is shown there.
 *  - Already installed (display-mode standalone): says so.
 *  - Home-screen widgets: iPhone via the free Scriptable app (docs/widget/willamette-scriptable.js, reading
 *    data/glance.json); Android: the installed app or the Claude app's widget (a true widget needs a third-party app).
 * #/install?os=ios | android | desktop forces a view (previews, support).
 * Browser: window.HYDRO.views.install (pure helpers with a leading underscore for check.js).
 */
(function (root) {
  'use strict';
  var H = root.HYDRO = root.HYDRO || {};
  H.views = H.views || {};
  var SCRIPT = 'docs/widget/willamette-scriptable.js', REPO_SCRIPT = 'https://github.com/pioneermushrooms/willamette-hydro/blob/main/docs/widget/willamette-scriptable.js';
  var st = { el: null };

  // 'ios' | 'android' | 'desktop' from the user agent (iPadOS reports a Mac with touch).
  function platform(ua, touch) {
    if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touch > 1)) return 'ios';
    if (/Android/.test(ua)) return 'android';
    return 'desktop';
  }
  function standalone() {
    try { return (root.matchMedia && root.matchMedia('(display-mode: standalone)').matches) || root.navigator.standalone === true; } catch (e) { return false; }
  }
  function forced() { var m = /[?&]os=(ios|android|desktop)\b/.exec(root.location.hash); return m ? m[1] : null; }

  // Safari's Share icon (a box with an arrow up), drawn small so the step can be matched by eye
  var SHARE = '<svg class="in-share" viewBox="0 0 24 24" aria-label="Share icon"><path d="M12 3v12M7.5 7.5 12 3l4.5 4.5" /><path d="M8 10H6a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1h-2" /></svg>';
  function iosHTML() {
    return '<section class="in-sec in-main"><h3>iPhone / iPad <small>in Safari · 3 taps</small></h3><ol class="in-steps in-big">' +
      '<li>Tap ' + SHARE + ' <b>Share</b> (bottom of the screen).</li>' +
      '<li>Tap <b>Add to Home Screen</b> (scroll the list if needed).</li><li>Tap <b>Add</b>.</li></ol>' +
      '<p class="in-note">The icon opens straight to the one-screen summary. Not in Safari? Open this page in Safari first.</p></section>';
  }
  function androidHTML() {
    var can = !!H.installPrompt;
    return '<section class="in-sec in-main"><h3>Android <small>Chrome</small></h3>' +
      (can ? '<p><button type="button" class="btn in-btn" data-install>Install the app</button></p>' : '') +
      '<p' + (can ? ' class="in-note"' : '') + '>' + (can ? 'Or: ' : '') + 'Chrome menu <b>⋮</b> → <b>Add to Home screen</b> (or <b>Install app</b>).</p>' +
      '<p class="in-note">It opens straight to the one-screen summary.</p></section>';
  }
  function widgetHTML(os) {
    var ios = '<section class="in-sec"><h3>iPhone widget</h3><ol class="in-steps">' +
      '<li>Install <b>Scriptable</b> (free) from the App Store.</li>' +
      '<li>In Scriptable tap <b>+</b>, paste <a href="' + SCRIPT + '" target="_blank" rel="noopener">this script</a> <button type="button" class="chip small" data-copy-script>Copy</button>, name it “Willamette”.</li>' +
      '<li>On the home screen: long-press → <b>+</b> → <b>Scriptable</b>, medium or large; tap it and pick <b>Willamette</b>.</li></ol>' +
      '<p class="in-note">Shows the 72 h basin rain, the highest river level and the dams filling or drafting most; tap it to open the site.</p></section>';
    var and = '<section class="in-sec"><h3>Android widget</h3><p class="in-note">Use the installed app’s icon, or the Claude app’s widget. A true Android widget for this site would need a third-party widget app.</p></section>';
    return '<details class="in-adv"><summary>Advanced: home-screen widget</summary>' + (os === 'ios' ? ios : os === 'android' ? and : ios + and) + '</details>';
  }
  function paint() {
    var el = st.el; if (!el || el.hidden) return;
    var os = forced() || platform(root.navigator.userAgent || '', root.navigator.maxTouchPoints || 0), inst = !forced() && (standalone() || H.installedNow);
    var body = inst ? '<p class="in-ok">✓ Installed — you are using the app.</p>' :
      os === 'ios' ? iosHTML() : os === 'android' ? androidHTML() : iosHTML() + androidHTML();
    el.querySelector('[data-in]').innerHTML =
      '<h2>📱 Add to your phone</h2><p class="in-lead">The site works as a home-screen app: one tap to a one-screen summary of the dams, rivers and rain.' +
      (os === 'desktop' && !forced() ? ' Open this page on your phone, or follow the steps for your phone below.' : '') + '</p>' + body + widgetHTML(os);
  }
  function render(el) {
    st.el = el;
    el.innerHTML = '<div class="in" data-in></div>';
    el.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-install]');
      if (b && H.installPrompt) { var p = H.installPrompt; H.installPrompt = null; p.prompt(); (p.userChoice || Promise.resolve()).then(paint, paint); return; }
      var c = e.target.closest && e.target.closest('[data-copy-script]');
      if (c) fetch(SCRIPT, { cache: 'no-cache' }).then(function (r) { return r.text(); }).then(function (t) { return root.navigator.clipboard.writeText(t); })
        .then(function () { c.textContent = 'Copied'; }, function () { root.open(REPO_SCRIPT, '_blank'); });
    });
    document.addEventListener('hydro:installable', paint);
    document.addEventListener('hydro:installed', paint);
    document.addEventListener('hydro:route', function (e) { if (e.detail && e.detail.route === 'install') paint(); });
    paint();
  }

  // Phones only: a one-line "Add to home screen" hint at the bottom, until dismissed (not in the app, not on #/install
  // or #/glance). The tab row's "Add to phone" item is hidden on phones.
  var HINT_KEY = 'wvhd:addhint';
  function hint() {
    var on = root.innerWidth <= 640 && !standalone() && !/^#\/(install|glance)/.test(root.location.hash), gone = false, el = document.getElementById('add-hint');
    try { gone = root.localStorage.getItem(HINT_KEY) === '1'; } catch (e) { /* show it */ }
    if (!on || gone) { if (el) el.hidden = true; return; }
    if (!el) {
      el = document.createElement('div'); el.id = 'add-hint'; el.className = 'add-hint'; el.setAttribute('role', 'note');
      el.innerHTML = '<a href="#/install">📱 Add to home screen ›</a><button type="button" aria-label="Dismiss">✕</button>';
      el.querySelector('button').addEventListener('click', function () { el.hidden = true; try { root.localStorage.setItem(HINT_KEY, '1'); } catch (e) { /* hidden for now */ } });
      document.body.appendChild(el);
    }
    el.hidden = false;
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('hydro:route', hint);
    root.addEventListener('load', function () { setTimeout(hint, 1500); });
  }

  H.views.install = { title: 'Add to phone', render: render, _platform: platform };
  if (typeof module !== 'undefined' && module.exports) module.exports = H.views.install;
})(typeof self !== 'undefined' ? self : this);

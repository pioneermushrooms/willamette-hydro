// Willamette — home-screen widget for iPhone / iPad, for the free Scriptable app (https://scriptable.app).
// Setup (full steps on the site's "Add to phone" page): paste this into a new Scriptable script named "Willamette",
// run it once (the preview must show data), add a Scriptable widget (small, medium or large), then long-press it →
// Edit Widget → Script: Willamette. Tapping the widget opens the site. If something fails, the widget shows why.
// Shows: the 72 h basin rain (total and 6-hour bars), the highest river warning level, and the dams filling or
// drafting most (net = inflow − outflow, cfs). Data: the site's live snapshot (data/glance.json, refreshed by the
// site's workflows) and its weather-model file (data/weather/models.json). Provisional data, not official.

const BASE = 'https://raw.githubusercontent.com/pioneermushrooms/willamette-hydro/main/data/';
const SITE = 'https://pioneermushrooms.github.io/willamette-hydro/#/glance';
const LEVELS = ['none', 'action', 'minor', 'moderate', 'major'];
const LEVEL_NAME = { action: 'Action stage', minor: 'Minor flood', moderate: 'Moderate flood', major: 'Major flood' };
const LEVEL_COLOR = { none: '#8fe0b0', action: '#ffc24a', minor: '#ff9a8e', moderate: '#ff6a60', major: '#ff6aa8' };
const C = { bg: '#111315', text: '#e8eaec', dim: '#8a918a', cyan: '#39d0e0', fill: '#6fb2ff', draft: '#ff8a7d', old: '#b48cff' };

// Fetch one data file; errors name the file and the HTTP status or message ("glance.json: HTTP 404").
async function getJSON(file) {
  const r = new Request(BASE + file); r.timeoutInterval = 20;
  let txt;
  try { txt = await r.loadString(); } catch (e) { throw new Error(file + ': ' + (e && e.message ? e.message : e)); }
  const code = r.response && r.response.statusCode;
  if (code && code !== 200) throw new Error(file + ': HTTP ' + code);
  try { return JSON.parse(txt); } catch (e) { throw new Error(file + ': not JSON (' + String(txt).slice(0, 40) + ')'); }
}
const fmt = (n, d = 0) => n == null || !isFinite(n) ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '±') + fmt(Math.abs(n));
const clock = (t) => { const d = new Date(t); return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Los_Angeles' }); };

// 72 h rain from the weather models: basin mean per hour from now, summed into 12 six-hour bars.
function rain72(models, glance) {
  if (models && models.basins) {
    const codes = Object.keys(models.basins), t0 = models.t0, h0 = Math.max(0, Math.floor((Date.now() - t0) / 3600e3)), bars = [];
    for (let b = 0; b < 12; b++) {
      let s = 0;
      for (let h = h0 + b * 6; h < h0 + b * 6 + 6; h++) {
        let sum = 0, n = 0;
        codes.forEach((c) => { const v = (models.basins[c].precip || [])[h]; if (v != null) { sum += v; n++; } });
        if (n) s += sum / n;
      }
      bars.push(s);
    }
    return { total: bars.reduce((a, b) => a + b, 0), bars };
  }
  const r = glance && glance.rain ? Object.values(glance.rain) : [];
  return { total: r.length ? r.reduce((a, x) => a + (x.next72 || 0), 0) / r.length : null, bars: [] };
}
function barsImage(bars, w, h) {
  const dc = new DrawContext(); dc.size = new Size(w, h); dc.opaque = false; dc.respectScreenScale = true;
  const max = Math.max(0.1, ...bars), bw = w / bars.length;
  bars.forEach((v, i) => { const bh = Math.max(1, (v / max) * (h - 2)); dc.setFillColor(new Color(C.cyan, 0.85)); dc.fillRect(new Rect(i * bw + 1, h - bh, bw - 2, bh)); });
  return dc.getImage();
}

// Small widget: rain, the river level and the one dam moving most.
function small(g, models, w) {
  const r = rain72(models, g), worst = worstGauge(g);
  const t = w.addText('Willamette'); t.font = Font.boldSystemFont(12); t.textColor = new Color(C.text);
  w.addSpacer(4);
  const rl = w.addText('72 h rain'); rl.font = Font.systemFont(10); rl.textColor = new Color(C.dim);
  const rv = w.addText((r.total == null ? '—' : fmt(r.total, 2)) + ' in'); rv.font = Font.boldMonospacedSystemFont(18); rv.textColor = new Color(C.text);
  w.addSpacer(4);
  const wv = w.addText(worst ? LEVEL_NAME[worst.level] : 'Rivers normal'); wv.font = Font.boldSystemFont(12); wv.textColor = new Color(LEVEL_COLOR[worst ? worst.level : 'none']);
  const d = (g.dams || []).filter((x) => x.net != null).sort((a, b) => Math.abs(b.net) - Math.abs(a.net))[0];
  if (d) { const dt = w.addText(d.code + ' ' + signed(d.net) + ' cfs'); dt.font = Font.monospacedSystemFont(12); dt.textColor = new Color(d.net > 0 ? C.fill : C.draft); }
  w.addSpacer();
  const newest = g.newest ? Date.parse(g.newest) : null, a = w.addText('data ' + (newest ? clock(newest) : '—'));
  a.font = Font.systemFont(9); a.textColor = new Color(!newest || Date.now() - newest > 30 * 60e3 ? C.old : C.dim);
  return w;
}
function worstGauge(g) { return (g.gauges || []).reduce((a, x) => (LEVELS.indexOf(x.level) > LEVELS.indexOf(a ? a.level : 'none') ? x : a), null); }
function newWidget() {
  const w = new ListWidget(); w.backgroundColor = new Color(C.bg); w.url = SITE; w.setPadding(12, 14, 12, 14);
  w.refreshAfterDate = new Date(Date.now() + 15 * 60e3);
  return w;
}

async function build() {
  const g = await getJSON('glance.json');
  const fam = config.widgetFamily || 'large';
  // the 72 h rain comes from the hourly model file (as on the site); if it fails, glance.json's basin figures, no bars
  let models = null; try { models = await getJSON('weather/models.json'); } catch (e) { models = null; }
  if (fam === 'small') return small(g, models, newWidget());
  const large = fam === 'large', w = newWidget();
  const head = w.addStack(); head.centerAlignContent();
  const t = head.addText('Willamette'); t.font = Font.boldSystemFont(13); t.textColor = new Color(C.text);
  head.addSpacer();
  const newest = g.newest ? Date.parse(g.newest) : null, old = !newest || Date.now() - newest > 30 * 60e3;
  const age = head.addText('data ' + (newest ? clock(newest) : '—')); age.font = Font.systemFont(10); age.textColor = new Color(old ? C.old : C.dim);
  w.addSpacer(6);

  // rain + worst river side by side
  const row = w.addStack(); row.topAlignContent();
  const rc = row.addStack(); rc.layoutVertically();
  const r = rain72(models, g);
  const rl = rc.addText('72 h rain'); rl.font = Font.systemFont(10); rl.textColor = new Color(C.dim);
  const rv = rc.addText((r.total == null ? '—' : fmt(r.total, 2)) + ' in'); rv.font = Font.boldMonospacedSystemFont(20); rv.textColor = new Color(C.text);
  if (r.bars.length) { const im = rc.addImage(barsImage(r.bars, 120, 18)); im.imageSize = new Size(120, 18); }
  row.addSpacer();
  const wc = row.addStack(); wc.layoutVertically();
  const worst = worstGauge(g);
  const wl = wc.addText('Rivers'); wl.font = Font.systemFont(10); wl.textColor = new Color(C.dim);
  const wv = wc.addText(worst ? LEVEL_NAME[worst.level] : 'Normal'); wv.font = Font.boldSystemFont(15); wv.textColor = new Color(LEVEL_COLOR[worst ? worst.level : 'none']);
  if (worst) { const wn = wc.addText(worst.name.replace(/^(Willamette|McKenzie|Santiam) (at|near) /, '')); wn.font = Font.systemFont(11); wn.textColor = new Color(C.text); }
  const al = g.alerts && g.alerts.active; if (al) { const a = wc.addText(al + ' NWS alert' + (al > 1 ? 's' : '')); a.font = Font.systemFont(11); a.textColor = new Color('#ffc24a'); }
  w.addSpacer(8);

  // dams moving most: |net| (cfs)
  const dl = w.addText('Filling / drafting most · net cfs'); dl.font = Font.systemFont(10); dl.textColor = new Color(C.dim);
  w.addSpacer(2);
  const dams = (g.dams || []).filter((d) => d.net != null).sort((a, b) => Math.abs(b.net) - Math.abs(a.net)).slice(0, large ? 8 : 3);
  const grid = w.addStack(); grid.layoutVertically();
  for (let i = 0; i < dams.length; i += 2) {
    const line = grid.addStack();
    [dams[i], dams[i + 1]].forEach((d, k) => {
      if (!d) return;
      const c = line.addStack(); c.size = new Size(large ? 150 : 140, 0);   // 0 = height follows the text
      const code = c.addText(d.code + ' '); code.font = Font.boldMonospacedSystemFont(13); code.textColor = new Color(C.text);
      const v = c.addText(signed(d.net) + ' cfs'); v.font = Font.monospacedSystemFont(13); v.textColor = new Color(d.net > 0 ? C.fill : C.draft);
      if (k === 0) line.addSpacer(8);
    });
    grid.addSpacer(2);
  }
  if (large && g.schedule && g.schedule.length) {
    w.addSpacer(6);
    const sl = w.addText('Schedule: ' + g.schedule.slice(0, 4).map((s) => s.code + ' ' + fmt(s.from) + '→' + fmt(s.to)).join(' · '));
    sl.font = Font.systemFont(11); sl.textColor = new Color(C.dim);
  }
  w.addSpacer();
  return w;
}

let widget;
try { widget = await build(); } catch (e) {
  // show what failed, so it can be reported ("glance.json: HTTP 404", a timeout, …); retry sooner
  widget = newWidget(); widget.refreshAfterDate = new Date(Date.now() + 5 * 60e3);
  const t = widget.addText('Willamette: data unavailable'); t.textColor = new Color(C.text); t.font = Font.boldSystemFont(12);
  widget.addSpacer(4);
  const m = widget.addText(String(e && e.message ? e.message : e).slice(0, 160)); m.textColor = new Color(C.dim); m.font = Font.systemFont(10);
}
if (config.runsInWidget) Script.setWidget(widget);
else if (config.widgetFamily === 'small') await widget.presentSmall();
else if (config.widgetFamily === 'medium') await widget.presentMedium();
else await widget.presentLarge();
Script.complete();

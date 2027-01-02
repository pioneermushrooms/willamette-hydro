# Previews

## Scorecard (branch `claude/ui-scorecards`, on `claude/schedule-scorecards`; for review)

| | |
|---|---|
| 2015 (deficit) | ![](scorecard-2015.png) |
| 2021 | ![](scorecard-2021.png) |
| 2026 (to date) | ![](scorecard-2026.png) |
| 2021, phone (code column sticky; table scrolls sideways) | ![](scorecard-phone.png) |

- **Route:** new, **#/scorecard**, after Schedule.
- **Year chips:** 2015–2026; dry years (deficit / insufficient) in amber text.
- **Table:** one projects × metrics table, grouped by basin.
  - Columns: Pool in band %, Refill May 15 (ft below rule), Minimum met %, Ramp breaches, Temp rule met %, Peak release cfs (information).
  - Values turn amber when among that project's worst third of its own years.
  - Tooltips: the detail (worst event, n) and the rank, e.g. "Rank 11 of 12 years".
  - Under four headers, a sparkline of the yearly median across projects, with the chosen year marked.
  - LOP / GPR / DET ramps show "no limit".
- **Below the table:** Salem / Albany / Salem 7-day minimum met and May 15 storage; the grading caveat; the year's notes (folded).
## What-if on Compare (branch `claude/ui-whatif`, on `claude/data-routing`, for review)

| | |
|---|---|
| Dexter +500 cfs from 16:00: the dam's control row; Harrisburg and Jasper dashed with one note each; Eugene listed as off screen | ![](whatif-compare.png) |
| Foster +500 cfs (Santiam, rough): Waterloo, Jefferson, Salem in the row (no Santiam gauge panels on Compare) | ![](whatif-compare-santiam.png) |
| Phone | ![](whatif-compare-phone.png) |

- **"What if"** appears on dams whose paths are modelled (js/routing.js): Lookout Point / Dexter, Fall Creek; Cottage Grove / Dorena, Cougar / Blue River and the Santiam (Big Cliff / Foster, with Detroit / Green Peter through them) marked "rough". It is not offered on Hills Creek or Fern Ridge.
- **One control row:** ± (change by) or = (new release) cfs, from an hour, ramped at the published limits (js/gate-context.js rampTime through the gauge rating, including the daily caps), ✕ to close. Not remembered.
- **River panels below the dam:** one faint dashed line (latest flow + routed change; stage for stage-only gauges) and one note, "what-if +500 cfs · +0.30 ft by 20:00".
  - Affected gauges not on screen are listed in the control row.
- Mock data: Eugene / Vida / Coburg have no data in the mock, so no line there.

## Schedule: twice-weekly issue (branch `claude/ui-schedule-weekly`, for review)

Mock issue, Mon Dec 14, revised Wed for GPR and FOS; the page is viewed on Wed Dec 16.

| | |
|---|---|
| Wide | ![](schedule-weekly.png) |
| Phone | ![](schedule-weekly-phone.png) |

- **Header:** "Issued Mon Dec 14 · next Thu Dec 17 · revised Wed (GPR, FOS)". The revision is amber, with the reasons on hover or tap (data/schedule/issue.json, else the day file's `schedule.issue`).
- **Change list:** one block per day of the cover. Today is outlined, past days are dimmed, and days without changes say "no changes".
  - Each change on one line: "LOP 06:00–09:30 · 1,300 → 2,000 cfs".
  - Revised projects are amber from the revision day.
  - The list sits above the project table, which keeps its grades, minimums, caps and links.
- **12:00 check:** "noon: watch" (plain) or "noon: revised" (amber, reason on hover) in the row. The header reads "12:00 check: 2 revised · 1 watch".
- **Phone:** past days fold into one line, "Mon–Tue: 5 changes ▸", which opens them.

## Tools page organized (branch `claude/ui-tools-org`, for review)

| | |
|---|---|
| Wide: Release · River · Volume left, Pool right | ![](tools-org-wide.png) |
| Phone: Release, Pool open; River, Volume collapsed | ![](tools-org-phone.png) |

Built as in the mockups below:
- **Site picker:** two lines.
- **One pool field** in the now line feeds every card. A typed value shows amber with a "live …" button to go back.
- **Spillway (free)** is the gate card's last tab.
- **Sections:** Release, River, Volume, Pool. They are collapsible and remembered per browser; on a phone River and Volume start closed.
- **Layout:** two columns from 1,100 px; one column below, with Pool right after Release.
- **Saved date:** "ratings saved …" appears once, in the now line.
- **Planner cards:** shorter (no empty "More inputs" row).
- **Merged in:**
  - `claude/schedule-timed-ramps`: the planner's ramp wording;
  - `claude/data-inflow-smooth`: the board's inflow and net at Big Cliff (12-h median) and Dorena (6-h mass balance) use the smoothed value, with tooltip "smoothed (…)" and the latest reading. A Docs line explains negative summer inflow at Fern Ridge and Cottage Grove.

## Mockups (design only, branch `claude/ui-tools-org`): Tools organization and What-if

Built by rearranging the real rendered page (mock data); dashed purple outlines mark what changes.

| | |
|---|---|
| Tools now (wide) | ![](mock-tools-now-wide.png) |
| Tools proposed (wide): sections Release · River · Volume (left), Pool (right) | ![](mock-tools-org-wide.png) |
| Tools now (phone, two halves) | ![](mock-tools-now-phone.png) |
| Tools proposed (phone): Release and Pool open, River and Volume collapsed | ![](mock-tools-org-phone.png) |
| What-if on Compare: one control on the dam, one dashed line + one note per downstream panel | ![](mock-whatif-compare.png) |

**Tools plan**
1. Site picker from eleven lines to two: "Dams" grouped by basin with small labels, then "Gauges".
2. One pool field in the Now line feeds every card. The three "Pool (ft)" inputs go.
   "Saved Dec 4" goes once in the Now line, and only when a saved copy is in use.
3. Free spillway becomes the gate card's last outlet tab, "Spillway (free)", so there is one card per release structure. The separate card goes.
4. Sections by objective, with compact headings and a one-line subtitle, collapsible and remembered per browser.
   On a phone, River and Volume start collapsed.
   - **Release:** gate ↔ flow, with Match, Max and gage change/ramp.
   - **Pool:** storage, level at a time, target by a time.
   - **River:** gauge stage ↔ flow.
   - **Volume:** volume · flow · time.
5. Wide screens get two columns: Release / River / Volume on the left, Pool on the right, cards full column width.
   Columns stack with no ragged gaps; the grid rows that leave dead space today go.
6. Planner cards: the 44-px "More inputs" row shrinks to a text line, and buttons sit right under the inputs.
   Phone page height: 5,650 → 4,060 px.

**What-if plan** (needs the schedule session's routing model)
- **Where:** a small "What if" toggle in a dam panel's header on Compare. Later the same control can sit under the Tools Release section.
- **Control:** one slim row: ± or = release (cfs), from a time, ramped at the published limit, ✕ to close. One what-if at a time.
- **Downstream panels:** the river panels below that dam get one faint dashed purple line from now, shifted by travel time.
  The header gets one note, "what-if Δ +500 cfs · +0.42 ft by 18:00". Panels it doesn't reach are unchanged.
- **Persistence:** not remembered across visits, and nothing changes on the Overview.
## Alerts page: forecast alerts (branch `claude/ui-alerts-brief`, with the morning brief row below)
| Dams table, Pool forecast columns (scrolled right) | ![](alerts-forecast-cols.png) |
| Mainstem forecast row under Flood forecasts, brief row below | ![](alerts-forecast-mainstem.png) |
- **Pool forecast** (`poolfc`, `claude/data-alerts-forecast`):
  - On · within h (6–120) · when (line / band) · "~1.5 · 22%": alerts a month and false-alarm share from data/alerts/forecast-backtest.json for that hours / confidence.
  - "≈" marks the nearest run with the same confidence. The tooltip adds "warned of 12 of 15 crossings".
  - Dexter and Big Cliff show "—" (power pools).
- **Mainstem forecast:** one row, "Salem / Albany forecast below their minimum within [5] days" (`mainstemFc`), validated (days 1–10).
- Preview edits: LOP line, GPR 48 h (≈ 36 h run), FOS on, mainstem on 3 days.
## Alerts page: morning brief row (branch `claude/ui-alerts-brief`, for review)
| Wide: one row under Flood forecasts | ![](alerts-brief-wide.png) |
| Phone | ![](alerts-brief-phone.png) |
- Reads and writes `brief` in data/alerts/config.json (`claude/data-brief`): On, hour (00:00–17:00 Pacific; the
  brief is never sent after 18:00), six line chips numbered in send order, and the pool thresholds (off target ft,
  moving ft/day). Switching a line on adds it last; off removes it. Greyed when the brief is off.
- Same rules as scripts/brief.js normalizeBrief: a file without `brief` shows the defaults; bad values block saving.
- Preview: Releases switched off and on again (now line 5), Crests off, 05:00, pools > 3 ft (3 unsaved changes).

## Water temperature: 2025 TMDL rule (branch `claude/ui-temp-surrogate`, for review)

Mock live data built from the real 2026 USGS daily values (data/temptargets/surrogate-2026.json.gz), 20 Jul and 10 Oct 2026.

| | |
|---|---|
| Board, July | ![](temp-tsur-board-jul.png) |
| Board, October | ![](temp-tsur-board-oct.png) |
| Hills Creek strip, July / October: dashed = inflow 7DADM + allowance | ![](temp-tsur-strip-hills-creek-jul.png) ![](temp-tsur-strip-hills-creek-oct.png) |
| Cougar strip, July / October: agency band, unchanged | ![](temp-tsur-strip-cougar-jul.png) ![](temp-tsur-strip-cougar-oct.png) |
| Fern Ridge strip, October: USGS's stuck −0.1 °C (2–14 Oct) dropped, drawn as a gap; the last real reading is marked old | ![](temp-tsur-strip-fern-ridge-oct.png) |
| Schedule Temp Δ°C with the 2025 TMDL grades (scores to 25 Nov): Hills Creek +5.0, Green Peter +4.4 | ![](temp-schedule-surrogate.png) |

- **TMDL-only dams** (HCR, LOP, DEX, COT, DOR, BLU, FRN, GPR): Temp cell shaded by the release 7DADM above the inflow
  7DADM + allowance (same (Δ/3)² tint, never red), in the dam's season. Tooltip: "Release 7DADM 17.5 °C vs inflow
  11.5 + 0.06 → +5.9 °C (ODEQ 2025 TMDL)" and "Reach limit 13 °C (spawning to May 15)". Plain out of season or with
  fewer than 7 days of data. Lookout Point now reads its own release gauge (14149011).
- **Agency-band dams** (DET/BCL, CGR, FOS, FAL): band unchanged; the TMDL comparison and the reach limit are extra tooltip lines.
- Schedule Temp Δ°C: TMDL dams graded on the 2025 rule ("release 7DADM … above inflow + allowance", warm only).
- The superseded 2006 TMDL numbers are no longer shown anywhere (board, trend band, past years, Schedule Temp Δ°C);
  only the Docs page mentions them.
- Live: the 29 release / inflow gauges are in the USGS batch (water temperature and flow).

## Rule changes: 2026 WFOP (branch `claude/ui-rule-changes`, for review)

| | |
|---|---|
| Tools (HCR): one-time notice, "2026" tag beside the cited table, opened | ![](rule-changes-tools.png) |
| Tools (CGR) max down: tag beside WFOP 2026 Table MCK-2 | ![](rule-changes-cgr.png) |
| Schedule rows HCR and FOS: tag on the Ramp and the new Maximum lines | ![](rule-changes-schedule.png) |
| Docs → Rule changes (`#/docs/changes`) | ![](rule-changes-docs.png) |

- **Tag:** a small amber "2026" right after the WFOP table link wherever a changed project's rule is cited (Tools ramp
  line and Max line; Schedule row Ramp and Maximum). Grey where nothing changed is used here (DEX, BCL). Hover (mouse)
  or tap shows "Changed 23 Feb 2026", each change from → to, used-here ones first, the new table link and "All rule
  changes".
- **Docs → Rule changes:** one table of every change from js/ramps.js CHANGES: project, table, change, from, to,
  effective date, source link; "Used here" rows first, marked amber.
- **Notice:** one line above Tools, "Ramp tables updated to the 2026 WFOP (from 23 Feb 2026) · what changed", with ×;
  dismissed once per browser (localStorage).
- Schedule rows also show the new seasonal maximum (`cap`) with its link.

## Gate card: Max up / Max down (branch `claude/ui-cite-links`, for review)

| | |
|---|---|
| BLU max up / max down (top), CGR max up / max down (bottom), daytime | ![](gate-max.png) |

- **Max up / Max down** set the largest release change allowed in the next hour from the current release, and solve
  the gate opening for it: "Max down (1 h): 300 → 241 cfs → 1 gate at 0.65 ft".
- The limit, from js/ramps.js at the current time of day:
  - A ft/hr gauge limit is converted to the flow that moves the gauge below the dam by exactly that much at its current
    stage (USGS rating).
  - cfs/hr rules are used as published, and down is never more than 50 % in an hour.
  - Then come the daily caps (ft or % per 24 h), the BiOp minimum (down) and full open of the outlet as set (up).
- The binding limit is named, with its source link: "limit: 0.2 ft/hr (≈ 59 cfs) day · WFOP 2025 MCK-3 ↗ · night rate
  100 cfs/hr from 16:30", "limited by the minimum 1,350 cfs · 2024 BiOp Table 2.3-5 ↗" or "limited by full open".
- Peaking dams (LOP, GPR, DET): js/ramps.js gives them no limit of their own, so the line reads "No ramp limit here
  (re-regulated by Dexter)", capped only by the minimum or full open.

## Citation links (branch `claude/ui-cite-links`, for review)

| | |
|---|---|
| Amber lines: ramp limit exceeded, below the BiOp minimum, each ending with its source link | ![](cite-amber.png) |
| Gate card "i" popover with source links, and the inline link after the ramp line | ![](cite-popover.png) |
| The whole Tools page (BLU) | ![](cite-tools-blu.png) |
| Schedule: water-supply designation, Methods (minimum flows, mainstem minimums, SEIS 2-12) | ![](cite-schedule.png) |
| Water-temperature strip: target key with its sources (CGR, August) | ![](cite-temp-strip.png) |

- **Amber warnings first:**
  - the below-minimum line reads "Below BiOp minimum 50 cfs (from Nov 15) · 2024 BiOp Table 2.3-5 ↗";
  - the ramp line ends with its table, "· WFOP 2025 MCK-3 ↗";
  - the planner's "below min outflow" badge adds "1,440 cfs (from Nov 15) · 2024 BiOp Table 2.3-5 ↗".
  - The citation is always shown, as links to the documents.
- The "i" on every Tools card (rating cards and planner cards) is now a click/tap popover that can hold links. One is
  open at a time; Esc or a click outside closes it.
- Real source links: `srcLinks: [{ text, url }]` from js/minflows.js, js/ramps.js (LINKS), js/wateryear.js and
  js/temptargets.js (urls with `#page=` of the table). Several links render "·"-separated, each opening in a new tab:
  - in the gate and planner popovers: ramp limits and minimum flow;
  - inline after the gate card's ramp line, the Max line and the minimum-flow note ("WFOP 2025 Table MCK-3 ↗ · SEIS
    App. A Tables 2-15–2-17 ↗");
  - after the planner's minimum-outflow hint and badge;
  - Schedule: Methods (BiOp Tables 2.3-5 / 2.3-3, House Doc 531 via WBR, SEIS App. A Table 2-12), each row's minimum,
    and "SEIS 2-12 ↗" after the water-supply designation;
  - trend: the water-temperature strip gets a dashed "target (metric) · source ↗" key; the main-chart legend links it too.
- The gauge card links its USGS site.
- Without a url the citation stays plain text, as before.

## Tools page (branch `claude/ui-tools`, for review)

One page replaces Tables and Calculator (`#/tables`, `#/calc` → `#/tools`). Mocked live data; ratings from the saved
copies in `data/ref/` (hence "saved Dec 4").

| | |
|---|---|
| LOP: Match inflow, gate graph and gauge table open | ![](tools-lop.png) |
| BLU: gage change, ramp limit and time under the gate answer | ![](tools-blu.png) |
| A river gauge (Jasper): only the gauge card | ![](tools-gauge.png) |
| Planner cards after running (target by a time expanded) | ![](tools-planner.png) |
| Phone | ![](tools-phone.png) |

- **Site picker:** text buttons, valley → river → dams · gauges. The pick is remembered and bookmarkable
  (`#/tools?s=BLU`).
- **Now line:** in (6-h avg), out, net, pool, rule, time; stale values purple.
- **Cards:** pool ↔ storage (+ area); gate opening ↔ flow (structures, gates, Match inflow / Use current out, gage
  change, ramp limit and time, minimum flow); spillway free flow; gauge stage ↔ flow (the gauge below the dam or a
  river gauge); level at a time; target by a time (with When?); volume · flow · time.
- Each card shows one answer; Show graph / Show table (with CSV) expand inside it. Sources are in the "i" tooltip
  (including "powerhouse flow not published, so all flow is assumed through the outlet"), and offline cards carry a
  "saved <date>" tag.
- Planner cards: primary inputs on the card, the rest under "More inputs"; results answer first, details under "Show
  graph · table".
- Retired: the paged 50-row tables, the flow-vs-elevation-by-opening view and the separate rating-type tabs.

## Hover tweaks (branch `claude/ui-hover-tweaks`, for review)

| | |
|---|---|
| Trend recorder hover: the ft/hr + net box sits beside the pool dot, opposite its labels | ![](hover-trend.png) |
| Trend recorder near the right edge (forecast zone): the box moves below the labels, inside the plot | ![](hover-trend-fc.png) |
| Trend recorder at rest (cursor off the charts): dimmer line at the latest reading, current values | ![](hover-trend-rest.png) |
| Compare hover: "cfs in" / "cfs out" labels | ![](hover-compare4.png) |
| Compare at rest: each panel at its own latest reading, headers current | ![](hover-compare4-rest.png) |

- Off the charts (cursor leaves the plot area or the page, touch ends, keyboard focus leaves), the cursor rests at the
  latest reading ("now"):
  - The line is dimmer.
  - The dots and labels show the current values, and the trend recorder's box shows the current ft/hr and net.
  - Compare puts each panel at its own latest reading, and the headers show current values.
  - At rest, Compare hides its right-edge values (the labels carry them).
- The trend recorder's box (ft/hr, net cfs) sits beside the pool dot, on the side away from the value labels. Without
  room it moves below (or above) the labels. It is always inside the plot.
- Inflow and outflow labels read "1,913 cfs in" / "1,300 cfs out" on both pages.
- Compare panels have a time tag ("Thu 14:15") on the time axis at the crosshair, as on the trend recorder. Both
  show the hovered time, or at rest the latest reading's time, dimmer. It stays inside the panel and scales with fit-to-window.
- Trend recorder strips have no hover box, except for a temperature target band, which no dot shows.

## Alert settings page (branch `claude/ui-alerts-setup`, for review)

Desktop uses data's real config.json and backtest.json (branch `claude/data-alerts-v2`), with a mocked GitHub API. Hills Creek net flow was set with the suggestion button (≤2). Edits shown: LOP release
cfs 300, LOP net flow on, McKenzie rain off, Eugene flood from Minor, default net-change hours 4, DET 900 % (refused,
red).

| | |
|---|---|
| Desktop, with edits (5 unsaved) | ![](alerts-desktop.png) |
| After Save to GitHub | ![](alerts-saved.png) |
| Phone, no token yet | ![](alerts-phone.png) |

- `#/alerts` (nav: Alerts) has one row per project, grouped Willamette / Santiam, with a Defaults row on top. Columns:
  - Release change: on, %, cfs, avg h
  - Net flow: on, ± cfs, hold h, avg h
  - Net flow change: on, cfs/h, over h, avg h
  - "avg h" compares averages over that many hours: 24 smooths the hourly peaking at LOP, GPR and DET.
  - Rain basins and NWS flood gauges are in two smaller tables, each with its own Defaults row.
- A value a site inherits is greyed and dashed; one it sets is normal, with ↺ to go back to the defaults. Changing a
  default drops overrides that now equal it. The file only lists real differences.
- "~/mo" shows alerts a month at that setting, from data/alerts/backtest.json (dams only; there is no backtest for rain
  or flood). ≈ means interpolated between the backtest's thresholds. On net flow, the tooltip gives the share of alerts
  that faded within 3 h.
- Each threshold's tooltip gives the backtest's suggested value.
- "≤2" (on the hovered row; always on touch screens) applies the backtest's suggestion (the lowest threshold at ≤ 2
  alerts a month), when it differs.
- Last alerts: the newest 20 sent alerts from data/alerts/state.json.
- Save to GitHub:
  - Uses a fine-grained token (this repo only, Contents: Read and write), pasted once and kept only in this browser's
    localStorage. "Forget token" removes it. It is sent only to api.github.com and never logged.
  - Validates first, then commits data/alerts/config.json to main ("Alert settings (from setup page)") with the
    file's sha.
  - If the file changed on GitHub meanwhile (or GitHub reports a sha conflict), the page re-applies the edits to the
    newer file and asks to check and save again. Tested.
- Fallbacks: Copy settings (the JSON) and "Edit file on GitHub".
- The saved file still has release.pct / cfs at the top level, so today's alerts.js keeps working until it reads the
  new defaults.

## Hover dots (branch `claude/ui-hover-dots`, for review)

| | |
|---|---|
| Compare, 4 sites, cursor in the past (all panels at once) | ![](hover-compare4.png) |
| Compare, cursor in the forecast zone (dots on the forecast lines) | ![](hover-compare4-fc.png) |
| Compare, phone (tap or drag) | ![](hover-compare-phone.png) |
| Trend recorder, desktop | ![](hover-trend.png) |
| Trend recorder, forecast zone | ![](hover-trend-fc.png) |
| Trend recorder, phone | ![](hover-trend-phone.png) |

- At the cursor time, every line gets a dot, with its value beside it in the line's colour.
  - Lines covered: pool, pool forecast, NWS forecast, rule curve / target, inflow, outflow, river flow, stage.
  - Rain: the bar under the cursor is highlighted and labelled. No label when there is no rain.
  - Units: ft on the pool; cfs once per flow strip, on its top value.
- Labels sit right of the dot and flip left near the right edge. Labels too close together are spread apart (the
  existing `teacupCore.spreadLabels`). Dark halo; text scales with the fit-to-window size.
- Values follow the existing crosshair rules:
  - Readings snap to the nearest one (dot on that reading).
  - Forecasts and targets interpolate.
  - No dot where a line has no data near the cursor. Past "now", the dots move to the forecast lines.
- Trend recorder: the readout boxes are unchanged; each value also sits right beside its dot. The strip box now opens
  to the left of the cursor so it doesn't cover the labels.
- Input: mouse, touch (Compare now also responds to a tap, not only a drag) and arrow keys. On a move, only the small dot
  group is rewritten, and only when its content changes.

## Compare: fit to window, per-window setups, kiosk (branch `claude/ui-compare-fit`, for review)

Same mock as below. Full browser windows at 1×.

| | |
|---|---|
| 1920×1080, 1 site | ![](compare-fit-hd1.png) |
| 1920×1080, 2 sites (one per section: running on, section name on the panel) | ![](compare-fit-hd2.png) |
| 1920×1080, 4 sites (2×2) | ![](compare-fit-hd4.png) |
| 1920×1080, 6 sites (3×2) | ![](compare-fit-hd6.png) |
| 2560×1440, 1 site | ![](compare-fit-qhd1.png) |
| Kiosk (⛶), 1920×1080, 4 sites | ![](compare-fit-kiosk4.png) |

- **Fit window** (on by default; toggle in the controls): the selected panels fill the window with no page scroll.
  - Columns × rows are chosen from the window's shape and the site count: 1 site fills the window; 2 go side by side on
    a wide window and stack on a tall one; 4 make 2×2; 6 make 3×2.
  - Sections keep compact headings. When starting each section on a new row would waste a lot of space (e.g. 2 sites in
    2 sections), the panels run on, and the section name sits as a small tag on the section's first panel.
  - The pool chart takes most of the extra height; the flow and rain strips grow a little.
  - Text and margins scale with the panel from 1× up to 1.6× (capped). Header cells that no longer fit drop out by
    priority.
  - Below 220 px per panel (e.g. all 20 sites on 1080p) it falls back to the scrolling grid.
  - Re-fits on window resize (debounced) and on entering or leaving full screen.
  - The page width cap is lifted, and the footer is hidden.
- **Per-window setups:** the URL holds everything: `#/compare?s=LOP,DET&r=7d&sc=same&cfs=0&fit=1` (plus `&k=1` for
  kiosk).
  - A bookmark per monitor reopens that window's view.
  - Without URL options, the view falls back to this tab's sessionStorage, then localStorage. A second window doesn't
    change the first (tested with two windows).
- **Kiosk (⛶,** right end of the legend line): hides the page header, nav, site chips and controls, keeps the one legend
  line, and asks for browser full screen. Esc (leaving full screen) or ⛶ brings everything back. Tooltip: "Full
  screen, charts only (F11 also works)".

## Compare, for live monitoring (branch `claude/ui-compare-2`, for review)

Mock: pools with different rates (LOP −0.12 ft/hr, GPR +0.08, DET +0.05, others slow), release steps at LOP (1,300 → 3,000)
and GPR (1,200 → 800), rain on the way, a flow peak at the gauges. Range 3 d.

| | |
|---|---|
| 4 sites, same span (default) | ![](compare2-four.png) |
| 4 sites, fit each | ![](compare2-four-fit.png) |
| 9 sites (3 columns) | ![](compare2-nine.png) |
| All dams (13) | ![](compare2-all.png) |
| 4 sites across the groups (LOP, CGR, DET, Jasper) | ![](compare2-mixed4.png) |
| All dams + all gauges (20), grouped | ![](compare2-allboth.png) |
| Phone (the 4th panel draws when scrolled into view) | ![](compare2-phone.png) |

- **Groups:** panels sit in three sections, Willamette (HCR … FRN), Santiam (DET, BCL, GPR, FOS) and Rivers, in basin
  order. Each section has a full-width heading. All sections use the same column count, so the grid stays aligned.
  - The site chips use the same groups, each with its own "All".
- **Name colour = the map light:** the legend reads "Name: ● OK ● Off rule curve ● Stale data ● No data". The name's
  tooltip gives the status in a few words, e.g. "Off target: 51.2 ft below".
- **Sites:** no limit. "All dams" and "All gauges" add or remove a whole set. Grid by count: 1–8 sites in 2 columns,
  9 or more in 3, one column on a phone. Panels fill the width.
- **Header, stable:** the name (in the board's status colour) and the age of the latest reading (purple when stale) on
  one line. Below it, one fixed row of values: Pool · vs tgt · ft/hr · Net · Out · In · +24 h · Rain.
  - Cells are tabular and fixed-width and never wrap. Narrower panels drop the later cells by panel width (container
    queries), not by content, so nothing moves as values change.
  - Under the crosshair the row shows the values at that time.
- **Scales:**
  - "Same span" (default): every pool panel shows the same number of feet, the largest any shown panel needs, centred
    on its own data. Equal slopes are equal ft/hr.
  - "Fit each" restores per-panel fit.
  - Rain uses one in/h scale for all panels; "Shared cfs" puts every flow strip on one scale.
- **Actionable:**
  - The governing target (injunction / IRRM target, else the rule curve, as on the board) is drawn dashed, or shown as
    "RULE 819.6 ft ↑" at the edge when out of range.
  - "vs tgt" turns amber more than 10 ft off (the board's threshold) and red when the pool crossed it in the last 24 h.
  - ft/hr turns amber when well above the panel's usual rate (2× the median 6-h slope in the window).
  - Net cfs: + filling, − drafting.
  - A dot and value mark the latest pool; the latest inflow / outflow values sit at the strip ends.
  - ▲▼ ticks mark release changes on the outflow, using the alert rule (≥ 50 cfs and ≥ 20 %). Hover for "Release 1,300
    → 3,000 cfs, 14:00".
  - The pool forecast stays (dashed + band), plus a "+24 h" value.
- **Smooth:** the 3-min poll recomputes and redraws only the panels on screen and updates the header text in place,
  with no re-layout. Measured in the mock: 4 panels 6–12 ms, 13 panels ~20 ms, 20 panels ~31 ms.
  - Page ready with "All dams": ~4.9 s, nearly all of it the Overview's own first data load (the same with 4 panels).
  - 30 d fetches only for panels on screen and caches them for 30 min.

## Past years: water temperature, gage height, water-supply class (branch `claude/ui-pastyears-metrics`, for review)

Mock: Detroit, with seasonal USGS daily values for 2024–2026 (lake level, water temperature below Big Cliff) and the
real CWMS temperature-target levels (fixture). Before = origin/main.

| Before | After (desktop) | After (phone) |
|---|---|---|
| ![](pastyears-wq-desktop-before.png) | ![](pastyears-wq-desktop-after.png) | ![](pastyears-wq-phone-after.png) |

- **New chip "Water temp · gage height"** under "Below chart", beside "Inflow · outflow · rain". It is off by default
  and remembered per browser. It adds two strips with one USGS daily request per year.
  - **Water temp below dam (°F)**, each year in its own colour, with the target dashed for the reference year: the
    agency band (lo and hi), or the TMDL hi only.
  - **Gage height below dam (ft).** Dams that release into a pool (Detroit, Lookout Point, Green Peter) say "No gage
    below … (it releases into a pool)".
- **Water-supply class**: shown after each year in the legend, e.g. "2026 · insufficient" (amber for insufficient /
  deficit), from data/schedule/wateryear.json (1975–2026, merged from `claude/schedule-wy-backfill`).
- **More chips**, each off by default and remembered per browser, using the data sessions' new sources (merged):
  - **Turbidity** (FNU, daily median): only at dams with a turbidity gauge (Hills Creek, Dexter, Cougar).
  - **Release est.** at Lookout Point / **Inflow est.** at Dexter: one strip, "Est − USACE" in cfs (daily mean, with a
    zero line), from data/outflowest/YYYY.json (2015–2026). The Lookout Point preview shows 2016, 2018 and 2026.
  - **Snowpack** (SWE, in): SNOTEL basin mean for the stations standing for that basin, one AWDB request per year.

| Lookout Point, 2016 / 2018 / 2026 (release Est − USACE, snowpack) | Dexter (gage height, turbidity, inflow Est − USACE, snowpack) | Dexter, phone |
|---|---|---|
| ![](pastyears-lop-after.png) | ![](pastyears-dex-after.png) | ![](pastyears-dex-phone-after.png) |
## Compare view (branch `claude/ui-compare`, for review)
Mock: live CWMS pools and flows, a storm in the rain forecast, and a flow peak at Jasper. URL
`#/compare?s=DET,GPR,LOP,CGR,FOS,JASPER`, crosshair over the first panel.
| Desktop, 3 d | Phone (390 px) | One panel, 30 d |
| ![](compare-desktop.png) | ![](compare-phone.png) | ![](compare-30d-panel.png) |
- **Navigation:** a separate page, `#/compare`, with a Compare link in the top nav; the Overview is unchanged.
- **Sites:** chips for the 13 dams and the river gauges, up to 8 at once. The choice is kept in the URL (bookmarkable)
  and in the browser.
- **Range and legend:** 24 h / 3 d / 7 d / 30 d, with one shared legend.
- **Reservoir panel:** pool, with the rule curve (or "RULE 819.6 ft ↑" at the edge when out of range, as on the trend
  chart) and the pool forecast dashed with its band. Under it an inflow / outflow strip and basin rain (forecast faded).
  Each strip's top value and unit sit at the left margin, clear of the pool axis.
- **River panel:** flow, with the NWS action flow at the edge when out of range, and a gage-height strip.
- **Header:** labelled current values (Pool · vs rule · In · Out · Rain past 24 h → next 24 h). Under the crosshair it
  shows the values at that time.
- **Shared crosshair:** follows the mouse, touch, or ← → on a focused panel. The panel title opens the trend recorder.
- **Speed:** 24 h – 7 d use only data the Overview already loads and redraw on its 3-min poll. 30 d fetches per site,
  cached for 30 min. Panels draw at their own width, and only when on screen (the phone shot shows the lower two
  still waiting).
## Gate calculator on Reports & Tables (branch `claude/ui-gate-calc`, for review)
Real CWMS ratings (fetched with a temporary probe, seeded into the rating cache). Mocked pools: LOP 768.4 ft, CGR
1,560.2 ft, FRN 355.2 ft. Before = origin/main.
| | Before | After (desktop) | After (phone) |
|---|---|---|---|
| Lookout Point regulating outlets, 2 gates, 2,000 cfs | ![](gatecalc-lop-ro-desktop-before.png) | ![](gatecalc-lop-ro-desktop-after.png) | ![](gatecalc-lop-ro-phone-after.png) |
| Cougar regulating outlets, 2 gates, 3,000 cfs | ![](gatecalc-cgr-ro-desktop-before.png) | ![](gatecalc-cgr-ro-desktop-after.png) | |
| Fern Ridge sluice gate, 120 cfs | ![](gatecalc-frn-sluice-desktop-before.png) | ![](gatecalc-frn-sluice-desktop-after.png) | ![](gatecalc-frn-sluice-phone-after.png) |
- **Answer first.** Inputs: forebay elevation (current pool, editable; "Use current"), gates open, and either a target
  flow or an opening.
  - "Opening needed: **4.26 ft** per gate (2 gates) → 2,000 cfs", or the reverse, "2 gates at 3.4 ft → **N cfs**".
  - Under it: "Fully open (12.00 ft): 4,805 cfs with 2 gates". Above that: "Max at this elevation: N cfs with N gates
    fully open".
- **Rating basis**, stated in one line ("Rating is per gate. Lookout Point has 4 regulating outlets."):
  - The CWMS 2-D outlet ratings are per gate. CGR's 2-gate rating is exactly twice its 1-gate rating at 1,139 of 1,140
    points (one entry is off by 8 cfs), and CGR-RegOutlets equals the 1-gate rating. With n gates the flow is n × the
    per-gate rating, assuming equal openings. CGR's 2-gate rating is marked "Rating covers both gates", with no gate
    selector.
  - Gate counts come from the CWMS locations published for each gate (LOP-RO1…RO4, LOP-SB1…SB5, HCR 2 ROs / 4
    spillbays, DEX 7, GPR 2/2, CGR 2/2, FRN 4 ROs + 1 sluice, COT 3, DOR 5). The FRN spillway has no per-gate locations:
    "Gate count not published", with a number box.
  - The gate-opening series are catalogued in CWMS but publicly empty, so the per-gate basis could not be cross-checked
    against logged openings and outflow.
- **Chart (flipped):** at the chosen elevation, total flow vs opening per gate. One line per gate count (numbered; the
  chosen count bold), the target flow dashed, the answer marked.
- **Table (flipped):** rows = published openings; columns = total flow for 1…N gates. It scrolls to the row nearest the
  answer. "CSV (raw rating)" keeps the full rating.
- **Old view:** the flow-vs-elevation-by-opening view stays behind a "Flow vs elevation, by opening" chip.
- Storage and USGS ratings are unchanged.

## Pool forecast on the trend chart (branch `claude/ui-pool-forecast`, on `claude/schedule-pool-forecast`)

Mock: CWMS pool, release and inflow; approximate elevation–storage tables; Open-Meteo rain; the repo's NWRFC file.
Storm: 3.2 in of rain over 36 h with the freezing level at 7,900 ft (sent in ft, as the real API does), and the NWRFC file hidden so the rain model drives the
forecast. Before = origin/main.

| | Before | After |
|---|---|---|
| Detroit, 24 h + 3 d | ![](poolfc-det-24h-desktop-before.png) | ![](poolfc-det-24h-desktop-after.png) |
| Detroit, 7 d + 3 d | ![](poolfc-det-7d-desktop-before.png) | ![](poolfc-det-7d-desktop-after.png) |
| Lookout Point, 24 h + 3 d | ![](poolfc-lop-24h-desktop-before.png) | ![](poolfc-lop-24h-desktop-after.png) |
| Lookout Point, 7 d + 3 d | ![](poolfc-lop-7d-desktop-before.png) | ![](poolfc-lop-7d-desktop-after.png) |
| Foster, 24-h horizon (winter) | ![](poolfc-fos-24h-desktop-before.png) | ![](poolfc-fos-24h-desktop-after.png) |
| Storm: Detroit / Lookout Point | | ![](poolfc-det-24h-storm-after.png) ![](poolfc-lop-24h-storm-after.png) |
| August (dry season: current trend), Detroit / Lookout Point | | ![](poolfc-det-24h-aug-after.png) ![](poolfc-lop-24h-aug-after.png) |
| Phone, Detroit | ![](poolfc-det-24h-phone-before.png) | ![](poolfc-det-24h-phone-after.png) |

- **Line and band**: a dashed cyan line (like the NWS river forecast) with a light lo–hi band, from the last pool
  reading to the project's horizon inside the forecast zone (Foster stops at 24 h).
- **Scale**: the line counts as data. The band joins only if it leaves the data a third of the height; otherwise it is
  clipped (Detroit on a calm day).
- **Legend**: the model's own basis text, e.g. "Pool forecast · current trend", "Pool forecast · current trend, then
  holds 1,300 cfs · rain outlook" or "Pool forecast · holds 1,300 cfs · NWRFC inflow 13:00" (+ "· snowmelt incl." on the
  rain model). The NOW label reads "NOW · POOL FORECAST →".
- **Stats**: "Pool +24 h 1,450.6 ft 1,449.1–1,451.4" and "Pool +72 h …". Hovering them shows the rain-model split, e.g.
  "Rain +0.6 ft · base inflow +1.1 ft", or "Inflow: NWRFC forecast"; nothing on a trend-only line.
- **Readout right of NOW**: "pool forecast 1,452.0 ft 1,450.6–1,453.0", or "beyond the pool forecast".
- **Inputs**: skill, rating, 10 days of rain plus the forecast and NWRFC are loaded once per project and refreshed
  every 30 min. The projection is recomputed from the live pool, release and inflow when the chart draws.

## Schedule: conservation-season designation and water-temperature deviation (branch `claude/ui-schedule-wy`, for review)

Data: the real data/schedule/scores.json and latest.json. **August**: clock set to 15 Aug 2026; scores cut at that day
with its 30-day summary recomputed; the issued schedule carries `waterYear` (insufficient, final). Before = origin/main.
Cougar's row is opened.

| | Before | Now (Dec) | August |
|---|---|---|---|
| Header | ![](sched-wy-head-desktop-before.png) | ![](sched-wy-head-desktop-after.png) | ![](sched-wy-head-desktop-aug-after.png) ![](sched-wy-head-phone-aug-after.png) |
| Table | ![](sched-wy-table-desktop-before.png) | ![](sched-wy-table-desktop-after.png) | ![](sched-wy-table-desktop-aug-after.png) ![](sched-wy-table-phone-aug-after.png) |
| Backtest Salem line | ![](sched-wy-salem-desktop-before.png) | ![](sched-wy-salem-desktop-after.png) | |

- **Season designation**: "season 2026 insufficient" sits beside "30-day: N% hit" in the header and inside the
  backtest's "Salem minimum met" line. That line jumps under a dry year: it is judged against the lower minimum.
  - The designation comes from the issued schedule's `waterYear` (Apr–Oct), or else the latest season in scores.json.
    In Nov–Mar there is no season, so it shows last season's and says so.
  - Insufficient and deficit years show in amber text; adequate and abundant are plain; provisional years get "prov.".
  - Tooltip: computed from system storage in mid-May, approximate; what it changes (Salem / Albany minimum tier);
    the source.
- **Temperature column "Temp Δ°C"**, after the pool grade "Last":
  - It shows the latest graded day's deviation from the target in °C: + warm, − cold, 0 inside.
  - It is shaded like the board's Temp column: tint (|Δ| / 3 °C)², amber when warm, `--cold` blue when cold, text
    colour only.
  - Tooltip: that day's value, the metric (7DADM vs the ODEQ TMDL, or daily mean vs the agency band) and the grade,
    plus the 30-day warm / cold shares and the median °C outside.
  - A dash when nothing has been graded within a week of the latest day (TMDL out of season).
- **Opened row**: a "Water temp" line with the metric and the 30-day shares, after the pool-grade strip. Text, no new
  strip.
## Trend chart y axis: scale to the data (branch `claude/ui-trend-scale`, for review)

Mock: pools drifting slowly. The rule curves are far away at Lookout Point (pool 768 ft, rule 819.6 ft) and Cougar
(1,506 / 1,532 ft), and close at Fern Ridge (355.2 / 353.5 ft). Before = origin/main.

| | Before | After |
|---|---|---|
| Lookout Point, 24 h | ![](trend-scale-lop-24h-desktop-before.png) | ![](trend-scale-lop-24h-desktop-after.png) |
| Lookout Point, 7 d | ![](trend-scale-lop-7d-desktop-before.png) | ![](trend-scale-lop-7d-desktop-after.png) |
| Cougar, 24 h | ![](trend-scale-cgr-24h-desktop-before.png) | ![](trend-scale-cgr-24h-desktop-after.png) |
| Cougar, 7 d | ![](trend-scale-cgr-7d-desktop-before.png) | ![](trend-scale-cgr-7d-desktop-after.png) |
| Cougar, 7 d, phone | ![](trend-scale-cgr-7d-phone-before.png) | ![](trend-scale-cgr-7d-phone-after.png) |
| Fern Ridge, 24 h (was fine: unchanged, rule still drawn) | ![](trend-scale-frn-24h-desktop-before.png) | ![](trend-scale-frn-24h-desktop-after.png) |

- **The data and the forecast set the range first.** A flat series gets a minimum span so noise does not look like a
  cliff: pools 1 ft, stage 0.5 ft, water temperature 2 °F, flow 10% (at least 50 cfs).
- **Reference lines join only if the range then stays within 3× the data span**, so the data keep at least a third of
  the height. They are tried in priority order: rule curve, governing target, temperature target, level lines, first
  flood band.
- **A reference that does not fit is left out** and named at the plot's edge, in its own colour, with its current value
  and an arrow: e.g. "RULE CURVE 819.6 ft ↑" at the top (just below the FORECAST label) or "… ↓" at the bottom.
  Level lines outside the range are not drawn, so their labels no longer pile up at the edge.
- **Long ranges** keep the rule curve wherever it lies within 3× the data span (a season's drawdown). The readout
  still gives "vs rule" numerically.
- The 30-yr bands never stretched the axis and still don't.

## Water temperature on the board and the trend (branch `claude/ui-water-temp`, for review, revision 2)

Real targets from `js/temptargets.js` (merged from `claude/data-temp-targets` at 6308743). The CWMS levels come from its
fixture (data/temptargets/fixture-2026.json), seeded into the levels cache.

Mocks:
- Live USGS 00010 readings.
- **Now** (4 Dec): the agency floors are 5 °C and the TMDL is out of season.
- **August** (clock set to 15 Aug 2026, 15:00 PDT): the TMDL dams run warm, and Cougar and Big Cliff run cold.

The before shots are origin/main. On the August trend shot the reservoir level chips are struck through because only
the temperature levels are mocked.

| | Before | Now | August |
|---|---|---|---|
| Board, reservoirs (desktop) | ![](water-temp-board-desktop-before.png) | ![](water-temp-board-desktop-after.png) | ![](water-temp-board-desktop-aug-after.png) |
| Board, phone (390 px, scrolled to the column) | ![](water-temp-board-phone-scrolled-before.png) | ![](water-temp-board-phone-scrolled-after.png) | ![](water-temp-board-phone-scrolled-aug-after.png) |
| Board, river gauges (plain: no target) | ![](water-temp-gauges-desktop-before.png) | ![](water-temp-gauges-desktop-after.png) | |
| Trend, "Water temp below dam" strip (Cougar; before: Dexter) | ![](water-temp-trend-dex-desktop-before.png) | ![](water-temp-trend-cgr-desktop-after.png) | ![](water-temp-trend-cgr-desktop-aug-after.png) ![](water-temp-trend-cgr-phone-aug-after.png) |

- **Column "Temp °F"**: placed after Gage ft (reservoirs) and Stage ft (rivers), before rain. It shows the live reading
  in °F.
- **Colour, owner's rule**: text colour only, as for the outflow estimate.
  - Δ is how far the live reading sits outside the target, in °C. TMDL dams: above hi. Agency dams (FAL, CGR,
    DET/BCL, FOS): above hi or below lo. Inside the band Δ = 0.
  - Tint = min(1, (|Δ| / 3 °C)²): 1 °C barely shows; 3 °C or more is full colour.
  - Warm shades toward amber; cold (agency lo only) toward the new `--cold` token (#6cb6ff, about 8:1 on the
    background; the site has only the dark theme).
  - Red (`--crit`) only when an agency hi is exceeded by more than 2 °C. TMDL dams top out at amber. No bold. Stale
    readings stay purple.
  - Plain wherever `get()` is null: river gauges, and TMDL dams in Dec–Mar.
- **Tooltip** (two lines):
  - "Now 65.3 °F · 2.0 °C above ≤ 16.5 °C (7DADM ODEQ 2006 TMDL)"
  - "7DADM … · USGS 14150000 DEXO · at … · daily mean …"
- **Which gauge each row uses**:
  - Green Peter now shows its outlet gauge, 14186200 (temperature only; added to the live USGS request).
  - Lookout Point and Detroit show a dash with "on the Dexter / Big Cliff row", since they share that gauge.
- **Trend**:
  - Every dam's "Water temp below dam" strip now uses the gauge temptargets judges.
  - The strip draws the target dashed: lo and hi for agency bands, hi only for TMDL. Daily steps; the readout adds
    "Target".
  - River gauges have no target, so the ODEQ line at Jasper and its separate details line are gone.
- **What "now" shows**: in December the agency floors are 5 °C, so a normal winter reading of 7.8 °C below Cougar is
  2.8 °C over and shows red. Foster and Fall Creek show a faint amber.

## Schedule, compact (branch `claude/ui-schedule-compact`, for review)

Mock: today's issued schedule (real data) plus Detroit, Big Cliff and Foster, the Mehama and Jefferson checkpoints and
a 12:00 check. Board data is mocked with Detroit stale and Cougar off its rule curve.

| | Desktop (1280 px) | Phone (390 px) |
|---|---|---|
| Before | ![](schedule-before-desktop.png) | ![](schedule-before-phone.png) |
| After | ![](schedule-after-desktop.png) | ![](schedule-after-phone.png) |
| After, a row opened (Detroit, with its 30-day grade strip) | ![](schedule-after-desktop-expanded.png) | ![](schedule-after-phone-expanded.png) |

- **Answer first:** one dense row per project. Columns:
  - the board's status light (OK, off rule in amber, stale in purple, no data);
  - project;
  - now → suggested by 24:00 (cfs);
  - change;
  - a short why (draft / fill / hold to target, "at minimum", the noon re-plan when there is one);
  - river checkpoints: Salem, Albany, Mehama, Jefferson, met ✓ or at risk ⚠.
- **Header, one line:** date, issue time, the 12:00 check ("1 change") and "30-day: N% hit". The schedules are
  reference only, so there is no Confirm button.
- **Accuracy** (scores from the schedule session, data/schedule/scores.json):
  - A "Last" column shows the latest graded day per project, H / C / M (hit, close, miss: the actual pool at 24:00
    against the pool the schedule expected).
  - Its tooltip gives the pool error against the band, whether the release agreed with USACE's, and the model error.
  - An opened row shows the last 30 days as a strip, with the 30-day shares.
- **Detail on demand:** click a row to open its steps, pool → target, inflow, minimum (with its source), ramp limits,
  notes and its 12:00 check.
- **Below the table:** the basin projections once, in one line, then collapsed Options · recompute, Methods and
  Backtest. The old second full table (the noon check) and the long "Why" list are folded into the rows.
- **Phone:** the table scrolls inside its box, the page never scrolls sideways, and an opened row stays on screen.

## Stale data in purple; one age chip per row; two-row legend (branch `claude/ui-stale-purple`)

Mocked data: Detroit and Harrisburg are 6 h behind (stale), Cougar is off its rule curve, and the gauges report OK.

| | Desktop (1280 px) | Phone (390 px) |
|---|---|---|
| Map and legend | ![](stale-map-desktop.png) | ![](stale-map-phone.png) |
| Board rows | ![](stale-board-desktop.png) | ![](stale-board-phone.png) |

- **Stale data:** purple (`--stale`), separate from off rule curve (amber). Stale wins when both apply; data more
  than 12 h old is red.
- **Age chips:** one "6 h" chip per stale row, after the name, instead of one in every cell. The stale cells stay
  purple, with their own time in the tooltip.
- **Legend:** two rows below the map, separated by a thin rule. Symbols: Dam · Re-regulating dam · USGS gauge.
  Status: OK · Off rule curve · Stale data · No data · Wildfire · Prescribed burn. Each row wraps on its own on
  phones.

## Basin map: dams stand out (branch `claude/ui-map-dams`, for review)

Mocked CWMS and USGS data, with all gauges reporting. Detroit and Harrisburg are 6 h behind (stale), Cougar is 14 ft
below its rule curve (off rule), and Lookout Point is selected. Status pulses are hidden in the shots, which include the
legend below the map. "Before" is origin/main as it was.

| | Desktop (1280 px) | Phone (390 px) |
|---|---|---|
| Before | ![](map-dams-before-desktop.png) | ![](map-dams-before-phone.png) |
| After | ![](map-dams-after-desktop.png) | ![](map-dams-after-phone.png) |

- **Dams:** a dam wall drawn across the river, rotated to the nearest river segment. It is larger (22 × 9) with a
  light outline, and the status colour stays as the core.
- **Re-regulating dams** (Dexter, Big Cliff): the same glyph, smaller (16 × 7).
- **Gauges:** smaller circles (r 5.5), with a thin, darker outline.
- **Labels:** dams bold and bright, gauges lighter and muted.
- **Selected, hover and status states:** unchanged. The hover outline now also reaches gauges.
- **Labels:** the Santiam cluster is untangled. Green Peter is below-right of its dam, Detroit above-left, and the
  SANTIAM river label is moved off the Foster dam. A test now checks that no label overlaps another label or a dam
  glyph.
- **Status colours:** stale data has its own colour, purple (`--stale`, as the board's stale values already use),
  split from off rule curve (amber). This covers map cores, board status lights, status pills and STALE tags. When both
  apply, stale wins: the rule judgement would rest on old data. Data more than 12 h old stays red with "No data".

  ![](map-dams-after-board-lights.png)
- **Legend:** stays below the map, so it never covers it. One item per line, with the new dam, re-regulating dam and
  gauge glyphs, then the status lights and the fire markers.

## Estimated Dexter inflow beside USACE's (branch `claude/ui-dex-inflow-est`, for review)

Mocked board: USACE's Dexter inflow is 2,480 cfs. The estimate is stubbed for three cases, each with a usual
offset of +96 cfs and ±110 cfs.

| Case | Board row (desktop) | Readout (desktop) | Board row (phone) | Readout (phone) |
|---|---|---|---|---|
| Near-identical (est. 2,474) | ![](dex-inflow-est-near-desktop-board.png) | ![](dex-inflow-est-near-desktop-readout.png) | ![](dex-inflow-est-near-phone-board.png) | ![](dex-inflow-est-near-phone-readout.png) |
| ~150 cfs (est. 2,330) | ![](dex-inflow-est-150cfs-desktop-board.png) | ![](dex-inflow-est-150cfs-desktop-readout.png) | ![](dex-inflow-est-150cfs-phone-board.png) | ![](dex-inflow-est-150cfs-phone-readout.png) |
| Abnormal (est. 2,080) | ![](dex-inflow-est-abnormal-desktop-board.png) | ![](dex-inflow-est-abnormal-desktop-readout.png) | ![](dex-inflow-est-abnormal-phone-board.png) | ![](dex-inflow-est-abnormal-phone-readout.png) |

- **Estimate:** best DEX inflow = best Lookout Point release + local inflow between the dams. It is compared with
  USACE's computed DEX inflow averaged over the same 6 h (that series is a 6-h trailing mean, shifted 3 h).
- **Display:** the same as the Lookout Point pair. Text colour only: amber up to 200 cfs, red when it departs from
  its own 30-day usual offset beyond the flag threshold. The tooltip is two lines.

## Estimated Lookout Point release beside the reported one (branch `claude/ui-outflow-est`, for review)

Mocked board: Lookout Point reports 2,400 cfs. The estimate is stubbed for three cases, each with a usual offset of
+82 cfs (30-day median) and ±95 cfs.

| Case | Board row (desktop) | Readout (desktop) | Board row (phone) | Readout (phone) |
|---|---|---|---|---|
| Near-identical (est. 2,398) | ![](outflow-est-near-desktop-board.png) | ![](outflow-est-near-desktop-readout.png) | ![](outflow-est-near-phone-board.png) | ![](outflow-est-near-phone-readout.png) |
| ~150 cfs (est. 2,250) | ![](outflow-est-150cfs-desktop-board.png) | ![](outflow-est-150cfs-desktop-readout.png) | ![](outflow-est-150cfs-phone-board.png) | ![](outflow-est-150cfs-phone-readout.png) |
| Abnormal (est. 2,050: 268 cfs off the usual offset) | ![](outflow-est-abnormal-desktop-board.png) | ![](outflow-est-abnormal-desktop-readout.png) | ![](outflow-est-abnormal-phone-board.png) | ![](outflow-est-abnormal-phone-readout.png) |

- **Readout** (above the trend chart): "2,400 cfs USACE" with "2,250 Est." stacked below it.
- **Board row:** the outflow column is narrow, so it shows 2,400 over "≈2,250". The labels are in the row tooltip.
- **Estimate:** the outflow check's 6-hour best estimate (USGS DEXO below Dexter + Dexter storage change − local
  inflow). It is compared with USACE's reported mean over the same 6 hours, not the instantaneous value.
- **Colour:** weight (|difference| / 200 cfs)², so the usual 0–100 cfs stays quiet, 150 cfs is tinted, and 200 cfs or
  more is full amber. It turns red when the window departs from the 30-day usual offset by more than the outflow
  check's flag threshold (250 cfs or 10%).
- **Tooltip:** the window, ± (90% of the last 30 days' 6-h windows), the usual offset, and in the readout a link to
  the outflow check (#/x-outflow).
- **Loading:** lazy (30 days of 15-min and hourly data), refreshed every 30 min, and never blocks the board. Nothing
  extra is shown when the data is missing. Other projects are unchanged.

## Calculator redesign + "Level at a time" (branch `claude/ui-calc-whatif`, for review)

Mocked data: Lookout Point at 830.4 ft, 2,400 cfs out, 1,900 cfs in, falling rule curve.

### Before → after (the planner)

| | Desktop (1280 px) | Phone (390 px) |
|---|---|---|
| Before | ![](calc-before-planner-desktop.png) | ![](calc-before-planner-phone.png) |
| After | ![](calc-after-planner-desktop.png) | ![](calc-after-planner-phone.png) |

### After: the other two calculators

| | Desktop | Phone |
|---|---|---|
| Level at a time (what-if, with the question picker) | ![](calc-after-whatif-desktop.png) | ![](calc-after-whatif-phone.png) |
| Volume / flow / time | ![](calc-after-volume-desktop.png) | ![](calc-after-volume-phone.png) |

- **Question picker:** "Level at a time" · "Hit a target by a time" · "Volume / flow / time". One calculator is shown
  at a time, and the page remembers your choice.
- **Grouped rows:** fields are laid out as Start · Target / At · Flows / Inflow · Limits. Inputs are sized to what
  goes in them (about 9 characters for cfs and ft, wider for date-times). On a phone they stack two per row,
  42 px tall, with no sideways scroll.
- **More options:** ramp mode and gage, ending outflow, time step, rounding and gates are behind a collapsed
  "More options".
- **Answer first:** every result opens with one line.
  - Planner: "FEASIBLE Pool reaches 829.00 ft by Sat 11:00 · plateau 2,498 cfs", or "NOT REACHABLE … · earliest …".
  - What-if: "At Sat 11:00: 1,500 out → 831.4 ft · 2,000 → 830.2 · 2,500 → 828.9".
  - Volume / flow / time: "Takes 17.29 hr → ends Fri 04:02 · pool 830.40 → 829.78 ft".
- **Label contrast:** labels everywhere (calculator and board) now use #8a918a, 5.2:1 on the panel (WCAG AA;
  was 3.8:1).
- **Level at a time:**
  - Inputs: a start pool and time; a target time or a duration; lists of outflows and inflows.
  - Options: ramp at the published limits; inflow moving to the NWRFC forecast.
  - Output: a table of elevation, change, distance from the governing target and the crossing time; one chart.

## Expected runoff from rain and snowpack (branch `claude/ui-snow-runoff`, prototype for review, revision 2)

Mock forecasts (Playwright with mocked Open-Meteo / SNOTEL / CWMS). The pool rises use rough placeholder
ratings, so judge the look, not the numbers.

### Desktop (1280 px)

| Forecast | Basin balance (rain column) | Snow card |
|---|---|---|
| Rain-on-snow: ~2.5 in in 72 h, freezing level ~6,700 ft, snowpack on the ground | ![](snow-runoff-rain-on-snow-desktop-balance.png) | ![](snow-runoff-rain-on-snow-desktop-snowcard.png) |
| Cold and snowy: ~1.4 in, freezing level ~2,000 ft | ![](snow-runoff-cold-snowy-desktop-balance.png) | ![](snow-runoff-cold-snowy-desktop-snowcard.png) |
| Dry | ![](snow-runoff-dry-desktop-balance.png) | ![](snow-runoff-dry-desktop-snowcard.png) |

### Phone (390 px)

| Forecast | Basin balance | Snow card |
|---|---|---|
| Rain-on-snow | ![](snow-runoff-rain-on-snow-phone-balance.png) | ![](snow-runoff-rain-on-snow-phone-snowcard.png) |
| Cold and snowy | ![](snow-runoff-cold-snowy-phone-balance.png) | ![](snow-runoff-cold-snowy-phone-snowcard.png) |
| Dry | ![](snow-runoff-dry-phone-balance.png) | ![](snow-runoff-dry-phone-snowcard.png) |

- **Basin rain column:** one added line that never wraps.
  - "❄ 167k → +17 ft LOP": expected runoff in acre-feet, then the largest pool rise. ❄ means rain on snow adds melt.
  - "❄ 220k held · 5.6k": snow held · runoff, when most of it falls as snow.
  - Nothing when dry.
  - One accent colour, on the pool rise only. The tooltip has the units and every reservoir.
- **Snow card:** the badge stays the past-week trend, coloured only for "Melting". One muted line looks ahead, e.g.
  "Next 72 h · rain on snow: +1.4 in melt ≈ 3,200 af", with only the key number coloured.
- **Melt:** the USACE rain-on-snow equation, less the pack's liquid-water holding (5% of SWE). The late-Nov
  McKenzie case gives 0.85 in (observed 0.7–0.9 in).

## Overview tab order and Compare first visit (claude/ui-order-defaults)
- `overview-tab-order-desktop.png` — Overview project tabs (and board rows) in the owner order LOP DEX HCR CGR FAL COT DOR BLU FRN GPR DET BCL FOS. Other pages keep the basin order.
- `compare-first-visit-desktop.png` — Compare with no `?s=` and nothing stored: all 13 dams on, no river gauges. Bookmarks and stored selections still win.

## Fish page mockup (claude/ui-fish, rendered from claude/data-fish data)
- `fish-desktop.png` (jacks and mini-jacks folded under their adult rows as small sub-values): Willamette Falls species table showing to date, 10-yr average to date, % of average (green ≥ 110 %, amber < 75 %), and monthly bars against the 10-yr avg tick and min–max range. Below the table, the selected species gets its cumulative chart (with last year, the 10-yr avg and the 10-yr band) and its annual counts since 1971 (the dashed bar is this year, partial). Dam traps: Foster to the latest sheet month vs 2018–2025 to the same month (complete sheets only), plus ODFW's printed cumulative; Minto's latest two year-to-date snapshots.
- `fish-coho-desktop.png`: the same panel with Coho selected.
- `fish-phone.png`: on phones the average columns are hidden so the % column fits.

## Scorecard graded against what was achievable (claude/ui-scorecards, with claude/schedule-scorecards context)
- `scorecard-2015-desktop.png`, `scorecard-2021-desktop.png`, `scorecard-2026-desktop.png`, `scorecard-2021-phone.png`.
- The 0–100 score comes first. Its sub-line compares it with years of the same water supply, e.g. "+7 vs insufficient yrs" (green at +5 or more, amber at −5 or less). 2015 is the only deficit year, so it falls back to "vs expected" from May 15 storage. The sparkline shows the basin score per year.
- Pool and minimum show actual / achievable, plus "out of reach N d" where the target could not be reached. Refill shows ft vs the achievable refill, with the distance below the rule curve underneath. Amber means actual is under 75 % of achievable and at least 5 points short; ramps and temperature keep the "worst third of own years" rule.
- The basin row comes first: basin score, mean pool-in-band, and Salem / Albany minimum met as actual / achievable (amber at 5 points or more short; Albany misses in 2021).

## Scorecard clarity (claude/ui-scorecard-clarity)
- `scorecard-clarity-2015-desktop.png`, `scorecard-clarity-2021-desktop.png`, `scorecard-clarity-2026-desktop.png`, `scorecard-clarity-2021-phone.png`.
- The score's sub-line now names the comparison, e.g. "insufficient-yr avg 73": the average of the other years with the same water supply. Its tooltip gives the difference, the rank, and each class year with its score. 2015 is the only deficit year, so it shows "expected 66" from May 15 storage.
- The refill cell shows the May 15 pool and its % of achievable on the face ("1,507.8 ft · 83 %"), with the distance below the rule curve underneath.
- Updated for the true upper bounds (schedule-scorecards e202627). The folded notes now start with how the bounds read, plus "minimum: 100 % possible …, every miss was an operating choice" when that holds for the year. pool shows actual / reachable; minimum and Salem / Albany show actual / possible; refill shows the May 15 pool · % of possible, with "possible … · target …" underneath. The model plan (engine replay) appears only in the tooltips. "Achievable" no longer appears on the page.
- Score cells now show just the score and a signed delta ("66 +2"); the delta is green at +5 or more and amber at −5 or less. The comparison is named once, in the Score header: "± vs insufficient-yr avg", or "± vs expected" for 2015, the only deficit year. The tooltip keeps the full text.

## Travel-time map (claude/ui-travel-map)
- `travel-map-desktop.png`, `travel-map-phone.png`: Tools › River › Travel times (collapsed by default, remembered). Dams and gauges sit at their real positions; reaches are coloured by river and labelled with hours (lag + n·k from data/routing/params.json; miles in the hover). Path totals are on the right. Jasper / Goshen → Harrisburg is drawn through Eugene, labelled with the difference. "travel times ↗" in Compare's what-if bar opens the card.

## Weather page mockup (claude/ui-weather, on claude/data-weather data)
- `weather-desktop.png`, `weather-phone.png`, `weather-det-desktop.png`.
- Map: the drainages above the dams shaded by the 72 h median of the models, labelled with that total. LOP/DEX share one outline; BCL and FOS are labelled at their dams. HUC-8 outlines and the dams / gauges are drawn for orientation. Tap a basin, or a table row, to select it.
- Table: 72 h median, ensemble p10–p90, chance of ≥ 1 in, and a model-agreement chip (the six totals on hover).
- Selected basin, top to bottom: hourly rain (model mean); ensemble cumulative p10–p90 with the median and its 24 h / 72 h values; snow level against the basin's elevation range; and "rain on X % of the basin".
- Storm outlook: the AR proxy at Newport in 6-h blocks (weak / moderate / strong) and NWS alerts. Revisions: the next 72 h as each archived cycle had it ("No earlier cycles archived yet" until rain.json exists). The caption carries the verification line.
## Alert settings: forecast updates during an active alert (claude/ui-alerts-rise)
- `alerts-rise-desktop.png`, `alerts-rise-phone.png`: under Heavy rain, "Again if the forecast rises ≥ 0.5 in and ≥ 50 % · note when it eases"; under Flood forecasts, "Again if the crest rises ≥ 0.5 ft". These are top-level settings for scripts/alerts.js on claude/data-forecast-vintages, disabled while their group is off.
## How the forecast moved (claude/ui-alerts-rise, forecast archive from claude/data-forecast-vintages)
- Storm mock: today's basin forecast is 1.80 in over the next 24 h; yesterday's forecast for the same hours was 0.49 in. NWRFC's Detroit peak rose from 2,800 to 4,500 cfs between runs.
- `vintage-strips-{desktop,phone}.png`: on the trend card, yesterday’s rain forecast shows as faint bars (keyed "Yesterday’s forecast"), with "Next 24 h 1.80 in · forecast was 0.49 in yesterday". The previous NWRFC run is dotted, tagged "NWRFC forecast raised +1,700 cfs vs previous run". Neither is read out at the cursor.
- `vintage-balance-{desktop,phone}.png`: the basin-balance rain column adds "next 24 h forecast raised 0.49 → 1.80 in".
- `vintage-compare-{desktop,phone}.png`: faint bars plus a legend entry "yesterday’s rain forecast"; the cell reads "0.00→1.80 (fcst was 0.49)".
- Crests: the NWS "Forecast peak (7 d)" line on a river gauge adds "(forecast was 13.2 ft)" when the crest moved 0.1 ft or more since the previous issuance (checked offline; no NWPS mock).

## Alert settings: site events (claude/ui-alerts-events)
- `alerts-events-desktop.png`, `alerts-events-phone.png`: the "Site events" row has On, Critical (red), Watch (amber), and the six kinds (Rain, Wind, Fire, Alerts, Power, Forecasts), with "Same events as the bell, sent once." and the last sent event once state.json has one. These are the `events` block that scripts/alerts.js reads on claude/data-alerts-bridge.
## Weather v2 (claude/ui-weather-2): one rain chart, a clearer snow panel, forecast revisions
- `weather2-desktop.png`, `weather2-phone.png`, `weather2-chart-desktop.png`, `weather2-chart-phone.png`. The storm basin is Big Cliff, with a mock archive in which yesterday's 12Z forecast was 45 % of today's.
- One chart, one time axis:
  - Rain: hourly bars on the left axis (in/hr). The running total (model mean, white) and the ensemble 10–90 % band are on the right axis (in total). The earlier forecast is dashed. 24 h and 72 h are marked.
  - Snow: elevation on the y-axis (ft). The basin's elevation range is a band, the part of the basin above the snow level is shaded as snow, and the snow level is a labelled line, with "rain on X % of basin (72 h)".
  - AR: proxy strip on the same axis, with "AR strength (coast proxy): weak / moderate / strong" in the one-line legend.
- Headline: "72 h: 1.20 in · forecast was 0.49 in at 12Z yesterday". The table gains a "Δ prev" column.
- Top line: "Model run 12Z Dec 11 · fetched 11:42 PT · next ~14:17 PT", shown in purple when the fetch is over 8 h old.
- On phones the chart keeps a minimum width and scrolls sideways.

## Weather: real run times and a like-for-like "was" (claude/ui-weather-runtime)
- `weather-runtime-desktop.png`, `weather-runtime-phone.png`. These use a mock in the data-weather-runtime format: `runs` / `latestRun`, `blocks`, and data/forecast-archive/models.json, with yesterday's 12Z run at 45 % of today's.
- Top line: "Runs ECMWF 12Z · GFS 06Z · ICON 12Z · GEM 12Z · NBM 12Z · HRRR 18Z · fetched 11:42 PT (1 h ago) · next ~14:17 PT". The fetched part is bold, and purple when over 8 h old. Without run metadata the page falls back to the inferred cycle.
- "72 h: 1.20 in · ▲ +0.49 vs 12Z yesterday" (amber for a rise of 0.25 in or more, cyan for a fall); the was / now values are in the tooltip. The comparison uses the median of the six models over the same whole 6-h blocks in both runs. The dashed line is that earlier run's cumulative, from the same block start.
- "72 h total by model run": the archive history, last 10 runs.

## Weather v3 (claude/ui-weather-3)
- `weather3-hover-desktop.png`, `weather3-hover-phone.png`, `weather3-desktop.png`, `weather3-phone.png`: one scrub line runs across rain, rain share and AR (mouse, or drag a finger). The readout shows the time, rain/hr, total, ensemble range, earlier forecast, snow level with % rain, and AR level.
  - The AR panel is the hourly proxy (the larger of ECMWF and GFS), filled by level, with weak / mod / strong lines.
  - The elevation panel is replaced by "% rain", the share of the basin getting rain (blue) vs snow (grey). It carries one "snow level … ft" label at the heaviest-rain hour and "72 h: rain on X % of basin".
## Alerts page: inflow surge and gage check (claude/ui-alerts-surge)
- `alerts-surge-desktop.png`, `alerts-surge-phone.png`: the dam table gains Inflow surge (on, cfs, % above baseline, calm h, rain in, ~/mo) and Gage check (on, < −cfs, flat h, gap h, ~/mo) from data-net-alerts. Net flow and net-flow change are hidden unless a project uses them; a "show net-flow columns" button in the Dams heading brings them back (remembered).
## Schedule: Salem / Albany and Explore (claude/ui-schedule-basin, on claude/schedule-basin)
- `schedule-mainstem-{desktop,phone}.png`: under the summary, a Salem / Albany block. It shows the routed daily means for today and the next 3 days against the minimum (days below it in amber), then the dams supplying the shortfall, grouped by what it is for, each with its reason ("Fall Creek +738 cfs · water it releases anyway by 1 Nov (fall drawdown)"). This is the 20 Jul replay from the schedule fixture.
- `schedule-explore-{desktop,phone}.png`: "Explore" (priority: Pools first / Standard / More mainstem / Mainstem first; Lookout Point: at target / fall water only; the 12-year cost on hover) re-runs the schedule live. Results with other than the default settings carry "Exploration: …" and "Not the issued schedule". The preview stubs the live run with the replayed schedule for More mainstem + LOP fall.
- Round 2: the "Explore" label and both selects sit on one line at the same 28 px height as Run; the supplying dams are listed largest cfs first.
## Home basin map on real geography (MOCKUP, claude/ui-home-geomap)
- `home-geomap2-desktop.png`, `home-geomap2-phone.png`: `#/overview?map=geo` (remembered; the heading button switches back to the schematic) shows:
  - the schematic's dams and gauges, with the same status colours and selection ring, at their real positions;
  - the rivers from data/geo/rivers.json (NHDPlus) as real lines, width and colour by flow (dam release or gauge flow, summed at confluences), with the measured flow on the longer segments and the confluences as small nodes;
  - the drainages above the dams faintly shaded by 72 h rain (the selected one outlined);
  - the selected basin's rain chart underneath.
- Clicking a dam or gauge selects its board row; the chart follows the selected dam's basin. The reservoir and gauge rows are unchanged beside it.
- `home-geomap3-desktop.png`, `home-geomap3-phone.png` (round 3):
  - River names at fixed spots, as on the schematic.
  - The downstream gauges (Monroe, Corvallis, Albany, Salem, Mehama, Waterloo, Jefferson) are drawn small with their USGS flow; the preview's mock gives most of them the same flow.
  - River and flow-label colours are toned down (same bands).
  - River and basin outlines are simplified (Douglas–Peucker) and smoothed (Catmull–Rom).
  - The headwater stems above the dams come next, once data adds them.
- `home-geomap5-desktop.png`, `home-geomap5-phone.png` (round 4):
  - The rivers above each dam (data/geo/headwaters.json) run into the reservoirs, styled by that dam's inflow; McKenzie above the South Fork is a neutral thin line.
  - Every gauge the routing reads is on the map: board gauges carry their flow (Eugene its stage), downstream gauges are small, and tributary gauges (Mohawk, Little North Santiam, Crabtree, Thomas, Marys, Calapooia, Luckiamute) are smaller still. Positions from data/geo/gauges.json; the tributaries' own rivers (data/geo/tributaries.json) are drawn by their gauge's flow, and the Lebanon canal (a diversion) is a point only.
  - Each gauge label takes the first side clear of markers, other labels and river names.
- `home-geomap6-desktop.png`, `home-geomap6-phone.png`, `home-geomap6-ants.gif`, `home-geomap6-tip.png` (round 5):
  - Marching ants run along every river in its flow direction. Their speed follows where the current flow sits between the segment's historical low and high, on a log scale: a crawl at the low, fast at the high. Rivers with no flow have none; under reduced motion they stay still. The range is each site's p1–p99 from data/geo/flowrange.json (gauges, dam releases, `in:` dam inflows); segments starting at a confluence sum their inputs' ranges.
  - Rivers and basin outlines are simplified harder (tolerance 3.2 / 4.5 px), then smoothed.
  - Fires and power outages (the schematic's overlays) sit at their real positions with the same tooltip. Markers outside the map are left off; the mock's "Far East" fire near Bend is dropped.
- `geomap7-overview-{desktop,phone}-{before,after}.png`, `geomap7-totals-{desktop,phone}-{before,after}.png`, `geomap7-tip-{board,ds}-{desktop,phone}.png` (round 6):
  - Status dots are static. Only "no data" keeps a slow, faint pulse.
  - River names are italic blue-grey and letter-spaced along the line. Gauge names are upright, small, grey and in plain case.
  - No flow numbers on the map. Hover, tap or focus on a gauge shows its name, flow, stage and the NWS action / flood / moderate / major stages with how far below each. NWPS publishes no bankfull stage, so none is shown.
  - The map is about 16 % wider (441 → 511 px at 1440 px): narrower page gutters and map-panel padding. The top row uses the same columns, so the area cards line up with the map and the basin balance with the board.
  - Basin balance on a grid: a header (state, n reporting); 4 × 2 equal cells (inflow, release, net, storage / rain next 24 h, rain past 24 h, runoff 72 h, BPA hydro), 2 columns on a phone; "filling / drafting most" in their own row.
- `geomap8-map-{desktop,phone}-{before,after}.png`, `geomap8-zoom-{lop,det,fos}-{desktop,phone}-{before,after}.png` (round 7):
  - Basins no longer overlap. data/geo/basin-areas.json (scripts/basin-areas.py) cuts each dam's own area out of the nested drainages, removes overlaps, then simplifies and smooths the border network once, so neighbours meet on the same line.
  - Nested basins (HCR in LOP, DET in BCL, GPR in FOS) draw as one area with an internal line. DEX and BCL have no area of their own; their drainage is outlined when selected.
  - Dam and gauge markers that would overlap (DEX / LOP / FAL, BCL / DET, GPR / FOS) are pushed apart, with a short leader to the true spot. Dam labels go through the same clear-side placement as the gauges.
- `geomap9-map-{desktop,phone}.png`, `geomap9-hover-region-{desktop,phone}.png`, `geomap9-hover-river-{desktop,phone}.png` (round 8):
  - The geographic map is the default. The switch stores an explicit choice under a new key (`wvhd:map2`); an old stored "schematic" (the former default) is ignored.
  - Each drainage shows its 72 h rain ("0.35 in"), nudged off markers and names. Hovering a drainage lights it, and its tooltip gives the rain.
  - Hovering a river lights that reach. Its tooltip gives the river, the reach (from → to) and the flow.
  - Dams have a tooltip too: pool, inflow and outflow.
  - Tooltips are sticky. They stay 1 s after the pointer leaves, and stay open while it jitters within 8 px (auto mouse-jiggler). They close on another target, a click elsewhere or Esc. The schematic's fire / outage tooltip also holds 1 s.

## Net cfs colours (claude/ui-net-colors)
- `net-colors-{desktop,phone}-{before,after}.png`: the Reservoirs board's Net cfs sits on a chip, blue when filling and red when drafting, in five steps by size. Near zero (under 3 % of typical, or 25 cfs) it stays plain, as do old readings.
- The size is relative to each dam's typical inflow: the geometric mean of its p1–p99 inflow in data/geo/flowrange.json (Cottage Grove ≈ 220 cfs, Lookout Point ≈ 2,600). The scale is log, full strength at twice typical. So Fern Ridge −780 reads strong and Big Cliff +133 faint. The tooltip gives the % of typical.
- Text stays the normal colour, slightly lighter on the two strongest steps.
- The preview's flows are mocks chosen to show the range.

## River warning levels (claude/ui-river-stages)
- `river-stages-map-{desktop,phone}.png`, `river-stages-tip-{desktop,phone}.png`, `river-stages-board-{desktop,phone}.png`. The mock storm puts Harrisburg and Salem at action, Vida and Albany at minor, Jasper at moderate and Goshen at major; the Mohawk is above its p99.
- Rivers and gauge rings pulse by the NWS flood category: amber = action, soft red = minor flood, red = moderate, magenta-red = major. The pulse gets faster as the level rises, and the ants keep running on top. With reduced motion the colour stays still.
- A reach takes the level of the gauge (or dam release) it starts at, or of the gauge it ends at, whichever is higher.
- Where NWS publishes no stages (Coburg, the tributaries, dam releases and inflows), flow at or above the site's p99 (flowrange.json) shows amber, and the tooltip says "≈ action (99th pct)". The Lebanon canal (a diversion) has no level.
- Tooltips name the level ("Moderate flood 4.5 ft · now 4.6 ft"). The legend gains a "warning" row.
- The River gauges board tints the stage cell in the same colours (text only), following the flood badge's category.

## At a glance (claude/ui-glance)
- `glance-phone-storm.png` and `glance-phone-quiet-stale.png`, at 390 × 844. The site is dark-only, so there is no light version.
- #/glance is one phone screen with no scrolling. The site header, tabs and footer are hidden on this route.
  - **Status strip:** the worst river warning level and where; active NWS alerts and new feed events; "upd hh:mm · data hh:mm". It turns purple when the newest reading is over 30 min old.
  - **13 dam tiles** in basin order: code, status dot, pool vs what governs today (ft), and net cfs on the board's graded red / blue chip. Dams with every alert type off are dimmed (DET, BCL, GPR, FOS today).
  - **9 river gauges** with flow, tinted by the NWS warning level.
  - **Rain:** basin rain next 24 h / 72 h, and the past 24 h.
  - **Schedule:** today's release changes from the issued schedule (≥ 50 cfs and 10 %).
- A tile opens the full page (a dam's Trend Recorder). It refreshes every 5 min while on screen; pull down to refresh.
- **Installable:** manifest.webmanifest (name "Willamette", standalone, starts at #/glance, icons/), with sw.js registered by js/pwa.js. The service worker caches the app shell only (pages, scripts, styles, icons) and never data/ or the agency APIs.

## Add to phone (claude/ui-install)
- `install-desktop.png`, `install-android.png` (Pixel 7, with Chrome's install prompt available), `install-ios.png` (iPhone 13), `install-ios-installed.png`.
- The header has "📱 Add to phone", which opens #/install:
  - **Android:** an Install button when Chrome offers the prompt (js/pwa.js keeps it), else "⋮ → Add to Home screen".
  - **iPhone:** only Safari's Share → Add to Home Screen steps.
  - **Desktop:** both sets of steps.
  - **Installed** (display-mode standalone): "✓ Installed".
  - `?os=ios|android|desktop` forces a view.
- **iPhone widget without Claude:** docs/widget/willamette-scriptable.js for the free Scriptable app (medium / large). It shows the 72 h basin rain (total and 6-hour bars from data/weather/models.json), the highest river level and NWS alerts, and the dams with the largest |net| in cfs (data/glance.json). The data age turns purple past 30 min; a tap opens #/glance. It was dry-run against the repo's data with stubbed Scriptable classes; not yet run on a phone.
- **Android:** the installed app or the Claude app's widget. No APK.

## Add to phone, round 2 (claude/ui-install-2)
- `install2-header-{desktop,phone}-{before,after}.png`: "📱 Add to phone" is out of the header. The header and banner are back to their original layout. On desktop it is the last, quiet item of the tab row; on phones that item is hidden and a dismissible one-line bottom hint appears instead (`install2-hint-phone.png`). The hint is not shown in the installed app, on #/install or on #/glance.
- `install2-ios.png`, `install2-android.png`, `install2-desktop.png`: #/install now leads with the simplest step.
  - **iPhone:** "3 taps", with Safari's Share icon drawn: Share → Add to Home Screen → Add.
  - **Android:** Install button first.
  - **Desktop:** iPhone steps, then Android.
  - The Scriptable widget is folded under "Advanced: home-screen widget".
- `install2-glance-wind.png`: #/glance shows active NWS wind products (Wind Advisory, High Wind Watch / Warning) above the status strip. Their zones are shortened ("Cascades of Lane, Linn · South Willamette Valley · until Wed 2:41 AM"), and a Warning is red. The dam tiles follow the board's order (H.boardProjects). Gauges follow the board's River gauges list (its flow gauges), then Albany, Salem, Jefferson and Mehama.
- `install3-ios-widget.png` (round 3): the iPhone widget steps (under Advanced) are now 7 explicit numbered steps: install Scriptable → Copy script → paste, rename "Untitled Script" to Willamette, Done → run it once (the preview must show data) → add a Small / Medium / Large Scriptable widget → long-press, Edit Widget, Script: Willamette, When Interacting: Open URL or Run Script → wait about a minute.
  - "Copy script" now copies inside the tap; the text is fetched in advance because iOS refuses clipboard writes after an await. If the copy is refused, the script appears in a box to select and copy.
  - Alternative to copy / paste: the raw script file (raw.githubusercontent) → Share → Scriptable.
  - The script now checks the HTTP status and shows the failing file and reason on the widget (e.g. "glance.json: HTTP 404"). It has a compact small size and takes the 72 h rain from the same model file in every size. It refreshes every 15 min, or 5 min after an error.

## Stale inflow / outflow cells (claude/ui-stale-cells)
- `stale-cells-board-desktop-{before,after}.png`, `stale-cells-board-phone-after.png`, `stale-cells-glance-phone.png`. In the mock, USACE's computed inflow at LOP, GPR and DET stopped 9 h ago.
- **Board:** an inflow or outflow reading more than 3 h old (the series' own last time) shows its value in grey with a small "9h" badge. The tooltip reads "USACE inflow last posted 01:00 (9 h ago)". Net cfs shows "—", with "No net: …" as the tooltip. These readings are left out of the row's age chip, so the age is shown once.
- **#/glance:** like data/glance.json, a stale inflow is replaced by the 6-h mass-balance estimate (the pool's storage change + the outflow), marked "est". Without a rating for the estimate (GPR in the mock), the tile shows "— 9h". A stale outflow leaves no net at all.

## Assumed / held schedule targets (claude/ui-target-assumed)
- `target-assumed-schedule-{desktop,phone}.png` (Green Peter expanded). The mock latest.json gives GPR an assumed target and DET a held IRRM target.
- **Schedule tab:**
  - The Why column reads "(assumed)" for a target the schedule assumed, with the reason on hover, and "(IRRM, held)" for an ended published target kept at its last value.
  - The expanded details tag the target "ASSUMED" (dashed amber), followed by the reason, e.g. "held at its drawdown level until refill (1 Feb) — no published target in force", or "IRRM (last value, held since 2026-11-30)".
- **Board:** the vs-target tooltip adds one line from the issued schedule, e.g. "· Schedule target 785.0 ft [assumed]: held at its drawdown level …" or "· Schedule target 1,425.0 ft: IRRM (last value, held since 2026-11-30)".

## Forecast mockups (claude/ui-fcst-mockups)
- **River forecast at the control points** (data/forecast/controlpoints.json, NWPS 6-hourly ~10 d):
  - `fcst-peak-board-{desktop,phone}.png`: the River gauges board gains "Peak 5 d", the highest forecast flow in the next 5 days and its day ("38.3k Mon"), tinted by the NWS level it reaches (amber = action, soft red = minor, …). Gauges without a control-point forecast show "—". The tooltip gives the flow, stage, time, level, action flow and issue time.
  - `fcst-peak-tip-{desktop,phone}.png`: the geo map's gauge tooltip adds "Peak 5 d: … · level" and a 170 px hydrograph of the ~10-day forecast against the dashed action flow, with the peak dotted in its level colour.
  - The mock scales the real forecast up (Jasper ×4, Goshen ×3, Harrisburg ×1.7, …) so levels show.
- **NWRFC reservoir inflow:**
  - `fcst-inflow-trend-{desktop,phone}-after.png` (`-desktop-before.png` for comparison): in the Trend Recorder's Inflow / outflow strip, the NWRFC line now starts at the last observed inflow (a dashed continuation). Its key reads "NWRFC forecast issued hh:mm", and the summary row adds "NWRFC 7 d mean … cfs".
  - `fcst-inflow-compare-{desktop,phone}.png`: Compare gains an "NWRFC inflow" option (URL `fi=1`). Each dam panel then draws the forecast dashed after the observed inflow, labelled "NWRFC · mean … · issued hh:mm" (mean over the window shown).

## Wet / dry year + TDG per site (claude/ui-wetdry-tdg)
- **Basin balance** keeps its 4 × 2 grid. **Water year** runs down a 5th column over both rows; on a phone it sits full width at the end. It shows the verdict for the year to date (dry · below normal · normal · wet) tinted, with its % of normal, then precipitation and runoff %, then snow % once it counts (or the NRCS Apr–Sep forecast % once issued). The hover lists each sub-basin. It reads `data/wetdry/latest.json` from the data branch `claude/data-water-year`; the previews use that file's first real run (dry, 67 %). It shows "not published yet" when the file is missing.
- **TDG per site** (it is no longer a card cell):
  - a "TDG %" column on the reservoir board after Temp: the latest reading, amber above the 110% standard, the time on hover, "—" where not measured;
  - a "TDG" line in the map tooltip of Cougar and Dexter dams.
  - The Trend Recorder already has a "TDG below dam" layer.
  - USACE publishes TDG only at the Dexter and Cougar tailwaters. No River gauges row reports it, so that table gets no column (it would be all "—").

![totals desktop](wetdry-totals-desktop.png)
![totals phone](wetdry-totals-phone.png)
![board](tdg-board-desktop.png)
![map tip desktop](tdg-tip-dam-desktop.png)
![map tip phone](tdg-tip-dam-phone.png)

## Rogue basin on the basin switch (claude/rogue-ui)
A "WILLAMETTE · ROGUE" switch in the header. `?basin=rogue` is remembered and the switch keeps the page; the Willamette is the default and unchanged. The Rogue gets the same overview:
- **Basin balance:** inflow, release, net, storage, rain, runoff, and the water year (in the BPA cell's place).
- **Reservoirs:** Lost Creek, Applegate. **River gauges:** 10, with temperature and NWS peaks.
- **Geographic map:** rivers by flow with moving dots and warning levels; the Lost Creek, Applegate and Rogue valley drainages shaded by 72 h rain, the selected one outlined.
- **Rain chart:** data/rogue/weather/models.json, rain panel only (no ensemble, snow share or AR proxy for the Rogue yet).
- **Project tabs:** Trend Recorder per dam.

Hidden for the Rogue: Schedule, Scorecard and Fish; TDG; BPA; the NWS-alert and power cards; SNOTEL. River reaches, drainages, positions and rain are real files from claude/rogue-data; pool and flow readings are mocked.

![overview desktop](rogue-overview-desktop.png)
![overview phone](rogue-overview-phone.png)
![map desktop](rogue-map-desktop.png)
![map phone](rogue-map-phone.png)

## Reservoirs on the geographic map (claude/ui-geomap-lakes)
Each reservoir is drawn as water over the drainage shading, in both basins.
- **Colour:** deeper blue the fuller its conservation pool (key: lakes, % of conservation storage).
- **Halo:** the dam's status colour (amber when off its rule curve or governing target).
- **Label:** % full beside the dam's code ("HCR 77%").
- **Hover:** pool, governing target and the difference, % of conservation storage (or "below the conservation pool").

The outlines are real: `data/geo/lakes.json` / `data/rogue/geo/lakes.json` (USGS NHD waterbodies at their mapped pool, from claude/data-lakes). Pool readings are mocked, with a few raised to show the colour range.

![Willamette desktop](lakes-willamette-desktop.png)
![Willamette phone](lakes-willamette-phone.png)
![lake tooltip](lakes-tip-desktop.png)
![Rogue desktop](lakes-rogue-desktop.png)
## Forecast vs reality (claude/ui-fcst-reality)
A new **Forecasts** tab (`#/forecasts?d=DET`), linked from the Trend Recorder ("Forecast history ▸") for the selected dam. Per dam:
- **Rain:** every logged model run (six-model median, 6-h blocks; `data/fcst-log/rain`) is a thin line fanning off the rain that fell (bold; `data/fcst-log/obs`, then the live weather fetch for the hours the archive has not reached). Older runs are paler, the latest dashed, and busts / misses in the first 24 h get a red dot.
- **Skill strip:** forecast ÷ observed at 0–24 / 24–48 / 48–72 h, typical miss, runs, busts (`data/fcst-log/verify.json`).
- **Inflow:** every NWRFC run (`data/inflowfc-archive`) against the USACE inflow and release, plus NWRFC skill at 24 / 48 / 72 h.
- **Decisions:** each schedule decision with the inflow it assumed (dashed amber) and the release it set (dotted green). The marker goes amber at 15 % off and red at 30 %. With `data/schedule/decisions.json` (72 h: assumed vs actual, release in hindsight, "released for rain that did not come") once that file fills; until then the daily issues, comparing the plan's 7-day mean inflow with the 7 days that came.
The forecast runs, observed record, skill and schedule files are real. In the previews, only the release line and the latest hours of inflow and rain are mock readings.
![desktop](fcst-reality-DET-desktop.png)
![phone](fcst-reality-DET-phone.png)
## Assistant fish + gate-height calculator (claude/ui-assistant)
A dock bottom-right on every page (not on #/glance): a small calculator button above the chat fish.
- **Avatar options** (flat, muted, slight anime eye; a slow bob, a tail flick and a blink every few seconds, still under reduced motion): 1 salmon in a concrete porthole · **2 bull trout swimming at the surface (the owner's pick, the default)** · 3 salmon below a spillway gate. The trout sits in a round water vignette with the waterline across its body, the lower half seen through darker water and ripples at both ends. Chosen in js/assistant-config.js (`avatar`); preview any with `?fish=1`.

![bull trout, large / 56 px / 30 px](assistant-trout.png)
- **Chat:** "Ask about flows, pools, rain", suggested chips, a 500-character input, replies as escaped text with bold / code / bullets only, a provisional-data footer, history in sessionStorage. States: "Assistant not connected yet" (no endpoint configured), thinking, "Busy right now: try again in a few minutes" (429), offline. It talks to the explore session's Worker (claude/chat-worker, worker/README.md "API"): GET /config (enabled, Turnstile site key, passcode), then POST /chat with the last turns, basin, page, the session token from the previous reply and a Turnstile token when there is no session. Refused answers show muted; each reply notes the tools used and the data time. Error codes map to: verify again (once), passcode, busy, resting until tomorrow, switched off, offline.
- **Calculator:** Current gate height / Current flow / Desired flow → Required gate height (= height ÷ flow × desired), live; last inputs remembered; ✕ or Esc closes.
The previews use a mock endpoint for the conversation and the rate-limit state.
![avatar options](assistant-avatars.png)
![closed desktop](assistant-closed-desktop.png)
![calculator desktop](assistant-calc-desktop.png)
![chat desktop](assistant-chat-chat-desktop.png)
![not connected desktop](assistant-chat-offline-desktop.png)
![closed phone](assistant-closed-phone.png)
![calculator phone](assistant-calc-phone.png)
![chat phone](assistant-chat-chat-phone.png)
![rate limited phone](assistant-chat-rate-phone.png)

## Dock polish (claude/ui-dock-polish)
- **Square gone:** the fish showed as a square until the chat was opened. Each avatar copy clipped itself through the same id, and the dock's copy pointed at the one inside the hidden panel, which does not clip. Each copy now has its own id.
- **Brighter trout:** water, body, spots, ripples and rim lifted a notch.
- **Calculator:** a bare, brighter icon with no box. The keyboard focus ring stays (:focus-visible only).

![before](dock-before-desktop.png) ![after](dock-after-desktop.png) ![before phone](dock-before-phone.png) ![after phone](dock-after-phone.png)

## Dock polish 2 (claude/ui-dock-polish-2)
- **About 30 % larger:** the fish is 72 px (was 56), the calculator 46 px with a 29 px icon. Both stay inside the phone's safe area, and the popups moved up to clear them.
- **Brighter:** clear teal water, a gold-olive trout with bigger, lighter spots, a light rim; the calculator icon is near white.
- **Turnstile:** its box stays collapsed unless Cloudflare needs the person (before-interactive), and closes again as soon as there is a token or an error, so its "Success!" no longer stays in the panel. It comes back only if the Worker asks again.

![before](dock2-before-desktop.png) ![after](dock2-after-desktop.png) ![before phone](dock2-before-phone.png) ![after phone](dock2-after-phone.png) ![trout](assistant-trout.png)

## Overview top (claude/ui-overview-top)
- **One top row on the page's two columns:**
  - **Left:** the area alerts (wildfire, NWS, power) as one-line chips, and the basin balance as a compact 3-column grid: inflow, release, net / storage, runoff 72 h, BPA / water year, then filling / drafting most.
  - **Right:** the selected basin's rain and atmospheric-river chart, at the board's width.
  - The two cards end on the same line.
- **Below:** the map (left) and the board (right) as before. The map card keeps its legend; the selected dam's rain line went with the chart.
- **Rain chart with either map:** it follows the selected dam with the geographic map and with the schematic.
- **Narrow screens and phones:** alerts, rain chart, basin balance, board, map. Between phone and desktop the balance is one strip of cells and the chips sit in a row.
- **Chips:** a click opens the full card over the page.
- **Rain cells gone:** the basin balance no longer has "Rain · next 24 h / past 24 h"; the rain chart and the board carry rain.
- **Map | Schematic:** one small toggle at the right of the map header.
- **% rain folded in:** the old "% rain" panel showed how much of the basin lies below the snow level. It is now the grey top of each rain bar ("falls as snow"), with "next 72 h: X % falls as rain" in the rain panel.
- **No flicker:** the map and the rain chart are rewritten only when their content changed. Over three 60 s refreshes: 11 → 0 rewrites each, so a hover or pinned tooltip stays put.

![before](overview-top-before-desktop.png) ![after](overview-top-after-desktop.png) ![before 1100 px](overview-top-before-1100.png) ![after 1100 px](overview-top-after-1100.png) ![chip open](overview-top-chip-open-desktop.png) ![before phone](overview-top-before-phone.png) ![after phone](overview-top-after-phone.png)
## Calculator: Site + rating table (claude/ui-calc-site)
- **Site** (top of the calculator): the board's dams in board order (the Rogue's on ?basin=rogue). Choosing one fills Current flow with its latest outflow; it stays editable, and the choice is remembered.
- **Book button** ("Rating table"): under Required gate height, one line per gated structure with the opening the CWMS 2-D rating (Opening, Elev-Forebay; Flow) gives for Desired flow at the current pool, per gate when several open together ("RO 1.60 ft ×4"). Shows "> max" / "< min" outside the table and "no rating" where none is published.
![calculator desktop](assistant-calc-desktop.png) ![calculator phone](assistant-calc-phone.png)

## Rain card: past forecast runs (claude/ui-rain-runs)
- **Off by default:** the card looks as before, plus a small "‹ past runs ›" at the right of its header.
- **Step back:** ‹ goes to the newest earlier run, then older ones, up to 7 days (data/fcst-log/rain, one per model cycle). The label shows the run's age ("−29 h", "−3 d"); hover gives its time. › steps newer; "now" clears it.
- **Overlay:** the picked run's running total (amber line) and its 6-h blocks (amber outlines) over the current forecast, in place of the dashed "earlier forecast" line. The header reads "was 1.21 in −29 h" for the same 72 h; the crosshair readout gives the run's total at that hour.
- **Follows the selected dam** with either map. The minute refresh does not redraw it (no flicker).
- Previews use mock past runs that are drier and later the older they are.

![off](rain-runs-off-desktop.png) ![on](rain-runs-on-desktop.png) ![off phone](rain-runs-off-phone.png) ![on phone](rain-runs-on-phone.png)

## Dock calculator as the math (claude/ui-calc-table)
- **Layout:** Site on top, then `[gate ft / flow cfs] × [target cfs] = 9.23 ft`, with micro-labels "now", "target" and "gate". About 40 % shorter than before.
- **Rating tables:** below the line, a bare book icon and "Check the rating tables" form one button; both light up cyan on hover.
  - On click (~320 ms), the label fades and slides left, dots grow in beside the book, then the lines cascade in.
  - A cached table still shows the dots for 120 ms.
  - The book then stays as a small icon to collapse. With reduced motion the swap is instant.
- **Openings:** the fewest gates that pass the target at the current pool (Lookout Point ROs, 6,000 cfs at 768 ft: 3 gates, 9.99 ft; it used all 4).
  - When more than one count works, the "×3" is a small menu of only the possible counts (within the rating).
  - The pick is remembered per site.

![before](calc-table-before-desktop.png) ![after](calc-table-after-desktop.png) ![book: closed, hover, loading, results](calc-table-book-desktop.png) ![transition frames](calc-table-transition-strip.png) ![transition](calc-table-transition.gif) ![before phone](calc-table-before-phone.png) ![after phone](calc-table-after-phone.png) ![book phone](calc-table-book-phone.png)

## Dock calculator fixes (claude/ui-calc-fixes)
- **One row per structure:** Cougar's three regulating-outlet ratings (per gate ×2, and both gates) are one "RO" row: the per-gate rating with the ×1 / ×2 menu. The both-gates rating is used only if no per-gate one loads. Blue River's two are one row too.
  - Every other dam already had one rating per structure. Detroit's upper ROs keep their own row; CWMS publishes no lower-RO rating for Detroit.
- **New site, blank numbers:** changing the site clears gate height, both flows and the result, and closes the tables. Nothing is filled in or run for the new site.
- **Book refreshes:** with the tables showing, the book refreshes them (dots, then the lines). The label comes back only when the numbers are cleared.

![CGR before / after](calc-fixes-cgr-before-after.png) ![site change](calc-fixes-site-change.png) ![book refresh](calc-fixes-book-refresh.png) ![phone](calc-fixes-phone.png)

## Rain card, 16 days (claude/ui-rain-16d)
- **16-day window** (needs data's 16-day models.json; with the current 7-day file the chart is unchanged).
- **Readable near term:** past 7 days the time axis is split. The next 72 h keep a third of the width (the 24 h / 72 h markers stay) and days 4–16 are compressed. Day labels thin out where they would crowd.
- **Lower confidence:** after day 7 (or where ECMWF ends, if sooner) the chart is hatched, its bars lighter, with a small "lower confidence" tag at the boundary. Where ECMWF ends (~343 h) only GFS is left: darker still, bars fainter, "GFS only". The window ends at the last hour with a value; the ensemble band stops where the ensembles end.
- **Past runs** stay at their 7-day horizon.
- Previews use mock days 8–16 (two storms) with data's measured end hours (ECMWF 343 h, GFS 378 h).

![16 days](rain-16d-desktop.png) ![with a past run](rain-16d-run-desktop.png) ![phone](rain-16d-phone.png)
## Calculator: current flow on a site change (claude/ui-calc-flow)
- Changing the site still clears gate height, desired flow, the result and the rating tables, but fills Current flow with the new site's latest outflow. The tables do not run on their own.
![site change](calc-flow-site-change.png)

## Chat: browser check in a fresh profile (claude/ui-chat-verify)
- **Slow challenge:** when Cloudflare asks the person, the check waits as long as the challenge shows, in a clearly marked box ("Quick check: confirm below"). It is never reset mid-way. The 20 s limit applies only when Turnstile never asks or answers.
- **Errors at once:** a Turnstile error or expiry answers immediately with its code. One check runs at a time, and a fresh unused token is reused.
- **Short notes, each with "Try again":**
  - "Verification blocked by this browser or network": the script did not load (ad blocker, school or work network). Try again loads it again.
  - "Verification didn't finish": timed out.
  - "Verification failed (code)": a Turnstile error.
- **Test:** `scripts/chat-verify-test.js` runs each case in a fresh profile with a mocked Turnstile and a fake clock, in CI after smoke. On main's code it reproduces the demo failure: the 25 s challenge was reset and posted without a token.

![challenge, passed, error, blocked, timeout](chat-verify-states.png)

## Calculator: your reading ± net = total (claude/ui-calc-net)
- **Second row:** `[ box ]  +0.46  =  12.96` under the main equation.
  - Net is the required minus the current gate height, signed, in ft.
  - Type your own gate reading in the box; total is that reading plus the net. Empty box: just the net, total "—".
- **Box:** remembered with the other inputs, cleared on a site change.

![desktop: empty box, +net, −net, site change](calc-net-desktop.png) ![phone](calc-net-phone.png)

## Compare "vs tgt" colour (claude/ui-compare-tgt)
- **Same thresholds as the board:** amber when the pool is more than 2 ft above or 10 ft below the target (it used ±10 ft both ways). Red still means it crossed the target in the last 24 h.
- **Hover:** the value says why it is coloured ("More than 2 ft above the target", "Crossed the target in the last 24 h").
- **Trend card:** its "vs target" line uses the same thresholds.

![Fern Ridge 3.1 ft above: before / after](compare-tgt-before-after.png)
## Tools page, tidied (claude/ui-tools-tidy)
- **Picker:** pill groups like the header basin switch, dams by river, then gauges; the selected one lit cyan.
- **Summary card:** one compact card for the site, in the Compare panels' style: name, the Pool box (which feeds every card), vs rule, In, Out, Net and the time.
- **Three groups:** Storage (pool ↔ storage, level at a time, target by a time, volume · flow · time), Releases · gates (gate opening ↔ flow, spillway included) and Downstream (gauge stage ↔ flow, travel times). Plain headings, no descriptions.
- **Folded cards:** each card is one header line with its key result ("768.40 ft → 107,304 ac-ft", "3,206 cfs") until clicked. Which cards are open is remembered; all start folded. Enter / Space work too.
- **Height:** the page on open goes from ~775 to ~375 px tall on a desktop, and ~1,310 to ~760 px on a phone.
![before](tools-before-desktop.png) ![after](tools-after-desktop.png) ![two cards open](tools-open-desktop.png) ![a gauge](tools-gauge-desktop.png) ![before phone](tools-before-phone.png) ![after phone](tools-after-phone.png)

## Compare controls (claude/ui-compare-controls)
- **Fit window:** always on, button removed. Old links with fit=0 still open, fitted. ⛶ kiosk stays.
- **Shared cfs** (one cfs scale for every flow strip): dropped. Recommended because it is niche and flattens small dams (Fern Ridge, 200–350 cfs) next to big ones. Each strip keeps its own scale, labelled at its axis.
- **NWRFC inflow:** always on, button removed. Recommended because it is the one forward look at inflow, costs no space and is drawn faintly. It is the dashed continuation of the inflow line with a tiny "NWRFC" at its end; the issue time and mean are in its hover title. Not on 30 d.

![Shared cfs: off / on](compare-shared-cfs-off-on.png) ![NWRFC inflow: off / on / branch](compare-nwrfc-off-on-after.png)

## Trend line (claude/ui-trend-line)
- **What it is:** js/trendfc.js's short-range trend: where the inflow goes over the next 12–24 h from its recent slope and the rain already fallen.
- **Trend card:** the matching pool line on the main chart, holding the same release as the pool forecast (24-h mean outflow), and the trend inflow on the inflow / outflow strip.
- **Compare:** the trend inflow on each modelled dam's flow strip.
- **Style:** one muted lilac short-dashed line with a faint p10–p90 band and a tiny "trend" tag at its end. It stops at each dam's tested horizon. Legend "trend, to +N h", with "rain + slope model, tested 2023–26" on hover.
- **Where:** none at Fall Creek, Detroit or Green Peter (and the unmodelled re-regulating dams), nor when the inflow is stale.
- **Preview data:** real anchors from the data branch (glance.json at 06:15 UTC Dec 27: pools, inflow, outflow; observed 6-h inflow and rain blocks; the latest logged rain forecast; real storage ratings; the real NWRFC inflow forecast; the fitted params). Only the hourly inflow between the 6-h blocks is interpolated. The live APIs are blocked from the build sandbox. The jump to ~3,200 cfs at "now" in the outflow strips is the preview's mocked USGS gauge, not real.

![Lookout Point](trend-line-lookout-point.png) ![Cougar, Dorena, Blue River](trend-line-cgr-dor-blu.png) ![Compare](trend-line-compare.png) ![Detroit: none](trend-line-detroit-none.png)

## Trend line starts at the latest reading (claude/ui-trend-anchor)
- **The bug:** the trend model starts from its 3-h mean inflow, so after a fast change its line began away from the latest reading.
- **The fix:** the line starts exactly at the latest plotted inflow (the strip's own line, and Compare's own line). The offset eases out linearly over the dam's whole horizon, band included, reaching the model's own value at the horizon. The pool line follows from it, so it starts at the current pool with no kink.
- **Why over the horizon** and not 3 h: on the 2025–26 hourly history (about 5,600 forecasts per dam), it beats the model alone at 3 h at every dam (LOP 194 → 181 cfs mean error, FRN 83 → 75, DOR 35 → 31) and never loses at a longer lead. A 3-h ease equals the model at 3 h.
- **Real rises** (the model fed the real hourly inflow and basin rain; the observed rain stands in for the forecast):
  - On the Dec 19 2025 storm at LOP and BLU, the trend keeps rising with the observed inflow and falls short of the real crest; it does not drop back on a rising limb.
  - On the slow rise at LOP on Feb 25 2026, the model levels off while the inflow kept climbing. That is a model limit, raised with data.
- **Live state:** LOP and DOR on the current data.

![real rises: observed, what happened, the drawn trend, the model alone](trend-anchor-real-rises.png) ![live state](trend-anchor-live.png) ![Compare](trend-anchor-compare.png)

With data's fixes (`claude/data-trend-fixes` @ 98ddd31 + params from `data-claude-data-trend-fixes` @ a2b92ef, not merged), same five rises and a live
board where LOP inflow jumped 1,500 cfs in the last 2 h. The band no longer drops to 0 (DOR) and scales with the line; the
newest partial hour now counts (model start 4,244 instead of 3,744 cfs). LOP Feb 25 still levels off: HCR was releasing
stored water, which the model cannot see.

![real rises with the fixes](trend-fixes-real-rises.png) ![live, LOP jump of 1,500 cfs](trend-fixes-live-jump.png)

Upstream release (`claude/data-trend-upstream` @ 392b5f0 + params `data-claude-data-trend-upstream` @ 30c5da5, not merged):
the trend now gets the release of the dam above (LOP <- HCR, DEX <- LOP, BCL <- DET, FOS <- GPR): its outflow over the
last 72 h, then the issued schedule ahead. Dexter, Big Cliff and Foster get a trend only with it; Dexter and Big Cliff
(held in their power pool) draw only the inflow trend, no pool line. Mock data (Foster, Dexter):

![Foster with the Green Peter release](trend-upstream-foster.png) ![Dexter: inflow trend only](trend-upstream-dexter.png)

Fall Creek (`claude/data-trend-fal` @ 08bb9a9 + params `data-claude-data-trend-fal` @ 506fa4e, not merged): the site now
fetches USGS 14150800 (Winberry Creek near Lowell) with the other gauges and passes it to the model, which needs it for
FAL (12-h horizon). Mock data, time-shifted to now:

![Fall Creek trend with the Winberry Creek gauge](trend-fall-creek.png)

## USACE not responding banner (claude/ui-cwms-down)

When CWMS hangs or fails and no forebay reading arrives at all, the delayed banner (which ages the newest USACE
reading) stayed hidden. Now the same banner says "USACE data not responding since …" (the time from
`H.http.status()` once data's circuit breaker, `claude/data-cwms-timeout`, is merged; without it, no time). Mocks with
every CWMS request failing, data's js/data.js routed in:

![USACE not responding](cwms-down-banner.png)

## USACE not responding: since when USACE went down (claude/ui-outage-since)

The banner's time showed when the page was opened (the browser's first failure). Now it comes from data/glance.json
feeds.usace.since (written by the alerts run), else the newest USACE reading the page holds, else no time. Mock with
every CWMS request failing and feeds.usace.since = 2026-12-29 07:00 UTC:

![since 11:00 PM PST](cwms-down-since.png)

## Level at a time: inflow receding after a storm (claude/ui-calc-recede)

When the entered inflow is more than twice the dam's typical inflow (data/geo/flowrange.json p50), the card adds a
line with the inflow receding toward that typical value with a 7-day time constant (outflow held), as
time_to_target does. On by default, one checkbox under More inputs → Inflow; not at Dexter, Big Cliff, Foster, nor
with the NWRFC option. Lookout Point, 6,000 in / 3,000 out for 7 days (mock pool):

![receding inflow line](calc-receding-inflow.png)

## Dock calculator: gage ⇄ cfs, ramp rate, auto ramp (claude/ui-calc-ramp2)

Replaces the ramp-time line (claude/ui-calc-ramp, not merged). Three small things under the net row:
`[ gage ft ] ⇄ [ cfs ]` for the gage below the dam (USGS rating; typing either fills the other); "Ramp 0.2 ft/hr ≈ 241
cfs", the limit in force now for that direction (day / night by the clock, rule on hover) with its cfs at the current
stage; "Auto ramp −" takes one step off Current flow (and the gage row), not past the desired flow. Peaking dams:
"Ramp set at Dexter". Dexter after two clicks from 1,200 cfs; Lookout Point:

![Dexter](calc-ramp2-dexter.png) ![Lookout Point](calc-ramp2-lookout.png)
## Compare during a USACE outage: history kept, gaps marked (claude/ui-compare-history)

Cause of the short lines: the browser's saved copy kept only the last 24 h, so a page opened while CWMS was down
had one day of USACE history for every dam (not only HCR / LOP / DEX). Now the saved copy keeps the full 7-day window
(24 h only if it is too big for storage); pool and outflow before the first USACE reading are filled from the USGS
lake / below-dam gages; and where USACE history is still missing while CWMS fails, the panel shades it "USACE history
unavailable". Mocks: a visit with CWMS up, then a reload with every CWMS request failing.

7-day copy (new visitors): ![full week](compare-outage-7d.png)

A 24-h copy from before this change: ![gap marked](compare-outage-gap.png)

## Rain card: earlier forecasts in plain Pacific time (claude/ui-runs-plain)

No more "12Z" cycles in the card: "Earlier forecasts ‹ −4 d Sat 1 AM › now" (the age first, then the forecast's Pacific
time), "was 0.26 in · Sat 1 AM forecast" in the header, "▲ +0.41 vs Sat 4 AM forecast" when no earlier forecast is
picked, "Runs ECMWF today 4 AM · …" under the card. Past AR runs are not archived yet (data asked to log them), so the
AR row says so while an earlier forecast is shown. Mock, 4 days back:

![earlier forecast](rain-earlier-forecasts.png)

With data's AR archive (data/fcst-log/ar, logged from the first weather run after its merge), the picked forecast's AR
proxy is drawn as an amber outline over today's; "past AR not archived yet" stays only for cycles before the archive.
Mock archive row:

![earlier AR outline](rain-earlier-ar.png)

## Auto ramp sets the target (claude/ui-ramp-noclobber)

Auto ramp no longer writes into Current flow. It sets Desired flow (the target) to Current flow ∓ one allowed ramp step,
so the gate result is the gate for that step; clicks do not stack (always one step from Current flow). Dexter, gate
3.2 ft at 1,200 cfs: target 955 cfs → gate 2.55 ft:

![auto ramp sets the target](calc-ramp-noclobber.png)

## Ramp: high / low flow period (claude/ui-ramp-period)

js/ramps.js period(): high if the release or the 6-h inflow is at or over the dam's threshold, or 1 Nov – 30 Apr with
the pool more than 1 ft over the governing target (Dexter: Lookout Point's); otherwise low ("?" when inputs are
missing). Hills Creek's threshold is now 2,000 cfs (WFOP MFW-2), also in the ramping sheet. The dock calculator tags
the period above the ramp line, ⇄ flips it by hand (per site, this session), and the ramp rate / Auto ramp follow it.
Dorena (inflow trigger; no high-flow table, so the low rates stay) and Dexter flipped by hand:

![inflow trigger](calc-period-inflow.png) ![set by hand](calc-period-manual.png)

## − ramp / + ramp (claude/ui-ramp-both)

Two small buttons replace Auto ramp: "− ramp" sets Desired flow to Current flow − one down-step, "+ ramp" to Current
flow + one up-step (the period from the tag / ⇄, day / night and the Jan–Mar night rate, ft/hr through the gage
rating). The line shows both limits ("↓ 0.2 ft/hr ≈ 151 · ↑ 200 cfs/hr"). No published up limit: "+" disabled
("No published up-ramp limit"); peaking dams: both disabled. Always one step from Current flow. Hills Creek after "+",
Cottage Grove:

![Hills Creek](calc-ramp-both-hcr.png) ![Cottage Grove](calc-ramp-both-cot.png)

## "= inflow" and the calculator icon (claude/ui-ramp-both)

The ramp row is now [−] [+] [= inflow]. "= inflow" sets Desired flow to the dam's inflow (6-h mean, else the latest
reading), or to one allowed step toward it when it is farther (tooltip: "Target = inflow 1,340" / "Inflow 833: one
step max → 800"); disabled "No inflow". A small calculator icon on each dam's Compare card and beside the trend
recorder's dam name opens the dock calculator on that dam (Current flow filled, as picking it in the menu). Cougar
at 600 cfs; Compare; the recorder:

![= inflow](calc-match-inflow.png) ![Compare icon](compare-calc-icon.png) ![recorder icon](recorder-calc-icon.png)

## Ramp buttons under TARGET (claude/ui-ramp-near-target)

[−] [+] [=in] now sit right under the TARGET box, so a click visibly changes the box above it; the ramp limits
("Ramp ↓ 0.2 ft/hr ≈ 151 · ↑ 200 cfs/hr") and the period tag + ⇄ follow just under the equation. The old ramp row lower
down is gone; the popup keeps its width. Hills Creek after "−" (desktop, phone):

![desktop](calc-ramp-near-target.png) ![phone](calc-ramp-near-target-phone.png)

## River gauges: Monroe and forecasts on Compare (claude/ui-river-gauges)

Long Tom at Monroe (USGS 14170000) is a tracked river gauge now (Compare, the recorder, the map's board gauge, Tools,
glance); it has no NWS forecast point. Compare river cards draw the NWS forecast (NOAA NWPS) dashed from the latest
reading and add one line "Fcst crest 12,200 cfs Sun 3 PM · action …" — nothing without a forecast (Monroe). The
recorder already drew the forecast and its 7-day peak. Mock forecasts:

![Compare](river-compare-forecast.png) ![recorder, Harrisburg](river-recorder-forecast.png) ![recorder, Monroe](river-recorder-monroe.png)

Albany, Salem, Mehama and Jefferson are tracked gauges too now (NWS forecast points ALBO3, SLMO3, MEHO3, JFFO3): Albany
and Salem under Rivers, Mehama and Jefferson with the Santiam dams; on the map they are board gauges (Corvallis,
Waterloo and the tributaries stay small map-only gauges):

![map](river-gauges-map.png) ![Compare](river-gauges-compare.png)

## River forecasts strip (claude/ui-river-strip)

Built as in the approved mock: above the cards on Compare, one row per gauge with an NWS forecast issued in the last
24 h — now → crest (cfs), crest time, a bar of crest stage vs action (amber at action, red at minor), crest / action ft.
Hidden when no gauge has a fresh forecast; a row shows that gauge's card (adds it if it is not picked) and scrolls to
it; not in kiosk mode. The per-card crest line stays. Phone: the bar under each row, the ft text dropped. Mock
forecasts (desktop, phone):

![desktop](river-strip-desktop.png) ![phone](river-strip-phone.png)

## River forecasts, redesigned (claude/ui-river-strip2, preview — not merged)

Compact and muted: one summary line "River forecasts · 6 rising · 1 to action ▸" that opens a small table with labeled
columns — Gauge · Now · Forecast peak (next 7 d) with the change and ↑ rising / ↓ falling / → steady · When · a 7-day
NWS stage line (gray; amber above action, red above minor flood) with dashed, labeled action (and, once reached, flood)
lines and day ticks. Sorted closest to action first; gray ink, colour only for action / flood; no green. Open by default
only when a gauge reaches action (then remembered as last set). Mock forecasts with Harrisburg reaching action:

![open, desktop](river-strip2-open-1100.png) ![open, phone](river-strip2-open-390.png)
![collapsed, desktop](river-strip2-closed-1100.png) ![collapsed, phone](river-strip2-closed-390.png)

Tweaks: each sparkline scaled to its own forecast (a normal rise reads as a shape); action / flood dashed lines only
when inside that range or within ~20 % above its top, else a right-edge label ("act 22 ↑" = above the chart); each
level faint gray while the peak is below 80 % of it, amber (action) / red (flood) from there.

## Compare top: two columns, forecasts by region, square chips (claude/ui-compare-top, preview)

Selections (dam / river chips, range, legend) on the left, River forecasts on the right (stacked below 900 px, the
forecasts under the selections); the cards grid stays full width below. The forecasts split into a Willamette block
and a Santiam block, each with its own summary line and open / closed state (a region without a fresh forecast is
dropped); the table narrows with its column (trend word, then When and the change, then Now drop out). Chips use a
5 px radius instead of the pill everywhere `.chip` is used. Mock: Harrisburg at action, Santiam quiet (1440, 1100, phone):

![1440](compare-top-1440.png) ![1100](compare-top-1100.png) ![phone](compare-top-390.png)

Chip grid (update): a fixed, right-aligned label column and every chip row starting at the same x — Willamette dams,
Santiam dams, Willamette rivers, Santiam rivers (Mehama, Jefferson moved out of the dam row), each with its All; then
All dams / All gauges together; then the range. Smaller chips (24 px, 10 px type) with uniform widths (dams 38 px,
rivers 84 px, the row Alls 38 px, All dams / All gauges 84 px); the legend starts at the chip column. At 1100 px every
dam row fits on one line.

## One Weather page + compact page menu (claude/ui-weather-merge)
Weather and Forecasts are one page with three sub-pages in the panel head: **Outlook** (`#/weather`: map, basin table, selected-basin chart, runs by model), **Storm tracker** (`#/weather/storm`) and **Forecast vs reality** (`#/weather/history?d=LOP`, the old Forecasts page; `#/forecasts?d=X` still works and lands there). Forecast vs reality opens on the basin picked in the Outlook.
- Synced with the Overview rain card: the Weather page now has **Earlier forecasts** (step back through the last 7 days of runs) with the logged AR outline, drawn by the same `chart()` and loader as the card. The basin table gains the board's **24 h → next** rain, with the same impact tiers from one shared helper (`js/weather.js`).
- Storm tracker: four official images, each with a "loaded HH:MM" stamp and the source's update cadence, reloaded on that cadence; click opens full size. Sources: NOAA OPC Pacific surface analysis, NOAA WPC fronts and pressure (now / +24 h / +48 h), GOES West Pacific Northwest GeoColor (NESDIS STAR): the tile shows the ~200 KB still, and the 7 MB loop loads only when opened; NWS Pacific Northwest radar loop. The coordinator checked the URLs (the final ones, no redirects). If an image fails to load, the tile says so and links the source page. The previews use stand-in images because this sandbox can't reach NOAA.
- Page menu: 11 pages instead of 12, with six tabs (Overview, Compare, Weather, Schedule, Tools, Fish) plus **More** (Scorecard, Alerts, Sources, Docs, Add to phone). When the current page is under More, the button shows its name. On phones (≤ 760 px) a single ☰ button names the current page and opens the full list.
- weather-merge-nav-desktop.png, weather-merge-nav-more.png, weather-merge-nav-phone.png
- weather-merge-outlook.png, weather-merge-outlook-phone.png, weather-merge-earlier-forecasts.png
- weather-merge-storm.png, weather-merge-storm-phone.png (radar image failing), weather-merge-storm-open.png
- weather-merge-history.png
## Compare: forecast window (claude/ui-fc-window)
The chart's right edge is the later of now + the range's usual look-ahead and the end of the NWS / pool forecast (capped at 16 days), so a 7-day NWS forecast shows in full on 3 d and 7 d. Day ticks stay daily up to ~16 days, so they cover the future part. An open circle marks the forecast crest.
- fc-window-3d.png — Salem, 3 d, 7-day mock forecast
- fc-window-7d.png — Salem, 7 d

## Weather on one page, storm watch with pressure and rain forecast; USACE outage detail (claude/ui-weather-one)
- **USACE outage, which series:** the banner gets a fold-out line listing the USACE series that are behind, per dam (pool / inflow / outflow / storage), and what stands in for each: the USGS lake gauge, the gauge below the dam, or "none, last <time>". It also shows for a partial outage ("Some USACE series are behind — HCR, GPR, DET, FOS"). On the Overview board and in Compare the affected values carry the stale colour, dotted, with "USACE pool feed down since …, showing USGS lake gauge 14180500" on hover. Source: `js/feedhealth.js`. Previews: outage-banner-list.png, outage-board.png, outage-compare.png (a mock outage of DET pool / inflow / storage, FOS pool, HCR inflow, GPR inflow / outflow).
- **One Weather page, no tabs:** the Outlook first, then **Storm watch**, then **Forecast vs reality** folded at the bottom. `#/weather/storm` scrolls to Storm watch; `#/weather/history?d=DET` opens Forecast vs reality and scrolls to it.
- **Storm watch:** basin pressure chart, satellite, radar, WPC fronts (now / +24 h / +48 h), WPC rain forecast (Day 1 / 2 / 3 / 7 days) and the OPC North Pacific map, each with a one-line caption on how to read it.
- **Basin pressure:** mean sea-level pressure over the basin, past 2 days plus 7 days ahead, in hPa and inHg, from one small Open-Meteo request. A fall of more than 3 hPa in 3 h is amber and labelled "falling: storm approaching".
- Previews (stand-in images; the pressure data is mocked): weather-one-top.png, weather-one-storm.png, weather-one-phone-top.png, weather-one-phone-storm.png, weather-one-phone-bottom.png.

## Compare: flow axis from the observed flow; taller flow chart; one right edge (claude/ui-compare-scale)
- **Flow axis:** fits the **observed** inflow and outflow in the chosen past window, plus a dam's short trend line. It has 10 % padding, is at least max(100 cfs, 10 % of the mean) tall, and no longer starts at 0. Forecasts don't widen it: the NWRFC inflow forecast (dams) and the NWS forecast (river flow) are clipped at the edge, with "↑ 8,723" / "↓ 1,182" where they leave. A river's action line joins only when it falls inside.
- **Taller flow chart:** a dam card's flow chart now takes about 40 % of the plot (it was a thin strip of about 20 %); the pool keeps the upper part.
- **Right edge:** one edge for every card. It is the range's look-ahead, extended to the longest pool forecast or NWS river forecast among the shown cards, capped at 16 d. Each line stops where its data ends.
- compare-scale-3d-before/after.png, compare-scale-7d-before/after.png: Lookout Point (in 1,266 vs out 1,200, a 66 cfs gap), Foster (1,351 vs 1,418), Dexter (3,191 vs 3,180) and Salem, with the same mock data before and after.

## Fish: day / night for the ramp-rate cutoffs (claude/ui-fish-sun)
- A thin arc over the fish bubble runs from sunrise (left) to sunset (right), with the sun by day or the moon at night on it, showing how far through the day or night it is. Times come from `ramps.sun` over the basin. At night the bubble is tinted darker.
- A small label beside the bubble reads "Day · sunset 4:41 PM" or "Night · sunrise 7:46 AM". Within 30 min of the cutoff it turns amber: "sunset in 18 min".
- 1 Jan – 31 Mar the label has a second line, "night rate all day (fry)". The hover text names the down-ramp limit in force now: day 0.2 / night 0.1 ft/hr at most dams.
- The calculator's ramp line gets a small day / night / night rate (fry) tag from the same state. The tag is hidden in the flood-season (high-flow) regime, whose limits don't change between day and night.
- Clicking the fish still opens the chat.
- fish-sun-day.png (2 Jan noon), fish-sun-night.png (10 PM), fish-sun-soon.png (18 min before sunset), fish-sun-jul.png (July: no fry line), fish-sun-phone.png, fish-sun-calc.png.

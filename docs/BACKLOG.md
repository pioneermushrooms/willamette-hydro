# Backlog

Shared list of ideas and open items, so they survive across Claude sessions. Read it at the start of a session;
update it when an item is done or a new idea comes up.
Format: `- [ ] item — context (area: ui | schedule | data)`. Move finished items to **Done** with the date.

## Open
- [ ] Phone notifications via ntfy for alerts (offered, not yet decided) — (area: data)
- [ ] Improve Santiam schedule modeling: DET MAE ~930 cfs; BCL/FOS simulated pools drift 17–24 ft vs 3–5 ft actual in the backtest — (area: schedule)
- [ ] Confirm the 00:00 / 12:00 Pacific schedule runs keep landing on main — (area: data)
- [ ] Cloud environment that allows cwms-data.usace.army.mil and api.waterdata.usgs.gov, so sessions can test live APIs without the probe workflow (owner approves from the app) — (area: coordinator)
- [ ] Project permissions in .claude/settings.json (owner to add) — (area: coordinator)
- [ ] Per-project ramp-rate table (likely js/ramps.js). The calculator already uses it when present: `HYDRO.ramps.get(code) -> { up, down, unit: 'cfs' | 'ft', src }` sets the c2-ru / c2-rd defaults (js/views/calc.js `rampDefaults`; falls back to 100 cfs/hr, 0.2 ft/hr). Load it before js/views/calc.js renders — (area: schedule → ui)
- [ ] Merge branch claude/ui-calc-fill (drawdown / fill planner, BiOp min-outflow prefill) when the owner approves — (area: coordinator)

## Done
- 2026-12-03 (branch claude/ui-calc-fill) Planner works for fill as well as drawdown: "Target Drawdown / Fill Planner", button follows the target, direction-aware statuses and messages, earliest time for an unreachable fill. Min outflow prefilled from js/minflows.js (start date; hi/lo level from the storage project upstream) with a source line; kept when edited; also filled by Use current conditions and the auto-fill.
- 2026-12-03 CI check workflow, CLAUDE.md, this backlog.
- 2026-12-03 Calculator auto-fills empty current conditions and waits for the storage table instead of failing.
- 2026-12-03 Basin-wide rain outlook column (24 h with icon, 72/96 h, past 24 h) in the basin balance card.
- 2026-12-03 Status judged against the governing (injunction/IRRM) target; rain impact scale on the board.
- 2026-12-03 Santiam projects (DET, BCL, FOS); pool ft/hr on board and trend card; "when is target reached" calculator.

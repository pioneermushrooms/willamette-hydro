# Backlog

Shared list of ideas and open items, so they survive across Claude sessions. Read it at the start of a session;
update it when an item is done or a new idea comes up.
Format: `- [ ] item — context (area: ui | schedule | data)`. Move finished items to **Done** with the date.

## Open
- [ ] Review the calculator what-if panel (branch `claude/ui-calc-whatif`; screenshots in docs/previews/README.md) and decide whether to merge — (area: owner)
- [ ] Snow runoff model follow-ups: per-basin elevation bands from a DEM instead of the linear HYPSO split; a Santiam SNOTEL station set (McKenzie stands in); melt calibrated on one storm only (late-Nov McKenzie, with 5% liquid retention) — check against the next rain-on-snow event; ratings load only when runoff ≥ 100 ac-ft — (area: ui / data)
- [ ] Phone notifications via ntfy for alerts (offered, not yet decided) — (area: data)
- [ ] Santiam modeling, remaining (BCL/FOS drift fixed, merged): DET release MAE still 658 cfs (3,445 in Dec: persistence inflow cannot see storms); DET's simulated pool runs ~10 ft below the actual pool in summer (draws for Salem) — (area: schedule)
- [ ] Backtest "min met" for DEX/BCL/FOS always uses the BiOp high level; score against the level in force (storage ≥ 90% of rule) instead — (area: schedule)
- [ ] Computed inflow is often negative in 6-h means for small or shallow pools (Fern Ridge 29% of periods, down to −538 cfs; Cottage Grove 15%; Big Cliff 9%). This comes from the source: USACE computes it from outflow + storage change, and at small pools noise in the storage change dominates. CWMS also publishes a daily series (`<P>.Flow-In.Ave.~1Day.1Day.MIXED-COMPUTED-REV`; BCL `…CBT-COMPUTED-REV`) that would smooth it for daily uses (schedule inputs, past-years inflow); the board already marks a negative value "negative as reported" — (area: schedule / data)
- [ ] Gaps in the CWMS record are at the source (probe 2026-12-03): no rows for any series 2026-06-12 21:00 → 06-14 09:00 and 06-15 07:00 → 06-16 18:00 UTC; computed inflow null 09-04 13:00 → 09-06 07:00; DOR outflow missing 11-04 → 11-09 (USGS 14155500 covers it); FRN outflow missing 09-25 → 10-01 (USGS 14169000 lacks those days too). The schedule inputs could fill CWMS outflow gaps from the below-dam USGS gage — (area: schedule)
- [ ] Confirm the 00:00 / 12:00 Pacific schedule runs keep landing on main — (area: data)
- [ ] Cloud environment that allows cwms-data.usace.army.mil and api.waterdata.usgs.gov, so sessions can test live APIs without the probe workflow (owner approves from the app) — (area: coordinator)
- [ ] Project permissions in .claude/settings.json (owner to add) — (area: coordinator)
- [ ] Ramping (`claude/schedule-ramps`): the published limits raise the backtest release MAE in flood months (Dec: DET 3,432 → 4,636 cfs, GPR 752 → 1,995) — the faster flood-season rates let the plan chase persistence inflow; forecasts in the backtest, or a flood-season planning cap, would help — (area: schedule)
- [ ] WFOP 2025 Table MFW-2 (Hills Creek) repeats Big Cliff's Table NS-3 word for word (winter-steelhead dates, 2,000 cfs split); the SEIS gives Hills Creek 1,500 cfs. js/ramps.js uses the SEIS threshold; worth asking USACE which is meant — (area: schedule)
- [ ] Calculator ramps: the planner applies the published rules at the night rate only; the daily limits (ft/day, 50%/day) and the daytime rate are not in drawdown.js plan() (js/ramps.js model() is time-invariant). A time-aware ramp model, or checking the plan against ramps.profile(), would close that — (area: ui / schedule)
- [ ] Delete branch `claude/schedule-santiam-cache` on GitHub (Branches page, trash icon): cloud sessions cannot delete branches — (area: owner)

## Done
- 2026-12-03 (branch claude/ui-calc-ramps) Calculator ramps from js/ramps.js: a line under the ramp fields gives the source, the day/night rule, "re-regulated by" for Lookout Point / Green Peter / Detroit, "site default, not a published limit" for up limits that aren't published (Cottage Grove, Dorena, Fern Ridge), and a pointer when the rule is in other units. New "Ramp limits in: Published rules" plans with ramps.model() (flow-dependent, night rate) via opts.rampModel.
- 2026-12-03 Per-project ramping limits (`claude/schedule-ramps`, awaiting merge): js/ramps.js (2025 WFOP tables, SEIS 2-15–2-17 / 2008 BiOp, NMFS 2024 BiOp RPA 2.2; ft/hr converted through the USGS rating of the gage below each dam), used by the schedule engine; schedule view shows each dam's limit; `HYDRO.ramps.get(code[, t])` for the calculator (loaded before the views); gage ratings in the fixture.
- 2026-12-03 (merged) Planner works for fill as well as drawdown: "Target Drawdown / Fill Planner", button follows the target, direction-aware statuses and messages, earliest time for an unreachable fill. Min outflow prefilled from js/minflows.js (start date; hi/lo level from the storage project upstream) with a source line; kept when edited; also filled by Use current conditions and the auto-fill.
- 2026-12-03 CWMS chunked fetch (`claude/data-cwms-chunks`): raw readings are joined (chunk ends exclusive) before the 6-hour means, so there are no repeated times (was 11 per series per year) and no 6-hour bucket split at a boundary. Affected: the 6 MO / 1 YR CWMS pool fallback, past-years inflow/outflow, runoff inflow and the schedule outflow inputs (worst day seen: LOP inflow daily mean off by 156 cfs, pool 0.08 ft). Pool rate and the live board never used it; the backtest already deduped.
- 2026-12-03 Santiam schedule fixes (merged): local inflow above a re-regulating dam from matching 24-h periods; Green Peter covers Foster's refill; the backtest clips local inflow per day, not per hour. Backtest BCL drift 23.7 → 2.9 ft, FOS 17.0 → 2.2 ft (actual 5.1 / 2.6), DET MAE 930 → 658 cfs. Salem 75% → 64% suggested (actual 66%): the old 75% counted water the hourly clip created. `--cache FILE` / `--out FILE` replay one fetched year offline.
- 2026-12-03 Real-data schedule regression test: data/schedule/fixtures/backtest-inputs.json.gz (217 KB; one year, 13 projects, Salem/Albany; scripts/schedule-fixture.js builds it from a backtest cache), replayed in check.js over the Dec 2025 flood, May refill and Aug drawdown (~1.3 s), plus data-quality checks on the fixture.
- 2026-12-03 CI check workflow, CLAUDE.md, this backlog.
- 2026-12-03 Calculator auto-fills empty current conditions and waits for the storage table instead of failing.
- 2026-12-03 Basin-wide rain outlook column (24 h with icon, 72/96 h, past 24 h) in the basin balance card.
- 2026-12-03 Status judged against the governing (injunction/IRRM) target; rain impact scale on the board.
- 2026-12-03 Santiam projects (DET, BCL, FOS); pool ft/hr on board and trend card; "when is target reached" calculator.

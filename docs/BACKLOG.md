# Backlog

Shared list of ideas and open items, so they survive across Claude sessions. Read it at the start of a session;
update it when an item is done or a new idea comes up.
Format: `- [ ] item — context (area: ui | schedule | data)`. Move finished items to **Done** with the date.

## Open
- [ ] Phone notifications via ntfy for alerts (offered, not yet decided) — (area: data)
- [ ] Santiam modeling, remaining (BCL/FOS drift fixed on `claude/schedule-santiam`): DET release MAE still 658 cfs (3,445 in Dec: persistence inflow cannot see storms); DET's simulated pool runs ~10 ft below the actual pool in summer (draws for Salem) — (area: schedule)
- [ ] Backtest "min met" for DEX/BCL/FOS always uses the BiOp high level; score against the level in force (storage ≥ 90% of rule) instead — (area: schedule)
- [ ] CWMS chunked fetch (js/history.js cwmsChunks) repeats the reading at each chunk boundary: 12 duplicate times per series per year. The backtest now drops them (scripts/schedule-backtest.js dedupe); the site's own history charts may double-count them too — (area: data)
- [ ] Computed inflow is often negative in 6-h means for small or shallow pools (Fern Ridge 29% of periods, down to −538 cfs; Cottage Grove 15%; Big Cliff 9%): storage-change noise. The engine clips the 24-h mean at zero; worth a note on the board's inflow display — (area: data)
- [ ] Ramping (`claude/schedule-ramps`, built on `claude/schedule-santiam`): the published limits raise the backtest release MAE in flood months (Dec: DET 3,432 → 4,636 cfs, GPR 752 → 1,995) — the faster flood-season rates let the plan chase persistence inflow; forecasts in the backtest, or a flood-season planning cap, would help — (area: schedule)
- [ ] WFOP 2025 Table MFW-2 (Hills Creek) repeats Big Cliff's Table NS-3 word for word (winter-steelhead dates, 2,000 cfs split); the SEIS gives Hills Creek 1,500 cfs. js/ramps.js uses the SEIS threshold; worth asking USACE which is meant — (area: schedule)
- [ ] Calculator could take its ramp limits from js/ramps.js (per dam, day/night, daily caps) instead of typed-in rates; drawdown.js plan() already accepts opts.rampModel — (area: ui)
- [ ] Delete the temporary branch `claude/schedule-santiam-cache` (backtest input cache; the session proxy cannot delete branches) — (area: coordinator)
- [ ] Confirm the 00:00 / 12:00 Pacific schedule runs keep landing on main — (area: data)
- [ ] Cloud environment that allows cwms-data.usace.army.mil and api.waterdata.usgs.gov, so sessions can test live APIs without the probe workflow (owner approves from the app) — (area: coordinator)
- [ ] Project permissions in .claude/settings.json (owner to add) — (area: coordinator)

## Done
- 2026-12-03 Per-project ramping limits (`claude/schedule-ramps`, awaiting merge): js/ramps.js (2025 WFOP tables, SEIS 2-15–2-17 / 2008 BiOp, NMFS 2024 BiOp RPA 2.2; ft/hr converted through the USGS rating of the gage below each dam), used by the schedule engine; schedule view shows each dam's limit; gage ratings in the fixture.
- 2026-12-03 Santiam schedule fixes (`claude/schedule-santiam`, awaiting merge): local inflow above a re-regulating dam from matching 24-h periods; Green Peter covers Foster's refill; the backtest clips local inflow per day, not per hour. Backtest BCL drift 23.7 → 2.9 ft, FOS 17.0 → 2.2 ft (actual 5.1 / 2.6), DET MAE 930 → 658 cfs. Salem 75% → 64% suggested (actual 66%): the old 75% counted water the hourly clip created. `--cache FILE` / `--out FILE` replay one fetched year offline.
- 2026-12-03 Real-data schedule regression test: data/schedule/fixtures/backtest-inputs.json.gz (217 KB; one year, 13 projects, Salem/Albany; scripts/schedule-fixture.js builds it from a backtest cache), replayed in check.js over the Dec 2025 flood, May refill and Aug drawdown (~1.3 s), plus data-quality checks on the fixture.
- 2026-12-03 CI check workflow, CLAUDE.md, this backlog.
- 2026-12-03 Calculator auto-fills empty current conditions and waits for the storage table instead of failing.
- 2026-12-03 Basin-wide rain outlook column (24 h with icon, 72/96 h, past 24 h) in the basin balance card.
- 2026-12-03 Status judged against the governing (injunction/IRRM) target; rain impact scale on the board.
- 2026-12-03 Santiam projects (DET, BCL, FOS); pool ft/hr on board and trend card; "when is target reached" calculator.

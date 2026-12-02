# Token Launch Radar

An entry for the [make.fun](https://make.fun/bounty/token-radar-01) bounty **token-radar-01**: build the best token launch radar.

[![token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/jztjxxxx/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/jztjxxxx/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

## What it does

The program reads the sealed snapshot of 758 DefiLlama protocols (every protocol at or above $5M TVL, frozen on 2026-11-14) and ranks the 198 that record no token yet — the full 40-protocol official watchlist, 20 more above the $50M floor that the house list leaves out, and 138 early ones below the floor. Every other protocol is accounted for in exactly one lane: priced comparables, token-recorded-without-a-usable-cap, or set aside by rule (wrapped, staked, bridged, exchange or versioned products).

Each ranked protocol gets an **implied value = launch value × token odds**, both parts fitted on the snapshot itself and both held to two held-out tests:

- **Launch value** — a curve fitted on the 102 protocols whose token already trades with a usable cap (log market cap on log TVL; further candidate terms — chain count, seven-day growth, age — were tested and rejected in the open). Walk-forward miss ×3.35 against ×5.56 for a flat multiple. Each row carries a P25–P75 band from the model's leave-one-out residuals (honesty audit: 49% of real caps inside their P25–P75 band, 78% inside P10–P90) and a bootstrap rank range from 200 seeded refits.
- **Token odds** — a logistic fit on the 383 dated peers of the ranked kind (192 of whom record a token), where age and log TVL survived both tests (ten-fold Brier 0.204 and walk-forward 0.223 against 0.250 for the base rate). The fitting universe is the population the odds are asked about: the set-aside products of tokens that already trade are left out, because their token record is their parent's history, not a launch of their own. Each row also shows its raw age-band cohort (for example, 68 of 79 peers aged 3y+ record a token).

Each row also carries its **five nearest priced comparables** with the market's own cap and cap/TVL, and a **costed, day-scheduled eight-step farm plan** with a verdict under one stated scenario (a $5,000 plan over 49 days, an 8% community pool, the farming crowd modelled at twice the snapshot's TVL, a 4% T-bill capital charge): 2 rows come out FARM, 59 MARGINAL and 137 SKIP — at a $5,000 ticket most protocols honestly do not pay after fees, and the board prints that.

The dashboard is a static page with no network calls: a sortable, filterable board, a detail view for every protocol (full figure decomposition, comparables, verdict economics with a sensitivity grid, an exit rule with a number from the protocol's own record, and its farm plan), a view of the traded comparables, and the full method. The page recomputes every row's implied value and odds from the shipped coefficients in the browser and prints the integrity result under the accounting strip.

## Run it

```
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

Node 22, standard library only. The program writes `board.json`, `data.js`, `dashboard/` (including the generated `00-method.md`, whose figures are this run's own), `screenshots/` and `dossier.json` to the output directory. It is deterministic: two runs on the same snapshot produce byte-identical output.

`screenshots/` are rendered from a built `out/` with `node tools/shoot.mjs out` (Playwright, headless Chromium).

## Layout

- `main.ts` — the program: snapshot in, board and dashboard out, dossier last.
- `lib/model.ts` — the lanes, the two fits and their term ladders, the bands, the bootstrap, the farm plans and verdicts, the method text.
- `lib/stats.ts` — the small statistics toolkit (seeded PRNG, OLS, logistic fit, quantiles).
- `dashboard/` — the page: `index.html`, `app.css`, `app.js`.
- `vendor/makefun-board.ts` — make.fun's dossier library, copied byte for byte from the kit.

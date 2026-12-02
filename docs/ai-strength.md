# Stronger Hard computer (2026-12-01)

Tim (2026-12-01): "could you also deploy a bunch of agents to work on making the computers a lot better at the board and card games? I eventually want to make them all basically perfect, but let's just start with very very good for now, unless you think there's a better path to perfect."

## 1. What "perfect" means here, and can a phone reach it?
- Poker has hidden cards, so "perfect" means a **Nash equilibrium strategy**: one that no opponent can beat on average. It is measured by *exploitability* (how much the best possible counter-strategy wins against it).
- **Heads-up fixed limit** Hold'em is *essentially solved*: Cepheus (University of Alberta, Science 2015) is beaten by its best counter-strategy by under 1 milli-big-blind per hand. It took thousands of CPU cores about two months and a strategy of many gigabytes (figures from the paper, not re-checked here), so it cannot ship in a web page.
- **No limit** (heads-up or a full table) is not solved; it is far too big (more than 10^160 decision points heads-up). The best programs (Libratus 2017, DeepStack 2017, Pluribus 2019 for six players, ReBeL 2020) combine a precomputed "blueprint" strategy from counterfactual-regret self-play on a simplified game with real-time search during the hand. They needed large compute to build and gigabytes of tables (Pluribus was the cheapest: one big server for days, then two CPUs per decision at play time).
- **On a phone** the realistic target is *strong, hard-to-exploit play*: exact equilibrium where the game is small enough (heads-up push-or-fold with short stacks, solved here exactly and shipped as a 1 KB table), and range-versus-range reasoning everywhere else.

## 2. Method chosen
Hard (no limit and pot limit Hold'em; the other game types and fixed limit keep the earlier Hard):
- **Ranges, not single guesses.** Every opponent carries a weight on each of the 1326 two-card hands. It starts from what their seat and pre-flop moves say, then every bet, raise, call and check after the flop re-weights each hand by how often a hand of that strength (12 buckets, finer at the top) with or without a draw makes that move.
- **Those "how often" numbers are measured, not guessed**: `tools/calibrate.js` plays 8000 hands between a mix of computers and counts what hands of each strength actually do (`js/reads.js`). Guessed numbers made the computer think bettors bluff ten times more than they do.
- **Equity against those ranges** (exact on the river, sampled before) drives the move: bet for value when ahead of the range, bluff and semi-bluff with the weakest hands and draws at set rates, with the same bet sizes for value and bluffs, call when the price is right against what bets, raise for value only well ahead of what raises.
- **Pre-flop**: a 169 x 169 hand-vs-hand equity table plus the heads-up **push-or-fold equilibrium** (solved by fictitious play in `tools/build-ranges.js`, `js/ranges.js`, ~30 KB) for short stacks; position-based opening, re-raises when ahead of the raiser's range, defending by equity versus price.
- Fair play: the computer only reads its own view (its cards, the board, the betting). `tests/fair.test.js` checks that no decision changes when the hidden cards, the deck and the deck seed are handed to it, and that the check does catch a cheater.
- Tried and left off: choosing every heads-up move by its expected chips against the modelled answers (`HH.useEV`): measured the same as the simpler thresholds (+52 vs +48 bb/100, inside the noise) at twice the thinking time.

## 3. Sources
- Bowling, Burch, Johanson, Tammelin, "Heads-up limit hold'em poker is solved", Science 2015 / CACM 2017: https://cacm.acm.org/research/heads-up-limit-holdem-poker-is-solved and https://en.wikipedia.org/wiki/Cepheus_(poker_bot)
- Brown & Sandholm, "Superhuman AI for multiplayer poker" (Pluribus), Science 2019: https://par.nsf.gov/servlets/purl/10119653 and https://ai.meta.com/blog/pluribus-first-ai-to-beat-pros-in-6-player-poker/
- Libratus (about 14.7 bb/100 against top pros over 120,000 hands): https://en.wikipedia.org/wiki/Libratus
- DeepStack (continual re-solving, 44,000 hands against pros): https://arxiv.org/pdf/1701.01724v2 and https://en.wikipedia.com/wiki/DeepStack
- ReBeL (search + learning, beats a top pro heads-up): https://arxiv.org/pdf/2007.13544v1
- Push-or-fold equilibrium tables: Chen & Ankenman, "The Mathematics of Poker" (2006) — spot-checked in `tools/build-ranges.js`.
- Calibrated opponent models and simulation-based play: Billings et al., Poki / Loki (University of Alberta) — the idea of weighting opponents' hands by their actions.

## 4. Measured (2026-12-01, new Hard vs the frozen old Hard `tests/baseline-ai.js`)
Arena: `node tests/arena.js <hu|ring|sng> --a new:hard --b base:hard --deals N [--betting pl] [--seats 6] [--mix one]`.
Duplicate deals (same cards, seats swapped); all-in luck removed by averaging 64 runouts of the unseen cards (counting only). Old vs old measured -1.0 ±17 bb/100 (fair arena). 95% intervals.

| Test | Result |
|---|---|
| Heads-up no limit, 100 BB, 3000 deals (6000 hands) | **+49.4 ±23.3 bb/100** |
| Heads-up pot limit, 3000 deals | **+55.2 ±23.1 bb/100** |
| 6 seats, 3 new + 3 old, 4000 deals (8000 hands) | **+17.7 ±11.2 bb/100** |
| 6 seats, 1 new among 5 old, 1500 deals (9000 hands) | +29.7 ±23.8 bb/100 |
| Heads-up tournaments, 50 BB, 1200 | **wins 62.7% ±2.4** (Elo +90) |
| vs Medium heads-up, NL / PL, 2000 deals | +181 ±34 / +181 ±34 (old Hard: +69 ±23) |
| One-idea sparring (station, maniac, nit, folder) | +470 / +473 / +83 / +59 (old Hard +274 / +507 / +56 / +37) |
| Fixed limit (unchanged brain) | +12.6 ±16.6, i.e. no change |
| Page table (`tools/measure.js` 12000 hands, 6 seats, 2 of each) | NL Easy -542 / Medium +137 / Hard +406; PL -528 / +131 / +397 (was Hard +211 / +255) |

Thinking time (laptop, busy with a second arena): about 3-6 ms average, p99 about 65-105 ms, worst about 380 ms. Illegal moves: 0.
Profile rating of Hard: 1440 -> 1530 (from the 62.7% tournament result).

What moved the number: calibrated reads (measured, not guessed), opening every hand heads-up at 2 BB, the push-or-fold tables at 25 BB and under, and before the flop at a full table judging a raise against the raiser's range only (it had been counting every player still to act as a random hand, so it hardly ever re-raised; about +4 to +15 ±15 before, +18 ±11 after, at 6 seats). Most single-number tweaks (bet sizes, bluff rates) were flat inside the noise.

## 5. Next step toward perfect
- A real **blueprint**: counterfactual-regret self-play on an abstracted heads-up game (a few bet sizes, bucketed hands) run offline for hours, shipped as a compressed table of a few MB, with the current range code as the fallback. That is how Pluribus-style programs start, and it would replace the hand-set bluff and value rates.
- **Search in the hand**: re-solve the river (and later the turn) heads-up against the two ranges at decision time; the river is small enough to solve in under 300 ms.
- Measure exploitability directly (a best-response bot in the arena) instead of only beating the old Hard.
- Tournament play (target 65% over the old Hard, now 62.7%): ICM-aware push-or-fold at a full table.

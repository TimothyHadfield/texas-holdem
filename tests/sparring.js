/* ============================================================================
 * sparring.js — simple one-idea opponents for tests/arena.js ("spar:<name>").
 * They are not in the game. A strong computer must beat every one of them, so a
 * person can't win just by doing one thing over and over:
 *   station  — never folds, never raises (calls everything)
 *   maniac   — raises the pot 70% of the time, otherwise calls
 *   shover   — all in every hand, calls every bet
 *   minraise — always raises the minimum, never folds
 *   nit      — only plays the top 8% of hands, bets them hard, folds the rest
 *   folder   — checks or folds (the "do nothing" floor: loses 75 bb/100 heads-up)
 * Same interface as js/bots.js: decide(view, level, rng) -> { action }.
 * ==========================================================================*/
const E = require("../js/engine.js");
const P = require("../js/poker.js");
const PREFLOP = require("../js/preflop.js");

const order = P.CLASSES.map((c, i) => i).sort((a, b) => PREFLOP[b][0] - PREFLOP[a][0]);
const PCT = new Float64Array(169);
{ let acc = 0; for (const i of order) { const c = P.CLASSES[i]; acc += c.length === 2 ? 6 : c[2] === "s" ? 4 : 12; PCT[i] = acc / 1326; } }

function decide(v, level, rand) {
  rand = rand || Math.random;
  const L = E.legal(v);
  const me = v.seats[v.toAct];
  if (L.discard) return { action: { type: "discard", card: me.hole[0] } };
  const callOr = () => ({ type: L.toCall ? "call" : "check" });
  const foldOr = () => ({ type: L.toCall ? "fold" : "check" });
  let a;
  switch (level) {
    case "station": a = callOr(); break;
    case "folder": a = foldOr(); break;
    case "shover": a = L.canRaise ? { type: "raise", to: L.maxTo } : callOr(); break;
    case "minraise": a = L.canRaise ? { type: "raise", to: L.minTo } : callOr(); break;
    case "maniac": {
      if (L.canRaise && rand() < 0.7) {
        const pot = L.pot + L.toCall;
        const to = Math.max(L.minTo, Math.min(L.maxTo, v.currentBet + pot));
        a = { type: "raise", to };
      } else a = callOr();
      break;
    }
    case "nit": {
      const pct = PCT[P.CLASS_INDEX[P.handClass(me.hole[0], me.hole[1])]];
      if (pct > 0.08) { a = foldOr(); break; }
      if (L.canRaise) {
        const pot = L.pot + L.toCall;
        a = { type: "raise", to: Math.max(L.minTo, Math.min(L.maxTo, v.currentBet + Math.round(0.75 * pot))) };
      } else a = callOr();
      break;
    }
    default: throw new Error("unknown sparring bot " + level);
  }
  return { action: a, eq: 0, potOdds: 0, why: level };
}

module.exports = { decide };

/* fair.test.js — the computers play fair: a decision never changes when information hidden from
 * that seat changes. At 1500 real decision points (heads-up and 6 seats, no limit / pot limit /
 * fixed limit, all three levels) the computer decides twice with the same random numbers: once
 * from its normal view, once from a view that also carries the other players' real cards, the rest
 * of the deck and a different deck seed. Both answers must be identical.
 * A deliberately cheating computer (peeks at the others' cards when it can) must be caught, which
 * proves the check can see cheating at all.
 *     node tests/fair.test.js
 */
const P = require("../js/poker.js");
const E = require("../js/engine.js");
const B = require("../js/bots.js");

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) pass++; else { fail++; console.log("FAIL", msg); } };

/** Decision points from real games: [state, seat]. */
function spots(count) {
  const out = [];
  const bettings = ["nl", "pl", "fl"];
  for (let g = 0; out.length < count; g++) {
    const n = g % 3 === 0 ? 6 : 2;
    const levels = ["hard", "medium", "easy"];
    const players = Array.from({ length: n }, (_, i) => ({ name: "p" + i, kind: "bot", level: levels[(g + i) % 3] }));
    let s = E.newGame({ seed: 500 + g, betting: bettings[g % 3], sb: 10, bb: 20, startStack: 2000 }, players);
    s = E.apply(s, { type: "deal" });
    let guard = 0;
    while (s.street !== "done" && guard++ < 300) {
      out.push(s);
      const v = E.view(s, s.toAct);
      const d = B.decide(v, s.seats[s.toAct].level, P.rng32(g * 101 + s.log.length));
      try { s = E.apply(s, d.action); } catch (e) { s = E.apply(s, { type: E.legal(s).toCall ? "fold" : "check" }); }
    }
  }
  return out.slice(0, count);
}

/** Same decision with and without the hidden information? Returns the number of differences. */
function differences(decide, states) {
  let diff = 0;
  states.forEach((s, j) => {
    const seat = s.toAct, level = s.seats[seat].level;
    const fair = E.view(s, seat);
    const leaky = JSON.parse(JSON.stringify(fair));
    leaky.seats.forEach((p, i) => { p.hole = s.seats[i].hole.slice(); });
    leaky.deck = s.deck.slice();
    leaky.cfg.seed = (s.cfg.seed * 7 + 12345) >>> 0;
    const a = decide(fair, level, P.rng32(9000 + j)).action;
    const b = decide(leaky, level, P.rng32(9000 + j)).action;
    if (JSON.stringify(a) !== JSON.stringify(b)) diff++;
  });
  return diff;
}

const states = spots(1500);
ok(states.some((s) => s.seats.length === 6) && states.some((s) => s.seats.length === 2), "both table sizes sampled");
ok(states.some((s) => s.street === "river"), "river decisions sampled");
const d = differences(B.decide, states);
ok(d === 0, `the computers changed ${d} of ${states.length} decisions when shown hidden cards`);

// a cheater: folds whenever it can see that someone holds a better hand right now
function cheat(v, level, rand) {
  const me = v.seats[v.toAct];
  const L = E.legal(v);
  const mine = P.evaluate(me.hole, 2, v.board, v.board.length);
  const peek = v.seats.some((p) => p.i !== v.toAct && !p.folded && p.hole[0] != null && P.evaluate(p.hole, 2, v.board, v.board.length) > mine);
  if (peek && L.toCall > 0) return { action: { type: "fold" } };
  return B.decide(v, level, rand);
}
const dc = differences(cheat, states.slice(0, 400));
ok(dc > 0, "the check catches a computer that peeks (" + dc + " changed decisions)");

console.log(`fair.test: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);

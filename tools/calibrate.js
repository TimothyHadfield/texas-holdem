/* ============================================================================
 * calibrate.js — how often do real players of each hand strength bet, raise, call, check or fold?
 * Plays heads-up and 6-seat hands between a mix of computers (Easy, Medium, the old Hard, the new
 * Hard) and, at every decision after the flop, notes the actor's hand strength on that board (share
 * of all two-card hands it beats, 10 buckets), whether it holds a draw, whether it faces a bet, and
 * what it did. Prints the action shares per cell as the LIKE table the Hard computer reads ranges
 * with (js/bots.js). Pre-flop too: share of each action by starting-hand percentile.
 *     node tools/calibrate.js [hands]
 * The arena measures the result; this only gives the reading model real numbers instead of guesses.
 * ==========================================================================*/
const path = require("path");
const P = require("../js/poker.js");
const E = require("../js/engine.js");
const NEW = require("../js/bots.js");
const BASE = require(path.join(__dirname, "../tests/baseline-ai.js"));
const HANDS = +process.argv[2] || 4000;
// MIX=base leaves the new Hard out (first pass, before it has tables of its own)
const KINDS = process.env.MIX === "base" ? [[BASE, "hard"], [BASE, "medium"], [BASE, "easy"], [BASE, "hard"]]
  : [[NEW, "hard"], [BASE, "hard"], [BASE, "medium"], [BASE, "easy"], [NEW, "hard"], [BASE, "hard"]];
const ACTS = ["fold", "check", "call", "bet", "raise"];
const NB = 12; // strength buckets (NEW._bucketOf)
// cnt[2 x street + (actor made the last bet of the street before)][facing level 0 none / 1 bet / 2 raise][draw][bucket][act]
const cnt = [0, 1, 2, 3, 4, 5].map(() => [0, 1, 2].map(() => [0, 1].map(() => Array.from({ length: NB }, () => new Float64Array(5)))));
const rand = P.rng32(777);
// pre[context][pct twentieth][act]; contexts from NEW._preCtx (heads-up / table position x raises so far)
const pre = Array.from({ length: 12 }, () => Array.from({ length: 20 }, () => new Float64Array(5)));

function strength(hole, board) {
  const used = new Set(hole.concat(board));
  const h = P.evaluate(hole, 2, board, board.length);
  let below = 0, eq = 0, tot = 0;
  for (let a = 0; a < 52; a++) if (!used.has(a)) for (let b = a + 1; b < 52; b++) if (!used.has(b)) {
    const o = P.evaluate([a, b], 2, board, board.length);
    if (o < h) below++; else if (o === h) eq++;
    tot++;
  }
  return (below + eq / 2) / tot;
}

for (let k = 0; k < HANDS; k++) {
  const n = k % 3 === 0 ? 6 : 2;
  const players = Array.from({ length: n }, (_, i) => { const kd = KINDS[Math.floor(rand() * KINDS.length)]; return { name: "p" + i, kind: "bot", level: kd[1], mod: kd[0] }; });
  let s = E.newGame({ seed: 9000 + k, betting: "nl", sb: 10, bb: 20, startStack: 2000 }, players.map((q) => ({ name: q.name, kind: "bot", level: q.level })));
  s.button = k % n;
  s = E.apply(s, { type: "deal" });
  let guard = 0;
  while (s.street !== "done" && guard++ < 400) {
    const i = s.toAct, q = players[i];
    const v = E.view(s, i);
    const d = q.mod.decide(v, q.level, P.rng32(k * 31 + s.log.length));
    const L = E.legal(s);
    if (s.street === "preflop") {
      const hole = s.seats[i].hole;
      const ctx = NEW._preCtx(v, i);
      const pct = NEW._prePct(v, hole);
      let a = d.action.type;
      if (a === "call" && L.toCall === 0) a = "check";
      if (a === "allin") a = L.toCall >= L.stack ? "call" : "raise";
      if (ctx >= 0) pre[ctx][Math.min(19, Math.floor(pct * 20))][ACTS.indexOf(a)]++;
    } else {
      const st = s.street === "flop" ? 0 : s.street === "turn" ? 1 : 2;
      const hole = s.seats[i].hole;
      const hs = strength(hole, s.board);
      const draw = st < 2 && hs < 0.8 && NEW._hasDraw(hole, s.board) ? 1 : 0;
      let a = d.action.type;
      if (a === "raise" && L.toCall === 0) a = "bet";
      if (a === "call" && L.toCall === 0) a = "check";
      if (a === "allin") a = L.toCall >= L.stack ? "call" : L.toCall ? "raise" : "bet";
      cnt[2 * st + NEW._prevAgg(v, i)][NEW._faceLevel(L.toCall, s.bets)][draw][NEW._bucketOf(hs)][ACTS.indexOf(a)]++;
    }
    try { s = E.apply(s, d.action); } catch (e) { s = E.apply(s, { type: L.toCall ? "fold" : "check" }); }
  }
}
// LIKE[street][facing][draw][bucket] = [p(fold), p(check), p(call), p(bet), p(raise)], 2 decimals.
// Thin cells borrow from their neighbours: a draw cell from the no-draw cell, an empty bucket from the one below.
const sum = (r) => r.reduce((x, y) => x + y, 0);
const N = cnt.map((a) => a.map((b) => b.map((c) => c.map(sum))));
const blend = (row, prior, k) => { const t = sum(row); return Array.from(row, (x, j) => (x + k * prior[j]) / (t + k)); };
const LIKE = cnt.map((a) => {
  const out = [];
  a.forEach((b, face) => {
    const base = b[0].map((row) => Array.from(row));
    for (let i = 1; i < NB; i++) if (sum(base[i]) < 20) base[i] = base[i].map((x, j) => x + base[i - 1][j]);
    let nod;
    if (face === 2) nod = base.map((row, i) => blend(row, out[1][0][i], 15)); // facing a raise: lean on facing a bet
    else { const prob = (row) => { const t = sum(row); return Array.from(row, (x) => (x + 0.1) / (t + 0.5)); }; nod = base.map(prob); }
    const drw = b[1].map((row, i) => blend(row, nod[i], 30));
    out.push([nod, drw]);
  });
  return out.map((f) => f.map((rows) => rows.map((r) => r.map((x) => +x.toFixed(2)))));
});
// PRE[context][pct twentieth] = [p(fold), p(check), p(call), p(bet), p(raise)]; thin rows lean on their neighbours
const PRE = pre.map((rows) => rows.map((row, i) => {
  const r = Array.from(row);
  for (let d = 1; sum(r) < 25 && d < 20; d++) for (const j of [i - d, i + d]) if (j >= 0 && j < 20) rows[j].forEach((x, k) => { r[k] += x * 0.5; });
  const t = sum(r);
  return r.map((x) => +((x + 0.05) / (t + 0.25)).toFixed(2));
}));
console.log("pre samples:", JSON.stringify(pre.map((rows) => rows.map(sum))));
const OUT = process.env.OUT || path.join(__dirname, "..", "js", "reads.js");
require("fs").writeFileSync(OUT, `/* GENERATED by tools/calibrate.js (${HANDS} hands${process.env.MIX ? ", MIX=" + process.env.MIX : ""}) — don't hand-edit.
 * How often players of each strength fold / check / call / bet / raise; the Hard computer reads ranges with it.
 * LIKE[street][facing 0 nothing, 1 a bet, 2 a raise][draw 0/1][strength bucket 0..11]
 * PRE[pre-flop situation 0..11][starting-hand percentile twentieth 0..19]  (each = shares of the 5 moves) */
(function (root) {
  const READS = ${JSON.stringify({ LIKE, PRE })};
  if (typeof module !== "undefined" && module.exports) module.exports = READS;
  else root.READS = READS;
})(typeof self !== "undefined" ? self : this);
`);
console.log("wrote", OUT, "; samples per cell:", JSON.stringify(N));

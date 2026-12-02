/* ============================================================================
 * Builds js/ranges.js — the numbers the Hard computer's preflop play is built on:
 *   EQ    all-in equity of every starting-hand class against every other class
 *         (169 x 169, Monte Carlo, TRIALS deals per pair; stored as the upper triangle,
 *         2 base-36 characters per cell = equity x 1000)
 *   PUSH  heads-up push-or-fold equilibrium: the deepest stack (in big blinds) at which the
 *         small blind should move all in with each class
 *   CALL  the deepest stack at which the big blind should call that all-in
 *     node tools/build-ranges.js [trials]        (about a minute)
 * PUSH/CALL come from fictitious play on the push-or-fold game (small blind posts 0.5,
 * big blind 1, both hold S big blinds; SB shoves or folds, BB calls or folds), solved for
 * S = 1, 1.5, ... 25. The same game is tabulated in Chen & Ankenman, "The Mathematics of
 * Poker" (2006); the spot checks at the bottom compare a few well-known cells.
 * Don't hand-edit js/ranges.js; rerun this.
 * ==========================================================================*/
const fs = require("fs");
const path = require("path");
const P = require("../js/poker.js");
const TRIALS = +process.argv[2] || 15000;
const t0 = Date.now();

// the concrete two-card combos of each class
const combos = P.CLASSES.map(() => []);
for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) combos[P.CLASS_INDEX[P.handClass(a, b)]].push([a, b]);

// ---------------------------------------------------------------- equity matrix
const EQ = Array.from({ length: 169 }, () => new Float64Array(169));
const rand = P.rng32(20261201);
const deck = new Array(52);
const board = new Array(5);
for (let i = 0; i < 169; i++) {
  for (let j = i; j < 169; j++) {
    let share = 0, n = 0;
    for (let t = 0; t < TRIALS; t++) {
      const h1 = combos[i][Math.floor(rand() * combos[i].length)];
      const h2 = combos[j][Math.floor(rand() * combos[j].length)];
      if (h1[0] === h2[0] || h1[0] === h2[1] || h1[1] === h2[0] || h1[1] === h2[1]) continue;
      let m = 0;
      for (let c = 0; c < 52; c++) if (c !== h1[0] && c !== h1[1] && c !== h2[0] && c !== h2[1]) deck[m++] = c;
      for (let k = 0; k < 5; k++) { const r = k + Math.floor(rand() * (m - k)); const x = deck[k]; deck[k] = deck[r]; deck[r] = x; board[k] = deck[k]; }
      const s1 = P.evaluate(h1, 2, board, 5), s2 = P.evaluate(h2, 2, board, 5);
      share += s1 > s2 ? 1 : s1 === s2 ? 0.5 : 0;
      n++;
    }
    const e = n ? share / n : 0.5;
    EQ[i][j] = i === j ? 0.5 : e;
    EQ[j][i] = i === j ? 0.5 : 1 - e;
  }
}
console.log("equity matrix done in", ((Date.now() - t0) / 1000).toFixed(0), "s");

// ---------------------------------------------------------------- push / fold equilibrium
// W[i][j] = number of ways the other player can hold class j when I hold one combo of class i
const W = Array.from({ length: 169 }, () => new Float64Array(169));
for (let i = 0; i < 169; i++) for (let j = 0; j < 169; j++) {
  let c = 0;
  for (const h1 of combos[i]) for (const h2 of combos[j]) if (h1[0] !== h2[0] && h1[0] !== h2[1] && h1[1] !== h2[0] && h1[1] !== h2[1]) c++;
  W[i][j] = c / combos[i].length;
}
function solve(S) {
  const push = new Float64Array(169).fill(0.5), call = new Float64Array(169).fill(0.5);
  for (let it = 1; it <= 4000; it++) {
    const a = 1 / (it + 1);
    // SB best response to `call`
    for (let i = 0; i < 169; i++) {
      let ev = 0, tot = 0;
      for (let j = 0; j < 169; j++) {
        const w = W[i][j]; tot += w;
        ev += w * (call[j] * ((2 * EQ[i][j] - 1) * S) + (1 - call[j]) * 1);
      }
      const br = ev / tot > -0.5 ? 1 : 0;
      push[i] += a * (br - push[i]);
    }
    // BB best response to `push`
    for (let j = 0; j < 169; j++) {
      let ev = 0, tot = 0;
      for (let i = 0; i < 169; i++) {
        const w = W[j][i] * push[i]; tot += w;
        ev += w * ((2 * EQ[j][i] - 1) * S);
      }
      const br = tot > 0 && ev / tot > -1 ? 1 : 0;
      call[j] += a * (br - call[j]);
    }
  }
  return { push, call };
}
const PUSH = new Array(169).fill(0), CALL = new Array(169).fill(0);
const share = (v) => { let s = 0; for (let i = 0; i < 169; i++) s += v[i] * combos[i].length; return s / 1326; };
const pct = {};
for (let S = 1; S <= 25; S += 0.5) {
  const r = solve(S);
  for (let i = 0; i < 169; i++) {
    if (r.push[i] >= 0.5) PUSH[i] = S;
    if (r.call[i] >= 0.5) CALL[i] = S;
  }
  pct[S] = [share(r.push), share(r.call)];
}
console.log("push/fold done in", ((Date.now() - t0) / 1000).toFixed(0), "s");
for (const S of [5, 10, 15, 20]) console.log(`  ${S} BB: small blind shoves ${(100 * pct[S][0]).toFixed(1)}% of hands, big blind calls ${(100 * pct[S][1]).toFixed(1)}%`);
const cell = (c) => `${c} push<=${PUSH[P.CLASS_INDEX[c]]} call<=${CALL[P.CLASS_INDEX[c]]}`;
console.log("  spot checks:", ["AA", "22", "A2o", "K2o", "Q2o", "J2o", "T2o", "72o", "32o", "T9s", "54s", "KQo"].map(cell).join(" | "));

// ---------------------------------------------------------------- write
const D = "0123456789abcdefghijklmnopqrstuvwxyz";
let packed = "";
for (let i = 0; i < 169; i++) for (let j = i; j < 169; j++) {
  const v = Math.max(0, Math.min(1000, Math.round(EQ[i][j] * 1000)));
  packed += D[Math.floor(v / 36)] + D[v % 36];
}
const out = `/* GENERATED by tools/build-ranges.js (${TRIALS} deals per pair) — don't hand-edit.
 * EQ: all-in equity x1000 of class i against class j (i <= j, Poker.CLASSES order), 2 base-36 characters each.
 * PUSH / CALL: heads-up push-or-fold equilibrium — deepest stack (big blinds) to shove from the small
 * blind / to call that shove in the big blind, per class (0 = never, 25 = at every depth solved). */
(function (root) {
  const RANGES = {
    EQ: "${packed}",
    PUSH: ${JSON.stringify(PUSH)},
    CALL: ${JSON.stringify(CALL)},
  };
  if (typeof module !== "undefined" && module.exports) module.exports = RANGES;
  else root.RANGES = RANGES;
})(typeof self !== "undefined" ? self : this);
`;
fs.writeFileSync(path.join(__dirname, "..", "js", "ranges.js"), out);
console.log("wrote js/ranges.js,", out.length, "bytes, in", ((Date.now() - t0) / 1000).toFixed(0), "s");

/* ============================================================================
 * arena.js — which computer is stronger? Complete hands (or whole tournaments)
 * between any two computers, on the real engine, seeded and repeatable.
 *
 *   node tests/arena.js <mode> [--a spec] [--b spec] [--deals N] [--betting nl|pl|fl]
 *                       [--seats N] [--stack BB] [--seed S] [--mix half|one] [--json]
 *
 *   mode   hu    heads-up cash game (default)
 *          ring  full table cash game (--seats, default 6)
 *          sng   tournaments, blinds up every 10 hands like the app (--seats, default 2)
 *   spec   <who>:<level>   who = new  (js/bots.js, today's computers)
 *                                base (tests/baseline-ai.js, the frozen 2026-12-01 copy)
 *                                spar (tests/sparring.js: station maniac shover minraise nit folder)
 *                                or a path to any file with the same decide(view, level, rng)
 *          defaults: --a new:hard --b base:hard
 *
 * Fairness: every deal is played more than once with the SAME cards and button and the
 * seats swapped ("duplicate"), so card luck cancels and nobody keeps a better seat:
 *   hu          2 plays (A and B swap seats)
 *   ring half   2 plays (A in the even seats, then in the odd seats)
 *   ring one    one A among B's, moved through every seat (N plays)
 * Cash modes reset every stack each hand (so one big pot doesn't end the session) and
 * report A's big blinds won per 100 hands with a 95% interval over the deals. Hands that end in an
 * all-in before the river are scored by their average over 64 fresh runouts (all-in luck removed;
 * --luck keeps the real runout).
 * sng reports the share of tournaments won by A (2 seats: 50% = even; more seats with
 * --mix half: 50% = even).
 * Check that the arena itself is fair: `node tests/arena.js hu --a base:hard --b base:hard`
 * must come out even (0 inside the interval).
 * Also prints how long each side thinks per decision on this machine.
 * ==========================================================================*/
const path = require("path");
const P = require("../js/poker.js");
const E = require("../js/engine.js");

const argv = process.argv.slice(2);
const MODE = argv[0] && !argv[0].startsWith("--") ? argv[0] : "hu";
const opt = (name, dflt) => { const i = argv.indexOf("--" + name); return i >= 0 ? argv[i + 1] : dflt; };
const flag = (name) => argv.includes("--" + name);
const SPEC_A = opt("a", "new:hard"), SPEC_B = opt("b", "base:hard");
const BETTING = opt("betting", "nl");
const SEATS = +opt("seats", MODE === "ring" ? 6 : 2);
const STACK = +opt("stack", MODE === "sng" ? 50 : 100);
const SEED = +opt("seed", 1);
const DEALS = +opt("deals", MODE === "sng" ? 300 : 3000);
const MIX = opt("mix", "half");
const GAME = opt("game", "holdem");
const SB = 10, BB = 20;

const FILES = { new: "../js/bots.js", base: "./baseline-ai.js", spar: "./sparring.js" };
function load(spec) {
  const k = spec.lastIndexOf(":");
  const who = spec.slice(0, k), level = spec.slice(k + 1);
  const file = FILES[who] ? path.join(__dirname, FILES[who]) : path.resolve(who);
  return { spec, level, mod: require(file), ms: 0, n: 0, max: 0, times: [], illegal: 0 };
}
const SIDES = { A: load(SPEC_A), B: load(SPEC_B) };

function decideFor(side, s, seedKey) {
  const S = SIDES[side];
  const v = E.view(s, s.toAct);
  const rand = P.rng32((seedKey * 7919 + s.hand * 977 + s.log.length * 31 + (side === "A" ? 0 : 500009)) >>> 0);
  const t0 = process.hrtime.bigint();
  const d = S.mod.decide(v, S.level, rand);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  S.ms += ms; S.n++; if (ms > S.max) S.max = ms; S.times.push(ms);
  let next;
  try { next = E.apply(s, d.action); }
  catch (e) {
    S.illegal++;
    const L = E.legal(s);
    next = E.apply(s, L.discard ? { type: "discard", card: s.seats[s.toAct].hole[0] } : { type: L.toCall ? "fold" : "check" });
  }
  return next;
}

/** One cash hand. layout[i] = "A" | "B". Returns each seat's result in big blinds. */
function cashHand(layout, k) {
  const players = layout.map((x, i) => ({ name: x + i, kind: "bot", level: SIDES[x].level }));
  let s = E.newGame({ seed: SEED + k, game: GAME, betting: BETTING, sb: SB, bb: BB, startStack: STACK * BB }, players);
  s.button = k % layout.length;
  s = E.apply(s, { type: "deal" });
  let steps = 0, prev = null, lastAction = null;
  while (s.street !== "done") {
    prev = s;
    const n0 = s.log.length;
    s = decideFor(layout[s.toAct], s, SEED + k);
    lastAction = s.log[n0];
    if (++steps > 600) throw new Error("stuck at deal " + k);
  }
  // All-in luck removed (--luck to keep it): if the last move left nobody able to bet and the rest of
  // the board was dealt after it, score every seat by its average over RUNOUTS fresh deals of the
  // unseen cards instead of the one that came. Same expectation, much less noise. The computers never
  // see this; it only changes how the arena counts.
  const boardAfter = s.board.length > (prev ? prev.board.length : 5);
  if (!flag("luck") && prev && lastAction && boardAfter && s.result && s.result.shown && s.result.shown.length > 1) {
    const rand = P.rng32((SEED * 31 + k * 7 + 3) >>> 0);
    const tot = new Float64Array(layout.length);
    const RUNOUTS = 64;
    for (let r = 0; r < RUNOUTS; r++) {
      const q = JSON.parse(JSON.stringify(prev));
      const d = q.deck;
      for (let i = d.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); const t = d[i]; d[i] = d[j]; d[j] = t; }
      const z = E.apply(q, { type: lastAction.type, to: lastAction.to });
      z.seats.forEach((p, i) => { tot[i] += p.stack; });
    }
    return Array.from(tot, (x) => (x / RUNOUTS - STACK * BB) / BB);
  }
  return s.seats.map((p) => (p.stack - STACK * BB) / BB);
}

/** One tournament. Returns the winning seat. */
function tourney(layout, k) {
  const players = layout.map((x, i) => ({ name: x + i, kind: "bot", level: SIDES[x].level }));
  let s = E.newGame({ seed: SEED + k, game: GAME, betting: BETTING, format: "tourney", sb: SB, bb: BB, startStack: STACK * BB, levelHands: 10, ante: 0, anteFromLevel: 99 }, players);
  let guard = 0;
  while (!s.over) {
    if (s.street === "done" || s.street === "idle") s = E.apply(s, { type: "deal" });
    else s = decideFor(layout[s.toAct], s, SEED + k);
    if (++guard > 200000) throw new Error("stuck in tournament " + k);
  }
  return { winner: s.winner, hands: s.hand };
}

function layouts() {
  const n = SEATS;
  if (n === 2) return [["A", "B"], ["B", "A"]];
  if (MIX === "one") return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, i) => (i === r ? "A" : "B")));
  const even = Array.from({ length: n }, (_, i) => (i % 2 === 0 ? "A" : "B"));
  return [even, even.map((x) => (x === "A" ? "B" : "A"))];
}

const t0 = Date.now();
const LAY = layouts();
const samples = [];
let hands = 0;
if (MODE === "sng") {
  for (let k = 0; k < DEALS; k++) {
    let w = 0;
    for (const lay of LAY) { const r = tourney(lay, k); if (lay[r.winner] === "A") w++; hands += r.hands; }
    samples.push(w / LAY.length);
  }
} else {
  for (let k = 0; k < DEALS; k++) {
    let sum = 0, cnt = 0;
    for (const lay of LAY) {
      const res = cashHand(lay, k);
      for (let i = 0; i < lay.length; i++) if (lay[i] === "A") { sum += res[i]; cnt++; }
      hands++;
    }
    samples.push(sum / cnt);
  }
}
const n = samples.length;
const mean = samples.reduce((a, b) => a + b, 0) / n;
const sd = Math.sqrt(samples.reduce((a, b) => a + (b - mean) * (b - mean), 0) / Math.max(1, n - 1));
const ci = 1.96 * sd / Math.sqrt(n);
const timing = (S) => {
  const t = S.times.slice().sort((a, b) => a - b);
  const q = (p) => (t.length ? t[Math.min(t.length - 1, Math.floor(p * t.length))] : 0);
  return { decisions: S.n, avgMs: S.n ? S.ms / S.n : 0, p50: q(0.5), p99: q(0.99), maxMs: S.max, illegal: S.illegal };
};
const tA = timing(SIDES.A), tB = timing(SIDES.B);
const secs = (Date.now() - t0) / 1000;
const table = SEATS === 2 ? "heads-up" : `${SEATS} seats (${MIX === "one" ? "one A among B's" : "half A, half B"})`;
const out = MODE === "sng"
  ? { mode: MODE, a: SPEC_A, b: SPEC_B, betting: BETTING, table, stackBB: STACK, tournaments: n * LAY.length, winPct: 100 * mean, ci: 100 * ci, avgHands: hands / (n * LAY.length) }
  : { mode: MODE, a: SPEC_A, b: SPEC_B, betting: BETTING, table, stackBB: STACK, deals: n, hands, bb100: 100 * mean, ci: 100 * ci };
Object.assign(out, { seed: SEED, seconds: secs, timeA: tA, timeB: tB });
if (flag("json")) console.log(JSON.stringify(out));
else {
  const f = (x) => (x >= 0 ? "+" : "") + x.toFixed(1);
  const tm = (t) => `${t.avgMs.toFixed(2)} ms avg, ${t.p99.toFixed(1)} p99, ${t.maxMs.toFixed(0)} max over ${t.decisions} decisions${t.illegal ? `, ${t.illegal} ILLEGAL MOVES` : ""}`;
  if (MODE === "sng") console.log(`${BETTING} ${table} tournaments, ${STACK} BB: ${SPEC_A} wins ${out.winPct.toFixed(1)}% ±${out.ci.toFixed(1)} vs ${SPEC_B} (${out.tournaments} tournaments, avg ${out.avgHands.toFixed(0)} hands)`);
  else console.log(`${BETTING} ${table} cash, ${STACK} BB: ${SPEC_A} ${f(out.bb100)} bb/100 ±${out.ci.toFixed(1)} vs ${SPEC_B} (${n} deals x ${LAY.length} seatings = ${hands} hands)`);
  console.log(`  time  ${SPEC_A}: ${tm(tA)}\n        ${SPEC_B}: ${tm(tB)}\n  seed ${SEED}, ${secs.toFixed(0)} s`);
}

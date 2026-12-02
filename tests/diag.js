// diag.js — where does A win or lose against B? (heads-up, duplicate, all-in luck kept)
//   node tests/diag.js [deals] [specA] [specB]
const path = require("path");
const P = require("../js/poker.js");
const E = require("../js/engine.js");
const DEALS = +process.argv[2] || 500;
const FILES = { new: "../js/bots.js", base: "./baseline-ai.js", spar: "./sparring.js" };
const load = (spec) => { const k = spec.lastIndexOf(":"); const who = spec.slice(0, k); return { level: spec.slice(k + 1), mod: require(FILES[who] ? path.join(__dirname, FILES[who]) : path.resolve(who)) }; };
const A = load(process.argv[3] || "new:hard"), B = load(process.argv[4] || "base:hard");
const BB = 20, STACK = 100;
const byWhy = {}, byEnd = {};
const add = (m, k, x) => { m[k] = m[k] || { n: 0, bb: 0 }; m[k].n++; m[k].bb += x; };
let total = 0, hands = 0;
const NS = +(process.env.SEATS || 2); // SEATS=6: one A among five B's, A moved through every seat
const LAYS = Array.from({ length: NS }, (_, r) => Array.from({ length: NS }, (_, i) => (i === r ? "A" : "B")));
for (let k = 0; k < DEALS; k++) for (const lay of LAYS) {
  let s = E.newGame({ seed: 1 + k, betting: process.env.BET || "nl", sb: 10, bb: BB, startStack: STACK * BB }, lay.map((x, i) => ({ name: x + i, kind: "bot", level: (x === "A" ? A : B).level })));
  s.button = k % NS;
  s = E.apply(s, { type: "deal" });
  const whys = [];
  while (s.street !== "done") {
    const side = lay[s.toAct] === "A" ? A : B;
    const v = E.view(s, s.toAct);
    const d = side.mod.decide(v, side.level, P.rng32((k * 7919 + s.hand * 977 + s.log.length * 31 + (side === A ? 0 : 500009)) >>> 0));
    if (side === A) whys.push(s.street[0] + ":" + d.why);
    try { s = E.apply(s, d.action); } catch (e) { s = E.apply(s, { type: E.legal(s).toCall ? "fold" : "check" }); }
  }
  const ai = lay.indexOf("A");
  const res = (s.seats[ai].stack - STACK * BB) / BB;
  if (process.env.SHOW && Math.abs(res) >= +process.env.SHOW) {
    const cs = (h) => h.map(P.cardStr).join("");
    console.log(`${res.toFixed(0)}bb A=${cs(s.seats[ai].hole)} B=${cs(s.seats[1 - ai].hole)} A${ai === s.button ? "(btn)" : "(bb)"} ` +
      s.log.filter((e) => e.type !== "ante").map((e) => e.seat === -1 ? "| " + cs(e.cards.slice(-(e.cards.length === 3 ? 3 : 1))) : (e.seat === ai ? "A" : "B") + ":" + e.type + (e.to ? e.to / BB : e.amount ? "" : "")).join(" ") + "   [" + whys.join("; ") + "]");
  }
  total += res; hands++;
  for (const w of new Set(whys)) add(byWhy, w, res);
  add(byWhy, "SEAT " + (NS === 2 ? (ai === s.button ? "button" : "big blind") : ["btn", "sb", "bb", "utg", "hj", "co", "x", "y", "z"][(ai - s.button + NS) % NS]), res);
  const preLine = s.log.filter((e) => e.street === "preflop" && ["raise", "call", "check", "fold"].includes(e.type)).map((e) => (e.seat === ai ? "A" : "B") + e.type[0]).join("");
  add(byWhy, "PRE " + (ai === s.button ? "btn " : "bb ") + preLine, res);
  const end = (s.result && s.result.shown && s.result.shown.length > 1 ? "showdown " : "fold ") + s.street + "/" + s.board.length;
  add(byEnd, (s.seats[ai].folded ? "A folded" : s.result && s.result.shown && s.result.shown.length > 1 ? "showdown" : "B folded") + " board" + s.board.length, res);
}
console.log("A", (100 * total / hands).toFixed(1), "bb/100 over", hands);
const show = (m) => Object.entries(m).sort((a, b) => a[1].bb - b[1].bb).forEach(([k, x]) => console.log(`  ${k.padEnd(44)} n=${String(x.n).padStart(5)} total=${x.bb.toFixed(0).padStart(7)} avg=${(x.bb / x.n).toFixed(2)}`));
show(byEnd); console.log("---"); show(byWhy);

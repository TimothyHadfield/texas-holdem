/* ============================================================================
 * bots.js — the computer players and the hint.
 *
 *   Bots.decide(view, level, rng) -> { action, eq, potOdds, why }
 *
 * Bots only see what their seat may see (Engine.view), so they never peek.
 * Levels:
 *   easy   — plays lots of hands, calls too much, bets only big hands.
 *   medium — sound odds player: equity vs random hands against the price.
 *   hard   — reads opponents: narrows their likely hands from how they bet
 *            (raisers hold strong hands, bettors usually have a pair or a
 *            draw), plays by position, continuation-bets and semi-bluffs.
 * Their real strength is MEASURED by tools/measure.js (see progress.md).
 * ==========================================================================*/
(function (root) {
  "use strict";
  const isNode = typeof module !== "undefined" && module.exports;
  const P = isNode ? require("./poker.js") : root.Poker;
  const E = isNode ? require("./engine.js") : root.Engine;
  const PREFLOP = isNode ? require("./preflop.js") : root.PREFLOP;
  const RG = isNode ? require("./ranges.js") : root.RANGES; // Hard's preflop tables (tools/build-ranges.js)

  // Percentile of each starting-hand class (0 = AA, 1 = worst), weighting by
  // how many card combinations each class has (pair 6, suited 4, offsuit 12).
  const PCT = new Float64Array(169);
  (function () {
    const order = P.CLASSES.map((c, i) => i).sort((a, b) => PREFLOP[b][0] - PREFLOP[a][0]);
    const combos = (c) => (c.length === 2 ? 6 : c[2] === "s" ? 4 : 12);
    let acc = 0;
    for (const i of order) { acc += combos(P.CLASSES[i]); PCT[i] = acc / 1326; }
  })();
  const pctOf = (c1, c2) => PCT[P.CLASS_INDEX[P.handClass(c1, c2)]];

  // ------------------------------------------------------------ other game types
  /* Every level plays every game type with the same logic; only the hand-strength inputs change:
     pct (0 = best starting hand .. 1 = worst) and the hand scorer. */
  const gameOf = (v) => (v.cfg && v.cfg.game) || "holdem";
  const memo = {};
  /** Short deck: heads-up all-in equity of each 2-card class against a random hand, measured once. */
  function shortPct() {
    if (memo.short) return memo.short;
    const rand = P.rng32(2024), deck = P.deckFor("short");
    const classes = {};
    for (let i = 0; i < deck.length; i++) for (let j = i + 1; j < deck.length; j++) {
      const k = P.handClass(deck[i], deck[j]);
      (classes[k] = classes[k] || []).push([deck[i], deck[j]]);
    }
    const eqs = Object.keys(classes).map((k) => [k, P.equityFor("short", { hero: classes[k][0], opponents: 1, trials: 700, rng: rand }).equity, classes[k].length]);
    eqs.sort((a, b) => b[1] - a[1]);
    const total = eqs.reduce((a, e) => a + e[2], 0);
    const out = {};
    let acc = 0;
    for (const [k, , n] of eqs) { acc += n; out[k] = acc / total; }
    return (memo.short = out);
  }
  /** A quick strength number for 3- and 4-card hands (lower = better): Pineapple keeps its best two-card
   *  Hold'em hand; Omaha's six two-card pairs all work together, so the best three of them count. */
  function rawMulti(hole) {
    const ps = [];
    for (let i = 0; i < hole.length; i++) for (let j = i + 1; j < hole.length; j++) ps.push(pctOf(hole[i], hole[j]));
    ps.sort((a, b) => a - b);
    if (hole.length === 3) return ps[0] - 0.04 * (1 - ps[1]);
    // Omaha: the best three pairs; three or four of a rank wastes cards
    const r = hole.map((c) => c >> 2), same = Math.max(...r.map((x) => r.filter((y) => y === x).length));
    return (ps[0] + ps[1] + ps[2]) / 3 + (same >= 3 ? 0.25 : 0);
  }
  /** Percentile of rawMulti among random hands of that size (sampled once). */
  function multiTable(k) {
    if (memo[k]) return memo[k];
    const rand = P.rng32(99 + k), d = P.deckFor("holdem"), out = new Float64Array(6000);
    for (let t = 0; t < out.length; t++) {
      for (let i = 0; i < k; i++) { const j = i + Math.floor(rand() * (52 - i)); const x = d[i]; d[i] = d[j]; d[j] = x; }
      out[t] = rawMulti(d.slice(0, k));
    }
    out.sort();
    return (memo[k] = out);
  }
  /** Starting-hand percentile (0 = best) for any game type and any number of hole cards. */
  function pctHand(hole, game) {
    if (hole.length === 2) return game === "short" ? shortPct()[P.handClass(hole[0], hole[1])] : pctOf(hole[0], hole[1]);
    const t = multiTable(hole.length), x = rawMulti(hole);
    let lo = 0, hi = t.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] < x) lo = m + 1; else hi = m; }
    return lo / t.length;
  }
  /** Which card to throw away (Pineapple / Crazy Pineapple). */
  function chooseDiscard(v, level, rand) {
    const me = v.toAct, hole = v.seats[me].hole, game = gameOf(v);
    const keep = (k) => hole.filter((c, j) => j !== k);
    let best = 0, bestV = -Infinity;
    for (let k = 0; k < hole.length; k++) {
      const h = keep(k);
      let val;
      if (level === "easy") val = v.board.length >= 3 ? P.score(game, h, v.board) : (h[0] >> 2) + (h[1] >> 2); // keeps big cards / the made hand
      else if (v.board.length < 3) val = -pctOf(h[0], h[1]);
      else {
        const n = Math.max(1, v.seats.filter((q) => q.i !== me && !q.folded).length);
        val = P.equity({ hero: h, board: v.board, dead: [hole[k]], opponents: n, trials: level === "hard" ? 500 : 250, rng: rand, forceMC: true }).equity;
      }
      if (val > bestV) { bestV = val; best = k; }
    }
    return { action: { type: "discard", card: hole[best] }, eq: 0, potOdds: 0, why: "Keeps the best two" };
  }

  const LEVELS = {
    easy:   { name: "Easy",   trials: 120 },
    medium: { name: "Medium", trials: 250 },
    hard:   { name: "Hard",   trials: 300 },
  };

  // ------------------------------------------------------------ reading
  /** What each live opponent's betting says about their hand (hard bots). */
  function readRanges(v, me) {
    const out = [];
    for (const p of v.seats) {
      if (p.i === me || p.folded) continue;
      let top = 1;                       // share of starting hands they could hold
      const aggro = [];                  // boards at which they bet or raised
      let board = [];
      for (const e of v.log) {
        if (e.seat === -1) { board = e.cards; continue; }
        if (e.seat !== p.i) continue;
        if (e.street === "preflop") {
          if (e.type === "raise") top = Math.min(top, e.betBefore > 0 && e.toCall > v.bb ? 0.07 : 0.18);
          else if (e.type === "call") top = Math.min(top, e.toCall > v.bb ? 0.3 : 0.55);
        } else if (e.type === "bet" || e.type === "raise") aggro.push(board.slice());
      }
      out.push({ seat: p.i, top, aggro });
    }
    return out;
  }

  /** Does this hand fit a bet on that board? Made pair+ or a real draw = yes, else sometimes (bluffs). */
  function fitsBet(hole, board, rand, game) {
    const cat = board.length >= 3 ? P.stdCategory(P.score(game, hole, board), game) : 0;
    if (cat >= 1) {
      // A pair that is only on the board doesn't count as "something".
      const bc = boardPairs(board);
      if (cat > bc) return true;
    }
    if (board.length < 5 && hasDraw(hole, board, game)) return rand() < 0.8;
    return rand() < 0.3;
  }
  function boardPairs(board) {
    const cnt = {};
    let best = 0;
    for (const c of board) { const r = c >> 2; cnt[r] = (cnt[r] || 0) + 1; }
    const vals = Object.values(cnt).sort((a, b) => b - a);
    if (vals[0] >= 3) best = 3; else if (vals[0] === 2 && vals[1] === 2) best = 2; else if (vals[0] === 2) best = 1;
    return best;
  }
  function hasDraw(hole, board, game) {
    if (game === "omaha") return omahaDraw(hole, board);
    const all = hole.concat(board);
    const suits = [0, 0, 0, 0];
    for (const c of all) suits[c & 3]++;
    for (let s = 0; s < 4; s++) {
      if (suits[s] >= 4 && hole.some((c) => (c & 3) === s)) return true; // flush draw using my card
    }
    let mask = 0;
    for (const c of all) mask |= 1 << (c >> 2);
    // bit 0 = ace-low, bits 1..13 = deuce..ace
    const m = (mask << 1) | ((mask >> 12) & 1);
    let holeBits = 0;
    for (const c of hole) holeBits |= 1 << ((c >> 2) + 1);
    if (hole.some((c) => (c >> 2) === 12)) holeBits |= 1;
    for (let lo = 0; lo <= 10; lo++) { // four ranks in a row that use one of my cards
      const run = 0xf << lo;
      if ((m & run) === run && (holeBits & run)) return true;
    }
    return false;
  }

  /** Omaha draws must use exactly two hole cards: two of the suit in hand plus two on the board,
   *  or a four-rank run made of two hole ranks and two board ranks. */
  function omahaDraw(hole, board) {
    for (let s = 0; s < 4; s++) {
      if (hole.filter((c) => (c & 3) === s).length >= 2 && board.filter((c) => (c & 3) === s).length === 2) return true;
    }
    const bits = (cs) => { let m = 0; for (const c of cs) { m |= 1 << ((c >> 2) + 1); if ((c >> 2) === 12) m |= 1; } return m; };
    const hb = bits(hole), bb = bits(board);
    const count = (x) => { let k = 0; while (x) { k += x & 1; x >>= 1; } return k; };
    for (let lo = 0; lo <= 10; lo++) {
      const run = 0xf << lo;
      const fromBoard = count(bb & run);
      if (fromBoard === 2 && count(hb & run & ~bb) >= 2) return true;
    }
    return false;
  }

  /**
   * Equity against opponents whose hands are sampled to fit what they did.
   * ranges: [{ top, aggro: [board,...] }] or numbers of random opponents.
   */
  function rangeEquity(hero, board, ranges, trials, rand, game) {
    game = game || "holdem";
    const K = hero.length;
    const taken = new Set(hero.concat(board));
    const deck = game === "holdem" ? P.remainingDeck(hero.concat(board)) : P.deckFor(game).filter((c) => !taken.has(c));
    const need = 5 - board.length;
    const full = new Array(5);
    for (let i = 0; i < board.length; i++) full[i] = board[i];
    const opps = ranges.map(() => new Array(K));
    let share = 0;
    const d = deck.slice();
    for (let t = 0; t < trials; t++) {
      // shuffle a prefix big enough for the board plus resamples
      let pos = 0;
      const take = () => {
        const j = pos + Math.floor(rand() * (d.length - pos));
        const tmp = d[pos]; d[pos] = d[j]; d[j] = tmp;
        return d[pos++];
      };
      for (let o = 0; o < ranges.length; o++) {
        const R = ranges[o];
        const h = opps[o];
        let tries = 0;
        while (true) {
          const save = pos;
          for (let m = 0; m < K; m++) h[m] = take();
          if (tries++ > 25) break;
          if (R.top < 1 && (K === 2 && game !== "short" ? pctOf(h[0], h[1]) : pctHand(h, game)) > R.top) { pos = save; continue; }
          let fits = true;
          for (const bd of R.aggro || []) if (!fitsBet(h, bd, rand, game)) { fits = false; break; }
          if (fits) break;
          pos = save;
        }
      }
      for (let i = board.length; i < 5; i++) full[i] = take();
      const h = P.score(game, hero, full);
      let best = h, ties = 1, lost = false;
      for (const o of opps) {
        const sc = P.score(game, o, full);
        if (sc > h) { lost = true; break; }
        if (sc === h) ties++;
      }
      void best;
      if (!lost) share += 1 / ties;
    }
    return share / trials;
  }

  // ------------------------------------------------------------ helpers
  function seatPos(v, me) {
    // 0 = first to act preflop .. 1 = last (big blind). The button sits just before the blinds.
    const n = v.seats.length;
    const order = [];
    for (let k = 1; k <= n; k++) {
      const i = (v.bbSeat + k) % n;
      if (v.seats[i].hole.length) order.push(i);
    }
    const k = order.indexOf(me);
    if (order.length <= 2) return 1;
    // blinds act last preflop but are out of position after: treat them like the cut-off
    if (me === v.sbSeat || me === v.bbSeat) return 0.75;
    return k / Math.max(1, order.length - 3);
  }

  function sizeTo(L, v, frac, me) {
    // bet/raise to (current bet + frac * pot after calling)
    const pot = L.pot + L.toCall;
    let to = v.currentBet + Math.round(frac * pot);
    if (v.currentBet === 0) to = Math.round(frac * L.pot);
    to = Math.max(L.minTo, Math.min(L.maxTo, to));
    // Round to the big blind so bets look like a person's (unless all-in).
    const allIn = L.bet + L.stack;
    if (to !== allIn && to !== L.maxTo) to = Math.max(L.minTo, Math.round(to / v.bb) * v.bb);
    // Committing most of the stack anyway? Just go all in (if allowed).
    if (to > 0.7 * allIn && L.maxTo >= allIn) to = allIn;
    void me;
    return to;
  }

  function act(type, to) { return to === undefined ? { type } : { type, to }; }

  // ------------------------------------------------------------ decide
  function decide(v, level, rand) {
    level = LEVELS[level] ? level : "medium";
    rand = rand || Math.random;
    const me = v.toAct;
    const L = E.legal(v);
    if (L.discard) return chooseDiscard(v, level, rand);
    const game = gameOf(v);
    if (level === "hard" && game === "holdem" && RG && LIKE && PRE && v.seats[me].hole.length === 2 && !(v.cfg && v.cfg.betting === "fl")) return hardHoldem(v, L, rand);
    const p = v.seats[me];
    const hole = p.hole;
    const opps = v.seats.filter((q) => q.i !== me && !q.folded);
    const n = opps.length;
    const potOdds = L.toCall > 0 ? L.callAmount / (L.pot + L.callAmount) : 0;
    const pre = v.street === "preflop";
    const pct = game === "holdem" && hole.length === 2 ? pctOf(hole[0], hole[1]) : pctHand(hole, game);
    const bb = v.bb;

    let eq;
    if (level === "hard" && (!pre || L.toCall > bb)) {
      eq = rangeEquity(hole, v.board, readRanges(v, me), LEVELS.hard.trials, rand, game);
    } else if (pre && game === "holdem") {
      eq = PREFLOP[P.CLASS_INDEX[P.handClass(hole[0], hole[1])]][Math.min(8, Math.max(1, n)) - 1];
    } else {
      eq = rangeEquity(hole, v.board, opps.map(() => ({ top: 1 })), LEVELS[level].trials, rand, game);
    }
    const fair = 1 / (n + 1);               // an average hand's share
    const callOr = () => (L.toCall === 0 ? act("check") : act("call"));
    const foldOr = () => (L.toCall === 0 ? act("check") : act("fold"));
    const raise = (frac) => (L.canRaise ? act("raise", sizeTo(L, v, frac, me)) : callOr());
    const out = (a, why) => ({ action: a, eq, potOdds, why });
    const spr = p.stack / Math.max(1, L.pot);

    // ------------------------------------------------------------ EASY
    if (level === "easy") {
      if (pre) {
        if (pct <= 0.04 && rand() < 0.6) return out(raise(0.8), "Big pair — raise");
        if (L.toCall <= 4 * bb && pct <= 0.65) return out(callOr(), "Wants to see a flop");
        if (pct <= 0.12 || L.toCall === 0) return out(callOr(), "Good hand — call");
        return out(foldOr(), "Weak hand");
      }
      if (eq > 0.8 && rand() < 0.7) return out(raise(0.4), "Very strong — bet");
      if (L.toCall === 0) return out(eq > 0.6 && rand() < 0.4 ? raise(0.33) : act("check"), "Check");
      if (eq >= potOdds * 0.6 || rand() < 0.2) return out(act("call"), "Calls to see");
      return out(act("fold"), "Gives up");
    }

    // ------------------------------------------------------------ MEDIUM
    if (level === "medium") {
      if (pre) {
        const facingRaise = L.toCall > bb || (L.toCall > 0 && v.currentBet > bb);
        if (pct <= 0.03) return out(raise(1), "Premium hand — raise");
        if (!facingRaise && pct <= 0.2) return out(raise(1), "Strong hand — raise");
        if (facingRaise && pct <= 0.1 && L.toCall <= p.stack * 0.25) return out(act("call"), "Good enough to call");
        if (!facingRaise && pct <= 0.35) return out(callOr(), "Playable — call");
        if (L.toCall === 0) return out(act("check"), "Free look");
        if (eq > potOdds + 0.05 && L.toCall <= 2 * bb && pct <= 0.5) return out(act("call"), "Cheap enough");
        return out(act("fold"), "Not worth the price");
      }
      if (eq >= Math.max(0.7, fair + 0.35)) return out(raise(0.6), "Strong — bet for value");
      if (L.toCall === 0) return out(eq >= Math.max(0.55, fair + 0.2) ? raise(0.5) : act("check"), "Bet or check by strength");
      if (eq >= potOdds + 0.04) return out(act("call"), "Odds say call");
      return out(act("fold"), "Odds say fold");
    }

    // ------------------------------------------------------------ HARD (other game types and fixed limit)
    const pos = seatPos(v, me);                  // 0 early .. 1 button
    const omaha = game === "omaha";
    if (v.cfg && v.cfg.betting === "fl") return out(...hardLimit(v, L, p, me, opps, eq, potOdds, pct, rand, pos));
    if (pre) {
      const raisers = v.log.filter((e) => e.street === "preflop" && e.type === "raise").length;
      if (raisers === 0) {
        const limpers = opps.filter((q) => q.bet >= bb && q.i !== v.bbSeat).length;
        const openPct = 0.17 + 0.3 * pos + 0.04 * limpers; // ~17% early .. ~47% on the button; wider to punish limpers
        if (pct <= openPct) return out(raise(0.75 + 0.15 * opps.filter((q) => q.bet >= bb).length), "Raise first in from this seat");
        if (L.toCall === 0) return out(act("check"), "Free look");
        if (me === v.sbSeat && pct <= (omaha ? 0.85 : 0.5) && L.toCall <= bb) return out(act("call"), "Cheap from the small blind");
        return out(act("fold"), "Too weak for this seat");
      }
      // facing a raise: eq here is against the raiser's likely hands
      const needed = potOdds + (spr > 8 ? -0.04 : 0.02); // deep stacks: pairs/suited hands can call a bit lighter
      if (pct <= 0.025 || (eq >= 0.6 && pct <= 0.06)) return out(raise(1), "Re-raise: ahead of their range");
      if (raisers === 1 && pct > 0.3 && pct <= 0.4 && pos > 0.7 && rand() < 0.08) return out(raise(1), "Occasional re-raise bluff");
      if ((omaha && pct <= 0.8 && L.toCall <= 0.3 * p.stack) || eq >= needed && pct <= (omaha ? 0.6 : 0.32)) return out(callOr(), "Price is right vs their range"); // Omaha hands run close: defend wider
      return out(foldOr(), "Behind their range");
    }
    const streetLeft = v.street === "flop" ? 2 : v.street === "turn" ? 1 : 0;
    const draw = streetLeft > 0 && hasDraw(hole, v.board, game);
    const iRaisedPre = v.log.some((e) => e.street === "preflop" && e.seat === me && e.type === "raise");
    const lastPreRaiser = (() => { const r = v.log.filter((e) => e.street === "preflop" && e.type === "raise"); return r.length ? r[r.length - 1].seat : -1; })();
    if (L.toCall === 0) {
      if (eq >= Math.max(omaha ? 0.52 : 0.56, fair + 0.26)) return out(raise(eq > 0.8 ? 0.85 : 0.7), "Value bet");
      if (draw && rand() < (omaha ? 0.25 : 0.55)) return out(raise(0.5), "Semi-bluff with a draw");
      if (!omaha && iRaisedPre && lastPreRaiser === me && v.street === "flop" && n <= 2 && rand() < 0.6) return out(raise(0.4), "Continuation bet");
 if (!omaha && n === 1 && v.street === "river" && eq < 0.25 && pos > 0.6 && rand() < 0.18) return out(raise(0.6), "River bluff");
      return out(act("check"), "Check");
    }
    // facing a bet
    const implied = draw && streetLeft === 2 && spr > 3 ? 0.06 : draw ? 0.03 : 0;
    if (eq >= 0.72 || (eq >= 0.62 && n === 1 && spr < 3)) return out(raise(0.9), "Raise for value");
    if (draw && eq >= potOdds - implied && rand() < 0.15 && L.canRaise) return out(raise(0.8), "Semi-bluff raise");
    if (eq + implied >= potOdds + 0.02) return out(act("call"), "Odds justify a call");
    return out(act("fold"), "Behind what they bet with");
  }

  // ============================================================ HARD, Hold'em no limit / pot limit
  /* Range play (docs/ai-strength.md). Every opponent gets a weight on each of the 1326 two-card hands,
     built from what they did this hand (seat, raises, calls, bets on each board), and the computer plays
     by its equity against those ranges: value bets when ahead of what calls, bluffs with its weakest
     hands and draws at set frequencies (same bet size as its value bets, so the size says nothing),
     calls when the price is right against what bets, and plays push-or-fold equilibrium when short.
     It only reads its own view: its two cards, the board and the betting. */
  const NC = 1326;
  const CA = new Uint8Array(NC), CB = new Uint8Array(NC), CC = new Uint8Array(NC);
  const COMBOS_OF = Array.from({ length: 169 }, () => []);
  (function () {
    let k = 0;
    for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) {
      CA[k] = a; CB[k] = b; CC[k] = P.CLASS_INDEX[P.handClass(a, b)]; COMBOS_OF[CC[k]].push(k); k++;
    }
  })();
  let EQM = null, HUPCT = null;
  /** 169 x 169 all-in equity of class i vs class j. */
  function eqm() {
    if (EQM) return EQM;
    const D = "0123456789abcdefghijklmnopqrstuvwxyz", s = RG.EQ;
    const val = (ch) => (ch <= 57 ? ch - 48 : ch - 87);
    EQM = new Float32Array(169 * 169);
    let k = 0;
    for (let i = 0; i < 169; i++) for (let j = i; j < 169; j++, k++) {
      const e = (val(s.charCodeAt(2 * k)) * 36 + val(s.charCodeAt(2 * k + 1))) / 1000;
      EQM[i * 169 + j] = i === j ? 0.5 : e; EQM[j * 169 + i] = i === j ? 0.5 : 1 - e;
    }
    void D;
    return EQM;
  }
  /** Heads-up percentile of each class (0 = best), by equity against a random hand. */
  function huPct() {
    if (HUPCT) return HUPCT;
    const M = eqm(), eq = new Float64Array(169);
    for (let i = 0; i < 169; i++) { let s = 0; for (let j = 0; j < 169; j++) s += M[i * 169 + j] * COMBOS_OF[j].length; eq[i] = s / NC; }
    const order = [...Array(169).keys()].sort((a, b) => eq[b] - eq[a]);
    HUPCT = new Float64Array(169);
    let acc = 0;
    for (const i of order) { acc += COMBOS_OF[i].length; HUPCT[i] = acc / NC; }
    return HUPCT;
  }
  const soft = (x, edge, width) => 1 / (1 + Math.exp((x - edge) / width));
  const dealtCount = (v) => v.seats.filter((q) => q.hole.length).length;

  /** How wide a seat opens when everyone before it folded or limped (share of hands). */
  function openTop(v, seat) {
    if (dealtCount(v) === 2) return seat === v.bbSeat ? 0.4 : 0.8;
    if (seat === v.sbSeat) return 0.4;
    if (seat === v.bbSeat) return 0.18;
    return 0.15 + 0.32 * seatPos(v, seat);
  }

  /** Which pre-flop situation a seat acts in (row of PRE): heads-up 0 first in, 1 facing a raise,
   *  2 facing a re-raise, 3 big blind after a limp; table 4 early, 5 late, 6 small blind, 7 big blind
   *  (nobody raised yet), 8 facing a raise, 9 facing a raise in the blinds, 10 facing a re-raise. */
  function ctxAt(v, seat, raises, toCall) {
    if (dealtCount(v) === 2) return raises >= 2 ? 2 : raises === 1 ? 1 : toCall === 0 ? 3 : 0;
    if (raises >= 2) return 10;
    const blind = seat === v.sbSeat || seat === v.bbSeat;
    if (raises === 1) return blind ? 9 : 8;
    if (seat === v.bbSeat) return 7;
    if (seat === v.sbSeat) return 6;
    return seatPos(v, seat) < 0.5 ? 4 : 5;
  }

  /** Preflop: weight per starting-hand class for `seat`, from its preflop actions. */
  function preRange(v, seat) {
    const w = new Float32Array(169).fill(1);
    const hu = dealtCount(v) === 2;
    const pc = hu ? huPct() : PCT;
    const bb = v.bb;
    let raises = 0;
    for (const e of v.log) {
      if (e.street !== "preflop") break;
      const mine = e.seat === seat;
      if (mine && PRE && (e.type === "call" || e.type === "check" || (e.type === "raise" && !e.allIn))) {
        const rows = PRE[ctxAt(v, seat, raises, e.toCall)], ix = ACT_IX[e.type];
        for (let c = 0; c < 169; c++) w[c] *= rows[Math.min(19, Math.floor(pc[c] * 20))][ix] + HH.floor;
        if (e.type === "raise") raises++;
        continue;
      }
      if (e.type === "raise") {
        if (mine) {
          const depth = (e.to || bb) / bb;
          if (e.allIn && raises === 0 && hu && depth <= 25) {
            for (let c = 0; c < 169; c++) w[c] *= RG.PUSH[c] >= depth - 0.75 ? 1 : 0.03;
          } else {
            let top, bluff;
            if (raises === 0) { top = openTop(v, seat); bluff = 0; }
            else if (raises === 1) { top = hu ? 0.16 : 0.07; bluff = 0.12; }
            else { top = hu ? 0.07 : 0.035; bluff = 0.04; }
            if (e.allIn) { top = Math.max(top, Math.min(0.6, HH.shoveWidth / Math.max(1, depth))); bluff = 0; }
            for (let c = 0; c < 169; c++) {
              const p = pc[c];
              w[c] *= Math.max(0.02, soft(p, top, 0.025), p > 0.2 && p < 0.45 ? bluff : 0);
            }
          }
        }
        raises++;
      } else if (mine && e.type === "call") {
        let top, trap;
        if (raises === 0) { top = 0.7; trap = 0.06; }
        else if (raises === 1) { top = hu ? 0.7 : seat === v.bbSeat ? 0.4 : 0.25; trap = hu ? 0.08 : 0.04; }
        else { top = hu ? 0.25 : 0.12; trap = 0.02; }
        if (e.allIn) trap = 0;
        for (let c = 0; c < 169; c++) w[c] *= pc[c] < trap ? 0.35 : Math.max(0.02, soft(pc[c], top, 0.04));
      } else if (mine && e.type === "check") {
        for (let c = 0; c < 169; c++) if (pc[c] < 0.12) w[c] *= 0.3;
      }
    }
    return w;
  }

  /** Strength of every two-card hand on `board`: share of hands it beats (0..1) and draw flag. */
  function boardStrength(board, cache) {
    const key = board.join(",");
    if (cache[key]) return cache[key];
    const blocked = new Uint8Array(52);
    for (const c of board) blocked[c] = 1;
    const sc = new Int32Array(NC), live = [];
    for (let k = 0; k < NC; k++) {
      if (blocked[CA[k]] || blocked[CB[k]]) { sc[k] = -1; continue; }
      sc[k] = P.evaluate([CA[k], CB[k]], 2, board, board.length);
      live.push(k);
    }
    live.sort((a, b) => sc[a] - sc[b]);
    const hs = new Float32Array(NC), draw = new Uint8Array(NC), N = live.length;
    for (let i = 0; i < N;) {
      let j = i;
      while (j < N && sc[live[j]] === sc[live[i]]) j++;
      const h = (i + (j - i - 1) / 2) / Math.max(1, N - 1);
      for (let t = i; t < j; t++) hs[live[t]] = h;
      i = j;
    }
    if (board.length < 5) for (const k of live) if (hs[k] < 0.8 && hasDraw([CA[k], CB[k]], board, "holdem")) draw[k] = 1;
    return (cache[key] = { hs, draw });
  }

  /* What players of each strength do, measured by tools/calibrate.js into js/reads.js:
     LIKE[street][facing 0 nothing / 1 a bet / 2 a raise][draw][strength bucket] and PRE[situation (ctxAt)]
     [starting-hand percentile twentieth] = share of [fold, check, call, bet, raise]. A small floor (HH.floor)
     keeps every hand possible, so a player who bluffs more than these is still read sensibly. */
  const READS = isNode ? (() => { try { return require("./reads.js"); } catch (e) { return null; } })() : root.READS;
  let LIKE = READS && READS.LIKE, PRE = READS && READS.PRE;
  const ACT_IX = { fold: 0, check: 1, call: 2, bet: 3, raise: 4 };
  // strength buckets: finer at the top, where the betting happens
  const EDGES = [0.3, 0.5, 0.65, 0.75, 0.82, 0.87, 0.91, 0.94, 0.96, 0.975, 0.99];
  const bucketOf = (hs) => { let b = 0; while (b < EDGES.length && hs >= EDGES[b]) b++; return b; };
  /** Facing level of a decision: 0 no bet, 1 a bet, 2 a raise (this street). */
  const faceLevel = (toCall, betsBefore) => (toCall <= 0 ? 0 : betsBefore >= 2 ? 2 : 1);
  /** How likely a hand of strength hs (draw flag d) takes this action after the flop; agg = 1 when this
   *  player made the last bet or raise of the street before (a continuation bet bluffs more often). */
  function likeli(st, face, type, hs, d, agg) {
    const row = LIKE[2 * st + (agg ? 1 : 0)][face][d ? 1 : 0][bucketOf(hs)];
    return row[ACT_IX[type]] + HH.floor;
  }

  /** 1 if `seat` made the last bet or raise of the street before this one, else 0. */
  function prevAggOf(v, seat) {
    const ps = v.street === "flop" ? "preflop" : v.street === "turn" ? "flop" : "turn";
    let a = -1;
    for (const e of v.log) if (e.street === ps && e.seat >= 0 && (e.type === "bet" || e.type === "raise")) a = e.seat;
    return a === seat ? 1 : 0;
  }

  /** Weight on each of the 1326 hands for `seat` (0 for hands that clash with what `me` can see). */
  function comboRange(v, seat, me, cache) {
    const cw = preRange(v, seat), w = new Float32Array(NC);
    const blocked = new Uint8Array(52);
    for (const c of v.seats[me].hole.concat(v.board)) blocked[c] = 1;
    for (let k = 0; k < NC; k++) w[k] = blocked[CA[k]] || blocked[CB[k]] ? 0 : cw[CC[k]];
    let board = null, bets = 0, lastAgg = -1, prevAgg = -1;
    for (const e of v.log) {
      if (e.seat === -1) { board = e.cards; bets = 0; prevAgg = lastAgg; lastAgg = -1; continue; }
      if (e.type === "bet" || e.type === "raise") lastAgg = e.seat;
      if (e.street === "preflop") continue;
      const was = bets;
      if (e.type === "bet" || e.type === "raise") bets++;
      if (e.seat !== seat || !board) continue;
      if (e.type !== "bet" && e.type !== "raise" && e.type !== "call" && e.type !== "check") continue;
      const S = boardStrength(board, cache);
      const st = board.length === 3 ? 0 : board.length === 4 ? 1 : 2, face = faceLevel(e.toCall, was);
      for (let k = 0; k < NC; k++) if (w[k] > 0) w[k] *= likeli(st, face, e.type, S.hs[k], S.draw[k], prevAgg === seat);
    }
    return w;
  }

  /** Equity of `hero` against opponents holding hands drawn from the weighted ranges. */
  function equityVsRanges(hero, board, ranges, trials, rand) {
    const used = new Uint8Array(52);
    for (const c of hero.concat(board)) used[c] = 1;
    // preflop, one opponent: the class-vs-class table, with card removal
    if (board.length === 0 && ranges.length === 1) {
      const M = eqm(), hc = P.CLASS_INDEX[P.handClass(hero[0], hero[1])], w = ranges[0];
      let s = 0, t = 0;
      for (let k = 0; k < NC; k++) if (w[k] > 0) { s += w[k] * M[hc * 169 + CC[k]]; t += w[k]; }
      return t > 0 ? s / t : 0.5;
    }
    const cums = ranges.map((w) => {
      const c = new Float64Array(NC);
      let acc = 0;
      for (let k = 0; k < NC; k++) { acc += w[k]; c[k] = acc; }
      return c;
    });
    // river, one opponent: exact
    if (board.length === 5 && ranges.length === 1) {
      const w = ranges[0], h = P.evaluate(hero, 2, board, 5);
      let s = 0, t = 0;
      for (let k = 0; k < NC; k++) if (w[k] > 0) {
        const o = P.evaluate([CA[k], CB[k]], 2, board, 5);
        s += w[k] * (h > o ? 1 : h === o ? 0.5 : 0); t += w[k];
      }
      return t > 0 ? s / t : 0.5;
    }
    const pick = (c) => {
      const x = rand() * c[NC - 1];
      let lo = 0, hi = NC - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (c[m] < x) lo = m + 1; else hi = m; }
      return lo;
    };
    const full = board.slice(), need = 5 - board.length;
    const deck = [];
    for (let c = 0; c < 52; c++) if (!used[c]) deck.push(c);
    const oh = ranges.map(() => [0, 0]);
    let share = 0, n = 0;
    for (let t = 0; t < trials; t++) {
      const mark = [];
      let ok = true;
      for (let o = 0; o < ranges.length; o++) {
        let k = -1;
        for (let tries = 0; tries < 6; tries++) {
          const q = pick(cums[o]);
          if (!used[CA[q]] && !used[CB[q]]) { k = q; break; }
        }
        if (k < 0) { ok = false; break; }
        used[CA[k]] = used[CB[k]] = 1; mark.push(CA[k], CB[k]);
        oh[o][0] = CA[k]; oh[o][1] = CB[k];
      }
      if (ok) {
        let m = 0;
        while (m < need) {
          const c = deck[Math.floor(rand() * deck.length)];
          if (used[c]) continue;
          used[c] = 1; mark.push(c); full[board.length + m] = c; m++;
        }
        const h = P.evaluate(hero, 2, full, 5);
        let ties = 1, lost = false;
        for (let o = 0; o < oh.length; o++) {
          const sc = P.evaluate(oh[o], 2, full, 5);
          if (sc > h) { lost = true; break; }
          if (sc === h) ties++;
        }
        if (!lost) share += 1 / ties;
        n++;
      }
      for (const c of mark) used[c] = 0;
    }
    return n ? share / n : 0.5;
  }

  /** Equity of `hero` against each hand k with w[k] > 0 (exact on the river, shared sampled runouts before). */
  function equityPerCombo(hero, board, w, runouts, rand) {
    const e = new Float32Array(NC), used = new Uint8Array(52);
    for (const c of hero.concat(board)) used[c] = 1;
    const need = 5 - board.length;
    if (need === 0) {
      const h = P.evaluate(hero, 2, board, 5);
      for (let k = 0; k < NC; k++) if (w[k] > 0) { const o = P.evaluate([CA[k], CB[k]], 2, board, 5); e[k] = h > o ? 1 : h === o ? 0.5 : 0; }
      return e;
    }
    const deck = [];
    for (let c = 0; c < 52; c++) if (!used[c]) deck.push(c);
    const R = [];
    if (need === 1) for (const c of deck) R.push([c]);
    else for (let t = 0; t < runouts; t++) {
      const a = deck[Math.floor(rand() * deck.length)];
      let b; do b = deck[Math.floor(rand() * deck.length)]; while (b === a);
      R.push([a, b]);
    }
    const full = board.slice(), hs = new Int32Array(R.length);
    R.forEach((r, i) => { for (let j = 0; j < need; j++) full[board.length + j] = r[j]; hs[i] = P.evaluate(hero, 2, full, 5); });
    const opp = [0, 0];
    for (let k = 0; k < NC; k++) {
      if (!(w[k] > 0)) continue;
      const a = CA[k], b = CB[k];
      let s = 0, n = 0;
      for (let i = 0; i < R.length; i++) {
        const r = R[i];
        if (r[0] === a || r[0] === b || (need === 2 && (r[1] === a || r[1] === b))) continue;
        for (let j = 0; j < need; j++) full[board.length + j] = r[j];
        opp[0] = a; opp[1] = b;
        const o = P.evaluate(opp, 2, full, 5);
        s += hs[i] > o ? 1 : hs[i] === o ? 0.5 : 0; n++;
      }
      e[k] = n ? s / n : 0.5;
    }
    return e;
  }

  /**
   * Heads-up after the flop: the expected chips of each move, against the opponent's range and how
   * players of each strength answer a bet (LIKE). Returns [{ a, ev, why }].
   */
  function evMoves(v, L, me, opp, w, S, eqk, st, ip, draw) {
    const P0 = L.pot, bb = v.bb;
    const oAgg = prevAggOf(v, opp.i);
    const row = (k, face) => LIKE[2 * st + oAgg][face][S.draw[k] ? 1 : 0][bucketOf(S.hs[k])];
    const answerLevel = L.toCall > 0 ? 2 : 1; // my bet makes them face a bet; my raise, a raise
    const rz = st === 2 ? 1 : ip ? 1 : HH.realizeOOP;
    const imp = draw ? (st === 0 ? HH.implied : HH.implied * 0.6) : 0;
    let W = 0;
    for (let k = 0; k < NC; k++) W += w[k];
    if (!(W > 0)) return null;
    const oppLeft = opp.stack, myLeft = L.stack;
    const moves = [];
    // how the opponent answers a bet that adds `x` to a pot of `pot` (bigger bets: more folds)
    const answer = (k, x, pot) => {
      const r = row(k, answerLevel);
      let f = r[0], c = r[2], q = r[4];
      const adj = Math.min(1.6, Math.max(0.6, 0.7 + 0.5 * x / Math.max(1, pot)));
      f = Math.min(0.97, f * adj);
      const t = f + c + q || 1;
      return [f / t, c / t, q / t];
    };
    // when they re-raise, assume all in: call or fold against all the hands that would (best of the two)
    const eff = Math.min(oppLeft + opp.bet, myLeft + L.bet);
    const vsReraise = (qs, x) => Math.max(-x * qs.w, qs.eq * (P0 - L.bet - opp.bet + 2 * eff) - (eff - L.bet) * qs.w);
    if (L.toCall === 0) {
      // check
      let ev = 0;
      if (ip || st === 2 && ip) {
        for (let k = 0; k < NC; k++) if (w[k] > 0) ev += w[k] * (eqk[k] + imp) * P0 * rz;
      } else {
        const B = Math.min(oppLeft, myLeft, Math.round(0.66 * P0));
        let pass = 0, callEV = 0;
        for (let k = 0; k < NC; k++) if (w[k] > 0) {
          const pb = row(k, 0)[3];
          pass += w[k] * (1 - pb) * (eqk[k] + imp) * P0 * rz;
          callEV += w[k] * pb * ((eqk[k] + imp) * (P0 + 2 * B) * rz - B);
        }
        ev = pass + Math.max(0, callEV);
      }
      moves.push({ a: act("check"), ev: ev / W, why: "Check" });
      // bets
      for (const frac of HH.betFracs) {
        let to = Math.round(frac * P0 / bb) * bb;
        to = Math.max(L.minTo, Math.min(L.maxTo, to));
        if (!L.canRaise) break;
        if (to > 0.6 * (L.bet + L.stack) && L.maxTo >= L.bet + L.stack) to = L.bet + L.stack;
        const x = to;
        const callX = Math.min(x, oppLeft);
        let e2 = 0;
        const qs = { w: 0, eq: 0 };
        for (let k = 0; k < NC; k++) if (w[k] > 0) {
          const [f, c, q] = answer(k, x, P0);
          const eq = eqk[k] + (callX < oppLeft ? imp : 0);
          const rzk = callX >= oppLeft || x >= myLeft ? 1 : rz;
          e2 += w[k] * (f * P0 + c * (eq * (P0 + x + callX) * rzk - x));
          qs.w += w[k] * q; qs.eq += w[k] * q * eqk[k];
        }
        if (callX < oppLeft && x < myLeft) e2 += vsReraise(qs, x); else e2 += qs.eq * (P0 + x + callX) - x * qs.w;
        moves.push({ a: act("raise", to), ev: e2 / W, why: "bet", to });
        if (to === L.bet + L.stack) break;
      }
    } else {
      const c0 = L.callAmount, allIn = c0 >= myLeft;
      let ev = 0;
      for (let k = 0; k < NC; k++) if (w[k] > 0) ev += w[k] * ((eqk[k] + (allIn ? 0 : imp)) * (P0 + c0) * (allIn ? 1 : rz) - c0);
      moves.push({ a: act("fold"), ev: 0, why: "fold" });
      moves.push({ a: act("call"), ev: ev / W, why: "call" });
      if (L.canRaise) {
        for (const frac of HH.raiseFracs) {
          let to = v.currentBet + Math.round(frac * (P0 + L.toCall));
          to = Math.max(L.minTo, Math.min(L.maxTo, Math.round(to / bb) * bb));
          if (to > 0.5 * (L.bet + L.stack) && L.maxTo >= L.bet + L.stack) to = L.bet + L.stack;
          const x = to - L.bet, theirAdd = Math.min(to - opp.bet, oppLeft);
          let e2 = 0;
          const qs = { w: 0, eq: 0 };
          const done = theirAdd >= oppLeft || x >= myLeft;
          for (let k = 0; k < NC; k++) if (w[k] > 0) {
            const [f, c, q] = answer(k, to - v.currentBet, P0 + L.toCall);
            e2 += w[k] * (f * P0 + c * (eqk[k] * (P0 + x + theirAdd) * (done ? 1 : rz) - x));
            qs.w += w[k] * q; qs.eq += w[k] * q * eqk[k];
          }
          e2 += done ? qs.eq * (P0 + x + theirAdd) - x * qs.w : vsReraise(qs, x);
          moves.push({ a: act("raise", to), ev: e2 / W, why: "raise", to });
          if (to === L.bet + L.stack) break;
        }
      }
    }
    return moves;
  }

  /** Does `me` act after every other live player after the flop? */
  function inPosition(v, me) {
    const n = v.seats.length, rel = (i) => (i - v.button - 1 + n) % n;
    return v.seats.every((q) => q.i === me || q.folded || !q.hole.length || rel(q.i) < rel(me));
  }

  const HH = {
    // tunable numbers (arena-tuned, see docs/ai-strength.md)
    shortHU: 12, shortRing: 10, shoveWidth: 2.5, reshoveBB: 25,
    valueHU: [0.62, 0.64, 0.6], // flop, turn, river: bet for value at this equity (heads-up)
    raiseHU: [0.8, 0.8, 0.84],
    cbet: 0.55, barrel: 0.3, riverBluff: 0.22, semiBluff: 0.55, semiRaise: 0.22, slowplay: 0.15,
    sizes: [0.55, 0.7, 0.75], raiseFrac: 0.8,
    realizeOOP: 0.9, threeBetBluff: 0.2, floor: 0.01,
    huOpen: 1, huSize: 2, ringOpen: 1, preRealize: 1.12, threeBetEq: 0.6, behindTax: 0,
    // useEV: heads-up moves by expected chips (measured no better than the thresholds; off)
    useEV: false, runouts: 24, tau: 0.03, implied: 0.04,
    betFracs: [0.33, 0.66, 1], raiseFracs: [0.8],
  };

  function hardHoldem(v, L, rand) {
    const me = v.toAct, p = v.seats[me], hole = p.hole, bb = v.bb;
    const opps = v.seats.filter((q) => q.i !== me && !q.folded && q.hole.length);
    const n = opps.length;
    const hu = dealtCount(v) === 2;
    const potOdds = L.toCall > 0 ? L.callAmount / (L.pot + L.callAmount) : 0;
    const callOr = () => (L.toCall === 0 ? act("check") : act("call"));
    const foldOr = () => (L.toCall === 0 ? act("check") : act("fold"));
    const allInTo = L.bet + L.stack;
    const toAmt = (to) => {
      if (!L.canRaise) return null;
      to = Math.max(L.minTo, Math.min(L.maxTo, Math.round(to)));
      if (to !== allInTo && to !== L.maxTo) to = Math.max(L.minTo, Math.round(to / bb) * bb);
      if (to > 0.6 * allInTo && L.maxTo >= allInTo) to = allInTo; // most of the stack anyway: all in
      return to;
    };
    const raiseTo = (to) => { const t = toAmt(to); return t === null ? callOr() : act("raise", t); };
    const potRaise = (frac) => raiseTo(v.currentBet === 0 ? frac * L.pot : v.currentBet + frac * (L.pot + L.toCall));
    // effective stack: the most I can win or lose against one live opponent, in big blinds
    const effBB = Math.min(allInTo, Math.max(...opps.map((q) => q.bet + q.stack))) / bb;
    const cache = {};
    const ranges = opps.map((q) => comboRange(v, q.i, me, cache));
    const pre = v.street === "preflop";
    const trials = n === 1 ? 900 : 700;
    let eq, evm = null, eqR = 0, nAct = 0, nBehind = 0;
    if (pre) {
      // before the flop, only players who put money in by choice have shown a range; the rest
      // (still to act, or the blinds) are counted separately as "behind"
      const vol = opps.map((q) => v.log.some((e) => e.street === "preflop" && e.seat === q.i && (e.type === "call" || e.type === "raise")));
      const actR = ranges.filter((r, i) => vol[i]);
      nAct = actR.length; nBehind = n - nAct;
      const raisers = v.log.filter((e) => e.street === "preflop" && e.type === "raise" && e.seat !== me);
      const lastR = raisers.length ? opps.findIndex((q) => q.i === raisers[raisers.length - 1].seat) : -1;
      eqR = lastR >= 0 ? equityVsRanges(hole, [], [ranges[lastR]], trials, rand) : 0;
      eq = nAct === 0 ? PREFLOP[P.CLASS_INDEX[P.handClass(hole[0], hole[1])]][Math.min(8, Math.max(1, n)) - 1]
        : nAct === 1 && lastR >= 0 && vol[lastR] ? eqR : equityVsRanges(hole, [], actR, trials, rand);
    } else if (n === 1 && HH.useEV) {
      const w = ranges[0], eqk = equityPerCombo(hole, v.board, w, HH.runouts, rand);
      let s = 0, t = 0;
      for (let k = 0; k < NC; k++) if (w[k] > 0) { s += w[k] * eqk[k]; t += w[k]; }
      eq = t > 0 ? s / t : 0.5;
      evm = { w, eqk, S: boardStrength(v.board, cache) };
    } else eq = equityVsRanges(hole, v.board, ranges, trials, rand);
    const out = (a, why) => ({ action: a, eq, potOdds, why });
    const hc = P.CLASS_INDEX[P.handClass(hole[0], hole[1])];
    const pct = hu ? huPct()[hc] : PCT[hc];

    // ---------------------------------------------------------- preflop
    if (pre) {
      const raises = v.log.filter((e) => e.street === "preflop" && e.type === "raise").length;
      const limpers = opps.filter((q) => q.bet >= bb && q.i !== v.bbSeat).length;
      const behind = (() => { // players still to act after me this round who could call
        let k = 0;
        for (const q of opps) if (!q.allIn && q.bet < v.currentBet + 1 && !v.log.some((e) => e.street === "preflop" && e.seat === q.i && (e.type === "call" || e.type === "raise" || e.type === "check"))) k++;
        return Math.max(1, k);
      })();
      // short stacks: shove or fold (heads-up push/fold equilibrium, tightened for players behind)
      if (raises === 0 && effBB <= (hu ? HH.shortHU : HH.shortRing)) {
        const need = effBB * (1 + 0.45 * (behind - 1));
        if (RG.PUSH[hc] >= need) return out(raiseTo(allInTo), "Short stack: all in");
        if (L.toCall === 0) return out(act("check"), "Free look");
        return out(act("fold"), "Short stack: fold");
      }
      if (raises === 0) {
        if (L.toCall === 0) { // big blind, limped to me
          if (pct <= (hu ? 0.3 : 0.12)) return out(raiseTo(bb * (hu ? 3 : 3.5 + limpers)), "Raise the limpers");
          return out(act("check"), "Free look");
        }
        const top = (hu ? HH.huOpen : Math.min(0.95, openTop(v, me) * HH.ringOpen)) * (limpers ? 0.7 : 1);
        if (pct <= top) {
          const size = hu ? (effBB <= 25 ? 2 : HH.huSize) : (me === v.sbSeat ? 3 : 2.5) + limpers;
          return out(raiseTo(bb * size), limpers ? "Raise the limpers" : "Raise first in");
        }
        if (limpers && pct <= top * 1.6 && L.toCall <= bb) return out(act("call"), "Cheap with limpers in");
        return out(act("fold"), "Too weak for this seat");
      }
      // facing a raise: equity against their range, discounted out of position
      const allInCall = L.callAmount >= L.stack;
      const ip = inPosition(v, me) || (!hu && me !== v.sbSeat && me !== v.bbSeat && behind <= 1);
      const realize = (allInCall ? 1 : (ip ? 1 : HH.realizeOOP) * (nAct > 1 ? 0.95 : 1) * HH.preRealize) * (1 - HH.behindTax * nBehind);
      // shorter stacks over a single raise: is moving all in worth more than calling or folding?
      // (they call with the push-or-fold equilibrium calling hands that are in their range)
      if (raises === 1 && n === 1 && !allInCall && L.canRaise && L.maxTo >= allInTo && effBB <= HH.reshoveBB) {
        const o = opps[0], w = ranges[0], M = eqm();
        const eff = Math.min(allInTo, o.bet + o.stack), depth = eff / bb;
        const finalPot = L.pot - L.bet - o.bet + 2 * eff, add = eff - L.bet;
        let ev = 0, W = 0;
        for (let k = 0; k < NC; k++) if (w[k] > 0) {
          W += w[k];
          ev += w[k] * (RG.CALL[CC[k]] >= depth ? M[hc * 169 + CC[k]] * finalPot - add : L.pot);
        }
        ev = W > 0 ? ev / W : -Infinity;
        const callEV = eq * realize * (L.pot + L.callAmount) - L.callAmount;
        if (ev > Math.max(0, callEV)) return out(raiseTo(allInTo), "All in over their raise");
      }
      if ((eqR || eq) >= HH.threeBetEq + 0.03 * (raises - 1) + 0.02 * (nAct - 1) && L.canRaise) {
        const to = raises === 1 ? v.currentBet * (ip ? 3 : 4) : v.currentBet * 2.3;
        return out(raiseTo(to), raises === 1 ? "Re-raise: ahead of their range" : "Raise again: ahead of their range");
      }
      if (raises === 1 && n === 1 && L.canRaise && !allInCall && effBB > 30 && pct > (hu ? 0.25 : 0.12) && pct < (hu ? 0.5 : 0.3)
          && (P.suitOf(hole[0]) === P.suitOf(hole[1])) && rand() < HH.threeBetBluff)
        return out(raiseTo(v.currentBet * (ip ? 3 : 4)), "Re-raise bluff");
      if (eq * realize >= potOdds) return out(callOr(), "Price is right vs their range");
      return out(foldOr(), "Behind their range");
    }

    // ---------------------------------------------------------- after the flop
    const st = v.street === "flop" ? 0 : v.street === "turn" ? 1 : 2;
    const ip = inPosition(v, me);
    const draw = st < 2 && hasDraw(hole, v.board, "holdem");
    const fair = 1 / (n + 1);
    const scale = (th) => fair + ((th - 0.5) / 0.5) * (1 - fair); // heads-up threshold -> n opponents
    const prevStreet = st === 0 ? "preflop" : st === 1 ? "flop" : "turn";
    const prevAgg = (() => { let s = -1; for (const e of v.log) if (e.street === prevStreet && (e.type === "bet" || e.type === "raise")) s = e.seat; return s; })();
    const spr = p.stack / Math.max(1, L.pot);
    const size = HH.sizes[st];
    if (evm) {
      const moves = evMoves(v, L, me, opps[0], evm.w, evm.S, evm.eqk, st, ip, draw);
      if (moves && moves.length) {
        // best expected chips, with a little mixing between close moves so the play can't be read
        const best = Math.max(...moves.map((m) => m.ev)), tau = Math.max(1, HH.tau * L.pot);
        const ps = moves.map((m) => Math.exp((m.ev - best) / tau)), tot = ps.reduce((a, b) => a + b, 0);
        let x = rand() * tot, m = moves[moves.length - 1];
        for (let i = 0; i < moves.length; i++) { x -= ps[i]; if (x <= 0) { m = moves[i]; break; } }
        const why = m.why === "check" || m.why === "Check" ? "Check"
          : m.why === "fold" ? "Behind what they bet with"
          : m.why === "call" ? "Odds justify a call"
          : m.why === "bet" ? (eq >= 0.55 ? "Value bet" : draw ? "Semi-bluff with a draw" : st === 2 ? "River bluff" : "Bet to make them fold")
          : (eq >= 0.6 ? "Raise for value" : draw ? "Semi-bluff raise" : "Bluff raise");
        return out(m.a, why);
      }
    }
    if (L.toCall === 0) {
      if (eq >= scale(HH.valueHU[st])) {
        if (st === 0 && eq > 0.85 && n === 1 && !ip && rand() < HH.slowplay) return out(act("check"), "Check a big hand");
        return out(potRaise(eq > 0.9 && st === 2 ? 1 : size), "Value bet");
      }
      if (draw && rand() < (n === 1 ? HH.semiBluff : HH.semiBluff * 0.5)) return out(potRaise(size), "Semi-bluff with a draw");
      if (eq < 0.35 && n <= 2) {
        let f = 0;
        if (st === 0 && prevAgg === me) f = n === 1 ? HH.cbet : HH.cbet * 0.4;
        else if (st === 1 && prevAgg === me) f = n === 1 ? HH.barrel : 0;
        else if (st === 2 && n === 1 && eq < 0.25) f = HH.riverBluff * (prevAgg === me ? 1.2 : 0.7);
        else if (n === 1 && ip && prevAgg === -1) f = 0.3; // they checked to me
        if (rand() < f) return out(potRaise(size), st === 2 ? "River bluff" : prevAgg === me ? "Continuation bet" : "Bet when checked to");
      }
      return out(act("check"), "Check");
    }
    // facing a bet
    const allInCall = L.callAmount >= L.stack;
    if (eq >= scale(HH.raiseHU[st]) || (eq >= scale(0.62) && spr < 1.5 && !allInCall)) return out(potRaise(HH.raiseFrac), "Raise for value");
    if (draw && st === 0 && L.canRaise && spr > 2 && rand() < (n === 1 ? HH.semiRaise : HH.semiRaise * 0.4)) return out(potRaise(HH.raiseFrac), "Semi-bluff raise");
    const implied = draw && !allInCall ? (st === 0 ? 0.05 : 0.03) * Math.min(1, spr / 3) : 0;
    const realize = st === 2 || allInCall ? 1 : ip ? 1 : HH.realizeOOP;
    if (eq * realize + implied >= potOdds) return out(act("call"), "Odds justify a call");
    return out(act("fold"), "Behind what they bet with");
  }

  // ------------------------------------------------------------ HARD, fixed limit
  /** Limit poker rewards a different style: every bet is small next to the pot, so folding a hand
   *  that might be best costs more than calling, thin value bets pay, and heads-up you raise most hands.
   *  Returns [action, why]. */
  function hardLimit(v, L, p, me, opps, eq, potOdds, pct, rand, pos) {
    const n = opps.length;
    const bb = v.bb;
    const hu = v.seats.filter((q) => q.hole.length).length === 2;
    const fair = 1 / (n + 1);
    const callOr = () => (L.toCall === 0 ? act("check") : act("call"));
    const foldOr = () => (L.toCall === 0 ? act("check") : act("fold"));
    const raise = () => (L.canRaise ? act("raise", L.minTo) : callOr());
    if (v.street === "preflop") {
      const raisers = v.log.filter((e) => e.street === "preflop" && e.type === "raise").length;
      if (raisers === 0) {
        const limpers = opps.filter((q) => q.bet >= bb && q.i !== v.bbSeat).length;
        const openPct = hu ? (me === v.bbSeat ? 0.38 : 0.82) : 0.16 + 0.3 * pos + 0.05 * limpers;
        if (pct <= openPct) return [raise(), "Raise first in from this seat"];
        if (L.toCall === 0) return [act("check"), "Free look"];
        if (me === v.sbSeat && pct <= (hu ? 0.9 : 0.55)) return [act("call"), "Cheap from the small blind"];
        return [act("fold"), "Too weak for this seat"];
      }
      const reraise = hu ? (raisers === 1 ? 0.2 : 0.1) : raisers === 1 ? 0.07 : 0.035;
      if (pct <= reraise) return [raise(), "Re-raise: ahead of their range"];
      const defend = hu ? (raisers === 1 ? 0.72 : 0.4) : me === v.bbSeat && raisers === 1 ? 0.45 : raisers === 1 ? 0.24 : 0.12;
      if (pct <= defend || eq >= potOdds + 0.03) return [callOr(), "Price is right vs their range"];
      return [foldOr(), "Behind their range"];
    }
    const streetLeft = v.street === "flop" ? 2 : v.street === "turn" ? 1 : 0;
    const draw = streetLeft > 0 && hasDraw(p.hole, v.board, gameOf(v));
    const preRaiser = (() => { const r = v.log.filter((e) => e.street === "preflop" && e.type === "raise"); return r.length ? r[r.length - 1].seat : -1; })();
    if (L.toCall === 0) {
      if (eq >= (n === 1 ? 0.52 : Math.max(0.5, fair + 0.22))) return [raise(), "Value bet"];
      if (draw && rand() < 0.6) return [raise(), "Semi-bluff with a draw"];
      if (preRaiser === me && v.street === "flop" && n <= 2 && rand() < (n === 1 ? 0.7 : 0.45)) return [raise(), "Continuation bet"];
      return [act("check"), "Check"];
    }
    // facing a bet: limit pots lay a big price, so call down lighter (implied odds for draws on the flop)
    const implied = draw ? (streetLeft === 2 ? 0.05 : 0.02) : 0;
    if (eq >= (n === 1 ? 0.64 : 0.72)) return [raise(), "Raise for value"];
    if (draw && streetLeft === 2 && n === 1 && rand() < 0.3 && L.canRaise) return [raise(), "Semi-bluff raise"];
    if (eq + implied >= potOdds - (n === 1 ? 0.04 : 0.01)) return [act("call"), "Odds justify a call"];
    return [act("fold"), "Behind what they bet with"];
  }

  // ------------------------------------------------------------ hint (for the human)
  /** The hard bot's choice for the human's seat, in plain words. */
  function hint(v, rand) {
    const r = decide(v, "hard", rand || P.rng32(v.hand * 7 + v.log.length));
    const L = E.legal(v);
    const a = r.action;
    let label = a.type === "raise" ? (v.currentBet === 0 ? "Bet " + a.to : "Raise to " + a.to)
      : a.type === "call" ? "Call " + L.callAmount : a.type === "check" ? "Check" : "Fold";
    if (a.type === "raise" && a.to === L.bet + L.stack) label = "All in";
    return { label, action: a, eq: r.eq, potOdds: r.potOdds, why: r.why };
  }

  const api = { decide, hint, rangeEquity, readRanges, pctOf, pctHand, LEVELS, PCT, HH, _hasDraw: (h, b) => hasDraw(h, b, "holdem"), _setLike: (t) => { LIKE = t.LIKE || t; if (t.PRE) PRE = t.PRE; },
    _bucketOf: (hs) => bucketOf(hs), _prevAgg: prevAggOf, _faceLevel: (t, b) => faceLevel(t, b),
    _preCtx: (v, seat) => { const L = E.legal(v); return ctxAt(v, seat, v.log.filter((e) => e.street === "preflop" && e.type === "raise").length, L ? L.toCall : 0); },
    _prePct: (v, hole) => { const c = P.CLASS_INDEX[P.handClass(hole[0], hole[1])]; return dealtCount(v) === 2 ? huPct()[c] : PCT[c]; } };
  if (isNode) module.exports = api;
  else root.Bots = api;
})(typeof self !== "undefined" ? self : this);

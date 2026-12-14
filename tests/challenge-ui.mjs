// Challenge games + game log, headless: node tests/challenge-ui.mjs <url> [shotDir]
import { check } from '../../_profile/tools/challenge-check.mjs';
const mine = (p) => p.waitForFunction(() => { const s = PlayTab.state(); return s && (s.street === 'done' || s.over || (s.toAct === 0 && document.querySelector('[data-act=call]:not([disabled])'))); }, null, { timeout: 15000 });
await check({
  game: 'holdem', url: process.argv[2], out: process.argv[3],
  init: () => { try { if (!localStorage.getItem('holdem:v1')) localStorage.setItem('holdem:v1', JSON.stringify({ setup: { opponents: 1, level: 'easy', format: 'tourney', stack: 50, betting: 'nl', ante: 'none' }, settings: { speed: 'fast' } })); } catch (e) {} },
  ready: async (p) => { await p.waitForTimeout(700); const no = p.getByText('No thanks', { exact: true }); if (await no.isVisible().catch(() => false)) await no.click(); },
  setup: (p) => p.click('[data-lvl="easy"]'),
  start: (p) => p.click('[data-start]'),
  off: (p) => p.evaluate(() => !document.querySelector('#hud [data-hint], #hud [data-undo], #hud .eqbar, #sideOdds .bignum')),
  move: async (p) => { await mine(p); await p.waitForTimeout(500); await p.locator('[data-act=call]:not([disabled]), [data-next]').first().click(); await mine(p); await p.waitForTimeout(400); }, resume: () => {},
  leave: async (p) => { await p.locator('[data-menu]').first().click(); await p.waitForTimeout(250); await p.click('[data-m="new"]'); },
  lost: () => { const s = JSON.parse(localStorage['holdem:v1']); s.game = null; localStorage['holdem:v1'] = JSON.stringify(s); },
  finish: async (p) => { for (let i = 0; i < 900; i++) { if (await p.evaluate(() => { const s = PlayTab.state(); if (!s || s.over || s.seats[0].out) return 1; const nx = document.querySelector('[data-next]'); if (nx) { nx.click(); return 0; } if (s.toAct === 0) { const r = document.querySelector('#actions input[type=range]'); if (r) { r.value = r.max; r.dispatchEvent(new Event('input', { bubbles: true })); } (document.querySelector('[data-act=raise]:not([disabled])') || document.querySelector('[data-act=call]:not([disabled])') || document.body).click(); } return 0; })) return; await p.waitForTimeout(200); } },
  finishMs: 4000, need: ['n', 'k', 'l', 'v', 'o'], x: ['place', 'hw', 'vp', 'pf'],
});
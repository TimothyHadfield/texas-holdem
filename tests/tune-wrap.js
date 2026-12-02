// tune-wrap.js — js/bots.js with Hard's tunable numbers overridden from the HH environment variable
// (JSON), for tuning in the arena:  HH='{"cbet":0.7}' node tests/arena.js hu --a tests/tune-wrap.js:hard
// CAL=<file> also swaps in other reading tables (a js/reads.js-shaped file from tools/calibrate.js, OUT=...).
const B = require("../js/bots.js");
if (process.env.HH) Object.assign(B.HH, JSON.parse(process.env.HH));
if (process.env.CAL) B._setLike(require(require("path").resolve(process.env.CAL)));
module.exports = B;

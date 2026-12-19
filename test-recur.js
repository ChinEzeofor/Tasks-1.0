// Unit tests for the recurrence rule parser (run: npm test)
const { parseRecurRule } = require('./db');
const dbMod = require('./db');

// advanceDue isn't exported; exercise it through a scratch in-memory check by
// re-requiring the source is overkill — instead test via TaskDb against a temp DB.
// Simpler: test parseRecurRule here, and advanceDue via the exported module path
// by monkey-patching: we re-evaluate db.js? No — advanceDue is internal.
// So: test parse rules, then test advance behavior through the live API later.
let pass = 0, fail = 0;
function eq(actual, expected, label) {
  const ok = actual === expected;
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
}

// --- parsing / normalization ---
eq(parseRecurRule('daily'), 'daily', 'plain daily');
eq(parseRecurRule('weekly'), 'weekly', 'plain weekly');
eq(parseRecurRule('monthly'), 'monthly', 'plain monthly');
eq(parseRecurRule('yearly'), 'yearly', 'plain yearly');
eq(parseRecurRule('daily:3'), 'daily:3', 'every 3 days');
eq(parseRecurRule('daily:1'), 'daily', 'interval 1 normalized away');
eq(parseRecurRule('yearly:2'), 'yearly:2', 'every 2 years');
eq(parseRecurRule('weekly@MO,WE,FR'), 'weekly@MO,WE,FR', 'weekdays');
eq(parseRecurRule('weekly@fr,mo'), 'weekly@MO,FR', 'weekday normalize order+case');
eq(parseRecurRule('weekly:2@MO,WE'), 'weekly:2@MO,WE', 'every 2 weeks Mon/Wed');
eq(parseRecurRule('monthly@15'), 'monthly@15', 'monthly on 15th');
eq(parseRecurRule('monthly:2@15'), 'monthly:2@15', 'every 2 months on 15th');
eq(parseRecurRule('monthly@31'), 'monthly@31', 'monthly on 31st');
// invalid
eq(parseRecurRule(''), null, 'empty');
eq(parseRecurRule(null), null, 'null');
eq(parseRecurRule('hourly'), null, 'bad freq');
eq(parseRecurRule('daily:0'), null, 'interval 0');
eq(parseRecurRule('daily:-2'), null, 'negative interval');
eq(parseRecurRule('daily:1.5'), null, 'fractional interval');
eq(parseRecurRule('daily@MO'), null, 'weekday spec on daily');
eq(parseRecurRule('yearly@15'), null, 'monthday spec on yearly');
eq(parseRecurRule('weekly:MO,XU'), null, 'bad weekday');
eq(parseRecurRule('monthly@0'), null, 'monthday 0');
eq(parseRecurRule('monthly@32'), null, 'monthday 32');
eq(parseRecurRule('weekly'), 'weekly', 'plain');
eq(parseRecurRule('daily:3@MO'), null, 'two specs');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

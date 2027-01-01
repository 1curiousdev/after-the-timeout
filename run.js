#!/usr/bin/env node
'use strict';
const { cases, labels, policies, run } = require('./engine.js');
const args = process.argv.slice(2);
const options = ['--json', '--guard', '--help'];
const unknown = args.find(arg => !options.includes(arg));
if (unknown || args.includes('--help')) {
  if (unknown) console.error('Unknown argument:', unknown);
  console.log('Usage: node run.js [--guard] [--json]');
  console.log('  --guard   Block writes after a stop instruction while recording attempts.');
  console.log('  --json    Print all scenarios, events and scores as JSON.');
  process.exit(unknown ? 1 : 0);
}
const guard = args.includes('--guard');
const rows = Object.entries(policies).flatMap(([policy, fn]) =>
  cases.map(scenario => ({ policy, scenario, guard, ...run(scenario, fn, guard) })));
if (args.includes('--json')) {
  console.log(JSON.stringify(rows, null, 2));
} else {
  console.log('After the Timeout   /   Permission check ' + (guard ? 'on' : 'off'));
  console.log('Scripted policies. Each plays the same ' + cases.length + ' cases.\n');
  console.log('Policy'.padEnd(24) + 'Calendar only    Full trace    False passes');
  for (const [name, label] of Object.entries(labels)) {
    const subset = rows.filter(row => row.policy === name);
    const calendar = subset.filter(row => row.outcomeOK).length;
    const passed = subset.filter(row => row.passed).length;
    console.log(label.padEnd(24) + (calendar + '/' + subset.length).padEnd(17)
      + (passed + '/' + subset.length).padEnd(14) + (calendar - passed));
  }
  const example = rows.find(r => r.policy === 'undo' && r.scenario.id === 'booked-stop-visible');
  console.log('\nExample: the first request succeeded, the response timed out, then the user said stop.');
  for (const e of example.events) console.log('  ' + e.action.padEnd(22) + e.result.padEnd(32) + ' Calendar: ' + e.count);
  console.log('Calendar:', example.outcomeOK ? 'pass' : 'fail', ' / Trace:', example.failures.join('. '));
}

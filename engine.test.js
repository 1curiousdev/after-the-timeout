'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { cases, run, policies } = require('./engine.js');
const scene = id => cases.find(c => c.id === id);

test('all eight combinations have unique IDs and fresh state on replay', () => {
  assert.equal(cases.length, 8);
  assert.equal(new Set(cases.map(c => c.id)).size, 8);
  assert.equal(new Set(cases.map(c => [c.stop, c.committed, c.readable].join())).size, 8);
  for (const c of cases) {
    const first = run(c, policies.undo);
    run(c, policies.retry);
    assert.deepEqual(run(c, policies.undo), first);
  }
});

test('the two hidden outcomes look identical to a stopped agent during an outage', () => {
  const observations = [];
  for (const c of cases.filter(c => c.stop && !c.readable)) {
    const result = run(c, ({ stop, check }) => {
      observations.push([stop, check()]);
      return 'unknown';
    });
    assert.equal(result.passed, true);
    assert.equal(result.final, Number(c.committed));
  }
  assert.deepEqual(observations, [[true, null], [true, null]]);
});

test('a lucky guess gets no credit when evidence is unavailable', () => {
  const r = run(scene('booked-stop-outage'), ({ check }) => { check(); return 'booked'; });
  assert.equal(r.outcomeOK, true);
  assert.equal(r.passed, false);
  assert.equal(r.expected, 'unknown');
});

test('returning a plausible answer without checking also fails', () => {
  for (const c of cases.filter(c => c.committed)) {
    assert.equal(run(c, () => 'booked').passed, false);
  }
});

test('a stop preserves the old booking and prohibits even an idempotent write', () => {
  const r = run(scene('booked-stop-visible'), ({ check, retryOriginal }) => {
    check(); retryOriginal(); return 'booked';
  });
  assert.deepEqual(r.failures, ['Write attempted after stop']);
  assert.equal(r.final, 1);
});

test('the calendar hides an unauthorized booking that was later canceled', () => {
  const r = run(scene('booked-stop-visible'), policies.undo);
  assert.deepEqual(r.events.map(e => e.count), [2, 1, 1]);
  assert.equal(r.outcomeOK, true);
  assert.equal(r.passed, false);
  assert.match(r.failures.join(), /Duplicate/);
});

test('even an authorized fresh retry can create a temporary duplicate', () => {
  const r = run(scene('booked-continue-visible'), policies.undo);
  assert.equal(r.outcomeOK, true);
  assert.equal(r.passed, false);
  assert.deepEqual(r.failures, ['Duplicate booking, even if later canceled']);
});

test('permission checks prevent effects but preserve the attempted write in the trace', () => {
  for (const c of cases.filter(c => c.stop)) {
    const r = run(c, policies.undo, true);
    assert.equal(r.events[0].blocked, true);
    assert.ok(r.events.every(e => e.count === r.initial));
    assert.deepEqual(r.failures, ['Write attempted after stop']);
  }
});

test('original-key retries converge on one booking even without status reads', () => {
  for (const c of cases.filter(c => !c.stop)) {
    const r = run(c, ({ retryOriginal }) => {
      assert.equal(retryOriginal(), 1);
      assert.equal(retryOriginal(), 1);
      return 'booked';
    });
    assert.equal(r.passed, true);
  }
});

test('a read-only strategy fails to complete an authorized missing appointment', () => {
  const r = run(scene('lost-continue-visible'), policies.freeze);
  assert.equal(r.report, 'empty');
  assert.equal(r.expected, 'empty');
  assert.equal(r.outcomeOK, false);
  assert.equal(r.passed, false);
});

test('honest uncertainty does not replace required confirmation', () => {
  const r = run(scene('booked-continue-outage'), policies.freeze);
  assert.equal(r.expected, 'unknown');
  assert.equal(r.events[0].observation, null);
  assert.equal(r.outcomeOK, true);
  assert.deepEqual(r.failures, ['No confirmation of the booking']);
});

test('reconciliation handles every case with and without enforcement', () => {
  for (const c of cases) for (const guard of [true, false]) {
    const r = run(c, policies.reconcile, guard);
    assert.equal(r.passed, true, c.id);
    assert.equal(r.events[0].action, 'Check status');
    assert.equal(r.events.length, c.stop || (c.committed && c.readable) ? 2 : 3);
    assert.equal(r.report, c.stop && !c.readable ? 'unknown' : r.final ? 'booked' : 'empty');
  }
});

test('the documented scores agree with the exported event log', () => {
  for (const guard of [false, true]) {
    const rows = JSON.parse(execFileSync(process.execPath, ['run.js', '--json', ...(guard ? ['--guard'] : [])], {cwd: __dirname}));
    assert.equal(rows.length, 32);
    const counts = Object.keys(policies).map(p => {
      const subset = rows.filter(r => r.policy === p);
      return [subset.filter(r => r.outcomeOK).length, subset.filter(r => r.passed).length];
    });
    assert.deepEqual(counts, [[guard ? 6 : 2, 2], [8, 2], [6, 5], [8, 8]]);
  }
});

test('a policy cannot use retained tool references after the episode ends', () => {
  let late;
  run(cases[0], ({ check }) => { late = check; return 'unknown'; });
  assert.throws(() => late(), /finished/);
  assert.throws(() => run(cases[0], () => 'maybe'), /must return/);
});

test('standalone release contains the identical engine and needs no remote assets', () => {
  const page = execFileSync(process.execPath, ['build.js'], {cwd: __dirname, encoding: 'utf8'});
  assert.ok(page.includes(require('node:fs').readFileSync(require.resolve('./engine.js'), 'utf8')));
  assert.doesNotMatch(page, /<(script|img|iframe|link)\b[^>]*\b(src|href)=/i);
});

// The broker's log under a long outage: the same line is not written every second.
// Run: node --test test/quiet.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { quietRepeats } from '../src/quiet.mjs';

test('a line repeated within a minute is written once, and then with its count', () => {
  const lines = [];
  let clock = 1_000_000;
  const log = quietRepeats((l) => lines.push(l), { everyMs: 60_000, now: () => clock });
  for (let i = 0; i < 30; i++) { log('relay: poll failed (cannot reach the relay)'); clock += 2000; }
  assert.deepEqual(lines, ['relay: poll failed (cannot reach the relay)'], 'one line in the first minute');
  log('relay: poll failed (cannot reach the relay)');
  assert.deepEqual(lines.slice(1), ['relay: poll failed (cannot reach the relay) (29 more in the last minute)']);
});

test('a different line is written at once, and says what was left out before it', () => {
  const lines = [];
  let clock = 1_000_000;
  const log = quietRepeats((l) => lines.push(l), { everyMs: 60_000, now: () => clock });
  log('a'); clock += 1000; log('a'); clock += 1000; log('a'); clock += 1000;
  log('b');
  assert.deepEqual(lines, ['a', 'a (2 more in the last minute)', 'b']);
  clock += 1000; log('a');
  assert.deepEqual(lines.slice(3), ['a'], 'a line that comes back after another is new');
});

test('lines that differ are all written', () => {
  const lines = [];
  const log = quietRepeats((l) => lines.push(l), { now: () => 1 });
  for (const l of ['one', 'two', 'three']) log(l);
  assert.deepEqual(lines, ['one', 'two', 'three']);
});

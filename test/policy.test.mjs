// Classes and the push decision; digest times. Run: node --test test/policy.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_POLICY, loadPolicy, classify, decide, digestDue } from '../src/policy.mjs';

const P = DEFAULT_POLICY;
const NOW = new Date(2026, 11, 17, 15, 0).getTime();
const item = (kind, extra = {}) => ({ kind, created: NOW - 10_000, source: {}, ...extra });
const ctx = (extra = {}) => ({ nowMs: NOW, idleSec: 600, pushesLastHour: 0, muteUntilMs: 0, ...extra });

test('the defaults', () => {
  assert.deepEqual(DEFAULT_POLICY, {
    digestTimes: ['13:00', '19:00'], ratePerHour: 12, deskGraceSec: 20, deskIdleSec: 60, deskDelaySec: 120, minWorkSec: 120,
    classes: { dialog: 'normal', bead: 'normal', run: 'normal', turnQuestion: 'normal', turnDone: 'low', beadFinished: 'low' },
  });
});

test('classes', () => {
  assert.equal(classify(item('dialog')), 'normal');
  assert.equal(classify(item('bead')), 'normal');
  assert.equal(classify(item('run')), 'normal');
  assert.equal(classify(item('turn', { source: { question: true } })), 'normal');
  assert.equal(classify(item('turn', { source: { question: false } })), 'low');
  assert.equal(classify(item('note', { cls: 'urgent' })), 'urgent');
  assert.equal(classify(item('note', { cls: 'low' })), 'low');
});

test('muted is silent, whatever the class', () => {
  for (const it of [item('dialog'), item('note', { cls: 'urgent' }), item('turn')]) {
    assert.equal(decide(it, ctx({ muteUntilMs: NOW + 1 }), P), 'silent');
    assert.equal(decide(it, ctx({ muteUntilMs: Infinity }), P), 'silent', 'hold');
  }
  assert.equal(decide(item('dialog'), ctx({ muteUntilMs: NOW - 1 }), P), 'push', 'a mute that ended');
});

test('low goes to the digest', () => {
  assert.equal(decide(item('turn', { source: { question: false } }), ctx(), P), 'digest');
});

test('normal waits while the owner is at the desk', () => {
  assert.equal(decide(item('dialog', { created: NOW - 60_000 }), ctx({ idleSec: 30 }), P), 'wait');
});

test('normal goes once the desk delay has passed', () => {
  assert.equal(decide(item('dialog', { created: NOW - 121_000 }), ctx({ idleSec: 30 }), P), 'push');
});

test('normal goes at once when the owner is away', () => {
  assert.equal(decide(item('dialog', { created: NOW }), ctx({ idleSec: 600 }), P), 'push');
  assert.equal(decide(item('dialog', { created: NOW }), ctx({ idleSec: Infinity }), P), 'push');
});

test('the 13th push in an hour collapses', () => {
  assert.equal(decide(item('dialog'), ctx({ pushesLastHour: 11 }), P), 'push');
  assert.equal(decide(item('dialog'), ctx({ pushesLastHour: 12 }), P), 'collapse');
});

test('urgent skips the desk wait but not the rate limit', () => {
  const u = item('note', { cls: 'urgent', created: NOW });
  assert.equal(decide(u, ctx({ idleSec: 1, pushesLastHour: 0 }), P), 'push');
  assert.equal(decide(u, ctx({ idleSec: 1, pushesLastHour: 12 }), P), 'collapse', 'a looping script cannot flood the phone');
});

test('the classes come from the policy file', () => {
  const p = { ...P, classes: { ...P.classes, run: 'low', turnDone: 'normal' } };
  assert.equal(classify(item('run'), p), 'low');
  assert.equal(classify(item('turn', { source: { question: false } }), p), 'normal');
  assert.equal(classify(item('bead', { source: { finished: true } }), P), 'low');
});

test('digestDue', () => {
  const at = (d, h, m) => new Date(2026, 11, d, h, m).getTime();
  assert.equal(digestDue(at(17, 12, 59), at(17, 8, 0), P.digestTimes), false);
  assert.equal(digestDue(at(17, 13, 0), at(17, 8, 0), P.digestTimes), true);
  // The Mac slept through 13:00 and 19:00: one digest when it wakes, then none until the next time.
  assert.equal(digestDue(at(17, 20, 30), at(16, 12, 0), P.digestTimes), true);
  assert.equal(digestDue(at(17, 20, 31), at(17, 20, 30), P.digestTimes), false);
  assert.equal(digestDue(at(18, 12, 0), at(17, 20, 30), P.digestTimes), false);
  assert.equal(digestDue(at(18, 13, 0), at(17, 20, 30), P.digestTimes), true);
  assert.equal(digestDue(at(17, 13, 0), at(17, 8, 0), []), false);
});

test('loadPolicy fills missing keys and makes the file private', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-policy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'policy.json');
  assert.deepEqual(loadPolicy(file), DEFAULT_POLICY);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.writeFileSync(file, JSON.stringify({ ratePerHour: 4, digestTimes: ['09:30'] }), { mode: 0o644 });
  const p = loadPolicy(file);
  assert.equal(p.ratePerHour, 4);
  assert.deepEqual(p.digestTimes, ['09:30']);
  assert.equal(p.deskGraceSec, 20);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.writeFileSync(file, JSON.stringify({ ratePerHour: 'lots', digestTimes: ['25:99'] }));
  const bad = loadPolicy(file);
  assert.equal(bad.ratePerHour, 12);
  assert.deepEqual(bad.digestTimes, ['13:00', '19:00']);
});

test('loadPolicy reports unknown keys and bad values', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-policy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'policy.json');
  fs.writeFileSync(file, JSON.stringify({ ratePerHuor: 4, deskIdleSec: -1, classes: { run: 'loud', dialog: 'urgent' } }));
  const warnings = [];
  const p = loadPolicy(file, { warn: (m) => warnings.push(m) });
  assert.equal(p.classes.dialog, 'urgent');
  assert.equal(p.classes.run, 'normal');
  assert.equal(warnings.length, 3, warnings.join(' | '));
  assert.ok(warnings.some((w) => /ratePerHuor/.test(w)));
  assert.ok(warnings.some((w) => /deskIdleSec/.test(w)));
  assert.ok(warnings.some((w) => /classes\.run/.test(w)));
});

test('an uncapped hand-back stays on the page: no push, no digest, even after a mute (D13)', () => {
  const quiet = item('bead', { source: { type: 'launchbox', handBack: 'handed-back', capped: false } });
  assert.equal(decide(quiet, ctx(), P), 'page');
  assert.equal(decide(quiet, ctx({ muteUntilMs: NOW + 1 }), P), 'page');
  // Pushed as before: capped, stranded, a LaunchBox that does not say, a finished bead.
  assert.equal(decide(item('bead', { source: { handBack: 'handed-back', capped: true } }), ctx(), P), 'push');
  assert.equal(decide(item('bead', { source: { handBack: 'stranded', capped: false } }), ctx(), P), 'push');
  assert.equal(decide(item('bead', { source: { handBack: 'handed-back', capped: null } }), ctx(), P), 'push');
  assert.equal(decide(item('bead', { source: { finished: true } }), ctx(), P), 'digest');
});

// One broker per profile. Run: node --test test/lock.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acquireLock } from '../src/lock.mjs';

function dir(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-lock-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return path.join(d, 'broker.lock');
}

test('the first broker takes the lock; a second is refused while the first lives', (t) => {
  const file = dir(t);
  const lock = acquireLock(file);
  assert.equal(fs.readFileSync(file, 'utf8').trim(), String(process.pid));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.throws(() => acquireLock(file), /already running.*pid \d+/);
  lock.release();
  assert.equal(fs.existsSync(file), false);
  acquireLock(file).release();
});

test('a lock left by a broker that died is taken over', (t) => {
  const file = dir(t);
  fs.writeFileSync(file, '999999\n');
  const lock = acquireLock(file);
  assert.equal(fs.readFileSync(file, 'utf8').trim(), String(process.pid));
  lock.release();
});

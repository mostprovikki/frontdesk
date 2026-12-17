// Seconds since the owner last touched the Mac. Run: node --test test/presence.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { idleSeconds } from '../src/presence.mjs';

test('idleSeconds reads HIDIdleTime', async () => {
  const calls = [];
  const run = async (cmd, args) => { calls.push([cmd, ...args]); return { code: 0, stdout: '  | |   "HIDIdleTime" = 1234567890\n', stderr: '' }; };
  const s = await idleSeconds({ run });
  assert.ok(Math.abs(s - 1.23) < 0.01, String(s));
  assert.deepEqual(calls, [['ioreg', '-c', 'IOHIDSystem']]);
});

test('idleSeconds is Infinity when ioreg fails', async () => {
  assert.equal(await idleSeconds({ run: async () => ({ code: 127, stdout: '', stderr: '' }) }), Infinity);
  assert.equal(await idleSeconds({ run: async () => ({ code: 0, stdout: 'nothing here', stderr: '' }) }), Infinity);
  assert.equal(await idleSeconds({ run: async () => { throw new Error('boom'); } }), Infinity);
});

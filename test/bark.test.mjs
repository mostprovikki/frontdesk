// Bark sender. Run: node --test --test-reporter=spec test/
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { barkCiphertext, barkRequest } from '../src/bark.mjs';

test('encryption matches the example in Bark\'s own documentation', () => {
  // docs/en-us/encryption.md in the Bark repository: AES-128-CBC, these key, iv and payload.
  const out = barkCiphertext('{"body": "test", "sound": "birdsong"}', '1234567890123456', '1111111111111111');
  assert.equal(out, 'd3QhjQjP5majvNt5CjsvFWwqqj2gKl96RFj5OO+u6ynTt7lkyigDYNA3abnnCLpr');
});

test('encryption refuses a key or iv that is not 16 characters', () => {
  assert.throws(() => barkCiphertext('{}', 'short', '1111111111111111'), /16/);
  assert.throws(() => barkCiphertext('{}', '1234567890123456', 'short'), /16/);
});

test('a plain push is a JSON post to /push with the device key', () => {
  const req = barkRequest({ server: 'https://bark.example.org/', deviceKey: 'KEY123' }, { title: 'Agent', body: 'Needs you', level: 'timeSensitive' });
  assert.equal(req.url, 'https://bark.example.org/push');
  assert.equal(req.headers['content-type'], 'application/json; charset=utf-8');
  assert.deepEqual(JSON.parse(req.body), { device_key: 'KEY123', title: 'Agent', body: 'Needs you', level: 'timeSensitive' });
});

test('an encrypted push sends only ciphertext, to the device path', () => {
  const cfg = { server: 'https://bark.example.org', deviceKey: 'KEY123', encrypt: { key: '1234567890123456', iv: '1111111111111111' } };
  const req = barkRequest(cfg, { body: 'test', sound: 'birdsong' });
  assert.equal(req.url, 'https://bark.example.org/KEY123');
  assert.equal(req.headers['content-type'], 'application/x-www-form-urlencoded');
  const form = new URLSearchParams(req.body);
  assert.deepEqual([...form.keys()], ['ciphertext']);
  assert.ok(!req.body.includes('birdsong'), 'the payload must not travel in the clear');
});

test('a push without a device key is refused before any request', () => {
  assert.throws(() => barkRequest({ server: 'https://bark.example.org' }, { body: 'x' }), /device key/);
});

test('a push says nothing about its purpose', async () => {
  const { pushText } = await import('../src/bark.mjs');
  const t = pushText({ id: 'a1b2c3' });
  assert.deepEqual(t, { title: 'Test', body: 'Test a1b2c3', group: 'test' });
  assert.deepEqual(pushText(), { title: 'Test', body: 'Test', group: 'test' });
});

test('with encryption on a push stays vague', async () => {
  // Owner decision 2026-12-17: a push never carries content. Encryption hides the id and the link.
  const { pushText } = await import('../src/bark.mjs');
  const key = '1234567890123456', iv = '1111111111111111';
  const t = pushText({ title: 'Merge the login fix into main?', id: 'a1b2c3' }, true);
  assert.deepEqual(t, { title: 'Test', body: 'Test a1b2c3', group: 'test' });
  const req = barkRequest({ server: 'https://bark.example.org', deviceKey: 'K', encrypt: { key, iv } }, { ...t, url: 'https://fd.example.org/#item=a1b2c3' });
  const ct = new URLSearchParams(req.body).get('ciphertext');
  const d = crypto.createDecipheriv('aes-128-cbc', Buffer.from(key), Buffer.from(iv));
  const plain = JSON.parse(Buffer.concat([d.update(ct, 'base64'), d.final()]).toString('utf8'));
  assert.equal(plain.title, 'Test');
  assert.equal(plain.body, 'Test a1b2c3');
  assert.doesNotMatch(JSON.stringify(plain), /merge|login|agent|needs/i);
  assert.ok(!req.body.includes('a1b2c3'), 'the id travels only inside the ciphertext');
});

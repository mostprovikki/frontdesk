// Hide secrets and cut text. Run: node --test test/mask.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { maskSecrets, clip } from '../src/mask.mjs';

test('hides key and token shapes', () => {
  const sk = 'sk-' + 'aB3dE5fG7hJ9kL1mN2pQ';
  const ghp = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
  const akia = 'AKIA' + 'ABCDEFGHIJKLMNOP';
  for (const s of [sk, ghp, akia]) {
    assert.equal(maskSecrets(`key ${s} here`), 'key [hidden] here', s);
  }
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nAAAA\n-----END RSA PRIVATE KEY-----';
  assert.equal(maskSecrets(`before\n${pem}\nafter`), 'before\n[hidden]\nafter');
  assert.equal(maskSecrets('Authorization: Bearer abc.def.ghi'), 'Authorization: Bearer [hidden]');
});

test('hides the value after a secret word', () => {
  assert.equal(maskSecrets('password = hunter2'), 'password = [hidden]');
  for (const word of ['passwd', 'secret', 'token', 'api_key', 'api-key', 'PASSWORD', 'client_secret', 'access_token']) {
    assert.equal(maskSecrets(`${word}=abc123`), `${word}=[hidden]`, word);
    assert.equal(maskSecrets(`${word}: "abc 123"`), `${word}: "[hidden]"`, word);
  }
});

test('hides a long encoded run', () => {
  assert.equal(maskSecrets('x ' + 'Ab9+/=_-'.repeat(5) + ' y'), 'x [hidden] y');
});

test('leaves ordinary text and short hex alone', () => {
  const s = 'The tests pass. Three files changed: src/a.mjs, src/b.mjs and README.md. Shall I merge?';
  assert.equal(maskSecrets(s), s);
  const hex = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d';
  assert.equal(hex.length, 39);
  assert.equal(maskSecrets(`commit ${hex}`), `commit ${hex}`);
  assert.equal(maskSecrets('a token of thanks'), 'a token of thanks');
  assert.equal(maskSecrets(''), '');
});

test('clip keeps the end', () => {
  const out = clip('a'.repeat(2000) + 'END', 1500);
  assert.ok(out.startsWith('…'));
  assert.ok(out.endsWith('END'));
  assert.equal(out.length, 1500);
  assert.equal(clip('short'), 'short');
  assert.equal(clip(null), '');
});

test('leaves a file path alone, so a dialog shows what it acts on', () => {
  for (const p of ['rm -rf /Users/jane-doe/mydevelopment/frontdesk/relay/data', 'cat ~/mydevelopment/frontdesk/relay/data/abc-def-ghi_jkl']) {
    assert.equal(maskSecrets(p), p);
  }
  // A secret with slashes that is not a path is still hidden.
  assert.equal(maskSecrets('key wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY end'), 'key [hidden] end');
  assert.equal(maskSecrets('x /aB3+dE5fG7hJ9kL1mN2pQaB3dE5fG7hJ9kL1mN2pQ= y'), 'x [hidden] y');
});

test('a key inside a URL path is hidden; a long word slug is not', () => {
  const key = 'aB3dE5fG7hJ9kL1mN2pQaB3dE5fG7hJ9kL1mN2p';
  assert.ok(!maskSecrets(`curl https://api.example.org/v1/keys/${key}`).includes(key));
  assert.ok(!maskSecrets(`/v1/keys/${key}`).includes(key));
  const slug = 'docs/superpowers/specs/2026-12-17-stage-a-reach-the-owner-design.md';
  assert.equal(maskSecrets(`Create file ${slug}`), `Create file ${slug}`);
  assert.equal(maskSecrets('/Users/jane-doe/mydevelopment/StarStruck/src/watch-herdr'), '/Users/jane-doe/mydevelopment/StarStruck/src/watch-herdr');
  assert.ok(!maskSecrets('k3j4h5g6f7d8s9a0q1w2-e3r4t5y6u7i8o9p0a1s2').includes('k3j4'), 'a random lower-case token is still hidden');
});

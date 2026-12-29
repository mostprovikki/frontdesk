// frontdesk invite, against the real relay. Run: node --test test/invite.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRelay } from '../relay/relay.mjs';
import { createRelayClient } from '../src/relay-client.mjs';
import { inviteCommand } from '../src/invite.mjs';
import { readInvite } from '../src/setup.mjs';

const BROKER = 'broker-token-of-the-host';
async function scene(t, extra = {}) {
  const relay = createRelay({ phoneToken: 'phone-token-of-the-host', brokerToken: BROKER });
  await new Promise((r) => relay.server.listen(0, '127.0.0.1', r));
  t.after(() => relay.close());
  const url = `http://127.0.0.1:${relay.server.address().port}`;
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fd-invite-')), 'invites');
  t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));
  const client = (token) => createRelayClient({ url, token });
  const said = [];
  const run = async (args, more = {}) => {
    said.length = 0;
    return inviteCommand({ args, relay: client(BROKER), relayUrl: 'https://relay.example.org/', page: 'https://page.example.org', dir, say: (l) => said.push(l), ...extra, ...more });
  };
  return { run, client, dir, said, file: path.join(dir, 'jane.txt') };
}

test('an invite is a file for the host alone; setup reads it, and its token opens a box', async (t) => {
  const s = await scene(t);
  assert.equal((await s.run(['jane'])).ok, true);
  const v = readInvite(fs.readFileSync(s.file, 'utf8'));
  assert.equal(v.relay, 'https://relay.example.org'); assert.equal(v.page, 'https://page.example.org');
  assert.equal(fs.statSync(s.file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(s.dir).mode & 0o777, 0o700);
  assert.doesNotMatch(s.said.join('\n'), /fd1_/); assert.ok(!s.said.join('\n').includes(v.token));
  assert.ok(s.said.join('\n').includes(s.file));
  assert.match(await s.client(v.token).startPairing('commit'), /^\d{8}$/);
  // A guest is no host.
  s.said.length = 0;
  assert.equal((await s.run(['omar'], { relay: s.client(v.token) })).ok, false);
  assert.match(s.said.join('\n'), /Only the host/);
});

test('the same name needs --again, which ends the old invite', async (t) => {
  const s = await scene(t);
  await s.run(['jane']);
  const first = readInvite(fs.readFileSync(s.file, 'utf8')).token;
  assert.equal((await s.run(['jane'])).ok, false);
  assert.match(s.said.join('\n'), /there already.*--again/);
  assert.equal(readInvite(fs.readFileSync(s.file, 'utf8')).token, first, 'a refusal leaves the file');
  assert.equal((await s.run(['jane', '--again'])).ok, true);
  assert.notEqual(readInvite(fs.readFileSync(s.file, 'utf8')).token, first);
  await assert.rejects(s.client(first).poll(0, 0), (e) => e.status === 401);
});

test('the list names people and shows no token; --remove ends one', async (t) => {
  const s = await scene(t);
  await s.run([]); assert.match(s.said.join('\n'), /Nobody else/);
  await s.run(['jane']);
  const { token } = readInvite(fs.readFileSync(s.file, 'utf8'));
  await s.run([]); assert.match(s.said.join('\n'), /^jane\s+added .*no report yet$/); assert.ok(!s.said.join('\n').includes(token));
  assert.equal((await s.run(['--remove', 'jane'])).ok, true);
  assert.equal(fs.existsSync(s.file), false);
  await assert.rejects(s.client(token).poll(0, 0), (e) => e.status === 401);
  assert.equal((await s.run(['--remove', 'jane'])).ok, false);
});

test('a wrong command or an address no invite can carry makes no box', async (t) => {
  const s = await scene(t);
  for (const args of [['Jane'], ['../x'], ['jane', 'omar'], ['--remove'], ['jane', '--again', '--remove'], ['--all'], ['jane', '--x']]) {
    assert.equal((await s.run(args)).ok, false, args.join(' ')); assert.match(s.said[0], /^usage/);
  }
  assert.equal((await s.run(['jane'], { page: '' })).ok, false);
  assert.equal((await s.run(['jane'], { relayUrl: 'http://127.0.0.1:43000' })).ok, false);
  assert.deepEqual(await s.client(BROKER).people(), []);
});

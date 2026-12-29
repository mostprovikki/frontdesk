// The broker's side of the relay, against a real relay on port 0. Run: node --test test/relay-client.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRelay } from '../relay/relay.mjs';
import { createRelayClient } from '../src/relay-client.mjs';
import { seal } from '../relay/web/seal.js';

const PHONE = 'phone-token-for-tests';
const BROKER = 'broker-token-for-tests';
// The relay opens nothing, so any key makes an envelope it accepts.
const KEY = await globalThis.crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
const env = (n, value = { n }) => seal(KEY, { dir: 'to-laptop', pid: 'pid_test', n }, value);

async function start(t) {
  const relay = createRelay({ phoneToken: PHONE, brokerToken: BROKER });
  await new Promise((r) => relay.server.listen(0, '127.0.0.1', r));
  t.after(() => relay.close());
  const url = `http://127.0.0.1:${relay.server.address().port}`;
  const phone = (method, p, body) => fetch(url + p, {
    method, headers: { authorization: `Bearer ${PHONE}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).then((r) => r.json());
  return { url, phone };
}

test('putSnapshot gives the relay the envelope, and the page reads it', async (t) => {
  const r = await start(t);
  const client = createRelayClient({ url: r.url, token: BROKER });
  const sealed = await env(3);
  await client.putSnapshot(sealed);
  const state = await r.phone('GET', '/api/state');
  assert.deepEqual(state.sealed, sealed);
  assert.equal(typeof state.laptopSeenAt, 'number');
  await assert.rejects(client.putSnapshot({ items: [] }), (e) => e.status === 400, 'plain JSON is refused');
});

test('poll gives the queued answers and the counter', async (t) => {
  const r = await start(t);
  const client = createRelayClient({ url: r.url, token: BROKER });
  const sealed = await env(5);
  await r.phone('POST', '/api/answer', { sealed });
  const out = await client.poll(0, 0);
  assert.equal(out.events.length, 1);
  assert.deepEqual(out.events[0].sealed, sealed);
  assert.equal(out.seq, out.events[0].seq);
  const waited = Date.now();
  const empty = await client.poll(out.seq, 200);
  assert.deepEqual(empty.events, []);
  assert.ok(Date.now() - waited >= 150);
});

test('startPairing sends the commitment and gives eight digits', async (t) => {
  const r = await start(t);
  const client = createRelayClient({ url: r.url, token: BROKER });
  const code = await client.startPairing('commitment_1');
  assert.match(code, /^\d{8}$/);
  const got = await fetch(r.url + '/api/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
  assert.equal((await got.json()).commit, 'commitment_1');
});

test('a wrong token is an error with status 401', async (t) => {
  const r = await start(t);
  const client = createRelayClient({ url: r.url, token: 'wrong' });
  await assert.rejects(client.putSnapshot(await env(1)), (e) => e.status === 401);
});

test('a relay that cannot be reached is an error with status 0', async () => {
  const client = createRelayClient({ url: 'http://127.0.0.1:9', token: BROKER });
  await assert.rejects(client.poll(0, 0), (e) => e.status === 0);
});

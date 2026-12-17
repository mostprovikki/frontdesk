// The broker's side of the relay, against a real relay on port 0. Run: node --test test/relay-client.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRelay } from '../relay/relay.mjs';
import { createRelayClient } from '../src/relay-client.mjs';

const PHONE = 'phone-token-for-tests';
const BROKER = 'broker-token-for-tests';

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

test('putSnapshot reaches the page', async (t) => {
  const r = await start(t);
  const client = createRelayClient({ url: r.url, token: BROKER });
  await client.putSnapshot({ items: [{ id: 'x' }], herdr: 'ok' });
  const state = await r.phone('GET', '/api/state');
  assert.deepEqual(state.items, [{ id: 'x' }]);
  assert.equal(state.offline, false);
});

test('poll gives the queued answers and the counter', async (t) => {
  const r = await start(t);
  const client = createRelayClient({ url: r.url, token: BROKER });
  await r.phone('POST', '/api/answer', { action: 'policy.mute', minutes: 60 });
  const out = await client.poll(0, 0);
  assert.equal(out.events.length, 1);
  assert.equal(out.events[0].minutes, 60);
  assert.equal(out.seq, out.events[0].seq);
  const waited = Date.now();
  const empty = await client.poll(out.seq, 200);
  assert.deepEqual(empty.events, []);
  assert.ok(Date.now() - waited >= 150);
});

test('newPairingCode gives six digits', async (t) => {
  const r = await start(t);
  const client = createRelayClient({ url: r.url, token: BROKER });
  assert.match(await client.newPairingCode(), /^\d{6}$/);
});

test('a wrong token is an error with status 401', async (t) => {
  const r = await start(t);
  const client = createRelayClient({ url: r.url, token: 'wrong' });
  await assert.rejects(client.putSnapshot({}), (e) => e.status === 401);
});

test('a relay that cannot be reached is an error with status 0', async () => {
  const client = createRelayClient({ url: 'http://127.0.0.1:9', token: BROKER });
  await assert.rejects(client.poll(0, 0), (e) => e.status === 0);
});

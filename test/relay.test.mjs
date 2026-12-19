// Relay rules: a mailbox that holds the broker's snapshot for the page and queues the page's
// answers for the broker. It judges nothing. Run: node --test test/relay.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRelay } from '../relay/relay.mjs';

const PHONE = 'phone-token-for-tests';
const BROKER = 'broker-token-for-tests';

async function start(opts = {}) {
  const relay = createRelay({ phoneToken: PHONE, brokerToken: BROKER, ...opts });
  await new Promise((r) => relay.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${relay.server.address().port}`;
  const call = (method, p, { token, body, headers } = {}) => fetch(base + p, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  return { relay, base, call, stop: () => relay.close() };
}

function dataFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-relay-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'data', 'relay.json');
}

const SNAP = { laptopAt: 1, herdr: 'ok', launchbox: 'ok', agents: [], projects: [], items: [{ id: 'a1', kind: 'dialog', title: 'Do you want to create a.txt?', code: 'c'.repeat(32) }], recent: [], muteUntil: 0 };
const answer = (extra = {}) => ({ id: 'a1', action: 'dialog.allow', code: 'c'.repeat(32), ...extra });

test('phone routes need the phone token', async (t) => {
  const r = await start(); t.after(r.stop);
  assert.equal((await r.call('GET', '/api/state')).status, 401);
  assert.equal((await r.call('GET', '/api/state', { token: BROKER })).status, 401);
  assert.equal((await r.call('GET', '/api/state', { token: 'wrong' })).status, 401);
  assert.equal((await r.call('GET', '/api/state', { token: PHONE })).status, 200);
  assert.equal((await r.call('POST', '/api/answer', { token: BROKER, body: answer() })).status, 401);
});

test('broker routes need the broker token', async (t) => {
  const r = await start(); t.after(r.stop);
  assert.equal((await r.call('PUT', '/b/snapshot', { body: SNAP })).status, 401);
  assert.equal((await r.call('PUT', '/b/snapshot', { token: PHONE, body: SNAP })).status, 401);
  assert.equal((await r.call('GET', '/b/poll?since=0', { token: PHONE })).status, 401);
  assert.equal((await r.call('PUT', '/b/snapshot', { token: BROKER, body: SNAP })).status, 200);
});

test('the page reads the snapshot the broker put', async (t) => {
  let clock = 1_000_000;
  const r = await start({ now: () => clock }); t.after(r.stop);
  const empty = await (await r.call('GET', '/api/state', { token: PHONE })).json();
  assert.equal(empty.laptopSeenAt, null);
  assert.equal(empty.offline, true);
  assert.equal((await r.call('PUT', '/b/snapshot', { token: BROKER, body: SNAP })).status, 200);
  clock += 5000;
  const state = await (await r.call('GET', '/api/state', { token: PHONE })).json();
  assert.deepEqual(state.items, SNAP.items);
  assert.equal(state.herdr, 'ok');
  assert.equal(state.laptopSeenAt, 1_000_000);
  assert.equal(state.offline, false);
  assert.equal(state.now, 1_005_000);
});

test('a snapshot must be a JSON object', async (t) => {
  const r = await start(); t.after(r.stop);
  assert.equal((await r.call('PUT', '/b/snapshot', { token: BROKER, body: [1, 2] })).status, 400);
  assert.equal((await r.call('PUT', '/b/snapshot', { token: BROKER, body: 'null' })).status, 400);
});

test('an answer is queued and reaches the broker poll in order', async (t) => {
  const r = await start(); t.after(r.stop);
  const a = await r.call('POST', '/api/answer', { token: PHONE, body: answer() });
  assert.equal(a.status, 202);
  const qa = await a.json();
  assert.equal(qa.queued, true);
  const b = await (await r.call('POST', '/api/answer', { token: PHONE, body: { action: 'session.reply', agentId: 'w1:p1', agentSeq: 4, text: 'Use "the" $(old) name 🚀' } })).json();
  assert.ok(b.seq > qa.seq);
  await r.call('POST', '/api/answer', { token: PHONE, body: { action: 'policy.mute', minutes: 60 } });
  const { events, seq } = await (await r.call('GET', '/b/poll?since=0', { token: BROKER })).json();
  assert.deepEqual(events.map((e) => e.action), ['dialog.allow', 'session.reply', 'policy.mute']);
  assert.deepEqual(events.map((e) => e.type), ['answer', 'answer', 'answer']);
  assert.equal(events[0].id, 'a1');
  assert.equal(events[0].code, 'c'.repeat(32));
  assert.equal(events[1].text, 'Use "the" $(old) name 🚀');
  assert.equal(events[1].agentId, 'w1:p1');
  assert.equal(events[1].agentSeq, 4);
  assert.equal(events[0].agentSeq, null);
  assert.equal(events[2].minutes, 60);
  assert.equal(seq, events[2].seq);
  for (const e of events) assert.equal(typeof e.at, 'number');
  const later = await (await r.call('GET', `/b/poll?since=${seq}`, { token: BROKER })).json();
  assert.deepEqual(later.events, []);
});

test('an answer carries projectId and heldAt as strings or null', async (t) => {
  const r = await start(); t.after(r.stop);
  const H = '2026-12-19T09:10:00.000Z';
  await r.call('POST', '/api/answer', { token: PHONE, body: { action: 'project.unhold', projectId: 'p1', heldAt: H } });
  await r.call('POST', '/api/answer', { token: PHONE, body: { action: 'project.hold', projectId: 'p1', heldAt: null } });
  await r.call('POST', '/api/answer', { token: PHONE, body: { action: 'project.hold', projectId: 7, heldAt: 1766135400000 } });
  const { events } = await (await r.call('GET', '/b/poll?since=0', { token: BROKER })).json();
  assert.deepEqual(events.map((e) => [e.action, e.projectId, e.heldAt]), [
    ['project.unhold', 'p1', H], ['project.hold', 'p1', null], ['project.hold', null, null],
  ]);
});

test('the relay does not judge an answer', async (t) => {
  const r = await start(); t.after(r.stop);
  await r.call('PUT', '/b/snapshot', { token: BROKER, body: SNAP });
  assert.equal((await r.call('POST', '/api/answer', { token: PHONE, body: answer({ id: 'no-such-item' }) })).status, 202);
  assert.equal((await r.call('POST', '/api/answer', { token: PHONE, body: answer({ code: 'wrong' }) })).status, 202);
  assert.equal((await r.call('POST', '/api/answer', { token: PHONE, body: answer({ action: 'merge' }) })).status, 202);
  const { events } = await (await r.call('GET', '/b/poll?since=0', { token: BROKER })).json();
  assert.deepEqual(events.map((e) => [e.id, e.code, e.action]), [['no-such-item', 'c'.repeat(32), 'dialog.allow'], ['a1', 'wrong', 'dialog.allow'], ['a1', 'c'.repeat(32), 'merge']]);
});

test('a snapshot over 256 KB is 413; an answer over 16 KB is 413', async (t) => {
  const r = await start(); t.after(r.stop);
  const big = { ...SNAP, pad: 'x'.repeat(260 * 1024) };
  assert.equal((await r.call('PUT', '/b/snapshot', { token: BROKER, body: big })).status, 413);
  const fits = { ...SNAP, pad: 'x'.repeat(200 * 1024) };
  assert.equal((await r.call('PUT', '/b/snapshot', { token: BROKER, body: fits })).status, 200);
  assert.equal((await r.call('POST', '/api/answer', { token: PHONE, body: answer({ text: 'x'.repeat(17 * 1024) }) })).status, 413);
});

test('offline turns true 180 s after the last snapshot', async (t) => {
  let clock = 1_000_000;
  const r = await start({ now: () => clock }); t.after(r.stop);
  await r.call('PUT', '/b/snapshot', { token: BROKER, body: SNAP });
  clock += 180_000;
  assert.equal((await (await r.call('GET', '/api/state', { token: PHONE })).json()).offline, false);
  clock += 1;
  const s = await (await r.call('GET', '/api/state', { token: PHONE })).json();
  assert.equal(s.offline, true);
  assert.equal(s.laptopSeenAt, 1_000_000);
  assert.deepEqual(s.items, SNAP.items, 'the last snapshot is still shown');
});

test('a restart keeps the snapshot and the answers not yet delivered', async (t) => {
  const file = dataFile(t);
  const r1 = await start({ dataFile: file });
  await r1.call('PUT', '/b/snapshot', { token: BROKER, body: SNAP });
  await r1.call('POST', '/api/answer', { token: PHONE, body: answer({ id: 'first' }) });
  const first = await (await r1.call('GET', '/b/poll?since=0', { token: BROKER })).json();
  await r1.call('POST', '/api/answer', { token: PHONE, body: answer({ id: 'second' }) });
  // The broker's next poll says it has the first one.
  await r1.call('GET', `/b/poll?since=${first.seq}`, { token: BROKER });
  await r1.call('POST', '/api/answer', { token: PHONE, body: answer({ id: 'third' }) });
  await r1.stop();
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const r2 = await start({ dataFile: file }); t.after(r2.stop);
  const state = await (await r2.call('GET', '/api/state', { token: PHONE })).json();
  assert.deepEqual(state.items, SNAP.items);
  const { events } = await (await r2.call('GET', `/b/poll?since=${first.seq}`, { token: BROKER })).json();
  assert.deepEqual(events.map((e) => e.id).sort(), ['second', 'third']);
  const next = await (await r2.call('POST', '/api/answer', { token: PHONE, body: answer({ id: 'fourth' }) })).json();
  assert.ok(next.seq > Math.max(...events.map((e) => e.seq)), 'the counter goes on after a restart');
});

test('a broker that is ahead of the relay counter gets everything again', async (t) => {
  const r = await start(); t.after(r.stop);
  await r.call('POST', '/api/answer', { token: PHONE, body: answer() });
  const { events } = await (await r.call('GET', '/b/poll?since=999', { token: BROKER })).json();
  assert.equal(events.length, 1);
});

test('answers older than 7 days are dropped', async (t) => {
  let clock = 1_000_000;
  const r = await start({ now: () => clock }); t.after(r.stop);
  await r.call('POST', '/api/answer', { token: PHONE, body: answer({ id: 'old' }) });
  clock += 7 * 86_400_000 + 1;
  await r.call('POST', '/api/answer', { token: PHONE, body: answer({ id: 'new' }) });
  const { events } = await (await r.call('GET', '/b/poll?since=0', { token: BROKER })).json();
  assert.deepEqual(events.map((e) => e.id), ['new']);
});

test('the removed routes are 404', async (t) => {
  const r = await start(); t.after(r.stop);
  const gone = [
    ['PUT', '/b/state', BROKER], ['POST', '/b/items', BROKER], ['POST', '/b/talk/x/reply', BROKER],
    ['POST', '/b/items/x/cancel', BROKER], ['POST', '/b/items/x/resolve', BROKER],
    ['POST', '/api/items/x/answer', PHONE], ['POST', '/api/nudge', PHONE], ['POST', '/api/talk', PHONE],
  ];
  for (const [m, p, token] of gone) assert.equal((await r.call(m, p, { token, body: {} })).status, 404, `${m} ${p}`);
});

test('the broker poll waits for an answer, then returns it', async (t) => {
  const r = await start(); t.after(r.stop);
  const t0 = Date.now();
  const pending = r.call('GET', '/b/poll?since=0&wait=3000', { token: BROKER });
  await new Promise((s) => setTimeout(s, 120));
  await r.call('POST', '/api/answer', { token: PHONE, body: { action: 'session.reply', agentId: 'w1:p1', text: 'Keep the old API name.' } });
  const { events } = await (await pending).json();
  assert.ok(Date.now() - t0 < 2500, 'the poll must return when the answer arrives, not at its limit');
  assert.equal(events.length, 1);
  assert.equal(events[0].text, 'Keep the old API name.');
});

test('the broker poll returns nothing after its wait when no answer comes', async (t) => {
  const r = await start(); t.after(r.stop);
  const res = await (await r.call('GET', '/b/poll?since=0&wait=150', { token: BROKER })).json();
  assert.deepEqual(res.events, []);
});

test('pairing gives the phone token for the right code, once', async (t) => {
  const r = await start(); t.after(r.stop);
  const code = r.relay.newPairingCode();
  assert.match(code, /^\d{6}$/);
  const res = await r.call('POST', '/api/pair', { body: { code } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).token, PHONE);
  assert.equal((await r.call('POST', '/api/pair', { body: { code } })).status, 410, 'a used code must be dead');
});

test('the broker can ask for a pairing code', async (t) => {
  const r = await start(); t.after(r.stop);
  const res = await (await r.call('POST', '/b/pairing', { token: BROKER, body: {} })).json();
  assert.match(res.code, /^\d{6}$/);
  assert.equal((await r.call('POST', '/api/pair', { body: { code: res.code } })).status, 200);
});

test('five wrong pairing codes kill the code', async (t) => {
  const r = await start(); t.after(r.stop);
  const code = r.relay.newPairingCode();
  const wrong = code === '000000' ? '000001' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await r.call('POST', '/api/pair', { body: { code: wrong } })).status, 403);
  assert.equal((await r.call('POST', '/api/pair', { body: { code } })).status, 410);
});

test('a pairing code expires', async (t) => {
  let clock = 1_000_000;
  const r = await start({ now: () => clock, pairTtlMs: 60_000 }); t.after(r.stop);
  const code = r.relay.newPairingCode();
  clock += 60_001;
  assert.equal((await r.call('POST', '/api/pair', { body: { code } })).status, 410);
});

test('a write must be JSON', async (t) => {
  const r = await start(); t.after(r.stop);
  const form = await r.call('POST', '/api/answer', { token: PHONE, body: 'action=policy.resume', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(form.status, 415, 'a form post must be refused');
  const notJson = await r.call('POST', '/api/answer', { token: PHONE, body: '{oops' });
  assert.equal(notJson.status, 400);
  const notObject = await r.call('POST', '/api/answer', { token: PHONE, body: '[1]' });
  assert.equal(notObject.status, 400);
});

test('lanAddresses prefers Wi-Fi and Ethernet over VPN and bridge interfaces', async () => {
  const { lanAddresses } = await import('../relay/relay.mjs');
  const v4 = (address, internal = false) => ({ family: 'IPv4', address, internal });
  const ifaces = {
    lo0: [v4('127.0.0.1', true)], utun4: [v4('10.69.0.7')], bridge100: [v4('192.168.64.1')],
    en0: [v4('192.168.1.23'), { family: 'IPv6', address: 'fe80::1', internal: false }], en5: [v4('172.16.0.4')],
  };
  assert.deepEqual(lanAddresses(ifaces), ['192.168.1.23', '172.16.0.4']);
  assert.deepEqual(lanAddresses({ utun4: [v4('10.69.0.7')] }), [], 'a VPN address is never the page address');
});

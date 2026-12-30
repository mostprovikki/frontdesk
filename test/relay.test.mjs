// Relay rules: a mailbox that holds the broker's sealed snapshot for the page and queues the page's
// sealed answers for the broker. It cannot open either and judges nothing.
// Run: node --test test/relay.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRelay, loadConfig } from '../relay/relay.mjs';
import { seal } from '../relay/web/seal.js';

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

// The relay opens nothing, so any key makes a valid envelope for it. n tells envelopes apart.
const KEY = await globalThis.crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
const env = (n = 1, value = { tag: n }) => seal(KEY, { dir: 'to-laptop', pid: 'pid_test', n }, value);
const body = async (n, value) => ({ sealed: await env(n, value) });
// What a plain snapshot or answer looked like before sealing: the relay must refuse it.
const PLAIN_SNAP = { laptopAt: 1, herdr: 'ok', items: [{ id: 'a1', kind: 'dialog', title: 'Do you want to create a.txt?', code: 'c'.repeat(32) }] };
const PLAIN_ANSWER = { id: 'a1', action: 'dialog.allow', code: 'c'.repeat(32) };

test('phone routes need the phone token', async (t) => {
  const r = await start(); t.after(r.stop);
  assert.equal((await r.call('GET', '/api/state')).status, 401);
  assert.equal((await r.call('GET', '/api/state', { token: BROKER })).status, 401);
  assert.equal((await r.call('GET', '/api/state', { token: 'wrong' })).status, 401);
  assert.equal((await r.call('GET', '/api/state', { token: PHONE })).status, 200);
  assert.equal((await r.call('POST', '/api/answer', { token: BROKER, body: await body(1) })).status, 401);
});

test('broker routes need the broker token', async (t) => {
  const r = await start(); t.after(r.stop);
  const snap = await body(1);
  assert.equal((await r.call('PUT', '/b/snapshot', { body: snap })).status, 401);
  assert.equal((await r.call('PUT', '/b/snapshot', { token: PHONE, body: snap })).status, 401);
  assert.equal((await r.call('GET', '/b/poll?since=0', { token: PHONE })).status, 401);
  assert.equal((await r.call('PUT', '/b/snapshot', { token: BROKER, body: snap })).status, 200);
});

test('the page reads the sealed snapshot the broker put, and nothing else of it', async (t) => {
  let clock = 1_000_000;
  const r = await start({ now: () => clock }); t.after(r.stop);
  const empty = await (await r.call('GET', '/api/state', { token: PHONE })).json();
  assert.equal(empty.laptopSeenAt, null);
  assert.equal(empty.sealed, null);
  const snap = await body(7);
  assert.equal((await r.call('PUT', '/b/snapshot', { token: BROKER, body: snap })).status, 200);
  clock += 5000;
  const state = await (await r.call('GET', '/api/state', { token: PHONE })).json();
  assert.deepEqual(state, { sealed: snap.sealed, now: 1_005_000, laptopSeenAt: 1_000_000 });
});

test('a snapshot must be a JSON object', async (t) => {
  const r = await start(); t.after(r.stop);
  assert.equal((await r.call('PUT', '/b/snapshot', { token: BROKER, body: [1, 2] })).status, 400);
  assert.equal((await r.call('PUT', '/b/snapshot', { token: BROKER, body: 'null' })).status, 400);
});

test('an answer is queued and reaches the broker poll in order', async (t) => {
  const r = await start(); t.after(r.stop);
  const sent = [await body(1), await body(2, { text: 'Use "the" $(old) name 🚀' }), await body(3)];
  const a = await r.call('POST', '/api/answer', { token: PHONE, body: sent[0] });
  assert.equal(a.status, 202);
  const qa = await a.json();
  assert.equal(qa.queued, true);
  const b = await (await r.call('POST', '/api/answer', { token: PHONE, body: sent[1] })).json();
  assert.ok(b.seq > qa.seq);
  await r.call('POST', '/api/answer', { token: PHONE, body: sent[2] });
  const { events, seq } = await (await r.call('GET', '/b/poll?since=0', { token: BROKER })).json();
  assert.deepEqual(events.map((e) => e.sealed), sent.map((x) => x.sealed));
  for (const e of events) assert.deepEqual(Object.keys(e).sort(), ['at', 'sealed', 'seq'], 'the relay keeps the envelope, the mailbox position and its own time');
  assert.equal(seq, events[2].seq);
  for (const e of events) assert.equal(typeof e.at, 'number');
  const later = await (await r.call('GET', `/b/poll?since=${seq}`, { token: BROKER })).json();
  assert.deepEqual(later.events, []);
});

test('the relay does not judge an answer', async (t) => {
  const r = await start(); t.after(r.stop);
  await r.call('PUT', '/b/snapshot', { token: BROKER, body: await body(1) });
  const sent = [await body(2, { id: 'no-such-item' }), await body(3, { code: 'wrong' }), await body(4, { action: 'merge' })];
  for (const x of sent) assert.equal((await r.call('POST', '/api/answer', { token: PHONE, body: x })).status, 202);
  const { events } = await (await r.call('GET', '/b/poll?since=0', { token: BROKER })).json();
  assert.deepEqual(events.map((e) => e.sealed), sent.map((x) => x.sealed), 'it cannot read them, so it judges none');
});

test('a snapshot over 256 KB is 413; an answer over 16 KB is 413', async (t) => {
  const r = await start(); t.after(r.stop);
  const big = await body(1, { pad: 'x'.repeat(260 * 1024) });
  assert.equal((await r.call('PUT', '/b/snapshot', { token: BROKER, body: big })).status, 413);
  const fits = await body(1, { pad: 'x'.repeat(150 * 1024) });
  assert.equal((await r.call('PUT', '/b/snapshot', { token: BROKER, body: fits })).status, 200);
  assert.equal((await r.call('POST', '/api/answer', { token: PHONE, body: await body(1, { text: 'x'.repeat(17 * 1024) }) })).status, 413);
});

test('the state gives the relay\'s time and the last snapshot\'s time, so the page can say offline', async (t) => {
  let clock = 1_000_000;
  const r = await start({ now: () => clock }); t.after(r.stop);
  const snap = await body(1);
  await r.call('PUT', '/b/snapshot', { token: BROKER, body: snap });
  clock += 180_001;
  const s = await (await r.call('GET', '/api/state', { token: PHONE })).json();
  assert.equal(s.now - s.laptopSeenAt, 180_001);
  assert.equal(s.laptopSeenAt, 1_000_000);
  assert.deepEqual(s.sealed, snap.sealed, 'the last snapshot is still held');
});

test('a restart keeps the snapshot and the answers not yet delivered', async (t) => {
  const file = dataFile(t);
  const r1 = await start({ dataFile: file });
  const snap = await body(10);
  await r1.call('PUT', '/b/snapshot', { token: BROKER, body: snap });
  await r1.call('POST', '/api/answer', { token: PHONE, body: await body(1) });
  const first = await (await r1.call('GET', '/b/poll?since=0', { token: BROKER })).json();
  await r1.call('POST', '/api/answer', { token: PHONE, body: await body(2) });
  // The broker's next poll says it has the first one.
  await r1.call('GET', `/b/poll?since=${first.seq}`, { token: BROKER });
  await r1.call('POST', '/api/answer', { token: PHONE, body: await body(3) });
  await r1.stop();
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const r2 = await start({ dataFile: file }); t.after(r2.stop);
  const state = await (await r2.call('GET', '/api/state', { token: PHONE })).json();
  assert.deepEqual(state.sealed, snap.sealed);
  const { events } = await (await r2.call('GET', `/b/poll?since=${first.seq}`, { token: BROKER })).json();
  assert.deepEqual(events.map((e) => e.sealed.n).sort(), [2, 3]);
  const next = await (await r2.call('POST', '/api/answer', { token: PHONE, body: await body(4) })).json();
  assert.ok(next.seq > Math.max(...events.map((e) => e.seq)), 'the counter goes on after a restart');
});

test('a broker that is ahead of the relay counter gets everything again', async (t) => {
  const r = await start(); t.after(r.stop);
  await r.call('POST', '/api/answer', { token: PHONE, body: await body(1) });
  const { events } = await (await r.call('GET', '/b/poll?since=999', { token: BROKER })).json();
  assert.equal(events.length, 1);
});

test('answers older than 7 days are dropped', async (t) => {
  let clock = 1_000_000;
  const r = await start({ now: () => clock }); t.after(r.stop);
  await r.call('POST', '/api/answer', { token: PHONE, body: await body(1) });
  clock += 7 * 86_400_000 + 1;
  await r.call('POST', '/api/answer', { token: PHONE, body: await body(2) });
  const { events } = await (await r.call('GET', '/b/poll?since=0', { token: BROKER })).json();
  assert.deepEqual(events.map((e) => e.sealed.n), [2]);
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
  const sent = await body(1);
  await r.call('POST', '/api/answer', { token: PHONE, body: sent });
  const { events } = await (await pending).json();
  assert.ok(Date.now() - t0 < 2500, 'the poll must return when the answer arrives, not at its limit');
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].sealed, sent.sealed);
});

test('the broker poll returns nothing after its wait when no answer comes', async (t) => {
  const r = await start(); t.after(r.stop);
  const res = await (await r.call('GET', '/b/poll?since=0&wait=150', { token: BROKER })).json();
  assert.deepEqual(res.events, []);
});

const COMMIT = 'commitment-abc_123', PUB_LAPTOP = 'laptop-pub_1', PUB_PHONE = 'phone-pub_1', NONCE = 'nonce_1';
const json = (r) => r.json();
// A wrong guess for the same pairing: its two digits, another secret.
const wrongFor = (code) => code.slice(0, 2) + (code.slice(2) === '000000' ? '000001' : '000000');

// Drives the laptop's and the phone's requests against one relay.
function sides(r) {
  const b = (method, p, body) => r.call(method, p, { token: BROKER, body });
  return {
    start: async (commit = COMMIT) => (await json(await b('POST', '/b/pairing', { commit }))).code,
    fetchCode: (code) => r.call('POST', '/api/pair', { body: { code } }),
    key: (token, pub = PUB_PHONE) => r.call('POST', '/api/pair/key', { token, body: { pub } }),
    laptopWait: (wait = 0) => b('GET', `/b/pairing?wait=${wait}`),
    reveal: (pub = PUB_LAPTOP, nonce = NONCE) => b('POST', '/b/pairing/reveal', { pub, nonce }),
    phoneReveal: (token, wait = 0) => r.call('GET', `/api/pair/reveal?wait=${wait}`, { token }),
    cancel: () => b('POST', '/b/pairing/cancel', {}),
    reset: () => b('POST', '/b/reset', {}),
    state: (token) => r.call('GET', '/api/state', { token }),
  };
}

test('a pairing code comes only with a commitment', async (t) => {
  const r = await start(); t.after(r.stop); const s = sides(r);
  assert.equal((await r.call('POST', '/b/pairing', { token: BROKER, body: {} })).status, 400);
  assert.equal((await r.call('POST', '/b/pairing', { token: BROKER, body: { commit: 'has spaces!' } })).status, 400);
  assert.equal((await r.call('POST', '/b/pairing', { token: BROKER, body: { commit: 'a'.repeat(401) } })).status, 400);
  assert.match(await s.start(), /^\d{8}$/);
});

test('the right code gives the token and the commitment, once', async (t) => {
  const r = await start(); t.after(r.stop); const s = sides(r);
  const code = await s.start();
  const res = await s.fetchCode(code);
  assert.equal(res.status, 200);
  const got = await json(res);
  assert.equal(got.commit, COMMIT);
  assert.ok(got.token && got.token !== BROKER);
  assert.equal((await s.fetchCode(code)).status, 410, 'a used code must be dead');
});

test('the phone key is refused before the commitment was fetched', async (t) => {
  const r = await start(); t.after(r.stop); const s = sides(r);
  const code = await s.start();
  assert.equal((await s.key(PHONE)).status, 409, 'no commitment fetched yet');
  const { token } = await json(await s.fetchCode(code));
  assert.equal((await s.key(token, 'bad key!')).status, 400);
  assert.equal((await s.key(token)).status, 200);
  assert.equal((await s.key(token)).status, 409, 'a second key is refused');
});

test('a reveal is refused until the phone key is there', async (t) => {
  const r = await start(); t.after(r.stop); const s = sides(r);
  const code = await s.start();
  const { token } = await json(await s.fetchCode(code));
  assert.equal((await s.reveal()).status, 409, 'no phone key yet');
  assert.equal((await s.reveal('bad pub!', NONCE)).status, 400);
  await s.key(token);
  assert.equal((await s.reveal()).status, 200);
  assert.deepEqual(await json(await s.phoneReveal(token)), { pub: PUB_LAPTOP, nonce: NONCE });
});

test('the laptop wait ends when the phone key arrives', async (t) => {
  const r = await start(); t.after(r.stop); const s = sides(r);
  const code = await s.start();
  const { token } = await json(await s.fetchCode(code));
  assert.deepEqual(await json(await s.laptopWait(0)), { pub: null });
  const waiting = s.laptopWait(5000);
  const began = Date.now();
  await new Promise((x) => setTimeout(x, 100));
  await s.key(token);
  assert.deepEqual(await json(await waiting), { pub: PUB_PHONE });
  assert.ok(Date.now() - began < 3000, 'the wait must end at once, not at its limit');
  assert.deepEqual(await json(await s.phoneReveal(token, 0)), { pub: null, nonce: null });
});

test('cancel drops the pairing and the old phone token stops working', async (t) => {
  const r = await start(); t.after(r.stop); const s = sides(r);
  const code = await s.start();
  const { token } = await json(await s.fetchCode(code));
  assert.equal((await s.state(token)).status, 200);
  assert.equal((await s.cancel()).status, 200);
  assert.equal((await s.state(token)).status, 401);
  assert.equal((await s.key(token)).status, 401);
  assert.equal((await s.reveal()).status, 409);
});

test('reset gives a new phone token and empties the snapshot and the queue', async (t) => {
  const r = await start(); t.after(r.stop); const s = sides(r);
  await r.call('PUT', '/b/snapshot', { token: BROKER, body: await body(1) });
  await r.call('POST', '/api/answer', { token: PHONE, body: await body(1) });
  assert.equal((await s.reset()).status, 200);
  assert.equal((await s.state(PHONE)).status, 401, 'the old token is dead');
  const code = await s.start();
  const { token } = await json(await s.fetchCode(code));
  const state = await json(await s.state(token));
  assert.equal(state.sealed, null, 'the snapshot is gone');
  assert.deepEqual((await json(await r.call('GET', '/b/poll?since=0&wait=0', { token: BROKER }))).events, []);
  await s.reset();
  assert.equal((await s.laptopWait(0)).status, 200);
  assert.equal((await s.reveal()).status, 409, 'the pairing is cleared');
});

test('the phone token survives a restart of the relay', async (t) => {
  const file = dataFile(t);
  const r1 = await start({ dataFile: file }); const s1 = sides(r1);
  const code = await s1.start();
  const { token } = await json(await s1.fetchCode(code));
  await r1.stop();
  const r2 = await start({ dataFile: file }); t.after(r2.stop);
  assert.equal((await sides(r2).state(token)).status, 200);
  assert.equal((await sides(r2).state(PHONE)).status, 401, 'the config value is used only once');
});

test('each pairing gives a new phone token and the old one stops working', async (t) => {
  const r = await start(); t.after(r.stop); const s = sides(r);
  const first = (await json(await s.fetchCode(await s.start()))).token;
  assert.equal((await s.state(first)).status, 200);
  const second = (await json(await s.fetchCode(await s.start('commit-two')))).token;
  assert.notEqual(second, first);
  assert.equal((await s.state(first)).status, 401);
  assert.equal((await s.state(second)).status, 200);
});

test('five wrong codes cancel the code', async (t) => {
  const r = await start(); t.after(r.stop); const s = sides(r);
  const code = await s.start();
  const wrong = wrongFor(code);
  for (let i = 0; i < 5; i++) assert.equal((await s.fetchCode(wrong)).status, 403);
  assert.equal((await s.fetchCode(code)).status, 410);
});

test('a pairing code expires', async (t) => {
  let clock = 1_000_000;
  const r = await start({ now: () => clock, pairTtlMs: 60_000 }); t.after(r.stop); const s = sides(r);
  const code = await s.start();
  clock += 60_001;
  assert.equal((await s.fetchCode(code)).status, 410);
});

test('plain JSON is refused on the snapshot and on an answer', async (t) => {
  const r = await start(); t.after(r.stop);
  const good = (await body(1)).sealed;
  const bad = [PLAIN_SNAP, PLAIN_ANSWER, { sealed: PLAIN_ANSWER }, { sealed: 'text' }, { sealed: null }, { sealed: { ...good, extra: 'x' } }, { sealed: { ...good, ct: 'not base64!' } }, { sealed: { ...good, n: -1 } }, { sealed: [good] }];
  for (const b of bad) {
    assert.equal((await r.call('PUT', '/b/snapshot', { token: BROKER, body: b })).status, 400, `snapshot ${JSON.stringify(b).slice(0, 40)}`);
    assert.equal((await r.call('POST', '/api/answer', { token: PHONE, body: b })).status, 400, `answer ${JSON.stringify(b).slice(0, 40)}`);
  }
  assert.equal((await (await r.call('GET', '/api/state', { token: PHONE })).json()).sealed, null, 'nothing was stored');
  assert.deepEqual((await (await r.call('GET', '/b/poll?since=0', { token: BROKER })).json()).events, [], 'nothing was queued');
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

const PAGE = 'https://page.example.com';

test('the relay serves no page', async (t) => {
  const r = await start({ allowOrigin: PAGE }); t.after(r.stop);
  for (const p of ['/', '/index.html', '/system.css']) assert.equal((await r.call('GET', p)).status, 404, p);
  assert.equal((await r.call('GET', '/healthz')).status, 200);
});

test('the allowed origin gets the CORS answer and another origin is refused', async (t) => {
  const r = await start({ allowOrigin: PAGE }); t.after(r.stop);
  const ok = await r.call('GET', '/api/state', { token: PHONE, headers: { origin: PAGE } });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-origin'), PAGE);
  const other = await r.call('GET', '/api/state', { token: PHONE, headers: { origin: 'https://evil.example.org' } });
  assert.equal(other.status, 403);
  assert.equal(other.headers.get('access-control-allow-origin'), null);
  assert.equal((await r.call('GET', '/healthz', { headers: { origin: 'https://evil.example.org' } })).status, 403);
});

test('with no allowed origin configured every request that carries an origin is refused', async (t) => {
  const r = await start(); t.after(r.stop);
  assert.equal((await r.call('GET', '/api/state', { token: PHONE, headers: { origin: PAGE } })).status, 403);
  assert.equal((await r.call('GET', '/api/state', { token: PHONE })).status, 200);
});

test('a preflight from the allowed origin answers 204 with the methods and headers the page uses', async (t) => {
  const r = await start({ allowOrigin: PAGE }); t.after(r.stop);
  const pre = await r.call('OPTIONS', '/api/answer', { headers: { origin: PAGE, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization, content-type' } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), PAGE);
  assert.equal(pre.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');
  assert.equal(pre.headers.get('access-control-allow-headers'), 'authorization, content-type');
  const bad = await r.call('OPTIONS', '/api/answer', { headers: { origin: 'https://evil.example.org' } });
  assert.equal(bad.status, 403);
});

test('a request with no origin still needs its token', async (t) => {
  const r = await start({ allowOrigin: PAGE }); t.after(r.stop);
  assert.equal((await r.call('GET', '/api/state')).status, 401);
  const snap = await body(1);
  assert.equal((await r.call('PUT', '/b/snapshot', { body: snap })).status, 401);
  assert.equal((await r.call('PUT', '/b/snapshot', { token: BROKER, body: snap })).status, 200);
  assert.equal((await r.call('GET', '/api/state', { token: PHONE, headers: { origin: PAGE } })).status, 200);
  assert.equal((await r.call('GET', '/api/state', { headers: { origin: PAGE } })).status, 401);
});

// A limited answer is 429 and says when to come again.
const limited = (res, msg) => {
  assert.equal(res.status, 429, msg);
  assert.ok(Number(res.headers.get('retry-after')) >= 1, 'retry-after in whole seconds');
};
const from = (address) => ({ 'x-forwarded-for': address });

test('the pairing requests are limited, for the address without a token and for the box with one', async (t) => {
  let clock = 1_000_000;
  const r = await start({ now: () => clock, rate: { pairPerMin: 3, perMin: 100 } }); t.after(r.stop); const s = sides(r);
  const code = await s.start();
  const wrong = wrongFor(code);
  for (let i = 0; i < 3; i++) assert.equal((await s.fetchCode(wrong)).status, 403);
  clock += 15_000;
  const over = await s.fetchCode(code);
  limited(over);
  assert.equal(over.headers.get('retry-after'), '45');
  limited(await s.key('wrong'), 'the phone key is a pairing request');
  for (let i = 0; i < 3; i++) assert.equal((await s.phoneReveal(PHONE)).status, 200);
  limited(await s.key(PHONE), 'the phone key is a pairing request');
  limited(await s.phoneReveal(PHONE), 'the reveal wait is a pairing request');
  assert.equal((await s.state(PHONE)).status, 200, 'the other requests are counted apart, and the token is unchanged');
  clock += 45_000;
  assert.equal((await s.fetchCode(code)).status, 200, 'the limited request did not use the code up');
});

test('other requests have a looser limit', async (t) => {
  let clock = 1_000_000;
  const r = await start({ now: () => clock, allowOrigin: PAGE, rate: { pairPerMin: 2, perMin: 5 } }); t.after(r.stop);
  for (let i = 0; i < 5; i++) assert.equal((await r.call('GET', '/api/state', { token: PHONE })).status, 200);
  for (let i = 0; i < 5; i++) assert.equal((await r.call('GET', '/api/state', { token: 'wrong' })).status, 401);
  const over = await r.call('GET', '/api/state', { token: PHONE, headers: { origin: PAGE } });
  limited(over);
  assert.equal(over.headers.get('access-control-allow-origin'), PAGE, 'the page can read the refusal');
  limited(await r.call('POST', '/api/answer', { token: PHONE, body: await body(1) }));
  limited(await r.call('GET', '/b/poll?since=0', { token: 'wrong' }), 'guessing the broker token is limited');
  // The broker's own requests are neither counted nor refused.
  for (let i = 0; i < 10; i++) assert.equal((await r.call('PUT', '/b/snapshot', { token: BROKER, body: await body(1) })).status, 200);
  assert.deepEqual((await (await r.call('GET', '/b/poll?since=0', { token: BROKER })).json()).events, [], 'a limited answer is not queued');

  // The limits when none are given.
  const d = await start({ now: () => clock }); t.after(d.stop);
  const many = async (n, fn) => { const seen = []; for (let i = 0; i < n; i++) seen.push((await fn()).status); return seen; };
  assert.deepEqual(await many(21, () => d.call('POST', '/api/pair', { body: { code: '000000' } })), [...Array(20).fill(410), 429]);
  assert.deepEqual(await many(301, () => d.call('GET', '/api/state', { token: PHONE })), [...Array(300).fill(200), 429]);
});

test('a limited address does not slow another one', async (t) => {
  const r = await start({ now: () => 1_000_000, trustProxy: true, rate: { pairPerMin: 1, perMin: 2 } }); t.after(r.stop);
  const state = (a) => r.call('GET', '/api/state', { token: 'wrong', headers: from(a) });
  const fetchCode = (a) => r.call('POST', '/api/pair', { body: { code: '000000' }, headers: from(a) });
  for (let i = 0; i < 2; i++) assert.equal((await state('192.0.2.1')).status, 401);
  limited(await state('192.0.2.1'));
  assert.equal((await state('192.0.2.2')).status, 401);
  assert.equal((await fetchCode('192.0.2.1')).status, 410);
  limited(await fetchCode('192.0.2.1'));
  assert.equal((await fetchCode('192.0.2.2')).status, 410);
});

test('addresses are remembered up to a cap: the one seen longest ago goes, a box never does', async (t) => {
  const r = await start({ now: () => 1_000_000, trustProxy: true, addressMax: 3, rate: { pairPerMin: 9, perMin: 1 } }); t.after(r.stop);
  const state = async (a, token = 'wrong') => (await r.call('GET', '/api/state', { token, headers: from(a) })).status;
  assert.deepEqual([await state('192.0.2.1', PHONE), await state('192.0.2.1', PHONE)], [200, 429]);
  for (const n of [1, 2, 3]) assert.equal(await state(`192.0.2.${n}`), 401);
  assert.equal(await state('192.0.2.1'), 429, 'three fit; and this one is now the last seen');
  assert.equal(await state('192.0.2.4'), 401, 'a new one still comes in');
  assert.equal(await state('192.0.2.1'), 429, 'an address that keeps coming stays limited');
  assert.equal(await state('192.0.2.2'), 401, 'the one seen longest ago was forgotten');
  assert.equal(await state('192.0.2.1', PHONE), 429, 'no number of addresses frees a box');
});

test('the address comes from the proxy header only when trustProxy is on', async (t) => {
  const seen = async (opts) => {
    const r = await start({ now: () => 1_000_000, rate: { pairPerMin: 1, perMin: 1 }, ...opts }); t.after(r.stop);
    const out = [];
    for (const a of ['192.0.2.1', '192.0.2.2', '198.51.100.9, 192.0.2.2']) out.push((await r.call('GET', '/api/state', { token: 'wrong', headers: from(a) })).status);
    out.push((await r.call('GET', '/api/state', { token: 'wrong' })).status);
    return out;
  };
  assert.deepEqual(await seen({}), [401, 429, 429, 429], 'off: the header is ignored, one socket address');
  // On: the last entry is the one the proxy wrote; with no header the socket's address counts.
  assert.deepEqual(await seen({ trustProxy: true }), [401, 401, 429, 401]);
});

test('the queue refuses past its cap and drops nothing', async (t) => {
  const r = await start({ queueMax: 3 }); t.after(r.stop);
  const sent = [await body(1), await body(2), await body(3), await body(4)];
  for (const x of sent.slice(0, 3)) assert.equal((await r.call('POST', '/api/answer', { token: PHONE, body: x })).status, 202);
  limited(await r.call('POST', '/api/answer', { token: PHONE, body: sent[3] }));
  const first = await (await r.call('GET', '/b/poll?since=0', { token: BROKER })).json();
  assert.deepEqual(first.events.map((e) => e.sealed), sent.slice(0, 3).map((x) => x.sealed), 'the queued answers are all there, the refused one is not');
  assert.equal(first.seq, first.events[2].seq, 'a refused answer takes no number');
  // Once the broker has them, there is room again.
  await r.call('GET', `/b/poll?since=${first.seq}`, { token: BROKER });
  assert.equal((await r.call('POST', '/api/answer', { token: PHONE, body: sent[3] })).status, 202);
});

// The relay as a program, with a config folder of its own and a free port.
const RELAY_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'relay', 'relay.mjs');
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const configDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-relay-cfg-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
function runRelay(t, args, env) {
  const child = spawn(process.execPath, [RELAY_BIN, ...args], { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill('SIGTERM'));
  let out = '', err = '';
  child.stdout.on('data', (c) => { out += c; }); child.stderr.on('data', (c) => { err += c; });
  const exited = new Promise((r) => child.on('exit', (code) => r(code)));
  const listening = async () => { for (let i = 0; i < 100 && !/listening/.test(out) && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 50)); return out; };
  return { child, exited, listening, output: () => ({ out, err }) };
}

test('the listen address comes from the config, and --lan is refused as an unknown flag', async (t) => {
  const dir = configDir(t);
  const file = path.join(dir, 'config.json');
  const fresh = loadConfig(file);
  assert.equal(fresh.listen, '127.0.0.1');
  assert.equal(fresh.allowOrigin, '');
  assert.equal(fresh.trustProxy, false);
  fs.writeFileSync(file, JSON.stringify({ ...fresh, listen: '127.0.0.1', allowOrigin: PAGE, trustProxy: true }));
  assert.deepEqual([loadConfig(file).listen, loadConfig(file).allowOrigin, loadConfig(file).trustProxy], ['127.0.0.1', PAGE, true]);
  fs.writeFileSync(file, JSON.stringify({ port: 1, phoneToken: 'a', brokerToken: 'b' }));
  assert.equal(loadConfig(file).listen, '127.0.0.1', 'an older config without listen gets the default');

  const lan = runRelay(t, ['--lan'], { FRONTDESK_RELAY_CONFIG: path.join(dir, 'lan.json'), FRONTDESK_RELAY_PORT: String(await freePort()) });
  assert.equal(await lan.exited, 2);
  assert.match(lan.output().err, /--lan/);

  const port = await freePort();
  const ok = runRelay(t, [], { FRONTDESK_RELAY_CONFIG: file, FRONTDESK_RELAY_PORT: String(port) });
  assert.match(await ok.listening(), /listening on 127\.0\.0\.1/);
  assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
});

test('the config path comes from the environment, and the tokens are written there', async (t) => {
  const dir = configDir(t);
  const file = path.join(dir, 'sub', 'relay-config.json');
  fs.mkdirSync(path.dirname(file));
  const port = await freePort();
  const run = runRelay(t, [], { FRONTDESK_RELAY_CONFIG: file, FRONTDESK_RELAY_PORT: String(port) });
  await run.listening();
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(cfg.phoneToken && cfg.brokerToken, 'both tokens are in the file the variable names');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { authorization: `Bearer ${cfg.phoneToken}` } })).status, 200);
});

test('with the config path from the environment, the data file sits beside the config', async (t) => {
  const dir = configDir(t);
  const file = path.join(dir, 'config.json');
  const port = await freePort();
  const run = runRelay(t, [], { FRONTDESK_RELAY_CONFIG: file, FRONTDESK_RELAY_PORT: String(port) });
  await run.listening();
  const { brokerToken } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const snap = await body(1);
  const put = await fetch(`http://127.0.0.1:${port}/b/snapshot`, { method: 'PUT', headers: { authorization: `Bearer ${brokerToken}`, 'content-type': 'application/json' }, body: JSON.stringify(snap) });
  assert.equal(put.status, 200);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'relay.json'), 'utf8'));
  assert.deepEqual(saved.sealed, snap.sealed);
  assert.equal(fs.existsSync(path.join(path.dirname(RELAY_BIN), 'data', 'relay.json')) && fs.statSync(path.join(path.dirname(RELAY_BIN), 'data', 'relay.json')).mtimeMs > Date.now() - 60_000, false, 'nothing was written under relay/data');
});

test('a config without tokens gets them at start, keeps its other keys, and keeps the tokens', async (t) => {
  const dir = configDir(t);
  const file = path.join(dir, 'config.json');
  // What deploy.sh writes on a first deploy: three keys and no token.
  fs.writeFileSync(file, JSON.stringify({ allowOrigin: PAGE, listen: '127.0.0.1', trustProxy: true }), { mode: 0o644 });
  const first = loadConfig(file);
  assert.match(first.phoneToken, /^[A-Za-z0-9_-]{32}$/);
  assert.match(first.brokerToken, /^[A-Za-z0-9_-]{32}$/);
  assert.notEqual(first.phoneToken, first.brokerToken);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved, { allowOrigin: PAGE, listen: '127.0.0.1', trustProxy: true, phoneToken: first.phoneToken, brokerToken: first.brokerToken });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual([loadConfig(file).phoneToken, loadConfig(file).brokerToken], [first.phoneToken, first.brokerToken], 'the next start reads the same tokens');
  // One token there, one missing: the one there stays.
  fs.writeFileSync(file, JSON.stringify({ brokerToken: 'kept-broker-token' }));
  const half = loadConfig(file);
  assert.equal(half.brokerToken, 'kept-broker-token');
  assert.match(half.phoneToken, /^[A-Za-z0-9_-]{32}$/);
  // And the relay as a program starts on it.
  fs.writeFileSync(file, JSON.stringify({ allowOrigin: PAGE }));
  const port = await freePort();
  const run = runRelay(t, [], { FRONTDESK_RELAY_CONFIG: file, FRONTDESK_RELAY_PORT: String(port) });
  assert.match(await run.listening(), /listening/, run.output().err);
  assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
});

test('a cancel before any phone used the code keeps the phone token', async (t) => {
  const r = await start(); t.after(r.stop); const s = sides(r);
  await s.start();
  assert.equal((await s.cancel()).status, 200);
  assert.equal((await s.state(PHONE)).status, 200, 'the paired phone is not cut off by a pairing nobody joined');
  // A code that a phone did use: the cancel makes a new token, as before.
  const code = await s.start();
  const { token } = await json(await s.fetchCode(code));
  assert.equal((await s.cancel()).status, 200);
  assert.equal((await s.state(token)).status, 401);
});

test('the relay keeps an idle connection longer than the proxy in front of it', async (t) => {
  // Caddy keeps a connection to the relay for 2 minutes. A relay that closes it sooner (Node's
  // default is 5 s) makes the proxy answer 502 now and then, and an answer is not sent twice.
  const r = await start(); t.after(r.stop);
  assert.ok(r.relay.server.keepAliveTimeout > 120_000, String(r.relay.server.keepAliveTimeout));
  assert.ok(r.relay.server.headersTimeout > r.relay.server.keepAliveTimeout);
});

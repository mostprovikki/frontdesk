// One relay, several people: each has a box, and nothing but the box's own token reaches it.
// Run: node --test test/people.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRelay } from '../relay/relay.mjs';
import { seal } from '../relay/web/seal.js';

const PHONE = 'phone-token-of-the-host', BROKER = 'broker-token-of-the-host';
const KEY = await globalThis.crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
const env = async (n) => ({ sealed: await seal(KEY, { dir: 'to-laptop', pid: 'pid_test', n }, { n }) });
const json = (res) => res.json();

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-people-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function start(t, opts = {}) {
  const relay = createRelay({ phoneToken: PHONE, brokerToken: BROKER, ...opts });
  await new Promise((r) => relay.server.listen(0, '127.0.0.1', r));
  let up = true;
  const stop = async () => { if (up) { up = false; await relay.close(); } };
  t.after(stop);
  const base = `http://127.0.0.1:${relay.server.address().port}`;
  const call = (method, p, token, body) => fetch(base + p, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  });
  const invite = async (name, extra) => (await json(await call('POST', '/b/people', BROKER, { name, ...extra }))).token;
  // A whole pairing up to the phone's token.
  const pair = async (broker) => {
    const { code } = await json(await call('POST', '/b/pairing', broker, { commit: 'commit' }));
    return { code, ...(await json(await call('POST', '/api/pair', '', { code }))) };
  };
  return { call, invite, pair, stop };
}

test('a guest pairs, reports and is answered in a box of their own', async (t) => {
  const r = await start(t);
  const jane = await r.invite('jane');
  assert.match(jane, /^[A-Za-z0-9_-]{32}$/);
  const phone = (await r.pair(jane)).token;
  const mine = await env(1), theirs = await env(2);
  assert.equal((await r.call('PUT', '/b/snapshot', BROKER, mine)).status, 200);
  assert.equal((await r.call('PUT', '/b/snapshot', jane, theirs)).status, 200);
  assert.deepEqual((await json(await r.call('GET', '/api/state', PHONE))).sealed, mine.sealed);
  assert.deepEqual((await json(await r.call('GET', '/api/state', phone))).sealed, theirs.sealed);

  const answer = await env(3);
  assert.equal((await r.call('POST', '/api/answer', phone, answer)).status, 202);
  assert.deepEqual((await json(await r.call('GET', '/b/poll?since=0', BROKER))).events, [], 'the host gets nothing of it');
  assert.deepEqual((await json(await r.call('GET', '/b/poll?since=0', jane))).events.map((e) => e.sealed), [answer.sealed]);
});

test('no route of one box opens, changes or ends another', async (t) => {
  const r = await start(t);
  const jane = await r.invite('jane'), omar = await r.invite('omar');
  const janePhone = (await r.pair(jane)).token, omarPhone = (await r.pair(omar)).token;
  const kept = await env(7);
  await r.call('PUT', '/b/snapshot', omar, kept);
  await r.call('POST', '/api/answer', omarPhone, kept);

  // Everything jane's two tokens can do, done. A token of the wrong kind is refused everywhere.
  const phoneRoutes = [['GET', '/api/state'], ['POST', '/api/answer', kept], ['POST', '/api/pair/key', { pub: 'x' }], ['GET', '/api/pair/reveal']];
  const brokerRoutes = [['GET', '/b/poll?since=0'], ['PUT', '/b/snapshot', kept], ['POST', '/b/pairing', { commit: 'c' }], ['GET', '/b/pairing'],
    ['POST', '/b/pairing/reveal', { pub: 'x', nonce: 'y' }], ['POST', '/b/pairing/cancel', {}], ['POST', '/b/reset', {}]];
  for (const [m, p, b] of phoneRoutes) assert.equal((await r.call(m, p, jane, b)).status, 401, `${m} ${p} with a broker token`);
  for (const [m, p, b] of brokerRoutes) assert.equal((await r.call(m, p, janePhone, b)).status, 401, `${m} ${p} with a phone token`);
  for (const [m, p, b] of phoneRoutes) await r.call(m, p, janePhone, b);
  for (const [m, p, b] of brokerRoutes) assert.ok([200, 409].includes((await r.call(m, p, jane, b)).status), `${m} ${p}`);

  // Jane's reset ended her own phone and nobody else's.
  assert.equal((await r.call('GET', '/api/state', janePhone)).status, 401);
  assert.equal((await r.call('GET', '/api/state', PHONE)).status, 200);
  assert.deepEqual((await json(await r.call('GET', '/api/state', omarPhone))).sealed, kept.sealed);
  assert.deepEqual((await json(await r.call('GET', '/b/poll?since=0', omar))).events.map((e) => e.sealed), [kept.sealed]);
});

test('only the host adds, lists and removes people', async (t) => {
  const r = await start(t);
  const jane = await r.invite('jane');
  const phone = (await r.pair(jane)).token;
  const routes = [['GET', '/b/people'], ['POST', '/b/people', { name: 'omar' }], ['POST', '/b/people', { name: 'jane', again: true }], ['POST', '/b/people/remove', { name: 'jane' }]];
  for (const [m, p, b] of routes) {
    assert.equal((await r.call(m, p, jane, b)).status, 403, `${m} ${p} as a guest`);
    for (const none of ['', 'wrong', phone, PHONE]) assert.equal((await r.call(m, p, none, b)).status, 401, `${m} ${p}`);
  }
  const list = await json(await r.call('GET', '/b/people', BROKER));
  assert.deepEqual(list.people.map((x) => Object.keys(x)), [['name', 'addedAt', 'lastReport']], 'no token, no message');
  assert.deepEqual(list.people.map((x) => x.name), ['jane']);
  assert.equal((await r.call('GET', '/b/people/jane', BROKER)).status, 404);
});

test('a name is one short word, and a name that is there needs again', async (t) => {
  const r = await start(t, { peopleMax: 2 });
  for (const name of ['', '../x', 'a/b', 'Jane', '__proto__', 'constructor1!', '1a', 'a'.repeat(21), 7, null, ['a']]) {
    assert.equal((await r.call('POST', '/b/people', BROKER, { name })).status, 400, String(name));
    assert.equal((await r.call('POST', '/b/people/remove', BROKER, { name })).status, 400, String(name));
  }
  // A word every object knows is still only a name.
  assert.equal((await r.call('POST', '/b/people/remove', BROKER, { name: 'constructor' })).status, 404);
  assert.equal((await r.call('POST', '/b/people', BROKER, { name: 'constructor' })).status, 200);
  assert.equal((await r.call('POST', '/b/people', BROKER, { name: 'constructor' })).status, 409);
  assert.equal((await r.call('POST', '/b/people', BROKER, { name: 'omar', again: true })).status, 404);
  assert.equal((await r.call('POST', '/b/people', BROKER, { name: 'omar' })).status, 200);
  assert.equal((await r.call('POST', '/b/people', BROKER, { name: 'one2many' })).status, 409, 'the relay is full');
  assert.throws(() => createRelay({ phoneToken: PHONE, brokerToken: BROKER, peopleMax: 91 }), /peopleMax/);
});

test('a second invite ends the first and keeps the pairing', async (t) => {
  const r = await start(t);
  const old = await r.invite('jane');
  const phone = (await r.pair(old)).token;
  const waiting = r.call('GET', '/b/poll?since=0&wait=20000', old);
  await new Promise((x) => setTimeout(x, 100));
  const began = Date.now();
  const fresh = await r.invite('jane', { again: true });
  await waiting;
  assert.ok(Date.now() - began < 3000, 'a request of the old invite does not wait on');
  assert.notEqual(fresh, old);
  assert.equal((await r.call('GET', '/b/poll?since=0', old)).status, 401);
  assert.equal((await r.call('GET', '/b/poll?since=0', fresh)).status, 200);
  assert.equal((await r.call('GET', '/api/state', phone)).status, 200);
});

test('a removed person is out at once, with their data, and leaves nothing to the next of that name', async (t) => {
  const dir = folder(t);
  const r = await start(t, { dataFile: path.join(dir, 'relay.json') });
  const jane = await r.invite('jane');
  const phone = (await r.pair(jane)).token;
  await r.call('PUT', '/b/snapshot', jane, await env(1));
  const file = path.join(dir, 'people', 'jane.json');
  assert.ok(fs.existsSync(file));
  assert.equal((await r.call('POST', '/b/people/remove', BROKER, { name: 'jane' })).status, 200);
  assert.equal((await r.call('GET', '/api/state', phone)).status, 401);
  assert.equal((await r.call('PUT', '/b/snapshot', jane, await env(2))).status, 401);
  assert.equal(fs.existsSync(file), false);
  assert.equal((await r.call('POST', '/b/people/remove', BROKER, { name: 'jane' })).status, 404);
  assert.equal((await r.call('GET', '/api/state', PHONE)).status, 200, 'the host goes on');

  // A file left by a crash between the two steps of a removal.
  fs.writeFileSync(file, JSON.stringify({ sealed: (await env(9)).sealed, snapshotAt: 1, seq: 4, events: [], phoneToken: phone }));
  const next = await r.invite('jane');
  assert.equal((await r.call('GET', '/api/state', phone)).status, 401, 'the phone of the earlier jane stays out');
  assert.equal((await json(await r.call('GET', '/api/state', (await r.pair(next)).token))).sealed, null);
});

test('a write that was on its way when the person was removed leaves no file', async (t) => {
  const dir = folder(t);
  const r = await start(t, { dataFile: path.join(dir, 'relay.json') });
  const jane = await r.invite('jane');
  const text = JSON.stringify(await env(1));
  let go;
  const slow = new ReadableStream({ async start(c) { c.enqueue(new TextEncoder().encode(text.slice(0, 20))); await new Promise((x) => { go = x; }); c.enqueue(new TextEncoder().encode(text.slice(20))); c.close(); } });
  // Same port as the helper uses: ask it for the address through a failing call is not needed.
  const url = new URL((await r.call('GET', '/healthz')).url);
  const put = fetch(`${url.origin}/b/snapshot`, { method: 'PUT', body: slow, duplex: 'half', headers: { authorization: `Bearer ${jane}`, 'content-type': 'application/json' } });
  await new Promise((x) => setTimeout(x, 150));
  assert.equal((await r.call('POST', '/b/people/remove', BROKER, { name: 'jane' })).status, 200);
  go(); await put;
  assert.equal(fs.existsSync(path.join(dir, 'people', 'jane.json')), false);
});

test('people, pairings and queued answers survive a restart; no broker token of a guest is on the disk', async (t) => {
  const dir = folder(t), dataFile = path.join(dir, 'relay.json');
  const one = await start(t, { dataFile });
  const jane = await one.invite('jane');
  const phone = (await one.pair(jane)).token;
  const answer = await env(1);
  await one.call('POST', '/api/answer', phone, answer);
  await one.stop();
  for (const f of fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((x) => x.isFile())) {
    const at = path.join(f.parentPath, f.name);
    assert.ok(!fs.readFileSync(at, 'utf8').includes(jane), at);
    assert.equal(fs.statSync(at).mode & 0o777, 0o600, at);
  }
  const two = await start(t, { dataFile });
  assert.equal((await two.call('GET', '/api/state', phone)).status, 200);
  assert.deepEqual((await json(await two.call('GET', '/b/poll?since=0', jane))).events.map((e) => e.sealed), [answer.sealed]);
});

test("the data of a relay from before opens as the host's box, and keeps its shape", async (t) => {
  const dir = folder(t), dataFile = path.join(dir, 'relay.json');
  const before = { sealed: (await env(5)).sealed, snapshotAt: 123, seq: 9, events: [], phoneToken: 'a-phone-paired-long-ago' };
  fs.writeFileSync(dataFile, JSON.stringify(before));
  const r = await start(t, { dataFile });
  assert.deepEqual((await json(await r.call('GET', '/api/state', before.phoneToken))).sealed, before.sealed, 'no new pairing is needed');
  await r.invite('jane');
  await r.call('PUT', '/b/snapshot', BROKER, await env(6));
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(dataFile, 'utf8'))), Object.keys(before));
});

test("a people.json that cannot be read stops no host, and is kept", async (t) => {
  const dir = folder(t);
  fs.writeFileSync(path.join(dir, 'people.json'), '{ half');
  t.mock.method(console, 'error', () => {});
  const r = await start(t, { dataFile: path.join(dir, 'relay.json') });
  assert.equal((await r.call('GET', '/api/state', PHONE)).status, 200);
  assert.deepEqual((await json(await r.call('GET', '/b/people', BROKER))).people, []);
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('people.json.bad-')));
});

test('a code is for one pairing: guesses at one never touch another', async (t) => {
  const r = await start(t, { rate: { pairPerMin: 1000, perMin: 1000 } });
  const names = ['jane', 'omar', 'lee'], tokens = [BROKER];
  for (const n of names) tokens.push(await r.invite(n));
  const codes = [];
  for (const tk of tokens) codes.push((await json(await r.call('POST', '/b/pairing', tk, { commit: `commit-${codes.length}` }))).code);
  assert.equal(new Set(codes.map((c) => c.slice(0, 2))).size, 4, 'two digits each, all different');
  const other = codes[1].slice(0, 2) + (codes[1].slice(2) === '000000' ? '000001' : '000000');
  for (let i = 0; i < 5; i++) assert.equal((await r.call('POST', '/api/pair', '', { code: other })).status, 403);
  assert.equal((await r.call('POST', '/api/pair', '', { code: codes[1] })).status, 410, 'five wrong tries end that one');
  for (const i of [0, 2, 3]) {
    const got = await json(await r.call('POST', '/api/pair', '', { code: codes[i] }));
    assert.equal(got.commit, `commit-${i}`, 'each code brings its own laptop');
  }
  for (const code of [codes[0].slice(2), 'x'.repeat(8), 12345678, null, `${codes[0]}0`]) assert.equal((await r.call('POST', '/api/pair', '', { code })).status, 410);
});

test('each box has a limit of its own, whatever the address; a guest has one for the broker too', async (t) => {
  const r = await start(t, { now: () => 1_000_000, rate: { pairPerMin: 50, perMin: 4 } });
  const jane = await r.invite('jane');
  const phone = (await r.pair(jane)).token;
  const states = async (token, n) => { const out = []; for (let i = 0; i < n; i++) out.push((await r.call('GET', '/api/state', token)).status); return out; };
  assert.deepEqual(await states('wrong', 5), [401, 401, 401, 401, 429]);
  assert.deepEqual(await states(phone, 5), [200, 200, 200, 200, 429]);
  assert.deepEqual(await states(PHONE, 5), [200, 200, 200, 200, 429], 'the same address, another box');
  const polls = async (token, n) => { const out = []; for (let i = 0; i < n; i++) out.push((await r.call('GET', '/b/poll?since=0', token)).status); return out; };
  assert.deepEqual((await polls(jane, 5)).at(-1), 429);
  assert.deepEqual(await polls(BROKER, 8), Array(8).fill(200), 'the host is never limited');
});

test('a disk that refuses the write leaves nobody half in or half out, and the same command works later', async (t) => {
  const dir = folder(t);
  const r = await start(t, { dataFile: path.join(dir, 'relay.json') });
  const jane = await r.invite('jane');
  const phone = (await r.pair(jane)).token;
  await r.call('PUT', '/b/snapshot', jane, await env(1));
  const names = async () => (await json(await r.call('GET', '/b/people', BROKER))).people.map((p) => p.name);
  const real = fs.renameSync;
  const broken = t.mock.method(fs, 'renameSync', (from, to) => { if (to.endsWith('people.json')) throw new Error('disk full'); return real(from, to); });

  assert.equal((await r.call('POST', '/b/people', BROKER, { name: 'omar' })).status, 500);
  assert.deepEqual(await names(), ['jane'], 'no name without a box');
  assert.equal((await r.call('POST', '/b/people', BROKER, { name: 'jane', again: true })).status, 500);
  assert.equal((await r.call('GET', '/b/poll?since=0', jane)).status, 200, 'the invite that is out there still works');
  // A removal cuts the person off first, whatever the disk does, and can be asked again.
  assert.equal((await r.call('POST', '/b/people/remove', BROKER, { name: 'jane' })).status, 500);
  assert.equal((await r.call('GET', '/b/poll?since=0', jane)).status, 401);
  assert.equal((await r.call('GET', '/api/state', phone)).status, 401);
  assert.deepEqual(await names(), ['jane'], 'still on the list, so the host can see it is not done');

  broken.mock.restore();
  assert.equal((await r.call('POST', '/b/people/remove', BROKER, { name: 'jane' })).status, 200);
  assert.deepEqual(await names(), []);
  assert.equal((await r.call('POST', '/b/people', BROKER, { name: 'omar' })).status, 200);
});

test('a removal takes the copies of a file that could not be read, too', async (t) => {
  const dir = folder(t), dataFile = path.join(dir, 'relay.json');
  const one = await start(t, { dataFile });
  const jane = await one.invite('jane'); await one.invite('janet');
  await one.call('PUT', '/b/snapshot', jane, await env(1));
  await one.stop();
  fs.writeFileSync(path.join(dir, 'people', 'jane.json'), '{ half');
  fs.writeFileSync(path.join(dir, 'people', 'janet.json.bad-1'), 'x');
  const two = await start(t, { dataFile });
  await two.call('PUT', '/b/snapshot', jane, await env(2));
  assert.equal(fs.readdirSync(path.join(dir, 'people')).length, 3);
  assert.equal((await two.call('POST', '/b/people/remove', BROKER, { name: 'jane' })).status, 200);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'people')), ['janet.json.bad-1']);
});

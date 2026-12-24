// The laptop's side of pairing: commit, wait for the phone's key, reveal, compare six letters.
// A real relay and a small test phone (the phone's half through the real requests) are used, and a
// fake relay only where a test needs a relay that cheats or records the order of the calls.
// Run: node --test test/pair.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRelay } from '../relay/relay.mjs';
import { createRelayClient, RelayError } from '../src/relay-client.mjs';
import { runPairing, pairCommand } from '../src/pair.mjs';
import { loadPairing, savePairing } from '../src/pairing.mjs';
import { makeKeyPair, exportPublic, commitment, checkCode } from '../relay/web/seal.js';

const PHONE = 'phone-token-for-tests';
const BROKER = 'broker-token-for-tests';
const PAGE = 'https://fd.example.org';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-pair-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A clock that moves a minute each time it is read, so a wait for a phone ends in the test.
const fastClock = () => { let t = 0; return () => (t += 60_000); };

async function realRelay(t) {
  const relay = createRelay({ phoneToken: PHONE, brokerToken: BROKER });
  await new Promise((r) => relay.server.listen(0, '127.0.0.1', r));
  t.after(() => relay.close());
  const url = `http://127.0.0.1:${relay.server.address().port}`;
  return { url, client: createRelayClient({ url, token: BROKER, fetchFn: fetch }) };
}

const post = async (url, p, body, token) => {
  const r = await fetch(url + p, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
};

// The phone's half, through the real requests: code, then its own key, then the reveal.
async function phoneHalf(url, code) {
  const paired = await post(url, '/api/pair', { code });
  assert.equal(paired.status, 200);
  const { token, commit } = paired.body;
  const kp = await makeKeyPair();
  const pub = await exportPublic(kp.publicKey);
  assert.equal((await post(url, '/api/pair/key', { pub }, token)).status, 200);
  let rev = { pub: null };
  for (let i = 0; i < 60 && !rev.pub; i++) {
    rev = await (await fetch(`${url}/api/pair/reveal?wait=500`, { headers: { authorization: `Bearer ${token}` } })).json();
  }
  return { token, pub, reveal: rev, matches: (await commitment(rev.pub, rev.nonce)) === commit, letters: await checkCode(rev.pub, pub) };
}

// Runs the laptop's side against the real relay with a test phone; `answer` is what the owner types.
async function pairWithPhone(t, { answer = 'y', dir = tmp(t) } = {}) {
  const r = await realRelay(t);
  const said = [];
  let phoneRun;
  const say = (line) => {
    said.push(line);
    const m = /#pair=(\d{6})/.exec(line);
    if (m) phoneRun = phoneHalf(r.url, m[1]);
  };
  const result = await runPairing({ relay: r.client, dir, ask: async () => answer, say, now: Date.now, waitMs: 500, pageUrl: PAGE });
  return { r, dir, said, result, phone: await phoneRun };
}

// A relay that records the order of the calls; `phoneKey` decides what the laptop is told.
function fakeRelay({ phoneKey, log = [] } = {}) {
  let n = 0;
  return {
    log,
    reveals: [],
    startPairing: async () => { log.push('start'); return '123456'; },
    phoneKey: async () => { log.push('phoneKey'); return phoneKey(++n); },
    reveal: async function (pub, nonce) { log.push('reveal'); this.reveals.push({ pub, nonce }); return { ok: true }; },
    cancelPairing: async () => { log.push('cancel'); return { ok: true }; },
    reset: async () => { log.push('reset'); return { ok: true }; },
  };
}

test("pair reveals only after the phone's key arrived", async (t) => {
  const dir = tmp(t);
  const phone = await makeKeyPair();
  const phonePub = await exportPublic(phone.publicKey);
  const relay = fakeRelay({ phoneKey: (n) => (n < 3 ? null : phonePub) });
  const result = await runPairing({ relay, dir, ask: async () => 'n', say: () => {}, now: fastClock(), waitMs: 0, pageUrl: PAGE });
  assert.equal(result.ok, false);
  assert.deepEqual(relay.log, ['start', 'phoneKey', 'phoneKey', 'phoneKey', 'reveal', 'cancel']);
  assert.equal(relay.reveals.length, 1);
});

test('y writes pairing.json with mode 600', async (t) => {
  const { dir, result, phone, said } = await pairWithPhone(t, { answer: 'y' });
  assert.equal(result.ok, true, result.reason);
  assert.ok(phone.matches, 'the phone checked the reveal against its commitment');
  assert.ok(said.some((l) => l.includes(phone.letters)), `the laptop said the phone's letters ${phone.letters}`);
  const file = path.join(dir, 'pairing.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.phonePublic, phone.pub);
  assert.equal(saved.laptopPublic, phone.reveal.pub);
  assert.equal(saved.pid, result.pid);
  assert.equal((await loadPairing(dir))?.pid, result.pid, 'the saved pairing opens');
});

test('anything but y cancels: no pairing.json, and the relay is told', async (t) => {
  for (const answer of ['', 'n', 'yes', 'N', 'ja']) {
    const { r, dir, result, phone } = await pairWithPhone(t, { answer });
    assert.equal(result.ok, false, `answer ${JSON.stringify(answer)}`);
    assert.ok(!fs.existsSync(path.join(dir, 'pairing.json')), `answer ${JSON.stringify(answer)}`);
    const state = await fetch(`${r.url}/api/state`, { headers: { authorization: `Bearer ${phone.token}` } });
    assert.equal(state.status, 401, 'the relay was told: the phone token is new');
  }
  const { result } = await pairWithPhone(t, { answer: 'Y' });
  assert.equal(result.ok, true, 'a capital Y is a yes');
});

test("a relay that swaps the phone's key gives letters that differ from the phone's", async (t) => {
  const dir = tmp(t);
  const real = await makeKeyPair(), other = await makeKeyPair();
  const realPub = await exportPublic(real.publicKey), swapped = await exportPublic(other.publicKey);
  const relay = fakeRelay({ phoneKey: () => swapped });
  const said = [];
  await runPairing({ relay, dir, ask: async () => 'n', say: (l) => said.push(l), now: fastClock(), waitMs: 0, pageUrl: PAGE });
  const phoneSees = await checkCode(relay.reveals[0].pub, realPub); // the phone's letters: its own key and the revealed one
  const laptopShows = await checkCode(relay.reveals[0].pub, swapped);
  assert.notEqual(phoneSees, laptopShows);
  assert.ok(said.some((l) => l.includes(laptopShows)), 'the laptop shows letters of the swapped key');
  assert.ok(!said.some((l) => l.includes(phoneSees)), "the phone's letters are not the laptop's");
});

test('a relay that holds back the commitment until after the reveal gets no reveal', async (t) => {
  const dir = tmp(t);
  const relay = fakeRelay({ phoneKey: () => null }); // the phone never gets the commitment, so no key comes
  const result = await runPairing({ relay, dir, ask: async () => 'y', say: () => {}, now: fastClock(), waitMs: 0, pageUrl: PAGE });
  assert.equal(result.ok, false);
  assert.equal(relay.reveals.length, 0, 'nothing was revealed');
  assert.ok(!relay.log.includes('reveal'));
  assert.ok(!fs.existsSync(path.join(dir, 'pairing.json')));
});

test('no phone within 10 minutes ends with no pairing', async (t) => {
  const r = await realRelay(t);
  const dir = tmp(t);
  let code = null, asked = false;
  const result = await runPairing({
    relay: r.client, dir, ask: async () => { asked = true; return 'y'; },
    say: (l) => { code ||= /#pair=(\d{6})/.exec(l)?.[1]; }, now: fastClock(), waitMs: 0, pageUrl: PAGE,
  });
  assert.equal(result.ok, false);
  assert.equal(asked, false, 'it asked nothing');
  assert.ok(!fs.existsSync(path.join(dir, 'pairing.json')));
  assert.equal((await post(r.url, '/api/pair', { code })).status, 410, 'the relay dropped the code');
});

test('pair prints the page host before it asks', async (t) => {
  const dir = tmp(t);
  const phone = await makeKeyPair();
  const relay = fakeRelay({ phoneKey: async () => exportPublic(phone.publicKey) });
  const events = [];
  await runPairing({
    relay, dir, ask: async (q) => { events.push(`ask: ${q}`); return 'n'; }, say: (l) => events.push(`say: ${l}`),
    now: fastClock(), waitMs: 0, pageUrl: `${PAGE}/`,
  });
  const askAt = events.findIndex((e) => e.startsWith('ask:'));
  assert.ok(askAt > 0);
  const before = events.slice(0, askAt).join('\n');
  assert.match(before, /fd\.example\.org/);
  assert.match(before, /pair only in Frontdesk on the Home Screen/i);
  assert.match(before, /https:\/\/fd\.example\.org\/#pair=123456/, 'the link has one slash before the hash');
  assert.match(events[askAt], /same letters\? y\/N/);
});

const dummyPairing = (dir) => savePairing(dir, { pid: 'p', laptopPrivate: {}, laptopPublic: 'a', phonePublic: 'b', pairedAt: 1 });

test('pair --reset deletes pairing.json first, then resets the relay, then pairs', async (t) => {
  const dir = tmp(t);
  dummyPairing(dir);
  const log = [];
  const relay = fakeRelay({ phoneKey: () => null, log });
  relay.reset = async () => { log.push(fs.existsSync(path.join(dir, 'pairing.json')) ? 'reset: file still there' : 'reset: file gone'); return { ok: true }; };
  await pairCommand({ relay, dir, reset: true, ask: async () => 'y', say: () => {}, now: fastClock(), waitMs: 0, pageUrl: PAGE });
  assert.deepEqual(log.slice(0, 2), ['reset: file gone', 'start']);
  assert.ok(!fs.existsSync(path.join(dir, 'reset-owed')));
});

test('pair --reset with the relay unreachable still deletes pairing.json and says the reset is owed', async (t) => {
  const dir = tmp(t);
  dummyPairing(dir);
  const relay = fakeRelay({ phoneKey: () => null });
  relay.reset = async () => { throw new RelayError(0, 'relay: cannot reach http://relay.example.org (ECONNREFUSED)'); };
  const said = [];
  const result = await pairCommand({ relay, dir, reset: true, ask: async () => 'y', say: (l) => said.push(l), now: fastClock(), waitMs: 0, pageUrl: PAGE });
  assert.equal(result.ok, false);
  assert.ok(!fs.existsSync(path.join(dir, 'pairing.json')), 'the lost phone is cut off anyway');
  assert.ok(fs.existsSync(path.join(dir, 'reset-owed')));
  assert.match(said.join('\n'), /reset is (still )?owed/i);
  assert.ok(!relay.log.includes('start'), 'it did not pair on a relay it could not reset');
});

test('the next pair does the owed reset first', async (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'reset-owed'), '');
  const log = [];
  const relay = fakeRelay({ phoneKey: () => null, log });
  await pairCommand({ relay, dir, reset: false, ask: async () => 'y', say: () => {}, now: fastClock(), waitMs: 0, pageUrl: PAGE });
  assert.deepEqual(log.slice(0, 2), ['reset', 'start']);
  assert.ok(!fs.existsSync(path.join(dir, 'reset-owed')), 'the owed note is gone');
});

test('pair says the code and where to type it before it waits for the phone', async (t) => {
  const dir = tmp(t);
  const phone = await makeKeyPair();
  const events = [];
  const relay = fakeRelay({ phoneKey: async () => { events.push('wait'); return exportPublic(phone.publicKey); } });
  await runPairing({ relay, dir, ask: async () => 'n', say: (l) => events.push(`say: ${l}`), now: fastClock(), waitMs: 0, pageUrl: PAGE });
  const before = events.slice(0, events.indexOf('wait')).join('\n');
  assert.match(before, /Code 123456/, 'the bare code, to type');
  assert.match(before, /type it in Frontdesk on the Home Screen/i);
  assert.match(before, /never from a link in a push/i);
  assert.match(before, /https:\/\/fd\.example\.org\/#pair=123456/, 'the link is still there, as the second way');
  assert.ok(before.indexOf('Code 123456') < before.indexOf('#pair=123456'), 'the code comes first');
});

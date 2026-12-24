// The sealing module: keys, commitment, check code, seal and open. Run: node --test --test-reporter=spec test/seal.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  makeKeyPair, exportPublic, importPublic, exportPrivate, importPrivate,
  commitment, checkCode, deriveKeys, seal, open, nextCounter, isEnvelope,
} from '../relay/web/seal.js';

// Fixed public keys (sample data, made once with WebCrypto), so the check code can be pinned.
const LAPTOP_PUB = 'BLRIaM6qeOcQSccWRLZm_dgIRAOMfiWysC6YmP2mo_b9arz7KIwGwVl359_vVEa99ubCQRPNR9S7QAuMjoCs03U';
const PHONE_PUB = 'BPWQYdCaqtwwuKYkCD2_SuDScyjUZxDPetkPyw7_T8r1H6qDETtaTRdcPe1iifbW3b9Cfo0Xr4CrX2AaQapySMY';
const PINNED_CODE = 'ZKA UWT';

async function pair() {
  const laptop = await makeKeyPair({ extractable: true });
  const phone = await makeKeyPair({ extractable: false });
  const laptopPub = await exportPublic(laptop.publicKey);
  const phonePub = await exportPublic(phone.publicKey);
  const onLaptop = await deriveKeys(laptop.privateKey, phonePub, laptopPub, phonePub);
  const onPhone = await deriveKeys(phone.privateKey, laptopPub, laptopPub, phonePub);
  return { laptop, phone, laptopPub, phonePub, onLaptop, onPhone };
}

const flip = (text, at = 5) => {
  const c = text[at] === 'A' ? 'B' : 'A';
  return text.slice(0, at) + c + text.slice(at + 1);
};

test('a value sealed for the phone opens with the phone\'s keys', async () => {
  const { onLaptop, onPhone } = await pair();
  assert.equal(onLaptop.pid, onPhone.pid);
  const value = { title: 'Ada Lovelace asks', url: 'https://example.com/a' };
  const env = await seal(onLaptop.toPhone, { dir: 'to-phone', pid: onLaptop.pid, n: 1 }, value);
  assert.equal(env.v, 1);
  assert.equal(env.pid, onLaptop.pid);
  assert.equal(env.n, 1);
  const got = await open(onPhone.toPhone, { dir: 'to-phone', pid: onPhone.pid, last: 0 }, env);
  assert.deepEqual(got, { ok: true, value, n: 1 });
});

test('a value sealed for the laptop opens with the laptop\'s keys', async () => {
  const { onLaptop, onPhone } = await pair();
  const value = { action: 'approve', id: 'w1:p1' };
  const env = await seal(onPhone.toLaptop, { dir: 'to-laptop', pid: onPhone.pid, n: 42 }, value);
  const got = await open(onLaptop.toLaptop, { dir: 'to-laptop', pid: onLaptop.pid, last: 41 }, env);
  assert.deepEqual(got, { ok: true, value, n: 42 });
});

test('an envelope moved to the other direction is refused: reason seal', async () => {
  const { onLaptop, onPhone } = await pair();
  const env = await seal(onLaptop.toPhone, { dir: 'to-phone', pid: onLaptop.pid, n: 1 }, 'hello');
  // Same key, other direction: only the bound data tells them apart.
  const same = await open(onPhone.toPhone, { dir: 'to-laptop', pid: onPhone.pid, last: 0 }, env);
  assert.deepEqual(same, { ok: false, reason: 'seal' });
  const other = await open(onPhone.toLaptop, { dir: 'to-laptop', pid: onPhone.pid, last: 0 }, env);
  assert.deepEqual(other, { ok: false, reason: 'seal' });
});

test('an envelope of another pairing is refused: reason pairing', async () => {
  const a = await pair();
  const b = await pair();
  assert.notEqual(a.onLaptop.pid, b.onLaptop.pid);
  const env = await seal(a.onLaptop.toPhone, { dir: 'to-phone', pid: a.onLaptop.pid, n: 1 }, 'x');
  const got = await open(b.onPhone.toPhone, { dir: 'to-phone', pid: b.onPhone.pid, last: 0 }, env);
  assert.deepEqual(got, { ok: false, reason: 'pairing' });
});

test('a changed counter, iv or text is refused: reason seal', async () => {
  const { onLaptop, onPhone } = await pair();
  const env = await seal(onLaptop.toPhone, { dir: 'to-phone', pid: onLaptop.pid, n: 5 }, { a: 1 });
  const ctx = { dir: 'to-phone', pid: onPhone.pid, last: 0 };
  for (const bad of [
    { ...env, n: 6 },
    { ...env, iv: flip(env.iv) },
    { ...env, ct: flip(env.ct) },
  ]) {
    assert.deepEqual(await open(onPhone.toPhone, ctx, bad), { ok: false, reason: 'seal' });
  }
  assert.equal((await open(onPhone.toPhone, ctx, env)).ok, true);
});

test('a counter not above the last accepted is refused: reason counter', async () => {
  const { onLaptop, onPhone } = await pair();
  const env = await seal(onLaptop.toPhone, { dir: 'to-phone', pid: onLaptop.pid, n: 10 }, 'x');
  const ctx = (last) => ({ dir: 'to-phone', pid: onPhone.pid, last });
  assert.deepEqual(await open(onPhone.toPhone, ctx(10), env), { ok: false, reason: 'counter' });
  assert.deepEqual(await open(onPhone.toPhone, ctx(11), env), { ok: false, reason: 'counter' });
  assert.equal((await open(onPhone.toPhone, ctx(9), env)).ok, true);
});

test('open without a whole-number last counter throws, so a forgotten counter cannot switch the replay check off', async () => {
  const { onLaptop, onPhone } = await pair();
  const env = await seal(onLaptop.toPhone, { dir: 'to-phone', pid: onLaptop.pid, n: 10 }, 'x');
  for (const last of [undefined, null, NaN, '9', -1, 1.5]) {
    await assert.rejects(open(onPhone.toPhone, { dir: 'to-phone', pid: onPhone.pid, last }, env), TypeError, `last ${String(last)}`);
  }
  assert.equal((await open(onPhone.toPhone, { dir: 'to-phone', pid: onPhone.pid, last: 0 }, env)).ok, true);
});

test('a snapshot with the same counter opens again, and an answer does not', async () => {
  const { onLaptop, onPhone } = await pair();
  const env = await seal(onLaptop.toPhone, { dir: 'to-phone', pid: onLaptop.pid, n: 10 }, 'x');
  const ctx = (last, allowEqual) => ({ dir: 'to-phone', pid: onPhone.pid, last, allowEqual });
  assert.equal((await open(onPhone.toPhone, ctx(10, true), env)).ok, true);
  assert.deepEqual(await open(onPhone.toPhone, ctx(10, false), env), { ok: false, reason: 'counter' });
  assert.deepEqual(await open(onPhone.toPhone, ctx(11, true), env), { ok: false, reason: 'counter' });
  assert.deepEqual(await open(onPhone.toPhone, ctx(11, false), env), { ok: false, reason: 'counter' });
});

test('a body that is not an envelope is refused: reason shape, also for a ct over the limit', async () => {
  const { onLaptop, onPhone } = await pair();
  const env = await seal(onLaptop.toPhone, { dir: 'to-phone', pid: onLaptop.pid, n: 1 }, 'x');
  assert.equal(isEnvelope(env), true);
  const ctx = { dir: 'to-phone', pid: onPhone.pid, last: 0 };
  const bads = [
    null, 'text', 42, [], {},
    { ...env, ct: undefined },
    { ...env, n: 1.5 },
    { ...env, n: -1 },
    { ...env, n: '1' },
    { ...env, pid: 'x'.repeat(200) },
    { ...env, iv: 'not base64url!' },
    { ...env, ct: 'A'.repeat(512 * 1024 + 1) },
    { ...env, extra: 'x' },
  ];
  for (const bad of bads) {
    assert.equal(isEnvelope(bad), false, JSON.stringify(bad)?.slice(0, 80));
    assert.deepEqual(await open(onPhone.toPhone, ctx, bad), { ok: false, reason: 'shape' });
  }
  assert.deepEqual(await open(onPhone.toPhone, ctx, { ...env, v: 2 }), { ok: false, reason: 'version' });
});

test('two seals of the same value differ', async () => {
  const { onLaptop } = await pair();
  const at = { dir: 'to-phone', pid: onLaptop.pid, n: 1 };
  const a = await seal(onLaptop.toPhone, at, 'same');
  const b = await seal(onLaptop.toPhone, at, 'same');
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ct, b.ct);
});

test('the check code for fixed keys is the same six letters on both sides', async () => {
  // Each side imports the other's key from text, exports it back, and computes the code.
  const onLaptop = await checkCode(LAPTOP_PUB, await exportPublic(await importPublic(PHONE_PUB)));
  const onPhone = await checkCode(await exportPublic(await importPublic(LAPTOP_PUB)), PHONE_PUB);
  assert.match(onLaptop, /^[A-HJ-NP-Z]{3} [A-HJ-NP-Z]{3}$/);
  assert.equal(onLaptop, onPhone);
  assert.equal(onLaptop, PINNED_CODE);
});

test('a different phone key gives different letters', async () => {
  const laptop = await makeKeyPair({ extractable: false });
  const a = await makeKeyPair({ extractable: false });
  const b = await makeKeyPair({ extractable: false });
  const lp = await exportPublic(laptop.publicKey);
  assert.notEqual(await checkCode(lp, await exportPublic(a.publicKey)), await checkCode(lp, await exportPublic(b.publicKey)));
  // Order matters: swapping the sides is a different code.
  const pa = await exportPublic(a.publicKey);
  assert.notEqual(await checkCode(lp, pa), await checkCode(pa, lp));
});

test('a commitment matches its key and bytes, and a changed byte fails', async () => {
  const kp = await makeKeyPair({ extractable: false });
  const pub = await exportPublic(kp.publicKey);
  const nonce = 'q83vEjRWeJA'; // 8 bytes, base64url
  const c = await commitment(pub, nonce);
  assert.match(c, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(await commitment(pub, nonce), c);
  assert.notEqual(await commitment(flip(pub, 20), nonce), c);
  assert.notEqual(await commitment(pub, flip(nonce, 2)), c);
});

test('a counter after a lost state is still higher: nextCounter(0, now) is now', () => {
  const now = Date.UTC(2026, 11, 23, 9, 0, 0);
  assert.equal(nextCounter(0, now), now);
  assert.equal(nextCounter(now, now), now + 1);
  assert.equal(nextCounter(now + 50, now), now + 51);
});

test('the laptop\'s private key survives a save and a load; a key made as not exportable refuses export', async () => {
  const laptop = await makeKeyPair({ extractable: true });
  const phone = await makeKeyPair({ extractable: false });
  const laptopPub = await exportPublic(laptop.publicKey);
  const phonePub = await exportPublic(phone.publicKey);
  const saved = JSON.parse(JSON.stringify(await exportPrivate(laptop.privateKey)));
  const loaded = await importPrivate(saved);
  const before = await deriveKeys(laptop.privateKey, phonePub, laptopPub, phonePub);
  const after = await deriveKeys(loaded, phonePub, laptopPub, phonePub);
  const onPhone = await deriveKeys(phone.privateKey, laptopPub, laptopPub, phonePub);
  assert.equal(after.pid, before.pid);
  const env = await seal(after.toPhone, { dir: 'to-phone', pid: after.pid, n: 1 }, 'kept');
  assert.deepEqual(await open(onPhone.toPhone, { dir: 'to-phone', pid: onPhone.pid, last: 0 }, env), { ok: true, value: 'kept', n: 1 });
  await assert.rejects(exportPrivate(phone.privateKey));
});

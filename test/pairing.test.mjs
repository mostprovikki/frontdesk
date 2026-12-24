// The pairing file on the laptop. Run: node --test test/pairing.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadPairing, savePairing, deletePairing } from '../src/pairing.mjs';
import { makeKeyPair, exportPublic, exportPrivate, deriveKeys, seal, open } from '../relay/web/seal.js';

async function values() {
  const laptop = await makeKeyPair({ extractable: true });
  const phone = await makeKeyPair();
  const laptopPublic = await exportPublic(laptop.publicKey), phonePublic = await exportPublic(phone.publicKey);
  const keys = await deriveKeys(phone.privateKey, laptopPublic, laptopPublic, phonePublic);
  return { phone: keys, v: { pid: keys.pid, laptopPrivate: await exportPrivate(laptop.privateKey), laptopPublic, phonePublic, pairedAt: 1 } };
}
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-pairing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('a saved pairing loads with keys that open what the phone seals, and the file is mode 600', async (t) => {
  const dir = tmp(t), { phone, v } = await values();
  assert.equal(await loadPairing(dir), null, 'nothing saved yet');
  savePairing(dir, v);
  assert.equal(fs.statSync(path.join(dir, 'pairing.json')).mode & 0o777, 0o600);
  const p = await loadPairing(dir);
  assert.equal(p.pid, v.pid);
  const env = await seal(phone.toLaptop, { dir: 'to-laptop', pid: p.pid, n: 5 }, { hello: 'x' });
  assert.deepEqual(await open(p.toLaptop, { dir: 'to-laptop', pid: p.pid, last: 0 }, env), { ok: true, value: { hello: 'x' }, n: 5 });
});

test('a deleted, damaged or mismatched pairing file loads as null', async (t) => {
  const dir = tmp(t), { v } = await values();
  savePairing(dir, v);
  deletePairing(dir);
  assert.equal(await loadPairing(dir), null);
  deletePairing(dir); // nothing there: not an error
  fs.writeFileSync(path.join(dir, 'pairing.json'), '{oops');
  assert.equal(await loadPairing(dir), null);
  savePairing(dir, { ...v, pid: 'another' });
  assert.equal(await loadPairing(dir), null, 'the pid must be the one the keys give');
});

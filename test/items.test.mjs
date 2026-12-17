// The item store and its answer rules. Run: node --test test/items.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createItems } from '../src/items.mjs';

function store(t, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-items-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'items.json');
  let clock = 1_000_000;
  const now = () => clock;
  const items = createItems({ file, now, ...opts });
  return { items, file, dir, now, tick: (ms) => { clock += ms; }, reload: () => createItems({ file, now, ...opts }) };
}

const DIALOG = {
  key: 'dialog:w1:p1', kind: 'dialog', source: { type: 'herdr', agentId: 'w1:p1', cwd: '/x' },
  title: 'Do you want to create a.txt?', detail: 'Create file', actions: ['dialog.allow', 'dialog.deny'],
  hash: 'h1', seq: 5, cls: 'normal',
};

test('open gives an id and a 32-hex code', (t) => {
  const { items } = store(t);
  const it = items.open(DIALOG);
  assert.match(it.id, /^[0-9a-f]{8,}$/);
  assert.match(it.code, /^[0-9a-f]{32}$/);
  assert.equal(it.state, 'open');
  assert.equal(it.created, 1_000_000);
  assert.deepEqual(it.actions, ['dialog.allow', 'dialog.deny']);
  assert.equal(items.get(it.id).id, it.id);
  assert.equal(items.byKey('dialog:w1:p1').id, it.id);
  assert.deepEqual(items.listOpen().map((i) => i.id), [it.id]);
});

test('a second open with the same key replaces the first', (t) => {
  const { items } = store(t);
  const first = items.open(DIALOG);
  const second = items.open({ ...DIALOG, hash: 'h2' });
  assert.equal(items.get(first.id).state, 'replaced');
  assert.notEqual(first.code, second.code);
  assert.notEqual(first.id, second.id);
  assert.equal(items.byKey(DIALOG.key).id, second.id);
  assert.equal(items.listOpen().length, 1);
});

test('check: unknown id 404, wrong code 403, unknown action 400', (t) => {
  const { items } = store(t);
  const it = items.open(DIALOG);
  assert.equal(items.check({ id: 'nope', action: 'dialog.allow', code: it.code }).status, 404);
  assert.equal(items.check({ id: it.id, action: 'dialog.allow', code: 'x'.repeat(32) }).status, 403);
  assert.equal(items.check({ id: it.id, action: 'dialog.allow', code: undefined }).status, 403);
  assert.equal(items.check({ id: it.id, action: 'session.reply', code: it.code }).status, 400);
  assert.equal(items.check({ id: it.id, action: 'merge', code: it.code }).status, 400);
  for (const r of [items.check({ id: 'nope', action: 'dialog.allow', code: it.code })]) assert.equal(r.ok, false);
});

test('check passes for the right code and an offered action', (t) => {
  const { items } = store(t);
  const it = items.open(DIALOG);
  const r = items.check({ id: it.id, action: 'dialog.deny', code: it.code });
  assert.equal(r.ok, true);
  assert.equal(r.item.id, it.id);
});

test('a closed item is 409', (t) => {
  const { items } = store(t);
  const it = items.open(DIALOG);
  items.close(it.id, 'answered', { ok: true, action: 'dialog.allow' });
  const r = items.check({ id: it.id, action: 'dialog.allow', code: it.code });
  assert.equal(r.status, 409);
  assert.equal(r.item.state, 'answered');
  assert.equal(items.get(it.id).answer, 'dialog.allow');
  assert.equal(items.get(it.id).closedAt, 1_000_000);
  assert.equal(items.byKey(DIALOG.key), null);
  // Closing again changes nothing.
  items.close(it.id, 'desk');
  assert.equal(items.get(it.id).state, 'answered');
});

test('a wrong code leaves the item open', (t) => {
  const { items } = store(t);
  const it = items.open(DIALOG);
  items.check({ id: it.id, action: 'dialog.allow', code: 'wrong' });
  assert.equal(items.get(it.id).state, 'open');
});

test('recent lists closed items, newest first', (t) => {
  const { items, tick } = store(t);
  const a = items.open(DIALOG);
  const b = items.open({ ...DIALOG, key: 'turn:w1:p2', kind: 'turn' });
  items.close(a.id, 'answered'); tick(1000);
  items.close(b.id, 'desk');
  assert.deepEqual(items.recent().map((i) => i.id), [b.id, a.id]);
  assert.equal(items.recent(1).length, 1);
});

test('items survive a reload from the file', (t) => {
  const { items, reload } = store(t);
  const it = items.open(DIALOG);
  const again = reload();
  assert.equal(again.get(it.id).code, it.code);
  assert.equal(again.check({ id: it.id, action: 'dialog.allow', code: it.code }).ok, true);
});

test('the file is mode 0600', (t) => {
  const { items, file } = store(t);
  items.open(DIALOG);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('a broken file starts empty and is kept beside as .bad-<time>', (t) => {
  const { file, dir, reload } = store(t);
  fs.writeFileSync(file, '{ not json');
  const items = reload();
  assert.deepEqual(items.listOpen(), []);
  const bad = fs.readdirSync(dir).filter((f) => f.startsWith('items.json.bad-'));
  assert.equal(bad.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, bad[0]), 'utf8'), '{ not json');
});

test('expire closes items older than a day', (t) => {
  const { items, tick } = store(t);
  const old = items.open(DIALOG);
  tick(86_400_000 - 1000);
  const young = items.open({ ...DIALOG, key: 'turn:w1:p2', kind: 'turn' });
  tick(2000);
  const gone = items.expire();
  assert.deepEqual(gone.map((i) => i.id), [old.id]);
  assert.equal(items.get(old.id).state, 'expired');
  assert.equal(items.get(young.id).state, 'open');
});

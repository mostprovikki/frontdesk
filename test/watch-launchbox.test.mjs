// The LaunchBox watcher against a fake LaunchBox. Run: node --test test/watch-launchbox.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLaunchBox } from '../src/launchbox.mjs';
import { createLaunchBoxWatcher } from '../src/watch-launchbox.mjs';
import { startLaunchBoxFake, inboxBody } from './fakes/launchbox-fake.mjs';

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-lbw-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'token'), 'tok');
  const fake = await startLaunchBoxFake(t);
  let handedBack = [], runs = [], waiting = [];
  fake.set('GET /api/v2/inbox', () => ({ body: inboxBody(handedBack, waiting) }));
  fake.set('GET /api/runs', () => ({ body: { runs } }));
  const lb = createLaunchBox({ url: fake.url, tokenFile: path.join(dir, 'token') });
  const watcher = createLaunchBoxWatcher({ lb, now: () => 0 });
  return { fake, lb, watcher, setRows: (h) => { handedBack = h; }, setRuns: (r) => { runs = r; }, setWaiting: (w) => { waiting = w; } };
}

// LaunchBox's shapes (lib/inbox.js after w47 and frontdesk Task 7): a handed-back row carries
// capped/until; a bead that also waits to merge sits once, under waiting, with its hand-back
// inside the waiting row.
const row = (beadId, extra = {}) => ({ kind: 'handed-back', projectId: 'p1', projectName: 'notes-site', beadId, title: `Fix ${beadId}`, runId: `r-${beadId}`, finishedAt: '2026-12-17T10:00:00Z', status: 'fail', reason: 'gates failed', capped: false, until: null, ...extra });
const waitRow = (beadId, handedBack = null) => ({
  projectId: 'p1', projectName: 'notes-site', branch: `scheduler/p1-abc--${beadId}`, beadId, title: `Fix ${beadId}`,
  ...(handedBack ? { handedBack: { kind: 'handed-back', runId: `r-${beadId}`, finishedAt: '2026-12-17T10:00:00Z', status: 'fail', reason: 'gates red on main', capped: false, until: null, ...handedBack } } : {}),
});
const run = (id, status, beadOutcome = null) => ({ id, jobId: 'nightly-backup', status, startedAt: 1, finishedAt: 2, exitCode: 1, beadOutcome });

test('the first tick reports nothing that was already there', async (t) => {
  const s = await setup(t);
  s.setRows([row('b-1')]);
  s.setRuns([run('r9', 'fail')]);
  assert.deepEqual(await s.watcher.tick(), []);
  assert.deepEqual(await s.watcher.tick(), []);
});

test('a new handed-back row gives one bead event', async (t) => {
  const s = await setup(t);
  await s.watcher.tick();
  s.setRows([row('b-2', { kind: 'stranded', reason: 'no completion marker' })]);
  const evs = await s.watcher.tick();
  assert.deepEqual(evs, [{
    type: 'bead', key: 'bead:p1:b-2:r-b-2', projectId: 'p1', projectName: 'notes-site', beadId: 'b-2', runId: 'r-b-2',
    title: 'Fix b-2', kind: 'stranded', status: 'fail', reason: 'no completion marker', capped: false, until: null,
  }]);
  assert.deepEqual(await s.watcher.tick(), []);
});

test('a row that leaves gives gone for its key', async (t) => {
  const s = await setup(t);
  await s.watcher.tick();
  s.setRows([row('b-2')]);
  await s.watcher.tick();
  s.setRows([]);
  assert.deepEqual(await s.watcher.tick(), [{ type: 'gone', key: 'bead:p1:b-2:r-b-2' }]);
});

test('a run that fails after the start gives one run event', async (t) => {
  const s = await setup(t);
  s.setRuns([run('r1', 'running')]);
  await s.watcher.tick();
  s.setRuns([run('r1', 'fail'), run('r2', 'timeout'), run('r3', 'success')]);
  const evs = await s.watcher.tick();
  assert.deepEqual(evs, [
    { type: 'run', key: 'run:r1', runId: 'r1', jobId: 'nightly-backup', status: 'fail' },
    { type: 'run', key: 'run:r2', runId: 'r2', jobId: 'nightly-backup', status: 'timeout' },
  ]);
  assert.deepEqual(await s.watcher.tick(), []);
});

test('a failed bead run gives no run event', async (t) => {
  const s = await setup(t);
  await s.watcher.tick();
  s.setRuns([run('r4', 'fail', 'handed-back')]);
  assert.deepEqual(await s.watcher.tick(), []);
});

test('LaunchBox down gives launchbox-down once, then launchbox-up', async (t) => {
  const s = await setup(t);
  await s.watcher.tick();
  s.fake.force({ status: 500, body: { error: 'boom' } });
  assert.deepEqual(await s.watcher.tick(), [{ type: 'launchbox-down' }]);
  assert.equal(s.watcher.down(), true);
  assert.deepEqual(await s.watcher.tick(), []);
  s.fake.force(null);
  s.setRows([row('b-5')]);
  const evs = await s.watcher.tick();
  assert.deepEqual(evs.map((e) => e.type), ['launchbox-up', 'bead']);
  assert.equal(s.watcher.down(), false);
});

test('LaunchBox down at the first tick still learns what was there when it returns', async (t) => {
  const s = await setup(t);
  s.fake.force({ status: 500, body: {} });
  assert.deepEqual(await s.watcher.tick(), [{ type: 'launchbox-down' }]);
  s.fake.force(null);
  s.setRows([row('b-1')]);
  assert.deepEqual(await s.watcher.tick(), [{ type: 'launchbox-up' }]);
});

test('after a restart, a row that has no item yet is reported', async (t) => {
  const s = await setup(t);
  const watcher = createLaunchBoxWatcher({ lb: s.lb, now: () => 0, known: (key) => key === 'bead:p1:b-1:r-b-1' });
  s.setRows([row('b-1'), row('b-2')]);
  const evs = await watcher.tick();
  assert.deepEqual(evs.map((e) => e.key), ['bead:p1:b-2:r-b-2']);
  assert.deepEqual(await watcher.tick(), []);
});

test('a branch that starts waiting to be merged gives a finished event; merged, it is gone', async (t) => {
  const s = await setup(t);
  await s.watcher.tick();
  const w = { projectId: 'p1', projectName: 'notes-site', branch: 'bead/b-3', beadId: 'b-3', title: 'Add the export button', ahead: 2, behind: 0 };
  s.setWaiting([w]);
  assert.deepEqual(await s.watcher.tick(), [{
    type: 'finished', key: 'merge:p1:bead/b-3', projectId: 'p1', projectName: 'notes-site', beadId: 'b-3', branch: 'bead/b-3', title: 'Add the export button',
  }]);
  assert.deepEqual(s.watcher.waiting().map((x) => x.branch), ['bead/b-3']);
  assert.ok(s.watcher.keys().has('merge:p1:bead/b-3'));
  s.setWaiting([]);
  assert.deepEqual(await s.watcher.tick(), [{ type: 'gone', key: 'merge:p1:bead/b-3' }]);
});

test('a bead event says whether the hand-back is capped, and until when', async (t) => {
  const s = await setup(t);
  await s.watcher.tick();
  s.setRows([row('b-6', { capped: true, until: '2026-12-19T10:00:00.000Z' })]);
  const [ev] = await s.watcher.tick();
  assert.equal(ev.capped, true);
  assert.equal(ev.until, '2026-12-19T10:00:00.000Z');
});

test('an older LaunchBox that says nothing about the cap gives capped null', async (t) => {
  const s = await setup(t);
  await s.watcher.tick();
  const { capped, until, ...old } = row('b-7');
  s.setRows([old]);
  const [ev] = await s.watcher.tick();
  assert.equal(ev.capped, null);
  assert.equal(ev.until, null);
});

test('a hand-back inside a waiting row gives a bead event and no finished one (w47)', async (t) => {
  const s = await setup(t);
  await s.watcher.tick();
  s.setWaiting([waitRow('b-5', { capped: true, until: '2026-12-19T10:00:00.000Z' })]);
  const evs = await s.watcher.tick();
  assert.deepEqual(evs.map((e) => e.type).sort(), ['bead']);
  const bead = evs.find((e) => e.type === 'bead');
  assert.deepEqual(bead, {
    type: 'bead', key: 'bead:p1:b-5:r-b-5', projectId: 'p1', projectName: 'notes-site', beadId: 'b-5', runId: 'r-b-5',
    title: 'Fix b-5', kind: 'handed-back', status: 'fail', reason: 'gates red on main', capped: true, until: '2026-12-19T10:00:00.000Z',
  });
  assert.deepEqual(await s.watcher.tick(), []);
  s.setWaiting([waitRow('b-5')]);
  assert.deepEqual((await s.watcher.tick()).map((e) => e.type).sort(), ['finished', 'gone'], 'a later run finished it');
});

test('a hand-back that moves into a waiting row keeps its key: no gone (w47 at a LaunchBox restart)', async (t) => {
  const s = await setup(t);
  await s.watcher.tick();
  s.setRows([row('b-8')]);
  await s.watcher.tick();
  s.setRows([]);
  s.setWaiting([waitRow('b-8', {})]);
  const evs = await s.watcher.tick();
  assert.equal(evs.filter((e) => e.type === 'gone').length, 0, JSON.stringify(evs));
  assert.ok(s.watcher.keys().has('bead:p1:b-8:r-b-8'));
});

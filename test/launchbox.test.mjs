// LaunchBox client against a fake LaunchBox. Run: node --test test/launchbox.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLaunchBox, LaunchBoxError } from '../src/launchbox.mjs';
import { startLaunchBoxFake, inboxBody } from './fakes/launchbox-fake.mjs';

function tokenFile(t, content = 'tok-123\n') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-lb-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'token');
  if (content !== null) fs.writeFileSync(file, content, { mode: 0o600 });
  return file;
}

test('every request carries the bearer token', async (t) => {
  const fake = await startLaunchBoxFake(t);
  fake.set('GET /api/v2/inbox', { body: inboxBody() });
  fake.set('GET /api/runs', { body: { runs: [] } });
  fake.set('GET /api/projects', { body: { projects: [] } });
  fake.set('GET /api/usage', { body: { ok: true } });
  fake.set('GET /api/jobs', { body: { jobs: [] } });
  const lb = createLaunchBox({ url: fake.url, tokenFile: tokenFile(t) });
  assert.deepEqual((await lb.inbox()).handedBack, []);
  await lb.runs({ status: 'fail', limit: 5 });
  await lb.projects();
  await lb.usage();
  assert.deepEqual((await lb.jobs()).jobs, []);
  assert.equal(fake.requests.length, 5);
  for (const r of fake.requests) assert.equal(r.headers.authorization, 'Bearer tok-123');
  assert.equal(fake.requests[1].path, '/api/runs?status=fail&limit=5');
});

test('a write carries the JSON content type', async (t) => {
  const fake = await startLaunchBoxFake(t);
  for (const k of ['POST /api/runs/r1/stop', 'POST /api/v2/projects/p1/beads/b-1/hold', 'PUT /api/pause']) fake.set(k, { body: { ok: true } });
  const lb = createLaunchBox({ url: fake.url, tokenFile: tokenFile(t) });
  await lb.stopRun('r1');
  await lb.holdBead('p1', 'b-1');
  await lb.pause('hold');
  assert.deepEqual(fake.requests.map((r) => `${r.method} ${r.path}`), ['POST /api/runs/r1/stop', 'POST /api/v2/projects/p1/beads/b-1/hold', 'PUT /api/pause']);
  for (const r of fake.requests) {
    assert.match(r.headers['content-type'], /^application\/json/);
    assert.equal(r.headers.authorization, 'Bearer tok-123');
  }
  assert.deepEqual(JSON.parse(fake.requests[2].body), { mode: 'hold' });
});

test('ids are path-encoded, never path syntax', async (t) => {
  const fake = await startLaunchBoxFake(t);
  const lb = createLaunchBox({ url: fake.url, tokenFile: tokenFile(t) });
  await assert.rejects(lb.stopRun('../projects/x'));
  assert.equal(fake.requests[0].path, '/api/runs/..%2Fprojects%2Fx/stop');
});

test('pause takes only off or hold', async (t) => {
  const fake = await startLaunchBoxFake(t);
  const lb = createLaunchBox({ url: fake.url, tokenFile: tokenFile(t) });
  await assert.rejects(lb.pause('hard'), /mode/);
  assert.equal(fake.requests.length, 0);
});

test('a missing token file is an error before any request', async (t) => {
  const fake = await startLaunchBoxFake(t);
  const lb = createLaunchBox({ url: fake.url, tokenFile: tokenFile(t, null) });
  await assert.rejects(lb.inbox(), (e) => e instanceof LaunchBoxError && /token/.test(e.message));
  const empty = createLaunchBox({ url: fake.url, tokenFile: tokenFile(t, '  \n') });
  await assert.rejects(empty.inbox(), LaunchBoxError);
  assert.equal(fake.requests.length, 0);
});

test('a 401 is LaunchBoxError with status 401', async (t) => {
  const fake = await startLaunchBoxFake(t);
  fake.force({ status: 401, body: { error: 'capability token required' } });
  const lb = createLaunchBox({ url: fake.url, tokenFile: tokenFile(t) });
  await assert.rejects(lb.inbox(), (e) => e instanceof LaunchBoxError && e.status === 401 && /capability/.test(e.message));
});

test('LaunchBox not running is LaunchBoxError with status 0', async (t) => {
  const fake = await startLaunchBoxFake(t);
  const url = fake.url;
  await fake.close();
  const lb = createLaunchBox({ url, tokenFile: tokenFile(t) });
  await assert.rejects(lb.inbox(), (e) => e instanceof LaunchBoxError && e.status === 0);
});

// The shapes below are LaunchBox's own: retryBead() and the hold routes in its server.js.
const RETRY = 'POST /api/v2/projects/p1/beads/b-1/retry';
const HELD_AT = '2026-12-19T10:00:00.000Z';

test('retryBead posts the run id to the retry-now route', async (t) => {
  const fake = await startLaunchBoxFake(t);
  const started = { ok: true, projectId: 'p1', beadId: 'b-1', runId: 'r2', jobId: 'j1', capOverridden: true };
  fake.set(RETRY, { body: started });
  const lb = createLaunchBox({ url: fake.url, tokenFile: tokenFile(t) });
  assert.deepEqual(await lb.retryBead('p1', 'b-1', 'r1'), started);
  assert.equal(`${fake.requests[0].method} ${fake.requests[0].path}`, RETRY);
  assert.deepEqual(JSON.parse(fake.requests[0].body), { runId: 'r1' });
});

test("a refusal carries LaunchBox's code and reason", async (t) => {
  const fake = await startLaunchBoxFake(t);
  const lb = createLaunchBox({ url: fake.url, tokenFile: tokenFile(t) });
  const refused = async () => { try { await lb.retryBead('p1', 'b-1', 'r1'); } catch (e) { return e; } return null; };
  fake.set(RETRY, { status: 409, body: { code: 'project-held', error: 'project is on hold since 2026-12-18T20:24:00.000Z' } });
  let e = await refused();
  assert.ok(e instanceof LaunchBoxError);
  assert.deepEqual([e.status, e.code, e.reason], [409, 'project-held', 'project is on hold since 2026-12-18T20:24:00.000Z']);
  fake.set(RETRY, { status: 503, body: { code: 'busy', error: 'project is busy' } });
  e = await refused();
  assert.deepEqual([e.status, e.code], [503, 'busy']);
  fake.set(RETRY, { status: 500, body: { error: 'boom' } });
  e = await refused();
  assert.deepEqual([e.status, e.code, e.reason], [500, null, 'boom']);
  await fake.close();
  e = await refused();
  assert.deepEqual([e.status, e.code, e.reason], [0, null, null]);
});

test('hold and lift call the project hold route, and a lift never sends atMac', async (t) => {
  const fake = await startLaunchBoxFake(t);
  const held = { ok: true, projectId: 'p1', heldAt: HELD_AT, phoneMayUnhold: false };
  const lifted = { ok: true, projectId: 'p1', heldAt: null, via: 'switch' };
  fake.set('POST /api/v2/projects/p1/hold', { body: held });
  fake.set('DELETE /api/v2/projects/p1/hold', { body: lifted });
  const lb = createLaunchBox({ url: fake.url, tokenFile: tokenFile(t) });
  assert.deepEqual(await lb.holdProject('p1'), held);
  assert.deepEqual(await lb.unholdProject('p1'), lifted);
  assert.equal(lb.unholdProject.length, 1);
  await lb.unholdProject('p1', { atMac: true });
  assert.deepEqual(fake.requests.map((r) => `${r.method} ${r.path}`), ['POST /api/v2/projects/p1/hold', 'DELETE /api/v2/projects/p1/hold', 'DELETE /api/v2/projects/p1/hold']);
  for (const r of fake.requests.slice(1)) assert.deepEqual(JSON.parse(r.body), {}, 'a lift sends an empty body');
});

test('a Mac-only hold refuses with its code', async (t) => {
  const fake = await startLaunchBoxFake(t);
  fake.set('DELETE /api/v2/projects/p1/hold', { status: 403, body: { error: 'this hold can be lifted only at the Mac', code: 'unhold-needs-mac' } });
  const lb = createLaunchBox({ url: fake.url, tokenFile: tokenFile(t) });
  await assert.rejects(lb.unholdProject('p1'), (e) => e instanceof LaunchBoxError && e.status === 403 && e.code === 'unhold-needs-mac');
});

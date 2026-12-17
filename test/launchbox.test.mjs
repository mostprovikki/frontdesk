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
  for (const k of ['POST /api/runs/r1/stop', 'POST /api/v2/projects/p1/beads/b-1/hold', 'POST /api/projects/p1/poll', 'PUT /api/pause']) fake.set(k, { body: { ok: true } });
  const lb = createLaunchBox({ url: fake.url, tokenFile: tokenFile(t) });
  await lb.stopRun('r1');
  await lb.holdBead('p1', 'b-1');
  await lb.pollProject('p1');
  await lb.pause('hold');
  assert.deepEqual(fake.requests.map((r) => `${r.method} ${r.path}`), ['POST /api/runs/r1/stop', 'POST /api/v2/projects/p1/beads/b-1/hold', 'POST /api/projects/p1/poll', 'PUT /api/pause']);
  for (const r of fake.requests) {
    assert.match(r.headers['content-type'], /^application\/json/);
    assert.equal(r.headers.authorization, 'Bearer tok-123');
  }
  assert.deepEqual(JSON.parse(fake.requests[3].body), { mode: 'hold' });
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

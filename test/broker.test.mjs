// The broker loop end to end on the Mac: a fake herdr, a fake LaunchBox, a real relay, a clock
// the test moves and a push that records. These are the spec's done-when items 1 to 7.
// Run: node --test test/broker.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../src/exec.mjs';
import { createHerdr } from '../src/herdr.mjs';
import { createHerdrWatcher } from '../src/watch-herdr.mjs';
import { createLaunchBox } from '../src/launchbox.mjs';
import { createLaunchBoxWatcher } from '../src/watch-launchbox.mjs';
import { createItems } from '../src/items.mjs';
import { createAudit } from '../src/audit.mjs';
import { createActions } from '../src/actions.mjs';
import { DEFAULT_POLICY } from '../src/policy.mjs';
import { createRelayClient } from '../src/relay-client.mjs';
import { createSpool } from '../src/spool.mjs';
import { createBroker } from '../src/broker.mjs';
import { createRelay } from '../relay/relay.mjs';
import { fakeHerdr, agentRow } from './fakes/herdr-fake.mjs';
import { startLaunchBoxFake, inboxBody, projectRow, projectsBody } from './fakes/launchbox-fake.mjs';

fs.chmodSync(new URL('./fakes/herdr-fake.mjs', import.meta.url), 0o755);
const pane = (name) => fs.readFileSync(new URL(`./fixtures/panes/${name}`, import.meta.url), 'utf8');
const DIALOG = pane('write-dialog-full.txt');
const PHONE = 'phone-token-for-tests';
const BROKER = 'broker-token-for-tests';
const T0 = new Date(2026, 11, 17, 10, 0).getTime();

async function setup(t, { idleSec = 600, policy = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-broker-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const proj = path.join(root, 'proj');
  const secret = path.join(root, 'secret-client-work');
  for (const d of [proj, secret, path.join(root, 'projects'), path.join(root, 'profile')]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(root, 'lbtoken'), 'tok');
  const dir = path.join(root, 'profile');
  const cfg = {
    profile: 'personal', dir, folders: [proj], projectsDir: path.join(root, 'projects'), publicUrl: 'https://fd.example.org',
    bark: { server: 'https://bark.example.org', deviceKey: 'k', encrypt: { key: '', iv: '' } },
    itemsFile: path.join(dir, 'items.json'), auditFile: path.join(dir, 'audit.log'), spoolDir: path.join(dir, 'spool'),
  };
  const pol = { ...DEFAULT_POLICY, ...policy };
  let clock = T0;
  const now = () => clock;

  const fake = fakeHerdr(t, { agents: [], panes: {} });
  const herdr = createHerdr({ bin: fake.bin, run: (c, a, o) => run(c, a, { ...o, env: fake.env }) });
  const herdrWatcher = createHerdrWatcher({ herdr, cfg, now, graceSec: pol.deskGraceSec, minWorkSec: pol.minWorkSec });

  const lbFake = await startLaunchBoxFake(t);
  let handedBack = [], runs = [], waiting = [];
  lbFake.set('GET /api/v2/inbox', () => ({ body: inboxBody(handedBack, waiting) }));
  lbFake.set('GET /api/runs', () => ({ body: { runs } }));
  lbFake.set('GET /api/projects', { body: { projects: [
    { id: 'p1', name: 'notes-site', path: proj, state: 'active', readyCount: 2, ready: { count: 2 }, leases: { held: 1 } },
    { id: 'p2', name: 'client-app', path: secret, state: 'active', readyCount: 1, ready: { count: 1 }, leases: { held: 0 } },
  ] } });
  lbFake.set('GET /api/jobs', { body: { jobs: [
    { id: 'nightly-backup', name: 'Nightly backup', cwd: proj },
    { id: 'client-sync', name: 'client payroll sync', cwd: secret },
  ] } });
  lbFake.set('GET /api/usage', { body: { ok: true, windows: { five_hour: { percent: 46 }, seven_day: { percent: 12 } } } });
  // LaunchBox's own answer shapes (server.js, lib/projects.js).
  lbFake.set('POST /api/v2/projects/p1/beads/b-1/hold', { body: { ok: true, projectId: 'p1', beadId: 'b-1', until: '2026-12-24T00:00:00Z' } });
  lbFake.set('POST /api/v2/projects/p1/beads/b-1/retry', { body: { ok: true, projectId: 'p1', beadId: 'b-1', runId: 'r3', jobId: 'j', capOverridden: false } });
  lbFake.set('PUT /api/pause', { body: { mode: 'hold' } });
  lbFake.set('GET /api/pause', { body: { mode: 'off', until: null, blocking: { schedule: false, manual: false }, stopping: [] } });
  const lb = createLaunchBox({ url: lbFake.url, tokenFile: path.join(root, 'lbtoken') });
  const items = createItems({ file: cfg.itemsFile, now });
  const lbWatcher = createLaunchBoxWatcher({ lb, now, known: (k) => items.seen(k) });

  const audit = createAudit({ file: cfg.auditFile, now });
  const mute = { until: 0 };
  const actions = createActions({ herdr, lb, items, cfg, mute, audit, now });

  const realRelay = createRelay({ phoneToken: PHONE, brokerToken: BROKER, now });
  await new Promise((r) => realRelay.server.listen(0, '127.0.0.1', r));
  t.after(() => realRelay.close());
  const relayUrl = `http://127.0.0.1:${realRelay.server.address().port}`;
  const client = createRelayClient({ url: relayUrl, token: BROKER });
  const net = { down: false, puts: [], pushDown: false, pushTries: 0 };
  const relay = {
    putSnapshot: async (s) => { if (net.down) throw Object.assign(new Error('down'), { status: 0 }); net.puts.push(s); return client.putSnapshot(s); },
    poll: async (since, wait) => { if (net.down) throw Object.assign(new Error('down'), { status: 0 }); return client.poll(since, wait); },
    newPairingCode: () => client.newPairingCode(),
  };
  const phone = async (method, p, body) => (await fetch(relayUrl + p, {
    method, headers: { authorization: `Bearer ${PHONE}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })).json();

  const pushes = [];
  const idle = { sec: idleSec };
  const spool = createSpool({ dir: cfg.spoolDir });
  const broker = createBroker({
    cfg, herdrWatcher, lbWatcher, lb, items, actions, policy: pol, mute, relay,
    push: async (p) => { net.pushTries++; if (net.pushDown) throw new Error('Bark answered 500'); pushes.push(p); }, idle: async () => { if (idle.delayMs) await new Promise((r) => setTimeout(r, idle.delayMs)); return idle.sec; }, spool, now, pollWaitMs: 0,
  });
  // A broker restart: new watchers and a new broker on the same files, relay, herdr and LaunchBox.
  const restart = () => {
    const w = createHerdrWatcher({ herdr, cfg, now, graceSec: pol.deskGraceSec, minWorkSec: pol.minWorkSec });
    const it = createItems({ file: cfg.itemsFile, now });
    const lw = createLaunchBoxWatcher({ lb, now, known: (k) => it.seen(k) });
    const ac = createActions({ herdr, lb, items: it, cfg, mute, audit, now });
    const b = createBroker({
      cfg, herdrWatcher: w, lbWatcher: lw, lb, items: it, actions: ac, policy: pol, mute, relay,
      push: async (p) => { net.pushTries++; if (net.pushDown) throw new Error('Bark answered 500'); pushes.push(p); }, idle: async () => idle.sec, spool, now, pollWaitMs: 0,
    });
    ctx.broker = b; ctx.items = it;
  };
  const setAgents = (rows, panes) => fake.setState({ agents: rows, panes: panes ?? fake.state.panes });
  const keys = () => fake.log().filter((a) => a[1] === 'send-keys');
  const prompts = () => fake.log().filter((a) => a[1] === 'prompt');
  const at = async (ms, kind = 'herdr') => { clock += ms; await ctx.broker.tick(kind); };
  const answer = (body) => phone('POST', '/api/answer', body);
  const ctx = {
    broker, items, restart, mute, pushes, idle, net, fake, lbFake, proj, secret, cfg, spool, keys, prompts, at, answer, phone, setAgents,
    setRows: (r) => { handedBack = r; }, setRuns: (r) => { runs = r; }, setWaiting: (w) => { waiting = w; }, now,
    blocked: (id = 'w1:p1', seq = 7, text = DIALOG) => setAgents([agentRow({ id, status: 'blocked', cwd: proj, seq })], { [id]: text }),
  };
  return ctx;
}

const openItems = (s) => s.broker.snapshot().items;

test('1. a blocked session gives one push after the grace, and a dialog item with allow and deny', async (t) => {
  const s = await setup(t);
  s.blocked();
  await s.at(0);
  await s.at(15_000);
  assert.equal(s.pushes.length, 0, 'nothing inside the grace');
  await s.at(5000);
  assert.equal(s.pushes.length, 1);
  const item = openItems(s)[0];
  assert.equal(item.kind, 'dialog');
  assert.equal(item.title, 'Do you want to create sample.txt?');
  assert.deepEqual(item.actions, ['dialog.allow', 'dialog.deny']);
  assert.match(item.detail, /Create file/);
  assert.deepEqual(s.pushes[0], { title: 'Test', body: `Test ${item.id}`, group: 'test', level: 'timeSensitive', url: `https://fd.example.org/#item=${item.id}` });
  await s.at(5000);
  await s.at(60_000, 'minute');
  assert.equal(s.pushes.length, 1, 'one push, not one per tick');
  const page = await s.phone('GET', '/api/state');
  assert.equal(page.items[0].id, item.id, 'the page sees the item');
});

test('1. allow reaches herdr as one key 1; deny as esc', async (t) => {
  for (const [action, key] of [['dialog.allow', '1'], ['dialog.deny', 'esc']]) {
    const s = await setup(t);
    s.blocked();
    await s.at(0); await s.at(20_000);
    const item = openItems(s)[0];
    await s.answer({ id: item.id, action, code: item.code });
    await s.broker.tick('relay');
    assert.deepEqual(s.keys(), [['agent', 'send-keys', 'w1:p1', key]], action);
    const snap = s.broker.snapshot();
    assert.equal(snap.items.length, 0);
    assert.equal(snap.recent[0].state, 'answered');
  }
});

test('2. a dialog that changed after the push is refused and shows as changed', async (t) => {
  const s = await setup(t);
  s.blocked();
  await s.at(0); await s.at(20_000);
  const item = openItems(s)[0];
  s.fake.update((st) => { st.panes['w1:p1'] = DIALOG.replaceAll('sample.txt', 'payroll.csv'); });
  await s.answer({ id: item.id, action: 'dialog.allow', code: item.code });
  await s.broker.tick('relay');
  assert.deepEqual(s.keys(), []);
  const recent = s.broker.snapshot().recent.find((r) => r.id === item.id);
  assert.equal(recent.state, 'changed');
  const page = await s.phone('GET', '/api/state');
  assert.equal(page.recent.find((r) => r.id === item.id).state, 'changed', 'the page says so');
});

test('3. answered at the desk inside the grace: no push', async (t) => {
  const s = await setup(t);
  s.blocked();
  await s.at(0); await s.at(10_000);
  s.setAgents([agentRow({ id: 'w1:p1', status: 'working', cwd: s.proj, seq: 8 })]);
  await s.at(5000); await s.at(30_000); await s.at(60_000, 'minute');
  assert.equal(s.pushes.length, 0);
  assert.equal(openItems(s).length, 0);
});

test('3. answered at the desk later: the item closes as desk', async (t) => {
  const s = await setup(t);
  s.blocked();
  await s.at(0); await s.at(20_000);
  const item = openItems(s)[0];
  s.setAgents([agentRow({ id: 'w1:p1', status: 'working', cwd: s.proj, seq: 8 })]);
  await s.at(5000);
  assert.equal(openItems(s).length, 0);
  assert.equal(s.broker.snapshot().recent.find((r) => r.id === item.id).state, 'desk');
});

test('4. a handed-back bead and a failed run give one push each; skip and retry reach LaunchBox', async (t) => {
  const s = await setup(t);
  await s.at(0, 'launchbox');
  // Capped (3 hand-backs in a row): pushed (D13). LaunchBox's shape after frontdesk Task 7.
  s.setRows([{ kind: 'handed-back', projectId: 'p1', projectName: 'notes-site', beadId: 'b-1', title: 'Fix the login', runId: 'r1', status: 'fail', reason: 'gates failed: password=hunter2', capped: true, until: '2026-12-19T10:00:00.000Z' }]);
  s.setRuns([{ id: 'r7', jobId: 'nightly-backup', status: 'timeout', beadOutcome: null }]);
  await s.at(30_000, 'launchbox');
  assert.equal(s.pushes.length, 2);
  const [bead, runItem] = [openItems(s).find((i) => i.kind === 'bead'), openItems(s).find((i) => i.kind === 'run')];
  assert.equal(bead.title, 'Handed back: Fix the login');
  assert.deepEqual(bead.actions, ['bead.retry', 'bead.skip']);
  assert.equal(bead.detail, 'gates failed: password=[hidden]');
  assert.equal(runItem.title, 'Run failed: Nightly backup');
  assert.deepEqual(runItem.actions, [], 'a failed run has finished: the card is a notice (owner, 2026-12-17)');
  await s.at(30_000, 'launchbox');
  assert.equal(s.pushes.length, 2, 'no second push');

  await s.answer({ id: bead.id, action: 'bead.skip', code: bead.code });
  await s.broker.tick('relay');
  assert.ok(s.lbFake.requests.some((r) => r.method === 'POST' && r.path === '/api/v2/projects/p1/beads/b-1/hold'));

  s.setRows([{ kind: 'handed-back', projectId: 'p1', projectName: 'notes-site', beadId: 'b-1', title: 'Fix the login', runId: 'r2', status: 'fail', reason: 'gates failed again', capped: true, until: '2026-12-19T10:00:00.000Z' }]);
  await s.at(30_000, 'launchbox');
  const again = openItems(s).find((i) => i.kind === 'bead');
  await s.answer({ id: again.id, action: 'bead.retry', code: again.code });
  await s.broker.tick('relay');
  const retried = s.lbFake.requests.find((r) => r.method === 'POST' && r.path === '/api/v2/projects/p1/beads/b-1/retry');
  assert.deepEqual(JSON.parse(retried.body), { runId: 'r2' }, 'the retry names the hand-back the card showed');
});

test('a handed-back row offers Retry now and Skip; a stranded row offers Skip only', async (t) => {
  const s = await setup(t);
  await s.at(0, 'launchbox');
  s.setRows([
    { kind: 'handed-back', projectId: 'p1', projectName: 'notes-site', beadId: 'b-1', title: 'Fix the login', runId: 'r1', status: 'fail', reason: 'gates failed', capped: true, until: '2026-12-19T10:00:00.000Z' },
    { kind: 'stranded', projectId: 'p1', projectName: 'notes-site', beadId: 'b-2', title: 'Move the cache', runId: 'r5', reason: 'no marker', capped: false, until: null },
  ]);
  await s.at(30_000, 'launchbox');
  const actionsOf = (title) => openItems(s).find((i) => i.title === `Handed back: ${title}`).actions;
  assert.deepEqual(actionsOf('Fix the login'), ['bead.retry', 'bead.skip']);
  assert.deepEqual(actionsOf('Move the cache'), ['bead.skip'], 'LaunchBox refuses a stranded retry: it stays a job for the Mac');
});

test('5. an agent outside the folders is in no snapshot and no push', async (t) => {
  const s = await setup(t);
  const marker = 'Do you want to create payroll-secret.txt?';
  const secretPane = DIALOG.replace('Do you want to create sample.txt?', marker);
  s.setAgents([
    agentRow({ id: 'w9:p9', status: 'blocked', cwd: s.secret, seq: 3 }),
    agentRow({ id: 'w8:p8', status: 'working', cwd: s.secret, seq: 3 }),
    agentRow({ id: 'w1:p1', status: 'blocked', cwd: s.proj, seq: 7 }),
  ], { 'w9:p9': secretPane, 'w8:p8': secretPane, 'w1:p1': DIALOG });
  await s.at(0); await s.at(0, 'launchbox'); await s.at(20_000);
  s.setAgents([
    agentRow({ id: 'w9:p9', status: 'blocked', cwd: s.secret, seq: 3 }),
    agentRow({ id: 'w8:p8', status: 'done', cwd: s.secret, seq: 4 }),
    agentRow({ id: 'w1:p1', status: 'blocked', cwd: s.proj, seq: 7 }),
  ]);
  await s.at(200_000); await s.at(60_000, 'minute');
  assert.equal(s.pushes.length, 1, 'only the profile agent');
  const all = JSON.stringify([s.net.puts, s.pushes, s.broker.snapshot(), fs.readFileSync(path.join(s.cfg.dir, 'snapshot.json'), 'utf8')]);
  for (const needle of ['secret-client-work', 'payroll-secret', 'w9:p9', 'w8:p8', 'client-app']) assert.ok(!all.includes(needle), needle);
  assert.ok(!s.fake.log().some((a) => a[1] === 'read' && (a[2] === 'w9:p9' || a[2] === 'w8:p8')), 'their panes were never read');
  assert.deepEqual(s.broker.snapshot().projects.map((p) => p.name), ['notes-site']);
});

test('6. a muted profile sends nothing; a low item goes only into the digest', async (t) => {
  const s = await setup(t);
  s.mute.until = T0 + 3600_000;
  s.blocked();
  await s.at(0); await s.at(20_000); await s.at(60_000, 'minute');
  assert.equal(s.pushes.length, 0, 'muted');
  assert.equal(openItems(s).length, 1, 'but the item is on the page');

  const q = await setup(t);
  q.setAgents([agentRow({ id: 'w1:p1', status: 'working', cwd: q.proj, seq: 3 })], { 'w1:p1': 'All done. Tests pass.\n' });
  await q.at(0);
  q.setAgents([agentRow({ id: 'w1:p1', status: 'done', cwd: q.proj, seq: 4 })]);
  await q.at(130_000);
  const low = openItems(q)[0];
  assert.equal(low.kind, 'turn');
  assert.equal(low.cls, 'low');
  assert.equal(low.title, 'proj: finished');
  assert.equal(q.pushes.length, 0, 'not pushed on its own');
  // 10:02 -> 13:00 is the next digest time.
  await q.at(new Date(2026, 11, 17, 12, 59).getTime() - q.now(), 'minute');
  assert.equal(q.pushes.length, 0);
  await q.at(60_000, 'minute');
  assert.equal(q.pushes.length, 1, 'one digest push');
  assert.notEqual(q.pushes[0].level, 'timeSensitive');
  await q.at(60_000, 'minute');
  assert.equal(q.pushes.length, 1, 'one digest, once');
});

test('7. a reply reaches an idle session; it is refused for a working or a blocked one', async (t) => {
  const s = await setup(t);
  s.setAgents([agentRow({ id: 'w1:p1', status: 'idle', cwd: s.proj, seq: 1 })]);
  await s.at(0);
  assert.deepEqual(s.broker.snapshot().agents.map((a) => [a.id, a.status]), [['w1:p1', 'idle']]);
  assert.equal(s.broker.snapshot().agents[0].seq, 1, 'the page gets the change counter to send back');
  await s.answer({ action: 'session.reply', agentId: 'w1:p1', agentSeq: 1, text: 'Keep the old API name.' });
  await s.broker.tick('relay');
  assert.deepEqual(s.prompts(), [['agent', 'prompt', 'w1:p1', 'Keep the old API name.']]);
  for (const status of ['working', 'blocked']) {
    s.setAgents([agentRow({ id: 'w1:p1', status, cwd: s.proj, seq: 2 })]);
    await s.answer({ action: 'session.reply', agentId: 'w1:p1', agentSeq: 2, text: 'again' });
    await s.broker.tick('relay');
    assert.equal(s.prompts().length, 1, status);
  }
});

test('a turn that ends with a question is pushed and can be answered', async (t) => {
  const s = await setup(t);
  s.setAgents([agentRow({ id: 'w1:p1', status: 'working', cwd: s.proj, seq: 3 })], { 'w1:p1': pane('finished-turn.txt') });
  await s.at(0);
  s.setAgents([agentRow({ id: 'w1:p1', status: 'done', cwd: s.proj, seq: 4 })]);
  await s.at(130_000);
  const item = openItems(s)[0];
  assert.equal(item.title, 'proj: asks you something');
  assert.equal(item.cls, 'normal');
  assert.match(item.detail, /Which number do you prefer\?/);
  assert.equal(s.pushes.length, 1);
  await s.answer({ id: item.id, code: item.code, action: 'session.reply', text: '3' });
  await s.broker.tick('relay');
  assert.deepEqual(s.prompts(), [['agent', 'prompt', 'w1:p1', '3']]);
});

test('a blocked session whose dialog has no tested shape gets a view-only item', async (t) => {
  const s = await setup(t);
  s.blocked('w1:p1', 7, 'Some other prompt\n❯ 1. Accept\n  2. Reject\n');
  await s.at(0); await s.at(20_000);
  const item = openItems(s)[0];
  assert.equal(item.kind, 'dialog');
  assert.deepEqual(item.actions, []);
  assert.equal(item.title, 'proj: waits at the desk');
  assert.equal(s.pushes.length, 1);
});

test('the owner at the desk delays a push by 120 s and drops it if the item closed', async (t) => {
  const s = await setup(t, { idleSec: 10 });
  s.blocked();
  await s.at(0); await s.at(20_000);
  assert.equal(s.pushes.length, 0);
  await s.at(100_000);
  assert.equal(s.pushes.length, 0);
  await s.at(25_000);
  assert.equal(s.pushes.length, 1, 'goes after the desk delay');

  const d = await setup(t, { idleSec: 10 });
  d.blocked();
  await d.at(0); await d.at(20_000); await d.at(60_000);
  d.setAgents([agentRow({ id: 'w1:p1', status: 'working', cwd: d.proj, seq: 8 })]);
  await d.at(5000); await d.at(120_000); await d.at(60_000, 'minute');
  assert.equal(d.pushes.length, 0, 'dropped: answered at the desk');
});

test('the 13th push in an hour is one "more items" push', async (t) => {
  const s = await setup(t);
  for (let i = 1; i <= 14; i++) {
    s.setAgents([agentRow({ id: `w1:p${i}`, status: 'blocked', cwd: s.proj, seq: 1 })], { [`w1:p${i}`]: DIALOG });
    await s.at(1000); await s.at(20_000);
  }
  assert.equal(openItems(s).length, 1, 'each agent replaced the last in this test, one is open');
  assert.equal(s.pushes.length, 13);
  assert.equal(s.pushes[12].body, 'Test more');
  assert.notEqual(s.pushes[11].body, 'Test more');
  // An hour later the 14th item, still open and never pushed, gets its "more items" push.
  await s.at(3600_000, 'minute');
  assert.equal(s.pushes.length, 14);
  assert.equal(s.pushes[13].body, 'Test more');
  s.setAgents([agentRow({ id: 'w2:p1', status: 'blocked', cwd: s.proj, seq: 1 })], { 'w2:p1': DIALOG });
  await s.at(1000); await s.at(20_000);
  assert.equal(s.pushes.length, 15, 'pushes go again');
  assert.match(s.pushes[14].body, /^Test [0-9a-f]{8}$/);
});

test('the relay down: items stay, the push goes, the snapshot is sent on return, no push twice', async (t) => {
  const s = await setup(t);
  s.net.down = true;
  s.blocked();
  await s.at(0); await s.at(20_000);
  assert.equal(s.pushes.length, 1, 'the push does not need the relay');
  await s.broker.tick('relay').catch(() => {});
  await s.at(5000); await s.at(60_000, 'minute'); await s.at(120_000, 'minute');
  assert.equal(openItems(s).length, 1);
  assert.equal((await s.phone('GET', '/api/state')).items, undefined, 'nothing reached the relay yet');
  s.net.down = false;
  await s.at(5000);
  const page = await s.phone('GET', '/api/state');
  assert.equal(page.items.length, 1, 'sent on return');
  assert.equal(s.pushes.length, 1, 'no push twice');
});

test('an answer that arrives late meets the guards', async (t) => {
  const s = await setup(t);
  s.blocked();
  await s.at(0); await s.at(20_000);
  const item = openItems(s)[0];
  s.net.down = true;
  await s.answer({ id: item.id, action: 'dialog.allow', code: item.code });
  // Meanwhile the owner answers at the desk and a new dialog comes up in the same session.
  s.blocked('w1:p1', 9, DIALOG);
  await s.at(5000);
  s.net.down = false;
  await s.broker.tick('relay');
  assert.deepEqual(s.keys(), [], 'the late allow did not land on the new dialog');
  assert.equal(s.items.get(item.id).state, 'desk');
});

test('herdr down shows in the snapshot and sends no key', async (t) => {
  const s = await setup(t);
  s.blocked();
  await s.at(0); await s.at(20_000);
  const item = openItems(s)[0];
  s.fake.update((st) => { st.down = true; });
  await s.at(5000);
  assert.equal(s.broker.snapshot().herdr, 'down');
  assert.equal((await s.phone('GET', '/api/state')).herdr, 'down');
  await s.answer({ id: item.id, action: 'dialog.allow', code: item.code });
  await s.broker.tick('relay');
  assert.deepEqual(s.keys(), []);
  assert.equal(s.items.get(item.id).state, 'open');
  s.fake.update((st) => { st.down = false; });
  await s.at(5000);
  assert.equal(s.broker.snapshot().herdr, 'ok');
});

test('a spooled mute silences the next push; a spooled note becomes an item', async (t) => {
  const s = await setup(t);
  s.spool.put({ type: 'note', cls: 'normal', title: 'Backup finished with warnings' });
  await s.at(0, 'minute');
  const note = openItems(s).find((i) => i.kind === 'note');
  assert.equal(note.title, 'Backup finished with warnings');
  assert.equal(s.pushes.length, 1);
  s.spool.put({ type: 'mute', minutes: 30 });
  s.blocked();
  await s.at(0); await s.at(20_000);
  assert.equal(s.pushes.length, 1, 'muted');
  assert.equal(s.broker.snapshot().muteUntil, T0 + 30 * 60_000);
  s.spool.put({ type: 'hold' });
  await s.at(0, 'minute');
  assert.equal(s.broker.snapshot().hold, true);
  assert.ok(s.lbFake.requests.some((r) => r.method === 'PUT' && r.path === '/api/pause' && JSON.parse(r.body).mode === 'hold'));
  s.spool.put({ type: 'resume' });
  await s.at(0, 'minute');
  assert.equal(s.broker.snapshot().hold, false);
  assert.equal(s.mute.until, 0);
  assert.ok(s.lbFake.requests.some((r) => r.method === 'PUT' && r.path === '/api/pause' && JSON.parse(r.body).mode === 'off'));
  assert.deepEqual(s.spool.take(), [], 'the spool is empty');
});

test('a snapshot goes out at least every 60 s, and to snapshot.json with mode 0600', async (t) => {
  const s = await setup(t);
  await s.at(0, 'minute');
  const n = s.net.puts.length;
  assert.ok(n >= 1);
  await s.at(30_000, 'minute');
  assert.equal(s.net.puts.length, n, 'nothing changed, not yet 60 s');
  await s.at(30_000, 'minute');
  assert.equal(s.net.puts.length, n + 1, 'the heartbeat');
  const file = path.join(s.cfg.dir, 'snapshot.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const k of ['laptopAt', 'herdr', 'launchbox', 'agents', 'projects', 'usage', 'items', 'recent', 'muteUntil']) assert.ok(k in snap, k);
  assert.equal(snap.laptopAt, s.now());
});

test('the snapshot shows projects and usage from LaunchBox', async (t) => {
  const s = await setup(t);
  await s.at(0, 'launchbox');
  const snap = s.broker.snapshot();
  assert.deepEqual(snap.projects, [{ id: 'p1', name: 'notes-site', state: 'active', running: 1, ready: 2, heldAt: null, phoneMayUnhold: false }]);
  assert.deepEqual(snap.usage, { fiveHour: 46, sevenDay: 12 });
  assert.equal(snap.launchbox, 'ok');
});

test('two ticks at the same time push an item once', async (t) => {
  const s = await setup(t);
  s.idle.sec = 600;
  s.idle.delayMs = 100; // reading the idle time takes a while: the ticks overlap
  const slow = s.broker;
  s.spool.put({ type: 'note', cls: 'normal', title: 'Disk almost full' });
  await Promise.all([slow.tick('minute'), slow.tick('herdr'), slow.tick('launchbox')]);
  assert.equal(s.pushes.length, 1);
});

test('with Bark encryption on, a push still says only Test and its id', async (t) => {
  const s = await setup(t);
  s.cfg.bark.encrypt = { key: '1234567890123456', iv: '1111111111111111' };
  s.blocked();
  await s.at(0); await s.at(20_000);
  const item = openItems(s)[0];
  assert.deepEqual(s.pushes[0], { title: 'Test', body: `Test ${item.id}`, group: 'test', level: 'timeSensitive', url: `https://fd.example.org/#item=${item.id}` });
  assert.ok(!JSON.stringify(s.pushes).includes('sample.txt'));
});

test('a dialog whose block had to be masked offers no buttons', async (t) => {
  const s = await setup(t);
  s.blocked('w1:p1', 7, DIALOG.replace('  1 sample', '  1 password=hunter2'));
  await s.at(0); await s.at(20_000);
  const item = openItems(s)[0];
  assert.match(item.detail, /password=\[hidden\]/);
  assert.deepEqual(item.actions, [], 'the owner would approve what they cannot see');
});

test('a dialog that acts on a path shows the path and keeps its buttons', async (t) => {
  const s = await setup(t);
  s.blocked('w1:p1', 7, DIALOG.replace('  1 sample', '  1 /Users/jane-doe/mydevelopment/frontdesk/relay/data'));
  await s.at(0); await s.at(20_000);
  const item = openItems(s)[0];
  assert.match(item.detail, /\/Users\/jane-doe\/mydevelopment\/frontdesk\/relay\/data/);
  assert.deepEqual(item.actions, ['dialog.allow', 'dialog.deny']);
});

test('the snapshot says how each answer ended, so the page can show a refusal', async (t) => {
  const s = await setup(t);
  s.setAgents([agentRow({ id: 'w1:p1', status: 'working', cwd: s.proj, seq: 3 })]);
  await s.at(0);
  const { seq } = await s.answer({ action: 'session.reply', agentId: 'w1:p1', agentSeq: 3, text: 'go on' });
  await s.broker.tick('relay');
  const a = s.broker.snapshot().answers.find((x) => x.seq === seq);
  assert.deepEqual({ ok: a.ok, status: a.status, error: a.error }, { ok: false, status: 409, error: 'the session is working' });
  const page = await s.phone('GET', '/api/state');
  assert.equal(page.answers.find((x) => x.seq === seq).status, 409);
});

const beadRow = (projectId, beadId, title) => ({ kind: 'handed-back', projectId, projectName: projectId, beadId, title, runId: `r-${beadId}`, status: 'fail', reason: 'gates failed' });

test('a bead waits until its project is known; one outside the folders never becomes an item', async (t) => {
  const s = await setup(t);
  const projects = { body: { projects: [
    { id: 'p1', name: 'notes-site', path: s.proj, state: 'active', readyCount: 0, leases: { held: 0 } },
    { id: 'p2', name: 'client-app', path: s.secret, state: 'active', readyCount: 0, leases: { held: 0 } },
  ] } };
  s.lbFake.set('GET /api/projects', { status: 500, body: { error: 'busy' } });
  await s.at(0, 'launchbox');
  s.setRows([beadRow('p1', 'b-1', 'Fix the login'), beadRow('p2', 'b-9', 'client secret roadmap')]);
  await s.at(30_000, 'launchbox');
  assert.equal(openItems(s).length, 0, 'no project list yet: nothing is shown');
  assert.equal(s.pushes.length, 0);
  s.lbFake.set('GET /api/projects', projects);
  await s.at(30_000, 'launchbox');
  assert.deepEqual(openItems(s).map((i) => i.title), ['Handed back: Fix the login']);
  assert.equal(s.pushes.length, 1);
  await s.at(30_000, 'launchbox');
  const all = JSON.stringify([s.broker.snapshot(), s.net.puts, s.pushes]);
  assert.ok(!all.includes('client secret roadmap'));
});

test('a restart keeps a still-blocked dialog and does not push it again', async (t) => {
  const s = await setup(t);
  s.blocked();
  await s.at(0); await s.at(20_000);
  const before = openItems(s)[0];
  assert.equal(s.pushes.length, 1);
  s.restart();
  await s.at(5000); await s.at(20_000); await s.at(60_000, 'minute');
  assert.equal(s.pushes.length, 1, 'no second push');
  assert.deepEqual(openItems(s).map((i) => i.id), [before.id], 'the same item, with the same code');
});

test('a restart closes items whose session is gone and beads that left the inbox', async (t) => {
  const s = await setup(t);
  s.blocked();
  await s.at(0); await s.at(0, 'launchbox'); await s.at(20_000);
  s.setRows([beadRow('p1', 'b-1', 'Fix the login')]);
  await s.at(30_000, 'launchbox');
  assert.equal(openItems(s).length, 2);
  s.restart();
  s.setAgents([]);
  s.setRows([]);
  await s.at(5000); await s.at(0, 'launchbox');
  assert.equal(openItems(s).length, 0);
  assert.deepEqual(s.broker.snapshot().recent.map((r) => r.state), ['desk', 'desk']);
});

test('a push that fails is shown, retried with backoff, and sent once when Bark is back', async (t) => {
  const s = await setup(t);
  s.net.pushDown = true;
  s.blocked();
  await s.at(0); await s.at(20_000);
  assert.equal(s.pushes.length, 0);
  assert.equal(s.net.pushTries, 1);
  const snap = s.broker.snapshot();
  assert.equal(snap.pushFailingSince, s.now());
  assert.match(snap.pushError, /Bark answered 500/);
  assert.equal((await s.phone('GET', '/api/state')).pushFailingSince, s.now(), 'the page is told');
  await s.at(5000); await s.at(5000);
  assert.equal(s.net.pushTries, 1, 'no retry inside the 30 s backoff');
  await s.at(25_000);
  assert.equal(s.net.pushTries, 2, 'a retry after the backoff');
  s.net.pushDown = false;
  await s.at(60_000);
  assert.equal(s.pushes.length, 1, 'sent once Bark is back');
  assert.equal(s.broker.snapshot().pushFailingSince, null);
  await s.at(60_000, 'minute');
  assert.equal(s.pushes.length, 1, 'and only once');
});

test('when a mute ends, what waited during it gets one push', async (t) => {
  const s = await setup(t);
  s.mute.until = T0 + 3600_000;
  await s.at(600_000, 'minute');
  s.blocked();
  await s.at(0); await s.at(20_000);
  s.spool.put({ type: 'note', cls: 'low', title: 'A low note during the mute' });
  await s.at(60_000, 'minute');
  assert.equal(s.pushes.length, 0, 'silent during the mute');
  await s.at(3000_000, 'minute');
  assert.equal(s.pushes.length, 1, 'one push when the mute ends');
  assert.equal(s.pushes[0].body, 'Test waited');
  await s.at(60_000, 'minute'); await s.at(5000);
  assert.equal(s.pushes.length, 1, 'and only one');
});

test('a restart raises a bead handed back while the broker was down', async (t) => {
  const s = await setup(t);
  s.spool.put({ type: 'note', cls: 'low', title: 'so the item store exists' });
  await s.at(0, 'launchbox');
  s.restart();
  s.setRows([beadRow('p1', 'b-1', 'Fix the login')]);
  await s.at(5000, 'launchbox');
  assert.deepEqual(openItems(s).filter((i) => i.kind === 'bead').map((i) => i.title), ['Handed back: Fix the login']);
  assert.equal(s.pushes.length, 1);
  s.restart();
  await s.at(5000, 'launchbox');
  assert.equal(openItems(s).filter((i) => i.kind === 'bead').length, 1, 'not raised twice');
  assert.equal(s.pushes.length, 1);
});

test('a restart keeps a push that was waiting for the desk delay', async (t) => {
  const s = await setup(t, { idleSec: 10 });
  s.blocked();
  await s.at(0); await s.at(20_000);
  assert.equal(s.pushes.length, 0, 'the owner is at the desk');
  s.restart();
  await s.at(5000); await s.at(60_000); await s.at(60_000);
  assert.equal(s.pushes.length, 1, 'pushed after the desk delay, even across the restart');
});

test('the policy file sets each kind\'s class', async (t) => {
  const s = await setup(t, { policy: { classes: { ...DEFAULT_POLICY.classes, run: 'low', dialog: 'low' } } });
  await s.at(0, 'launchbox');
  s.setRuns([{ id: 'r7', jobId: 'nightly-backup', status: 'timeout', beadOutcome: null }]);
  await s.at(30_000, 'launchbox');
  s.blocked();
  await s.at(0); await s.at(20_000);
  assert.deepEqual(openItems(s).map((i) => i.cls).sort(), ['low', 'low']);
  assert.equal(s.pushes.length, 0, 'low items wait for the digest');
});

test('an answer older than 10 minutes is refused and the page is told', async (t) => {
  const s = await setup(t);
  s.setAgents([agentRow({ id: 'w1:p1', status: 'idle', cwd: s.proj, seq: 1 })]);
  await s.at(0);
  s.net.down = true;
  const { seq } = await s.answer({ action: 'policy.mute', minutes: 60 });
  await s.answer({ action: 'session.reply', agentId: 'w1:p1', agentSeq: 1, text: 'from long ago' });
  await s.at(11 * 60_000, 'minute');
  s.net.down = false;
  await s.broker.tick('relay');
  assert.equal(s.mute.until, 0, 'the old mute did not start now');
  assert.deepEqual(s.prompts(), [], 'the old reply was not sent');
  const a = s.broker.snapshot().answers.find((x) => x.seq === seq);
  assert.equal(a.status, 410);
  assert.match(a.error, /older than 10 minutes/);
});

test('a failed run outside the profile folders makes no item; one inside waits for the job list', async (t) => {
  const s = await setup(t);
  s.lbFake.set('GET /api/jobs', { status: 500, body: {} });
  await s.at(0, 'launchbox');
  s.setRuns([
    { id: 'r7', jobId: 'nightly-backup', status: 'fail', beadOutcome: null },
    { id: 'r8', jobId: 'client-sync', status: 'timeout', beadOutcome: null },
  ]);
  await s.at(30_000, 'launchbox');
  assert.equal(openItems(s).length, 0, 'no job list yet');
  s.lbFake.set('GET /api/jobs', { body: { jobs: [{ id: 'nightly-backup', name: 'Nightly backup', cwd: s.proj }, { id: 'client-sync', name: 'client payroll sync', cwd: s.secret }] } });
  await s.at(30_000, 'launchbox');
  assert.deepEqual(openItems(s).map((i) => i.title), ['Run failed: Nightly backup']);
  assert.equal(s.pushes.length, 1);
  assert.ok(!JSON.stringify([s.broker.snapshot(), s.net.puts]).includes('client'), 'nothing of the outside job');
});

test('a dialog blocked for more than a day stays open while its session still waits', async (t) => {
  const s = await setup(t);
  s.blocked();
  await s.at(0); await s.at(20_000);
  const item = openItems(s)[0];
  await s.at(25 * 3600_000, 'minute'); await s.at(5000);
  assert.deepEqual(openItems(s).map((i) => i.id), [item.id], 'not expired while still blocked');
  assert.equal(s.pushes.length, 1);
  s.spool.put({ type: 'note', cls: 'low', title: 'a note' });
  await s.at(0, 'minute');
  await s.at(25 * 3600_000, 'minute');
  assert.ok(!openItems(s).some((i) => i.kind === 'note'), 'a note still expires after a day');
});

test('resume lifts only a LaunchBox pause that frontdesk set, and the snapshot shows the pause', async (t) => {
  const s = await setup(t);
  s.lbFake.set('GET /api/pause', { body: { mode: 'hard', until: null, blocking: { schedule: true, manual: true }, stopping: [] } });
  await s.at(0, 'launchbox');
  assert.equal(s.broker.snapshot().launchboxPause, 'hard');
  assert.equal((await s.phone('GET', '/api/state')).launchboxPause, 'hard', 'the page is told');
  s.spool.put({ type: 'resume' });
  await s.at(0, 'minute');
  const puts = () => s.lbFake.requests.filter((r) => r.method === 'PUT' && r.path === '/api/pause').map((r) => JSON.parse(r.body).mode);
  assert.deepEqual(puts(), [], 'a pause set at the Mac is left alone');
  s.spool.put({ type: 'hold' });
  await s.at(0, 'minute');
  s.restart();
  s.spool.put({ type: 'resume' });
  await s.at(0, 'minute');
  assert.deepEqual(puts(), ['hold', 'off'], 'its own hold is lifted, even after a restart');
});

test('a finished bead is a low notice for the digest, and the snapshot lists what waits to be merged', async (t) => {
  const s = await setup(t);
  await s.at(0, 'launchbox');
  s.setWaiting([
    { projectId: 'p1', projectName: 'notes-site', branch: 'bead/b-3', beadId: 'b-3', title: 'Add the export button' },
    { projectId: 'p2', projectName: 'client-app', branch: 'bead/b-9', beadId: 'b-9', title: 'client secret roadmap' },
  ]);
  await s.at(30_000, 'launchbox');
  const item = openItems(s).find((i) => i.kind === 'bead');
  assert.equal(item.title, 'Finished: Add the export button');
  assert.equal(item.cls, 'low');
  assert.deepEqual(item.actions, [], 'merging stays at the Mac');
  assert.equal(s.pushes.length, 0, 'low: only in the digest');
  assert.deepEqual(s.broker.snapshot().waiting, [{ projectName: 'notes-site', branch: 'bead/b-3', title: 'Add the export button' }]);
  assert.ok(!JSON.stringify(s.broker.snapshot()).includes('client secret roadmap'));
  s.setWaiting([]);
  await s.at(30_000, 'launchbox');
  assert.ok(!openItems(s).some((i) => i.kind === 'bead'), 'merged at the Mac: the notice closes');
});

test('an uncapped hand-back shows on the page and is never pushed (D13)', async (t) => {
  const s = await setup(t);
  await s.at(0, 'launchbox');
  s.setRows([{ kind: 'handed-back', projectId: 'p1', projectName: 'notes-site', beadId: 'b-3', title: 'Tidy', runId: 'r3', status: 'fail', reason: 'gates failed', capped: false, until: null }]);
  await s.at(30_000, 'launchbox');
  await s.at(200_000, 'minute');
  const bead = openItems(s).find((i) => i.kind === 'bead');
  assert.ok(bead, 'the card is on the page');
  assert.equal(s.pushes.length, 0, 'LaunchBox retries it by itself within a minute');
});

test('a hand-back that moves into a waiting row keeps its card (w47)', async (t) => {
  const s = await setup(t);
  await s.at(0, 'launchbox');
  const hb = { kind: 'handed-back', runId: 'r4', finishedAt: '2026-12-17T10:00:00Z', status: 'fail', reason: 'gates red on main', capped: true, until: '2026-12-19T10:00:00.000Z' };
  s.setRows([{ projectId: 'p1', projectName: 'notes-site', beadId: 'b-4', title: 'Fix b-4', ...hb }]);
  await s.at(30_000, 'launchbox');
  const card = openItems(s).find((i) => i.kind === 'bead');
  assert.ok(card);
  s.setRows([]);
  s.setWaiting([{ projectId: 'p1', projectName: 'notes-site', branch: 'scheduler/p1-abc--b-4', beadId: 'b-4', title: 'Fix b-4', handedBack: hb }]);
  await s.at(30_000, 'launchbox');
  assert.equal(s.items.get(card.id).state, 'open', 'still handed back, now also waiting to merge');
  s.restart();
  await s.at(30_000, 'launchbox');
  assert.equal(s.items.get(card.id).state, 'open', 'and after a broker restart');
});

// ---- Hold and Lift hold from the phone (the project hold routes in LaunchBox's server.js).
const HELD_AT = '2026-12-19T09:10:00.000Z';
const HOLD_P1 = 'POST /api/v2/projects/p1/hold';
// LaunchBox as it behaves: once held, the project list shows the hold.
function holdable(s) {
  const rows = (heldAt) => ({ body: projectsBody([projectRow({ id: 'p1', name: 'notes-site', path: s.proj, heldAt, held: 1, readyCount: 2 })]) });
  s.lbFake.set('GET /api/projects', rows(null));
  s.lbFake.set(HOLD_P1, () => { s.lbFake.set('GET /api/projects', rows(HELD_AT)); return { body: { ok: true, projectId: 'p1', heldAt: HELD_AT, phoneMayUnhold: false } }; });
}
const holds = (s) => s.lbFake.requests.filter((r) => `${r.method} ${r.path}` === HOLD_P1).length;

test('the snapshot carries heldAt and phoneMayUnhold, for in-profile projects only', async (t) => {
  const s = await setup(t);
  s.lbFake.set('GET /api/projects', { body: projectsBody([
    projectRow({ id: 'p1', name: 'notes-site', path: s.proj, heldAt: HELD_AT, phoneMayUnhold: true, held: 1, readyCount: 2 }),
    projectRow({ id: 'p2', name: 'client-app', path: s.secret, heldAt: HELD_AT, phoneMayUnhold: true }),
  ]) });
  await s.at(0, 'launchbox');
  assert.deepEqual(s.broker.snapshot().projects, [{ id: 'p1', name: 'notes-site', state: 'active', running: 1, ready: 2, heldAt: HELD_AT, phoneMayUnhold: true }]);
});

test('a Hold from the phone reaches LaunchBox, and the next snapshot shows the hold at once', async (t) => {
  const s = await setup(t);
  holdable(s);
  await s.at(0, 'launchbox');
  assert.equal(s.broker.snapshot().projects[0].heldAt, null);
  const { seq } = await s.answer({ action: 'project.hold', projectId: 'p1', heldAt: null });
  await s.broker.tick('relay');
  assert.equal(s.broker.snapshot().answers.find((a) => a.seq === seq).status, 200);
  assert.equal(holds(s), 1);
  assert.equal(s.broker.snapshot().projects[0].heldAt, HELD_AT, 'no LaunchBox tick was needed');
});

test('two Holds in one poll: the first holds, the second is already on hold', async (t) => {
  const s = await setup(t);
  holdable(s);
  await s.at(0, 'launchbox');
  await s.answer({ action: 'project.hold', projectId: 'p1', heldAt: null });
  await s.answer({ action: 'project.hold', projectId: 'p1', heldAt: null });
  await s.broker.tick('relay');
  assert.deepEqual(s.broker.snapshot().answers.slice(-2).map((a) => [a.status, a.error]), [[200, null], [409, 'the project is already on hold']]);
  assert.equal(holds(s), 1);
});

test('a Hold older than 10 minutes is not acted on', async (t) => {
  const s = await setup(t);
  holdable(s);
  await s.at(0, 'launchbox');
  s.net.down = true;
  const { seq } = await s.answer({ action: 'project.hold', projectId: 'p1', heldAt: null });
  await s.at(11 * 60_000, 'minute');
  s.net.down = false;
  await s.broker.tick('relay');
  assert.equal(s.broker.snapshot().answers.find((a) => a.seq === seq).status, 410);
  assert.equal(holds(s), 0);
});


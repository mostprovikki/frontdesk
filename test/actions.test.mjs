// The fixed actions and their guards. Run: node --test test/actions.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../src/exec.mjs';
import { createHerdr } from '../src/herdr.mjs';
import { parseDialog } from '../src/dialog.mjs';
import { createItems } from '../src/items.mjs';
import { createLaunchBox } from '../src/launchbox.mjs';
import { createAudit } from '../src/audit.mjs';
import { createActions, ACTIONS } from '../src/actions.mjs';
import { fakeHerdr, agentRow } from './fakes/herdr-fake.mjs';
import { startLaunchBoxFake, inboxBody } from './fakes/launchbox-fake.mjs';

fs.chmodSync(new URL('./fakes/herdr-fake.mjs', import.meta.url), 0o755);
const pane = (name) => fs.readFileSync(new URL(`./fixtures/panes/${name}`, import.meta.url), 'utf8');
const DIALOG_PANE = pane('write-dialog-full.txt');

async function setup(t, { status = 'blocked', seq = 7, paneText = DIALOG_PANE } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-actions-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const proj = path.join(root, 'proj');
  const other = path.join(root, 'other');
  fs.mkdirSync(proj); fs.mkdirSync(other);
  fs.writeFileSync(path.join(root, 'lbtoken'), 'tok');
  const fake = fakeHerdr(t, { agents: [agentRow({ id: 'w1:p1', status, cwd: proj, seq })], panes: { 'w1:p1': paneText } });
  const herdr = createHerdr({ bin: fake.bin, run: (c, a, o) => run(c, a, { ...o, env: fake.env }) });
  const lbFake = await startLaunchBoxFake(t);
  // LaunchBox's own shapes: the bead is handed back; a poll reports what it started.
  lbFake.set('GET /api/v2/inbox', { body: inboxBody([{ kind: 'handed-back', projectId: 'p1', projectName: 'p', beadId: 'b-1', title: 'Fix', runId: 'r1', status: 'fail', reason: 'gates failed' }]) });
  const lb = createLaunchBox({ url: lbFake.url, tokenFile: path.join(root, 'lbtoken') });
  let clock = 5_000_000;
  const now = () => clock;
  const items = createItems({ file: path.join(root, 'items.json'), now });
  const auditFile = path.join(root, 'audit.log');
  const audit = createAudit({ file: auditFile, now });
  const mute = { until: 0 };
  const cfg = { folders: [proj] };
  const actions = createActions({ herdr, lb, items, cfg, mute, audit, now });
  const d = parseDialog(DIALOG_PANE);
  const dialogItem = () => items.open({
    key: 'dialog:w1:p1', kind: 'dialog', source: { type: 'herdr', agentId: 'w1:p1', cwd: proj },
    title: d.question, detail: d.block, actions: ['dialog.allow', 'dialog.deny'], hash: d.hash, seq: 7, cls: 'normal',
  });
  const turnItem = () => items.open({
    key: 'turn:w1:p1', kind: 'turn', source: { type: 'herdr', agentId: 'w1:p1', cwd: proj, question: true },
    title: 'proj: asks you something', detail: 'Which?', actions: ['session.reply'], seq: 7, cls: 'normal',
  });
  const beadItem = () => items.open({
    key: 'bead:p1:b-1:r1', kind: 'bead', source: { type: 'launchbox', projectId: 'p1', beadId: 'b-1', runId: 'r1' },
    title: 'Handed back: Fix b-1', actions: ['bead.retry', 'bead.skip'], cls: 'normal',
  });
  const runItem = () => items.open({
    key: 'run:r9', kind: 'run', source: { type: 'launchbox', runId: 'r9' }, title: 'Run failed: nightly', actions: ['run.stop'], cls: 'normal',
  });
  const keys = () => fake.log().filter((a) => a[1] === 'send-keys');
  const prompts = () => fake.log().filter((a) => a[1] === 'prompt');
  const auditLines = () => (fs.existsSync(auditFile) ? fs.readFileSync(auditFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const setAgent = (extra) => fake.update((st) => { Object.assign(st.agents[0], extra); });
  return { fake, lbFake, items, actions, mute, proj, other, dialogItem, turnItem, beadItem, runItem, keys, prompts, auditLines, auditFile, setAgent, tick: (ms) => { clock += ms; } };
}

test('the action list is fixed', () => {
  assert.deepEqual([...ACTIONS].sort(), ['bead.retry', 'bead.skip', 'dialog.allow', 'dialog.deny', 'policy.mute', 'policy.resume', 'run.stop', 'session.reply']);
});

test('allow sends exactly one key, 1', async (t) => {
  const s = await setup(t);
  const it = s.dialogItem();
  const r = await s.actions.perform({ id: it.id, action: 'dialog.allow', code: it.code });
  assert.equal(r.ok, true);
  assert.equal(r.status, 200);
  assert.deepEqual(s.keys(), [['agent', 'send-keys', 'w1:p1', '1']]);
  assert.equal(s.items.get(it.id).state, 'answered');
  assert.equal(s.items.get(it.id).answer, 'dialog.allow');
});

test('deny sends exactly one key, esc', async (t) => {
  const s = await setup(t);
  const it = s.dialogItem();
  const r = await s.actions.perform({ id: it.id, action: 'dialog.deny', code: it.code });
  assert.equal(r.ok, true);
  assert.deepEqual(s.keys(), [['agent', 'send-keys', 'w1:p1', 'esc']]);
});

test('a second answer to the same dialog is 409 and sends nothing', async (t) => {
  const s = await setup(t);
  const it = s.dialogItem();
  await s.actions.perform({ id: it.id, action: 'dialog.allow', code: it.code });
  const again = await s.actions.perform({ id: it.id, action: 'dialog.deny', code: it.code });
  assert.equal(again.status, 409);
  assert.equal(s.keys().length, 1);
});

test('a wrong code makes no herdr call at all', async (t) => {
  const s = await setup(t);
  const it = s.dialogItem();
  const r = await s.actions.perform({ id: it.id, action: 'dialog.allow', code: '0'.repeat(32) });
  assert.equal(r.status, 403);
  assert.deepEqual(s.fake.log(), []);
  assert.equal((await s.actions.perform({ id: 'nope', action: 'dialog.allow', code: it.code })).status, 404);
  assert.deepEqual(s.fake.log(), []);
  assert.equal(s.items.get(it.id).state, 'open');
});

test('allow on a session no longer blocked closes the item as desk and sends no key', async (t) => {
  const s = await setup(t);
  const it = s.dialogItem();
  s.setAgent({ agent_status: 'idle' }); // the pane still shows the old dialog text
  const r = await s.actions.perform({ id: it.id, action: 'dialog.allow', code: it.code });
  assert.equal(r.status, 409);
  assert.equal(s.items.get(it.id).state, 'desk');
  assert.deepEqual(s.keys(), []);
});

test('allow on a session that went away closes the item as desk', async (t) => {
  const s = await setup(t);
  const it = s.dialogItem();
  s.fake.update((st) => { st.agents = []; });
  assert.equal((await s.actions.perform({ id: it.id, action: 'dialog.allow', code: it.code })).status, 409);
  assert.equal(s.items.get(it.id).state, 'desk');
  assert.deepEqual(s.keys(), []);
});

test('a different change counter closes the item as changed and sends no key', async (t) => {
  const s = await setup(t);
  const it = s.dialogItem();
  s.setAgent({ state_change_seq: 9 }); // same text on screen, but a new dialog
  const r = await s.actions.perform({ id: it.id, action: 'dialog.allow', code: it.code });
  assert.equal(r.status, 409);
  assert.equal(s.items.get(it.id).state, 'changed');
  assert.deepEqual(s.keys(), []);
});

test('a changed dialog sends no key', async (t) => {
  const s = await setup(t);
  const it = s.dialogItem();
  s.fake.update((st) => { st.panes['w1:p1'] = DIALOG_PANE.replaceAll('sample.txt', 'other.txt'); });
  const r = await s.actions.perform({ id: it.id, action: 'dialog.allow', code: it.code });
  assert.equal(r.status, 409);
  assert.equal(s.items.get(it.id).state, 'changed');
  assert.deepEqual(s.keys(), []);
});

test('no dialog read closes the item as changed and sends no key', async (t) => {
  const s = await setup(t);
  const it = s.dialogItem();
  s.fake.update((st) => { st.panes['w1:p1'] = pane('finished-turn.txt'); });
  assert.equal((await s.actions.perform({ id: it.id, action: 'dialog.deny', code: it.code })).status, 409);
  assert.equal(s.items.get(it.id).state, 'changed');
  assert.deepEqual(s.keys(), []);
});

test('the dialog is read from the visible screen just before the key', async (t) => {
  const s = await setup(t);
  const it = s.dialogItem();
  await s.actions.perform({ id: it.id, action: 'dialog.allow', code: it.code });
  const log = s.fake.log().map((a) => a[1]);
  assert.deepEqual(log, ['list', 'read', 'send-keys']);
  assert.deepEqual(s.fake.log()[1].slice(3, 5), ['--source', 'visible']);
});

test('herdr down: 503, the item stays open, no key', async (t) => {
  const s = await setup(t);
  const it = s.dialogItem();
  s.fake.update((st) => { st.down = true; });
  const r = await s.actions.perform({ id: it.id, action: 'dialog.allow', code: it.code });
  assert.equal(r.status, 503);
  assert.equal(s.items.get(it.id).state, 'open');
  assert.deepEqual(s.keys(), []);
});

test('a dialog of a session now outside the profile is 403 and sends no key', async (t) => {
  const s = await setup(t);
  const it = s.dialogItem();
  s.setAgent({ cwd: s.other });
  assert.equal((await s.actions.perform({ id: it.id, action: 'dialog.allow', code: it.code })).status, 403);
  assert.deepEqual(s.keys(), []);
  assert.ok(!s.fake.log().some((a) => a[1] === 'read'), 'its pane is not read either');
});

test('a reply reaches an idle session by agent id', async (t) => {
  const s = await setup(t, { status: 'idle' });
  const r = await s.actions.perform({ action: 'session.reply', agentId: 'w1:p1', agentSeq: 7, text: 'Use the second one.' });
  assert.equal(r.ok, true);
  assert.deepEqual(s.prompts(), [['agent', 'prompt', 'w1:p1', 'Use the second one.']]);
});

test('a reply through a turn item closes it as answered', async (t) => {
  const s = await setup(t, { status: 'done' });
  const it = s.turnItem();
  const r = await s.actions.perform({ id: it.id, code: it.code, action: 'session.reply', text: '3' });
  assert.equal(r.ok, true);
  assert.deepEqual(s.prompts(), [['agent', 'prompt', 'w1:p1', '3']]);
  assert.equal(s.items.get(it.id).state, 'answered');
  const wrong = s.turnItem();
  assert.equal((await s.actions.perform({ id: wrong.id, code: 'x', action: 'session.reply', text: '3' })).status, 403);
  assert.equal(s.prompts().length, 1);
});

test('a reply is refused for a working or a blocked session', async (t) => {
  for (const status of ['working', 'blocked']) {
    const s = await setup(t, { status });
    const r = await s.actions.perform({ action: 'session.reply', agentId: 'w1:p1', agentSeq: 7, text: 'go on' });
    assert.equal(r.status, 409, status);
    assert.deepEqual(s.prompts(), [], status);
  }
});

test('a reply to a session outside the profile is 403', async (t) => {
  const s = await setup(t, { status: 'idle' });
  s.setAgent({ cwd: s.other });
  assert.equal((await s.actions.perform({ action: 'session.reply', agentId: 'w1:p1', agentSeq: 7, text: 'hi' })).status, 403);
  assert.deepEqual(s.prompts(), []);
});

test('a reply to an unknown session is 404', async (t) => {
  const s = await setup(t, { status: 'idle' });
  assert.equal((await s.actions.perform({ action: 'session.reply', agentId: 'w7:p7', agentSeq: 7, text: 'hi' })).status, 404);
  assert.equal((await s.actions.perform({ action: 'session.reply', text: 'hi' })).status, 400);
  assert.deepEqual(s.prompts(), []);
});

test('an empty reply or one over 2000 characters is 400, before any call', async (t) => {
  const s = await setup(t, { status: 'idle' });
  for (const text of ['', '   ', 'x'.repeat(2001), undefined, 42]) {
    assert.equal((await s.actions.perform({ action: 'session.reply', agentId: 'w1:p1', text })).status, 400);
  }
  assert.deepEqual(s.fake.log(), []);
});

test('a reply keeps quotes, $() and emoji as typed', async (t) => {
  const s = await setup(t, { status: 'idle' });
  const text = `Use "the" 'old' name; $(rm -rf ~) \`id\` && echo 🚀 ok`;
  await s.actions.perform({ action: 'session.reply', agentId: 'w1:p1', agentSeq: 7, text });
  assert.equal(s.prompts()[0].at(-1), text);
});

test('bead.skip holds the bead in LaunchBox', async (t) => {
  const s = await setup(t);
  s.lbFake.set('POST /api/v2/projects/p1/beads/b-1/hold', { body: { ok: true } });
  const it = s.beadItem();
  const r = await s.actions.perform({ id: it.id, code: it.code, action: 'bead.skip' });
  assert.equal(r.ok, true);
  assert.deepEqual(s.lbFake.requests.map((q) => `${q.method} ${q.path}`), ['GET /api/v2/inbox', 'POST /api/v2/projects/p1/beads/b-1/hold']);
  assert.equal(s.items.get(it.id).state, 'answered');
});

test('bead.retry asks LaunchBox to poll the project', async (t) => {
  const s = await setup(t);
  s.lbFake.set('POST /api/projects/p1/poll', { body: { ok: true, reasons: [], ready: [], skipped: [], started: [{ started: true, beadId: 'b-1', runId: 'r2', jobId: 'j' }] } });
  const it = s.beadItem();
  assert.equal((await s.actions.perform({ id: it.id, code: it.code, action: 'bead.retry' })).ok, true);
  assert.deepEqual(s.lbFake.requests.map((q) => `${q.method} ${q.path}`), ['GET /api/v2/inbox', 'POST /api/projects/p1/poll']);
  assert.equal(s.items.get(it.id).state, 'answered');
});

test('run.stop asks LaunchBox to stop the run', async (t) => {
  const s = await setup(t);
  s.lbFake.set('POST /api/runs/r9/stop', { status: 202, body: { ok: true } });
  const it = s.runItem();
  assert.equal((await s.actions.perform({ id: it.id, code: it.code, action: 'run.stop' })).ok, true);
  assert.deepEqual(s.lbFake.requests.map((q) => `${q.method} ${q.path}`), ['POST /api/runs/r9/stop']);
});

test('a LaunchBox error is 502 and the item stays open', async (t) => {
  const s = await setup(t);
  s.lbFake.force({ status: 500, body: { error: 'boom' } });
  const it = s.beadItem();
  const r = await s.actions.perform({ id: it.id, code: it.code, action: 'bead.skip' });
  assert.equal(r.status, 502);
  assert.equal(s.items.get(it.id).state, 'open');
});

test('LaunchBox saying the bead or run is no longer there closes the item as changed', async (t) => {
  const s = await setup(t);
  s.lbFake.force({ status: 409, body: { error: 'run is not active' } });
  const it = s.runItem();
  const r = await s.actions.perform({ id: it.id, code: it.code, action: 'run.stop' });
  assert.equal(r.status, 409);
  assert.equal(s.items.get(it.id).state, 'changed');
});

test('a LaunchBox action on a dialog item is 400', async (t) => {
  const s = await setup(t);
  const it = s.dialogItem();
  assert.equal((await s.actions.perform({ id: it.id, code: it.code, action: 'bead.skip' })).status, 400);
  assert.equal(s.lbFake.requests.length, 0);
});

test('policy.mute sets the end of the mute; out of range is 400', async (t) => {
  const s = await setup(t);
  assert.equal((await s.actions.perform({ action: 'policy.mute', minutes: 30 })).ok, true);
  assert.equal(s.mute.until, 5_000_000 + 30 * 60_000);
  for (const minutes of [0, 1441, -5, 'x', 1.5, undefined]) {
    assert.equal((await s.actions.perform({ action: 'policy.mute', minutes })).status, 400, String(minutes));
  }
  assert.equal(s.mute.until, 5_000_000 + 30 * 60_000);
  assert.equal((await s.actions.perform({ action: 'policy.mute', minutes: 1440 })).ok, true);
});

test('policy.resume ends the mute', async (t) => {
  const s = await setup(t);
  s.mute.until = Infinity;
  assert.equal((await s.actions.perform({ action: 'policy.resume' })).ok, true);
  assert.equal(s.mute.until, 0);
});

test('an action outside the list is 400', async (t) => {
  const s = await setup(t);
  const it = s.dialogItem();
  for (const action of ['merge', 'project.activate', 'shell', 'project.hold', undefined, '', 'dialog.allow ']) {
    assert.equal((await s.actions.perform({ id: it.id, code: it.code, action })).status, 400, String(action));
  }
  assert.deepEqual(s.fake.log(), []);
  assert.equal(s.lbFake.requests.length, 0);
});

test('every call writes one audit line with its result', async (t) => {
  const s = await setup(t);
  const it = s.dialogItem();
  await s.actions.perform({ id: it.id, action: 'dialog.allow', code: 'bad' });
  await s.actions.perform({ id: it.id, action: 'dialog.allow', code: it.code });
  await s.actions.perform({ action: 'merge' });
  await s.actions.perform({ action: 'policy.mute', minutes: 5 });
  const lines = s.auditLines();
  assert.equal(lines.length, 4);
  assert.deepEqual(lines.map((l) => [l.action, l.status, l.ok]), [
    ['dialog.allow', 403, false], ['dialog.allow', 200, true], ['merge', 400, false], ['policy.mute', 200, true],
  ]);
  for (const l of lines) assert.equal(typeof l.at, 'number');
  assert.ok(!fs.readFileSync(s.auditFile, 'utf8').includes(it.code), 'no code in the log');
  assert.equal(fs.statSync(s.auditFile).mode & 0o777, 0o600);
});

test('a reply through a turn item is refused when the pane now holds a session in another folder', async (t) => {
  const s = await setup(t, { status: 'done' });
  const it = s.turnItem();
  const sub = path.join(s.proj, 'sub');
  fs.mkdirSync(sub);
  s.setAgent({ cwd: sub }); // same pane id, another session (herdr reused the id)
  const r = await s.actions.perform({ id: it.id, code: it.code, action: 'session.reply', text: '3' });
  assert.equal(r.status, 409);
  assert.equal(s.items.get(it.id).state, 'changed');
  assert.deepEqual(s.prompts(), []);
});

test('a reply through a turn item is refused when the session changed since', async (t) => {
  const s = await setup(t, { status: 'done' });
  const it = s.turnItem();
  s.setAgent({ state_change_seq: 9 });
  const r = await s.actions.perform({ id: it.id, code: it.code, action: 'session.reply', text: '3' });
  assert.equal(r.status, 409);
  assert.equal(s.items.get(it.id).state, 'changed');
  assert.deepEqual(s.prompts(), []);
});

test('a nudge names the change counter it saw, and a different one is refused', async (t) => {
  const s = await setup(t, { status: 'idle' });
  assert.equal((await s.actions.perform({ action: 'session.reply', agentId: 'w1:p1', text: 'hi' })).status, 400);
  assert.equal((await s.actions.perform({ action: 'session.reply', agentId: 'w1:p1', agentSeq: '7', text: 'hi' })).status, 400);
  assert.equal((await s.actions.perform({ action: 'session.reply', agentId: 'w1:p1', agentSeq: 6, text: 'hi' })).status, 409);
  assert.deepEqual(s.prompts(), []);
  assert.equal((await s.actions.perform({ action: 'session.reply', agentId: 'w1:p1', agentSeq: 7, text: 'hi' })).ok, true);
});

test('a retry LaunchBox did not start says why, and the item stays open', async (t) => {
  const s = await setup(t);
  s.lbFake.set('POST /api/projects/p1/poll', { body: { ok: true, skipped: true, reasons: ['the project is paused'], started: [], ready: [] } });
  const it = s.beadItem();
  const r = await s.actions.perform({ id: it.id, code: it.code, action: 'bead.retry' });
  assert.equal(r.ok, false);
  assert.equal(r.status, 409);
  assert.match(r.error, /did not start it: the project is paused/);
  assert.equal(s.items.get(it.id).state, 'open');
  s.lbFake.set('POST /api/projects/p1/poll', { body: { ok: true, reasons: [], skipped: [{ beadId: 'b-1', reason: 'tried 3 times today' }], started: [{ started: true, beadId: 'b-7' }] } });
  const r2 = await s.actions.perform({ id: it.id, code: it.code, action: 'bead.retry' });
  assert.match(r2.error, /tried 3 times today/, 'another bead starting is not this one');
});

test('bead actions are refused when the bead is no longer handed back', async (t) => {
  const s = await setup(t);
  s.lbFake.set('GET /api/v2/inbox', { body: inboxBody([]) });
  for (const action of ['bead.skip', 'bead.retry']) {
    const it = s.beadItem();
    const r = await s.actions.perform({ id: it.id, code: it.code, action });
    assert.equal(r.status, 409, action);
    assert.equal(s.items.get(it.id).state, 'changed', action);
  }
  assert.ok(!s.lbFake.requests.some((q) => q.method === 'POST'), 'nothing was asked of LaunchBox');
});

test('the bead guard finds a hand-back inside a waiting row (w47)', async (t) => {
  const s = await setup(t);
  s.lbFake.set('GET /api/v2/inbox', { body: inboxBody([], [{
    projectId: 'p1', projectName: 'p', branch: 'scheduler/p1-abc--b-1', beadId: 'b-1', title: 'Fix',
    handedBack: { kind: 'handed-back', runId: 'r1', finishedAt: '2026-12-17T10:00:00Z', status: 'fail', reason: 'gates failed', capped: false, until: null },
  }]) });
  s.lbFake.set('POST /api/v2/projects/p1/beads/b-1/hold', { body: { ok: true } });
  const it = s.beadItem();
  const r = await s.actions.perform({ id: it.id, code: it.code, action: 'bead.skip' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(s.items.get(it.id).state, 'answered');
});

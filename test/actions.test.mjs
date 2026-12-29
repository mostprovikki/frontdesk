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
import { createActions, ACTIONS, RETRY_STALE, RETRY_NOT_NOW } from '../src/actions.mjs';
import { fakeHerdr, agentRow } from './fakes/herdr-fake.mjs';
import { startLaunchBoxFake, inboxBody, projectRow, projectsBody } from './fakes/launchbox-fake.mjs';

fs.chmodSync(new URL('./fakes/herdr-fake.mjs', import.meta.url), 0o755);
const pane = (name) => fs.readFileSync(new URL(`./fixtures/panes/${name}`, import.meta.url), 'utf8');
const DIALOG_PANE = pane('write-dialog-full.txt');
const H = '2026-12-19T09:10:00.000Z'; // a hold's time, as LaunchBox writes it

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
  // p1 is inside the profile's folders and not held; p9 is outside them, held, with the phone switch on.
  lbFake.set('GET /api/projects', { body: projectsBody([projectRow({ id: 'p1', name: 'p', path: proj }), projectRow({ id: 'p9', name: 'elsewhere', path: other, heldAt: H, phoneMayUnhold: true })]) });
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
  assert.deepEqual([...ACTIONS].sort(), ['bead.retry', 'bead.skip', 'dialog.allow', 'dialog.deny', 'item.clear', 'policy.mute', 'policy.resume', 'project.hold', 'project.stop', 'project.unhold', 'run.stop', 'session.reply']);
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

// ---- Retry now. The shapes are LaunchBox's own: retryBead() in its server.js, RETRY_REFUSALS in lib/projects.js.
const RETRY = 'POST /api/v2/projects/p1/beads/b-1/retry';
const STARTED = { ok: true, projectId: 'p1', beadId: 'b-1', runId: 'r2', jobId: 'j1', capOverridden: true };
const HELD = 'project is on hold since 2026-12-18T20:24:00.000Z';
const retries = (s) => s.lbFake.requests.filter((q) => `${q.method} ${q.path}` === RETRY);
const retry = (s, it) => s.actions.perform({ id: it.id, code: it.code, action: 'bead.retry' });

test("bead.retry calls the retry-now route with the card's run id", async (t) => {
  const s = await setup(t);
  s.lbFake.set(RETRY, { body: STARTED });
  const it = s.beadItem();
  const r = await retry(s, it);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(s.lbFake.requests.map((q) => `${q.method} ${q.path}`), ['GET /api/v2/inbox', RETRY]);
  assert.deepEqual(JSON.parse(retries(s)[0].body), { runId: 'r1' });
  assert.equal(s.items.get(it.id).state, 'answered');
});

test('each moved-on code closes the card as changed', async (t) => {
  const s = await setup(t);
  assert.deepEqual([...RETRY_STALE], ['not-found', 'not-handed-back', 'stranded', 'changed', 'not-ready', 'scheduler-created']);
  for (const code of RETRY_STALE) {
    s.lbFake.set(RETRY, { status: code === 'not-found' ? 404 : 409, body: { code, error: 'x' } });
    const it = s.beadItem();
    const r = await retry(s, it);
    assert.deepEqual([r.ok, r.status, r.lbCode, 'code' in r], [false, 409, code, false], code);
    assert.equal(s.items.get(it.id).state, 'changed', code);
  }
});

test('each not-now code keeps the card and says why', async (t) => {
  const s = await setup(t);
  assert.deepEqual([...RETRY_NOT_NOW], ['project-not-active', 'project-held', 'paused', 'busy', 'project-error', 'at-limit', 'guard', 'refused']);
  const it = s.beadItem();
  let taps = 0;
  for (const code of RETRY_NOT_NOW) {
    s.lbFake.set(RETRY, { status: code === 'busy' ? 503 : 409, body: { code, error: HELD } });
    const r = await retry(s, it);
    assert.deepEqual([r.ok, r.status, r.lbCode, 'code' in r], [false, 409, code, false], code);
    assert.equal(r.error, `not now: ${HELD}`, code);
    assert.equal(s.items.get(it.id).state, 'open', code);
    assert.equal(retries(s).length, ++taps, 'each tap on the same card reaches LaunchBox again');
  }
});

test('an unknown code or a 500 keeps the card and passes the reason on', async (t) => {
  const s = await setup(t);
  const it = s.beadItem();
  for (const [status, body, error] of [
    [409, { code: 'brand-new', error: 'why not' }, 'LaunchBox refused (409): why not'],
    [500, { code: 'error', error: 'boom' }, 'LaunchBox refused (500): boom'],
    [409, {}, 'LaunchBox refused (409)'],
  ]) {
    s.lbFake.set(RETRY, { status, body });
    const r = await retry(s, it);
    assert.deepEqual([r.ok, r.status, r.error], [false, 502, error]);
    assert.equal(s.items.get(it.id).state, 'open', error);
  }
});

test('LaunchBox going away at the retry call keeps the card and says so', async (t) => {
  const s = await setup(t);
  s.lbFake.set(RETRY, { drop: true });
  const it = s.beadItem();
  const r = await retry(s, it);
  assert.deepEqual([r.ok, r.status, r.error], [false, 502, 'LaunchBox cannot be reached']);
  assert.equal(retries(s).length, 1, 'the guard passed and the call was made');
  assert.equal(s.items.get(it.id).state, 'open');
});

test('a reason is cut and masked before it leaves', async (t) => {
  const s = await setup(t);
  s.lbFake.set(RETRY, { status: 409, body: { code: 'guard', error: `password=hunter2hunter2 ${'x'.repeat(3000)}` } });
  const r = await retry(s, s.beadItem());
  assert.equal(r.status, 409);
  assert.match(r.error, /^not now: password=/);
  assert.ok(!r.error.includes('hunter2hunter2'), r.error.slice(0, 80));
  assert.ok(r.error.length <= 1600, String(r.error.length));
});

test('a card without a run id makes no retry call', async (t) => {
  const s = await setup(t);
  s.lbFake.set('GET /api/v2/inbox', { body: inboxBody([{ kind: 'handed-back', projectId: 'p1', projectName: 'p', beadId: 'b-1', title: 'Fix', status: 'fail', reason: 'gates failed' }]) });
  s.lbFake.set(RETRY, { body: STARTED });
  const it = s.items.open({
    key: 'bead:p1:b-1:', kind: 'bead', source: { type: 'launchbox', projectId: 'p1', beadId: 'b-1', runId: null },
    title: 'Handed back: Fix b-1', actions: ['bead.retry', 'bead.skip'], cls: 'normal',
  });
  const r = await retry(s, it);
  assert.deepEqual([r.ok, r.status], [false, 409]);
  assert.equal(retries(s).length, 0);
  assert.equal(s.items.get(it.id).state, 'open');
});

// The audit log drops any field named `code` (an item's one-time code must never be logged), so
// LaunchBox's refusal code is written as `lbCode`.
test("a refused retry writes LaunchBox's code to the audit line", async (t) => {
  const s = await setup(t);
  s.lbFake.set(RETRY, { status: 409, body: { code: 'project-held', error: HELD } });
  await retry(s, s.beadItem());
  assert.equal(s.auditLines().at(-1).lbCode, 'project-held');
  s.lbFake.set(RETRY, { body: STARTED });
  await retry(s, s.beadItem());
  assert.equal(s.auditLines().at(-1).lbCode, null);
});

// ---- Hold and Lift hold. The shapes are LaunchBox's own: the project hold routes in its server.js.
const HOLD = 'POST /api/v2/projects/p1/hold';
const LIFT = 'DELETE /api/v2/projects/p1/hold';
const calls = (s) => s.lbFake.requests.map((q) => `${q.method} ${q.path}`);
const writes = (s) => calls(s).filter((c) => !c.startsWith('GET '));
const heldP1 = (s, phoneMayUnhold) => s.lbFake.set('GET /api/projects', { body: projectsBody([projectRow({ id: 'p1', name: 'p', path: s.proj, heldAt: H, phoneMayUnhold })]) });
const hold = (s, projectId = 'p1', heldAt = null) => s.actions.perform({ action: 'project.hold', projectId, heldAt });
const lift = (s, projectId = 'p1', heldAt = H) => s.actions.perform({ action: 'project.unhold', projectId, heldAt });

test('project.hold holds an in-profile project', async (t) => {
  const s = await setup(t);
  s.lbFake.set(HOLD, { body: { ok: true, projectId: 'p1', heldAt: H, phoneMayUnhold: false } });
  const r = await hold(s);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(calls(s), ['GET /api/projects', HOLD]);
});

test('a project outside the profile and an unknown one get the same 404, and nothing is written', async (t) => {
  const s = await setup(t);
  for (const projectId of ['p9', 'nope']) {
    for (const act of [hold, lift]) {
      const r = await act(s, projectId);
      assert.deepEqual([r.ok, r.status, r.error], [false, 404, 'no such project'], `${act.name} ${projectId}`);
      assert.equal(s.auditLines().at(-1).projectId, null, 'the log names no project outside the profile');
    }
  }
  assert.deepEqual(writes(s), []);
});

test('a Hold on a held project is 409 and writes nothing', async (t) => {
  const s = await setup(t);
  heldP1(s, false);
  const r = await hold(s);
  assert.deepEqual([r.status, r.error], [409, 'the project is already on hold']);
  assert.deepEqual(writes(s), []);
});

test('a Hold that names a hold time is 400 before any call', async (t) => {
  const s = await setup(t);
  const r = await hold(s, 'p1', H);
  assert.deepEqual([r.status, r.error], [400, 'a Hold names no hold time']);
  assert.equal(s.lbFake.requests.length, 0);
});

test('a Lift hold with no hold time, or an action with no project, is 400 before any call', async (t) => {
  const s = await setup(t);
  for (const heldAt of [null, '', 7]) assert.deepEqual(Object.values(await lift(s, 'p1', heldAt)).slice(1, 3), [400, 'no hold time named'], `heldAt ${heldAt}`);
  for (const projectId of ['', 5, null]) assert.deepEqual(Object.values(await hold(s, projectId)).slice(1, 3), [400, 'no project named'], `projectId ${projectId}`);
  assert.equal(s.lbFake.requests.length, 0);
});

test('project.unhold lifts the hold the page showed, where the switch is on', async (t) => {
  const s = await setup(t);
  heldP1(s, true);
  s.lbFake.set(LIFT, { body: { ok: true, projectId: 'p1', heldAt: null, via: 'switch' } });
  const r = await lift(s);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(calls(s), ['GET /api/projects', LIFT]);
  assert.deepEqual(JSON.parse(s.lbFake.requests.at(-1).body), {}, 'never atMac');
});

test('a Lift hold that names another hold time is 409 and calls nothing', async (t) => {
  const s = await setup(t);
  heldP1(s, true);
  s.lbFake.set(LIFT, { body: { ok: true, projectId: 'p1', heldAt: null, via: 'switch' } });
  const r = await lift(s, 'p1', '2026-12-19T08:00:00.000Z');
  assert.deepEqual([r.status, r.error], [409, 'the hold changed']);
  assert.deepEqual(writes(s), []);
});

test('a Lift hold with the switch off is 403 and LaunchBox is not asked', async (t) => {
  const s = await setup(t);
  heldP1(s, false);
  s.lbFake.set(LIFT, { body: { ok: true, projectId: 'p1', heldAt: null, via: 'switch' } });
  const r = await lift(s);
  assert.deepEqual([r.status, r.error], [403, 'this hold can be lifted only at the Mac']);
  assert.deepEqual(writes(s), []);
});

test('a Lift hold on a project not held is 409', async (t) => {
  const s = await setup(t);
  const r = await lift(s);
  assert.deepEqual([r.status, r.error], [409, 'the project is not on hold']);
  assert.deepEqual(writes(s), []);
});

test("LaunchBox's own unhold-needs-mac is 403", async (t) => {
  const s = await setup(t);
  heldP1(s, true); // the switch went off between the read and the call
  s.lbFake.set(LIFT, { status: 403, body: { error: 'this hold can be lifted only at the Mac', code: 'unhold-needs-mac' } });
  const r = await lift(s);
  assert.deepEqual([r.ok, r.status, r.error], [false, 403, 'this hold can be lifted only at the Mac']);
});

test('LaunchBox down is 503', async (t) => {
  const s = await setup(t);
  await s.lbFake.close();
  const r = await hold(s);
  assert.deepEqual([r.ok, r.status, r.error], [false, 503, 'LaunchBox cannot be reached']);
});

test('LaunchBox failing at the call is 502', async (t) => {
  const s = await setup(t);
  s.lbFake.set(HOLD, { status: 500, body: { error: 'boom' } });
  let r = await hold(s);
  assert.deepEqual([r.ok, r.status, r.error], [false, 502, 'LaunchBox refused (500)']);
  s.lbFake.set(HOLD, { status: 404, body: { error: 'not found' } });
  r = await hold(s);
  assert.deepEqual([r.status, r.error], [409, 'LaunchBox no longer has the project']);
  s.lbFake.set(HOLD, { drop: true });
  r = await hold(s);
  assert.deepEqual([r.status, r.error], [502, 'LaunchBox cannot be reached']);
});

test('a project action writes the project id to the audit line', async (t) => {
  const s = await setup(t);
  s.lbFake.set(HOLD, { body: { ok: true, projectId: 'p1', heldAt: H, phoneMayUnhold: false } });
  await hold(s);
  assert.deepEqual([s.auditLines().at(-1).action, s.auditLines().at(-1).projectId, s.auditLines().at(-1).ok], ['project.hold', 'p1', true]);
  heldP1(s, false);
  await lift(s);
  assert.deepEqual([s.auditLines().at(-1).action, s.auditLines().at(-1).projectId, s.auditLines().at(-1).status], ['project.unhold', 'p1', 403]);
});

// ---- Stop, on a held project only. Runs and jobs have the fields of LaunchBox's /api/runs and /api/jobs.
const STOP = 'POST /api/runs/run-1/stop';
const beadJob = (id, projectId) => ({ id, name: 'p: Fix the login', cwd: '/x', params: { _projectId: projectId, _beadId: 'b-1', _beadTitle: 'Fix the login' } });
function running(s, { heldAt = H, runs = [{ id: 'run-1', jobId: 'j1', status: 'running', meta: {} }], jobs = [beadJob('j1', 'p1')] } = {}) {
  s.lbFake.set('GET /api/projects', { body: projectsBody([projectRow({ id: 'p1', name: 'p', path: s.proj, heldAt }), projectRow({ id: 'p2', name: 'q', path: s.proj, heldAt }), projectRow({ id: 'far', name: 'r', path: '/elsewhere', heldAt })]) });
  s.lbFake.set('GET /api/runs', { body: { runs } });
  s.lbFake.set('GET /api/jobs', { body: { jobs } });
  s.lbFake.set(STOP, { status: 202, body: { id: 'run-1', status: 'running' } });
}
const stop = (s, over = {}) => s.actions.perform({ action: 'project.stop', projectId: 'p1', runId: 'run-1', heldAt: H, ...over });

test('project.stop asks LaunchBox to stop a run of the held project', async (t) => {
  const s = await setup(t);
  for (const status of ['running', 'queued']) {
    s.lbFake.requests.length = 0;
    running(s, { runs: [{ id: 'run-1', jobId: 'j1', status, meta: {} }] });
    assert.deepEqual(await stop(s), { ok: true, status: 200, error: null, projectId: 'p1' });
    assert.deepEqual(writes(s), [STOP]);
  }
  assert.deepEqual([s.auditLines().at(-1).projectId, s.auditLines().at(-1).runId], ['p1', 'run-1']);
});

test('project.stop is refused, and nothing is written, unless the project is held as the page showed and the run is its own', async (t) => {
  const s = await setup(t);
  const cases = [
    [{ heldAt: null }, {}, 409, /not on hold/],
    [{ heldAt: '2026-12-01T00:00:00.000Z' }, {}, 409, /hold changed/],
    [{ runs: [] }, {}, 409, /no longer running/],
    [{ runs: [{ id: 'run-1', jobId: 'j1', status: 'ok', meta: {} }] }, {}, 409, /no longer running/],
    [{ jobs: [beadJob('j1', 'p2')] }, {}, 409, /no longer running/],
    [{ jobs: [{ id: 'j1', name: 'nightly', cwd: '/x', params: { _projectId: 'p1' } }] }, {}, 409, /no longer running/],
    [{ jobs: [] }, {}, 409, /no longer running/],
    [{}, { projectId: 'far' }, 404, /no such project/],
    [{}, { projectId: 'none' }, 404, /no such project/],
    [{}, { runId: undefined }, 400, /no run named/],
    [{}, { runId: 'x'.repeat(200) }, 400, /no run named/],
    [{}, { heldAt: null }, 400, /no hold time/],
  ];
  for (const [state, over, status, why] of cases) {
    running(s, state);
    const r = await stop(s, over);
    assert.equal(r.status, status, JSON.stringify([state, over])); assert.match(r.error, why);
  }
  assert.deepEqual(writes(s), []);
});

test('a run that ended just before the stop is 409, and a failing LaunchBox 502 or 503', async (t) => {
  const s = await setup(t);
  running(s);
  for (const status of [404, 409]) {
    s.lbFake.set(STOP, { status, body: { error: 'run is not active' } });
    const r = await stop(s);
    assert.equal(r.status, 409); assert.match(r.error, /no longer running/);
  }
  s.lbFake.set(STOP, { status: 500, body: { error: 'x' } });
  assert.equal((await stop(s)).status, 502);
  s.lbFake.set('GET /api/runs', { status: 500, body: { error: 'x' } });
  assert.equal((await stop(s)).status, 502);
});

test('item.clear closes a notice and calls nothing; an item that does not offer it, or a wrong code, is refused', async (t) => {
  const s = await setup(t);
  const note = s.items.open({ key: 'note:1', kind: 'note', source: { type: 'local' }, title: 'Hello', actions: ['item.clear'] });
  assert.equal((await s.actions.perform({ action: 'item.clear', id: note.id, code: 'wrong' })).status, 403);
  assert.equal(s.items.get(note.id).state, 'open');
  assert.equal((await s.actions.perform({ action: 'item.clear', id: note.id, code: note.code })).ok, true);
  assert.equal(s.items.get(note.id).state, 'answered'); assert.equal(s.items.get(note.id).answer, 'item.clear');
  assert.equal((await s.actions.perform({ action: 'item.clear', id: note.id, code: note.code })).status, 409);
  const turn = s.items.open({ key: 'turn:1', kind: 'turn', source: { type: 'herdr' }, title: 'x', actions: ['session.reply'] });
  assert.equal((await s.actions.perform({ action: 'item.clear', id: turn.id, code: turn.code })).status, 400);
  assert.equal(s.items.get(turn.id).state, 'open');
  assert.deepEqual(s.lbFake.requests, []);
});

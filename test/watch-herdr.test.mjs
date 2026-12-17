// The herdr watcher, against a fake herdr and a clock the test moves.
// Run: node --test test/watch-herdr.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../src/exec.mjs';
import { createHerdr } from '../src/herdr.mjs';
import { createHerdrWatcher } from '../src/watch-herdr.mjs';
import { fakeHerdr, agentRow } from './fakes/herdr-fake.mjs';

fs.chmodSync(new URL('./fakes/herdr-fake.mjs', import.meta.url), 0o755);
const pane = (name) => fs.readFileSync(new URL(`./fixtures/panes/${name}`, import.meta.url), 'utf8');

function setup(t, agents = [], panes = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-watch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const proj = path.join(root, 'proj');
  const other = path.join(root, 'other');
  for (const d of [proj, other, path.join(root, 'projects')]) fs.mkdirSync(d);
  const fake = fakeHerdr(t, { agents, panes });
  const herdr = createHerdr({ bin: fake.bin, run: (c, a, o) => run(c, a, { ...o, env: fake.env }) });
  const cfg = { folders: [proj], projectsDir: path.join(root, 'projects') };
  let clock = 1_000_000;
  const watcher = createHerdrWatcher({ herdr, cfg, now: () => clock });
  const set = (rows, p = fake.state.panes) => fake.setState({ agents: rows, panes: p });
  return { fake, herdr, watcher, proj, other, set, tick: (ms = 0) => { clock += ms; return watcher.tick(); } };
}

const types = (evs) => evs.map((e) => e.type);

test('blocked for 19 s gives nothing; at 20 s one dialog event', async (t) => {
  const s = setup(t);
  s.set([agentRow({ id: 'w1:p1', status: 'blocked', cwd: s.proj, seq: 7 })], { 'w1:p1': pane('write-dialog-full.txt') });
  assert.deepEqual(await s.tick(), []);
  assert.deepEqual(await s.tick(19_000), []);
  const evs = await s.tick(1000);
  assert.deepEqual(types(evs), ['dialog']);
  assert.equal(evs[0].agent.id, 'w1:p1');
  assert.equal(evs[0].agent.seq, 7);
  assert.match(evs[0].paneText, /Do you want to create sample\.txt\?/);
  // The pane is read from the visible screen, where a blocked session's dialog is.
  const read = s.fake.log().find((a) => a[1] === 'read');
  assert.deepEqual(read, ['agent', 'read', 'w1:p1', '--source', 'visible', '--lines', '40']);
});

test('still blocked gives no second event', async (t) => {
  const s = setup(t);
  s.set([agentRow({ id: 'w1:p1', status: 'blocked', cwd: s.proj, seq: 7 })], { 'w1:p1': pane('write-dialog-full.txt') });
  await s.tick();
  assert.equal((await s.tick(20_000)).length, 1);
  assert.deepEqual(await s.tick(5000), []);
  assert.deepEqual(await s.tick(600_000), []);
});

test('leaving blocked gives gone for dialog:<id>', async (t) => {
  const s = setup(t);
  s.set([agentRow({ id: 'w1:p1', status: 'blocked', cwd: s.proj, seq: 7 })], { 'w1:p1': pane('write-dialog-full.txt') });
  await s.tick();
  await s.tick(20_000);
  s.set([agentRow({ id: 'w1:p1', status: 'working', cwd: s.proj, seq: 8 })]);
  assert.deepEqual(await s.tick(5000), [{ type: 'gone', key: 'dialog:w1:p1' }]);
});

test('a new dialog right after the last one gives gone, then a new dialog event after its grace', async (t) => {
  const s = setup(t);
  s.set([agentRow({ id: 'w1:p1', status: 'blocked', cwd: s.proj, seq: 7 })], { 'w1:p1': pane('write-dialog-full.txt') });
  await s.tick();
  await s.tick(20_000);
  s.set([agentRow({ id: 'w1:p1', status: 'blocked', cwd: s.proj, seq: 9 })]);
  assert.deepEqual(await s.tick(5000), [{ type: 'gone', key: 'dialog:w1:p1' }]);
  assert.deepEqual(types(await s.tick(20_000)), ['dialog']);
});

test('a blocked session that leaves before its grace gives nothing', async (t) => {
  const s = setup(t);
  s.set([agentRow({ id: 'w1:p1', status: 'blocked', cwd: s.proj, seq: 7 })], { 'w1:p1': pane('write-dialog-full.txt') });
  await s.tick();
  s.set([agentRow({ id: 'w1:p1', status: 'working', cwd: s.proj, seq: 8 })]);
  assert.deepEqual(await s.tick(10_000), []);
  assert.deepEqual(await s.tick(30_000), []);
  assert.ok(!s.fake.log().some((a) => a[1] === 'read'), 'the pane was never read');
});

test('working 119 s then done gives nothing', async (t) => {
  const s = setup(t);
  s.set([agentRow({ id: 'w1:p1', status: 'working', cwd: s.proj, seq: 3 })], { 'w1:p1': pane('finished-turn.txt') });
  await s.tick();
  s.set([agentRow({ id: 'w1:p1', status: 'done', cwd: s.proj, seq: 4 })]);
  assert.deepEqual(await s.tick(119_000), []);
});

test('working 120 s then done gives a turn event with its text', async (t) => {
  const s = setup(t);
  s.set([agentRow({ id: 'w1:p1', status: 'idle', cwd: s.proj, seq: 2 })], { 'w1:p1': pane('finished-turn.txt') });
  await s.tick();
  s.set([agentRow({ id: 'w1:p1', status: 'working', cwd: s.proj, seq: 3 })]);
  await s.tick(5000);
  s.set([agentRow({ id: 'w1:p1', status: 'done', cwd: s.proj, seq: 4 })]);
  const evs = await s.tick(120_000);
  assert.deepEqual(types(evs), ['turn']);
  assert.equal(evs[0].agent.id, 'w1:p1');
  assert.match(evs[0].text, /Which number do you prefer\?/);
  assert.equal(evs[0].question, true);
});

test('a session that starts working again gives gone for turn:<id>', async (t) => {
  const s = setup(t);
  s.set([agentRow({ id: 'w1:p1', status: 'working', cwd: s.proj, seq: 3 })], { 'w1:p1': pane('finished-turn.txt') });
  await s.tick();
  s.set([agentRow({ id: 'w1:p1', status: 'done', cwd: s.proj, seq: 4 })]);
  assert.deepEqual(types(await s.tick(130_000)), ['turn']);
  s.set([agentRow({ id: 'w1:p1', status: 'working', cwd: s.proj, seq: 5 })]);
  assert.deepEqual(await s.tick(5000), [{ type: 'gone', key: 'turn:w1:p1' }]);
});

test('an agent outside the profile gives no event and its pane is never read', async (t) => {
  const s = setup(t);
  s.set([
    agentRow({ id: 'w9:p9', status: 'blocked', cwd: s.other, seq: 1 }),
    agentRow({ id: 'w8:p8', status: 'working', cwd: s.other, seq: 1 }),
  ], { 'w9:p9': pane('write-dialog-full.txt'), 'w8:p8': pane('finished-turn.txt') });
  assert.deepEqual(await s.tick(), []);
  assert.deepEqual(await s.tick(60_000), []);
  s.set([agentRow({ id: 'w9:p9', status: 'blocked', cwd: s.other, seq: 1 }), agentRow({ id: 'w8:p8', status: 'done', cwd: s.other, seq: 2 })]);
  assert.deepEqual(await s.tick(200_000), []);
  assert.ok(!s.fake.log().some((a) => a[1] === 'read'), 'no agent read at all');
  assert.deepEqual(s.watcher.agents(), []);
  assert.ok(!JSON.stringify(s.watcher.agents()).includes('other'));
});

test('two agents in one folder are tracked by id', async (t) => {
  const s = setup(t);
  const other = pane('bash-dialog.txt');
  s.set([
    agentRow({ id: 'w1:p1', status: 'blocked', cwd: s.proj, seq: 7 }),
    agentRow({ id: 'w1:p2', status: 'blocked', cwd: s.proj, seq: 3 }),
  ], { 'w1:p1': pane('write-dialog-full.txt'), 'w1:p2': other });
  await s.tick();
  const evs = await s.tick(20_000);
  assert.deepEqual(evs.map((e) => e.agent.id).sort(), ['w1:p1', 'w1:p2']);
  assert.match(evs.find((e) => e.agent.id === 'w1:p2').paneText, /mkdir sample-dir/);
  assert.match(evs.find((e) => e.agent.id === 'w1:p1').paneText, /create sample\.txt/);
  s.set([
    agentRow({ id: 'w1:p1', status: 'working', cwd: s.proj, seq: 8 }),
    agentRow({ id: 'w1:p2', status: 'blocked', cwd: s.proj, seq: 3 }),
  ]);
  assert.deepEqual(await s.tick(5000), [{ type: 'gone', key: 'dialog:w1:p1' }]);
  const views = s.watcher.agents();
  assert.equal(views.length, 2);
  assert.deepEqual(views.map((v) => v.folder), ['proj', 'proj']);
});

test('herdr failing gives herdr-down once, then herdr-up when it returns', async (t) => {
  const s = setup(t);
  s.set([agentRow({ id: 'w1:p1', status: 'idle', cwd: s.proj, seq: 1 })]);
  assert.deepEqual(await s.tick(), []);
  s.fake.update((st) => { st.down = true; });
  assert.deepEqual(await s.tick(5000), [{ type: 'herdr-down' }]);
  assert.deepEqual(await s.tick(5000), []);
  s.fake.update((st) => { st.down = false; });
  assert.deepEqual(await s.tick(5000), [{ type: 'herdr-up' }]);
  assert.equal(s.watcher.down(), false);
});

test('a missing herdr program is herdr-down too', async (t) => {
  const s = setup(t);
  const watcher = createHerdrWatcher({ herdr: createHerdr({ bin: '/nonexistent/herdr' }), cfg: { folders: [s.proj] }, now: () => 0 });
  assert.deepEqual(await watcher.tick(), [{ type: 'herdr-down' }]);
  assert.equal(watcher.down(), true);
});

test('a 3-hour clock jump while blocked still gives one dialog event', async (t) => {
  const s = setup(t);
  s.set([agentRow({ id: 'w1:p1', status: 'blocked', cwd: s.proj, seq: 7 })], { 'w1:p1': pane('write-dialog-full.txt') });
  await s.tick();
  assert.deepEqual(types(await s.tick(3 * 3600_000)), ['dialog']);
  assert.deepEqual(await s.tick(5000), []);
  assert.deepEqual(await s.tick(3 * 3600_000), []);
});

test('an agent first seen blocked starts its grace then', async (t) => {
  const s = setup(t);
  s.set([agentRow({ id: 'w1:p1', status: 'idle', cwd: s.proj, seq: 1 })]);
  await s.tick();
  await s.tick(600_000);
  s.set([
    agentRow({ id: 'w1:p1', status: 'idle', cwd: s.proj, seq: 1 }),
    agentRow({ id: 'w1:p2', status: 'blocked', cwd: s.proj, seq: 4 }),
  ], { 'w1:p2': pane('write-dialog-full.txt') });
  assert.deepEqual(await s.tick(5000), []);
  assert.deepEqual(await s.tick(15_000), []);
  assert.deepEqual(types(await s.tick(5000)), ['dialog']);
});

test('an agent that goes away gives gone for what was reported', async (t) => {
  const s = setup(t);
  s.set([agentRow({ id: 'w1:p1', status: 'blocked', cwd: s.proj, seq: 7 })], { 'w1:p1': pane('write-dialog-full.txt') });
  await s.tick();
  await s.tick(20_000);
  s.set([]);
  assert.deepEqual(await s.tick(5000), [{ type: 'gone', key: 'dialog:w1:p1' }]);
  assert.deepEqual(s.watcher.agents(), []);
});

test('agents() gives id, name, folder, status and since', async (t) => {
  const s = setup(t);
  s.set([agentRow({ id: 'w1:p1', name: 'fd-sample', status: 'working', cwd: s.proj, seq: 1 })]);
  await s.tick();
  await s.tick(7000);
  assert.deepEqual(s.watcher.agents(), [{ id: 'w1:p1', name: 'fd-sample', folder: 'proj', status: 'working', seq: 1, sinceMs: 1_000_000 }]);
});

async function turnWithTranscripts(t, count, text = (i) => `From transcript ${i}. Shall I go on?`) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-watch-tx-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const proj = path.join(root, 'proj');
  fs.mkdirSync(proj);
  const projectsDir = path.join(root, 'projects');
  const folder = path.join(projectsDir, proj.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  const line = (text) => JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text }] } }) + '\n';
  for (let i = 0; i < count; i++) fs.writeFileSync(path.join(folder, `s${i}.jsonl`), line(text(i)));
  const fake = fakeHerdr(t, { agents: [agentRow({ id: 'w1:p1', status: 'working', cwd: proj, seq: 3 })], panes: { 'w1:p1': pane('finished-turn.txt') } });
  const herdr = createHerdr({ bin: fake.bin, run: (c, a, o) => run(c, a, { ...o, env: fake.env }) });
  let clock = Date.now() - 130_000;
  const watcher = createHerdrWatcher({ herdr, cfg: { folders: [proj], projectsDir }, now: () => clock });
  await watcher.tick();
  fake.setState({ agents: [agentRow({ id: 'w1:p1', status: 'done', cwd: proj, seq: 4 })], panes: fake.state.panes });
  clock = Date.now();
  return { evs: await watcher.tick(), fake };
}

test('a turn takes its text from the one transcript that changed, when it matches the pane', async (t) => {
  const full = 'The full message starts here.\n1\n2\n3\n4\n5\n\nWhich number do you prefer?';
  const { evs } = await turnWithTranscripts(t, 1, () => full);
  assert.equal(evs[0].text, full);
  assert.equal(evs[0].question, true);
});

test('a transcript that does not match the pane is another session: the text comes from the pane', async (t) => {
  const { evs } = await turnWithTranscripts(t, 1);
  assert.match(evs[0].text, /Which number do you prefer\?/);
  assert.ok(!evs[0].text.includes('From transcript'));
});

test('two transcripts changed in one folder: the text comes from the pane', async (t) => {
  const { evs } = await turnWithTranscripts(t, 2);
  assert.match(evs[0].text, /Which number do you prefer\?/);
});

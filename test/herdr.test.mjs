// herdr client against a fake herdr. Run: node --test test/herdr.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { run } from '../src/exec.mjs';
import { createHerdr, HerdrError } from '../src/herdr.mjs';
import { fakeHerdr, agentRow } from './fakes/herdr-fake.mjs';

fs.chmodSync(new URL('./fakes/herdr-fake.mjs', import.meta.url), 0o755);

function setup(t, state) {
  const fake = fakeHerdr(t, state);
  const herdr = createHerdr({ bin: fake.bin, run: (c, a, o) => run(c, a, { ...o, env: fake.env }) });
  return { fake, herdr };
}

const ONE = {
  agents: [agentRow({ id: 'w1:p1', status: 'blocked', cwd: '/x', seq: 186, title: 'Claude Code' })],
  panes: { 'w1:p1': 'line 1\nline 2\nDo you want to create a.txt?\n' },
};

test('listAgents maps herdr fields', async (t) => {
  const { herdr } = setup(t, ONE);
  assert.deepEqual(await herdr.listAgents(), [
    { id: 'w1:p1', name: null, tool: 'claude', status: 'blocked', cwd: '/x', seq: 186, title: 'Claude Code' },
  ]);
});

test('listAgents keeps a name when herdr gives one', async (t) => {
  const { herdr } = setup(t, { agents: [agentRow({ id: 'w1:p2', name: 'fd-sample', cwd: '/y' })], panes: {} });
  assert.equal((await herdr.listAgents())[0].name, 'fd-sample');
});

test('read returns the pane text', async (t) => {
  const { herdr, fake } = setup(t, ONE);
  const text = await herdr.read('w1:p1');
  assert.match(text, /Do you want to create a\.txt\?/);
  assert.deepEqual(fake.log().at(-1), ['agent', 'read', 'w1:p1', '--source', 'recent-unwrapped', '--lines', '40']);
  await herdr.read('w1:p1', 60);
  assert.equal(fake.log().at(-1).at(-1), '60');
});

test('read can take the visible screen, where a blocked dialog is drawn', async (t) => {
  // herdr refuses a scrollback read of 60 lines while a session is blocked (agent_not_idle),
  // seen on 2026-12-17; the visible screen always holds the dialog.
  const { herdr, fake } = setup(t, ONE);
  await herdr.read('w1:p1', 40, { source: 'visible' });
  assert.deepEqual(fake.log().at(-1), ['agent', 'read', 'w1:p1', '--source', 'visible', '--lines', '40']);
  await assert.rejects(herdr.read('w1:p1', 40, { source: 'ansi; rm' }), /source/);
  assert.equal(fake.log().length, 1);
});

test('sendKeys accepts only 1 and esc', async (t) => {
  const { herdr, fake } = setup(t, ONE);
  for (const key of ['enter', '2', 'y', '', 'ctrl+c', '1 ', 'ESC']) {
    await assert.rejects(herdr.sendKeys('w1:p1', key), /key/);
  }
  assert.deepEqual(fake.log(), []);
  await herdr.sendKeys('w1:p1', '1');
  await herdr.sendKeys('w1:p1', 'esc');
  assert.deepEqual(fake.log(), [['agent', 'send-keys', 'w1:p1', '1'], ['agent', 'send-keys', 'w1:p1', 'esc']]);
});

test('an id that looks like an option is refused before herdr runs', async (t) => {
  const { herdr, fake } = setup(t, ONE);
  await assert.rejects(herdr.sendKeys('--all', '1'), /id/);
  await assert.rejects(herdr.read('-h'), /id/);
  await assert.rejects(herdr.prompt('', 'hi'), /id/);
  assert.deepEqual(fake.log(), []);
});

test('prompt passes the text as one argument', async (t) => {
  const { herdr, fake } = setup(t, { agents: [agentRow({ id: 'w1:p1', status: 'idle', cwd: '/x' })], panes: {} });
  const text = 'say "hi" $(rm -rf x); echo ok';
  await herdr.prompt('w1:p1', text);
  const args = fake.log().at(-1);
  assert.deepEqual(args.slice(0, 3), ['agent', 'prompt', 'w1:p1']);
  assert.equal(args.at(-1), text);
  assert.equal(args.length, 4);
});

test('prompt turns line breaks into spaces', async (t) => {
  const { herdr, fake } = setup(t, { agents: [agentRow({ id: 'w1:p1', status: 'idle', cwd: '/x' })], panes: {} });
  await herdr.prompt('w1:p1', 'one\ntwo\r\nthree');
  assert.equal(fake.log().at(-1).at(-1), 'one two three');
});

test('prompt refuses empty text and text over 2000 characters', async (t) => {
  const { herdr, fake } = setup(t, { agents: [agentRow({ id: 'w1:p1', status: 'idle', cwd: '/x' })], panes: {} });
  await assert.rejects(herdr.prompt('w1:p1', ''), /empty/);
  await assert.rejects(herdr.prompt('w1:p1', '  \n '), /empty/);
  await assert.rejects(herdr.prompt('w1:p1', 'x'.repeat(2001)), /2000/);
  await assert.rejects(herdr.prompt('w1:p1', 42), /empty/);
  assert.deepEqual(fake.log(), []);
  await herdr.prompt('w1:p1', 'x'.repeat(2000));
  assert.equal(fake.log().length, 1);
});

test('a missing herdr is HerdrError unavailable', async () => {
  const herdr = createHerdr({ bin: '/nonexistent/herdr', run });
  await assert.rejects(herdr.listAgents(), (e) => e instanceof HerdrError && e.code === 'unavailable');
});

test('an error from herdr carries its code', async (t) => {
  const { herdr } = setup(t, ONE);
  await assert.rejects(herdr.read('w9:p9'), (e) => e instanceof HerdrError && e.code === 'agent_not_found');
  await assert.rejects(herdr.sendKeys('w9:p9', '1'), (e) => e instanceof HerdrError && e.code === 'agent_not_found');
});

test('run gives code 127 for a missing program and never uses a shell', async () => {
  assert.equal((await run('/nonexistent/prog', [])).code, 127);
  const out = await run('/bin/echo', ['$(whoami)', ';', 'ls']);
  assert.equal(out.code, 0);
  assert.equal(out.stdout, '$(whoami) ; ls\n');
});

test('run stops a command that runs past its time limit', async () => {
  const t0 = Date.now();
  const out = await run('/bin/sleep', ['5'], { timeoutMs: 200 });
  assert.notEqual(out.code, 0);
  assert.ok(Date.now() - t0 < 2000);
});

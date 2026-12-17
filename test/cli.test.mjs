// The command line: the commands that leave spool entries for the running broker, and status.
// Run: node --test test/cli.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const BIN = new URL('../bin/frontdesk.mjs', import.meta.url).pathname;

function home(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cli = (...args) => spawnSync(process.execPath, [BIN, ...args], { env: { ...process.env, FRONTDESK_HOME: dir }, encoding: 'utf8', timeout: 10_000 });
  const spool = () => {
    const d = path.join(dir, 'personal', 'spool');
    return fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'))) : [];
  };
  return { dir, cli, spool };
}

test('notify leaves a note for the broker', (t) => {
  const h = home(t);
  const r = h.cli('notify', 'normal', 'Backup finished');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(h.spool(), [{ type: 'note', cls: 'normal', title: 'Backup finished' }]);
});

test('notify refuses an unknown class or an empty title', (t) => {
  const h = home(t);
  assert.equal(h.cli('notify', 'loud', 'x').status, 2);
  assert.equal(h.cli('notify', 'low', '  ').status, 2);
  assert.equal(h.cli('notify', 'low').status, 2);
  assert.deepEqual(h.spool(), []);
});

test('mute, hold and resume leave their entries', (t) => {
  const h = home(t);
  assert.equal(h.cli('mute', '30').status, 0);
  assert.equal(h.cli('hold').status, 0);
  assert.equal(h.cli('resume').status, 0);
  assert.deepEqual(h.spool().map((e) => e.type), ['mute', 'hold', 'resume']);
  assert.equal(h.spool()[0].minutes, 30);
});

test('mute refuses minutes outside 1 to 1440', (t) => {
  const h = home(t);
  for (const m of ['0', '1441', 'x', '2.5']) assert.equal(h.cli('mute', m).status, 2, m);
  assert.deepEqual(h.spool(), []);
});

test('status prints the last snapshot', (t) => {
  const h = home(t);
  const none = h.cli('status');
  assert.equal(none.status, 1);
  assert.match(none.stderr, /no snapshot/);
  fs.mkdirSync(path.join(h.dir, 'personal'), { recursive: true });
  fs.writeFileSync(path.join(h.dir, 'personal', 'snapshot.json'), JSON.stringify({
    laptopAt: Date.now(), herdr: 'ok', launchbox: 'down', agents: [{ id: 'w1:p1', folder: 'notes', status: 'idle', sinceMs: 0 }],
    projects: [], usage: null, items: [{ id: 'a1b2c3d4', kind: 'dialog', title: 'Do you want to create a.txt?', code: 'SECRETCODE' }], recent: [], muteUntil: 0, hold: false,
  }));
  const r = h.cli('status');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /herdr ok/);
  assert.match(r.stdout, /launchbox down/);
  assert.match(r.stdout, /notes/);
  assert.match(r.stdout, /Do you want to create a\.txt\?/);
  assert.ok(!r.stdout.includes('SECRETCODE'), 'codes are not printed');
});

test('an unknown command prints the usage', (t) => {
  const h = home(t);
  const r = h.cli('merge');
  assert.equal(r.status, 2);
  assert.match(r.stdout + r.stderr, /usage/);
});

test('run refuses to start while another broker holds the lock', (t) => {
  const h = home(t);
  fs.mkdirSync(path.join(h.dir, 'personal'), { recursive: true });
  fs.writeFileSync(path.join(h.dir, 'personal', 'broker.lock'), `${process.pid}\n`);
  const r = h.cli('run');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /already running/);
});

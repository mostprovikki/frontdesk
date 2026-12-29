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

function profile(h, cfg) {
  fs.mkdirSync(path.join(h.dir, 'personal'), { recursive: true });
  fs.writeFileSync(path.join(h.dir, 'personal', 'config.json'), JSON.stringify(cfg), { mode: 0o600 });
}

test('pair without a public address says to set publicUrl', (t) => {
  const h = home(t);
  profile(h, { relay: { url: 'http://127.0.0.1:1', brokerToken: 'tok-for-tests' } });
  const r = h.cli('pair');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /publicUrl/);
  const again = h.cli('pair', '--reset');
  assert.equal(again.status, 1);
  assert.match(again.stderr, /publicUrl/);
});

test('pair --reset with the relay unreachable deletes pairing.json, leaves reset-owed and says so', (t) => {
  const h = home(t);
  profile(h, { publicUrl: 'https://fd.example.org', relay: { url: 'http://127.0.0.1:1', brokerToken: 'tok-for-tests' } });
  const file = path.join(h.dir, 'personal', 'pairing.json');
  fs.writeFileSync(file, '{}', { mode: 0o600 });
  const r = h.cli('pair', '--reset');
  assert.equal(r.status, 1);
  assert.ok(!fs.existsSync(file));
  assert.ok(fs.existsSync(path.join(h.dir, 'personal', 'reset-owed')));
  assert.match(r.stdout + r.stderr, /reset is still owed/);
  assert.ok(!(r.stdout + r.stderr).includes('tok-for-tests'), 'the token is not printed');
});

// A reset cuts the old phone off on this Mac before anything in the config is looked at.
for (const [what, cfg, said] of [
  ['no publicUrl', { relay: { url: 'http://127.0.0.1:1', brokerToken: 'tok-for-tests' } }, /publicUrl/],
  ['no relay token', { publicUrl: 'https://fd.example.org', relay: { url: 'https://relay.example.org' } }, /no relay token/],
  ['a config that does not parse', null, /JSON/],
]) {
  test(`pair --reset with ${what} still deletes pairing.json and leaves reset-owed`, (t) => {
    const h = home(t);
    profile(h, cfg || {});
    if (!cfg) fs.writeFileSync(path.join(h.dir, 'personal', 'config.json'), '{ "publicUrl": ', { mode: 0o600 });
    const file = path.join(h.dir, 'personal', 'pairing.json');
    fs.writeFileSync(file, '{}', { mode: 0o600 });
    const r = h.cli('pair', '--reset');
    assert.equal(r.status, 1);
    assert.match(r.stderr, said);
    assert.ok(!fs.existsSync(file), 'pairing.json is gone');
    assert.ok(fs.existsSync(path.join(h.dir, 'personal', 'reset-owed')), 'the relay reset is owed');
    assert.match(r.stdout + r.stderr, /reset is still owed/);
  });
}

test('pair --bogus is refused as an unknown flag', (t) => {
  const h = home(t);
  profile(h, { publicUrl: 'https://fd.example.org' });
  assert.equal(h.cli('pair', '--bogus').status, 2);
  const file = path.join(h.dir, 'personal', 'pairing.json');
  fs.writeFileSync(file, '{}', { mode: 0o600 });
  assert.equal(h.cli('pair', '--reset', '--bogus').status, 2);
  assert.ok(fs.existsSync(file), 'a refused command deletes nothing');
});

test('service refuses an unknown action, and status with no LaunchAgent says not installed', (t) => {
  const h = home(t);
  for (const args of [[], ['start'], ['install', '--now']]) {
    const r = h.cli('service', ...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /install, uninstall or status/);
  }
  // HOME points at a temp folder, so no LaunchAgent is there and launchctl is never called.
  const r = spawnSync(process.execPath, [BIN, 'service', 'status'], { env: { ...process.env, HOME: h.dir, FRONTDESK_HOME: h.dir }, encoding: 'utf8', timeout: 10_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /not installed/);
});

test('setup without a terminal says to run it yourself, and writes nothing', (t) => {
  const h = home(t);
  const r = h.cli('setup');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /in a terminal/);
  assert.ok(!fs.existsSync(path.join(h.dir, 'personal', 'config.json')));
});

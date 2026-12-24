// The broker as a launchd service: the LaunchAgent file and its install. Every test uses an
// injected exec and temporary folders: the real launchctl and ~/Library are never touched.
// Run: node --test test/service.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { plist, install, uninstall, status, cutLog } from '../src/service.mjs';

const BIN = fileURLToPath(new URL('../bin/frontdesk.mjs', import.meta.url));
const LABEL = 'local.frontdesk.broker.personal';

const executable = (file) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '#!/bin/sh\n', { mode: 0o755 });
  return file;
};

// launchctl as far as these commands see it. The shape of `print` is the real one: the
// service's own state is one tab deep, the states of its parts are deeper; an unknown label
// exits 113.
function launchctl() {
  const fake = { calls: [], loaded: false, state: 'running', busy: 0 };
  fake.exec = async (file, args) => {
    fake.calls.push([file, ...args]);
    const done = (code, stdout = '', stderr = '') => ({ code, stdout, stderr });
    const [verb] = args;
    if (verb === 'print') {
      if (!fake.loaded) return done(113, '', `Could not find service "${LABEL}" in domain for user gui: 501\n`);
      return done(0, `gui/501/${LABEL} = {\n\tactive count = 1\n\tstate = ${fake.state}\n\n\tendpoints = {\n\t\t"x" = {\n\t\t\tstate = running\n\t\t}\n\t}\n}\n`);
    }
    if (verb === 'bootout') { const was = fake.loaded; fake.loaded = false; return was ? done(0) : done(3, '', 'Boot-out failed: 3: No such process\n'); }
    if (verb === 'bootstrap') {
      if (fake.loaded || fake.busy > 0) { fake.busy -= 1; return done(5, '', 'Bootstrap failed: 5: Input/output error\n'); }
      fake.loaded = true;
      return done(0);
    }
    return done(64, '', 'unknown verb');
  };
  return fake;
}

function box(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-svc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const herdr = executable(path.join(dir, 'brew', 'bin', 'herdr'));
  const node = executable(path.join(dir, 'node', 'bin', 'node'));
  const root = path.join(dir, 'repo');
  const bin = executable(path.join(root, 'bin', 'frontdesk.mjs'));
  fs.mkdirSync(path.join(root, '.git'));
  const agentsDir = path.join(dir, 'LaunchAgents');
  const file = path.join(agentsDir, `${LABEL}.plist`);
  const ctl = launchctl();
  const opts = {
    agentsDir, node, bin, root, herdrBin: 'herdr', envPath: `relative:${path.join(dir, 'none')}:${path.dirname(herdr)}`,
    logFile: path.join(dir, 'profile', 'broker.log'), uid: 501, exec: ctl.exec, sleep: async () => {},
  };
  return { dir, herdr, node, root, bin, agentsDir, file, ctl, opts };
}

const strings = (xml, key) => {
  const after = xml.slice(xml.indexOf(`<key>${key}</key>`));
  return [...after.slice(0, after.indexOf('</array>')).matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]);
};

test('the plist names the absolute paths of node and of this repo, starts at login and restarts when it dies', () => {
  const xml = plist({
    label: LABEL, node: '/opt/x/bin/node', bin: '/Users/jane-doe/a & <b>/bin/frontdesk.mjs',
    profile: 'personal', logFile: '/Users/jane-doe/.frontdesk/personal/broker.log', path: '/opt/x/bin:/usr/bin',
  });
  assert.match(xml, /^<\?xml /);
  assert.deepEqual(strings(xml, 'ProgramArguments'), ['/opt/x/bin/node', '/Users/jane-doe/a &amp; &lt;b&gt;/bin/frontdesk.mjs', 'run']);
  assert.match(xml, new RegExp(`<key>Label</key>\\s*<string>${LABEL}</string>`));
  assert.match(xml, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(xml, /<key>KeepAlive<\/key>\s*<true\/>/);
  for (const key of ['StandardOutPath', 'StandardErrorPath']) assert.match(xml, new RegExp(`<key>${key}</key>\\s*<string>[^<]*broker\\.log</string>`));
  assert.ok(!xml.includes('FRONTDESK_HOME'));
  assert.match(plist({ node: '/n', bin: '/b', profile: 'personal', logFile: '/l', path: '/p', home: '/srv/fd' }), /<key>FRONTDESK_HOME<\/key>\s*<string>\/srv\/fd<\/string>/);
});

test('install writes the plist and boots it, as an argument list', async (t) => {
  const b = box(t);
  const out = await install(b.opts);
  assert.equal(out.file, b.file);
  const xml = fs.readFileSync(b.file, 'utf8');
  assert.deepEqual(strings(xml, 'ProgramArguments'), [b.node, b.bin, 'run']);
  assert.equal(fs.statSync(b.file).mode & 0o022, 0, 'launchd refuses a file others can write');
  assert.deepEqual(b.ctl.calls, [
    ['/bin/launchctl', 'print', `gui/501/${LABEL}`],
    ['/bin/launchctl', 'bootstrap', 'gui/501', b.file],
  ]);
});

test('install twice replaces the first', async (t) => {
  const b = box(t);
  await install(b.opts);
  const node = executable(path.join(b.dir, 'node2', 'bin', 'node'));
  b.ctl.calls.length = 0;
  b.ctl.busy = 2; // bootstrap just after a bootout can fail while the old one is still going
  await install({ ...b.opts, node });
  assert.equal(strings(fs.readFileSync(b.file, 'utf8'), 'ProgramArguments')[0], node);
  assert.deepEqual(b.ctl.calls.map((c) => c[1]), ['print', 'bootout', 'bootstrap', 'bootstrap', 'bootstrap']);
  assert.deepEqual(b.ctl.calls[1], ['/bin/launchctl', 'bootout', `gui/501/${LABEL}`]);
  assert.ok(b.ctl.loaded);
  assert.deepEqual(fs.readdirSync(b.agentsDir), [`${LABEL}.plist`]);
});

test('uninstall boots it out and removes the file', async (t) => {
  const b = box(t);
  await install(b.opts);
  b.ctl.calls.length = 0;
  assert.deepEqual(await uninstall(b.opts), { removed: true });
  assert.ok(!fs.existsSync(b.file));
  assert.ok(!b.ctl.loaded);
  assert.deepEqual(b.ctl.calls, [['/bin/launchctl', 'print', `gui/501/${LABEL}`], ['/bin/launchctl', 'bootout', `gui/501/${LABEL}`]]);
  assert.deepEqual(await uninstall(b.opts), { removed: false });

  // A service that will not stop keeps its file.
  await install(b.opts);
  const stuck = async (file, args) => (args[0] === 'bootout' ? { code: 1, stdout: '', stderr: 'no' } : b.ctl.exec(file, args));
  await assert.rejects(uninstall({ ...b.opts, exec: stuck }), /did not stop/);
  assert.ok(fs.existsSync(b.file));
});

test('status says running, stopped or not installed, and when the node it named is gone', async (t) => {
  const b = box(t);
  assert.deepEqual(await status(b.opts), { state: 'not installed' });
  assert.deepEqual(b.ctl.calls, []);
  await install(b.opts);
  assert.deepEqual(await status(b.opts), { state: 'running', node: b.node, nodeGone: false });
  b.ctl.state = 'spawn scheduled'; // a part of it still says running, one level deeper
  assert.equal((await status(b.opts)).state, 'stopped');
  b.ctl.loaded = false;
  assert.equal((await status(b.opts)).state, 'stopped');
  fs.rmSync(b.node);
  assert.deepEqual(await status(b.opts), { state: 'stopped', node: b.node, nodeGone: true });
});

test('install resolves herdr to an absolute path and refuses when it is not found', async (t) => {
  const b = box(t);
  assert.equal((await install(b.opts)).herdr, b.herdr);
  fs.rmSync(b.agentsDir, { recursive: true });
  b.ctl.calls.length = 0;
  const notExecutable = path.join(b.dir, 'plain', 'herdr');
  fs.mkdirSync(path.dirname(notExecutable));
  fs.writeFileSync(notExecutable, '', { mode: 0o644 });
  for (const bad of [
    { envPath: path.join(b.dir, 'none') },
    { envPath: path.dirname(notExecutable) },
    { herdrBin: path.join(b.dir, 'none', 'herdr') },
    { herdrBin: 'brew/bin/herdr' },
  ]) {
    await assert.rejects(install({ ...b.opts, ...bad }), /herdr/, JSON.stringify(bad));
  }
  assert.deepEqual(b.ctl.calls, []);
  assert.ok(!fs.existsSync(b.agentsDir), 'nothing is written');
  assert.equal((await install({ ...b.opts, herdrBin: b.herdr, envPath: '' })).herdr, b.herdr);
});

test('the plist\'s PATH holds the folder of herdr', async (t) => {
  const b = box(t);
  await install(b.opts);
  const value = fs.readFileSync(b.file, 'utf8').match(/<key>PATH<\/key>\s*<string>([^<]*)<\/string>/)[1].split(':');
  assert.equal(value[0], path.dirname(b.herdr));
  // The broker also runs ioreg.
  assert.ok(value.includes('/usr/sbin'));
  assert.ok(value.every((p) => path.isAbsolute(p)));
});

test('install refuses to run from a worktree', async (t) => {
  const b = box(t);
  await assert.rejects(install({ ...b.opts, isWorktree: () => true }), /worktree/);
  // The real check: in a worktree, .git is a file that points at the repo.
  fs.rmSync(path.join(b.root, '.git'), { recursive: true });
  fs.writeFileSync(path.join(b.root, '.git'), 'gitdir: /Users/jane-doe/repo/.git/worktrees/x\n');
  await assert.rejects(install(b.opts), /worktree/);
  assert.deepEqual(b.ctl.calls, []);
  assert.ok(!fs.existsSync(b.agentsDir), 'nothing is written');
});

test('the log is cut to its last part at start', (t) => {
  const b = box(t);
  const file = path.join(b.dir, 'broker.log');
  cutLog(file); // no log yet: nothing to do
  assert.ok(!fs.existsSync(file));
  fs.writeFileSync(file, 'short\n');
  cutLog(file, { max: 100, keep: 40 });
  assert.equal(fs.readFileSync(file, 'utf8'), 'short\n');
  fs.writeFileSync(file, Array.from({ length: 50 }, (_, i) => `line ${i}\n`).join(''));
  const inode = fs.statSync(file).ino;
  cutLog(file, { max: 100, keep: 20 });
  assert.equal(fs.readFileSync(file, 'utf8'), 'line 48\nline 49\n');
  assert.equal(fs.statSync(file).ino, inode, 'launchd holds the file open: it is cut in place');

  // `run` cuts it before anything else can fail: here another broker holds the lock.
  const profile = path.join(b.dir, 'home', 'personal');
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'broker.lock'), `${process.pid}\n`);
  const log = path.join(profile, 'broker.log');
  fs.writeFileSync(log, 'x'.repeat(99).concat('\n').repeat(20_000));
  const r = spawnSync(process.execPath, [BIN, 'run'], { env: { ...process.env, FRONTDESK_HOME: path.join(b.dir, 'home') }, encoding: 'utf8', timeout: 10_000 });
  assert.equal(r.status, 1);
  assert.ok(fs.statSync(log).size <= 256 * 1024, `still ${fs.statSync(log).size} bytes`);
});

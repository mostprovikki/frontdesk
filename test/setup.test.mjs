// frontdesk setup and frontdesk update: what a new person runs. Nothing here touches the real home,
// the network or launchd.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeInvite, readInvite, readBarkKey, readFolders, missingTools, runSetup } from '../src/setup.mjs';
import { runUpdate } from '../src/update.mjs';
import { run } from '../src/exec.mjs';
import { loadConfig } from '../src/config.mjs';

const INVITE = { relay: 'https://relay.example.org', page: 'https://page.example.org', token: 'tok_abcdefghijklmnopqrstuv' };
const KEY = 'AbCdEf123456789012';
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-setup-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('an invite comes back as it was made, also with spaces and line breaks from a paste', () => {
  const text = makeInvite(INVITE);
  assert.match(text, /^fd1_[A-Za-z0-9_-]+$/);
  assert.deepEqual(readInvite(text), INVITE);
  assert.deepEqual(readInvite(` ${text.slice(0, 30)}\n${text.slice(30)} `), INVITE);
});

test('a text that is not a whole invite is refused, and the refusal does not repeat it', () => {
  const pack = (v) => 'fd1_' + Buffer.from(JSON.stringify(v)).toString('base64url');
  for (const bad of ['', 'hello', makeInvite(INVITE).slice(0, -9), pack({ ...INVITE, relay: 'http://relay.example.org' }), pack({ ...INVITE, page: 'https://page.example.org/x' }), pack({ ...INVITE, token: 'short' }), pack(null)]) {
    assert.throws(() => readInvite(bad), (e) => /invite/.test(e.message) && (!bad || !e.message.includes(bad)) && !e.message.includes(INVITE.token), bad);
  }
  assert.throws(() => makeInvite({ ...INVITE, relay: 'relay.example.org' }), /invite/);
});

test('the Bark key is taken from the address the app copies, or alone', () => {
  for (const s of [KEY, ` https://api.day.app/${KEY}/`, `https://api.day.app/${KEY}/Title/Body?x=1`]) assert.equal(readBarkKey(s), KEY);
  for (const s of ['', 'https://api.day.app/', `https://other.example.org/${KEY}`, 'two words', 'short']) assert.throws(() => readBarkKey(s), /Bark/, s);
});

test('folders must exist, and the home folder itself is refused', (t) => {
  const home = tmp(t);
  fs.mkdirSync(path.join(home, 'code')); fs.mkdirSync(path.join(home, 'my work'));
  assert.deepEqual(readFolders(`~/code, ${home}/my work/`, home), ['~/code', '~/my work']);
  assert.throws(() => readFolders('', home), /at least one/);
  assert.throws(() => readFolders('~/none', home), /~\/none/);
  for (const all of ['~', home, `${home}/`, '/', path.dirname(home)]) assert.throws(() => readFolders(all, home), /everything/, all);
});

test('what is missing is named with the way to get it', async () => {
  const have = (...names) => async (n) => names.includes(n);
  assert.deepEqual(await missingTools({ platform: 'darwin', node: '22.4.0', find: have('herdr', 'claude', 'git') }), []);
  const all = await missingTools({ platform: 'linux', node: '20.1.0', find: have() });
  assert.deepEqual(all.map((m) => m.name), ['macOS', 'Node 22 or newer', 'herdr', 'Claude Code', 'git']);
  for (const m of all) assert.ok(m.get.length > 5, m.name);
});

// A whole setup with a person who types these answers.
function scene(t, { typed, launchbox = false, pushOk = true, pairOk = true, config, paired = false, missing = [] } = {}) {
  const home = tmp(t), dir = path.join(home, '.frontdesk', 'personal'), file = path.join(dir, 'config.json');
  fs.mkdirSync(path.join(home, 'code')); fs.mkdirSync(dir, { recursive: true });
  if (config) fs.writeFileSync(file, JSON.stringify(config));
  const said = [], asked = [], did = [], left = [...typed];
  const deps = {
    home, file, say: (l) => said.push(l), missing: async () => missing, launchboxThere: () => launchbox, isPaired: async () => paired,
    ask: async (q, { hidden = false } = {}) => { asked.push({ q, hidden }); if (!left.length) throw new Error(`no answer left for: ${q}`); return left.shift(); },
    cutOff: async () => { did.push(['cutOff']); paired = false; },
    push: async (bark) => { did.push(['push', bark.server, bark.deviceKey]); return pushOk ? { ok: true, status: 200 } : { ok: false, status: 400 }; },
    pair: async () => { did.push(['pair']); return { ok: pairOk }; },
    service: async () => { did.push(['service']); },
  };
  return { home, file, said, asked, did, deps, left, saved: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}
const GOOD = () => ['yes', makeInvite(INVITE), '~/code', `https://api.day.app/${KEY}/`, 'y', ''];

test('setup warns first, asks four things, then sends a push, pairs and starts the service', async (t) => {
  const s = scene(t, { typed: GOOD() });
  assert.deepEqual(await runSetup(s.deps), { ok: true });
  assert.deepEqual(s.did, [['push', 'https://api.day.app', KEY], ['pair'], ['service']]);
  const c = s.saved();
  assert.deepEqual([c.folders, c.relay, c.publicUrl, c.bark.server, c.bark.deviceKey, c.launchbox], [['~/code'], { url: INVITE.relay, brokerToken: INVITE.token }, INVITE.page, 'https://api.day.app', KEY, false]);
  assert.equal(fs.statSync(s.file).mode & 0o777, 0o600);
  assert.match(s.said.slice(0, 12).join('\n'), /Allow[\s\S]*runs that command on this Mac/);
  assert.match(s.asked[0].q, /yes/);
  assert.deepEqual(s.asked.filter((a) => a.hidden).length, 2, 'the invite and the Bark address are typed hidden');
  const all = s.said.join('\n') + s.asked.map((a) => a.q).join('\n');
  for (const secret of [INVITE.token, KEY, makeInvite(INVITE)]) assert.ok(!all.includes(secret));
});

test('setup changes nothing without a yes, or while something is missing', async (t) => {
  for (const [typed, missing] of [[['no'], []], [[''], []], [[], [{ name: 'herdr', get: 'brew install herdr' }]]]) {
    const s = scene(t, { typed, missing });
    assert.equal((await runSetup(s.deps)).ok, false);
    assert.ok(!fs.existsSync(s.file)); assert.deepEqual(s.did, []);
  }
});

test('a wrong answer is asked again, and a push that did not arrive stops before the pairing', async (t) => {
  const s = scene(t, { typed: ['yes', 'nonsense', makeInvite(INVITE), '~/none', '~/code', KEY, 'n'] });
  const r = await runSetup(s.deps);
  assert.equal(r.ok, false);
  assert.deepEqual(s.did.map((d) => d[0]), ['push']);
  assert.match(s.said.join('\n'), /Bark/);
  const refused = scene(t, { typed: GOOD(), pushOk: false });
  assert.equal((await runSetup(refused.deps)).ok, false);
  assert.deepEqual(refused.did.map((d) => d[0]), ['push']);
});

test('an invite for another relay or page ends the old pairing and pairs again, also after a stop halfway', async (t) => {
  const was = (over) => ({ folders: ['~/code'], relay: { url: 'https://old.example.org', brokerToken: 'o'.repeat(32) }, publicUrl: INVITE.page, bark: { server: 'https://api.day.app', deviceKey: KEY }, ...over });
  for (const config of [was(), was({ relay: { url: INVITE.relay, brokerToken: 'o'.repeat(32) }, publicUrl: 'https://old-page.example.org' })]) {
    const s = scene(t, { typed: ['yes', makeInvite(INVITE), '', '', 'y', ''], config, paired: true });
    assert.equal((await runSetup(s.deps)).ok, true);
    assert.deepEqual(s.did.map((d) => d[0]), ['cutOff', 'push', 'pair', 'service']);
  }
  // The push did not arrive, and setup is run again with Enter for the invite: it still pairs.
  const s = scene(t, { typed: ['yes', makeInvite(INVITE), '', '', 'n', 'yes', '', '', '', 'y', ''], config: was(), paired: true });
  assert.equal((await runSetup(s.deps)).ok, false);
  assert.equal((await runSetup(s.deps)).ok, true);
  assert.deepEqual(s.did.map((d) => d[0]), ['cutOff', 'push', 'push', 'pair', 'service']);
  // A new invite for the same relay and page keeps the pairing, and says what to do if the phone is out.
  const same = scene(t, { typed: ['yes', makeInvite(INVITE), '', '', 'y'], config: was({ relay: { url: `${INVITE.relay}/`, brokerToken: 'o'.repeat(32) } }), paired: true });
  assert.equal((await runSetup(same.deps)).ok, true);
  assert.deepEqual(same.did.map((d) => d[0]), ['push', 'service']);
  assert.match(same.said.join('\n'), /If it says that it is not.*pair --reset/);
});

test('the warning names what the host can do through the page and through updates', async (t) => {
  const s = scene(t, { typed: ['no'] });
  await runSetup(s.deps);
  assert.match(s.said.join(' ').replace(/\s+/g, ' '), /phone page and the code of Frontdesk.*each update runs that code on this Mac/);
});

test('without a pairing the service is not started', async (t) => {
  const s = scene(t, { typed: GOOD(), pairOk: false });
  assert.equal((await runSetup(s.deps)).ok, false);
  assert.deepEqual(s.did.map((d) => d[0]), ['push', 'pair']);
});

test('run again, Enter keeps what is there, a pairing stays, and LaunchBox is switched on once it is installed', async (t) => {
  const config = { folders: ['~/code'], relay: { url: INVITE.relay, brokerToken: INVITE.token }, publicUrl: INVITE.page, bark: { server: 'https://push.example.org/prefix', deviceKey: KEY, encrypt: { key: 'k'.repeat(16), iv: 'i'.repeat(16) } }, launchbox: false, projectsDir: '~/elsewhere' };
  const s = scene(t, { typed: ['yes', '', '', '', 'y'], config, paired: true, launchbox: true });
  assert.deepEqual(await runSetup(s.deps), { ok: true });
  const { launchbox, ...rest } = s.saved(), { launchbox: _l, ...was } = config;
  assert.deepEqual(rest, was); assert.notEqual(launchbox, false);
  assert.deepEqual(s.did.map((d) => d[0]), ['push', 'service']);
});

test('the config that setup writes is one the broker loads', async (t) => {
  const s = scene(t, { typed: GOOD() });
  await runSetup(s.deps);
  const cfg = loadConfig({ home: path.join(s.home, '.frontdesk') });
  assert.equal(cfg.relay.brokerToken, INVITE.token);
  assert.equal(cfg.publicUrl, INVITE.page);
  assert.equal(cfg.launchbox, null);
  assert.equal(cfg.bark.deviceKey, KEY);
});

// ---- update: real git, in folders of its own ----------------------------------------------------
function repos(t) {
  const root = tmp(t), up = path.join(root, 'up'), mine = path.join(root, 'mine');
  const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=Jane', '-c', 'user.email=jane@example.org', '-c', 'core.hooksPath=/dev/null', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  fs.mkdirSync(up); git(up, 'init', '-q', '-b', 'main');
  const commit = (dir, name, text = name) => { fs.writeFileSync(path.join(dir, name), text); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', `Add ${name}`); };
  commit(up, 'one'); git(root, 'clone', '-q', up, mine);
  const said = [], did = [];
  const go = (o = {}) => runUpdate({ root: mine, exec: (f, a) => run(f, a, { timeoutMs: 20_000 }), say: (l) => said.push(l), installed: () => true, restart: async () => { did.push('restart'); }, ...o });
  return { up, mine, git, commit, said, did, go, head: (d) => git(d, 'rev-parse', 'HEAD') };
}

test('update takes the newest version, says what is new and restarts the service', async (t) => {
  const r = repos(t);
  r.commit(r.up, 'two');
  assert.deepEqual(await r.go(), { ok: true, changed: true });
  assert.equal(r.head(r.mine), r.head(r.up));
  assert.match(r.said.join('\n'), /Add two/);
  assert.deepEqual(r.did, ['restart']);
});

test('update with nothing new restarts nothing; without a service it restarts nothing either', async (t) => {
  const r = repos(t);
  assert.deepEqual(await r.go(), { ok: true, changed: false });
  r.commit(r.up, 'two');
  assert.deepEqual(await r.go({ installed: () => false }), { ok: true, changed: true });
  assert.deepEqual(r.did, []);
});

test('update refuses changed files, another branch and commits of your own, and touches nothing', async (t) => {
  for (const [spoil, why] of [
    [(r) => fs.writeFileSync(path.join(r.mine, 'one'), 'mine'), /changed/],
    [(r) => r.git(r.mine, 'checkout', '-q', '-b', 'try'), /main/],
    [(r) => r.commit(r.mine, 'three'), /own/],
  ]) {
    const r = repos(t);
    r.commit(r.up, 'two'); spoil(r);
    const before = r.head(r.mine);
    assert.equal((await r.go()).ok, false);
    assert.match(r.said.join('\n'), why);
    assert.equal(r.head(r.mine), before); assert.deepEqual(r.did, []);
  }
});

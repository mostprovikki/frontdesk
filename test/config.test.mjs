// Profile config and the folder check. Run: node --test test/config.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, inProfile, ensurePrivate } from '../src/config.mjs';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function withFolders(t, folders) {
  const home = tmp(t);
  fs.mkdirSync(path.join(home, 'personal'), { recursive: true });
  fs.writeFileSync(path.join(home, 'personal', 'config.json'), JSON.stringify({ folders }));
  return loadConfig({ home });
}

test('a missing config is created private, with no folders', (t) => {
  const home = tmp(t);
  const cfg = loadConfig({ home });
  const file = path.join(home, 'personal', 'config.json');
  assert.ok(fs.existsSync(file));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(cfg.folders, []);
  assert.equal(cfg.profile, 'personal');
  assert.equal(cfg.dir, path.join(home, 'personal'));
  assert.equal(cfg.herdrBin, 'herdr');
  assert.equal(cfg.relay.url, 'http://127.0.0.1:43000');
  assert.equal(cfg.launchbox.url, 'http://127.0.0.1:43400');
  assert.equal(cfg.launchbox.tokenFile, path.join(os.homedir(), '.launchbox', 'token'));
  assert.equal(cfg.projectsDir, path.join(os.homedir(), '.claude', 'projects'));
  for (const k of ['policyFile', 'itemsFile', 'auditFile', 'spoolDir']) assert.ok(cfg[k].startsWith(cfg.dir + path.sep), k);
});

test('an existing config file is made private again', (t) => {
  const home = tmp(t);
  fs.mkdirSync(path.join(home, 'personal'));
  const file = path.join(home, 'personal', 'config.json');
  fs.writeFileSync(file, '{}', { mode: 0o644 });
  loadConfig({ home });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('with no folders, nothing is in the profile', (t) => {
  const cfg = withFolders(t, []);
  assert.equal(inProfile(cfg, os.tmpdir()), false);
});

test('a folder inside a profile folder is in the profile', (t) => {
  const root = tmp(t);
  fs.mkdirSync(path.join(root, 'proj', 'a', 'b'), { recursive: true });
  const cfg = withFolders(t, [path.join(root, 'proj')]);
  assert.equal(inProfile(cfg, path.join(root, 'proj', 'a', 'b')), true);
  assert.equal(inProfile(cfg, path.join(root, 'proj')), true);
});

test('a sibling with the same prefix is not', (t) => {
  const root = tmp(t);
  fs.mkdirSync(path.join(root, 'proj'));
  fs.mkdirSync(path.join(root, 'proj2'));
  const cfg = withFolders(t, [path.join(root, 'proj')]);
  assert.equal(inProfile(cfg, path.join(root, 'proj2')), false);
  assert.equal(inProfile(cfg, root), false);
});

test('the match ignores letter case and follows symlinks', (t) => {
  const root = tmp(t);
  fs.mkdirSync(path.join(root, 'proj', 'a'), { recursive: true });
  fs.symlinkSync(path.join(root, 'proj', 'a'), path.join(root, 'link'));
  const cfg = withFolders(t, [path.join(root, 'proj')]);
  assert.equal(inProfile(cfg, path.join(root, 'PROJ', 'a')), true);
  assert.equal(inProfile(cfg, path.join(root, 'link')), true);
  // And the other way round: a symlink that points out of the profile is not in it.
  const out = tmp(t);
  fs.symlinkSync(out, path.join(root, 'proj', 'escape'));
  assert.equal(inProfile(cfg, path.join(root, 'proj', 'escape')), false);
});

test('a path that does not exist is not in the profile', (t) => {
  const root = tmp(t);
  fs.mkdirSync(path.join(root, 'proj'));
  const cfg = withFolders(t, [path.join(root, 'proj')]);
  assert.equal(inProfile(cfg, path.join(root, 'proj', 'missing')), false);
  assert.equal(inProfile(cfg, ''), false);
  assert.equal(inProfile(cfg, null), false);
});

test('a leading ~ in a folder is the home folder', (t) => {
  const cfg = withFolders(t, ['~/fd-test-folder', '~']);
  assert.deepEqual(cfg.folders, [path.join(os.homedir(), 'fd-test-folder'), os.homedir()]);
});

test('ensurePrivate sets mode 0600', (t) => {
  const file = path.join(tmp(t), 'x.json');
  fs.writeFileSync(file, '{}', { mode: 0o666 });
  ensurePrivate(file);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('launchbox: false in the config switches LaunchBox off', (t) => {
  const home = tmp(t);
  fs.mkdirSync(path.join(home, 'personal'));
  fs.writeFileSync(path.join(home, 'personal', 'config.json'), JSON.stringify({ launchbox: false }));
  assert.equal(loadConfig({ home }).launchbox, null);
});

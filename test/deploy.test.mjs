// Deploy folder checks. No network, no SSH: files are read, scripts get a syntax check,
// run with no arguments, and page.sh and the config step run against temp folders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync, chmodSync, cpSync } from 'node:fs';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const sh = (args, opts = {}) => spawnSync('bash', args, { cwd: root, encoding: 'utf8', ...opts });
const scripts = ['deploy/deploy.sh', 'deploy/page.sh', 'deploy/check.sh'];

// The services of compose.yaml as { name: [lines] }. The file is plain YAML: two-space levels.
function services() {
  const out = {}; let inSvc = false, cur = null;
  for (const line of read('deploy/compose.yaml').split('\n')) {
    if (/^services:\s*$/.test(line)) { inSvc = true; continue; }
    if (/^\S/.test(line)) inSvc = false;
    if (!inSvc) continue;
    const m = line.match(/^  ([a-z]+):\s*$/);
    if (m) { cur = m[1]; out[cur] = []; continue; }
    if (cur) out[cur].push(line);
  }
  return out;
}

test('the shipped file list holds nothing that git ignores', () => {
  const shipped = execFileSync('git', ['ls-files', 'relay', 'deploy'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  assert.ok(shipped.length > 0);
  assert.ok(!shipped.includes('relay/config.json'));
  assert.ok(!shipped.some((f) => f.startsWith('relay/data')));
  const ignored = spawnSync('git', ['check-ignore', '--stdin'], { cwd: root, input: shipped.join('\n'), encoding: 'utf8' });
  assert.equal(ignored.stdout.trim(), '', 'a tracked file is ignored: ' + ignored.stdout);
  // deploy.sh must ship through git, never copy the folder.
  assert.match(read('deploy/deploy.sh'), /git archive HEAD relay deploy/);
  assert.doesNotMatch(read('deploy/deploy.sh'), /\b(scp|rsync)\b/);
});

test('no service publishes a port, and both are on edge under frontdesk names', () => {
  // The server's shared Caddy holds 80 and 443 and reaches these two on the network "edge".
  const s = services();
  assert.deepEqual(Object.keys(s).sort(), ['bark', 'relay']);
  for (const n of ['relay', 'bark']) {
    const t = s[n].join('\n');
    assert.doesNotMatch(t, /^\s+(ports|expose):/m, n + ' publishes a port');
    assert.match(t, new RegExp('^    networks:\\n      edge:\\n        aliases:\\n          - frontdesk-' + n + '\\s*$', 'm'), n + ' is on edge as frontdesk-' + n);
  }
  assert.match(read('deploy/compose.yaml'), /^networks:\s*\n  edge:\s*\n    external: true\s*$/m, 'edge is made outside this file');
});

test('the relay service runs as a non-root user with its data in a volume', () => {
  const r = services().relay.join('\n');
  const u = r.match(/^\s+user:\s*"?(\d+)(?::(\d+))?"?\s*$/m);
  assert.ok(u, 'relay has a numeric user');
  assert.notEqual(u[1], '0');
  assert.match(r, /FRONTDESK_RELAY_CONFIG=\/data\/config\.json/);
  assert.match(r, /FRONTDESK_RELAY_PORT=/);
  assert.match(r, /-\s*relay-data:\/data\s*$/m);
  assert.match(r, /:ro\s*$/m, 'the shipped folder is mounted read-only');
  assert.match(r, /command:\s*\["node",\s*"relay\/relay\.mjs"\]/);
  const top = read('deploy/compose.yaml');
  assert.match(top, /^volumes:\s*\n\s+relay-data:\s*\n\s+name:\s*frontdesk-relay-data/m);
});

test('every image is pinned', () => {
  const env = read('deploy/versions.env');
  assert.doesNotMatch(env, /CADDY_IMAGE/, 'the Caddy image belongs to the shared Caddy now');
  for (const k of ['NODE_IMAGE', 'BARK_IMAGE']) {
    const m = env.match(new RegExp('^' + k + '=(\\S+)', 'm'));
    assert.ok(m, k + ' is named in versions.env');
    assert.match(m[1], /:v?[0-9][\w.-]*$/, k + ' has an explicit version tag');
    assert.doesNotMatch(m[1], /:latest$/);
  }
  const compose = read('deploy/compose.yaml');
  const images = [...compose.matchAll(/^\s+image:\s*(\S+)/gm)].map((m) => m[1]);
  assert.equal(images.length, 2);
  for (const i of images) assert.match(i, /^\$\{(NODE|BARK)_IMAGE\}$/, 'an image named outside versions.env: ' + i);
});

test('bark-server gets a URL prefix from the environment and no published port', () => {
  const b = services().bark.join('\n');
  assert.match(b, /BARK_SERVER_URL_PREFIX=.*\$\{BARK_PREFIX/);
  // A batch push with a group that is not text stops bark-server v2.4.1; frontdesk sends none.
  assert.match(b, /BARK_SERVER_MAX_BATCH_PUSH_COUNT=0$/m);
  assert.doesNotMatch(b, /^\s+(ports|expose):/m);
  assert.match(b, /:\/data\s*$/m);
  const c = read('deploy/site.caddy');
  assert.match(c, /__BARK_PREFIX__/);
  assert.match(c, /respond[^\n]*404/);
  assert.match(c, /X-Forwarded-For/);
  assert.doesNotMatch(c, /log_body|request_body/i);
});

test('every service has a cap on its log size, and bark keeps no log at all', () => {
  const s = services();
  // bark-server writes every request's address and body to its output: the device key is in them.
  assert.match(s.bark.join('\n'), /logging:\s*\n(\s*#.*\n)*\s*driver:\s*"?none"?\s*$/m, 'bark logs nowhere');
  assert.doesNotMatch(s.bark.join('\n'), /json-file/);
  const capped = Object.keys(s).filter(n => n !== 'bark');
  assert.ok(capped.includes('relay'));
  for (const n of capped) {
    const t = s[n].join('\n');
    assert.match(t, /logging:/, n + ' has logging');
    assert.match(t, /max-size:\s*"?\d+m"?/, n + ' caps the size');
    assert.match(t, /max-file:\s*"?\d+"?/, n + ' caps the count');
  }
});

function pageFixture() {
  const web = mkdtempSync(join(tmpdir(), 'fd-web-'));
  writeFileSync(join(web, 'index.html'),
    '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; connect-src \'self\' __RELAY_ORIGIN__; img-src __RELAY_ORIGIN__">\n<meta name="build" content="">\n<link rel="stylesheet" href="system.css">\n<link rel="apple-touch-icon" href="icon.png">\n<script type="module" src="app.js"></script>\n');
  for (const f of ['seal.js', 'look.js', 'system.css', 'icon.png']) writeFileSync(join(web, f), '// ' + f + '\n');
  writeFileSync(join(web, 'app.js'), "import { seal } from './seal.js';\nimport { headline } from './look.js';\n");
  return web;
}
const runPage = (args, web) => sh(['deploy/page.sh', ...args], { env: { ...process.env, FRONTDESK_WEB_DIR: web } });

test("page.sh writes the page's files and a settings.json that names the relay", () => {
  const web = pageFixture(), out = join(mkdtempSync(join(tmpdir(), 'fd-out-')), 'page');
  const r = runPage(['https://relay.example.com', out], web);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(out).sort(), ['app.js', 'icon.png', 'index.html', 'look.js', 'seal.js', 'settings.json', 'system.css']);
  const { build, ...rest } = JSON.parse(readFileSync(join(out, 'settings.json'), 'utf8'));
  assert.deepEqual(rest, { relay: 'https://relay.example.com' });
  assert.match(build, /^[0-9a-f]{12}$/);
  // a missing file stops it, and the placeholder must be found
  const out2 = join(mkdtempSync(join(tmpdir(), 'fd-out-')), 'p');
  for (const f of ['seal.js', 'look.js']) {
    const gone = pageFixture(); execFileSync('rm', [join(gone, f)]);
    const r2 = runPage(['https://relay.example.com', out2], gone);
    assert.notEqual(r2.status, 0); assert.ok(r2.stderr.includes(`${f} is missing`), r2.stderr);
    assert.ok(!existsSync(out2), 'nothing written after a refusal');
  }
  const bare = pageFixture(); writeFileSync(join(bare, 'index.html'), '<html></html>');
  const r3 = runPage(['https://relay.example.com', out2], bare);
  assert.notEqual(r3.status, 0); assert.match(r3.stderr, /__RELAY_ORIGIN__/);
});

test('page.sh gives every build an id: in the page, in the address of each of its files, and in settings.json', () => {
  const build = (web, relay = 'https://relay.example.com') => {
    const out = join(mkdtempSync(join(tmpdir(), 'fd-out-')), 'p'), r = runPage([relay, out], web);
    assert.equal(r.status, 0, r.stderr);
    const id = JSON.parse(readFileSync(join(out, 'settings.json'), 'utf8')).build;
    const html = readFileSync(join(out, 'index.html'), 'utf8');
    assert.ok(html.includes(`<meta name="build" content="${id}">`), html);
    assert.ok(html.includes(`href="system.css?v=${id}"`) && html.includes(`src="app.js?v=${id}"`) && html.includes(`href="icon.png?v=${id}"`), html);
    const app = readFileSync(join(out, 'app.js'), 'utf8');
    assert.ok(app.includes(`from './seal.js?v=${id}'`));
    // The page may not load look.js yet; when it does, it asks for this build's copy.
    if (readFileSync(join(web, 'app.js'), 'utf8').includes('look.js')) assert.ok(app.includes(`from './look.js?v=${id}'`), app);
    assert.equal(readFileSync(join(out, 'look.js'), 'utf8'), readFileSync(join(web, 'look.js'), 'utf8'));
    return id;
  };
  const web = pageFixture(), first = build(web);
  assert.equal(build(web), first, 'the same files give the same id');
  assert.notEqual(build(web, 'https://other.example.com'), first, 'another relay is another build');
  for (const f of ['index.html', 'app.js', 'seal.js', 'look.js', 'system.css', 'icon.png']) {
    const w = pageFixture(); writeFileSync(join(w, f), readFileSync(join(w, f), 'utf8') + '\n');
    assert.notEqual(build(w), first, f + ' changed and the id did not');
  }
  // The real page has every place the id goes.
  build(join(root, 'relay', 'web'));
  // A page without one of them is refused: a file the phone kept would then never be replaced.
  for (const [f, a] of [['index.html', '<meta name="build" content="">'], ['index.html', 'href="system.css"'], ['index.html', 'src="app.js"'], ['index.html', 'href="icon.png"'], ['app.js', "'./seal.js'"]]) {
    const w = pageFixture(), out = join(mkdtempSync(join(tmpdir(), 'fd-out-')), 'p');
    writeFileSync(join(w, f), readFileSync(join(w, f), 'utf8').replace(a, ''));
    const r = runPage(['https://relay.example.com', out], w);
    assert.notEqual(r.status, 0, a); assert.match(r.stderr, /build id/, a);
    assert.ok(!existsSync(out), 'nothing written after a refusal');
  }
  // look.js named in a way the build id cannot reach, or twice, is refused too.
  for (const line of ['import { headline } from "./look.js";\n', "import { headline } from './look.js';\nimport { openItem } from './look.js';\n"]) {
    const w = pageFixture(), out = join(mkdtempSync(join(tmpdir(), 'fd-out-')), 'p');
    writeFileSync(join(w, 'app.js'), "import { seal } from './seal.js';\n" + line);
    const r = runPage(['https://relay.example.com', out], w);
    assert.notEqual(r.status, 0, line); assert.match(r.stderr, /build id/, line);
    assert.ok(!existsSync(out), 'nothing written after a refusal');
  }
});

test("page.sh puts the relay's address into the page's Content-Security-Policy", () => {
  const web = pageFixture(), out = join(mkdtempSync(join(tmpdir(), 'fd-out-')), 'page');
  const r = runPage(['https://relay.example.com/', out], web);
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(join(out, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /__RELAY_ORIGIN__/);
  assert.equal(html.split('https://relay.example.com').length - 1, 2, 'every occurrence replaced');
  assert.doesNotMatch(html, /relay\.example\.com\//, 'a trailing slash is dropped');
  assert.equal(JSON.parse(readFileSync(join(out, 'settings.json'), 'utf8')).relay, 'https://relay.example.com');
});

// Runs the config step of deploy.sh (sourced, so main does not run) on a temp file.
function mergeConfig(file, origin) {
  return sh(['-c', 'source deploy/deploy.sh; merge_config "$1" "$2"', 'x', file, origin]);
}

test('the relay\'s config and tokens live in the data volume, so a second deploy keeps them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fd-cfg-')), file = join(dir, 'config.json');
  writeFileSync(file, JSON.stringify({ brokerToken: 'b-token-1', phoneToken: 'p-token-1', allowOrigin: 'https://old.example.org' }));
  const r = mergeConfig(file, 'https://page.example.com');
  assert.equal(r.status, 0, r.stderr);
  const c = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(c.brokerToken, 'b-token-1');
  assert.equal(c.phoneToken, 'p-token-1');
  assert.equal(mergeConfig(file, 'https://page.example.com').status, 0);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).brokerToken, 'b-token-1');
  // the wiring: the relay reads /data/config.json and the volume is the one deploy.sh fills
  assert.match(read('deploy/compose.yaml'), /FRONTDESK_RELAY_CONFIG=\/data\/config\.json/);
  assert.match(read('deploy/deploy.sh'), /frontdesk-relay-data:\/data/);
});

test('deploy.sh writes the page origin, the listen address and trustProxy into the relay\'s config', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fd-cfg-')), file = join(dir, 'config.json');
  assert.equal(mergeConfig(file, 'https://page.example.com').status, 0);   // no file yet
  const c = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(c.allowOrigin, 'https://page.example.com');
  assert.equal(c.listen, '0.0.0.0');
  assert.equal(c.trustProxy, true);
  assert.deepEqual(Object.keys(c).sort(), ['allowOrigin', 'listen', 'trustProxy']);
  const bad = mergeConfig(file, 'page.example.com/with path');
  assert.notEqual(bad.status, 0, 'an origin must be scheme and host only');
});

test('each script passes a syntax check and stops with usage when an argument is missing', () => {
  for (const s of scripts) {
    assert.equal(sh(['-n', s]).status, 0, s + ' fails bash -n');
    const r = sh([s]);
    assert.equal(r.status, 2, s + ' exits 2 with no arguments');
    assert.match(r.stderr + r.stdout, /usage/i);
    const one = sh([s, 'only-one']);
    assert.equal(one.status, 2, s + ' exits 2 with one argument');
  }
  assert.match(read('deploy/deploy.sh'), /^set -euo pipefail/m);
});

// One site of the site file: the lines between its opening line and the closing brace at column 0.
function site(name) {
  const lines = read('deploy/site.caddy').split('\n');
  const from = lines.findIndex((l) => l.startsWith(name + ' {'));
  assert.ok(from >= 0, 'no site ' + name);
  return lines.slice(from + 1, lines.indexOf('}', from)).join('\n');
}

test('the push site has no access log, and the relay site keeps its own', () => {
  // An encrypted push carries the Bark device key in its path, so that path must not be logged.
  assert.doesNotMatch(site('__PUSH_NAME__'), /^\s*log\b/m);
  assert.match(site('__RELAY_NAME__'), /^\s*log\b/m);
});

test('the site file names the two upstreams and has the three placeholders', () => {
  const c = read('deploy/site.caddy');
  assert.match(site('__RELAY_NAME__'), /reverse_proxy\s+frontdesk-relay:8787\b/);
  assert.match(site('__PUSH_NAME__'), /reverse_proxy\s+frontdesk-bark:8080\b/);
  assert.match(site('__PUSH_NAME__'), /path \/__BARK_PREFIX__ \/__BARK_PREFIX__\/\*/);
  assert.doesNotMatch(c, /\{\$/, 'the shared Caddy knows nothing of this app\'s environment');
  assert.doesNotMatch(c, /reverse_proxy\s+(relay|bark):/, 'only the frontdesk- names are used across edge');
});

// Stand-ins for ssh, docker, dig and curl. ssh runs the remote command here, with HOME as the
// server's home; every call is recorded.
function serverFixture({ addSite = true, network = 0, relayAddr = '192.0.2.10', pushAddr = '192.0.2.10', addSiteExit = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fd-server-'));
  const bin = join(dir, 'bin'); mkdirSync(bin);
  const exe = (file, body) => { writeFileSync(file, '#!/usr/bin/env bash\n' + body); chmodSync(file, 0o755); };
  exe(join(bin, 'ssh'), 'printf \'%s\\n\' "$*" >> "$FAKE/ssh.log"\nshift\neval "$*"\n');
  exe(join(bin, 'docker'), 'printf \'%s\\n\' "$*" >> "$FAKE/docker.log"\nif [ "$1 $2" = "network inspect" ]; then exit "$FAKE_NETWORK"; fi\nexit 0\n');
  exe(join(bin, 'dig'), 'case "$2" in relay.example.org) echo "$FAKE_RELAY_ADDR" ;; push.example.org) echo "$FAKE_PUSH_ADDR" ;; esac\n');
  exe(join(bin, 'curl'), 'exit 0\n');
  const home = join(dir, 'home'); mkdirSync(join(home, 'frontdesk', 'deploy'), { recursive: true });
  if (addSite) {
    mkdirSync(join(home, 'edge'));
    exe(join(home, 'edge', 'add-site'), 'printf \'%s\\n\' "$*" > "$FAKE/add-site.args"\ncat > "$FAKE/add-site.input"\nexit "$FAKE_ADD_SITE_EXIT"\n');
  }
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, HOME: home, FAKE: dir, FAKE_NETWORK: String(network), FAKE_RELAY_ADDR: relayAddr, FAKE_PUSH_ADDR: pushAddr, FAKE_ADD_SITE_EXIT: String(addSiteExit) };
  const log = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '');
  return { dir, home, env, log, deploy: () => sh(['deploy/deploy.sh', 'vps.example.org', 'relay.example.org', 'push.example.org', 'https://page.example.org'], { env }) };
}

test('deploy.sh stops before shipping when the server has no add-site', () => {
  for (const opts of [{ addSite: false }, { network: 1 }]) {
    const f = serverFixture(opts);
    const r = f.deploy();
    assert.notEqual(r.status, 0, JSON.stringify(opts));
    assert.match(r.stderr, /shared Caddy/, r.stderr);
    assert.doesNotMatch(f.log('ssh.log'), /tar -x|rm -rf|docker volume|up -d/, 'nothing was shipped or started: ' + f.log('ssh.log'));
  }
});

test('deploy.sh stops before shipping when a name does not resolve', () => {
  const cases = [[{ relayAddr: '' }, /does not resolve/], [{ pushAddr: '' }, /does not resolve/], [{ pushAddr: '192.0.2.99' }, /different addresses/]];
  for (const [opts, said] of cases) {
    const f = serverFixture(opts);
    const r = f.deploy();
    assert.notEqual(r.status, 0, JSON.stringify(opts));
    assert.match(r.stderr, said, r.stderr);
    assert.equal(f.log('ssh.log'), '', 'the server was not even asked');
  }
});

test('deploy.sh fills the site in on the server and gives it to add-site', () => {
  const f = serverFixture();
  writeFileSync(join(f.home, 'frontdesk', 'deploy', 'site.caddy'), read('deploy/site.caddy'));
  writeFileSync(join(f.home, 'frontdesk', '.env'), 'NODE_IMAGE=node:22-alpine\nRELAY_NAME=relay.example.org\nPUSH_NAME=push.example.org\nBARK_PREFIX=0123abcd\n');
  const send = () => sh(['-c', 'source deploy/deploy.sh; send_site "$1"', 'x', 'vps.example.org'], { env: f.env });
  const r = send();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(f.log('add-site.args').trim(), 'frontdesk');
  const sent = f.log('add-site.input');
  assert.match(sent, /^relay\.example\.org \{$/m);
  assert.match(sent, /^push\.example\.org \{$/m);
  assert.match(sent, /path \/0123abcd \/0123abcd\/\*/);
  // the filled-in site file holds no placeholder and no {$
  assert.doesNotMatch(sent, /__[A-Z_]+__/);
  assert.doesNotMatch(sent, /\{\$/);
  assert.ok(!(r.stdout + r.stderr).includes('0123abcd'), 'the bark prefix is not printed');
  // A site the shared Caddy refuses fails the deploy.
  const bad = serverFixture({ addSiteExit: 1 });
  writeFileSync(join(bad.home, 'frontdesk', 'deploy', 'site.caddy'), read('deploy/site.caddy'));
  writeFileSync(join(bad.home, 'frontdesk', '.env'), 'RELAY_NAME=relay.example.org\nPUSH_NAME=push.example.org\nBARK_PREFIX=0123abcd\n');
  assert.notEqual(sh(['-c', 'source deploy/deploy.sh; send_site "$1"', 'x', 'vps.example.org'], { env: bad.env }).status, 0);
  // A server whose .env lacks a value sends nothing.
  const half = serverFixture();
  writeFileSync(join(half.home, 'frontdesk', 'deploy', 'site.caddy'), read('deploy/site.caddy'));
  writeFileSync(join(half.home, 'frontdesk', '.env'), 'RELAY_NAME=relay.example.org\nPUSH_NAME=push.example.org\n');
  assert.notEqual(sh(['-c', 'source deploy/deploy.sh; send_site "$1"', 'x', 'vps.example.org'], { env: half.env }).status, 0);
  assert.equal(half.log('add-site.input'), '', 'add-site was not called');
});

// A stand-in for ssh: it records its arguments and its input, and answers from a file.
const TOKEN = 'b'.repeat(32);
function tokenFixture(answer, exit = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'fd-token-'));
  const bin = join(dir, 'bin'); mkdirSync(bin);
  writeFileSync(join(bin, 'ssh'), '#!/usr/bin/env bash\nprintf \'%s\\n\' "$@" > "$FAKE_SSH/argv"\ncat > "$FAKE_SSH/stdin"\ncat "$FAKE_SSH/answer"\nexit "$(cat "$FAKE_SSH/exit")"\n');
  chmodSync(join(bin, 'ssh'), 0o755);
  writeFileSync(join(dir, 'answer'), answer);
  writeFileSync(join(dir, 'exit'), String(exit));
  const home = join(dir, 'home'), cfg = join(home, 'personal', 'config.json');
  const run = (...args) => sh(['deploy/token.sh', ...args], { env: { ...process.env, PATH: bin + ':' + process.env.PATH, FAKE_SSH: dir, FRONTDESK_HOME: home } });
  return { dir, home, cfg, run };
}

test("token.sh writes the relay's address and token into the profile config and prints no token", () => {
  const f = tokenFixture('relay.example.org\n' + TOKEN + '\n');
  mkdirSync(dirname(f.cfg), { recursive: true });
  const before = { folders: ['~/notes'], publicUrl: 'https://page.example.org', relay: { url: 'http://127.0.0.1:43000', brokerToken: '', note: 'kept' }, bark: { deviceKey: 'device-key-1' } };
  writeFileSync(f.cfg, JSON.stringify(before), { mode: 0o644 });
  const r = f.run('vps.example.org');
  assert.equal(r.status, 0, r.stderr);
  const c = JSON.parse(readFileSync(f.cfg, 'utf8'));
  assert.deepEqual(c, { ...before, relay: { url: 'https://relay.example.org', brokerToken: TOKEN, note: 'kept' } });
  assert.equal(statSync(f.cfg).mode & 0o777, 0o600);
  assert.ok(!(r.stdout + r.stderr).includes(TOKEN), 'the token is not printed');
  assert.match(r.stdout, /relay\.example\.org/);
  // What went to the server: the host, and a script that reads the config in the data volume, read-only.
  assert.equal(readFileSync(join(f.dir, 'argv'), 'utf8').split('\n')[0], 'vps.example.org');
  const remote = readFileSync(join(f.dir, 'stdin'), 'utf8');
  assert.match(remote, /frontdesk-relay-data:\/data:ro/);
  assert.match(remote, /\/data\/config\.json/);
  assert.match(remote, /RELAY_NAME/);
  // With no profile config yet, one is made, readable by the owner only.
  const fresh = tokenFixture('relay.example.org\n' + TOKEN + '\n');
  assert.equal(fresh.run('vps.example.org').status, 0);
  assert.deepEqual(JSON.parse(readFileSync(fresh.cfg, 'utf8')), { relay: { url: 'https://relay.example.org', brokerToken: TOKEN } });
  assert.equal(statSync(fresh.cfg).mode & 0o777, 0o600);
});

test("token.sh leaves the config as it was when the server's answer is not a name and a token", () => {
  const answers = [
    ['', 0], ['relay.example.org\n', 0], [TOKEN + '\n', 0], ['relay.example.org\nshort\n', 0],
    ['relay.example.org/x y\n' + TOKEN + '\n', 0], ['relay.example.org\n' + TOKEN + '\nextra\n', 0],
    ['relay.example.org\n' + TOKEN + '\n', 255],
  ];
  for (const [answer, exit] of answers) {
    const f = tokenFixture(answer, exit);
    mkdirSync(dirname(f.cfg), { recursive: true });
    const before = JSON.stringify({ relay: { url: 'http://127.0.0.1:43000', brokerToken: 'old-token-old-token-old' } });
    writeFileSync(f.cfg, before, { mode: 0o600 });
    const r = f.run('vps.example.org');
    assert.notEqual(r.status, 0, JSON.stringify(answer) + ' exit ' + exit);
    assert.equal(readFileSync(f.cfg, 'utf8'), before, 'the config is unchanged after ' + JSON.stringify(answer) + ' exit ' + exit);
    assert.ok(!(r.stdout + r.stderr).includes(TOKEN), 'the token is not printed');
    assert.deepEqual(readdirSync(dirname(f.cfg)), ['config.json'], 'no half-written file is left');
  }
});

test('token.sh passes a syntax check and stops with usage unless it gets one host', () => {
  assert.equal(sh(['-n', 'deploy/token.sh']).status, 0);
  for (const args of [[], ['a', 'b'], ['']]) {
    const f = tokenFixture('relay.example.org\n' + TOKEN + '\n');
    const r = f.run(...args);
    assert.equal(r.status, 2, JSON.stringify(args));
    assert.match(r.stderr, /usage/i);
    assert.ok(!existsSync(join(f.dir, 'argv')), 'ssh was not called');
  }
});

// bark-key.sh with an ssh that runs the server's half here, in a home of its own.
const KEY = 'AbCdEf0123456789xyzXYZ';
function barkFixture({ env = 'RELAY_NAME=relay.example.org\nPUSH_NAME=push.example.org\nBARK_PREFIX=0123abcd\n', edge = true, exit = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fd-bark-')), bin = join(dir, 'bin'), server = join(dir, 'server');
  mkdirSync(bin); mkdirSync(join(server, 'frontdesk'), { recursive: true });
  if (edge) mkdirSync(join(server, 'edge'));
  if (env !== null) writeFileSync(join(server, 'frontdesk', '.env'), env);
  writeFileSync(join(bin, 'ssh'), `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${dir}/argv"\n[ ${exit} = 0 ] || exit ${exit}\nshift\nHOME="${server}" exec bash -c "$*"\n`);
  chmodSync(join(bin, 'ssh'), 0o755);
  const home = join(dir, 'home'), cfg = join(home, 'personal', 'config.json');
  mkdirSync(dirname(cfg), { recursive: true });
  const before = { folders: ['~/notes'], bark: { server: 'https://old.example.org', deviceKey: '', encrypt: { key: '', iv: '' } } };
  writeFileSync(cfg, JSON.stringify(before), { mode: 0o600 });
  const run = (input, ...args) => sh(['deploy/bark-key.sh', ...(args.length ? args : ['vps.example.org'])], { input, env: { ...process.env, PATH: bin + ':' + process.env.PATH, FRONTDESK_HOME: home } });
  return { dir, server, cfg, before, run, config: () => JSON.parse(readFileSync(cfg, 'utf8')), alert: join(server, 'edge', '.env') };
}

test('bark-key.sh puts the key on this Mac and on the server, and shows it nowhere', () => {
  const f = barkFixture(), r = f.run(KEY + '\n');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(f.config(), { ...f.before, bark: { ...f.before.bark, server: 'https://push.example.org/0123abcd', deviceKey: KEY } });
  assert.equal(statSync(f.cfg).mode & 0o777, 0o600);
  assert.equal(readFileSync(f.alert, 'utf8'), `ALERT_WEBHOOK_URL=http://frontdesk-bark:8080/0123abcd/push\nALERT_CONTAINER=frontdesk-bark-1\nALERT_DEVICE_KEY=${KEY}\n`);
  assert.equal(statSync(f.alert).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(join(f.server, 'edge')), ['.env'], 'no half-written file is left');
  for (const [what, text] of [['output', r.stdout + r.stderr], ['ssh arguments', readFileSync(join(f.dir, 'argv'), 'utf8')]]) {
    assert.ok(!text.includes(KEY), 'the key is in the ' + what);
    assert.ok(!text.includes('0123abcd'), 'the prefix is in the ' + what);
  }
});

test('bark-key.sh changes nothing when the key or the server is not right', () => {
  const cases = [['empty', '\n', {}], ['a whole address', 'https://push.example.org/0123abcd/' + KEY + '\n', {}], ['shell text', 'a$(id)bbbbbbbbbbbb\n', {}],
    ['no deploy yet', KEY + '\n', { env: null }], ['no prefix', KEY + '\n', { env: 'PUSH_NAME=push.example.org\n' }], ['no shared Caddy', KEY + '\n', { edge: false }], ['no connection', KEY + '\n', { exit: 255 }]];
  for (const [what, input, opts] of cases) {
    const f = barkFixture(opts), r = f.run(input);
    assert.notEqual(r.status, 0, what);
    assert.deepEqual(f.config(), f.before, what);
    assert.ok(!existsSync(f.alert), what);
    assert.ok(!(r.stdout + r.stderr).includes(KEY), what + ': the key is printed');
  }
  const f = barkFixture();
  assert.equal(f.run(KEY + '\n', 'a', 'b').status, 2);
  assert.ok(!existsSync(join(f.dir, 'argv')), 'ssh was not called');
});

test('the config a first deploy writes is one the relay starts on', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fd-first-')), file = join(dir, 'config.json');
  assert.equal(mergeConfig(file, 'https://page.example.com').status, 0);
  const { loadConfig } = await import('../relay/relay.mjs');
  const cfg = loadConfig(file);
  assert.ok(cfg.phoneToken && cfg.brokerToken && cfg.phoneToken !== cfg.brokerToken, 'the relay made its two tokens');
  assert.deepEqual([cfg.allowOrigin, cfg.listen, cfg.trustProxy], ['https://page.example.com', '0.0.0.0', true]);
  // A second deploy keeps them, and so does the next start.
  assert.equal(mergeConfig(file, 'https://page.example.com').status, 0);
  assert.deepEqual([loadConfig(file).phoneToken, loadConfig(file).brokerToken], [cfg.phoneToken, cfg.brokerToken]);
});

test('a second deploy makes the running services use the new files', () => {
  // The relay's files and the Caddyfile are bind mounts: compose sees no change in them, so
  // without a forced recreate the old code runs on.
  const lines = read('deploy/deploy.sh').split('\n');
  const up = lines.find((l) => /docker compose .*\bup -d\b/.test(l));
  assert.ok(up, 'deploy.sh starts the services');
  assert.match(up, /--force-recreate/);
  // Every compose command on the server names the env file: the images come from it.
  for (const l of lines.filter((x) => /compose\.yaml/.test(x) && /docker compose/.test(x))) assert.match(l, /--env-file \.env/, l.trim().slice(0, 100));
});

// page.sh inside a small git repo of its own, with the page's files committed.
function pageRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'fd-pagerepo-'));
  mkdirSync(join(dir, 'deploy')); mkdirSync(join(dir, 'relay', 'web'), { recursive: true });
  writeFileSync(join(dir, 'deploy', 'page.sh'), read('deploy/page.sh'), { mode: 0o755 });
  writeFileSync(join(dir, 'relay', 'web', 'index.html'), '<meta http-equiv="Content-Security-Policy" content="connect-src \'self\' __RELAY_ORIGIN__">\n<meta name="build" content="">\n<link rel="stylesheet" href="system.css">\n<link rel="apple-touch-icon" href="icon.png">\n<script type="module" src="app.js"></script>\n');
  writeFileSync(join(dir, 'relay', 'web', 'app.js'), "import { seal } from './seal.js';\n");
  for (const f of ['seal.js', 'look.js', 'system.css', 'icon.png']) writeFileSync(join(dir, 'relay', 'web', f), '// ' + f + '\n');
  const git = (...a) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
  git('init', '-q'); git('add', '.'); git('commit', '-q', '-m', 'the page');
  const env = { ...process.env }; delete env.FRONTDESK_WEB_DIR;
  const run = (out) => spawnSync('bash', ['deploy/page.sh', 'https://relay.example.com', out], { cwd: dir, encoding: 'utf8', env });
  return { dir, run };
}

test('page.sh refuses to build the page from files that differ from the commit', () => {
  const { dir, run } = pageRepo();
  const outs = mkdtempSync(join(tmpdir(), 'fd-out-'));
  const clean = run(join(outs, 'clean'));
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /host name used by nothing else/, 'it says the page needs an origin of its own');
  // A changed file: a break left by a killed run, or an edit not yet committed.
  writeFileSync(join(dir, 'relay', 'web', 'app.js'), '// changed\n');
  const changed = run(join(outs, 'changed'));
  assert.notEqual(changed.status, 0);
  assert.match(changed.stderr, /app\.js/);
  assert.ok(!existsSync(join(outs, 'changed')), 'nothing is written after a refusal');
  // A file git does not know.
  execFileSync('git', ['checkout', '--', 'relay/web/app.js'], { cwd: dir });
  writeFileSync(join(dir, 'relay', 'web', 'extra.js'), '// new\n');
  const extra = run(join(outs, 'extra'));
  assert.notEqual(extra.status, 0);
  assert.match(extra.stderr, /extra\.js/);
});

// Stand-ins for ssh, docker and curl. ssh runs the remote script here; docker and curl answer
// from the values given.
function checkFixture({ healthz = '200', root = '404', origin = '403', control = 0, search = 1, found = '', folder = true, inFolder = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fd-check-'));
  const bin = join(dir, 'bin'); mkdirSync(bin);
  const exe = (name, body) => { writeFileSync(join(bin, name), '#!/usr/bin/env bash\n' + body); chmodSync(join(bin, name), 0o755); };
  exe('ssh', 'shift\neval "$*"\n');
  exe('docker', 'for a in "$@"; do [ "$a" = "-q" ] && exit "$FAKE_CONTROL"; done\n[ -n "$FAKE_FOUND" ] && printf \'%s\\n\' "$FAKE_FOUND"\nexit "$FAKE_SEARCH"\n');
  exe('curl', 'code="$FAKE_ROOT"\nfor a in "$@"; do case "$a" in Origin:*) code="$FAKE_ORIGIN"; break ;; */healthz) code="$FAKE_HEALTHZ" ;; esac; done\nprintf \'%s\' "$code"\n');
  const home = join(dir, 'home'); mkdirSync(home);
  if (folder) { mkdirSync(join(home, 'frontdesk')); writeFileSync(join(home, 'frontdesk', 'file.txt'), 'nothing here ' + inFolder + '\n'); }
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, HOME: home, FAKE_HEALTHZ: healthz, FAKE_ROOT: root, FAKE_ORIGIN: origin, FAKE_CONTROL: String(control), FAKE_SEARCH: String(search), FAKE_FOUND: found };
  return sh(['deploy/check.sh', 'vps.example.org', 'relay.example.org', 'marker-plum-7731'], { env });
}

test('check.sh passes only when every check could run and found nothing', () => {
  const good = checkFixture();
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.equal(good.stdout.split('\n').filter((l) => l.startsWith('ok ')).length, 4, good.stdout);
  const cases = [
    ['the search could not run', { search: 125 }, /could not run/],
    ['the volume holds no sealed snapshot to search', { control: 1 }, /no sealed snapshot/],
    ['the volume could not be read at all', { control: 125 }, /no sealed snapshot|could not run/],
    ['the marker is in the volume', { search: 0, found: '/data/relay.json' }, /marker was found/],
    ['the marker is in the deploy folder', { inFolder: 'marker-plum-7731' }, /marker was found/],
    ['the deploy folder is missing', { folder: false }, /frontdesk is missing/],
    ['another origin is answered', { origin: '200' }, /another origin/],
    ['the relay does not answer', { healthz: '000' }, /healthz/],
  ];
  for (const [what, opts, said] of cases) {
    const r = checkFixture(opts);
    assert.equal(r.status, 1, what + ': ' + r.stdout);
    assert.match(r.stdout, /^FAIL /m, what);
    assert.match(r.stdout, said, what + ': ' + r.stdout);
    assert.doesNotMatch(r.stdout, /all checks passed/, what);
  }
});

test('the shipped files start the relay', async () => {
  // What deploy.sh ships: the tracked files of relay/ and deploy/, and nothing above them. Node must
  // know relay/web/seal.js is a module from a package.json inside what is shipped.
  const shipped = execFileSync('git', ['ls-files', 'relay', 'deploy'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  assert.ok(shipped.includes('relay/package.json'), 'relay/package.json is shipped');
  assert.equal(JSON.parse(read('relay/package.json')).type, 'module');
  const dir = mkdtempSync(join(tmpdir(), 'fd-shipped-'));
  for (const f of shipped) { mkdirSync(dirname(join(dir, f)), { recursive: true }); cpSync(join(root, f), join(dir, f)); }
  const port = await new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => resolve(p)); }); });
  const data = join(dir, 'data'); mkdirSync(data);
  const child = spawn(process.execPath, ['relay/relay.mjs'], { cwd: dir, env: { PATH: process.env.PATH, FRONTDESK_RELAY_CONFIG: join(data, 'config.json'), FRONTDESK_RELAY_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.on('data', (c) => { out += c; }); child.stderr.on('data', (c) => { err += c; });
  try {
    for (let i = 0; i < 100 && !/listening/.test(out) && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 50));
    assert.match(out, /listening/, err);
    assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
    assert.doesNotMatch(err, /MODULE_TYPELESS_PACKAGE_JSON|Reparsing as ES module/, 'Node did not have to guess the module type');
  } finally { child.kill('SIGTERM'); }
});

// ---- guest.sh: a relay of their own for one more person --------------------------------------
function guestFixture(opts = {}) {
  const f = serverFixture(opts), bin = join(f.dir, 'bin'), secret = 'g'.repeat(32);
  const exe = (name, body) => { writeFileSync(join(bin, name), '#!/usr/bin/env bash\n' + body); chmodSync(join(bin, name), 0o755); };
  exe('dig', 'case "$2" in jane.example.org|relay.example.org) echo 192.0.2.10 ;; esac\n');
  // The step that reads the token gets it on its output, as from the real container.
  exe('docker', `printf '%s\\n' "$*" >> "$FAKE/docker.log"\ncase "$*" in "network inspect"*) exit "$FAKE_NETWORK" ;; *":/data:ro"*) printf ${secret} ;; esac\nexit 0\n`);
  const home = join(f.dir, 'mac'), env = { ...f.env, FRONTDESK_HOME: home };
  // The owner's own deploy is on the same server, and must stay as it is.
  writeFileSync(join(f.home, 'frontdesk', '.env'), 'RELAY_NAME=relay.example.org\n');
  if (existsSync(join(f.home, 'edge'))) { mkdirSync(join(f.home, 'edge', 'sites')); writeFileSync(join(f.home, 'edge', 'sites', 'frontdesk.caddy'), 'relay.example.org {\n}\n'); }
  return { ...f, secret, invite: join(home, 'invites', 'jane.txt'), run: (...a) => sh(['deploy/guest.sh', ...a], { env }) };
}
const GUEST = ['vps.example.org', 'jane', 'jane.example.org', 'https://jane-page.example.org'];

test('guest.sh gives a second person a relay apart from the owner\'s, and an invite that setup reads', async () => {
  const f = guestFixture(), r = f.run(...GUEST);
  assert.equal(r.status, 0, r.stderr);
  const { readInvite } = await import('../src/setup.mjs');
  assert.deepEqual(readInvite(readFileSync(f.invite, 'utf8')), { relay: 'https://jane.example.org', page: 'https://jane-page.example.org', token: f.secret });
  assert.equal(statSync(f.invite).mode & 0o777, 0o600);
  assert.ok(!(r.stdout + r.stderr + f.log('ssh.log') + f.log('docker.log')).includes(f.secret), 'the token is shown nowhere');
  assert.ok(!(r.stdout + r.stderr).includes('fd1_'), 'the invite is not printed');
  assert.equal(f.log('add-site.args').trim(), 'frontdesk-jane');
  assert.match(f.log('add-site.input'), /^jane\.example\.org \{$[\s\S]*reverse_proxy frontdesk-jane-relay:8787 /m);
  assert.doesNotMatch(f.log('add-site.input').replace(/^#.*$/gm, ''), /__[A-Z_]+__/);
  // Nothing of the owner's is named: not the folder, the volume or the project.
  const did = f.log('docker.log') + f.log('ssh.log');
  assert.match(did, /-p frontdesk-jane /);
  assert.doesNotMatch(did, /frontdesk-relay-data|~\/frontdesk(?![-\w])/);
  assert.equal(readFileSync(join(f.home, 'frontdesk', '.env'), 'utf8'), 'RELAY_NAME=relay.example.org\n');
  for (const p of ['relay/relay.mjs', 'deploy/guest.yaml', '.env']) assert.ok(existsSync(join(f.home, 'frontdesk-guests', 'jane', p)), p);
});

test('guest.sh stops before shipping: a name in use, a name that points nowhere, a bad word, no https, no shared Caddy', () => {
  const cases = [
    [{}, ['vps.example.org', 'jane', 'relay.example.org', GUEST[3]], /already the name of another site/],
    [{}, ['vps.example.org', 'jane', 'none.example.org', GUEST[3]], /does not resolve/],
    [{}, ['vps.example.org', 'Jane Doe', GUEST[2], GUEST[3]], /one short word/],
    [{}, ['vps.example.org', 'jane', GUEST[2], 'http://jane-page.example.org'], /https/],
    [{ addSite: false }, GUEST, /shared Caddy/],
  ];
  for (const [opts, args, why] of cases) {
    const f = guestFixture(opts), r = f.run(...args);
    assert.notEqual(r.status, 0, String(why)); assert.match(r.stderr, why);
    assert.ok(!existsSync(join(f.home, 'frontdesk-guests')) && !existsSync(f.invite), 'nothing was shipped');
  }
  assert.equal(guestFixture().run('vps.example.org').status, 2);
});

test('guest.sh --remove takes away that person\'s relay only', () => {
  const f = guestFixture();
  assert.equal(f.run(...GUEST).status, 0);
  writeFileSync(join(f.home, 'edge', 'sites', 'frontdesk-jane.caddy'), 'x');
  const r = f.run('--remove', 'vps.example.org', 'jane');
  assert.equal(r.status, 0, r.stderr);
  assert.match(f.log('docker.log'), /compose -p frontdesk-jane .*down --volumes/);
  assert.ok(!existsSync(f.invite) && !existsSync(join(f.home, 'edge', 'sites', 'frontdesk-jane.caddy')));
  assert.ok(existsSync(join(f.home, 'edge', 'sites', 'frontdesk.caddy')) && existsSync(join(f.home, 'frontdesk', '.env')));
  assert.notEqual(f.run('--remove', 'vps.example.org', 'jane').status, 0, 'a second time there is nothing to remove');
});

test('the guest relay runs as compose.yaml runs the owner\'s', () => {
  const part = (file) => read(file).split(/^services:$/m)[1].split(/^volumes:$/m)[0].split(/^ {2}bark:$/m)[0].trim();
  const same = (t) => t.replace(/frontdesk-(\$\{GUEST\}-)?relay/, 'NAME').replace(/- (relay-)?data:\/data/, '- DATA');
  assert.equal(same(part('deploy/guest.yaml')), same(part('deploy/compose.yaml')));
});

#!/usr/bin/env node
// frontdesk: reaches the owner on the phone when a coding agent on this Mac needs them.
//
//   frontdesk setup                        the first setup, step by step; run again to change an answer
//   frontdesk update                       the newest version, and the service restarted
//   frontdesk run                          the broker (polls herdr, LaunchBox, the relay; listens on nothing)
//   frontdesk pair [--reset]               pair the phone (six letters to compare); --reset cuts the old phone off first
//   frontdesk invite [<name> [--again] | --remove <name>]   the host of a relay: who else uses it, one more, one less
//   frontdesk status                       what the broker last saw
//   frontdesk notify <urgent|normal|low> "<title>"   raise an item
//   frontdesk mute <minutes>               no pushes for 1 to 1440 minutes
//   frontdesk hold                         no pushes, and LaunchBox paused in hold mode
//   frontdesk resume                       undo mute and hold
//   frontdesk service install | uninstall | status   the broker as a launchd service (starts at login)
//
// notify, mute, hold and resume leave a file in the profile's spool for the running broker.
// The profile folder is FRONTDESK_HOME (default ~/.frontdesk) plus /personal.
import fs from 'node:fs';
import os from 'node:os';
import { Writable } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, profileDir } from '../src/config.mjs';
import { createSpool } from '../src/spool.mjs';
import readline from 'node:readline';
import { loadPairing } from '../src/pairing.mjs';
import { quietRepeats } from '../src/quiet.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = 'usage: frontdesk setup | update | run | pair [--reset] | invite [<name> [--again] | --remove <name>] | status | notify <urgent|normal|low> "<title>" | mute <minutes> | hold | resume | service install|uninstall|status';
const fail = (msg, code = 2) => { console.error(`frontdesk: ${msg}`); process.exit(code); };

// The broker's relay token: the profile config, else the local relay's own config file when the
// relay runs on this Mac (the development setup).
function brokerToken(cfg, stop = (msg) => fail(msg, 1)) {
  if (cfg.relay.brokerToken) return cfg.relay.brokerToken;
  const local = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(cfg.relay.url);
  const file = path.join(ROOT, 'relay', 'config.json');
  if (local && fs.existsSync(file)) {
    const token = JSON.parse(fs.readFileSync(file, 'utf8')).brokerToken;
    if (token) return token;
  }
  return stop(`no relay token: set relay.brokerToken in ${cfg.file}`);
}

// The address of the phone page, or nothing when the profile names none. The relay serves no
// page, so a push then carries no link.
const publicUrl = (cfg) => String(cfg.publicUrl || '').replace(/\/+$/, '');

async function runBroker(cfg) {
  const [{ loadPolicy }, { createHerdr }, { createHerdrWatcher }, { createLaunchBox, noLaunchBox }, { createLaunchBoxWatcher },
    { createItems }, { createAudit }, { createActions }, { createRelayClient }, { createBroker }, { sendBark }, { idleSeconds }] = await Promise.all([
    import('../src/policy.mjs'), import('../src/herdr.mjs'), import('../src/watch-herdr.mjs'), import('../src/launchbox.mjs'),
    import('../src/watch-launchbox.mjs'), import('../src/items.mjs'), import('../src/audit.mjs'), import('../src/actions.mjs'),
    import('../src/relay-client.mjs'), import('../src/broker.mjs'), import('../src/bark.mjs'), import('../src/presence.mjs'),
  ]);
  // The same line again within a minute is left out and counted: a relay that cannot be reached
  // would otherwise write a line every two seconds into the service's log.
  const log = quietRepeats((msg) => console.log(`${new Date().toLocaleTimeString()}  ${msg}`));
  // One broker per profile: two would push twice and overwrite each other's items.
  const { acquireLock } = await import('../src/lock.mjs');
  const lock = acquireLock(path.join(cfg.dir, 'broker.lock'));
  process.on('exit', () => lock.release());
  const policy = loadPolicy(cfg.policyFile, { warn: log });
  if (!cfg.folders.length) log(`no folders in ${cfg.file}: no session will be watched`);
  const herdr = createHerdr({ bin: cfg.herdrBin });
  const herdrWatcher = createHerdrWatcher({ herdr, cfg, graceSec: policy.deskGraceSec, minWorkSec: policy.minWorkSec });
  const lb = cfg.launchbox ? createLaunchBox({ url: cfg.launchbox.url, tokenFile: cfg.launchbox.tokenFile }) : noLaunchBox();
  // On the very first run every row already there is the baseline; after that, a row that has no
  // item (it appeared while the broker was down) is raised.
  const firstRun = !fs.existsSync(cfg.itemsFile);
  const items = createItems({ file: cfg.itemsFile });
  const lbWatcher = createLaunchBoxWatcher({ lb, known: firstRun ? null : (k) => items.seen(k) });
  const audit = createAudit({ file: cfg.auditFile });
  const mute = { until: 0 };
  const actions = createActions({ herdr, lb, items, cfg, mute, audit });
  const relay = createRelayClient({ url: cfg.relay.url, token: brokerToken(cfg) });
  const config = { ...cfg, publicUrl: publicUrl(cfg) };
  // A push that does not reach Bark throws, so the broker retries it and shows the failure.
  const push = async (p) => {
    if (!cfg.bark.deviceKey) throw new Error(`no Bark device key in ${cfg.file}`);
    const out = await sendBark(cfg.bark, p);
    if (!out.ok) throw new Error(`Bark answered ${out.status} ${out.body || ''}`.trim());
    log(`push: Bark answered ${out.status}`);
  };
  const broker = createBroker({
    cfg: config, herdrWatcher, lbWatcher, lb, items, actions, policy, mute, relay, push,
    idle: () => idleSeconds(), spool: createSpool({ dir: cfg.spoolDir }), log,
  });
  log(`broker: profile ${cfg.profile}, ${cfg.folders.length} folder(s), relay ${cfg.relay.url}, page ${config.publicUrl || `not set: pushes carry no link until publicUrl is set in ${cfg.file}`}`);
  broker.start();
  const stop = () => { broker.stop(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

async function status(cfg) {
  const file = path.join(cfg.dir, 'snapshot.json');
  // Without a pairing the broker sends the phone nothing and performs nothing.
  const unpaired = (await loadPairing(cfg.dir)) === null ? 'not paired with a phone: run frontdesk pair' : null;
  if (!fs.existsSync(file)) fail(`no snapshot yet in ${file}: is the broker running?${unpaired ? `\n${unpaired}` : ''}`, 1);
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ago = Math.round((Date.now() - s.laptopAt) / 1000);
  const mute = s.hold ? 'hold' : s.muteUntil > Date.now() ? `muted until ${new Date(s.muteUntil).toLocaleTimeString()}` : 'not muted';
  const lines = [`snapshot ${ago} s old · herdr ${s.herdr} · launchbox ${s.launchbox} · ${mute}`];
  lines.push(`sessions: ${(s.agents || []).map((a) => `${a.name || a.folder} ${a.status}`).join(', ') || 'none'}`);
  if (s.projects?.length) lines.push(`projects: ${s.projects.map((p) => `${p.name} ${p.state} (${p.running} running, ${p.ready} ready)`).join(', ')}`);
  if (s.pushFailingSince) lines.push(`pushes failing since ${new Date(s.pushFailingSince).toLocaleTimeString()}: ${s.pushError || 'unknown error'}`);
  if (unpaired) lines.unshift(unpaired);
  lines.push(`needs you: ${(s.items || []).length}`);
  for (const i of s.items || []) lines.push(`  ${i.id}  ${i.kind.padEnd(6)} ${i.title}`);
  console.log(lines.join('\n'));
}

// One line from the person. A hidden one is not shown while it is typed or pasted.
function prompter() {
  let quiet = false;
  const output = new Writable({ write(chunk, enc, done) { if (!quiet) process.stdout.write(chunk, enc); done(); } });
  const rl = readline.createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  const ask = (q, { hidden = false } = {}) => new Promise((resolve, reject) => {
    const closed = () => { quiet = false; reject(new Error('stopped')); };
    rl.once('close', closed);
    rl.question(`${q} `, (line) => { rl.off('close', closed); if (hidden) { quiet = false; process.stdout.write('\n'); } resolve(line); });
    quiet = hidden;
  });
  return { ask, close: () => rl.close() };
}

const serviceInstall = async (exec) => {
  const out = await exec(process.execPath, [path.join(ROOT, 'bin', 'frontdesk.mjs'), 'service', 'install']);
  if (out.code !== 0) throw new Error(`the service did not start: ${(out.stderr || out.stdout).trim()}`);
};

async function setup(args) {
  if (args.length) fail('setup takes no arguments');
  if (!process.stdin.isTTY || !process.stdout.isTTY) fail('setup asks questions and takes secrets: run it yourself, in a terminal', 1);
  const [s, { run }, { sendBark, pushText }, { pairCommand, cutOff }, { createRelayClient }] = await Promise.all([
    import('../src/setup.mjs'), import('../src/exec.mjs'), import('../src/bark.mjs'), import('../src/pair.mjs'), import('../src/relay-client.mjs')]);
  const exec = (file, argv) => run(file, argv, { timeoutMs: 60_000 });
  const dir = profileDir(), p = prompter();
  try {
    const r = await s.runSetup({
      home: os.homedir(), file: path.join(dir, 'config.json'), say: (l) => console.log(l), ask: p.ask,
      missing: () => s.missingTools({ find: async (name) => (await exec('/usr/bin/which', [name])).code === 0 }),
      launchboxThere: () => fs.existsSync(path.join(os.homedir(), '.launchbox', 'token')),
      isPaired: async () => (await loadPairing(dir)) !== null,
      cutOff: async () => cutOff(dir),
      push: (bark) => sendBark(bark, pushText()),
      pair: () => {
        const cfg = loadConfig();
        return pairCommand({ relay: createRelayClient({ url: cfg.relay.url, token: brokerToken(cfg) }), dir: cfg.dir, ask: p.ask, say: (l) => console.log(l), pageUrl: cfg.publicUrl });
      },
      service: () => serviceInstall(exec),
    });
    process.exitCode = r.ok ? 0 : 1;
  } finally { p.close(); }
}

async function update(args) {
  if (args.length) fail('update takes no arguments');
  const [{ runUpdate }, { run }, svc] = await Promise.all([import('../src/update.mjs'), import('../src/exec.mjs'), import('../src/service.mjs')]);
  const exec = (file, argv) => run(file, argv, { timeoutMs: 120_000 });
  const there = (await svc.status({ exec })).state !== 'not installed';
  const r = await runUpdate({ root: path.resolve(ROOT), exec, say: (l) => console.log(l), installed: () => there, restart: () => serviceInstall(exec) });
  process.exitCode = r.ok ? 0 : 1;
}

async function pair(args) {
  const unknown = args.find((a) => a !== '--reset');
  if (unknown) fail(`pair: unknown argument ${unknown}`);
  const reset = args.includes('--reset');
  const [{ pairCommand, cutOff }, { createRelayClient }] = await Promise.all([import('../src/pair.mjs'), import('../src/relay-client.mjs')]);
  // A reset cuts the old phone off on this Mac first: before the config is read (it may not
  // parse), and whatever it says.
  if (reset) cutOff(profileDir());
  const stop = (msg) => fail(reset ? `${msg}\nThe old phone can no longer be answered from this Mac. The relay's reset is still owed: run frontdesk pair again once that is fixed.` : msg, 1);
  let cfg;
  try { cfg = loadConfig(); } catch (e) { stop(e.message); }
  if (!cfg.publicUrl) stop(`pair: set publicUrl (the address of the phone page) in ${cfg.file}`);
  const relay = createRelayClient({ url: cfg.relay.url, token: brokerToken(cfg, stop) });
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((resolve) => { rl.once('close', () => resolve('')); rl.question(`${q} `, resolve); });
  try {
    const r = await pairCommand({ relay, dir: cfg.dir, reset, ask, say: (l) => console.log(l), pageUrl: cfg.publicUrl });
    process.exit(r.ok ? 0 : 1);
  } finally { rl.close(); }
}

async function invite(args) {
  const [{ inviteCommand, readArgs, USAGE: usage }, { createRelayClient }] = await Promise.all([import('../src/invite.mjs'), import('../src/relay-client.mjs')]);
  if (!readArgs(args)) { console.error(usage); process.exit(2); }
  const cfg = loadConfig();
  const r = await inviteCommand({ args, relay: createRelayClient({ url: cfg.relay.url, token: brokerToken(cfg) }), relayUrl: cfg.relay.url, page: publicUrl(cfg), dir: path.join(path.dirname(path.resolve(cfg.dir)), 'invites'), say: (l) => console.log(l) });
  process.exitCode = r.ok ? 0 : 1;
}

async function service(args) {
  const [action] = args;
  if (args.length !== 1 || !['install', 'uninstall', 'status'].includes(action)) fail('service: install, uninstall or status');
  const [svc, { run }] = await Promise.all([import('../src/service.mjs'), import('../src/exec.mjs')]);
  const exec = (file, argv) => run(file, argv, { timeoutMs: 30_000 });
  if (action === 'install') {
    const cfg = loadConfig();
    const home = process.env.FRONTDESK_HOME ? path.resolve(path.dirname(cfg.dir)) : undefined;
    const r = await svc.install({ exec, herdrBin: cfg.herdrBin, home, logFile: path.resolve(cfg.dir, 'broker.log') });
    return console.log(`service: installed and started (${r.label}), herdr ${r.herdr}\nlog: ${r.logFile}`);
  }
  if (action === 'uninstall') {
    const r = await svc.uninstall({ exec });
    return console.log(r.removed ? 'service: stopped and removed' : 'service: not installed');
  }
  const r = await svc.status({ exec });
  console.log(`service: ${r.state}`);
  if (r.nodeGone) console.log(`the node it names is gone (${r.node}): run frontdesk service install again`);
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === 'setup') return setup(args);
  if (cmd === 'update') return update(args);
  if (cmd === 'pair') return pair(args);
  if (cmd === 'invite') return invite(args);
  if (cmd === 'service') return service(args);
  // The service's log, cut before anything can fail: a broker that dies at start is restarted again and again.
  if (cmd === 'run') (await import('../src/service.mjs')).cutLog(path.join(profileDir(), 'broker.log'));
  const cfg = loadConfig();
  const spool = createSpool({ dir: cfg.spoolDir });
  if (cmd === 'run') return runBroker(cfg);
  if (cmd === 'status') return await status(cfg);
  if (cmd === 'notify') {
    const [cls, title] = args;
    if (!['urgent', 'normal', 'low'].includes(cls)) fail('notify: the class is urgent, normal or low');
    if (typeof title !== 'string' || !title.trim()) fail('notify: give a title');
    spool.put({ type: 'note', cls, title: title.trim().slice(0, 200) });
    return console.log('notify: left for the broker');
  }
  if (cmd === 'mute') {
    const minutes = Number(args[0]);
    if (!/^\d+$/.test(args[0] || '') || minutes < 1 || minutes > 1440) fail('mute: give whole minutes from 1 to 1440');
    spool.put({ type: 'mute', minutes });
    return console.log(`mute: ${minutes} minutes, left for the broker`);
  }
  if (cmd === 'hold' || cmd === 'resume') {
    spool.put({ type: cmd });
    return console.log(`${cmd}: left for the broker`);
  }
  console.log(USAGE);
  process.exit(cmd ? 2 : 0);
}

main().catch((e) => fail(e.message, 1));

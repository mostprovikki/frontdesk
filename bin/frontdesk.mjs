#!/usr/bin/env node
// frontdesk: reaches the owner on the phone when a coding agent on this Mac needs them.
//
//   frontdesk run                          the broker (polls herdr, LaunchBox, the relay; listens on nothing)
//   frontdesk pair                         a pairing code for the phone page
//   frontdesk status                       what the broker last saw
//   frontdesk notify <urgent|normal|low> "<title>"   raise an item
//   frontdesk mute <minutes>               no pushes for 1 to 1440 minutes
//   frontdesk hold                         no pushes, and LaunchBox paused in hold mode
//   frontdesk resume                       undo mute and hold
//
// notify, mute, hold and resume leave a file in the profile's spool for the running broker.
// The profile folder is FRONTDESK_HOME (default ~/.frontdesk) plus /personal.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.mjs';
import { createSpool } from '../src/spool.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = 'usage: frontdesk run | pair | status | notify <urgent|normal|low> "<title>" | mute <minutes> | hold | resume';
const fail = (msg, code = 2) => { console.error(`frontdesk: ${msg}`); process.exit(code); };

// The broker's relay token: the profile config, else the local relay's own config file when the
// relay runs on this Mac (the development setup).
function brokerToken(cfg) {
  if (cfg.relay.brokerToken) return cfg.relay.brokerToken;
  const local = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(cfg.relay.url);
  const file = path.join(ROOT, 'relay', 'config.json');
  if (local && fs.existsSync(file)) {
    const token = JSON.parse(fs.readFileSync(file, 'utf8')).brokerToken;
    if (token) return token;
  }
  return fail(`no relay token: set relay.brokerToken in ${cfg.file}`, 1);
}

async function publicUrl(cfg) {
  if (cfg.publicUrl) return cfg.publicUrl.replace(/\/+$/, '');
  const { lanAddresses } = await import('../relay/relay.mjs');
  const port = new URL(cfg.relay.url).port || '43000';
  const lan = lanAddresses()[0];
  return lan ? `http://${lan}:${port}` : cfg.relay.url.replace(/\/+$/, '');
}

async function runBroker(cfg) {
  const [{ loadPolicy }, { createHerdr }, { createHerdrWatcher }, { createLaunchBox }, { createLaunchBoxWatcher },
    { createItems }, { createAudit }, { createActions }, { createRelayClient }, { createBroker }, { sendBark }, { idleSeconds }] = await Promise.all([
    import('../src/policy.mjs'), import('../src/herdr.mjs'), import('../src/watch-herdr.mjs'), import('../src/launchbox.mjs'),
    import('../src/watch-launchbox.mjs'), import('../src/items.mjs'), import('../src/audit.mjs'), import('../src/actions.mjs'),
    import('../src/relay-client.mjs'), import('../src/broker.mjs'), import('../src/bark.mjs'), import('../src/presence.mjs'),
  ]);
  const log = (msg) => console.log(`${new Date().toLocaleTimeString()}  ${msg}`);
  // One broker per profile: two would push twice and overwrite each other's items.
  const { acquireLock } = await import('../src/lock.mjs');
  const lock = acquireLock(path.join(cfg.dir, 'broker.lock'));
  process.on('exit', () => lock.release());
  const policy = loadPolicy(cfg.policyFile, { warn: log });
  if (!cfg.folders.length) log(`no folders in ${cfg.file}: no session will be watched`);
  const herdr = createHerdr({ bin: cfg.herdrBin });
  const herdrWatcher = createHerdrWatcher({ herdr, cfg, graceSec: policy.deskGraceSec, minWorkSec: policy.minWorkSec });
  const lb = createLaunchBox({ url: cfg.launchbox.url, tokenFile: cfg.launchbox.tokenFile });
  // On the very first run every row already there is the baseline; after that, a row that has no
  // item (it appeared while the broker was down) is raised.
  const firstRun = !fs.existsSync(cfg.itemsFile);
  const items = createItems({ file: cfg.itemsFile });
  const lbWatcher = createLaunchBoxWatcher({ lb, known: firstRun ? null : (k) => items.seen(k) });
  const audit = createAudit({ file: cfg.auditFile });
  const mute = { until: 0 };
  const actions = createActions({ herdr, lb, items, cfg, mute, audit });
  const relay = createRelayClient({ url: cfg.relay.url, token: brokerToken(cfg) });
  const config = { ...cfg, publicUrl: await publicUrl(cfg) };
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
  log(`broker: profile ${cfg.profile}, ${cfg.folders.length} folder(s), relay ${cfg.relay.url}, page ${config.publicUrl}`);
  broker.start();
  const stop = () => { broker.stop(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

function status(cfg) {
  const file = path.join(cfg.dir, 'snapshot.json');
  if (!fs.existsSync(file)) fail(`no snapshot yet in ${file}: is the broker running?`, 1);
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ago = Math.round((Date.now() - s.laptopAt) / 1000);
  const mute = s.hold ? 'hold' : s.muteUntil > Date.now() ? `muted until ${new Date(s.muteUntil).toLocaleTimeString()}` : 'not muted';
  const lines = [`snapshot ${ago} s old · herdr ${s.herdr} · launchbox ${s.launchbox} · ${mute}`];
  lines.push(`sessions: ${(s.agents || []).map((a) => `${a.name || a.folder} ${a.status}`).join(', ') || 'none'}`);
  if (s.projects?.length) lines.push(`projects: ${s.projects.map((p) => `${p.name} ${p.state} (${p.running} running, ${p.ready} ready)`).join(', ')}`);
  if (s.pushFailingSince) lines.push(`pushes failing since ${new Date(s.pushFailingSince).toLocaleTimeString()}: ${s.pushError || 'unknown error'}`);
  lines.push(`needs you: ${(s.items || []).length}`);
  for (const i of s.items || []) lines.push(`  ${i.id}  ${i.kind.padEnd(6)} ${i.title}`);
  console.log(lines.join('\n'));
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const cfg = loadConfig();
  const spool = createSpool({ dir: cfg.spoolDir });
  if (cmd === 'run') return runBroker(cfg);
  if (cmd === 'pair') {
    const { createRelayClient } = await import('../src/relay-client.mjs');
    const code = await createRelayClient({ url: cfg.relay.url, token: brokerToken(cfg) }).newPairingCode();
    return console.log(`pair: code ${code}, valid 10 minutes, one use. On the phone open ${await publicUrl(cfg)}/#pair=${code}`);
  }
  if (cmd === 'status') return status(cfg);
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

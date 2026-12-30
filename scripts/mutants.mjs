#!/usr/bin/env node
// Breaks each guard on purpose, one at a time, and runs the tests. Every break must turn at
// least one test red; a break that survives means a guard has no test. Each source file is put
// back byte for byte after its run, and checked.
//
//   node scripts/mutants.mjs          the guards under npm test
//   node scripts/mutants.mjs --page   the page's guards, under the page checks (WebKit, minutes each)
//
// A page break counts as caught only when the check it names fails.
//
// Exits 1 if a break survives, cannot be applied, or a file is not restored.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const MUTANTS = [
  { name: 'relay: a reveal is accepted before the phone key is there', file: 'relay/relay.mjs',
    find: "if (!pairing || !pairing.phonePub) return send(res, 409, { error: 'the phone key is not there yet' });",
    to: "if (!pairing) return send(res, 409, { error: 'the phone key is not there yet' });" },
  { name: 'actions: the dialog hash is not compared', file: 'src/actions.mjs',
    find: 'if (!read || read.hash !== item.hash)', to: 'if (!read)' },
  { name: 'actions: the session status is not checked', file: 'src/actions.mjs',
    find: "if (agent.status !== 'blocked')", to: 'if (false)' },
  { name: 'actions: the profile is not checked on a reply', file: 'src/actions.mjs',
    find: "if (!agent) return res(false, 404, 'no such session');\n    if (!inProfile(cfg, agent.cwd))",
    to: "if (!agent) return res(false, 404, 'no such session');\n    if (false)" },
  { name: 'actions: the change counter is not compared', file: 'src/actions.mjs',
    find: 'if (agent.seq !== item.seq)', to: 'if (false)' },
  { name: 'items: the code is not checked', file: 'src/items.mjs',
    find: 'if (!sameCode(code, item.code))', to: 'if (false)' },
  { name: 'items: a closed item is accepted again', file: 'src/items.mjs',
    find: "if (item.state !== 'open') return { ok: false, status: 409", to: "if (false) return { ok: false, status: 409" },
  { name: 'watch-herdr: an agent outside the profile is kept', file: 'src/watch-herdr.mjs',
    find: 'a && a.id && inProfile(cfg, a.cwd)', to: 'a && a.id' },
  { name: 'watch-launchbox: a hand-back inside a waiting row is not read (w47)', file: 'src/watch-launchbox.mjs',
    find: 'for (const w of inbox?.waiting || []) {\n    const h = w?.handedBack;', to: 'for (const w of []) {\n    const h = w?.handedBack;' },
  { name: 'watch-launchbox: an unknown cap reads as uncapped', file: 'src/watch-launchbox.mjs',
    find: "capped: typeof r.capped === 'boolean' ? r.capped : null", to: 'capped: !!r.capped' },
  { name: 'policy: an uncapped hand-back is pushed (D13)', file: 'src/policy.mjs',
    find: "item.source?.capped === false) return 'page';", to: "item.source?.capped === false) return 'push';" },
  { name: 'policy: a capped hand-back is kept off the push (D13)', file: 'src/policy.mjs',
    find: "item.source?.capped === false) return 'page';", to: "item.source?.capped !== null) return 'page';" },
  { name: 'actions: a not-now refusal closes the card', file: 'src/actions.mjs',
    find: 'if (RETRY_STALE.includes(e.code)) {', to: 'if (RETRY_STALE.includes(e.code) || RETRY_NOT_NOW.includes(e.code)) {' },
  { name: 'actions: a moved-on refusal keeps the card', file: 'src/actions.mjs',
    find: 'if (RETRY_STALE.includes(e.code)) {', to: 'if (false) {' },
  { name: 'actions: the profile is not checked on a project action', file: 'src/actions.mjs',
    find: 'if (!p || !inProfile(cfg, p.path))', to: 'if (!p)' },
  { name: 'actions: the hold time is not compared on a lift', file: 'src/actions.mjs',
    find: 'if (p.heldAt !== heldAt)', to: 'if (false)' },
  { name: 'actions: the phone switch is not checked before a lift', file: 'src/actions.mjs',
    find: "if (action === 'project.unhold' && p.phoneMayUnhold !== true)", to: 'if (false)' },
  { name: 'actions: a Hold that names a hold time is accepted', file: 'src/actions.mjs',
    find: "if (action === 'project.hold' && heldAt !== null)", to: 'if (false)' },
  { name: 'launchbox: a lift sends atMac', file: 'src/launchbox.mjs',
    find: "req('DELETE', `/api/v2/projects/${seg(projectId)}/hold`)", to: "req('DELETE', `/api/v2/projects/${seg(projectId)}/hold`, { atMac: true })" },
  { name: 'seal: the direction is left out of the bound data', file: 'relay/web/seal.js',
    find: 'const bound = (dir, pid, n) => enc.encode(JSON.stringify([VERSION, dir, pid, n]));', to: 'const bound = (dir, pid, n) => enc.encode(JSON.stringify([VERSION, pid, n]));' },
  { name: 'seal: the counter is not checked', file: 'relay/web/seal.js',
    find: "if (allowEqual ? n < last : n <= last) return { ok: false, reason: 'counter' };", to: "if (false) return { ok: false, reason: 'counter' };" },
  { name: 'seal: every message is treated as a snapshot', file: 'relay/web/seal.js',
    find: "if (allowEqual ? n < last : n <= last) return { ok: false, reason: 'counter' };", to: "if (n < last) return { ok: false, reason: 'counter' };" },
  { name: 'seal: the pairing name is not compared', file: 'relay/web/seal.js',
    find: "if (envelope.pid !== pid) return { ok: false, reason: 'pairing' };", to: "if (false) return { ok: false, reason: 'pairing' };" },
  { name: 'seal: the commitment leaves out the 32 bytes', file: 'relay/web/seal.js',
    find: 'return toB64(await sha256(concat(fromB64(publicText), fromB64(nonceText))));', to: 'return toB64(await sha256(concat(fromB64(publicText))));' },
  { name: 'seal: a missing last counter is accepted', file: 'relay/web/seal.js',
    find: "if (!Number.isSafeInteger(last) || last < 0) throw new TypeError('last must be a whole number');", to: '' },
  { name: 'broker: an answer that did not open is performed anyway', file: 'src/broker.mjs',
    find: "if (!o.ok) { log(`answer refused: ${o.reason}`); continue; }\n      const a = o.value && typeof o.value === 'object' && !Array.isArray(o.value) ? o.value : {};",
    to: 'const a = o.ok ? o.value : ev;' },
  { name: "broker: the phone's own time is ignored", file: 'src/broker.mjs',
    find: ' || now() - sentAt > ANSWER_MAX_AGE_MS', to: '' },
  { name: 'relay: a snapshot is stored without the envelope check', file: 'relay/relay.mjs',
    find: "if (!isEnvelope(body.sealed)) return send(res, 400, { error: 'the snapshot must be a sealed envelope' });", to: '' },
  { name: 'broker: the last answer counter is not kept', file: 'src/broker.mjs',
    find: 'answerN[pairing.pid] = o.n; saveState();', to: 'saveState();' },
  { name: "pair: the laptop's key is revealed before the phone's key is held", file: 'src/pair.mjs',
    find: '  // 2. Wait for the phone\'s key.\n', to: '  await relay.reveal(laptopPublic, nonce).catch(() => {});\n' },
  { name: 'pair: the pairing is saved without asking', file: 'src/pair.mjs',
    find: "if (answer !== 'y' && answer !== 'Y') {", to: 'if (false) {' },
  { name: 'pair: a reset keeps pairing.json', file: 'src/pair.mjs',
    find: '  deletePairing(dir);\n  fs.writeFileSync(owedFile(dir)', to: '  fs.writeFileSync(owedFile(dir)' },
  { name: 'cli: a reset waits for the config to be right', file: 'bin/frontdesk.mjs',
    find: '  if (reset) cutOff(profileDir());\n', to: '' },
  { name: 'relay: every origin is answered as allowed', file: 'relay/relay.mjs',
    find: "if (!allowOrigin || origin !== allowOrigin) return send(res, 403, { error: 'this origin is not allowed' });", to: 'allowOrigin = origin;' },
  { name: 'relay: a request is never counted', file: 'relay/relay.mjs',
    find: 'w.count += 1;', to: '' },
  { name: 'relay: the queue cap is never checked', file: 'relay/relay.mjs',
    find: 'if (events.length >= queueMax)', to: 'if (false)' },
  { name: 'relay: a config without tokens gets none', file: 'relay/relay.mjs',
    find: '  if (missing.length) {', to: '  if (false) {' },
  { name: 'broker: a phone clock far ahead is accepted', file: 'src/broker.mjs',
    find: 'else if (sentAt - now() > CLOCK_AHEAD_MS)', to: 'else if (false)' },
  { name: 'relay: an answer is queued without the envelope check', file: 'relay/relay.mjs',
    find: "if (!isEnvelope(body.sealed)) return send(res, 400, { error: 'the answer must be a sealed envelope' });", to: '' },
  { name: 'relay: a cancel nobody joined makes a new phone token', file: 'relay/relay.mjs',
    find: 'if (joined) newPhoneToken();', to: 'newPhoneToken();' },
  { name: 'broker: a push with no page address carries a link', file: 'src/broker.mjs',
    find: "(base() ? { url: `${base()}${rest}` } : {})", to: "({ url: `${base()}${rest}` })" },
  { name: 'relay: a guest can add and remove people', file: 'relay/relay.mjs',
    find: "if (who !== HOST) return send(res, 403,", to: "if (false) return send(res, 403," },
  { name: 'relay: a new guest gets the file of an earlier one', file: 'relay/relay.mjs',
    find: 'if (!boxes.has(name)) removeFiles(name);', to: '' },
  { name: 'relay: a removed box still writes its file', file: 'relay/relay.mjs',
    find: 'if (!dataFile || gone) return;', to: 'if (!dataFile) return;' },
  { name: 'relay: the old invite still works after a new one', file: 'relay/relay.mjs',
    find: 'setBroker(hash) { brokerHash = hash; this.wake(); }', to: 'setBroker() { this.wake(); }' },
  { name: 'relay: two pairings can have the same two digits', file: 'relay/relay.mjs',
    find: '.filter((x) => !used.has(x));', to: '.slice(0, 1);' },
  { name: 'relay: a good token counts for its address', file: 'relay/relay.mjs',
    find: 'who === null ? overLimit(', to: 'true ? overLimit(' },
  { name: 'relay: the remembered addresses have no cap', file: 'relay/relay.mjs',
    find: 'if (addressWindows.size > addressMax)', to: 'if (false)' },
  { name: 'relay: an address that keeps coming is forgotten first', file: 'relay/relay.mjs',
    find: 'windows.delete(key); windows.set(key, w);', to: 'windows.set(key, w);' },
  { name: 'relay: boxes share the cap of the addresses', file: 'relay/relay.mjs',
    find: 'overLimit(boxWindows,', to: 'overLimit(addressWindows,' },
  { name: "relay: a guest's token is kept as it is", file: 'relay/relay.mjs',
    find: "[name]: { brokerHash: hash.toString('hex'),", to: "[name]: { token, brokerHash: hash.toString('hex')," },
  { name: 'relay: a person is out only once the disk agrees', file: 'relay/relay.mjs',
    find: 'boxes.delete(name); box?.end();\n      removeFiles(name);\n      const { [name]: _gone, ...rest } = people;\n      savePeople(rest);',
    to: 'removeFiles(name);\n      const { [name]: _gone, ...rest } = people;\n      savePeople(rest);\n      boxes.delete(name); box?.end();' },
  { name: 'actions: Stop works on a project that is not held', file: 'src/actions.mjs',
    find: "if (!p.heldAt) return res(false, 409, 'the project is not on hold', at);", to: "if (!p.heldAt && action !== 'project.stop') return res(false, 409, 'the project is not on hold', at);" },
  { name: 'actions: Stop reaches a run of another project', file: 'src/actions.mjs',
    find: 'r.id === runId && r.projectId === projectId', to: 'r.id === runId' },
  { name: 'actions: Stop ignores the hold time the page showed', file: 'src/actions.mjs',
    find: 'if (p.heldAt !== heldAt) return', to: "if (action !== 'project.stop' && p.heldAt !== heldAt) return" },
  { name: 'launchbox: a run that is no bead can be stopped', file: 'src/launchbox.mjs',
    find: '!p?._beadId || ', to: '' },
  { name: 'broker: the title of a running bead is not masked', file: 'src/broker.mjs',
    find: 'title: text(x.title), startedAt', to: 'title: x.title, startedAt' },
  { name: 'actions: Clear works with any code', file: 'src/items.mjs',
    find: 'if (!sameCode(code, item.code)) return', to: "if (action !== 'item.clear' && !sameCode(code, item.code)) return" },
  { name: 'launchbox: a stopped bead is called finished', file: 'src/watch-launchbox.mjs',
    find: 'w.branch && !w.handedBack)', to: 'w.branch)' },
  { name: 'broker: a hold found by a refused retry shows only later', file: 'src/broker.mjs',
    find: " || r.lbCode === 'project-held') await", to: ') await' },
  { name: 'setup: an invite for another relay keeps the old pairing', file: 'src/setup.mjs',
    find: '  if (moved) await cutOff();', to: '' },
];

// The page's guards. Their gate is the page checks, and "check" names the one that must fail.
const PAGE_MUTANTS = [
  { name: 'page: the key is sent with the pairing code', file: 'relay/web/app.js',
    check: 'the phone sends its key only after it has the commitment',
    find: "res = await api('POST', '/api/pair', { code }, { bearer: '' });",
    to: "res = await api('POST', '/api/pair', { code, pub: await exportPublic((await makeKeyPair()).publicKey) }, { bearer: '' });" },
  { name: 'page: the commitment is not checked', file: 'relay/web/app.js',
    check: 'a reveal that does not match the commitment stops the pairing and says so',
    find: 'if (await commitment(shown.pub, shown.nonce) !== first.commit) {', to: 'if (false) {' },
  { name: 'page: an older snapshot is accepted', file: 'relay/web/app.js',
    check: 'an older snapshot is refused with its own text, not as laptop offline',
    find: 'last: seen, allowEqual: true', to: 'last: 0, allowEqual: true' },
  { name: 'page: the Home Screen page offers no pairing', file: 'relay/web/app.js',
    check: 'the Home Screen page with no keys pairs by a typed code',
    find: 'mayPair = linked || homeScreen || !!session;', to: 'mayPair = linked || !!session;' },
  { name: 'page: any page offers pairing', file: 'relay/web/app.js',
    check: 'a page with no keys and no pairing link offers no pairing and says to open Frontdesk from the Home Screen',
    find: 'mayPair = linked || homeScreen || !!session;', to: 'mayPair = true;' },
  { name: 'page: the snapshot shows before They match', file: 'relay/web/app.js',
    check: 'the letters stay until They match is tapped and the first sealed snapshot opens',
    find: 'if (!session.rec.matched) { toLetters(); return; }', to: '' },
  { name: 'page: They differ keeps the keys', file: 'relay/web/app.js',
    check: 'They differ unpairs the phone and shows nothing of the laptop',
    find: 'const drop = async (message) => { await forget(); ', to: 'const drop = async (message) => { ' },
  { name: 'page: offline is never said', file: 'relay/web/app.js',
    check: 'offline comes from the sealed laptop time',
    find: 'if (!(Date.now() - data.laptopAt <= OFFLINE_MS)) {', to: 'if (false) {' },
  { name: 'page: an old copy is never replaced', file: 'relay/web/app.js',
    check: 'a page the phone kept from an older build replaces itself and keeps its link',
    find: 'if (!mine || !build || mine === build) return false;', to: 'return false;' },
  { name: 'page: an old copy reloads for ever', file: 'relay/web/app.js',
    check: 'an old page that cannot replace itself tries once, says so, and still works',
    find: "sessionStorage.setItem('frontdeskBuild', build);", to: '' },
  { name: 'page: answers are not sent one at a time', file: 'relay/web/app.js',
    check: 'two quick taps arrive in order',
    find: 'const post = (body, note) => (queue = queue.then(() => sendAnswer(body, note)));', to: 'const post = (body, note) => sendAnswer(body, note);' },
  { name: 'page: Stop goes at the first tap', file: 'relay/web/app.js',
    check: 'the first tap on Stop posts nothing and asks for a second',
    find: "word: 'Stop', warn: 'Stop: tap again',", to: "word: 'Stop'," },
  { name: 'page: a report that is too old is shown', file: 'relay/web/app.js',
    check: 'a report from a Frontdesk that is too old says to update it, and shows nothing of it',
    find: 'if ((data.shape ?? 1) < OLDEST) {', to: 'if (false) {' },
];

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--page')) {
  console.error('usage: node scripts/mutants.mjs [--page]');
  process.exit(2);
}
const page = args[0] === '--page';
const list = page ? PAGE_MUTANTS : MUTANTS;
const [command, commandArgs] = page ? ['node', ['scripts/ui-check.mjs']] : ['npm', ['test']];

// A suite that is red with nothing broken would call every break caught.
if (spawnSync(command, commandArgs, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } }).status !== 0) {
  console.log(`${command} ${commandArgs.join(' ')} fails with nothing broken: fix that first`);
  process.exit(1);
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
let bad = 0;

for (const m of list) {
  const file = path.join(ROOT, m.file);
  const original = fs.readFileSync(file);
  const text = original.toString('utf8');
  const count = text.split(m.find).length - 1;
  if (count !== 1) {
    console.log(`CANNOT  ${m.name} (the text to break occurs ${count} times in ${m.file})`);
    bad++;
    continue;
  }
  let red = false;
  try {
    fs.writeFileSync(file, text.replace(m.find, m.to));
    const out = spawnSync(command, commandArgs, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
    red = out.status !== 0 && (!m.check || out.stdout.includes(`FAIL ${m.check}`));
  } finally {
    fs.writeFileSync(file, original);
  }
  if (sha(fs.readFileSync(file)) !== sha(original)) {
    console.log(`BROKEN  ${m.file} was not restored`);
    process.exit(1);
  }
  console.log(`${red ? 'RED     ' : 'SURVIVED'} ${m.name}`);
  if (!red) bad++;
}

console.log(bad ? `${bad} break(s) not caught` : `all ${list.length} breaks caught, sources restored`);
process.exit(bad ? 1 : 0);

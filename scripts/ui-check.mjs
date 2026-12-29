#!/usr/bin/env node
// UI check of the phone page in WebKit at iPhone 14 size, against a relay on port 0. This script is
// also the test laptop: it pairs with the page through the relay with the laptop's own code, seals
// snapshots and opens the page's answers. Needs Playwright from ~/mydevelopment/skills.
//
//   node scripts/ui-check.mjs [screenshot folder, default shots/]
// UI_ONLY=builds runs only the checks of the built page, in a few seconds. UI_ONLY=shots stops after
// the first pictures, and UI_THEME=dark takes them on a phone in dark mode.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRelay } from '../relay/relay.mjs';
import { makeKeyPair, exportPublic, deriveKeys, seal, open, nextCounter, isEnvelope } from '../relay/web/seal.js';
import { runPairing } from '../src/pair.mjs';
import { loadPairing } from '../src/pairing.mjs';
import { createRelayClient } from '../src/relay-client.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(os.homedir(), 'mydevelopment/skills/package.json'));
const { webkit, devices } = require('playwright');
const OUT = process.argv[2] || path.join(ROOT, 'shots');
fs.mkdirSync(OUT, { recursive: true });

let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`); };

const PHONE = 'ui-check-phone-token', BROKER = 'ui-check-broker-token';
let clock = Date.now();
// The page is served from a second local address, as it is in production: the relay serves none.
// The static server answers settings.json with the relay's address and puts that address's origin
// where index.html carries __RELAY_ORIGIN__.
const pageServer = http.createServer((req, res) => {
  const name = new URL(req.url, 'http://page').pathname;
  pageLog.push(name);
  const files = { '/': 'index.html', '/index.html': 'index.html', '/app.js': 'app.js', '/look.js': 'look.js', '/seal.js': 'seal.js', '/system.css': 'system.css', '/icon.png': 'icon.png' };
  const types = { 'index.html': 'text/html; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8', 'look.js': 'text/javascript; charset=utf-8', 'seal.js': 'text/javascript; charset=utf-8', 'system.css': 'text/css; charset=utf-8', 'icon.png': 'image/png' };
  if (name === '/settings.json') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return res.end(JSON.stringify({ relay: B })); }
  if (!files[name]) { res.writeHead(404); return res.end('not found'); }
  let body = fs.readFileSync(path.join(ROOT, 'relay/web', files[name]), files[name] === 'icon.png' ? null : 'utf8');
  if (files[name] === 'index.html') body = body.replaceAll('__RELAY_ORIGIN__', new URL(B).origin);
  res.writeHead(200, { 'content-type': types[files[name]], 'cache-control': 'no-store' });
  res.end(body);
});
const pageLog = [], relayLog = [];
await new Promise((r) => pageServer.listen(0, '127.0.0.1', r));
const P = `http://127.0.0.1:${pageServer.address().port}`;
let B = '';
// The relay's clock is this script's, so a rate window may never end: the limits are loose.
const relay = createRelay({ phoneToken: PHONE, brokerToken: BROKER, now: () => clock, allowOrigin: P, rate: { pairPerMin: 100000, perMin: 100000 } });
await new Promise((r) => relay.server.listen(0, '127.0.0.1', r));
B = `http://127.0.0.1:${relay.server.address().port}`;
// What reached the relay: each request with its body, and the order of arrival and of answer.
const reached = [];
let order = 0;
relay.server.on('request', (req, res) => {
  relayLog.push(`${req.method} ${req.url}`);
  const e = { method: req.method, path: new URL(req.url, 'http://relay').pathname, body: '', got: ++order, done: 0 };
  reached.push(e);
  req.on('data', (c) => { e.body += c; });
  res.on('finish', () => { e.done = ++order; });
});

// ---- the test laptop ----------------------------------------------------------------------
const until = async (what, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { const v = await what(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); }
  return null;
};
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-ui-'));
let laptops = 0;
// One `frontdesk pair` on the laptop: its code, the letters it says, and the answer to "y/N".
async function startLaptop() {
  const dir = path.join(temp, `laptop-${++laptops}`);
  const said = [];
  let answer;
  const typed = new Promise((r) => { answer = r; });
  let stopped = false; // a laptop left waiting would take the next pairing's key
  const done = runPairing({ relay: createRelayClient({ url: B, token: BROKER }), dir, ask: () => typed, say: (l) => said.push(l), waitMs: 500, pageUrl: P, now: () => (stopped ? Infinity : Date.now()) });
  const find = (re) => until(() => said.map((l) => re.exec(l)).find(Boolean)?.[1]);
  const code = await find(/#pair=(\d+)/);
  // Ends the pairing with this answer to "y/N", also when the phone never sent its key.
  const finish = async (typedLine) => { answer(typedLine); await Promise.race([done, new Promise((r) => setTimeout(r, 4000))]); stopped = true; return done; };
  return { dir, code, finish, letters: () => find(/^Letters: (.+)$/) };
}
let laptop = null; // { pid, toPhone, toLaptop } of the pairing under check
let lastN = 0;     // the last snapshot counter
const putEnvelope = async (sealed) => {
  const res = await fetch(`${B}/b/snapshot`, { method: 'PUT', headers: { authorization: `Bearer ${BROKER}`, 'content-type': 'application/json' }, body: JSON.stringify({ sealed }) });
  if (!res.ok) throw new Error(`the relay answered ${res.status} to a snapshot`);
};
// A sealed snapshot, as the broker makes one: the laptop's time is now unless a check says otherwise.
const put = async (snap, { laptopAt = Date.now(), keys = laptop, n } = {}) => {
  const counter = n ?? (lastN = nextCounter(lastN, Date.now()));
  await putEnvelope(await seal(keys.toPhone, { dir: 'to-phone', pid: keys.pid, n: counter }, { ...snap, laptopAt }));
};
// An answer as the laptop opens it, or null.
const opened = async (envelope) => {
  const r = await open(laptop.toLaptop, { dir: 'to-laptop', pid: laptop.pid, last: 0 }, envelope);
  return r.ok ? r.value : null;
};

const code = (c) => c.repeat(32).slice(0, 32);
const BLOCK = ' Create file\n sample.txt\n╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌\n 1 sample\n╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌\n Do you want to create sample.txt?\n 1. Yes\n 2. Yes, and switch to accept edits (auto-approve file edits and common\n file commands) for this session (shift+tab)\n 3. No';
const LONG = 'Output: ' + 'a1b2c3d4e5'.repeat(150);
// Hold times as LaunchBox writes them. The page must send one back byte for byte.
const H1 = new Date(clock - 3_600_000).toISOString(), H2 = new Date(clock - 5 * 3_600_000).toISOString();
const SNAP = {
  laptopAt: clock, herdr: 'ok', launchbox: 'ok',
  agents: [
    { id: 'w1:p1', name: null, folder: 'notes-site', status: 'idle', seq: 11, sinceMs: clock - 600_000 },
    { id: 'w1:p2', name: null, folder: 'api', status: 'working', seq: 12, sinceMs: clock - 90_000 },
    { id: 'w1:p3', name: 'docs-writer', folder: 'docs', status: 'done', seq: 13, sinceMs: clock - 30_000 },
    { id: 'w1:p4', name: null, folder: 'web', status: 'blocked', seq: 14, sinceMs: clock - 45_000 },
  ],
  // One row per case: Hold (the phone cannot lift it), no button (paused), Lift hold, held and Mac-only.
  projects: [
    { id: 'p1', name: 'notes-site', state: 'active', running: 1, ready: 2, heldAt: null, phoneMayUnhold: false },
    { id: 'p2', name: 'api', state: 'paused', running: 0, ready: 0, heldAt: null, phoneMayUnhold: false },
    { id: 'p3', name: 'reports', state: 'active', running: 1, ready: 0, heldAt: H1, phoneMayUnhold: true, runs: [{ id: 'run-a', title: 'Fix the login', startedAt: H1, stopping: false }, { id: 'run-b', title: 'Rename the export', startedAt: H1, stopping: true }] },
    { id: 'p4', name: 'importer', state: 'active', running: 0, ready: 0, heldAt: H2, phoneMayUnhold: false },
    { id: 'p5', name: 'billing', state: 'error', running: 0, ready: 1, heldAt: null, phoneMayUnhold: false },
  ],
  usage: { fiveHour: 46, sevenDay: 12 },
  items: [
    { id: 'd1', kind: 'dialog', title: 'Do you want to create sample.txt?', detail: BLOCK, actions: ['dialog.allow', 'dialog.deny'], code: code('a'), cls: 'normal', created: clock - 60_000, state: 'open' },
    { id: 't1', kind: 'turn', title: 'notes-site: asks you something', detail: '1\n2\n3\n\nWhich number do you prefer?', actions: ['session.reply'], code: code('b'), cls: 'normal', created: clock - 30_000, state: 'open' },
    { id: 'b1', kind: 'bead', title: 'Handed back: Fix the login', detail: 'gates failed', actions: ['bead.retry', 'bead.skip'], code: code('c'), cls: 'normal', created: clock - 20_000, state: 'open', projectId: 'p5' },
    { id: 'r1', kind: 'run', title: 'Run failed: nightly-backup', detail: 'status: timeout', actions: ['item.clear'], code: code('d'), cls: 'normal', created: clock - 10_000, state: 'open' },
    { id: 'f1', kind: 'bead', title: 'Finished: Add the export button', detail: 'Branch bead/b-3 waits to be merged at the Mac.', actions: [], code: code('f'), cls: 'low', created: clock - 4000, state: 'open' },
    { id: 'v1', kind: 'dialog', title: 'web: waits at the desk', detail: LONG, actions: [], code: code('e'), cls: 'normal', created: clock - 5000, state: 'open' },
  ],
  recent: [
    { id: 'x1', kind: 'dialog', title: 'Do you want to delete build/?', state: 'changed', answer: null, result: null, closedAt: clock - 120_000 },
    { id: 'x2', kind: 'dialog', title: 'Do you want to run npm test?', state: 'desk', answer: null, result: null, closedAt: clock - 240_000 },
    { id: 'x3', kind: 'dialog', title: 'Do you want to create notes.md?', state: 'answered', answer: 'dialog.deny', result: 'done', closedAt: clock - 300_000 },
  ],
  waiting: [{ projectName: 'notes-site', branch: 'bead/b-3', title: 'Add the export button' }],
  muteUntil: 0, hold: false,
};

const browser = await webkit.launch();
const ctx = await browser.newContext({ ...devices['iPhone 14'], colorScheme: process.env.UI_THEME === 'dark' ? 'dark' : 'light' });
const page = await ctx.newPage();
const errors = [];
const answers = []; // the bodies the page posted, as they left it
const asked = new Set(); // every origin any page of this run sent a request to
const watch = (pg) => {
  pg.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  pg.on('pageerror', (e) => errors.push(String(e)));
  pg.on('request', (r) => { try { asked.add(new URL(r.url()).origin); } catch { /* data: and the like */ } });
};
watch(page);
page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/answer')) answers.push(JSON.parse(r.postData() || '{}')); });
// The n-th answer as the laptop opens it, without the phone's time.
const lastAnswer = async (n) => {
  for (let i = 0; i < 50 && answers.length < n; i++) await page.waitForTimeout(100);
  const value = answers[n - 1] && await opened(answers[n - 1].sealed);
  if (!value) return value;
  const { sentAt: _t, ...rest } = value;
  return rest;
};
const counterOf = (n) => answers[n - 1]?.sealed?.n;
const visible = (pg, sel) => pg.isVisible(sel);
const text = async (pg, sel) => ((await pg.textContent(sel, { timeout: 2000 }).catch(() => '')) || '').trim();
const see = (pg, sel, re, timeout = 8000) => pg.waitForFunction(([q, src]) => new RegExp(src).test(document.querySelector(q)?.textContent || ''), [sel, re.source], { timeout }).then(() => true, () => false);
// What the page keeps: the localStorage keys and the IndexedDB keys.
const kept = (pg) => pg.evaluate(() => new Promise((resolve, reject) => {
  const req = indexedDB.open('frontdesk', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('kv');
  req.onerror = () => reject(req.error);
  req.onsuccess = () => {
    const keys = req.result.transaction('kv').objectStore('kv').getAllKeys();
    keys.onsuccess = () => { req.result.close(); resolve({ local: Object.keys(localStorage), db: keys.result }); };
  };
}));
// What the page holds of the laptop: anything in the places a snapshot fills.
const laptopShows = (pg) => pg.$$eval('#items > *, #notices > *, #sessions > *, #projects > *, #waiting > *, #recent > *, #nudgeTarget option', (els) => els.length);
// A fresh phone: its own storage.
const phone = async (url, init) => {
  const c = await browser.newContext({ ...devices['iPhone 14'] });
  if (init) await c.addInitScript(init);
  const pg = await c.newPage();
  watch(pg);
  const calls = [];
  pg.on('request', (r) => { if (r.url().startsWith(B)) calls.push(r.url()); });
  await pg.goto(url);
  return { pg, calls, close: () => c.close() };
};
// Types nothing: the link filled the code in. Taps Pair and waits for the letters.
const tapPair = async (pg) => {
  await pg.click('#pairBtn', { timeout: 5000 });
  await pg.waitForSelector('#lettersView:not([hidden])', { timeout: 8000 });
};
const buttons = (sel) => page.$$eval(`${sel} button`, (bs) => bs.map((b) => b.textContent.trim()));
// The main view shows one of its four pages: taps this one's button, unless it is the current one.
// The bar is not there while a text box has the focus, so the box lets go of it first.
const goTo = async (name) => {
  await page.evaluate(() => document.activeElement?.blur());
  if ((await page.getAttribute(`#tab-${name}`, 'aria-current', { timeout: 5000 }).catch(() => null)) !== 'page') await page.click(`#tab-${name}`, { timeout: 5000 }).catch(() => {});
};
// One item is open, the others are a line each: opens this one, unless it is open.
const openCard = async (id) => {
  await goTo('needs');
  const head = `#item-${id} > button`;
  if ((await page.getAttribute(head, 'aria-expanded', { timeout: 5000 }).catch(() => null)) !== 'true') await page.click(head, { timeout: 5000 }).catch(() => {});
};
const openCards = () => page.$$eval('#items > .card', (cs) => cs.filter((c) => c.querySelector('.card__body').checkVisibility()).map((c) => c.id));

// Every page at the sizes of README's phones and tablets, upright and on their side. The size of the
// other checks is put back at the end.
async function allSizes() {
  const was = page.viewportSize(), wrong = [];
  for (const [width, height] of [[320, 568], [390, 780], [667, 375], [844, 390], [820, 1180], [1180, 820]]) {
    await page.setViewportSize({ width, height });
    for (const name of ['needs', 'sessions', 'projects', 'settings']) {
      await goTo(name);
      const bad = await page.evaluate((wideNow) => {
        const out = [], seen = (e) => e.checkVisibility() && e.getClientRects().length;
        if (document.documentElement.scrollWidth > document.documentElement.clientWidth) out.push('wider than the screen');
        for (const b of document.querySelectorAll('button, select')) {
          const r = b.getBoundingClientRect();
          if (!seen(b)) continue;
          if (r.height < 44) out.push(`${b.id || b.textContent.trim()} is ${Math.round(r.height)}px high`);
          if (r.left < 0 || r.right > innerWidth + 0.5) out.push(`${b.id || b.textContent.trim()} is outside`);
          if (b.scrollWidth > b.clientWidth + 1) out.push(`${b.id || b.textContent.trim()} is cut`);
        }
        const bar = document.querySelector('.tabbar').getBoundingClientRect(), main = document.querySelector('.page:not([hidden])').getBoundingClientRect();
        if (wideNow ? bar.left !== 0 || bar.right > main.left : bar.bottom !== innerHeight) out.push('the bar is in the wrong place');
        return out;
      }, width >= 640);
      wrong.push(...bad.map((b) => `${width}x${height} ${name}: ${b}`));
      await page.screenshot({ path: path.join(OUT, `size-${width}x${height}-${name}.png`) });
    }
  }
  check('at six sizes every page fits and every button can be tapped', wrong.length === 0, wrong.join(' | ').slice(0, 600));
  // On its side: the open item beside the list, with its two answers.
  await page.setViewportSize({ width: 844, height: 390 });
  await openCard('d1');
  const beside = await page.evaluate(() => {
    const at = (q) => document.querySelector(q).getBoundingClientRect();
    const list = at('#item-t1 .ask'), body = at('#item-d1 .card__body'), buttons = [...document.querySelectorAll('#item-d1 .card__body button')];
    return { apart: body.left >= list.right - 1, top: Math.abs(body.top - at('#item-d1 .ask').top) < 2, buttons: buttons.filter((b) => b.checkVisibility()).length };
  });
  check('on its side the phone shows the open item beside the list, with Allow and Deny', beside.apart && beside.top && beside.buttons === 2, JSON.stringify(beside));
  await page.click('#item-d1 > button');
  check('on a wide screen a tap on the open item leaves it open', (await openCards()).join() === 'item-d1');
  // A long list: the open item stays in view next to the line that was tapped.
  await put({ ...SNAP, items: [...Array(12)].map((_, n) => ({ ...SNAP.items[2], id: `m${n}`, title: `Handed back: bead ${n}` })) });
  await page.waitForSelector('#item-m11', { timeout: 8000 }).catch(() => {});
  await page.click('#item-m11 > button', { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(200);
  const far = await page.evaluate(() => { const r = document.querySelector('#item-m11 .card__body')?.getBoundingClientRect(); return r ? { top: Math.round(r.top), bottom: Math.round(r.bottom), high: innerHeight } : {}; });
  check('in a long list the open item is in view beside the line that was tapped', far.top >= 0 && far.bottom <= far.high, JSON.stringify(far));
  await page.screenshot({ path: path.join(OUT, 'size-long.png') });
  // Turned back: the same page, the same item, the same typed reply.
  await put(SNAP);
  await page.waitForSelector('#item-t1', { timeout: 8000 }).catch(() => {});
  await openCard('t1');
  await page.fill('#item-t1 textarea', 'half a rep');
  await page.setViewportSize({ width: 390, height: 780 });
  await page.waitForTimeout(200);
  check('turning the phone keeps the page, the open item and a typed reply',
    await visible(page, '#page-needs') && (await openCards()).join() === 'item-t1' && (await page.inputValue('#item-t1 textarea')) === 'half a rep', (await openCards()).join());
  await page.fill('#item-t1 textarea', '');
  await page.click('#item-t1 > button');
  check('upright, a tap on the open item closes it', (await openCards()).length === 0, (await openCards()).join());
  await page.setViewportSize(was);
  await openCard('d1');
}

// Settings: the page is as light or as dark as the phone, or stays as the owner chose. The phone's own
// mode is put back at the end.
async function appearance() {
  const phoneIs = (colorScheme) => page.emulateMedia({ colorScheme });
  const now = () => page.evaluate(() => {
    const root = document.documentElement;
    return [root.dataset.theme, getComputedStyle(root).colorScheme, [...document.querySelectorAll('#looks button')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.id).join('+'),
      document.querySelector('meta[name="theme-color"]').content === getComputedStyle(root).getPropertyValue('--page').trim() ? 'bar' : 'other bar', localStorage.getItem('frontdeskAppearance')].join(' ');
  });
  const both = async () => { const out = []; for (const mode of ['light', 'dark']) { await phoneIs(mode); await page.waitForTimeout(100); out.push(await now()); } return out.join(' | '); };
  await goTo('settings');
  const first = await both(), asPhone = 'light light lookPhone bar  | dark dark lookPhone bar ';
  check('with nothing chosen the page follows the phone, also while it is open', first === asPhone, first);
  for (const [id, mode] of [['lookLight', 'light'], ['lookDark', 'dark']]) {
    await page.click(`#${id}`, { timeout: 5000 }).catch(() => {});
    const held = await both(), want = `${mode} ${mode} ${id} bar ${mode}`;
    check(`${mode} stays ${mode} whatever the phone does`, held === `${want} | ${want}`, held);
    await phoneIs(mode === 'light' ? 'dark' : 'light');
    await page.reload();
    await page.waitForSelector('#mainView:not([hidden])', { timeout: 8000 }).catch(() => {});
    check(`${mode} is still chosen after the page is opened again`, (await now()) === want, await now());
    await goTo('settings');
    await page.screenshot({ path: path.join(OUT, `appearance-${mode}.png`) });
  }
  await page.click('#lookPhone', { timeout: 5000 }).catch(() => {});
  const back = await both();
  check('Match iPhone follows the phone again', back === asPhone, back);
  await phoneIs(process.env.UI_THEME === 'dark' ? 'dark' : 'light');
  await openCard('d1');
}

// The built page, as page.sh writes it, on a host that lets the phone keep every file for a year.
async function builds() {
  const make = (name, change) => {
    const web = path.join(temp, name + '-web'), out = path.join(temp, name);
    fs.cpSync(path.join(ROOT, 'relay/web'), web, { recursive: true });
    if (change) fs.appendFileSync(path.join(web, 'app.js'), change);
    execFileSync('bash', [path.join(ROOT, 'deploy/page.sh'), B, out], { env: { ...process.env, FRONTDESK_WEB_DIR: web } });
    return { out, id: JSON.parse(fs.readFileSync(path.join(out, 'settings.json'), 'utf8')).build };
  };
  const one = make('build-one'), two = make('build-two', '\n// a fix\n');
  let now = one, page = null; // page: a folder whose index.html is served whatever "now" is
  const log = [];
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json' };
  const host = http.createServer((req, res) => {
    log.push(req.url);
    const name = new URL(req.url, 'http://h').pathname.slice(1) || 'index.html';
    const file = path.join(name === 'index.html' && page ? page.out : now.out, name);
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': types[path.extname(file)], 'cache-control': 'public, max-age=31536000' });
    res.end(fs.readFileSync(file));
  });
  await new Promise((r) => host.listen(0, '127.0.0.1', r));
  const H = `http://127.0.0.1:${host.address().port}/`;
  const running = (pg) => pg.$eval('meta[name="build"]', (m) => m.content).catch(() => '');
  const pages = () => log.filter((u) => u === '/').length;
  const c = await browser.newContext({ ...devices['iPhone 14'] });
  const pg = await c.newPage(); watch(pg);
  await pg.goto(H); await pg.waitForSelector('#pairView:not([hidden])', { timeout: 8000 }).catch(() => {});
  const before = await running(pg), loads = pages();
  check('a page that is up to date loads once', before === one.id && loads === 1, `build=${before} loads=${loads}`);
  // A new build is uploaded, and the phone still has the old files.
  now = two;
  await pg.goto('about:blank'); await pg.goto(H + '#item=test');
  const moved = await until(async () => (await running(pg)) === two.id && await visible(pg, '#pairView'), 6000);
  check('a page the phone kept from an older build replaces itself and keeps its link', !!moved && log.includes(`/app.js?v=${two.id}`) && log.includes(`/seal.js?v=${two.id}`) && pg.url() === H + '#item=test',
    `build=${await running(pg)} want=${two.id} url=${pg.url()}`);
  await c.close();
  // The host still hands out the old page: it is tried once, then the page works on and says so.
  page = one; log.length = 0;
  const d = await browser.newContext({ ...devices['iPhone 14'] });
  const old = await d.newPage(); watch(old);
  await old.goto(H); await old.waitForSelector('#oldPage:not([hidden])', { timeout: 6000 }).catch(() => {});
  await old.waitForTimeout(1000);
  check('an old page that cannot replace itself tries once, says so, and still works',
    pages() >= 2 && pages() <= 3 && await visible(old, '#oldPage') && await visible(old, '#pairView'), `loads=${pages()} said=${await text(old, '#oldPage')}`);
  await d.close(); host.close(); host.closeAllConnections?.();
  asked.delete(new URL(H).origin); // this host is the page's own, for these checks only
}

try {
  await builds();
  if (process.env.UI_ONLY === 'builds') throw Object.assign(new Error('only the build checks were asked for'), { only: true });
  // No pairing on this phone and no pairing link: nothing to pair with here.
  {
    const x = await phone(P);
    await x.pg.waitForSelector('#pairView:not([hidden])', { timeout: 8000 }).catch(() => {});
    await x.pg.waitForTimeout(300);
    const said = await text(x.pg, '#pairElsewhere');
    check('a page with no keys and no pairing link offers no pairing and says to open Frontdesk from the Home Screen',
      /Open Frontdesk from the Home Screen/.test(said) && await visible(x.pg, '#pairElsewhere') && !(await visible(x.pg, '#pairCode')) && !(await visible(x.pg, '#pairBtn')) && x.calls.length === 0,
      `said=${said.slice(0, 100)} calls=${x.calls.length}`);
    const looks = await x.pg.evaluate(() => `${document.querySelector('#pairView h2').textContent} | ${document.querySelector('#connText').textContent}`);
    check('a page that offers no pairing does not read as a broken pairing', /card is waiting there/.test(said) && !/not paired|pair this phone/i.test(`${said} ${looks}`), `${looks} | ${said}`);
    await x.close();
  }

  // The Home Screen page has no keys and no link at first, and it is where the owner pairs.
  {
    const lap = await startLaptop();
    const x = await phone(P, () => Object.defineProperty(navigator, 'standalone', { get: () => true }));
    await x.pg.waitForSelector('#pairForm:not([hidden])', { timeout: 8000 }).catch(() => {});
    const offered = await visible(x.pg, '#pairCode') && await visible(x.pg, '#pairBtn') && !(await visible(x.pg, '#pairElsewhere'));
    await x.pg.fill('#pairCode', `${lap.code.slice(0, 4)} ${lap.code.slice(4)}`, { timeout: 3000 }).catch(() => {});
    await x.pg.click('#pairBtn', { timeout: 3000 }).catch(() => {});
    await x.pg.waitForSelector('#lettersView:not([hidden])', { timeout: 8000 }).catch(() => {});
    const mine = await text(x.pg, '#letters'), theirs = offered ? await lap.letters() : null;
    check('the Home Screen page with no keys pairs by a typed code', offered && !!mine && mine === theirs, `offered=${offered} phone=${mine} laptop=${theirs}`);
    await x.pg.click('#theyDiffer', { timeout: 3000 }).catch(() => {});
    await x.pg.waitForSelector('#pairView:not([hidden])', { timeout: 8000 }).catch(() => {});
    await x.pg.waitForTimeout(300);
    check('after They differ the Home Screen page offers pairing again',
      await visible(x.pg, '#pairView') && await visible(x.pg, '#pairCode') && !(await visible(x.pg, '#pairElsewhere')));
    await lap.finish('n');
    await x.close();
  }

  // A browser without its crypto (a plain http address).
  {
    const x = await phone(`${P}/#pair=123456`, () => Object.defineProperty(globalThis.crypto, 'subtle', { value: undefined }));
    await see(x.pg, '#alertText', /https/);
    await x.pg.waitForTimeout(300);
    const said = await text(x.pg, '#alertText');
    check('without crypto.subtle the page says sealing needs https',
      /sealing needs https/.test(said) && !(await visible(x.pg, '#pairBtn')) && x.calls.length === 0, `said=${said.slice(0, 100)} calls=${x.calls.length}`);
    await x.close();
  }

  // A relay that changes what the laptop revealed.
  {
    const lap = await startLaptop();
    const x = await phone(`${P}/#pair=${lap.code}`);
    await x.pg.route('**/api/pair/reveal*', async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      if (body.nonce) body.nonce = (body.nonce[0] === 'A' ? 'B' : 'A') + body.nonce.slice(1);
      await route.fulfill({ response: res, json: body });
    });
    await x.pg.click('#pairBtn', { timeout: 5000 });
    await see(x.pg, '#pairNote', /changed on the way/);
    const said = await text(x.pg, '#pairNote');
    const k = await kept(x.pg);
    check('a reveal that does not match the commitment stops the pairing and says so',
      /changed on the way/.test(said) && !(await visible(x.pg, '#lettersView')) && k.local.length === 0 && k.db.length === 0,
      `said=${said.slice(0, 100)} kept=${JSON.stringify(k)}`);
    await lap.finish('n');
    await x.close();
  }

  // The owner sees other letters on the laptop. A snapshot is already there: none of it shows.
  let stayedUntapped = false;
  {
    const lap = await startLaptop();
    const x = await phone(`${P}/#pair=${lap.code}`);
    await tapPair(x.pg);
    await lap.finish('y');
    await put(SNAP, { keys: await loadPairing(lap.dir) });
    await x.pg.waitForTimeout(5500); // longer than one read of the state
    stayedUntapped = await visible(x.pg, '#lettersView') && !(await visible(x.pg, '#mainView')) && await laptopShows(x.pg) === 0;
    await x.pg.click('#theyDiffer', { timeout: 5000 }).catch(() => {});
    await x.pg.waitForSelector('#pairView:not([hidden])', { timeout: 8000 }).catch(() => {});
    await x.pg.waitForTimeout(500);
    const k = await kept(x.pg);
    check('They differ unpairs the phone and shows nothing of the laptop',
      await visible(x.pg, '#pairView') && !(await visible(x.pg, '#mainView')) && !(await visible(x.pg, '#lettersView')) && await laptopShows(x.pg) === 0 && k.local.length === 0 && k.db.length === 0,
      `kept=${JSON.stringify(k)}`);
    await x.close();
  }

  // Pairing. The relay still holds the snapshot of the pairing above, which this phone cannot open.
  const lap = await startLaptop();
  const fromHere = reached.length;
  await page.goto(`${P}/#pair=${lap.code}`);
  await page.waitForSelector('#pairView:not([hidden])');
  check('pair view shows, code pre-filled', (await page.inputValue('#pairCode')) === lap.code);
  await page.screenshot({ path: path.join(OUT, '01-pair.png') });
  await tapPair(page);
  const mine = await text(page, '#letters'), theirs = await lap.letters();
  check('pairing shows six letters and they match the laptop\'s', /^[A-HJ-NP-Z]{3} [A-HJ-NP-Z]{3}$/.test(mine) && mine === theirs, `phone=${mine} laptop=${theirs}`);
  await page.screenshot({ path: path.join(OUT, '01b-letters.png') });

  const pairAsk = reached.slice(fromHere).find((e) => e.method === 'POST' && e.path === '/api/pair');
  const keySent = reached.slice(fromHere).find((e) => e.method === 'POST' && e.path === '/api/pair/key');
  check('the phone sends its key only after it has the commitment',
    !!pairAsk && !!keySent && Object.keys(JSON.parse(pairAsk.body)).join() === 'code' && pairAsk.done > 0 && keySent.got > pairAsk.done,
    `pair body fields=${pairAsk && Object.keys(JSON.parse(pairAsk.body)).join()} key after the answer=${!!(pairAsk && keySent && keySent.got > pairAsk.done)}`);

  await lap.finish('y');
  laptop = await loadPairing(lap.dir);
  await page.click('#theyMatch');
  await page.waitForTimeout(5500);
  const stayedTapped = await visible(page, '#lettersView') && !(await visible(page, '#mainView')) && await laptopShows(page) === 0;
  await put(SNAP);
  await page.waitForSelector('#mainView:not([hidden])', { timeout: 9000 }).catch(() => {});
  check('the letters stay until They match is tapped and the first sealed snapshot opens',
    stayedUntapped && stayedTapped && await visible(page, '#mainView') && !(await visible(page, '#lettersView')), `untapped=${stayedUntapped} tapped=${stayedTapped}`);
  await page.waitForSelector('#item-d1', { timeout: 9000 }).catch(() => {});
  await page.screenshot({ path: path.join(OUT, '02-main.png'), fullPage: true });
  await page.screenshot({ path: path.join(OUT, '02-first.png') });
  await allSizes();
  await appearance();
  if (process.env.UI_ONLY === 'shots') throw Object.assign(new Error('only the first pictures were asked for'), { only: true });
  check('a sealed snapshot opens, and every earlier check passes on it', !!(await page.$('#item-d1')) && !(await visible(page, '#alert')), await text(page, '#alertText'));
  const held0 = await kept(page);
  const exportable = await page.evaluate(() => new Promise((resolve) => {
    const req = indexedDB.open('frontdesk', 1);
    req.onsuccess = () => { const g = req.result.transaction('kv').objectStore('kv').get('pairing'); g.onsuccess = () => { req.result.close(); resolve(g.result.privateKey.extractable); }; };
  }));
  check('the phone keeps a private key that cannot be exported, and only the token in localStorage',
    exportable === false && held0.local.join() === 'frontdeskToken' && held0.db.sort().join() === 'counters,pairing', `extractable=${exportable} kept=${JSON.stringify(held0)}`);

  // The page reads the same snapshot every 5 seconds, and again after a reload.
  const reads = () => reached.filter((e) => e.method === 'GET' && e.path === '/api/state' && e.done).length;
  const seenReads = reads();
  await until(() => reads() >= seenReads + 2, 12_000);
  await page.waitForTimeout(200);
  check('the same snapshot read twice shows with no error', reads() >= seenReads + 2 && !!(await page.$('#item-d1')) && !(await visible(page, '#alert')) && /Live/.test(await text(page, '#connText')), await text(page, '#alertText'));
  await page.reload();
  await page.waitForSelector('#item-d1', { timeout: 9000 }).catch(() => {});
  check('after a reload the current snapshot shows', !!(await page.$('#item-d1')) && await visible(page, '#mainView') && !(await visible(page, '#alert')), await text(page, '#alertText'));

  // A dialog: its block in a mono block, Allow and Deny at thumb size.
  check('the dialog block shows in a mono block', /Create file[\s\S]*3\. No/.test(await page.textContent('#item-d1 .snippet').catch(() => '')));
  check('the first item is open and the others are closed', (await openCards()).join() === 'item-d1', (await openCards()).join());
  const block = await page.$eval('#item-d1 .snippet', (e) => ({ high: e.clientHeight, all: e.scrollHeight, rules: e.querySelectorAll('.snippet__rule').length })).catch(() => ({}));
  check('the dialog text shows whole, with its two drawn lines as thin lines', block.high > 0 && block.all <= block.high && block.rules === 2, JSON.stringify(block));
  await openCard('d1');
  check('a dialog offers Allow and Deny', JSON.stringify(await buttons('#item-d1 .card__body')) === JSON.stringify(['Allow', 'Deny']), JSON.stringify(await buttons('#item-d1 .card__body')));
  const heights = await page.$$eval('#item-d1 .card__body button',(bs) => bs.map((b) => b.getBoundingClientRect().height));
  check('Allow and Deny are at least 44px tall', heights.length === 2 && heights.every((x) => x >= 44), heights.join(','));
  check('one primary button per card', (await page.$$eval('#items .card', (cs) => cs.every((c) => c.querySelectorAll('.btn--primary').length <= 1))));

  // Allow posts exactly the id, the action and the code.
  await page.click('#item-d1 button:has-text("Allow")');
  const allow = await lastAnswer(1);
  check('Allow posts { id, action, code } and nothing else', JSON.stringify(allow) === JSON.stringify({ id: 'd1', action: 'dialog.allow', code: code('a') }), JSON.stringify(allow));
  await page.waitForFunction(() => /Sent at/.test(document.querySelector('#item-d1')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  check('the card says it was sent, and its buttons are off', /Sent at/.test(await page.textContent('#item-d1')) && (await page.$$eval('#item-d1 .card__body button', (bs) => bs.length > 0 && bs.every((b) => b.disabled))));

  // A finished turn: its text, a reply box and Send.
  check('a turn shows its text', /Which number do you prefer\?/.test(await page.textContent('#item-t1')));
  check('a turn has a reply box', await page.$('#item-t1 textarea') !== null);
  await openCard('t1');
  check('a tap opens an item and closes the one that was open', (await openCards()).join() === 'item-t1', (await openCards()).join());
  await page.fill('#item-t1 textarea','The second, "2" $(not a command) 🚀');
  await page.click('#item-t1 button:has-text("Send")');
  const reply = await lastAnswer(2);
  check('Send posts session.reply with the text', reply && reply.action === 'session.reply' && reply.id === 't1' && reply.code === code('b') && reply.text === 'The second, "2" $(not a command) 🚀', JSON.stringify(reply));

  // The broker refused the reply (the second answer): the card says so and can be used again.
  await page.waitForFunction(() => /Sent at/.test(document.querySelector('#item-t1')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  await put({ ...SNAP, answers: [{ n: counterOf(2), ok: false, status: 409, error: 'the session is working', at: clock }] });
  await page.waitForFunction(() => /Not done/.test(document.querySelector('#item-t1')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  check('a refused answer says why, and the card can be used again',
    /Not done: the session is working/.test(await page.textContent('#item-t1')) && !(await page.$eval('#item-t1 textarea', (e) => e.disabled)));

  // Beads and runs.
  const bb = await buttons('#item-b1 .card__body');
  check('a bead offers Retry and Skip', bb.some((t) => /^Retry/.test(t)) && bb.some((t) => /^Skip/.test(t)), JSON.stringify(bb));
  check('a failed run is a notice with Clear as its one button', JSON.stringify(await buttons('#item-r1')) === '["Clear"]' && /Run failed/.test(await page.textContent('#item-r1')));
  check('a view-only item has no buttons but the one that opens it', (await page.$('#item-v1 .card__body')) !== null && (await buttons('#item-v1 .card__body')).length === 0);
  check('notices sit apart and are not counted as needing you',
    (await page.textContent('#needCount')).trim() === '4' && (await page.$('#notices #item-r1')) !== null && (await page.$('#items #item-r1')) === null);

  // Sessions and projects.
  const sessions = await page.$$eval('#sessions .row', (rs) => rs.map((r) => [...r.querySelectorAll('.state')].map((s) => s.textContent.trim())));
  check('Sessions lists each agent with one status word', sessions.length === 4 && sessions.every((s) => s.length === 1 && /^(Idle|Working|Done|Blocked)$/.test(s[0])), JSON.stringify(sessions));
  check('Projects lists each project', (await page.$$('#projects .row')).length === 5);
  check('usage shows', /46%/.test(await page.textContent('#usage')) && /12%/.test(await page.textContent('#usage')));
  check('the first look counts what needs you, what works and what runs', JSON.stringify(await page.$$eval('.over__n', (ns) => ns.map((n) => n.textContent))) === JSON.stringify(['4', '1', '2']), JSON.stringify(await page.$$eval('.over__n', (ns) => ns.map((n) => n.textContent))));
  const lead = (await page.innerText('#mainView .lead')).trim();
  check('the headline says in words how many things need you', lead === '4 things need you', lead);
  const painted = await page.$$eval('#overview .over__t', (els) => els.map((e) => getComputedStyle(e).backgroundColor));
  check('the two cards have the colour of the hour', painted.length === 2 && painted[0] === painted[1] && /^rgb\(/.test(painted[0])
    && painted[0] === await page.$eval('#overview .over__t', (e) => e.style.getPropertyValue('--b')), painted.join(' '));
  check('branches waiting to be merged are listed', /Add the export button/.test(await page.textContent('#waiting').catch(() => '')) && /Finished, to merge at the Mac 1/.test(await text(page, '#waitingSect h2')));
  check('a finished bead is a notice', (await page.$('#notices #item-f1')) !== null);

  // The bar and its four pages.
  const bar = await page.evaluate(() => {
    const r = document.querySelector('.tabbar').getBoundingClientRect();
    return { high: r.height, gap: innerHeight - r.bottom, buttons: [...document.querySelectorAll('.tabbar button')].map((b) => b.querySelector('.tabbar__t').innerText) };
  });
  check('the bar is at the bottom of the screen, 58px high, with four buttons', bar.high === 58 && bar.gap === 0 && bar.buttons.join() === 'Needs you,Sessions,Projects,Settings', JSON.stringify(bar));
  const wrongPages = [];
  for (const name of ['sessions', 'projects', 'settings', 'needs']) {
    await goTo(name);
    const seen = await page.evaluate(() => ({ pages: [...document.querySelectorAll('.page')].filter((p) => p.checkVisibility()).map((p) => p.id).join(), wide: document.documentElement.scrollWidth > document.documentElement.clientWidth, top: scrollY }));
    if (seen.pages !== `page-${name}` || seen.wide || seen.top || !(await visible(page, '.tabbar'))) wrongPages.push(`${name}: ${JSON.stringify(seen)}`);
    await page.screenshot({ path: path.join(OUT, `02-page-${name}.png`) });
  }
  check('each button shows its page alone, from the top, with the bar in view', wrongPages.length === 0, wrongPages.join(' '));
  const marks = await page.$$eval('.tabbar__mark', (ms) => ms.map((m) => (m.hidden ? '' : m.textContent || 'dot')));
  check('the bar counts what needs you and has a dot on Projects for the error', marks.join() === '4,,dot,', marks.join());

  // Nudge: only sessions that can take a reply.
  await goTo('sessions');
  const targets = await page.$$eval('#nudgeTarget option', (os) => os.map((o) => o.value).filter(Boolean));
  check('the nudge target lists only idle or done sessions', JSON.stringify(targets) === JSON.stringify(['w1:p1', 'w1:p3']), JSON.stringify(targets));
  await page.selectOption('#nudgeTarget', 'w1:p3');
  await page.fill('#nudgeText', 'Keep the old API name.');
  // On the iPhone a tap on a button leaves the keyboard's focus in the box; a script click does too.
  // The box is off the screen at first, so the note is in view only if the page brings it there.
  await page.focus('#nudgeText');
  check('the bar is not there while a text box has the focus', !(await visible(page, '.tabbar')));
  await page.evaluate(() => { scrollTo(0, 0); document.querySelector('#nudgeSend').click(); });
  const nudge = await lastAnswer(3);
  check('a nudge posts session.reply to the chosen session', JSON.stringify(nudge) === JSON.stringify({ action: 'session.reply', agentId: 'w1:p3', agentSeq: 13, text: 'Keep the old API name.' }), JSON.stringify(nudge));
  await page.waitForTimeout(700);
  const after = await page.evaluate(() => {
    const r = document.querySelector('#nudgeNote').getBoundingClientRect();
    return { focus: document.activeElement?.id || '', top: Math.round(r.top), bottom: Math.round(r.bottom), bar: Math.round(document.querySelector('header').getBoundingClientRect().bottom), high: innerHeight, note: document.querySelector('#nudgeNote').textContent };
  });
  check('a sent reply lets the keyboard go', after.focus !== 'nudgeText', JSON.stringify(after));
  check('a sent reply leaves its note in view', !!after.note && after.top >= after.bar && after.bottom <= after.high, JSON.stringify(after));

  // With nobody to write to there is one sentence and no form; a reply being typed keeps its form.
  const busy = { ...SNAP, agents: SNAP.agents.map((a) => ({ ...a, status: 'working' })) };
  await put(busy);
  await page.waitForSelector('#nudgeBusy:not([hidden])', { timeout: 8000 }).catch(() => {});
  check('with every session busy the reply form is not there and a sentence says when it is back', !(await visible(page, '#nudgeForm')) && /when it is idle or done/.test(await text(page, '#nudgeBusy')));
  await page.screenshot({ path: path.join(OUT, '02-page-busy.png') });
  await put(SNAP);
  await page.waitForSelector('#nudgeForm:not([hidden])', { timeout: 8000 }).catch(() => {});
  await page.selectOption('#nudgeTarget', 'w1:p3').catch(() => {});
  await page.fill('#nudgeText', 'half a rep').catch(() => {});
  await put(busy);
  await see(page, '#nudgeSend', /busy/);
  check('a reply being typed keeps its form and its session, and the button says why it is off',
    (await page.inputValue('#nudgeTarget')) === 'w1:p3' && (await page.inputValue('#nudgeText')) === 'half a rep' && await page.isDisabled('#nudgeSend') && /busy/.test(await text(page, '#nudgeSend')), await text(page, '#nudgeSend'));
  await page.fill('#nudgeText', '');
  await put(SNAP);
  await see(page, '#nudgeSend', /Send the reply/);

  // Mute.
  await goTo('settings');
  await page.click('#muteHour');
  const muted = await lastAnswer(4);
  check('Mute 1 hour posts policy.mute for 60 minutes', JSON.stringify(muted) === JSON.stringify({ action: 'policy.mute', minutes: 60 }), JSON.stringify(muted));
  check('Mute offers until 07:00 and resume', (await page.$('#muteMorning')) !== null && (await page.$('#muteResume')) !== null);

  // Projects: Hold and Lift hold on the rows.
  await goTo('projects');
  const rowText = async (id) => (await page.textContent(`#proj-${id}`).catch(() => '')) || '';
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  check('a row not held offers Hold; a paused project offers none', same(await buttons('#proj-p1'), ['Hold']) && (await buttons('#proj-p2')).length === 0, JSON.stringify([await buttons('#proj-p1'), await buttons('#proj-p2')]));
  check('a held row keeps its counts and says still running', /1 still running · 0 ready/.test(await rowText('p3')) && /Held since/.test(await rowText('p3')), (await rowText('p3')).slice(0, 140));
  check('a held row with the switch off has no button and says where to lift it', (await buttons('#proj-p4')).length === 0 && /lift at the Mac/i.test(await rowText('p4')), (await rowText('p4')).slice(0, 140));
  const tall = await page.$$eval('#projects button', (bs) => bs.map((b) => b.getBoundingClientRect().height));
  check('project buttons are at least 44px tall', tall.length === 4 && tall.every((x) => x >= 44), tall.join(','));
  check('a project in error says Error and still offers Hold', /Error/.test(await rowText('p5')) && same(await buttons('#proj-p5'), ['Hold']), (await rowText('p5')).slice(0, 80));

  // The Projects section alone, cut from the full page so the fixed header does not cover its first row.
  const shot = async (name) => {
    await page.evaluate(() => window.scrollTo(0, 0)); // the fixed header then sits at the top, outside the cut
    const b = await (await page.$('#projectsSect'))?.boundingBox();
    if (!b) return;
    await page.screenshot({ path: path.join(OUT, name), fullPage: true, clip: { x: 0, y: b.y - 8, width: b.x * 2 + b.width, height: b.height + 16 } });
  };
  await shot('02b-projects.png');
  let before = answers.length;
  await page.click('#proj-p1 button').catch(() => {});
  await page.waitForTimeout(400);
  await shot('02c-projects-armed.png');
  check('Hold with the switch off posts nothing at the first tap and warns', answers.length === before && same(await buttons('#proj-p1'), ['Hold: only the Mac can lift it']), JSON.stringify(await buttons('#proj-p1')));
  await page.click('#proj-p1 button').catch(() => {});
  const held = await lastAnswer(before + 1);
  check('the second tap posts project.hold with no hold time', same(held, { action: 'project.hold', projectId: 'p1', heldAt: null }), JSON.stringify(held));
  // The broker refused it (the latest answer).
  await page.waitForFunction(() => /Sent at/.test(document.querySelector('#proj-p1')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  await put({ ...SNAP, answers: [{ n: counterOf(answers.length), ok: false, status: 409, error: 'the project is already on hold', at: clock }] });
  await page.waitForFunction(() => /Not done/.test(document.querySelector('#proj-p1')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  check('a refused project action says why, and the button works again',
    /Not done: the project is already on hold/.test(await rowText('p1')) && (await page.$eval('#proj-p1 button', (e) => !e.disabled).catch(() => false)), (await rowText('p1')).slice(0, 160));

  before = answers.length;
  // Stop: only what still runs in a held project, and only at the second tap.
  check('only a held project lists its running beads; one that is stopping has no button',
    same(await buttons('#proj-p3'), ['Lift hold', 'Stop']) && /Fix the login/.test(await rowText('p3')) && /Rename the export\s*Stopping/.test(await rowText('p3')) && !(await page.$('#proj-p1 .stoprow')), JSON.stringify([await buttons('#proj-p3'), await rowText('p3')]));
  await page.click('#proj-p3 .stoprow button').catch(() => {});
  await page.waitForTimeout(300);
  check('the first tap on Stop posts nothing and asks for a second', answers.length === before && same(await buttons('#proj-p3'), ['Lift hold', 'Stop: tap again']), JSON.stringify(await buttons('#proj-p3')));
  await shot('02e-projects-stop.png');
  await page.click('#proj-p3 .stoprow button').catch(() => {});
  const stopped = await lastAnswer(before + 1);
  check('the second tap posts project.stop with the run and the hold time as given', same(stopped, { action: 'project.stop', projectId: 'p3', runId: 'run-a', heldAt: H1 }), JSON.stringify(stopped));
  await page.waitForFunction(() => /Sent at/.test(document.querySelector('#proj-p3')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  await put({ ...SNAP, answers: [{ n: counterOf(answers.length), ok: false, status: 409, error: 'the bead is no longer running', at: clock }] });
  await page.waitForFunction(() => /Not done/.test(document.querySelector('#proj-p3')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  check('a refused Stop says why and frees the buttons', /no longer running/.test(await rowText('p3')) && await page.$$eval('#proj-p3 button', (bs) => bs.length === 2 && bs.every((b) => !b.disabled)));
  before = answers.length;
  await page.click('#proj-p3 button').catch(() => {});
  const lifted = await lastAnswer(before + 1);
  check('Lift hold posts project.unhold with the hold time as given', same(lifted, { action: 'project.unhold', projectId: 'p3', heldAt: H1 }), JSON.stringify(lifted));

  // Where the phone may lift a hold, a Hold is not one-way, so one tap sends it.
  await put({ ...SNAP, projects: SNAP.projects.map((p) => (p.id === 'p1' ? { ...p, phoneMayUnhold: true } : p)) });
  await page.waitForFunction(() => document.querySelector('#proj-p1 button')?.dataset.taps === '1', null, { timeout: 8000 }).catch(() => {});
  before = answers.length;
  await page.click('#proj-p1 button').catch(() => {});
  const once = await lastAnswer(before + 1);
  check('Hold with the switch on posts at one tap', same(once, { action: 'project.hold', projectId: 'p1', heldAt: null }), JSON.stringify(once));
  await shot('02d-projects-sent.png');
  await put(SNAP);

  // Clear, on a notice.
  await goTo('needs');
  before = answers.length;
  await page.click('#item-r1 button').catch(() => {});
  const clearedAnswer = await lastAnswer(before + 1);
  check('Clear posts item.clear with the code of the notice', same(clearedAnswer, { id: 'r1', action: 'item.clear', code: code('d') }), JSON.stringify(clearedAnswer));
  check('a sent Clear cannot be sent twice', await page.$eval('#item-r1 button', (b) => b.disabled).catch(() => false));
  await put({ ...SNAP, items: SNAP.items.filter((i) => i.id !== 'r1'), answers: [{ n: counterOf(answers.length), ok: true, status: 200, error: null, at: clock }] });
  await page.waitForSelector('#item-r1', { state: 'detached', timeout: 8000 }).catch(() => {});
  check('a cleared notice leaves the list', !(await page.$('#item-r1')) && !!(await page.$('#item-f1')));

  // Hold, on the card of a handed-back bead: the same as on the row of its project.
  await put(SNAP);
  await openCard('b1');
  const cardProj = async () => ((await page.textContent('#item-b1 .card__proj').catch(() => '')) || '');
  check('a handed-back card offers the Hold of its project', same(await buttons('#item-b1 .card__body'), ['Retry now', 'Skip', 'Hold']) && /Hold billing/.test(await cardProj()), JSON.stringify([await buttons('#item-b1'), await cardProj()]));
  before = answers.length;
  await page.click('#item-b1 .card__proj button').catch(() => {});
  await page.waitForTimeout(300);
  check('on a card too, a Hold only the Mac can lift takes two taps', answers.length === before && (await buttons('#item-b1')).includes('Hold: only the Mac can lift it'));
  await page.locator('#item-b1').screenshot({ path: path.join(OUT, '02f-card-hold.png') }).catch(() => {});
  await page.click('#item-b1 .card__proj button').catch(() => {});
  const cardHeld = await lastAnswer(before + 1);
  check('the second tap on the card posts project.hold for its project', same(cardHeld, { action: 'project.hold', projectId: 'p5', heldAt: null }), JSON.stringify(cardHeld));
  const inHold = (phoneMayUnhold, n = 0) => ({ ...SNAP, answers: n ? [{ n, ok: true, status: 200, error: null, at: clock }] : [], projects: SNAP.projects.map((p) => (p.id === 'p5' ? { ...p, heldAt: H2, phoneMayUnhold } : p)) });
  await put(inHold(false, counterOf(answers.length)));
  await page.waitForFunction(() => /at the Mac/.test(document.querySelector('#item-b1 .card__proj')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  check('a card of a held project the phone cannot lift says where to lift it', /billing is on hold/.test(await cardProj()) && /Lift the hold at the Mac/.test(await cardProj()) && /Done at/.test(await cardProj()) && same(await buttons('#item-b1 .card__body'), ['Retry now', 'Skip']), await cardProj());
  await put(inHold(true));
  await page.waitForSelector('#item-b1 .card__proj button', { timeout: 8000 }).catch(() => {});
  before = answers.length;
  await page.click('#item-b1 .card__proj button').catch(() => {});
  const cardLifted = await lastAnswer(before + 1);
  check('Lift hold on the card posts the hold time as given', same(cardLifted, { action: 'project.unhold', projectId: 'p5', heldAt: H2 }), JSON.stringify(cardLifted));
  await put(SNAP);
  await page.waitForFunction(() => /Hold billing/.test(document.querySelector('#item-b1 .card__proj')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});

  // A refusal names LaunchBox's time in UTC; the page shows it in the phone's own time, like the row.
  before = answers.length;
  await openCard('b1');
  await page.click('#item-b1 .card__body button').catch(() => {});
  const retried = await lastAnswer(before + 1);
  check('Retry now posts bead.retry for the card', retried && retried.action === 'bead.retry' && retried.id === 'b1', JSON.stringify(retried));
  await page.waitForFunction(() => /Sent at/.test(document.querySelector('#item-b1')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  await put({ ...SNAP, answers: [{ n: counterOf(answers.length), ok: false, status: 409, error: `not now: project is on hold since ${H1}`, at: clock }] });
  await page.waitForFunction(() => /Not done/.test(document.querySelector('#item-b1')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  const localH1 = await page.evaluate((iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), H1);
  const refusedText = (await page.textContent('#item-b1').catch(() => '')) || '';
  check('a refusal shows a time in the phone\'s own time, not in UTC', new RegExp(`not now: project is on hold since (\\d{1,2} \\w{3} )?${localH1}`).test(refusedText) && !/\d{4}-\d\d-\d\dT/.test(refusedText), refusedText.slice(-140));
  await put(SNAP);

  // A sent answer whose result never comes (the snapshot keeps the last 20 results) works again after 10 minutes.
  const jump = async () => { clock += 601_000; await put(SNAP); };
  const holdTwice = async (id) => { await goTo('projects');await page.click(`#proj-${id} button`).catch(() => {}); await page.click(`#proj-${id} button`).catch(() => {}); };
  const NORESULT = 'No result came';
  before = answers.length;
  await holdTwice('p5');
  await lastAnswer(before + 1);
  await page.waitForFunction(() => /Sent at/.test(document.querySelector('#proj-p5')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  const offBefore = await page.$eval('#proj-p5 button', (e) => e.disabled).catch(() => false);
  await jump();
  await page.waitForFunction(() => document.querySelector('#proj-p5 button') && !document.querySelector('#proj-p5 button').disabled, null, { timeout: 9000 }).catch(() => {});
  check('a sent project row with no result works again after 10 minutes',
    offBefore && (await page.$eval('#proj-p5 button', (e) => !e.disabled).catch(() => false)) && (await rowText('p5')).includes(NORESULT), (await rowText('p5')).slice(0, 160));

  before = answers.length;
  await openCard('b1');
  await page.click('#item-b1 .card__body button:has-text("Skip")').catch(() => {});
  await lastAnswer(before + 1);
  await page.waitForFunction(() => /Sent at/.test(document.querySelector('#item-b1')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  const cardOff = await page.$$eval('#item-b1 .card__body button',(bs) => bs.length > 0 && bs.every((b) => b.disabled));
  await jump();
  await page.waitForFunction(() => /No result came/.test(document.querySelector('#item-b1 .note')?.textContent || ''), null, { timeout: 9000 }).catch(() => {});
  check('a sent card with no result works again after 10 minutes',
    cardOff && (await page.$$eval('#item-b1 .card__body button',(bs) => bs.length > 0 && bs.every((b) => !b.disabled))) && /No result came/.test(await page.textContent('#item-b1 .note')), await page.textContent('#item-b1 .note'));

  before = answers.length;
  await holdTwice('p5');
  await lastAnswer(before + 1);
  await page.waitForFunction(() => /Sent at/.test(document.querySelector('#proj-p5')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  await put({ ...SNAP, answers: [{ n: counterOf(answers.length), ok: true, status: 200, at: clock }] });
  await page.waitForFunction(() => /Done at/.test(document.querySelector('#proj-p5')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  const doneShown = /Done at/.test(await rowText('p5'));
  await jump();
  await page.waitForFunction(() => !/Done at/.test(document.querySelector('#proj-p5')?.textContent || ''), null, { timeout: 9000 }).catch(() => {});
  check('a Done at line on a project row goes after 10 minutes', doneShown && !/Done at/.test(await rowText('p5')), (await rowText('p5')).slice(0, 160));

  // Closed items show as text, without buttons.
  await goTo('needs');
  const recent = await page.textContent('#recent');
  check('changed and desk items show as text', /changed/i.test(recent) && /at the desk/i.test(recent), recent.slice(0, 200));
  check('closed items have no buttons', (await page.$$('#recent button')).length === 0);

  // No sideways scroll with a 1500-character detail.
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  check('a long detail does not make the page scroll sideways', !wide);
  await page.screenshot({ path: path.join(OUT, '03-after-answers.png'), fullPage: true });

  // Muted and held show.
  await put({ ...SNAP, muteUntil: clock + 3600_000 });
  await page.waitForFunction(() => /Pushes are muted/.test(document.querySelector('#muteState')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  check('a mute shows its end', /Pushes are muted until/.test(await page.textContent('#muteState')));
  check('a mute shows under the headline too, with Resume, and as a dot on Settings', /Pushes are muted until/.test(await text(page, '#muteLineText')) && await visible(page, '#muteLineResume') && await visible(page, '#tab-settings .dotb'), await text(page, '#muteLineText'));
  await put({ ...SNAP, muteUntil: null, hold: true });
  await page.waitForFunction(() => /hold/i.test(document.querySelector('#muteState')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  check('a hold shows', /hold/i.test(await page.textContent('#muteState')));

  // LaunchBox paused at the Mac.
  await put({ ...SNAP, launchboxPause: 'hard' });
  await page.waitForFunction(() => /LaunchBox is paused/.test(document.querySelector('#muteState')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  check('a LaunchBox pause shows with its mode', /LaunchBox is paused \(hard\)/.test(await page.textContent('#muteState')));

  // herdr down.
  await put({ ...SNAP, herdr: 'down' });
  await page.waitForFunction(() => /herdr/.test(document.querySelector('#watchAlert')?.textContent || '') && !document.querySelector('#watchAlert').hidden, null, { timeout: 8000 }).catch(() => {});
  check('herdr down shows a banner', /herdr/.test(await page.textContent('#watchAlert')) && !(await page.$eval('#watchAlert', (e) => e.hidden)));

  await put({ ...SNAP, launchbox: 'down' });
  await see(page, '#usage', /Not known now/);
  check('LaunchBox down shows a dash for the beads and no usage', (await text(page, '#overRun')) === '–' && (await text(page, '#usage')) === 'Not known now' && (await text(page, '#overWork')) === '1',
    `${await text(page, '#overRun')} / ${await text(page, '#usage')}`);

  // Pushes failing.
  await put({ ...SNAP, pushFailingSince: clock - 60_000, pushError: 'Bark answered 400' });
  await page.waitForFunction(() => /Pushes are failing/.test(document.querySelector('#watchAlert')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  check('failing pushes show a banner with the error', /Pushes are failing since .*Bark answered 400/.test(await page.textContent('#watchAlert')));

  // Empty.
  await put({ ...SNAP, items: [] });
  await page.waitForSelector('#items .blank', { timeout: 8000 }).catch(() => {});
  check('the empty state says what happens next', /You are done here/.test(await page.textContent('#items')) && /push/.test(await page.textContent('#items')));
  const calm = (await page.innerText('#mainView .lead')).trim();
  check('with nothing open the headline has no number, and the count reads 0', calm === 'Nothing needs you' && (await page.textContent('#overNeed')) === '0' && !(await visible(page, '#overNeed')), calm);
  await page.screenshot({ path: path.join(OUT, '04-empty.png'), fullPage: true });

  // An answer leaves the phone as an envelope, with its own time and a counter above the last.
  await put({ ...SNAP, muteUntil: clock + 3600_000 });
  before = answers.length;
  await goTo('settings');
  await page.waitForSelector('#muteResume:not([hidden])', { timeout: 8000 }).catch(() => {});
  check('while pushes are muted Settings offers Resume and no other mute', !(await visible(page, '#muteHour')) && !(await visible(page, '#muteMorning')));
  const tapped = Date.now();
  await page.click('#muteResume');
  await lastAnswer(before + 1);
  const wire = answers[before], inside = wire && await opened(wire.sealed);
  check('an answer leaves the phone sealed, with its own time and counter',
    !!wire && Object.keys(wire).join() === 'sealed' && isEnvelope(wire.sealed) && wire.sealed.pid === laptop.pid && !JSON.stringify(wire).includes('policy.')
    && inside?.action === 'policy.resume' && inside.sentAt >= tapped - 1000 && inside.sentAt <= Date.now() + 1000 && wire.sealed.n > counterOf(before),
    JSON.stringify(inside));

  await put(SNAP);
  await page.waitForSelector('#muteChoices:not([hidden])', { timeout: 8000 }).catch(() => {});

  // The first of two taps is slow on its way: the second waits for it.
  let slowed = false;
  await page.route('**/api/answer', async (route) => {
    if (route.request().method() === 'POST' && !slowed) { slowed = true; await new Promise((r) => setTimeout(r, 1500)); }
    await route.continue();
  });
  const arrivedFrom = reached.length;
  await page.click('#muteHour');
  await page.click('#muteMorning');
  const arrived = () => reached.slice(arrivedFrom).filter((e) => e.method === 'POST' && e.path === '/api/answer' && e.done);
  await until(() => arrived().length >= 2);
  await page.unroute('**/api/answer');
  const two = [];
  for (const e of arrived()) { const sealed = JSON.parse(e.body).sealed; two.push({ n: sealed.n, ...(await opened(sealed)) }); }
  check('two quick taps arrive in order', slowed && two.length === 2 && two[0].minutes === 60 && two[1].action === 'policy.mute' && two[1].n > two[0].n, JSON.stringify(two));

  // A result is the page's own only when it names the answer's counter.
  await put(SNAP);
  await goTo('sessions');
  await page.selectOption('#nudgeTarget', 'w1:p1');
  await page.fill('#nudgeText', 'Run the tests again.');
  before = answers.length;
  await page.click('#nudgeSend');
  await lastAnswer(before + 1);
  await see(page, '#nudgeNote', /Sent at/);
  const mineN = counterOf(before + 1);
  const seqAtRelay = reached.filter((e) => e.method === 'POST' && e.path === '/api/answer').length;
  await put({ ...SNAP, answers: [{ n: mineN + 1, ok: false, status: 409, error: 'another answer', at: clock }, { n: seqAtRelay, seq: seqAtRelay, ok: false, status: 409, error: 'another answer', at: clock }] });
  await page.waitForTimeout(5500);
  const untouched = /Sent at/.test(await text(page, '#nudgeNote'));
  await put({ ...SNAP, answers: [{ n: mineN, ok: true, status: 200, at: clock }] });
  await see(page, '#nudgeNote', /Delivered/);
  check('a result is matched by the answer\'s counter', untouched && /Delivered to the session/.test(await text(page, '#nudgeNote')), `untouched=${untouched} now=${await text(page, '#nudgeNote')}`);

  // A push link shows Needs you from another page, with its item open; a refresh keeps the page.
  await page.evaluate(() => { location.hash = '#item=b1'; });
  await page.waitForFunction(() => document.querySelector('#item-b1 > button')?.getAttribute('aria-expanded') === 'true', null, { timeout: 9000 }).catch(() => {});
  check('a push opens its item on Needs you from another page', await visible(page, '#page-needs') && (await openCards()).join() === 'item-b1', (await openCards()).join());
  await goTo('projects');
  const readsThen = reads();
  await until(() => reads() >= readsThen + 2, 12_000);
  check('a refresh does not change the page', await visible(page, '#page-projects') && !(await visible(page, '#page-needs')));
  await goTo('needs');

  // Offline: the sealed laptop time is over 180 s old, though the relay heard from the laptop just now.
  const seen = Date.now() - 181_000;
  await put(SNAP, { laptopAt: seen });
  await see(page, '#connText', /Laptop offline/);
  const seenText = await page.evaluate((ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), seen);
  const alert = await text(page, '#alert');
  check('offline comes from the sealed laptop time', await visible(page, '#alert') && alert.includes(seenText) && /laptop/i.test(alert) && (await text(page, '#connText')) === 'Laptop offline', alert.slice(0, 160));
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(OUT, '05-offline.png') });

  // An older snapshot than the one shown: refused, also after a reload.
  await put(SNAP);
  await see(page, '#connText', /Live/);
  const OLD = { ...SNAP, items: [{ ...SNAP.items[0], id: 'old1', title: 'An older report' }] };
  await put(OLD, { n: lastN - 60_000 });
  await see(page, '#alertText', /older/);
  const oldSaid = await text(page, '#alertText'), oldConn = await text(page, '#connText');
  const keptItems = !!(await page.$('#item-d1')) && !(await page.$('#item-old1'));
  await page.reload();
  await see(page, '#alertText', /older/);
  check('an older snapshot is refused with its own text, not as laptop offline',
    /older report/.test(oldSaid) && oldConn !== 'Laptop offline' && !/has not reported/.test(oldSaid) && keptItems && /older report/.test(await text(page, '#alertText')) && !(await page.$('#item-old1')),
    `conn=${oldConn} said=${oldSaid.slice(0, 120)}`);
  await put(SNAP);
  await page.waitForSelector('#item-d1', { timeout: 9000 }).catch(() => {});

  // A Mac whose Frontdesk is older than the page can show: the host uploads one page for everybody.
  await put({ ...SNAP, shape: 0 });
  await see(page, '#alertText', /older than this page/);
  const update = await text(page, '#alertText');
  check('a report from a Frontdesk that is too old says to update it, and shows nothing of it',
    /frontdesk\.mjs update/.test(update) && (await text(page, '#connText')) === 'Update needed' && !(await visible(page, '#mainView')) && !(await page.$('#item-d1')), update.slice(0, 160));
  await put(SNAP);
  await page.waitForSelector('#item-d1', { timeout: 9000 }).catch(() => {});
  check('after the update the report shows again', !!(await page.$('#item-d1')) && await visible(page, '#mainView') && !(await visible(page, '#alert')));

  // A snapshot sealed with other keys.
  const one = await makeKeyPair(), other = await makeKeyPair();
  const onePub = await exportPublic(one.publicKey), otherPub = await exportPublic(other.publicKey);
  await put(SNAP, { keys: await deriveKeys(one.privateKey, otherPub, onePub, otherPub), n: lastN + 1 });
  await see(page, '#alertText', /no longer matches/);
  const mismatch = await text(page, '#alertText');
  check('a key that no longer matches says to pair again',
    /key no longer matches the laptop/.test(mismatch) && /[Pp]air again/.test(mismatch) && await visible(page, '#pairCode') && !(await visible(page, '#mainView')), mismatch.slice(0, 160));
  await put(SNAP);
  await page.waitForSelector('#mainView:not([hidden])', { timeout: 9000 }).catch(() => {});

  // The relay cannot be reached.
  await page.route('**/api/state', (r) => r.abort());
  await page.waitForFunction(() => /cannot be reached/.test(document.querySelector('#alert').textContent), null, { timeout: 8000 }).catch(() => {});
  check('relay unreachable says so', /cannot be reached/.test(await page.textContent('#alert')));
  await page.unroute('**/api/state');

  // A token the relay rejects sends the page back to pairing.
  const realToken = await page.evaluate(() => localStorage.getItem('frontdeskToken'));
  await page.evaluate(() => localStorage.setItem('frontdeskToken', 'not-a-real-token'));
  await page.reload();
  await page.waitForSelector('#pairView:not([hidden])', { timeout: 8000 }).catch(() => {});
  check('a rejected token returns to pairing', !(await page.$eval('#pairView', (e) => e.hidden)) && await visible(page, '#pairCode'));

  // Unpair, from a paired page again.
  await page.evaluate((t) => localStorage.setItem('frontdeskToken', t), realToken);
  await put(SNAP);
  await page.reload();
  await page.waitForSelector('#mainView:not([hidden])', { timeout: 9000 }).catch(() => {});
  await goTo('settings');
  await page.click('#unpair:has-text("Unpair this phone")', { timeout: 5000 });
  await page.waitForSelector('#pairView:not([hidden])', { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(500);
  const gone = await kept(page);
  check('Unpair this phone removes the token, the keys and the counters',
    gone.local.length === 0 && gone.db.length === 0 && await visible(page, '#pairView') && !(await visible(page, '#mainView')) && await laptopShows(page) === 0, JSON.stringify(gone));

  const html = fs.readFileSync(path.join(ROOT, 'relay/web/index.html'), 'utf8') + '\n' + fs.readFileSync(path.join(ROOT, 'relay/web/app.js'), 'utf8');
  const hex = html.match(/#[0-9A-Fa-f]{3,6}\b/g) || [];
  check('no literal hex colour in the page', hex.length === 0, hex.join(' '));
  const sizes = [...new Set((html.match(/font-size: *[0-9.]+px/g) || []).map((s) => s.replace(/.*: */, '')))];
  const scale = ['10px', '10.5px', '11px', '11.5px', '12px', '12.5px', '13px', '13.5px', '14.5px', '15px', '17px', '22px', '24px', '27px'];
  check('font sizes are on the closed scale', sizes.every((s) => scale.includes(s)), sizes.join(' '));
  // The page: no inline script, a Content-Security-Policy, and no violation reported in the console.
  await page.unroute('**/api/state').catch(() => {});
  const policy = await page.$eval('meta[http-equiv="Content-Security-Policy"]', (m) => m.content).catch(() => '');
  const inline = await page.$$eval('script:not([src])', (ss) => ss.length);
  const scriptSrc = (policy.match(/script-src([^;]*)/) || [])[1] || '';
  const violations = errors.filter((e) => /content security policy|refused to (load|connect|execute|apply)/i.test(e));
  check('the page has no inline script and carries a Content-Security-Policy',
    inline === 0 && /'self'/.test(scriptSrc) && !/unsafe-inline|unsafe-eval|\*/.test(scriptSrc) && policy.includes(`connect-src 'self' ${new URL(B).origin}`) && !policy.includes('__RELAY_ORIGIN__') && violations.length === 0,
    `inline=${inline} policy=${policy.slice(0, 200)} violations=${violations.join(' | ').slice(0, 200)}`);
  // The page fetches from its own host and the relay, and from nowhere else: no font host, no
  // style host. Its policy names no other host either, and it links to none.
  const others = [...asked].filter((o) => o !== P && o !== new URL(B).origin);
  const named = (policy.match(/https?:\/\/[^\s;']+/g) || []).filter((h) => h !== new URL(B).origin);
  const linked = await page.$$eval('link[href], script[src], img[src]', (els) => els.map((e) => e.getAttribute('href') || e.getAttribute('src')).filter((u) => /^(https?:)?\/\//.test(u)));
  check('the page asks no host but its own and the relay', others.length === 0 && named.length === 0 && linked.length === 0,
    `asked=${others.join(' ')} policy names=${named.join(' ')} links=${linked.join(' ')}`.slice(0, 300));
  const apiOnRelay = relayLog.filter((l) => /^[A-Z]+ \/api\//.test(l));
  const apiOnPage = pageLog.filter((n) => n.startsWith('/api/'));
  check('the page talks only to the relay named in settings.json', apiOnRelay.length > 0 && apiOnPage.length === 0 && pageLog.includes('/settings.json'),
    `relay /api requests ${apiOnRelay.length}, page-server /api requests ${apiOnPage.length}`);

  // Without a readable settings.json the page says so and does nothing else.
  const lone = await ctx.newPage();
  const loneCalls = [];
  lone.on('request', (r) => { if (r.url().startsWith(B)) loneCalls.push(r.url()); });
  await lone.route('**/settings.json', (r) => r.fulfill({ status: 404, body: 'no' }));
  await lone.goto(P);
  await lone.waitForFunction(() => !document.querySelector('#alert').hidden, null, { timeout: 8000 }).catch(() => {});
  await lone.waitForTimeout(500);
  check('a page without a readable settings.json says so and calls nothing',
    /settings\.json/.test(await lone.textContent('#alertText')) && loneCalls.length === 0, (await lone.textContent('#alertText')).slice(0, 120) + ` calls=${loneCalls.length}`);
  await lone.close();

  check('no page errors', errors.filter((e) => !/Failed to load resource|aborted|cancelled|access control/i.test(e)).length === 0, errors.join(' | ').slice(0, 300));
} catch (e) {
  if (e.only) console.log(e.message);
  else check('the check ran to the end', false, e.message.slice(0, 300));
} finally {
  await browser.close();
  await relay.close();
  pageServer.close(); pageServer.closeAllConnections?.();
  fs.rmSync(temp, { recursive: true, force: true });
}
console.log(failed ? `${failed} check(s) FAILED` : 'all checks passed');
process.exit(failed ? 1 : 0);

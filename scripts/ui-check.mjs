#!/usr/bin/env node
// UI check of the phone page in WebKit at iPhone 14 size, against a relay on port 0 that this
// script feeds with snapshots. Needs Playwright from ~/mydevelopment/skills.
//
//   node scripts/ui-check.mjs [screenshot folder, default shots/]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRelay } from '../relay/relay.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(os.homedir(), 'mydevelopment/skills/package.json'));
const { webkit, devices } = require('playwright');
const OUT = process.argv[2] || path.join(ROOT, 'shots');
fs.mkdirSync(OUT, { recursive: true });

let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`); };

const PHONE = 'ui-check-phone-token', BROKER = 'ui-check-broker-token';
let clock = Date.now();
const relay = createRelay({ phoneToken: PHONE, brokerToken: BROKER, now: () => clock });
await new Promise((r) => relay.server.listen(0, '127.0.0.1', r));
const B = `http://127.0.0.1:${relay.server.address().port}`;
const put = (snap) => fetch(`${B}/b/snapshot`, { method: 'PUT', headers: { authorization: `Bearer ${BROKER}`, 'content-type': 'application/json' }, body: JSON.stringify(snap) });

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
    { id: 'p3', name: 'reports', state: 'active', running: 1, ready: 0, heldAt: H1, phoneMayUnhold: true },
    { id: 'p4', name: 'importer', state: 'active', running: 0, ready: 0, heldAt: H2, phoneMayUnhold: false },
    { id: 'p5', name: 'billing', state: 'error', running: 0, ready: 1, heldAt: null, phoneMayUnhold: false },
  ],
  usage: { fiveHour: 46, sevenDay: 12 },
  items: [
    { id: 'd1', kind: 'dialog', title: 'Do you want to create sample.txt?', detail: BLOCK, actions: ['dialog.allow', 'dialog.deny'], code: code('a'), cls: 'normal', created: clock - 60_000, state: 'open' },
    { id: 't1', kind: 'turn', title: 'notes-site: asks you something', detail: '1\n2\n3\n\nWhich number do you prefer?', actions: ['session.reply'], code: code('b'), cls: 'normal', created: clock - 30_000, state: 'open' },
    { id: 'b1', kind: 'bead', title: 'Handed back: Fix the login', detail: 'gates failed', actions: ['bead.retry', 'bead.skip'], code: code('c'), cls: 'normal', created: clock - 20_000, state: 'open' },
    { id: 'r1', kind: 'run', title: 'Run failed: nightly-backup', detail: 'status: timeout', actions: [], code: code('d'), cls: 'normal', created: clock - 10_000, state: 'open' },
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
await put(SNAP);

const browser = await webkit.launch();
const ctx = await browser.newContext({ ...devices['iPhone 14'] });
const page = await ctx.newPage();
const errors = [];
const answers = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/answer')) answers.push(JSON.parse(r.postData() || '{}')); });
const lastAnswer = async (n) => { for (let i = 0; i < 50 && answers.length < n; i++) await page.waitForTimeout(100); return answers[n - 1]; };
const buttons = (sel) => page.$$eval(`${sel} button`, (bs) => bs.map((b) => b.textContent.trim()));

try {
  // Pairing.
  const pairCode = relay.newPairingCode();
  await page.goto(`${B}/#pair=${pairCode}`);
  await page.waitForSelector('#pairView:not([hidden])');
  check('pair view shows, code pre-filled', (await page.inputValue('#pairCode')) === pairCode);
  await page.screenshot({ path: path.join(OUT, '01-pair.png') });
  await page.click('#pairBtn');
  await page.waitForSelector('#mainView:not([hidden])');
  await page.waitForSelector('#item-d1');
  await page.screenshot({ path: path.join(OUT, '02-main.png'), fullPage: true });

  // A dialog: its block in a mono block, Allow and Deny at thumb size.
  check('the dialog block shows in a mono block', /Create file[\s\S]*3\. No/.test(await page.textContent('#item-d1 .snippet').catch(() => '')));
  check('a dialog offers Allow and Deny', JSON.stringify(await buttons('#item-d1')) === JSON.stringify(['Allow', 'Deny']), JSON.stringify(await buttons('#item-d1')));
  const heights = await page.$$eval('#item-d1 button', (bs) => bs.map((b) => b.getBoundingClientRect().height));
  check('Allow and Deny are at least 44px tall', heights.length === 2 && heights.every((x) => x >= 44), heights.join(','));
  check('one primary button per card', (await page.$$eval('#items .card', (cs) => cs.every((c) => c.querySelectorAll('.btn--primary').length <= 1))));

  // Allow posts exactly the id, the action and the code.
  await page.click('#item-d1 button:has-text("Allow")');
  const allow = await lastAnswer(1);
  check('Allow posts { id, action, code } and nothing else', JSON.stringify(allow) === JSON.stringify({ id: 'd1', action: 'dialog.allow', code: code('a') }), JSON.stringify(allow));
  await page.waitForFunction(() => /Sent at/.test(document.querySelector('#item-d1')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  check('the card says it was sent, and its buttons are off', /Sent at/.test(await page.textContent('#item-d1')) && (await page.$$eval('#item-d1 button', (bs) => bs.every((b) => b.disabled))));

  // A finished turn: its text, a reply box and Send.
  check('a turn shows its text', /Which number do you prefer\?/.test(await page.textContent('#item-t1')));
  check('a turn has a reply box', await page.$('#item-t1 textarea') !== null);
  await page.fill('#item-t1 textarea', 'The second, "2" $(not a command) 🚀');
  await page.click('#item-t1 button:has-text("Send")');
  const reply = await lastAnswer(2);
  check('Send posts session.reply with the text', reply && reply.action === 'session.reply' && reply.id === 't1' && reply.code === code('b') && reply.text === 'The second, "2" $(not a command) 🚀', JSON.stringify(reply));

  // The broker refused the reply (seq 2 at the relay): the card says so and can be used again.
  await page.waitForFunction(() => /Sent at/.test(document.querySelector('#item-t1')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  await put({ ...SNAP, answers: [{ seq: 2, ok: false, status: 409, error: 'the session is working', at: clock }] });
  await page.waitForFunction(() => /Not done/.test(document.querySelector('#item-t1')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  check('a refused answer says why, and the card can be used again',
    /Not done: the session is working/.test(await page.textContent('#item-t1')) && !(await page.$eval('#item-t1 textarea', (e) => e.disabled)));

  // Beads and runs.
  const bb = await buttons('#item-b1');
  check('a bead offers Retry and Skip', bb.some((t) => /^Retry/.test(t)) && bb.some((t) => /^Skip/.test(t)), JSON.stringify(bb));
  check('a failed run is a notice without buttons', (await buttons('#item-r1')).length === 0 && /Run failed/.test(await page.textContent('#item-r1')));
  check('a view-only item has no buttons', (await buttons('#item-v1')).length === 0);
  check('notices sit apart and are not counted as needing you',
    (await page.textContent('#needCount')).trim() === '4' && (await page.$('#notices #item-r1')) !== null && (await page.$('#items #item-r1')) === null);

  // Sessions and projects.
  const sessions = await page.$$eval('#sessions .row', (rs) => rs.map((r) => [...r.querySelectorAll('.state')].map((s) => s.textContent.trim())));
  check('Sessions lists each agent with one status word', sessions.length === 4 && sessions.every((s) => s.length === 1 && /^(Idle|Working|Done|Blocked)$/.test(s[0])), JSON.stringify(sessions));
  check('Projects lists each project', (await page.$$('#projects .row')).length === 5);
  check('usage shows', /46%/.test(await page.textContent('#projectsSect')));
  check('branches waiting to be merged are listed', /Add the export button/.test(await page.textContent('#waiting').catch(() => '')) && /merged at the Mac/.test(await page.textContent('#waiting').catch(() => '')));
  check('a finished bead is a notice', (await page.$('#notices #item-f1')) !== null);

  // Nudge: only sessions that can take a reply.
  const targets = await page.$$eval('#nudgeTarget option', (os) => os.map((o) => o.value).filter(Boolean));
  check('the nudge target lists only idle or done sessions', JSON.stringify(targets) === JSON.stringify(['w1:p1', 'w1:p3']), JSON.stringify(targets));
  await page.selectOption('#nudgeTarget', 'w1:p3');
  await page.fill('#nudgeText', 'Keep the old API name.');
  await page.click('#nudgeSend');
  const nudge = await lastAnswer(3);
  check('a nudge posts session.reply to the chosen session', JSON.stringify(nudge) === JSON.stringify({ action: 'session.reply', agentId: 'w1:p3', agentSeq: 13, text: 'Keep the old API name.' }), JSON.stringify(nudge));

  // Mute.
  await page.click('#muteHour');
  const muted = await lastAnswer(4);
  check('Mute 1 hour posts policy.mute for 60 minutes', JSON.stringify(muted) === JSON.stringify({ action: 'policy.mute', minutes: 60 }), JSON.stringify(muted));
  check('Mute offers until 07:00 and resume', (await page.$('#muteMorning')) !== null && (await page.$('#muteResume')) !== null);

  // Projects: Hold and Lift hold on the rows.
  const rowText = async (id) => (await page.textContent(`#proj-${id}`).catch(() => '')) || '';
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  check('a row not held offers Hold; a paused project offers none', same(await buttons('#proj-p1'), ['Hold']) && (await buttons('#proj-p2')).length === 0, JSON.stringify([await buttons('#proj-p1'), await buttons('#proj-p2')]));
  check('a held row keeps its counts and says still running', /1 still running · 0 ready/.test(await rowText('p3')) && /Held since/.test(await rowText('p3')), (await rowText('p3')).slice(0, 140));
  check('a held row with the switch off has no button and says where to lift it', (await buttons('#proj-p4')).length === 0 && /lift at the Mac/i.test(await rowText('p4')), (await rowText('p4')).slice(0, 140));
  const tall = await page.$$eval('#projects button', (bs) => bs.map((b) => b.getBoundingClientRect().height));
  check('project buttons are at least 44px tall', tall.length === 3 && tall.every((x) => x >= 44), tall.join(','));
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
  // The broker refused it (its number at the relay is the count of answers so far).
  await page.waitForFunction(() => /Sent at/.test(document.querySelector('#proj-p1')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  await put({ ...SNAP, answers: [{ seq: answers.length, ok: false, status: 409, error: 'the project is already on hold', at: clock }] });
  await page.waitForFunction(() => /Not done/.test(document.querySelector('#proj-p1')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  check('a refused project action says why, and the button works again',
    /Not done: the project is already on hold/.test(await rowText('p1')) && (await page.$eval('#proj-p1 button', (e) => !e.disabled).catch(() => false)), (await rowText('p1')).slice(0, 160));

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

  // A refusal names LaunchBox's time in UTC; the page shows it in the phone's own time, like the row.
  before = answers.length;
  await page.click('#item-b1 button').catch(() => {});
  const retried = await lastAnswer(before + 1);
  check('Retry now posts bead.retry for the card', retried && retried.action === 'bead.retry' && retried.id === 'b1', JSON.stringify(retried));
  await page.waitForFunction(() => /Sent at/.test(document.querySelector('#item-b1')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  await put({ ...SNAP, answers: [{ seq: answers.length, ok: false, status: 409, error: `not now: project is on hold since ${H1}`, at: clock }] });
  await page.waitForFunction(() => /Not done/.test(document.querySelector('#item-b1')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  const localH1 = await page.evaluate((iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), H1);
  const refusedText = (await page.textContent('#item-b1').catch(() => '')) || '';
  check('a refusal shows a time in the phone\'s own time, not in UTC', refusedText.includes(`not now: project is on hold since ${localH1}`) && !/\d{4}-\d\d-\d\dT/.test(refusedText), refusedText.slice(-140));
  await put(SNAP);

  // Closed items show as text, without buttons.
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

  // Pushes failing.
  await put({ ...SNAP, pushFailingSince: clock - 60_000, pushError: 'Bark answered 400' });
  await page.waitForFunction(() => /Pushes are failing/.test(document.querySelector('#watchAlert')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  check('failing pushes show a banner with the error', /Pushes are failing since .*Bark answered 400/.test(await page.textContent('#watchAlert')));

  // Empty.
  await put({ ...SNAP, items: [] });
  await page.waitForSelector('#items .blank', { timeout: 8000 }).catch(() => {});
  check('the empty state says what happens next', /Nothing needs you/.test(await page.textContent('#items')) && /push/.test(await page.textContent('#items')));
  await page.screenshot({ path: path.join(OUT, '04-empty.png'), fullPage: true });

  // Offline: no snapshot for over 180 s.
  const seen = clock;
  clock += 181_000;
  await page.waitForFunction(() => !document.querySelector('#alert').hidden, null, { timeout: 8000 }).catch(() => {});
  const seenText = await page.evaluate((ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), seen);
  const alert = await page.textContent('#alert');
  check('offline shows the banner with the time the laptop was last seen', alert.includes(seenText) && /laptop/i.test(alert), alert.trim().slice(0, 160));
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(OUT, '05-offline.png') });

  // The relay cannot be reached.
  await page.route('**/api/state', (r) => r.abort());
  await page.waitForFunction(() => /cannot be reached/.test(document.querySelector('#alert').textContent), null, { timeout: 8000 }).catch(() => {});
  check('relay unreachable says so', /cannot be reached/.test(await page.textContent('#alert')));
  await page.unroute('**/api/state');

  // A token the relay rejects sends the page back to pairing.
  await page.evaluate(() => localStorage.setItem('frontdeskToken', 'not-a-real-token'));
  await page.reload();
  await page.waitForSelector('#pairView:not([hidden])', { timeout: 8000 }).catch(() => {});
  check('a rejected token returns to pairing', !(await page.$eval('#pairView', (e) => e.hidden)));

  const html = fs.readFileSync(path.join(ROOT, 'relay/web/index.html'), 'utf8');
  const hex = html.match(/#[0-9A-Fa-f]{3,6}\b/g) || [];
  check('no literal hex colour in the page', hex.length === 0, hex.join(' '));
  const sizes = [...new Set((html.match(/font-size: *[0-9.]+px/g) || []).map((s) => s.replace(/.*: */, '')))];
  const scale = ['10px', '10.5px', '11px', '11.5px', '12px', '12.5px', '13px', '13.5px', '14.5px', '15px', '17px', '22px', '24px', '27px'];
  check('font sizes are on the closed scale', sizes.every((s) => scale.includes(s)), sizes.join(' '));
  check('no page errors', errors.filter((e) => !/Failed to load resource|aborted|cancelled|access control|fonts\.googleapis/i.test(e)).length === 0, errors.join(' | ').slice(0, 300));
} catch (e) {
  check('the check ran to the end', false, e.message.slice(0, 300));
} finally {
  await browser.close();
  await relay.close();
}
console.log(failed ? `${failed} check(s) FAILED` : 'all checks passed');
process.exit(failed ? 1 : 0);

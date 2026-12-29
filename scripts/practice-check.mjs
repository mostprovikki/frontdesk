#!/usr/bin/env node
// The built practice page in WebKit at iPhone size. Needs Playwright from ~/mydevelopment/skills.
//   node scripts/practice-check.mjs <folder that deploy/practice.sh wrote> [screenshot folder]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const [dir, shots] = process.argv.slice(2);
if (!dir) { console.error('usage: practice-check.mjs <built folder> [screenshot folder]'); process.exit(2); }
const { webkit, devices } = createRequire(path.join(os.homedir(), 'mydevelopment/skills/package.json'))('playwright');
if (shots) fs.mkdirSync(shots, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
const host = http.createServer((req, res) => {
  const file = path.join(dir, path.basename(new URL(req.url, 'http://h').pathname) || 'index.html');
  if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[path.extname(file)] }); res.end(fs.readFileSync(file));
});
await new Promise((r) => host.listen(0, '127.0.0.1', r));
const H = `http://127.0.0.1:${host.address().port}/`;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`); };
const browser = await webkit.launch();
try {
  const ctx = await browser.newContext({ ...devices['iPhone 14'] }), page = await ctx.newPage();
  const asked = new Set(), errors = [];
  page.on('request', (r) => asked.add(new URL(r.url()).origin));
  page.on('pageerror', (e) => errors.push(String(e))); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const see = (sel, re) => page.waitForFunction(([q, src]) => new RegExp(src).test(document.querySelector(q)?.textContent || ''), [sel, re.source], { timeout: 9000 }).then(() => true, () => false);
  const shot = (name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`) });
  await page.goto(H);
  check('it opens on Needs you, live, with no pairing', await see('#connText', /^Live/) && await page.isVisible('#page-needs'));
  await shot('1-needs');
  for (const name of ['needs', 'sessions', 'projects', 'settings']) {
    await page.click(`#tab-${name}`);
    check(`${name} says it is a practice page`, await page.isVisible('.practice') && /made up/.test(await page.textContent('.practice')));
    await shot(`2-${name}`);
  }
  await page.click('#tab-needs');
  await page.click('#item-d1 .choices button >> nth=0');
  const closed = await page.waitForSelector('#item-d1', { state: 'detached', timeout: 9000 }).then(() => true, () => false);
  check('Allow closes the item and Recent says so', closed && await see('#recent', /npm install date-kit\?Allowed from the phone/), (await page.textContent('#recent')).slice(0, 90));
  await page.click('#tab-projects');
  await page.click('#proj-p1 button');
  check('Hold works and can be lifted', await see('#proj-p1', /Held since[\s\S]*Lift hold/) && (await page.click('#proj-p1 button'), await see('#proj-p1', /Active/)));
  await page.click('#tab-settings'); await page.click('#muteHour');
  check('Mute 1 hour works', await see('#muteState', /muted until/));
  await page.reload();
  check('opening it again starts again', await see('#connText', /^Live/) && !!(await page.$('#item-d1')));
  check('it asked no host but its own', [...asked].join() === new URL(H).origin, [...asked].join(' '));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
  // A host that holds a real pairing is left alone.
  const c2 = await browser.newContext({ ...devices['iPhone 14'] });
  await c2.addInitScript(() => localStorage.setItem('frontdeskToken', 'a-real-token'));
  const p2 = await c2.newPage(); await p2.goto(H); await p2.waitForTimeout(1000);
  const left = await p2.evaluate(async () => [localStorage.getItem('frontdeskToken'), (await indexedDB.databases()).length, document.getElementById('practiceText').textContent.slice(0, 40)].join(' | '));
  check('it does not start where a real pairing is stored', left.startsWith('a-real-token | 0 | This address already holds'), left);
} catch (e) { check('the check ran to the end', false, e.message.slice(0, 300)); }
finally { await browser.close(); host.close(); host.closeAllConnections?.(); }
console.log(failed ? `${failed} check(s) FAILED` : 'all checks passed');
process.exit(failed ? 1 : 0);

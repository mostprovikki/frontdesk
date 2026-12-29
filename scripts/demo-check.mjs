#!/usr/bin/env node
// The built demo: the page in WebKit at iPhone size, and the viewer in WebKit, Chromium and Firefox.
// Needs Playwright from ~/mydevelopment/skills.
//   node scripts/demo-check.mjs <folder that deploy/demo.sh wrote> [screenshot folder]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const [dir, shots] = process.argv.slice(2);
if (!dir) { console.error('usage: demo-check.mjs <built folder> [screenshot folder]'); process.exit(2); }
const { webkit, chromium, firefox, devices } = createRequire(path.join(os.homedir(), 'mydevelopment/skills/package.json'))('playwright');
if (shots) fs.mkdirSync(shots, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
const host = http.createServer((req, res) => {
  const file = path.join(dir, path.basename(new URL(req.url, 'http://h').pathname) || 'index.html');
  if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  // As the real host answers: no frame may ask for a page, and a browser may keep a file for a year.
  res.writeHead(200, { 'content-type': types[path.extname(file)], 'x-frame-options': 'DENY', 'cache-control': 'public, max-age=31536000' }); res.end(fs.readFileSync(file));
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
    check(`${name} says it is a demo page`, await page.isVisible('.demo') && /made up/.test(await page.textContent('.demo')));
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
  const left = await p2.evaluate(async () => [localStorage.getItem('frontdeskToken'), (await indexedDB.databases()).length, document.getElementById('demoText').textContent.slice(0, 40)].join(' | '));
  check('it does not start where a real pairing is stored', left.startsWith('a-real-token | 0 | This address already holds'), left);
} catch (e) { check('the check ran to the end', false, e.message.slice(0, 300)); }
finally { await browser.close(); }

// The viewer. A computer that opens the demo lands on it.
await Promise.all(Object.entries({ webkit, chromium, firefox }).map(async ([engine, type]) => {
  const say = (name, ok, detail) => check(`${engine}: ${name}`, ok, detail);
  const b = await type.launch();
  try {
    const page = await (await b.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' })).newPage();
    const asked = new Set(), errors = [];
    page.on('request', (r) => { if (r.url().startsWith('http')) asked.add(new URL(r.url()).origin); });
    page.on('pageerror', (e) => errors.push(String(e))); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    const inside = page.frameLocator('#frame');
    const live = (p = page) => p.frameLocator('#frame').locator('#connText', { hasText: /^Live/ }).waitFor({ timeout: 15000 }).then(() => true, () => false);
    const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `view-${engine}-${name}.png`) }); };
    const seen = () => page.evaluate(() => {
      const d = document.getElementById('device').getBoundingClientRect(), f = document.getElementById('frame');
      return { inner: f.contentWindow.innerWidth, theme: document.documentElement.dataset.theme, framed: f.contentDocument.documentElement.dataset.theme,
        fits: d.left >= 0 && d.right <= innerWidth && d.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth };
    });
    await page.goto(H);
    await page.waitForURL(/view\.html$/);
    say('a computer lands on the viewer, and the page in it is live', await live());
    say('it starts as a phone, light as the computer is', await seen().then((v) => v.inner === 390 && v.fits && v.theme === 'light' && v.framed === 'light'), JSON.stringify(await seen()));
    await shot('phone-light');
    await inside.locator('#item-d1 .choices button').first().click();
    say('Allow works in the frame', await inside.locator('#item-d1').waitFor({ state: 'detached', timeout: 9000 }).then(() => true, () => false));
    for (const [name, width] of [['side', 750], ['laptop', 1280]]) {
      await page.click(`[data-show="${name}"]`);
      const v = await seen();
      say(`${name}: the page has that width, all of it is in view, and it did not start again`, v.inner === width && v.fits && await inside.locator('#item-d1').count() === 0, JSON.stringify(v));
      await shot(`${name}-light`);
    }
    await page.click('[data-look="dark"]');
    say('Dark darkens the frame and the viewer', await seen().then((v) => v.theme === 'dark' && v.framed === 'dark'));
    await shot('laptop-dark');
    await page.click('[data-show="phone"]'); await shot('phone-dark');
    await inside.locator('#tab-settings').click(); await inside.locator('#lookLight').click();
    say('Appearance inside the page moves the viewer too', await page.waitForSelector('html[data-theme="light"] [data-look="light"][aria-pressed="true"]', { timeout: 3000 }).then(() => true, () => false));
    await page.click('#again');
    say('Start again starts again', await inside.locator('#item-d1').waitFor({ timeout: 15000 }).then(() => true, () => false));
    say('no other host, no errors', [...asked].join() === new URL(H).origin && errors.length === 0, [...asked, ...errors].join(' | ').slice(0, 300));

    if (engine === 'webkit') { // from the phone, by the link in the page
      const phone = await (await b.newContext({ ...devices['iPhone 14'] })).newPage();
      await phone.goto(H); await phone.click('.demo a'); await phone.waitForURL(/view\.html$/);
      const w = await phone.evaluate(() => [document.documentElement.scrollWidth <= innerWidth, document.getElementById('device').dataset.device, document.getElementById('full').hidden].join());
      say('on a phone the viewer shows the laptop, fits, and leads back', await live(phone) && w === 'true,laptop,false', w);
      if (shots) await phone.screenshot({ path: path.join(shots, 'view-on-phone.png') });
    }
  } catch (e) { say('the check ran to the end', false, e.message.slice(0, 300)); }
  finally { await b.close(); }
}));
host.close(); host.closeAllConnections?.();
console.log(failed ? `${failed} check(s) FAILED` : 'all checks passed');
process.exit(failed ? 1 : 0);

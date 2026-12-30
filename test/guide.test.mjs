// The setup guide: both files come from one source, and what it tells a person is what the code does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { build, inline } from '../scripts/guide.mjs';
import g from '../docs/setup/content.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const all = JSON.stringify(g);
const steps = g.parts.flatMap((p) => p.steps || []);

test('SETUP.md and setup.html are what the content makes', async () => {
  for (const [file, text] of Object.entries(await build())) assert.equal(read(file), text, `${file}: run node scripts/guide.mjs`);
});

test('every command of this repo that the guide names exists', () => {
  const usage = spawnSync(process.execPath, ['bin/frontdesk.mjs', 'no-such-command'], { cwd: ROOT, encoding: 'utf8' });
  const known = usage.stderr + usage.stdout;
  const named = [...all.matchAll(/bin\/frontdesk\.mjs ([a-z]+)(?: ([a-z-]+))?/g)];
  assert.ok(named.length >= 8);
  for (const [, cmd, arg] of named) {
    assert.match(known, new RegExp(`\\b${cmd}\\b`), cmd);
    if (arg && !(cmd === 'invite' && arg === 'jane')) assert.ok(known.includes(arg), `${cmd} ${arg}`);
  }
  for (const [, file] of all.matchAll(/\b((?:deploy|scripts|docs|relay)\/[\w./-]+\.(?:sh|mjs|md|css))/g)) assert.ok(fs.existsSync(path.join(ROOT, file)), file);
});

test('the words it quotes from the phone page and the setup are the real ones', () => {
  const page = read('relay/web/index.html') + read('relay/web/app.js'), setup = read('src/setup.mjs');
  for (const t of ['They match', 'They differ', 'Laptop offline', 'You are in the browser', 'herdr cannot be reached', 'Mute 1 hour', 'Needs you', 'Allow', 'Deny']) {
    assert.ok(all.includes(t), `the guide says "${t}"`); assert.ok(page.includes(t), `the page says "${t}"`);
  }
  for (const t of ['LaunchBox is on this Mac, so Frontdesk watches it too.', 'Done']) { assert.ok(all.includes(t)); assert.ok(setup.includes(t), t); }
});

test('the sample project is there before setup asks for its folder, and the first try uses it', () => {
  const at = (re) => { const i = steps.findIndex((s) => re.test(`${s.cmd || ''}`)); assert.ok(i >= 0, String(re)); return i; };
  const setup = steps.findIndex((s) => s.title === 'Run the setup');
  assert.ok(at(/mkdir -p ~\/frontdesk-test\/hello/) < setup && setup < at(/cd ~\/frontdesk-test\/hello\nclaude/));
  assert.match(steps[setup].text, /~\/frontdesk-test/);
});

test('the warning comes first, and an agent is never given a secret or the letters', async () => {
  const { 'docs/setup/SETUP.md': md, 'docs/setup/setup.html': html } = await build();
  for (const text of [md, html]) assert.ok(text.indexOf('Read this first') < text.indexOf('brew install'));
  for (const s of steps) {
    const words = `${s.title} ${s.text || ''} ${s.cmd || ''}`;
    if (/invite|six letters|Compare the letters|mjs setup|gh auth login|token\.sh|deploy\.sh|activate/i.test(words)) assert.equal(s.who, 'you', s.title);
  }
});

test('before any install, both files say that the relay is shared, what the host could do, and that you can run your own', async () => {
  for (const text of Object.values(await build())) {
    const before = text.slice(0, text.indexOf('brew install'));
    for (const said of ['a relay that you share with other people', 'Your host could, by changing the phone page or the code', 'A server with Docker', 'Nobody else through Frontdesk']) assert.ok(before.includes(said), said);
  }
});

test('the page is one file that asks nothing of the network, and names no real host', async () => {
  const { 'docs/setup/setup.html': html, 'docs/setup/SETUP.md': md } = await build();
  assert.doesNotMatch(html, /<(?:script|link|img|iframe)[^>]+(?:src|href)=|@import|url\(\s*['"]?https?:/);
  const hosts = new Set([...(html + md).matchAll(/https?:\/\/([A-Za-z0-9.-]+)/g)].map((m) => m[1]).filter((h) => !/(^|\.)example\.org$/.test(h)));
  assert.deepEqual([...hosts].sort(), ['api.day.app', 'apps.apple.com', 'brew.sh']);
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'no id twice');
  assert.equal(inline('<b> `a<b` [x](javascript:1)'), '&lt;b&gt; <code>a&lt;b</code> [x](javascript:1)');
});

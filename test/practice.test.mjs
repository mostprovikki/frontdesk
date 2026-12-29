// The practice page: the pretend laptop's answers, and the build that holds it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { practiceState, practiceTick, practiceAnswer } from '../practice/laptop.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const T = 1_800_000_000_000;
const say = (s, id, action, more = {}) => practiceAnswer(s, { id, action, code: `practice-${id}`, ...more }, T);

test('an answer closes its item, and the session works and then finishes', () => {
  const s = practiceState(T);
  assert.equal(say(s, 'd1', 'dialog.allow').ok, true);
  assert.ok(!s.items.some((i) => i.id === 'd1'));
  assert.deepEqual([s.recent[0].id, s.recent[0].answer], ['d1', 'dialog.allow']);
  const status = () => s.agents.find((a) => a.id === 'w1:p1').status;
  assert.equal(status(), 'working');
  practiceTick(s, T + 19_999); assert.equal(status(), 'working');
  practiceTick(s, T + 20_000); assert.equal(status(), 'done');
});

test('an answer to a closed item, or with an action or code it does not have, is refused', () => {
  const s = practiceState(T);
  assert.equal(say(s, 'd1', 'session.reply').ok, false);
  assert.equal(practiceAnswer(s, { id: 'd1', action: 'dialog.allow', code: 'other' }, T).ok, false);
  assert.equal(say(s, 'd1', 'dialog.deny').ok, true);
  assert.deepEqual(say(s, 'd1', 'dialog.deny'), { ok: false, status: 409, error: 'the item is closed' });
});

test('a reply brings the session back with a new question, once', () => {
  const s = practiceState(T);
  say(s, 't1', 'session.reply', { text: '18:00' });
  practiceTick(s, T + 20_000);
  assert.equal(s.items[0].id, 't2');
  assert.equal(say(s, 't2', 'session.reply', { text: 'No' }).ok, true);
  practiceTick(s, T + 60_000);
  assert.ok(!s.items.some((i) => i.id === 't2'));
});

test('Hold and Lift hold follow the rules of the Mac', () => {
  const s = practiceState(T), p = (id) => s.projects.find((x) => x.id === id);
  const go = (action, projectId, heldAt = null) => practiceAnswer(s, { action, projectId, heldAt }, T);
  assert.equal(go('project.hold', 'p1').ok, true);
  assert.equal(go('project.hold', 'p1').status, 409);
  assert.equal(go('project.unhold', 'p1', 'another time').status, 409);
  assert.equal(go('project.unhold', 'p1', p('p1').heldAt).ok, true);
  assert.equal(go('project.hold', 'p2').ok, true);
  assert.equal(go('project.unhold', 'p2', p('p2').heldAt).status, 403);
  assert.equal(go('project.hold', 'p9').status, 404);
});

test('a message goes only to a session that is free, and a mute ends', () => {
  const s = practiceState(T);
  const nudge = (agentId) => practiceAnswer(s, { action: 'session.reply', agentId, text: 'Go on' }, T);
  assert.equal(nudge('w1:p3').status, 409);
  assert.equal(nudge('w1:p4').ok, true);
  assert.equal(nudge('w1:p4').status, 409);
  practiceAnswer(s, { action: 'policy.mute', minutes: 60 }, T); assert.equal(s.muteUntil, T + 3_600_000);
  practiceAnswer(s, { action: 'policy.resume' }, T); assert.equal(s.muteUntil, 0);
});

test('the practice build says so and holds the pretend laptop; the real build holds none of it', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'fd-practice-'));
  try {
    const run = (script, ...args) => execFileSync('bash', [path.join(ROOT, 'deploy', script), ...args], { env: { ...process.env, FRONTDESK_PRACTICE_DIRTY: '1', FRONTDESK_WEB_DIR: path.join(ROOT, 'relay/web') } });
    run('practice.sh', path.join(dir, 'practice')); run('page.sh', 'https://relay.example.com', path.join(dir, 'real'));
    const text = (d, f) => readFileSync(path.join(dir, d, f), 'utf8');
    const html = text('practice', 'index.html');
    assert.match(html, /<main class="shell phone">\n {2}<p class="practice"/);
    assert.match(html, /\n {2}\.phone \.practice \{[^\n]*\}\n<\/style>/);
    assert.match(html, /<title>Frontdesk practice<\/title>/);
    assert.match(text('practice', 'app.js'), /\nawait startPractice\(/);
    assert.equal(JSON.parse(text('practice', 'settings.json')).relay, 'https://practice.example');
    for (const f of readdirSync(path.join(dir, 'real'))) assert.ok(!/practice/i.test(text('real', f)), f);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

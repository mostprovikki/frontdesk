// The last message of a finished turn. Run: node --test test/lastmessage.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lastFromPane, slugFor, lastFromTranscript, endsWithQuestion } from '../src/lastmessage.mjs';

const fixture = (p) => fs.readFileSync(new URL(`./fixtures/${p}`, import.meta.url), 'utf8');
const RULE = '─'.repeat(40);

function projects(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-projects-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function transcript(dir, cwd, name, text, mtimeMs) {
  const folder = path.join(dir, slugFor(cwd));
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, name);
  fs.writeFileSync(file, text);
  fs.utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
  return file;
}

test('lastFromPane drops the input box and the lines under it', () => {
  const text = lastFromPane(fixture('panes/finished-turn.txt'));
  assert.match(text, /^5$/m);
  assert.match(text, /Which number do you prefer\?/);
  assert.ok(!text.includes('─'), 'no rule');
  assert.ok(!text.includes('│'), 'no status line');
  assert.ok(!text.includes('manual mode'), 'no mode line');
  assert.ok(!text.includes('pick one'), 'nothing typed in the box');
});

test('lastFromPane gives the same message as the transcript, so the question shows', () => {
  // The turn's status line (✻ Worked for …), a hook's output under the message (⎿ …), the
  // message mark ⏺ and the message indent are not part of the message.
  const text = lastFromPane(fixture('panes/finished-turn.txt'));
  assert.equal(text, '1\n2\n3\n4\n5\n\nWhich number do you prefer?');
  assert.equal(endsWithQuestion(text), true);
});

test('lastFromPane starts after the last prompt and keeps at most maxLines', () => {
  const text = lastFromPane(fixture('panes/finished-turn.txt'));
  assert.ok(!text.includes('Count from 1 to 5'), 'the prompt itself is not the message');
  assert.ok(!text.includes('mkdir'), 'nothing from earlier turns');
  const long = Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n');
  const cut = lastFromPane(`${long}\n${RULE}\n❯ \n${RULE}\nstatus`, 10);
  assert.equal(cut.split('\n').length, 10);
  assert.ok(cut.endsWith('line 49'));
});

test('lastFromPane is empty when nothing is above the box', () => {
  assert.equal(lastFromPane(`\n\n${RULE}\n❯ \n${RULE}\n  folder │ main\n`), '');
  assert.equal(lastFromPane(''), '');
});

test('slugFor', () => {
  assert.equal(slugFor('/Users/x/my dev/p.q'), '-Users-x-my-dev-p-q');
  assert.equal(slugFor('/a/b_c-d'), '-a-b-c-d');
});

test('lastFromTranscript reads the last assistant text', (t) => {
  const dir = projects(t);
  const cwd = '/Users/x/proj';
  const changedAtMs = Date.now() - 5000;
  transcript(dir, cwd, 'a.jsonl', fixture('transcripts/sample.jsonl'), changedAtMs);
  assert.equal(lastFromTranscript({ cwd, changedAtMs, projectsDir: dir }), '1\n2\n3\n4\n5\n\nWhich number do you prefer?');
});

test('lastFromTranscript is null when two transcripts changed in the window', (t) => {
  const dir = projects(t);
  const cwd = '/Users/x/proj';
  const changedAtMs = Date.now() - 5000;
  transcript(dir, cwd, 'a.jsonl', fixture('transcripts/sample.jsonl'), changedAtMs);
  transcript(dir, cwd, 'b.jsonl', fixture('transcripts/sample.jsonl'), changedAtMs - 3000);
  assert.equal(lastFromTranscript({ cwd, changedAtMs, projectsDir: dir }), null);
});

test('lastFromTranscript is null when none changed in the window', (t) => {
  const dir = projects(t);
  const cwd = '/Users/x/proj';
  const changedAtMs = Date.now() - 5000;
  transcript(dir, cwd, 'a.jsonl', fixture('transcripts/sample.jsonl'), changedAtMs - 60_000);
  assert.equal(lastFromTranscript({ cwd, changedAtMs, projectsDir: dir }), null);
  assert.equal(lastFromTranscript({ cwd: '/Users/x/none', changedAtMs, projectsDir: dir }), null);
});

test('lastFromTranscript is null when the turn has no text after the last prompt', (t) => {
  const dir = projects(t);
  const cwd = '/Users/x/proj';
  const changedAtMs = Date.now() - 5000;
  const prompt = JSON.stringify({ type: 'user', message: { role: 'user', content: 'Now do the next thing.' } });
  transcript(dir, cwd, 'a.jsonl', fixture('transcripts/sample.jsonl') + prompt + '\n', changedAtMs);
  assert.equal(lastFromTranscript({ cwd, changedAtMs, projectsDir: dir }), null);
});

test('endsWithQuestion', () => {
  assert.equal(endsWithQuestion('Which do you prefer?\n\n'), true);
  assert.equal(endsWithQuestion('Why? Because it is.'), false);
  assert.equal(endsWithQuestion(''), false);
  assert.equal(endsWithQuestion(null), false);
  assert.equal(endsWithQuestion('Shall I go on? **'), true);
});

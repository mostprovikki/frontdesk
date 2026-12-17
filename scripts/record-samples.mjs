#!/usr/bin/env node
// Records real pane samples through herdr, for the dialog and last-message tests.
// Needs the real herdr and costs a few cents (one short haiku session). Run on request:
//
//   node scripts/record-samples.mjs
//
// It opens one temporary pane beside this one, in <repo>/.samples-work (git-ignored), starts a
// Claude Code session there in the classic permission mode, records three panes and the end of
// the session's transcript, then closes the pane and deletes the folder. Text is cleaned of the
// home folder and the user name before it is saved.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../src/exec.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORK = path.join(ROOT, '.samples-work');
const PANES = path.join(ROOT, 'test/fixtures/panes');
const TRANSCRIPTS = path.join(ROOT, 'test/fixtures/transcripts');
const HERDR = process.env.HERDR_BIN || 'herdr';
const NAME = 'fd-sample';
const PROJECTS = path.join(os.homedir(), '.claude/projects');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const clean = (text) => text
  .split(os.homedir()).join('~')
  .split(os.userInfo().username).join('jane-doe');

// Transcript lines of the conversation only. Request records (api-request, api-request-blob)
// carry an account hash and request internals that a fixture does not need.
export const keepConversation = (lines) => lines.filter((l) => {
  try { return ['user', 'assistant', 'system', 'attachment'].includes(JSON.parse(l).type); } catch { return false; }
});

async function herdr(args, timeoutMs = 90_000) {
  const out = await run(HERDR, args, { timeoutMs });
  if (out.code !== 0) throw new Error(`herdr ${args.slice(0, 2).join(' ')}: exit ${out.code} ${String(out.stderr).trim().slice(0, 300)}`);
  return out.stdout;
}

const read = () => herdr(['agent', 'read', NAME, '--source', 'recent-unwrapped', '--lines', '60']);
// herdr cannot read scrollback while a session is blocked (agent_not_idle): a dialog is read
// from the visible screen, which is where it is drawn.
const readVisible = () => herdr(['agent', 'read', NAME, '--source', 'visible', '--lines', '60']);
const save = (dir, name, text) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), clean(text));
  console.log(`saved ${path.relative(ROOT, path.join(dir, name))}`);
};

async function prompt(text) {
  // --wait returns at the first settled state: blocked for a dialog, idle or done for a turn.
  await herdr(['agent', 'prompt', NAME, text, '--wait', '--timeout', '60000'], 70_000);
  await sleep(1500);
}

async function settle() {
  await herdr(['agent', 'wait', NAME, '--timeout', '30000'], 40_000).catch(() => {});
  await sleep(1000);
}

async function main() {
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(WORK);
  let pane = null;
  try {
    const split = JSON.parse(await herdr(['pane', 'split', '--current', '--direction', 'right', '--cwd', WORK, '--no-focus']));
    pane = split.result.pane.pane_id;
    console.log(`pane ${pane} opened`);
    await sleep(2000);
    // The new pane's shell may need longer than 2 s to reach its prompt (agent_pane_busy).
    for (let i = 0; ; i++) {
      try { await herdr(['agent', 'start', NAME, '--kind', 'claude', '--pane', pane, '--', '--permission-mode', 'default', '--model', 'haiku'], 60_000); break; }
      catch (e) { if (i >= 5 || !/agent_pane_busy/.test(e.message)) throw e; await sleep(2000); }
    }
    console.log('session started');

    await prompt('Use the Write tool to create sample.txt containing the line: sample.');
    save(PANES, 'write-dialog-full.txt', await readVisible());
    await herdr(['agent', 'send-keys', NAME, 'esc']);
    await settle();

    await prompt('Use the Bash tool to run: mkdir sample-dir');
    save(PANES, 'bash-dialog.txt', await readVisible());
    await herdr(['agent', 'send-keys', NAME, 'esc']);
    await settle();

    await prompt('Count from 1 to 5, one number per line. Then ask me which number I prefer.');
    save(PANES, 'finished-turn.txt', await read());

    const slug = WORK.replace(/[^A-Za-z0-9]/g, '-');
    const dir = path.join(PROJECTS, slug);
    const newest = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'))
      .map((f) => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.m - a.m)[0];
    if (!newest) throw new Error(`no transcript in ${dir}`);
    const lines = fs.readFileSync(path.join(dir, newest.f), 'utf8').split('\n').filter(Boolean);
    save(TRANSCRIPTS, 'sample.jsonl', keepConversation(lines.slice(-20)).join('\n') + '\n');
  } finally {
    if (pane) {
      try { await herdr(['pane', 'close', pane]); console.log(`pane ${pane} closed`); }
      catch (e) { console.error(`could not close pane ${pane}: ${e.message}. Close it by hand.`); }
    }
    fs.rmSync(WORK, { recursive: true, force: true });
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`record-samples: ${e.message}`); process.exit(1); });
}

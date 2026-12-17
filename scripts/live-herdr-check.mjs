#!/usr/bin/env node
// One live run of the real code path against the real herdr. Run on request; it costs a few
// cents (one short haiku session) and shows a temporary pane for about two minutes.
//
//   node scripts/live-herdr-check.mjs
//
// It opens one pane beside this one in <repo>/.live-work (git-ignored), starts a Claude Code
// session there in the classic permission mode, and makes that folder the only folder of a
// temporary profile, so no other session is read. Then, with a desk grace of 2 s:
//   1. a write prompt: the watcher gives a dialog event, an item opens, dialog.allow runs, the file exists
//   2. a write prompt: dialog.deny runs, the file does not exist
//   3. a write prompt: this script presses 1 itself through herdr; dialog.allow is then refused as desk
//   4. in auto mode, a counting prompt: the watcher gives a turn event whose text holds the question
//   5. the pane is closed and the folder deleted
// One line per step; exit 1 on the first failure.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../src/exec.mjs';
import { createHerdr } from '../src/herdr.mjs';
import { createHerdrWatcher } from '../src/watch-herdr.mjs';
import { parseDialog } from '../src/dialog.mjs';
import { createItems } from '../src/items.mjs';
import { createAudit } from '../src/audit.mjs';
import { createActions } from '../src/actions.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORK = path.join(ROOT, '.live-work');
const BIN = process.env.HERDR_BIN || 'herdr';
const NAME = 'fd-live';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cli(args, timeoutMs = 90_000) {
  const out = await run(BIN, args, { timeoutMs });
  if (out.code !== 0) throw new Error(`herdr ${args.slice(0, 2).join(' ')}: exit ${out.code} ${String(out.stderr).trim().slice(0, 300)}`);
  return out.stdout;
}

function fail(step, why) { throw new Error(`step ${step}: ${why}`); }

async function main() {
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(WORK);
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-live-'));
  let pane = null;
  try {
    const split = JSON.parse(await cli(['pane', 'split', '--current', '--direction', 'right', '--cwd', WORK, '--no-focus']));
    pane = split.result.pane.pane_id;
    await sleep(2000);
    for (let i = 0; ; i++) {
      try { await cli(['agent', 'start', NAME, '--kind', 'claude', '--pane', pane, '--', '--permission-mode', 'default', '--model', 'haiku'], 60_000); break; }
      catch (e) { if (i >= 5 || !/agent_pane_busy/.test(e.message)) throw e; await sleep(2000); }
    }

    const cfg = { folders: [WORK], projectsDir: path.join(os.homedir(), '.claude', 'projects') };
    const herdr = createHerdr({ bin: BIN });
    const watcher = createHerdrWatcher({ herdr, cfg, graceSec: 2, minWorkSec: 0 });
    const items = createItems({ file: path.join(state, 'items.json') });
    const actions = createActions({ herdr, lb: null, items, cfg, mute: { until: 0 }, audit: createAudit({ file: path.join(state, 'audit.log') }) });

    const waitFor = async (want, ms = 40_000, every = 1000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        for (const ev of await watcher.tick()) if (want(ev)) return ev;
        await sleep(every);
      }
      return null;
    };
    const status = async () => (await herdr.listAgents()).find((a) => a.id === pane)?.status;
    const settle = async (ms = 30_000) => {
      const end = Date.now() + ms;
      while (Date.now() < end && !['idle', 'done'].includes(await status())) await sleep(1000);
      await watcher.tick();
    };
    const dialogItem = async (step, file) => {
      await cli(['agent', 'prompt', NAME, `Use the Write tool to create ${file} containing the line: ${file}.`, '--wait', '--timeout', '60000'], 70_000);
      const ev = await waitFor((e) => e.type === 'dialog' && e.agent.id === pane);
      if (!ev) fail(step, 'no dialog event within 40 s');
      const d = parseDialog(ev.paneText);
      if (!d) fail(step, 'the dialog could not be read');
      return items.open({
        key: `dialog:${pane}`, kind: 'dialog', source: { type: 'herdr', agentId: pane, cwd: WORK },
        title: d.question, detail: d.block, actions: ['dialog.allow', 'dialog.deny'], hash: d.hash, seq: ev.agent.seq, cls: 'normal',
      });
    };
    await watcher.tick();

    // 1. Allow.
    let item = await dialogItem(1, 'live-a.txt');
    let r = await actions.perform({ id: item.id, action: 'dialog.allow', code: item.code });
    if (!r.ok) fail(1, `allow refused: ${r.status} ${r.error}`);
    for (let i = 0; i < 30 && !fs.existsSync(path.join(WORK, 'live-a.txt')); i++) await sleep(1000);
    if (!fs.existsSync(path.join(WORK, 'live-a.txt'))) fail(1, 'live-a.txt was not created');
    console.log('ok 1 allow: the dialog was read, one key 1 sent, the file exists');
    await settle();

    // 2. Deny.
    item = await dialogItem(2, 'live-b.txt');
    r = await actions.perform({ id: item.id, action: 'dialog.deny', code: item.code });
    if (!r.ok) fail(2, `deny refused: ${r.status} ${r.error}`);
    await settle();
    await sleep(2000);
    if (fs.existsSync(path.join(WORK, 'live-b.txt'))) fail(2, 'live-b.txt exists after deny');
    console.log('ok 2 deny: one key esc sent, the file does not exist');

    // 3. Answered at the desk, then a late allow.
    item = await dialogItem(3, 'live-c.txt');
    await cli(['agent', 'send-keys', NAME, '1']);
    for (let i = 0; i < 20 && (await status()) === 'blocked'; i++) await sleep(500);
    r = await actions.perform({ id: item.id, action: 'dialog.allow', code: item.code });
    if (r.status !== 409 || items.get(item.id).state !== 'desk') fail(3, `expected 409 desk, got ${r.status} ${items.get(item.id).state}`);
    console.log('ok 3 desk: answered at the desk first, the late allow was refused as desk');
    await settle();

    // 4. A finished turn that asks something, in auto mode (the owner's real mode). The mode is
    // switched with shift+tab in the session's own footer; this script, not the broker, presses it.
    // No --wait: the watcher must see the session working, so it polls every 300 ms.
    const footer = async () => cli(['agent', 'read', NAME, '--source', 'visible', '--lines', '4']);
    for (let i = 0; i < 6 && !/auto mode on/i.test(await footer()); i++) {
      await cli(['agent', 'send-keys', NAME, 'shift+tab']).catch(() => cli(['agent', 'send-keys', NAME, 'backtab']));
      await sleep(800);
      if ((await status()) === 'blocked') fail(4, 'switching to auto mode opened a dialog; see the pane');
    }
    if (!/auto mode on/i.test(await footer())) fail(4, `could not switch to auto mode: ${JSON.stringify((await footer()).trim().slice(-120))}`);
    await watcher.tick();
    await cli(['agent', 'prompt', NAME, 'Count from 1 to 5, one number per line. Then ask me which number I prefer.']);
    const turn = await waitFor((e) => e.type === 'turn' && e.agent.id === pane && /prefer/i.test(e.text || ''), 60_000, 300);
    if (!turn) fail(4, 'no turn event with the question within 40 s');
    if (!turn.question) fail(4, `the turn text does not end with a question: ${JSON.stringify(turn.text.slice(-80))}`);
    console.log('ok 4 turn: in auto mode, the watcher gave a turn event whose text ends with the question');
  } finally {
    let closed = !pane;
    if (pane) {
      try { await cli(['pane', 'close', pane]); closed = true; } catch (e) { console.error(`could not close pane ${pane}: ${e.message}. Close it by hand.`); }
    }
    fs.rmSync(WORK, { recursive: true, force: true });
    fs.rmSync(state, { recursive: true, force: true });
    if (closed && !fs.existsSync(WORK)) console.log('ok 5 cleanup: the pane is closed and the folder deleted');
  }
}

main().catch((e) => { console.error(`FAIL ${e.message}`); process.exit(1); });

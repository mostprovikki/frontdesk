#!/usr/bin/env node
// A fake `herdr` for tests. As a program it answers the four commands frontdesk uses, from the
// JSON file named by HERDR_FAKE_STATE, and appends its argument list as one JSON line to the
// file named by HERDR_FAKE_LOG. As a module it gives tests a handle on one fake.
//
// State: { agents: [ herdr's own agent fields ], panes: { <id>: <text> }, down: false }
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);

function main(args) {
  const stateFile = process.env.HERDR_FAKE_STATE;
  const logFile = process.env.HERDR_FAKE_LOG;
  if (logFile) fs.appendFileSync(logFile, JSON.stringify(args) + '\n');
  const state = stateFile ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : { agents: [], panes: {} };
  const fail = (code, message = code) => {
    process.stderr.write(JSON.stringify({ error: { code, message } }) + '\n');
    process.exit(1);
  };
  if (state.down) fail('server_unavailable', 'herdr is not running');
  const ok = () => process.stdout.write(JSON.stringify({ result: { type: 'ok' } }) + '\n');
  const find = (id) => (state.agents || []).find((a) => a.pane_id === id || (a.name && a.name === id));
  const [group, cmd, id, ...rest] = args;
  if (group !== 'agent') { process.stderr.write('unknown command\n'); process.exit(2); }
  if (cmd === 'list') {
    process.stdout.write(JSON.stringify({ result: { agents: state.agents || [] } }) + '\n');
    return;
  }
  const agent = find(id);
  if (!agent) fail('agent_not_found', `agent target ${id} not found`);
  if (cmd === 'read') {
    const i = rest.indexOf('--lines');
    const n = i >= 0 ? Number(rest[i + 1]) : 0;
    const text = (state.panes || {})[agent.pane_id] ?? '';
    const lines = text.split('\n');
    if (lines.at(-1) === '') lines.pop();
    process.stdout.write((n ? lines.slice(-n) : lines).join('\n') + '\n');
    return;
  }
  if (cmd === 'send-keys') return ok();
  if (cmd === 'prompt') {
    if (agent.agent_status === 'blocked') fail('agent_blocked', 'agent is waiting at a dialog');
    return ok();
  }
  process.stderr.write(`unknown agent command ${cmd}\n`);
  process.exit(2);
}

// One fake per test: its own state and log files, removed when the test ends.
export function fakeHerdr(t, state = { agents: [], panes: {} }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-herdr-'));
  t?.after?.(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, 'state.json');
  const logFile = path.join(dir, 'log.jsonl');
  let current = state;
  const write = () => fs.writeFileSync(stateFile, JSON.stringify(current));
  write();
  return {
    bin: SELF,
    env: { ...process.env, HERDR_FAKE_STATE: stateFile, HERDR_FAKE_LOG: logFile },
    get state() { return current; },
    setState(next) { current = next; write(); },
    update(fn) { fn(current); write(); },
    log() {
      if (!fs.existsSync(logFile)) return [];
      return fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    },
    clearLog() { fs.rmSync(logFile, { force: true }); },
  };
}

// A herdr agent row with herdr's own field names.
export function agentRow({ id, name, tool = 'claude', status = 'idle', cwd, seq = 1, title = 'Claude Code' }) {
  return {
    pane_id: id, ...(name ? { name } : {}), agent: tool, agent_status: status, cwd,
    state_change_seq: seq, terminal_title_stripped: title,
  };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === SELF) main(process.argv.slice(2));

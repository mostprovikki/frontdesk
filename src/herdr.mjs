// herdr client. herdr is the owner's terminal workspace; it knows each agent session's state
// and can read its pane, send it a key, or submit a prompt. Every call is one herdr command
// with an argument list; the owner's text is always a single argument.
import { run as defaultRun } from './exec.mjs';

export class HerdrError extends Error {
  constructor(code, message) { super(message || code); this.name = 'HerdrError'; this.code = code; }
}

export const KEYS = Object.freeze(['1', 'esc']);
export const MAX_PROMPT = 2000;
const SOURCES = ['recent-unwrapped', 'visible'];
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

const checkId = (id) => {
  if (typeof id !== 'string' || !ID.test(id)) throw new HerdrError('bad_id', `herdr: bad agent id ${JSON.stringify(id)}`);
};

export function createHerdr({ bin = 'herdr', run = defaultRun } = {}) {
  async function call(args) {
    const out = await run(bin, args, { timeoutMs: 15_000 });
    if (out.code === 127) throw new HerdrError('unavailable', `herdr: cannot run ${bin}`);
    if (out.code === 0) return out.stdout;
    let code = out.code === 124 ? 'timeout' : 'failed', message = String(out.stderr || '').trim().slice(0, 300);
    try {
      const err = JSON.parse(out.stderr).error;
      if (err?.code) { code = String(err.code); message = String(err.message || code); }
    } catch { /* not JSON: keep the plain text */ }
    throw new HerdrError(code, `herdr: ${message || code}`);
  }

  return {
    async listAgents() {
      const parsed = JSON.parse(await call(['agent', 'list']));
      const rows = parsed?.result?.agents;
      if (!Array.isArray(rows)) throw new HerdrError('bad_output', 'herdr: agent list gave no agents array');
      return rows.map((a) => ({
        id: a.pane_id, name: a.name ?? null, tool: a.agent ?? null, status: a.agent_status ?? 'unknown',
        cwd: a.cwd ?? null, seq: a.state_change_seq ?? null, title: a.terminal_title_stripped ?? null,
      }));
    },
    // source 'recent-unwrapped' reaches into scrollback, which herdr allows only while the
    // session is not blocked; 'visible' is the screen, where a blocked session's dialog is drawn.
    async read(id, lines = 40, { source = 'recent-unwrapped' } = {}) {
      checkId(id);
      if (!SOURCES.includes(source)) throw new HerdrError('bad_source', `herdr: bad read source ${JSON.stringify(source)}`);
      const n = Math.max(1, Math.min(500, Math.floor(Number(lines)) || 40));
      return call(['agent', 'read', id, '--source', source, '--lines', String(n)]);
    },
    async sendKeys(id, key) {
      checkId(id);
      if (!KEYS.includes(key)) throw new HerdrError('bad_key', `herdr: the key ${JSON.stringify(key)} is not allowed`);
      await call(['agent', 'send-keys', id, key]);
    },
    async prompt(id, text) {
      checkId(id);
      const flat = typeof text === 'string' ? text.replace(/\r\n|\r|\n/g, ' ') : '';
      if (!flat.trim()) throw new HerdrError('bad_text', 'herdr: the prompt is empty');
      if (flat.length > MAX_PROMPT) throw new HerdrError('bad_text', `herdr: the prompt is over ${MAX_PROMPT} characters`);
      await call(['agent', 'prompt', id, flat]);
    },
  };
}

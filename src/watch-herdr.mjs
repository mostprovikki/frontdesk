// Watches herdr's agent list and turns changes into events:
//   dialog  a session in the profile has been blocked for the grace time (its pane text read once)
//   turn    a session went from work to idle or done after at least minWorkSec of work
//   gone    what an earlier event reported no longer holds (key dialog:<id> or turn:<id>)
//   herdr-down / herdr-up
// Agents whose folder is outside the profile are dropped before anything else: their panes are
// never read and nothing about them is kept.
import path from 'node:path';
import { inProfile } from './config.mjs';
import { lastFromPane, lastFromTranscript, endsWithQuestion } from './lastmessage.mjs';

const ENDED = new Set(['idle', 'done']);

export function createHerdrWatcher({ herdr, cfg, now = Date.now, graceSec = 20, minWorkSec = 120 }) {
  const seen = new Map(); // id -> { agent, status, seq, since, workStart, dialog, turn }
  let isDown = false;

  // The transcript holds the whole message, but in a folder with two sessions it may be the other
  // session's: it is used only when it holds the last line the pane shows.
  async function turnText(agent, changedAtMs) {
    let pane = '', transcript = null;
    try { pane = lastFromPane(await herdr.read(agent.id, 60)); } catch { pane = ''; }
    try { transcript = lastFromTranscript({ cwd: agent.cwd, changedAtMs, projectsDir: cfg.projectsDir }); } catch { transcript = null; }
    const lastLine = pane.split('\n').map((l) => l.trim()).filter(Boolean).at(-1);
    if (transcript && (!lastLine || transcript.includes(lastLine))) return transcript;
    return pane;
  }

  async function tick() {
    const events = [];
    let list;
    try {
      list = await herdr.listAgents();
    } catch {
      if (!isDown) events.push({ type: 'herdr-down' });
      isDown = true;
      return events;
    }
    if (isDown) events.push({ type: 'herdr-up' });
    isDown = false;

    const t = now();
    const mine = list.filter((a) => a && a.id && inProfile(cfg, a.cwd));
    const present = new Set(mine.map((a) => a.id));

    for (const [id, s] of seen) {
      if (present.has(id)) continue;
      if (s.dialog) events.push({ type: 'gone', key: `dialog:${id}` });
      if (s.turn) events.push({ type: 'gone', key: `turn:${id}` });
      seen.delete(id);
    }

    for (const agent of mine) {
      let s = seen.get(agent.id);
      if (!s) {
        s = { agent, status: agent.status, seq: agent.seq, since: t, workStart: agent.status === 'working' ? t : null, dialog: false, turn: false };
        seen.set(agent.id, s);
      } else if (agent.status !== s.status || agent.seq !== s.seq) {
        // Whatever was reported belongs to the old state.
        if (s.dialog) { events.push({ type: 'gone', key: `dialog:${agent.id}` }); s.dialog = false; }
        if (s.turn && !(ENDED.has(agent.status) && agent.seq === s.seq)) {
          events.push({ type: 'gone', key: `turn:${agent.id}` }); s.turn = false;
        }
        if (agent.status === 'working' && s.workStart === null) s.workStart = t;
        if (ENDED.has(agent.status) && s.workStart !== null) {
          if (t - s.workStart >= minWorkSec * 1000) {
            const text = await turnText(agent, t);
            events.push({ type: 'turn', agent, text, question: endsWithQuestion(text) });
            s.turn = true;
          }
          s.workStart = null;
        }
        if (agent.status !== s.status || agent.status === 'blocked') s.since = t;
        s.status = agent.status;
        s.seq = agent.seq;
      }
      s.agent = agent;

      if (s.status === 'blocked' && !s.dialog && t - s.since >= graceSec * 1000) {
        let paneText = '';
        try { paneText = await herdr.read(agent.id, 40, { source: 'visible' }); } catch { paneText = ''; }
        events.push({ type: 'dialog', agent, paneText });
        s.dialog = true;
      }
    }
    return events;
  }

  return {
    tick,
    down: () => isDown,
    agents: () => [...seen.values()].map((s) => ({
      id: s.agent.id, name: s.agent.name ?? null, folder: path.basename(String(s.agent.cwd || '')),
      status: s.status, seq: s.seq, sinceMs: s.since,
    })),
  };
}

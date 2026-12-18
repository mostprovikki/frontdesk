// The fixed actions the phone may ask for, and the guards each must pass just before it acts.
// Order everywhere: validate the request, check the item and its code, check the live state,
// then act. A refusal changes nothing it did not mean to change, and nothing is sent.
import { inProfile } from './config.mjs';
import { parseDialog } from './dialog.mjs';
import { MAX_PROMPT } from './herdr.mjs';
import { handBacks } from './watch-launchbox.mjs';

export const ACTIONS = Object.freeze([
  'dialog.allow', 'dialog.deny', 'session.reply', 'bead.retry', 'bead.skip', 'run.stop', 'policy.mute', 'policy.resume',
]);

const res = (ok, status, error = null) => ({ ok, status, error });
const OK = () => res(true, 200);

export function createActions({ herdr, lb, items, cfg, mute, audit, now = Date.now }) {
  async function liveAgent(agentId) {
    try {
      const list = await herdr.listAgents();
      return { agent: list.find((a) => a.id === agentId) || null };
    } catch (e) {
      return { error: res(false, 503, `herdr cannot be reached (${e.code || e.message})`) };
    }
  }

  async function dialog({ id, action, code }) {
    const c = items.check({ id, action, code });
    if (!c.ok) return res(false, c.status, c.error);
    const item = c.item;
    if (item.kind !== 'dialog') return res(false, 400, 'not a dialog');
    const agentId = item.source?.agentId;
    const { agent, error } = await liveAgent(agentId);
    if (error) return error;
    if (!agent) { items.close(item.id, 'desk', { action, ok: false }); return res(false, 409, 'the session is gone'); }
    if (!inProfile(cfg, agent.cwd)) return res(false, 403, 'the session is outside the profile');
    if (agent.status !== 'blocked') { items.close(item.id, 'desk', { action, ok: false }); return res(false, 409, 'answered at the desk'); }
    if (agent.seq !== item.seq) { items.close(item.id, 'changed', { action, ok: false }); return res(false, 409, 'the dialog changed'); }
    let read = null;
    try { read = parseDialog(await herdr.read(agentId, 40, { source: 'visible' })); } catch { read = null; }
    if (!read || read.hash !== item.hash) { items.close(item.id, 'changed', { action, ok: false }); return res(false, 409, 'the dialog changed'); }
    try {
      await herdr.sendKeys(agentId, action === 'dialog.allow' ? '1' : 'esc');
    } catch (e) {
      return res(false, 502, `herdr did not take the key (${e.code || e.message})`);
    }
    items.close(item.id, 'answered', { action, ok: true });
    return OK();
  }

  async function reply({ id, code, text, agentId, agentSeq }) {
    if (typeof text !== 'string' || !text.trim()) return res(false, 400, 'the reply is empty');
    if (text.length > MAX_PROMPT) return res(false, 400, `the reply is over ${MAX_PROMPT} characters`);
    let item = null;
    if (id !== undefined && id !== null) {
      const c = items.check({ id, action: 'session.reply', code });
      if (!c.ok) return res(false, c.status, c.error);
      item = c.item;
      if (item.kind !== 'turn') return res(false, 400, 'not a turn');
      agentId = item.source?.agentId;
    }
    if (typeof agentId !== 'string' || !agentId) return res(false, 400, 'no session named');
    // A nudge names the change counter the page showed, so it cannot land on a session that changed.
    if (!item && !Number.isInteger(agentSeq)) return res(false, 400, 'no change counter for the session');
    const { agent, error } = await liveAgent(agentId);
    if (error) return error;
    if (!agent) return res(false, 404, 'no such session');
    if (!inProfile(cfg, agent.cwd)) return res(false, 403, 'the session is outside the profile');
    if (item && (agent.cwd !== item.source?.cwd || agent.seq !== item.seq)) {
      items.close(item.id, 'changed', { action: 'session.reply', ok: false });
      return res(false, 409, 'the session changed');
    }
    if (!item && agent.seq !== agentSeq) return res(false, 409, 'the session changed');
    if (agent.status !== 'idle' && agent.status !== 'done') return res(false, 409, `the session is ${agent.status}`);
    try {
      await herdr.prompt(agentId, text);
    } catch (e) {
      if (e.code === 'agent_blocked') return res(false, 409, 'the session is blocked');
      return res(false, 502, `herdr did not take the reply (${e.code || e.message})`);
    }
    if (item) items.close(item.id, 'answered', { action: 'session.reply', ok: true });
    return OK();
  }

  async function launchbox({ id, action, code }) {
    const c = items.check({ id, action, code });
    if (!c.ok) return res(false, c.status, c.error);
    const { item } = c;
    const src = item.source || {};
    const wanted = action === 'run.stop' ? 'run' : 'bead';
    if (item.kind !== wanted || src.type !== 'launchbox') return res(false, 400, `not a ${wanted}`);
    try {
      if (wanted === 'bead') {
        // The guard: the bead is still handed back, from the same run, just before acting.
        const inbox = await lb.inbox();
        const still = handBacks(inbox).some((r) => r.projectId === src.projectId && r.beadId === src.beadId && (r.runId ?? null) === (src.runId ?? null));
        if (!still) {
          items.close(item.id, 'changed', { action, ok: false });
          return res(false, 409, 'the bead is no longer handed back');
        }
      }
      if (action === 'bead.skip') await lb.holdBead(src.projectId, src.beadId);
      else if (action === 'bead.retry') {
        // A poll answers 200 even when it starts nothing: done only if this bead started.
        const out = await lb.pollProject(src.projectId);
        if (!(out?.started || []).some((r) => r.beadId === src.beadId)) {
          // `skipped` is a list of refusals, or `true` when the whole project was not polled.
          const why = (Array.isArray(out?.skipped) ? out.skipped : []).find((r) => r.beadId === src.beadId)?.reason
            || (out?.reasons || []).join('; ') || 'LaunchBox gave no reason';
          return res(false, 409, `LaunchBox did not start it: ${why}`);
        }
      } else await lb.stopRun(src.runId);
    } catch (e) {
      if (e.status === 404 || e.status === 409) {
        items.close(item.id, 'changed', { action, ok: false });
        return res(false, 409, 'LaunchBox says it changed');
      }
      return res(false, 502, `LaunchBox refused (${e.status || 'unreachable'})`);
    }
    items.close(item.id, 'answered', { action, ok: true });
    return OK();
  }

  function setMute({ minutes }) {
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return res(false, 400, 'minutes must be 1 to 1440');
    mute.until = now() + minutes * 60_000;
    return OK();
  }

  async function dispatch(req) {
    const { action } = req;
    if (typeof action !== 'string' || !ACTIONS.includes(action)) return res(false, 400, 'that action is not offered');
    if (action === 'dialog.allow' || action === 'dialog.deny') return dialog(req);
    if (action === 'session.reply') return reply(req);
    if (action === 'bead.retry' || action === 'bead.skip' || action === 'run.stop') return launchbox(req);
    if (action === 'policy.mute') return setMute(req);
    mute.until = 0; // policy.resume
    return OK();
  }

  return {
    async perform(req = {}) {
      let out;
      try { out = await dispatch(req); } catch (e) { out = res(false, 500, `broker error (${e.message})`); }
      audit?.write({
        action: typeof req.action === 'string' ? req.action.slice(0, 40) : null, id: req.id ?? null, agentId: req.agentId ?? null,
        minutes: req.minutes ?? null, textLength: typeof req.text === 'string' ? req.text.length : null,
        ok: out.ok, status: out.status, error: out.error,
      });
      return out;
    },
  };
}

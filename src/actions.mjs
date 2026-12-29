// The fixed actions the phone may ask for, and the guards each must pass just before it acts.
// Order everywhere: validate the request, check the item and its code, check the live state,
// then act. A refusal changes nothing it did not mean to change, and nothing is sent.
import { inProfile } from './config.mjs';
import { parseDialog } from './dialog.mjs';
import { MAX_PROMPT } from './herdr.mjs';
import { maskSecrets, clip } from './mask.mjs';
import { liveBeadRuns } from './launchbox.mjs';
import { handBacks } from './watch-launchbox.mjs';

// LaunchBox's refusal codes for "retry now", copied from RETRY_REFUSALS in its lib/projects.js:30.
// Stale: the bead moved on, so the card closes. Not now: the card stays and says why.
export const RETRY_STALE = Object.freeze(['not-found', 'not-handed-back', 'stranded', 'changed', 'not-ready', 'scheduler-created']);
export const RETRY_NOT_NOW = Object.freeze(['project-not-active', 'project-held', 'paused', 'busy', 'project-error', 'at-limit', 'guard', 'refused']);

export const ACTIONS = Object.freeze([
  'dialog.allow', 'dialog.deny', 'session.reply', 'bead.retry', 'bead.skip', 'run.stop', 'policy.mute', 'policy.resume',
  'project.hold', 'project.unhold', 'project.stop', 'item.clear',
]);

// `extra` rides along to the audit line: LaunchBox's refusal code (`lbCode`), the project of a project action.
const res = (ok, status, error = null, extra = {}) => ({ ok, status, error, ...extra });
// LaunchBox's own words, cut and masked like item text before they reach the snapshot.
const say = (s) => clip(maskSecrets(String(s ?? '')));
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

  // Retry one handed-back bead through LaunchBox's retry-now route, which steps past the retry
  // cap once. Its refusal code decides what happens to the card, not the HTTP status.
  async function retryNow(item, src) {
    const action = 'bead.retry';
    if (!src.runId) return res(false, 409, 'this hand-back names no run to retry');
    try {
      await lb.retryBead(src.projectId, src.beadId, src.runId);
    } catch (e) {
      // `lbCode`, never `code`: on a result and in the log that name belongs to an item's one-time code.
      const lbCode = e.code ?? null;
      if (RETRY_STALE.includes(e.code)) {
        items.close(item.id, 'changed', { action, ok: false });
        return res(false, 409, `LaunchBox says the bead moved on (${lbCode})`, { lbCode });
      }
      if (RETRY_NOT_NOW.includes(e.code)) return res(false, 409, `not now: ${e.reason ? say(e.reason) : lbCode}`, { lbCode });
      if (!e.status) return res(false, 502, 'LaunchBox cannot be reached');
      return res(false, 502, `LaunchBox refused (${e.status})${e.reason ? `: ${say(e.reason)}` : ''}`, { lbCode });
    }
    items.close(item.id, 'answered', { action, ok: true });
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
      if (action === 'bead.retry') return await retryNow(item, src);
      if (action === 'bead.skip') await lb.holdBead(src.projectId, src.beadId);
      else await lb.stopRun(src.runId);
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

  // A notice asks nothing of the owner: Clear closes it, and that is all it does.
  function clear({ id, action, code }) {
    const c = items.check({ id, action, code });
    if (!c.ok) return res(false, c.status, c.error);
    items.close(c.item.id, 'answered', { action, ok: true });
    return OK();
  }

  // Hold one LaunchBox project, lift its hold, or stop one bead that still runs in a held one. A project row is not an item, so there is no
  // one-time code: the answer names the project and the hold time the page showed, and LaunchBox
  // is read again just before acting. `atMac` is never sent, so no Touch ID sheet can be raised.
  async function project({ action, projectId, heldAt = null, runId = null }) {
    if (typeof projectId !== 'string' || !projectId || projectId.length > 128) return res(false, 400, 'no project named');
    if (action === 'project.hold' && heldAt !== null) return res(false, 400, 'a Hold names no hold time');
    if (action === 'project.stop' && (typeof runId !== 'string' || !runId || runId.length > 128)) return res(false, 400, 'no run named');
    if (action !== 'project.hold' && (typeof heldAt !== 'string' || !heldAt)) return res(false, 400, 'no hold time named');
    let list;
    try {
      list = (await lb.projects())?.projects || [];
    } catch (e) {
      return e.status ? res(false, 502, `LaunchBox refused (${e.status})`) : res(false, 503, 'LaunchBox cannot be reached');
    }
    const p = list.find((x) => x.id === projectId);
    // One answer for "unknown" and "outside the profile": nothing about such a project leaves here.
    if (!p || !inProfile(cfg, p.path)) return res(false, 404, 'no such project');
    const at = { projectId };
    if (action === 'project.hold') {
      if (p.heldAt) return res(false, 409, 'the project is already on hold', at);
    } else {
      if (!p.heldAt) return res(false, 409, 'the project is not on hold', at);
      if (p.heldAt !== heldAt) return res(false, 409, 'the hold changed', at);
      if (action === 'project.unhold' && p.phoneMayUnhold !== true) return res(false, 403, 'this hold can be lifted only at the Mac', at);
    }
    const ended = () => res(false, 409, 'the bead is no longer running', at);
    try {
      if (action === 'project.stop') {
        // Only on a held project: LaunchBox starts a stopped bead again where nothing holds it.
        if (!(await liveBeadRuns(lb)).some((r) => r.id === runId && r.projectId === projectId)) return ended();
        await lb.stopRun(runId);
      } else if (action === 'project.hold') await lb.holdProject(projectId);
      else await lb.unholdProject(projectId);
    } catch (e) {
      if (e.code === 'unhold-needs-mac') return res(false, 403, 'this hold can be lifted only at the Mac', at);
      if (action === 'project.stop' && (e.status === 404 || e.status === 409)) return ended();
      if (e.status === 404) return res(false, 409, 'LaunchBox no longer has the project', at);
      return res(false, 502, e.status ? `LaunchBox refused (${e.status})` : 'LaunchBox cannot be reached', at);
    }
    return res(true, 200, null, at);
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
    if (action === 'project.hold' || action === 'project.unhold' || action === 'project.stop') return project(req);
    if (action === 'item.clear') return clear(req);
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
        runId: out.projectId && typeof req.runId === 'string' ? req.runId.slice(0, 128) : null,
        projectId: out.projectId ?? null, // set only once the project is known to be inside the profile
        ok: out.ok, status: out.status, error: out.error, lbCode: out.lbCode ?? null, // LaunchBox's refusal code
      });
      return out;
    },
  };
}

// The broker: the loop that wires the watchers, the item store, the policy, the pushes, the
// relay and the actions. It listens on nothing; it polls herdr, LaunchBox, the relay and the
// spool, and makes outbound requests only. Everything it sends the relay is sealed for the phone,
// and every answer is opened and checked before anything is done; with no pairing it does neither.
//
// tick(kind): herdr (every 5 s), launchbox (every 30 s), relay (the answer poll loop), minute.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pushText } from './bark.mjs';
import { parseDialog, stripAnsi } from './dialog.mjs';
import { maskSecrets, clip } from './mask.mjs';
import { classify, decide, digestDue } from './policy.mjs';
import { inProfile, ensurePrivate } from './config.mjs';
import { liveBeadRuns } from './launchbox.mjs';
import { loadPairing } from './pairing.mjs';
import { seal, open, nextCounter } from '../relay/web/seal.js';

const HOUR = 3600_000;
const HEARTBEAT_MS = 60_000;
const ANSWER_MAX_AGE_MS = 10 * 60_000;
const CLOCK_AHEAD_MS = 2 * 60_000; // a phone clock further ahead than this is refused
const whole = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
const str = (v) => (typeof v === 'string' ? v : null);
const num = (v) => (typeof v === 'number' ? v : undefined);
const NOTE_CLASSES = ['urgent', 'normal', 'low'];

const text = (s) => clip(maskSecrets(String(s ?? '')));
const folderOf = (cwd) => path.basename(String(cwd || '')) || 'session';
const tail = (paneText, n = 20) => stripAnsi(String(paneText || '')).split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-n).join('\n');

// The shape of the report, for a page that is newer than this Mac: it goes up only when a report of
// before can no longer be shown, together with OLDEST in relay/web/app.js.
const SHAPE = 1;

export function createBroker({
  cfg, herdrWatcher, lbWatcher, lb, items, actions, policy, mute, relay, push, idle, spool,
  now = Date.now, pollWaitMs = 25_000, log = () => {},
}) {
  const snapshotFile = path.join(cfg.dir, 'snapshot.json');
  const stateFile = path.join(cfg.dir, 'broker-state.json');
  const state = loadState();
  if (state.muteUntil !== undefined) mute.until = state.muteUntil === 'hold' ? Infinity : Number(state.muteUntil) || 0;

  let herdrState = 'ok', lbState = lb.off ? 'off' : 'ok';
  // Whether LaunchBox's pause is frontdesk's own (from `hold`): only then may `resume` lift it.
  let heldLaunchBox = state.heldLaunchBox === true, launchboxPause = null;
  let projects = [], projectsKnown = false, usage = null;
  const pendingBeads = new Map(); // key -> bead event, until its project is known
  let liveRuns = []; // the bead runs that have not ended, while a held project has one
  let jobs = new Map(), jobsKnown = false;
  const pendingRuns = new Map();  // key -> run event, until its job is known
  let since = Number(state.since) || 0;
  // The last snapshot counter sent, and for each pairing the last answer counter accepted.
  let snapshotN = whole(state.snapshotN);
  const answerN = {};
  for (const [pid, n] of Object.entries(state.answerN && typeof state.answerN === 'object' ? state.answerN : {})) answerN[pid] = whole(n);
  let lastDigestMs = now();
  let lastSent = null, lastSentAt = -Infinity;
  const pushTimes = [];
  const answers = [];
  let moreSentAt = -Infinity;
  // What the broker decided about each open item: new, waiting, pushed, digest, collapsed, silent,
  // page (shown, never pushed).
  // Items already open when the broker starts were handled by an earlier run: no push again.
  // Kept on each item, so a push still waiting (desk delay, digest, mute) survives a restart.
  const RESUME = { new: 'new', waiting: 'new', digest: 'digest', collapsed: 'collapsed', silent: 'silent', pushed: 'pushed', page: 'page' };
  const pushState = new Map(items.listOpen().map((i) => [i.id, RESUME[i.push] || 'pushed']));
  const setPush = (id, st) => { pushState.set(id, st); items.setPush?.(id, st); };
  const busy = new Set();
  let timers = [], running = false;

  function loadState() {
    try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; }
  }
  function saveState() {
    fs.mkdirSync(cfg.dir, { recursive: true, mode: 0o700 });
    const tmp = `${stateFile}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ since, muteUntil: mute.until === Infinity ? 'hold' : mute.until, heldLaunchBox, snapshotN, answerN }), { mode: 0o600 });
    fs.renameSync(tmp, stateFile);
    ensurePrivate(stateFile);
  }

  // ---- items ---------------------------------------------------------------------------------
  function openItem(fields) {
    const item = items.open(fields);
    setPush(item.id, 'new');
    return item;
  }
  function closeKey(key, st = 'desk') {
    const it = items.byKey(key);
    if (it) items.close(it.id, st, { ok: false, reason: 'no longer needs you' });
  }

  function onHerdr(ev) {
    if (ev.type === 'herdr-down') { herdrState = 'down'; return; }
    if (ev.type === 'herdr-up') { herdrState = 'ok'; return; }
    if (ev.type === 'gone') { closeKey(ev.key); return; }
    const a = ev.agent;
    const source = { type: 'herdr', agentId: a.id, cwd: a.cwd };
    if (ev.type === 'dialog') {
      const d = parseDialog(ev.paneText);
      const base = { key: `dialog:${a.id}`, kind: 'dialog', source, seq: a.seq };
      // The item that already shows this exact dialog stays (a restart, a repeated event).
      const same = items.byKey(base.key);
      if (same && same.seq === a.seq && same.hash === (d ? d.hash : null)) return;
      // Buttons only when the owner sees the whole block: nothing hidden by the mask, nothing cut.
      const whole = d && text(d.block) === d.block && text(d.question) === d.question;
      const cls = classify({ kind: 'dialog' }, policy);
      if (d) openItem({ ...base, title: text(d.question), detail: text(d.block), actions: whole ? ['dialog.allow', 'dialog.deny'] : [], hash: d.hash, cls });
      else openItem({ ...base, title: `${folderOf(a.cwd)}: waits at the desk`, detail: text(tail(ev.paneText)), actions: [], hash: null, cls });
    } else if (ev.type === 'turn') {
      const same = items.byKey(`turn:${a.id}`);
      if (same && same.seq === a.seq) return;
      const fields = {
        key: `turn:${a.id}`, kind: 'turn', source: { ...source, question: !!ev.question },
        title: `${folderOf(a.cwd)}: ${ev.question ? 'asks you something' : 'finished'}`,
        detail: text(ev.text), actions: ['session.reply'], seq: a.seq,
      };
      openItem({ ...fields, cls: classify(fields, policy) });
    }
  }

  // A bead becomes an item only once its project is known to lie inside the profile's folders.
  // Until the project list is read it waits; a project outside the folders drops it.
  function settleBeads() {
    for (const [key, ev] of pendingBeads) {
      const p = projectsKnown && projects.find((x) => x.id === ev.projectId);
      if (!p) continue;
      pendingBeads.delete(key);
      if (!p.inProfile) continue;
      if (ev.type === 'finished') {
        const source = { type: 'launchbox', projectId: ev.projectId, beadId: ev.beadId, branch: ev.branch, finished: true };
        openItem({
          key: ev.key, kind: 'bead', source, title: text(`Finished: ${ev.title}`),
          detail: text(`Branch ${ev.branch} waits to be merged at the Mac.`), actions: ['item.clear'], cls: classify({ kind: 'bead', source }, policy),
        });
        continue;
      }
      openItem({
        key: ev.key, kind: 'bead',
        source: { type: 'launchbox', projectId: ev.projectId, beadId: ev.beadId, runId: ev.runId, handBack: ev.kind ?? null, capped: ev.capped ?? null },
        title: text(`${ev.status === 'stopped' ? 'Stopped' : 'Handed back'}: ${ev.title}`),
        detail: text(ev.reason || (ev.status === 'stopped' ? 'It was stopped before it finished.' : '')),
        // Retry now needs the run the owner saw; LaunchBox refuses a stranded bead, which stays a job for the Mac.
        actions: ev.kind === 'handed-back' && ev.runId ? ['bead.retry', 'bead.skip'] : ['bead.skip'], cls: classify({ kind: 'bead', source: {} }, policy),
      });
    }
  }

  // A failed run becomes a notice only once its job's folder is known to lie inside the profile.
  // A job that is not in the list once it is read was deleted: its run is dropped.
  function settleRuns() {
    if (!jobsKnown) return;
    for (const [key, ev] of pendingRuns) {
      pendingRuns.delete(key);
      const job = jobs.get(ev.jobId);
      if (!job || !job.inProfile) continue;
      openItem({
        key: ev.key, kind: 'run', source: { type: 'launchbox', runId: ev.runId, jobId: ev.jobId },
        title: text(`Run failed: ${job.name || ev.jobId}`), detail: `status: ${ev.status}`, actions: ['item.clear'],
        cls: classify({ kind: 'run' }, policy), // a notice: the run has finished (owner, 2026-12-17)
      });
    }
  }

  // Open items must match what herdr and LaunchBox show now: after a restart the watchers start
  // empty and would never report these as gone.
  function reconcileHerdr() {
    const live = new Map(herdrWatcher.agents().map((a) => [a.id, a]));
    for (const it of items.listOpen()) {
      if (it.source?.type !== 'herdr') continue;
      const a = live.get(it.source.agentId);
      const stillThere = a && a.seq === it.seq && (it.kind === 'dialog' ? a.status === 'blocked' : a.status === 'idle' || a.status === 'done');
      if (!stillThere) items.close(it.id, 'desk', { ok: false, reason: 'no longer needs you' });
    }
  }
  function reconcileLaunchBox() {
    const keys = lbWatcher.keys();
    for (const it of items.listOpen()) if (it.kind === 'bead' && !keys.has(it.key)) items.close(it.id, 'desk', { ok: false, reason: 'no longer needs you' });
    for (const key of pendingBeads.keys()) if (!keys.has(key)) pendingBeads.delete(key);
  }

  function onLaunchBox(ev) {
    if (ev.type === 'launchbox-down') { lbState = 'down'; return; }
    if (ev.type === 'launchbox-up') { lbState = 'ok'; return; }
    if (ev.type === 'gone') { pendingBeads.delete(ev.key); closeKey(ev.key); return; }
    if (ev.type === 'bead' || ev.type === 'finished') {
      pendingBeads.set(ev.key, ev);
    } else if (ev.type === 'run') {
      pendingRuns.set(ev.key, ev);
    }
  }

  // ---- pushes --------------------------------------------------------------------------------
  const pushesLastHour = () => {
    while (pushTimes.length && pushTimes[0] <= now() - HOUR) pushTimes.shift();
    return pushTimes.length;
  };
  // A push that fails is not counted as sent: the item stays pending and is tried again after a
  // backoff (30 s, doubling to 10 min), and the snapshot says pushes are failing.
  let pushFailingSince = null, pushError = null, nextTryAt = 0, backoff = 30_000;
  const canPush = () => now() >= nextTryAt;
  async function send(payload) {
    try {
      await push(payload);
    } catch (e) {
      log(`push failed: ${e.message}`);
      if (pushFailingSince === null) pushFailingSince = now();
      pushError = String(e.message || e).slice(0, 200);
      nextTryAt = now() + backoff;
      backoff = Math.min(backoff * 2, 600_000);
      return false;
    }
    pushTimes.push(now());
    pushFailingSince = null; pushError = null; nextTryAt = 0; backoff = 30_000;
    return true;
  }
  const base = () => String(cfg.publicUrl || '').replace(/\/+$/, '');
  // With no page address there is nothing a link could open: the relay serves no page.
  const link = (rest = '/') => (base() ? { url: `${base()}${rest}` } : {});

  async function pushItem(item) {
    const cls = item.cls || classify(item, policy);
    return send({
      ...pushText({ id: item.id }),
      ...(cls === 'normal' || cls === 'urgent' ? { level: 'timeSensitive' } : {}),
      ...link(`/#item=${item.id}`),
    });
  }

  async function processPending() {
    for (const id of [...pushState.keys()]) if (items.get(id)?.state !== 'open') pushState.delete(id);
    const todo = items.listOpen().filter((i) => ['new', 'waiting'].includes(pushState.get(i.id)));
    if (todo.length) {
      const idleSec = await idle();
      for (const item of todo) {
        const d = decide(item, { nowMs: now(), idleSec, pushesLastHour: pushesLastHour(), muteUntilMs: mute.until }, policy);
        if (d === 'push') { if (canPush() && await pushItem(item)) setPush(item.id, 'pushed'); }
        else if (d === 'wait') setPush(item.id, 'waiting');
        else if (d === 'digest') setPush(item.id, 'digest');
        else if (d === 'collapse') setPush(item.id, 'collapsed');
        else if (d === 'page') setPush(item.id, 'page');
        else setPush(item.id, 'silent');
      }
    }
    // A mute has ended: what it silenced gets one push; a low item goes to the digest instead.
    // That push, and "more items" below, stand for normal and urgent items only, so a Focus lets
    // them through as it would the items' own pushes.
    if (!(mute.until > now())) {
      const silenced = items.listOpen().filter((i) => pushState.get(i.id) === 'silent');
      for (const i of silenced) if ((i.cls || classify(i, policy)) === 'low') setPush(i.id, 'digest');
      const waited = silenced.filter((i) => pushState.get(i.id) === 'silent');
      if (waited.length && canPush() && await send({ ...pushText({ id: 'waited' }), level: 'timeSensitive', ...link() })) {
        for (const i of waited) setPush(i.id, 'pushed');
      }
    }
    // Over the hourly limit: one "more items" push in an hour covers what was collapsed.
    const collapsed = items.listOpen().filter((i) => pushState.get(i.id) === 'collapsed');
    if (collapsed.length && now() - moreSentAt >= HOUR && !(mute.until > now()) && canPush()) {
      if (await send({ ...pushText({ id: 'more' }), level: 'timeSensitive', ...link() })) {
        moreSentAt = now();
        for (const i of collapsed) setPush(i.id, 'pushed');
      }
    }
  }

  async function digest() {
    if (!digestDue(now(), lastDigestMs, policy.digestTimes)) return;
    const waiting = items.listOpen().filter((i) => pushState.get(i.id) === 'digest');
    if (!waiting.length || mute.until > now()) { lastDigestMs = now(); return; }
    if (!canPush() || !(await send({ ...pushText({ id: 'digest' }), ...link() }))) return; // tried again next minute
    lastDigestMs = now();
    for (const i of waiting) setPush(i.id, 'pushed');
  }

  // ---- the spool -----------------------------------------------------------------------------
  async function takeSpool() {
    for (const e of spool.take()) {
      if (e?.type === 'note' && NOTE_CLASSES.includes(e.cls) && typeof e.title === 'string' && e.title.trim()) {
        openItem({ key: `note:${crypto.randomBytes(4).toString('hex')}`, kind: 'note', source: { type: 'local' }, title: text(e.title.trim().slice(0, 200)), detail: '', actions: ['item.clear'], cls: e.cls });
      } else if (e?.type === 'mute') {
        await actions.perform({ action: 'policy.mute', minutes: e.minutes });
      } else if (e?.type === 'hold') {
        mute.until = Infinity;
        if (!lb.off) try { await lb.pause('hold'); heldLaunchBox = true; saveState(); } catch (err) { log(`hold: LaunchBox not paused (${err.message})`); }
      } else if (e?.type === 'resume') {
        await actions.perform({ action: 'policy.resume' });
        if (heldLaunchBox) {
          try { await lb.pause('off'); heldLaunchBox = false; saveState(); } catch (err) { log(`resume: LaunchBox not resumed (${err.message})`); }
        } else if (!lb.off) log('resume: LaunchBox\'s pause was not set by frontdesk, so it is left as it is');
      }
    }
  }

  // ---- the snapshot --------------------------------------------------------------------------
  function snapshot() {
    return {
      shape: SHAPE,
      laptopAt: now(),
      herdr: herdrState,
      launchbox: lbState,
      agents: herdrWatcher.agents(),
      projects: projects.filter((p) => p.inProfile).map(({ id, name, state: st, running: r, ready, heldAt, phoneMayUnhold }) => ({
        id, name, state: st, running: r, ready, heldAt, phoneMayUnhold,
        // What can still be stopped, on a held project only.
        runs: heldAt ? liveRuns.filter((x) => x.projectId === id).map((x) => ({ id: x.id, title: text(x.title), startedAt: x.startedAt, stopping: x.stopping })) : [],
      })),
      usage,
      items: items.listOpen().map((i) => ({
        id: i.id, kind: i.kind, title: i.title, detail: i.detail, actions: i.actions, code: i.code, cls: i.cls || classify(i, policy),
        created: i.created, state: i.state,
        // The card of a handed-back bead has the Hold of its project (known to be inside the folders).
        projectId: i.kind === 'bead' ? i.source?.projectId ?? null : null,
      })),
      recent: items.recent(10).map((i) => ({
        id: i.id, kind: i.kind, title: i.title, state: i.state, answer: i.answer, result: i.result?.reason ?? (i.result?.ok === true ? 'done' : null), closedAt: i.closedAt,
      })),
      answers: [...answers],
      pushFailingSince, pushError, launchboxPause,
      // Branches that wait to be merged at the Mac: shown, never pushed.
      waiting: (lbWatcher.waiting?.() || []).filter((w) => projectsKnown && projects.find((p) => p.id === w.projectId)?.inProfile)
        .map((w) => ({ projectName: w.projectName, branch: w.branch, title: text(w.title ?? w.beadId ?? '') })),
      muteUntil: Number.isFinite(mute.until) ? mute.until : null,
      hold: mute.until === Infinity,
    };
  }

  async function publish() {
    const snap = snapshot();
    const { laptopAt: _a, ...content } = snap;
    const pairing = await loadPairing(cfg.dir);
    // A new pairing is a new phone: it gets the snapshot at once.
    const json = `${pairing ? pairing.pid : ''}|${JSON.stringify(content)}`;
    if (json === lastSent && now() - lastSentAt < HEARTBEAT_MS) return;
    try {
      fs.mkdirSync(cfg.dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(snapshotFile, JSON.stringify(snap, null, 1), { mode: 0o600 });
      ensurePrivate(snapshotFile);
    } catch (e) { log(`snapshot.json: ${e.message}`); }
    if (!pairing) { lastSent = json; lastSentAt = now(); return; } // nothing is sent without a pairing
    try {
      const n = nextCounter(snapshotN, now());
      const sealed = await seal(pairing.toPhone, { dir: 'to-phone', pid: pairing.pid, n }, snap);
      snapshotN = n; saveState();
      await relay.putSnapshot(sealed);
      lastSent = json; lastSentAt = now();
    } catch (e) { log(`relay: snapshot not sent (${e.message})`); }
  }

  // The long poll waits outside the lock; the answers are performed inside it.
  async function pollRelay() {
    try { return await relay.poll(since, pollWaitMs); } catch (e) { log(`relay: poll failed (${e.message})`); return null; }
  }
  async function performAnswers(out) {
    const pairing = (out?.events || []).length ? await loadPairing(cfg.dir) : null;
    for (const ev of out?.events || []) {
      if (!pairing) { log('answer refused: pairing'); continue; } // no pairing: nothing is opened or done
      // Open first: a message that does not open, or does not carry a newer counter, is never read.
      const o = await open(pairing.toLaptop, { dir: 'to-laptop', pid: pairing.pid, last: answerN[pairing.pid] ?? 0 }, ev?.sealed);
      if (!o.ok) { log(`answer refused: ${o.reason}`); continue; }
      const a = o.value && typeof o.value === 'object' && !Array.isArray(o.value) ? o.value : {};
      answerN[pairing.pid] = o.n; saveState();
      const action = str(a.action);
      const sentAt = Number(a.sentAt);
      // An answer that waited too long (lid closed, laptop offline) is not acted on. Both the relay's
      // time and the phone's own count; a phone clock far ahead would hide an old answer, so it is refused.
      let r;
      if (!Number.isFinite(sentAt)) r = { ok: false, status: 400, error: 'the answer has no time from the phone' };
      else if (sentAt - now() > CLOCK_AHEAD_MS) r = { ok: false, status: 400, error: 'the answer is dated ahead of this Mac: check the phone\'s clock' };
      else if (now() - (Number(ev.at) || 0) > ANSWER_MAX_AGE_MS || now() - sentAt > ANSWER_MAX_AGE_MS) r = { ok: false, status: 410, error: 'the answer is older than 10 minutes; answer again if it still applies' };
      else r = await actions.perform({ id: str(a.id) ?? undefined, action, code: str(a.code), text: str(a.text), agentId: str(a.agentId) ?? undefined, agentSeq: num(a.agentSeq), minutes: num(a.minutes), projectId: str(a.projectId) ?? undefined, heldAt: str(a.heldAt), runId: str(a.runId) });
      // A hold that was set or lifted, here or at the Mac, shows in the very next snapshot, not a LaunchBox tick later.
      if (['project.hold', 'project.unhold', 'project.stop'].includes(action) || r.lbCode === 'project-held') await refreshLaunchBox();
      log(`answer ${String(action).slice(0, 40)}: ${r.status}${r.error ? ` ${r.error}` : ''}`);
      // How each answer ended goes into the snapshot, named by the answer's own counter, so the page can say so.
      answers.push({ n: o.n, ok: r.ok, status: r.status, error: r.error ?? null, at: now() });
      if (answers.length > 20) answers.shift();
    }
    if (Number.isFinite(out?.seq) && out.seq !== since) { since = out.seq; saveState(); }
  }

  async function refreshLaunchBox() {
    if (lb.off) return;
    try {
      const p = await lb.projects();
      projects = (p?.projects || []).map((x) => ({
        id: x.id, name: x.name, state: x.state, running: Number(x.leases?.held) || 0, // LaunchBox: leases { held }
        ready: x.readyCount ?? x.ready?.count ?? 0, inProfile: inProfile(cfg, x.path),
        heldAt: x.heldAt ?? null, phoneMayUnhold: x.phoneMayUnhold === true, // LaunchBox's per-project hold and its phone switch
      }));
      projectsKnown = true;
    } catch { /* keep the last list */ }
    try { launchboxPause = (await lb.pauseStatus())?.mode ?? null; } catch { /* keep the last */ }
    try {
      const j = await lb.jobs();
      jobs = new Map((j?.jobs || []).map((x) => [x.id, { name: x.name, inProfile: inProfile(cfg, x.cwd) }]));
      jobsKnown = true;
      // Asked only while something runs in a held project of the folders.
      const wanted = projects.some((x) => x.inProfile && x.heldAt && x.running);
      liveRuns = wanted ? await liveBeadRuns(lb, j?.jobs || []) : [];
    } catch { liveRuns = []; /* the lists stay; a Stop is never offered on an old run */ }
    try {
      const u = await lb.usage();
      usage = u?.windows ? { fiveHour: u.windows.five_hour?.percent ?? null, sevenDay: u.windows.seven_day?.percent ?? null } : null;
    } catch { /* keep the last */ }
  }

  // One tick at a time: two ticks interleaving could push one item twice.
  let chain = Promise.resolve();
  const locked = (fn) => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };

  // Returns false only when a relay poll failed, so the poll loop can wait before the next.
  async function tick(kind) {
    if (busy.has(kind)) return true;
    busy.add(kind);
    try {
      const polled = kind === 'relay' ? await pollRelay() : null;
      await locked(async () => {
        const muteBefore = mute.until;
        await takeSpool();
        if (kind === 'herdr') {
          for (const ev of await herdrWatcher.tick()) onHerdr(ev);
          if (!herdrWatcher.down()) reconcileHerdr();
        } else if (kind === 'launchbox') {
          await refreshLaunchBox();
          for (const ev of await lbWatcher.tick()) onLaunchBox(ev);
          if (!lbWatcher.down()) reconcileLaunchBox();
          settleBeads();
          settleRuns();
        } else if (kind === 'relay') {
          await performAnswers(polled);
        } else if (kind === 'minute') {
          items.expire((i) => i.source?.type !== 'herdr'); // herdr items close by reconcile instead
          await digest();
        }
        await processPending();
        if (mute.until !== muteBefore) saveState();
        await publish();
      });
      return kind !== 'relay' || polled !== null;
    } catch (e) {
      log(`tick ${kind}: ${e.message}`);
      return true;
    } finally {
      busy.delete(kind);
    }
  }

  function start() {
    if (running) return;
    running = true;
    const every = (kind, ms) => { tick(kind); timers.push(setInterval(() => tick(kind), ms)); };
    every('herdr', 5000);
    every('launchbox', 30_000);
    every('minute', 60_000);
    (async () => {
      while (running) {
        const ok = await tick('relay');
        if (!ok && running) await new Promise((r) => setTimeout(r, 2000));
      }
    })();
  }

  function stop() {
    running = false;
    for (const t of timers) clearInterval(t);
    timers = [];
  }

  return { tick, snapshot, start, stop };
}

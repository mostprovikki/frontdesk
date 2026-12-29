// Watches LaunchBox's needs-me list and its runs, and turns changes into events:
//   bead  a handed-back or stranded bead appeared (key bead:<projectId>:<beadId>:<runId>), from
//         the handed-back list or from inside a waiting row
//   run   a run that is not a bead run failed or timed out (key run:<runId>)
//   gone  a bead row left the list
//   launchbox-down / launchbox-up
// What is already there at the first successful read is the baseline and reports nothing.
const FAILED = new Set(['fail', 'timeout']);

// Every hand-back in LaunchBox's Inbox. Since w47 a bead that is handed back and also waits to be
// merged is listed once, under waiting, with its hand-back inside that row: read both places.
// The one reader of hand-backs, for the watcher and for the guard in actions.mjs.
export function handBacks(inbox) {
  const out = [];
  for (const r of inbox?.handedBack || []) if (r && r.projectId && r.beadId) out.push(r);
  for (const w of inbox?.waiting || []) {
    const h = w?.handedBack;
    if (!w || !w.projectId || !w.beadId || !h || typeof h !== 'object') continue;
    out.push({ ...h, projectId: w.projectId, projectName: w.projectName ?? null, beadId: w.beadId, title: w.title ?? null });
  }
  return out;
}

// known(key), when given, says whether a row already has an item: after a restart, a row that
// appeared while the broker was down has none, and is reported at the baseline too.
export function createLaunchBoxWatcher({ lb, now = Date.now, known = null }) {
  let baseline = false, isDown = false;
  const rows = new Map();     // key -> handed-back row
  const waitRows = new Map(); // merge:<projectId>:<branch> -> branch waiting to be merged
  const failedRuns = new Set();

  async function tick() {
    const events = [];
    if (lb.off) return events;
    let inbox, runs;
    try {
      inbox = await lb.inbox();
      runs = (await lb.runs({ limit: 50 }))?.runs || [];
    } catch {
      if (!isDown) events.push({ type: 'launchbox-down' });
      isDown = true;
      return events;
    }
    if (isDown) events.push({ type: 'launchbox-up' });
    isDown = false;

    const current = new Map();
    for (const r of handBacks(inbox)) current.set(`bead:${r.projectId}:${r.beadId}:${r.runId ?? ''}`, r);
    for (const key of rows.keys()) if (!current.has(key)) events.push({ type: 'gone', key });
    for (const [key, r] of current) {
      if (rows.has(key) || (!baseline && (!known || known(key)))) continue;
      events.push({
        type: 'bead', key, projectId: r.projectId, projectName: r.projectName ?? null, beadId: r.beadId,
        runId: r.runId ?? null, title: r.title ?? r.beadId, kind: r.kind ?? null, status: r.status ?? null, reason: r.reason ?? null,
        // Whether LaunchBox stopped retrying it (3 hand-backs in a row) and until when; null from
        // a LaunchBox that does not say.
        capped: typeof r.capped === 'boolean' ? r.capped : null, until: r.until ?? null,
      });
    }
    rows.clear();
    for (const [k, v] of current) rows.set(k, v);

    // A finished bead: its branch waits to be merged at the Mac. LaunchBox lists every branch with
    // commits here, also that of a bead it handed back or that was stopped: that one is not finished.
    const currentW = new Map();
    for (const w of inbox?.waiting || []) {
      if (w && w.projectId && w.branch && !w.handedBack) currentW.set(`merge:${w.projectId}:${w.branch}`, w);
    }
    for (const key of waitRows.keys()) if (!currentW.has(key)) events.push({ type: 'gone', key });
    for (const [key, w] of currentW) {
      if (waitRows.has(key) || (!baseline && (!known || known(key)))) continue;
      events.push({
        type: 'finished', key, projectId: w.projectId, projectName: w.projectName ?? null, beadId: w.beadId ?? null,
        branch: w.branch, title: w.title ?? w.beadId ?? w.branch,
      });
    }
    waitRows.clear();
    for (const [k, v] of currentW) waitRows.set(k, v);

    for (const run of runs) {
      if (!run || !FAILED.has(run.status) || run.beadOutcome || failedRuns.has(run.id)) continue;
      failedRuns.add(run.id);
      if (baseline) events.push({ type: 'run', key: `run:${run.id}`, runId: run.id, jobId: run.jobId ?? null, status: run.status });
    }
    baseline = true;
    return events;
  }

  return { tick, down: () => isDown, keys: () => new Set([...rows.keys(), ...waitRows.keys()]), waiting: () => [...waitRows.values()] };
}

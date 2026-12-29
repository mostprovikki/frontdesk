// The demo page's laptop. deploy/demo.sh puts this file in front of a copy of app.js, so the
// page a new person tries is the real one: it opens sealed snapshots and seals its answers. The Mac,
// the relay and the sessions behind it are made up here, in the page. The page asks no host but its
// own, and the real page's build (deploy/page.sh) never contains this file.

// demo/view.html shows this page in a frame the size of a phone or a laptop.

// The answers copy the broker's own words and numbers (src/actions.mjs, src/broker.mjs).
const ok = () => ({ ok: true, status: 200, error: null });
const no = (status, error) => ({ ok: false, status, error });
const MIN = 60_000;

const DIALOG = ' Bash command\n npm install date-kit\n Add the date library\n╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌\n Do you want to proceed?\n 1. Yes\n 2. No';

export function demoState(now) {
  const iso = (ago) => new Date(now - ago).toISOString();
  return {
    herdr: 'ok', launchbox: 'ok', launchboxPause: 'off', hold: false, muteUntil: 0,
    usage: { fiveHour: 38, sevenDay: 21 },
    agents: [
      { id: 'w1:p1', name: null, folder: 'recipe-box', status: 'blocked', seq: 11, sinceMs: now - 1 * MIN },
      { id: 'w1:p2', name: null, folder: 'garden-diary', status: 'done', seq: 12, sinceMs: now - 3 * MIN },
      { id: 'w1:p3', name: 'docs-writer', folder: 'trail-maps', status: 'working', seq: 13, sinceMs: now - 9 * MIN },
      { id: 'w1:p4', name: null, folder: 'band-website', status: 'idle', seq: 14, sinceMs: now - 26 * MIN },
    ],
    projects: [
      { id: 'p1', name: 'garden-diary', state: 'active', running: 1, ready: 3, heldAt: null, phoneMayUnhold: true },
      { id: 'p2', name: 'trail-maps', state: 'active', running: 0, ready: 2, heldAt: null, phoneMayUnhold: false },
      { id: 'p3', name: 'band-website', state: 'active', running: 0, ready: 1, heldAt: iso(130 * MIN), phoneMayUnhold: true },
      { id: 'p4', name: 'photo-sorter', state: 'paused', running: 0, ready: 0, heldAt: null, phoneMayUnhold: false },
    ].map((p) => ({ ...p, runs: [] })),
    items: [
      { id: 'd1', kind: 'dialog', title: 'Do you want to run npm install date-kit?', detail: DIALOG, actions: ['dialog.allow', 'dialog.deny'], cls: 'normal', created: now - 1 * MIN, state: 'open', agentId: 'w1:p1' },
      { id: 't1', kind: 'turn', title: 'garden-diary: asks you something', detail: 'The watering page works, and its 14 tests pass.\n\nShould the reminder come at 7:00 or at 18:00?', actions: ['session.reply'], cls: 'normal', created: now - 3 * MIN, state: 'open', agentId: 'w1:p2' },
      { id: 'b1', kind: 'bead', title: 'Handed back: Show the trail length in miles', detail: 'I could not finish. Two tests expect kilometres, and the task does not say which one is right.', actions: ['bead.retry', 'bead.skip'], cls: 'normal', created: now - 12 * MIN, state: 'open', projectId: 'p2' },
      { id: 'r1', kind: 'run', title: 'Run failed: nightly backup', detail: 'status: timeout after 30 minutes', actions: ['item.clear'], cls: 'low', created: now - 200 * MIN, state: 'open' },
    ].map((i) => ({ projectId: null, ...i, code: `demo-${i.id}` })),
    recent: [
      { id: 'x1', kind: 'dialog', title: 'Do you want to run npm test?', state: 'answered', answer: 'dialog.allow', result: 'done', closedAt: now - 41 * MIN },
      { id: 'x2', kind: 'dialog', title: 'Do you want to create notes.md?', state: 'desk', answer: null, result: null, closedAt: now - 75 * MIN },
    ],
    waiting: [{ projectName: 'garden-diary', branch: 'bead/plant-list', title: 'Add the plant list' }],
    answers: [],
    later: [], // { at, do }: what the pretend sessions do next
  };
}

// What the Mac would report: the fields of snapshot() in src/broker.mjs, no more and no fewer
// (test/broker.test.mjs compares the two).
export function demoReport(s, now) {
  const { later: _later, ...rest } = s;
  return { shape: 1, ...rest, laptopAt: now, pushFailingSince: null, pushError: null, items: s.items.map(({ agentId: _a, ...i }) => i) };
}

const agent = (s, id, status, now) => {
  const a = s.agents.find((x) => x.id === id);
  if (a) Object.assign(a, { status, seq: a.seq + 1, sinceMs: now });
};
const raise = (s, item) => { if (!s.items.some((i) => i.id === item.id)) s.items.unshift({ state: 'open', cls: 'normal', projectId: null, code: `demo-${item.id}`, ...item }); };

// What happens by itself: a session works for a while after an answer, and a new question arrives.
export function demoTick(s, now) {
  const due = s.later.filter((l) => l.at <= now);
  s.later = s.later.filter((l) => l.at > now);
  for (const l of due) {
    if (l.stopped) { const p = s.projects.find((x) => x.id === l.stopped); if (p) Object.assign(p, { runs: [], running: 0 }); continue; }
    agent(s, l.agentId, l.status, now);
    if (l.item) raise(s, { ...l.item, created: now });
  }
  return s;
}

// One answer from the phone, as the Mac would take it.
export function demoAnswer(s, a, now) {
  const act = a.action;
  if (act === 'policy.mute') { s.muteUntil = now + a.minutes * MIN; return ok(); }
  if (act === 'policy.resume') { s.muteUntil = 0; return ok(); }
  if (act === 'project.hold' || act === 'project.unhold' || act === 'project.stop') {
    const p = s.projects.find((x) => x.id === a.projectId);
    if (!p) return no(404, 'no such project');
    if (act === 'project.hold') {
      if (p.heldAt) return no(409, 'the project is already on hold');
      p.heldAt = new Date(now).toISOString();
      if (p.running) p.runs = [{ id: `run-${p.id}`, title: 'Draw the watering calendar', startedAt: new Date(now - 6 * MIN).toISOString(), stopping: false }];
      return ok();
    }
    if (!p.heldAt) return no(409, 'the project is not on hold');
    if (p.heldAt !== a.heldAt) return no(409, 'the hold changed');
    if (act === 'project.stop') {
      const r = p.runs.find((x) => x.id === a.runId && !x.stopping);
      if (!r) return no(409, 'the bead is no longer running');
      r.stopping = true;
      s.later.push({ at: now + 8_000, stopped: p.id });
      return ok();
    }
    if (!p.phoneMayUnhold) return no(403, 'this hold can be lifted only at the Mac');
    Object.assign(p, { heldAt: null, runs: [] });
    return ok();
  }
  if (act === 'session.reply' && a.agentId) { // "Say something to a session"
    const to = s.agents.find((x) => x.id === a.agentId);
    if (!to || !['idle', 'done'].includes(to.status)) return no(409, 'the session is busy');
    agent(s, to.id, 'working', now);
    s.later.push({ at: now + 20_000, agentId: to.id, status: 'done' });
    return ok();
  }
  const item = s.items.find((i) => i.id === a.id);
  if (!item || !item.actions.includes(act) || item.code !== a.code) return no(409, 'the item is closed');
  s.items = s.items.filter((i) => i !== item);
  s.recent.unshift({ id: item.id, kind: item.kind, title: item.title, state: 'answered', answer: act, result: 'done', closedAt: now });
  if (item.agentId) {
    agent(s, item.agentId, 'working', now);
    const asks = act !== 'session.reply' ? null : {
      id: 't2', kind: 'turn', title: 'garden-diary: finished', detail: 'Done: the reminder follows your answer, and all 15 tests pass.\n\nIs there anything else for this page?', actions: ['session.reply'], agentId: item.agentId,
    };
    s.later.push({ at: now + 20_000, agentId: item.agentId, status: 'done', item: item.id === 't1' ? asks : null });
  }
  return ok();
}

// Takes the place of the relay and of the pairing. crypto: the functions of seal.js.
export async function startDemo({ makeKeyPair, exportPublic, deriveKeys, seal, open, nextCounter }) {
  const framed = window.top !== window;
  // A computer gets the viewer, where it can see the phone too. The app behind this line never starts.
  if (!framed && matchMedia('(min-width: 900px) and (pointer: fine)').matches) {
    location.replace('view.html');
    await new Promise(() => {});
  }
  const TOKEN = 'frontdeskToken', PRETEND = 'demo';
  // A real pairing at this address must not be lost: then this page does nothing at all.
  if ((localStorage.getItem(TOKEN) ?? PRETEND) !== PRETEND) {
    document.getElementById('demoText').textContent = 'This address already holds a real pairing, so the demo did not start.';
    throw new Error('a real pairing is stored here');
  }
  document.querySelector('.demo').hidden = framed; // the viewer says it around the frame
  const mac = await makeKeyPair({ extractable: false }), phone = await makeKeyPair({ extractable: false });
  const laptopPublic = await exportPublic(mac.publicKey), phonePublic = await exportPublic(phone.publicKey);
  const keys = await deriveKeys(mac.privateKey, phonePublic, laptopPublic, phonePublic);
  await new Promise((resolve, reject) => {
    const req = indexedDB.open('frontdesk', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const t = req.result.transaction('kv', 'readwrite'), kv = t.objectStore('kv');
      kv.put({ privateKey: phone.privateKey, phonePublic, laptopPublic, matched: true }, 'pairing');
      kv.put({ snapshot: 0, answer: 0 }, 'counters');
      t.oncomplete = () => { req.result.close(); resolve(); };
      t.onabort = () => reject(t.error);
    };
  });
  localStorage.setItem(TOKEN, PRETEND);

  const s = demoState(Date.now());
  s.later.push({ at: Date.now() + 60_000, agentId: 'w1:p3', status: 'blocked', item: {
    id: 'd2', kind: 'dialog', title: 'Do you want to create legend.md?', detail: ' Create file\n legend.md\n╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌\n Do you want to create legend.md?\n 1. Yes\n 2. No', actions: ['dialog.allow', 'dialog.deny'], agentId: 'w1:p3' } });
  let n = 0, last = 0;
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const pretendRelay = async (method, path, body) => {
    const now = Date.now();
    if (method === 'GET' && path === '/api/state') {
      demoTick(s, now);
      n = nextCounter(n, now);
      return reply(200, { sealed: await seal(keys.toPhone, { dir: 'to-phone', pid: keys.pid, n }, demoReport(s, now)), now, laptopSeenAt: now });
    }
    if (method === 'POST' && path === '/api/answer') {
      const o = await open(keys.toLaptop, { dir: 'to-laptop', pid: keys.pid, last }, body.sealed);
      if (!o.ok) return reply(400, { error: o.reason });
      last = o.n;
      // As on a real Mac, the answer is acted on a moment later and shows in the next report.
      setTimeout(() => {
        const r = demoAnswer(s, o.value, Date.now());
        s.answers = [...s.answers, { n: o.n, ...r, at: Date.now() }].slice(-20);
      }, 900);
      return reply(202, { ok: true });
    }
    return reply(404, { error: 'the demo cannot pair' });
  };
  const real = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (url, init = {}) => {
    const at = new URL(url, document.baseURI); // in the viewer's frame, location is about:srcdoc
    if (at.origin === self.origin) return real(url, init);
    return pretendRelay(init.method || 'GET', at.pathname, init.body ? JSON.parse(init.body) : undefined);
  };
}

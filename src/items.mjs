// The item store. The broker is the only authority on an item's state and its one-time code;
// an answer is accepted only for an open item, with its code, for an action it offers.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensurePrivate } from './config.mjs';

export const STATES = Object.freeze(['open', 'answered', 'desk', 'changed', 'expired', 'replaced']);
const KEEP_CLOSED = 200;

const digest = (v) => crypto.createHash('sha256').update(String(v ?? '')).digest();
const sameCode = (a, b) => typeof a === 'string' && typeof b === 'string' && crypto.timingSafeEqual(digest(a), digest(b));

export function createItems({ file, now = Date.now, ttlMs = 86_400_000 } = {}) {
  const all = new Map();
  load();

  function load() {
    if (!file || !fs.existsSync(file)) return;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const it of data.items || []) if (it && it.id) all.set(it.id, it);
    } catch {
      all.clear();
      fs.renameSync(file, `${file}.bad-${now()}`);
    }
  }

  function save() {
    if (!file) return;
    const closed = [...all.values()].filter((i) => i.state !== 'open').sort((a, b) => (b.closedAt || 0) - (a.closedAt || 0));
    for (const old of closed.slice(KEEP_CLOSED)) all.delete(old.id);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ items: [...all.values()] }, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, file);
    ensurePrivate(file);
  }

  const newId = () => {
    for (;;) { const id = crypto.randomBytes(4).toString('hex'); if (!all.has(id)) return id; }
  };
  const openByKey = (key) => [...all.values()].find((i) => i.key === key && i.state === 'open') || null;

  function closeOne(it, state, result) {
    if (!it || it.state !== 'open') return;
    if (!STATES.includes(state) || state === 'open') throw new Error(`items: bad state ${state}`);
    it.state = state;
    it.closedAt = now();
    it.result = result ?? null;
    it.answer = result?.action ?? null;
  }

  return {
    open({ key, kind, source, title, detail = '', actions = [], hash = null, seq = null, cls = 'normal' }) {
      if (!key || !kind) throw new Error('items: key and kind are required');
      closeOne(openByKey(key), 'replaced');
      const it = {
        id: newId(), key, kind, source: source ?? null, title: String(title ?? ''), detail: String(detail ?? ''),
        actions: [...actions], hash, seq, cls, code: crypto.randomBytes(16).toString('hex'), state: 'open',
        created: now(), closedAt: null, answer: null, result: null,
      };
      all.set(it.id, it);
      save();
      return it;
    },
    get: (id) => all.get(id) || null,
    // Whether any item, open or closed, ever had this key.
    seen: (key) => [...all.values()].some((i) => i.key === key),
    // What the broker decided about pushing it, kept so a restart does not lose a pending push.
    setPush(id, push) {
      const it = all.get(id);
      if (!it || it.push === push) return;
      it.push = push;
      save();
    },
    byKey: openByKey,
    listOpen: () => [...all.values()].filter((i) => i.state === 'open').sort((a, b) => a.created - b.created),
    recent: (n = 10) => [...all.values()].filter((i) => i.state !== 'open')
      .sort((a, b) => (b.closedAt || 0) - (a.closedAt || 0)).slice(0, n),
    // The code is checked before the state, so nothing about an item is told without its code.
    check({ id, action, code }) {
      const item = typeof id === 'string' ? all.get(id) || null : null;
      if (!item) return { ok: false, status: 404, error: 'no such item', item: null };
      if (!sameCode(code, item.code)) return { ok: false, status: 403, error: 'this answer does not belong to the current item', item: null };
      if (item.state !== 'open') return { ok: false, status: 409, error: `already ${item.state}`, item };
      if (typeof action !== 'string' || !item.actions.includes(action)) return { ok: false, status: 400, error: 'that action is not offered for this item', item };
      return { ok: true, status: 200, item };
    },
    close(id, state, result) {
      closeOne(all.get(id), state, result);
      save();
    },
    // which(item) narrows what may expire; the broker keeps herdr items open while the session
    // still shows what they say.
    expire(which = () => true) {
      const cutoff = now() - ttlMs;
      const gone = [...all.values()].filter((i) => i.state === 'open' && i.created < cutoff && which(i));
      for (const it of gone) closeOne(it, 'expired');
      if (gone.length) save();
      return gone;
    },
  };
}

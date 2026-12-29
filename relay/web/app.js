// The phone page. It pairs with the laptop, keeps its keys in IndexedDB, opens the laptop's sealed
// snapshots and seals its answers. The relay between them can open neither.
import { makeKeyPair, exportPublic, commitment, checkCode, deriveKeys, seal, open, nextCounter } from './seal.js';
import { headline, greeting, hourColours, dialogLines, openItem, isNotice, pageMarks, appearanceOf, themeFor } from './look.js';

(() => {
  const $ = (id) => document.getElementById(id);
  // The page is as light or as dark as the phone, also when that changes while it is open, unless the
  // owner chose one in Settings. The choice stays on this phone, and unpairing keeps it.
  const LOOK = 'frontdeskAppearance', LOOKS = { phone: 'lookPhone', light: 'lookLight', dark: 'lookDark' };
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const theme = () => {
    const choice = appearanceOf(localStorage.getItem(LOOK));
    document.documentElement.dataset.theme = themeFor(choice, dark.matches);
    for (const [name, id] of Object.entries(LOOKS)) $(id).setAttribute('aria-pressed', String(name === choice));
    document.querySelector('meta[name="theme-color"]').content = getComputedStyle(document.documentElement).getPropertyValue('--page').trim();
    paintCards();
  };
  theme(); dark.addEventListener('change', theme);
  for (const [name, id] of Object.entries(LOOKS)) {
    $(id).addEventListener('click', () => {
      if (name === 'phone') localStorage.removeItem(LOOK); else localStorage.setItem(LOOK, name);
      theme();
    });
  }
  // From this width the open item stands beside the list (the same number is in index.html).
  const wide = matchMedia('(min-width: 640px)');
  $('greeting').textContent = greeting(new Date().getHours());
  const KEY = 'frontdeskToken';
  let token = localStorage.getItem(KEY) || '';
  let lastOk = null, busy = false, scrolled = false;
  let relay = ''; // the relay's address, read once from settings.json
  const sent = new Map(); // item id -> what this page sent, kept across refreshes
  // An answer is good for 10 minutes (the broker refuses an older one). With no result by then, the
  // button works again. These times are the relay's, from the last state read, not the phone's clock.
  // Only "offline" is judged otherwise: by the sealed laptop time against the phone's clock.
  const ANSWER_LIFE = 600_000;
  const OFFLINE_MS = 180_000;
  const PAIR_WAIT_MS = 600_000;
  const NO_RESULT = 'No result came from the laptop. You can try again.';
  let relayNow = 0;

  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v; else el.setAttribute(k, v);
    }
    for (const kid of kids) if (kid != null) el.append(kid);
    return el;
  };
  const hms = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const hm = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const ago = (ms, now) => {
    if (!ms) return '';
    const s = Math.max(0, Math.round((now - ms) / 1000));
    if (s < 60) return `${s} s`;
    const m = Math.round(s / 60);
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
  };
  const stateEl = (cls, word) => h('span', { class: `state state--${cls}` }, h('span', { class: 'state__dot' }), word);
  const show = (id, on) => { $(id).hidden = !on; };
  const view = (name) => { for (const v of ['loadView', 'pairView', 'lettersView', 'mainView']) show(v, v === name); };
  const conn = (cls, text) => { $('conn').className = `state state--${cls}`; $('connText').textContent = text; };
  const banner = (text) => { $('alertText').textContent = text; show('alert', true); };
  // Line drawings, one for each kind of card. They take the text colour and say nothing by hue.
  const ICON = {
    dialog: 'M9 9.2a3 3 0 1 1 4.2 2.7c-.8.4-1.2 1-1.2 1.9v.4M12 17.2v.1M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z',
    turn: 'M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 4v-4A2.5 2.5 0 0 1 4 13.5z',
    bead: 'M4.5 12a7.5 7.5 0 1 1 2.3 5.4M4.5 20v-4.5H9',
    run: 'M12 8v4.5M12 16v.1M10.3 4.3 2.9 17.2A2 2 0 0 0 4.6 20.2h14.8a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0z',
    note: 'M6 3.5h8l4.5 4.5v12.5H6zM14 3.5V8h4.5M9 13h6M9 16.5h4',
    calm: 'M5 12.5l4.5 4.5L19 7.5',
    more: 'M6 9.5l6 6 6-6',
  };
  const glyph = (name, cls = 'glyph') => {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg'), line = document.createElementNS(NS, 'path');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: '18', height: '18', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
    line.setAttribute('d', ICON[name] || ICON.note);
    svg.append(line);
    return h('span', { class: cls }, svg);
  };
  const blank = (title, text) => h('div', { class: 'blank' }, glyph('calm', 'blank__icon'), h('div', {}, h('h4', { text: title }), h('p', { text })));

  const api = (method, path, body, { bearer = token, signal } = {}) => fetch(relay + path, {
    method,
    headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });

  // ---- what the phone keeps ------------------------------------------------------------------
  // IndexedDB: "pairing" { privateKey (not exportable), phonePublic, laptopPublic, matched } and
  // "counters" { snapshot: the last one opened, answer: the last one sent }. The token is in
  // localStorage.
  let database = null;
  const db = () => (database ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('frontdesk', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
  // One transaction; gives the result of the request that run() returns.
  const stored = async (mode, run) => {
    const base = await db();
    return new Promise((resolve, reject) => {
      const t = base.transaction('kv', mode);
      const req = run(t.objectStore('kv'));
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onabort = t.onerror = () => reject(t.error);
    });
  };
  const read = (key) => stored('readonly', (kv) => kv.get(key));
  const wipe = () => stored('readwrite', (kv) => { kv.clear(); });
  // Reads and writes the counters in one transaction, so two answers never get the same one.
  const count = async (change) => {
    let next;
    await stored('readwrite', (kv) => {
      const req = kv.get('counters');
      req.onsuccess = () => { next = change(req.result || { snapshot: 0, answer: 0 }); kv.put(next, 'counters'); };
    });
    return next;
  };

  // The pairing in memory: what is stored, and the keys and letters made from it.
  let session = null;
  async function makeSession(rec, counters) {
    return {
      rec,
      keys: await deriveKeys(rec.privateKey, rec.laptopPublic, rec.laptopPublic, rec.phonePublic),
      letters: await checkCode(rec.laptopPublic, rec.phonePublic),
      opened: (counters?.snapshot || 0) > 0, // a sealed snapshot has opened with these keys
    };
  }

  // Pairing is offered to the Home Screen page (where the owner pairs: its icon opens with no
  // link), to a page opened by a pairing link, and to one that holds keys. Any other page (a push
  // tap opens the browser, not the Home Screen page) must not replace the real pairing.
  // 8 digits; a relay from before several people shared one gives 6.
  const linkCode = () => (location.hash.match(/pair=(\d{8}|\d{6})(?!\d)/) || [])[1];
  const homeScreen = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  let linked = false, mayPair = false;
  let joining = false;  // a pairing is under way
  let rendered = false; // the main view holds a snapshot
  let gen = 0;          // goes up when the pairing is forgotten, so a read on its way is dropped

  // Nothing of the laptop stays on the page.
  function clearPage() {
    gen++; rendered = false;
    for (const id of ['items', 'notices', 'sessions', 'nudgeTarget', 'projects', 'waiting', 'recent']) $(id).replaceChildren();
    for (const id of ['needCount', 'noticeCount', 'sessCount', 'projCount', 'usage', 'overNeed', 'leadText', 'overWork', 'overWorkWord', 'overRun', 'overRunWord', 'muteState', 'muteNote', 'nudgeNote', 'watchText', 'waitCount', 'muteLineText', 'muteLineNote']) $(id).textContent = '';
    $('nudgeText').value = '';
    for (const id of ['noticesSect', 'recentSect', 'waitingSect', 'watchAlert', 'muteLine']) show(id, false);
    renderTabs(null); showPage('needs');
    sent.clear(); projSent.clear(); projNote.clear(); agentSeqs.clear();
    disarm(); nudgeN = 0; openId = null; shut = false;
  }
  async function forget() {
    token = ''; localStorage.removeItem(KEY);
    session = null;
    clearPage();
    await wipe();
  }

  function toPair(message) {
    view('pairView'); conn('muted', mayPair ? 'Not paired' : 'Browser page'); show('alert', false);
    show('pairForm', mayPair); show('pairElsewhere', !mayPair);
    $('pairTitle').textContent = mayPair ? 'Pair this phone' : 'You are in the browser';
    const code = linkCode();
    if (code && !$('pairCode').value) $('pairCode').value = code;
    if (message !== undefined) $('pairNote').textContent = message;
  }
  function toLetters() {
    view('lettersView'); conn('warn', 'Pairing'); show('alert', false);
    // Six tiles in two groups; read as text they are still "ABC DEF".
    const [a, b] = session.letters.split(' ');
    const tiles = (part) => [...part].map((c) => h('i', { text: c }));
    $('letters').replaceChildren(...tiles(a), h('b', { text: ' ' }), ...tiles(b));
    show('theyMatch', !session.rec.matched);
    $('lettersNote').textContent = session.rec.matched ? 'Waiting for the first report from the Mac. Answer y on the laptop if it still asks.' : '';
  }

  // ---- answers -------------------------------------------------------------------------------
  // One at a time, so two quick taps reach the laptop in the order they were made.
  let queue = Promise.resolve();
  const post = (body, note) => (queue = queue.then(() => sendAnswer(body, note)));

  // Gives the answer's own counter, or 0 when it was not sent. The broker's result for that
  // counter arrives with a later snapshot (data.answers).
  async function sendAnswer(body, note) {
    const s = session;
    if (!token || !s) { note.textContent = 'Not sent: this phone is no longer paired.'; return 0; }
    try {
      const { answer: n } = await count((c) => ({ ...c, answer: nextCounter(c.answer, Date.now()) }));
      const sealed = await seal(s.keys.toLaptop, { dir: 'to-laptop', pid: s.keys.pid, n }, { ...body, sentAt: Date.now() });
      const res = await api('POST', '/api/answer', { sealed }, { signal: AbortSignal.timeout(15_000) });
      if (res.status === 202) {
        note.textContent = `Sent at ${hms(Date.now())}. The laptop acts on it within seconds.`;
        return n;
      }
      note.textContent = res.status === 401 ? 'Not sent: this phone is no longer paired.'
        : res.status === 429 ? 'Not sent: the relay has too much waiting. Try again shortly.'
          : `Not sent: the relay answered ${res.status}.`;
    } catch { note.textContent = 'Not sent: the relay cannot be reached. Try again.'; }
    return 0;
  }
  const resultOf = (data, n) => (data.answers || []).find((a) => a.n === n);
  let nudgeN = 0;
  const agentSeqs = new Map();

  // ---- pages ---------------------------------------------------------------------------------
  // The main view has four pages and shows one. The others are hidden, not taken out. Only a tap, a
  // push link and a forgotten pairing change the page: a refresh never does.
  const PAGES = ['needs', 'sessions', 'projects', 'settings'];
  function showPage(name) {
    for (const p of PAGES) {
      show(`page-${p}`, p === name);
      if (p === name) $(`tab-${p}`).setAttribute('aria-current', 'page'); else $(`tab-${p}`).removeAttribute('aria-current');
    }
    scrollTo(0, 0);
  }
  for (const p of PAGES) $(`tab-${p}`).addEventListener('click', () => showPage(p));

  // Each button has one mark, a count or a dot, and its page in one line for a screen reader.
  function renderTabs(marks) {
    for (const p of PAGES) {
      const { count, dot, say } = marks?.[p] || { count: 0, dot: false, say: '' };
      const mark = $(`tab-${p}`).querySelector('.tabbar__mark');
      mark.hidden = !count && !dot;
      mark.replaceChildren(h('span', { class: count ? 'badge' : 'dotb', text: count ? String(count) : '' }));
      $(`tab-${p}`).querySelector('.unseen').textContent = say;
    }
  }
  // The marks of the bar, and the line under the headline while pushes are off or muted.
  function renderPages(data) {
    const pushes = data.hold ? { state: 'off' }
      : data.muteUntil && data.muteUntil > data.now ? { state: 'muted', until: hm(data.muteUntil) } : { state: 'on' };
    const marks = pageMarks(data, pushes), on = pushes.state === 'on';
    renderTabs(marks);
    show('muteLine', !on);
    $('muteLineText').textContent = on ? '' : pushes.state === 'muted' ? `Pushes are muted until ${pushes.until}.` : 'Pushes are off.';
    if (on) $('muteLineNote').textContent = '';
  }

  // ---- items ------------------------------------------------------------------------------
  const KIND = { dialog: 'Permission dialog', turn: 'Finished turn', bead: 'Handed-back bead', run: 'Failed run', note: 'From the laptop' };
  const LABEL = { 'dialog.allow': 'Allow', 'dialog.deny': 'Deny', 'bead.retry': 'Retry now', 'bead.skip': 'Skip', 'run.stop': 'Stop the run' };

  // What can be tapped in a card's body is off while its answer is on its way or sent ("locked"), and
  // for one second after the card opened by itself ("early"). The button that opens it is never off.
  function setOff(el) {
    const off = 'locked' in el.dataset || 'early' in el.dataset;
    for (const b of el.querySelector('.card__body').querySelectorAll('button, textarea')) b.disabled = off || 'sent' in b.dataset;
  }
  function setLocked(el, on) {
    if (on) el.dataset.locked = ''; else delete el.dataset.locked;
    setOff(el);
  }
  // A second tap meant for the item that just left must not answer the one that took its place.
  function holdOneSecond(el) {
    el.dataset.early = '';
    setOff(el);
    setTimeout(() => { delete el.dataset.early; setOff(el); }, 1000);
  }
  const canAnswer = (el) => !('locked' in el.dataset) && !!el.querySelector('.card__body').querySelector('button');

  let openId = null; // the one open item; null: none
  let shut = false;  // the owner closed the open one, so none opens by itself until a push or a tap
  function openOnly(id) {
    openId = id;
    if (id) shut = false;
    for (const el of $('items').querySelectorAll(':scope > .card')) {
      const on = el.id === `item-${id}`;
      el.querySelector('.ask').setAttribute('aria-expanded', String(on));
      el.querySelector('.card__body').hidden = !on;
    }
  }

  // Turned to a wide screen, the place beside the list is never empty.
  wide.addEventListener('change', () => {
    const first = $('items').querySelector('.card');
    if (wide.matches && !openId && first) openOnly(first.id.slice('item-'.length));
  });

  function card(item, now, target) {
    const note = h('span', { class: 't-meta note' });
    const bodyId = `body-${item.id}`;
    // An item starts closed and renderItems opens one.
    const head = h('button', { class: 'ask', type: 'button', 'aria-expanded': 'false', 'aria-controls': bodyId },
      glyph(item.kind),
      h('span', { class: 'cell' },
        h('span', { class: 'cell__l1' }, h('span', { class: 'row__n', text: item.title })),
        h('span', { class: 'cell__l2', text: `${KIND[item.kind] || item.kind} · ${ago(item.created, now)} ago` })),
      glyph('more', 'row__chev'));
    const body = h('div', { class: 'card__body stack', id: bodyId });
    body.hidden = true;
    if (item.detail) {
      body.append(item.kind === 'dialog'
        ? h('pre', { class: 'snippet' }, ...dialogLines(item.detail).map((l) => (l.rule
          ? h('span', { class: 'snippet__rule', 'aria-hidden': 'true' })
          : h('span', { class: 'snippet__l', text: l.text }))))
        : h('p', { class: 't-body detail', text: item.detail }));
    }
    const el = h('article', { class: 'card' + (item.id === target ? ' item--target' : ''), id: `item-${item.id}` }, head, body);
    const lock = () => setLocked(el, true);
    const unlock = () => setLocked(el, false);
    head.addEventListener('click', () => {
      // A tap on the open one closes it, but not on a wide screen: its place is beside the list.
      if (openId === item.id && !wide.matches) { openOnly(null); shut = true; return; }
      // The item above may close: the line that was tapped stays under the finger.
      const top = head.getBoundingClientRect().top;
      openOnly(item.id);
      scrollBy(0, head.getBoundingClientRect().top - top);
    });

    if (item.kind === 'turn' && item.actions.includes('session.reply')) {
      const box = h('textarea', { maxlength: '2000', placeholder: 'Your reply to this session', 'aria-label': 'Reply' });
      const send = h('button', { class: 'btn btn--primary', text: 'Send' });
      send.addEventListener('click', async () => {
        const text = box.value.trim();
        if (!text) { note.textContent = 'Type a reply first.'; return; }
        lock();
        const n = await post({ id: item.id, code: item.code, action: 'session.reply', text }, note);
        if (n) sent.set(item.id, { n, text: note.textContent, at: relayNow || Date.now() }); else unlock();
      });
      body.append(box, send);
    } else if (item.actions.length) {
      const buttons = item.actions.filter((a) => LABEL[a]).map((action, n) => {
        const b = h('button', { class: n === 0 ? 'btn btn--primary' : 'btn', text: LABEL[action] });
        b.addEventListener('click', async () => {
          lock();
          note.textContent = `Sending ${LABEL[action].toLowerCase()}`;
          const n = await post({ id: item.id, action, code: item.code }, note);
          if (n) sent.set(item.id, { n, text: note.textContent, at: relayNow || Date.now() }); else unlock();
        });
        return b;
      });
      body.append(h('div', { class: 'choices' }, ...buttons));
    } else if (item.kind === 'dialog') {
      body.append(h('p', { class: 't-meta', text: 'This dialog has a shape the laptop cannot read safely, so it is answered at the Mac only.' }));
    }
    body.append(note);
    if (item.kind === 'bead') body.append(h('div', { class: 'card__proj' }));
    if (sent.has(item.id)) { lock(); note.textContent = sent.get(item.id).text; }
    return el;
  }

  // Notices sit apart from what needs you.
  function renderNotices(data) {
    const box = $('notices');
    const notices = (data.items || []).filter(isNotice);
    show('noticesSect', notices.length > 0);
    $('noticeCount').textContent = notices.length ? String(notices.length) : '';
    for (const [id, s] of cleared) {
      const r = s.n && resultOf(data, s.n);
      if (!notices.some((i) => i.id === id)) cleared.delete(id);
      else if (r && !r.ok) cleared.set(id, { n: 0, text: `Not cleared: ${r.error || r.status}.` });
      else if (s.n && !r && data.now - s.at > ANSWER_LIFE) cleared.set(id, { n: 0, text: NO_RESULT });
    }
    // A row that did not change is kept as it is, so a tap that lands during a refresh is not lost.
    const old = new Map([...box.children].map((el) => [el.id, el]));
    box.replaceChildren(...notices.map((i) => {
      const said = `${i.detail ? `${i.detail} · ` : ''}${ago(i.created, data.now)} ago`, sig = JSON.stringify([i.title, said, i.actions, cleared.get(i.id)]);
      const was = old.get(`item-${i.id}`);
      if (was && was.dataset.sig === sig) return was;
      const el = noticeRow(i, said);
      el.dataset.sig = sig;
      return el;
    }));
  }
  const cleared = new Map(); // notice id -> { n, at, text }: the counter of a Clear on its way, 0 once it is over
  function noticeRow(i, said) {
    const note = h('span', { class: 't-meta note projrow__note', text: (cleared.get(i.id) || {}).text || '' });
    const row = h('div', { class: 'row siderow', id: `item-${i.id}` },
      h('span', { class: 'cell' },
        h('span', { class: 'cell__l1' }, h('span', { class: 'row__n', text: i.title })),
        h('span', { class: 'cell__l2', text: said })));
    if ((i.actions || []).includes('item.clear')) {
      const btn = h('button', { class: 'btn', text: 'Clear', 'aria-label': `Clear: ${i.title}` });
      btn.disabled = !!(cleared.get(i.id) || {}).n;
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        const n = await post({ id: i.id, action: 'item.clear', code: i.code }, note);
        cleared.set(i.id, { n, at: relayNow || Date.now(), text: note.textContent });
        if (!n) btn.disabled = false;
      });
      row.append(btn);
    }
    row.append(note);
    return row;
  }

  // Puts the cards in the box in this order and moves only those that must move: an element that is
  // taken out and put back loses the focus, and with it the keyboard.
  function place(box, cards) {
    const had = document.activeElement;
    for (const el of [...box.children]) if (!cards.includes(el)) el.remove();
    let at = box.firstElementChild;
    for (const el of cards) {
      if (el === at) at = at.nextElementSibling; else box.insertBefore(el, at);
    }
    if (had && had !== document.activeElement && box.contains(had)) had.focus({ preventScroll: true });
  }

  // One item is open: the push target (once for each link), else the open one, else the first. When
  // an answer is done and its item left, it is the next one that can be answered. While a reply box
  // holds text nothing opens by itself.
  function chooseOpen(data, items, target, was) {
    const linked = !scrolled && items.some((i) => i.id === target);
    if (shut && !linked && !wide.matches) { openOnly(null); return; }
    let id = openItem(items, linked ? target : '', openId);
    if (id !== openId && !linked) {
      const cards = [...$('items').querySelectorAll(':scope > .card')];
      if (rendered && !wide.matches && [$('nudgeText'), ...$('items').querySelectorAll('textarea')].some((box) => box.value)) id = null;
      else if (sent.has(openId) && (sent.get(openId).done || resultOf(data, sent.get(openId).n)?.ok)) {
        const after = was.slice(was.indexOf(`item-${openId}`) + 1);
        const can = cards.filter(canAnswer);
        const next = can.find((el) => after.includes(el.id)) || can[0];
        if (next) id = next.id.slice('item-'.length);
      }
    }
    const changed = id !== openId;
    openOnly(id);
    if (changed && id && rendered) holdOneSecond($(`item-${id}`));
    if (linked) { scrolled = true; setTimeout(() => $(`item-${target}`)?.querySelector('.ask').scrollIntoView({ block: 'start' }), 50); }
  }

  // Cards are kept by id between refreshes, so a reply being typed is not lost.
  function renderItems(data) {
    const box = $('items');
    // A sent answer with no result after 10 minutes frees its card. A finished one stays as it is.
    for (const [id, s] of sent) {
      if (s.done || resultOf(data, s.n) || data.now - s.at <= ANSWER_LIFE) continue;
      sent.delete(id);
      const el = $(`item-${id}`);
      if (!el) continue;
      el.querySelector('.note').textContent = NO_RESULT;
      setLocked(el, false);
    }
    const items = (data.items || []).filter((i) => !isNotice(i));
    $('needCount').textContent = items.length ? String(items.length) : '';
    box.classList.toggle('items--some', items.length > 0);
    if (!items.length) {
      openId = null; shut = false;
      const working = (data.agents || []).filter((a) => a.status === 'working').length;
      box.replaceChildren(blank('You are done here', working
        ? `${working} session${working === 1 ? ' is' : 's are'} working. A push arrives when one of them needs you.`
        : 'A push arrives when a session or a LaunchBox run needs you.'));
      return;
    }
    const target = decodeURIComponent((location.hash.match(/item=([^&]+)/) || [])[1] || '');
    const keep = new Map([...box.querySelectorAll(':scope > .card')].map((c) => [c.id, c]));
    box.style.setProperty('--n', String(items.length)); // the rows of the list on a wide screen
    place(box, items.map((item) => keep.get(`item-${item.id}`) || card(item, data.now, target)));
    for (const item of items) renderCardProject(item, data);
    // An answer the broker refused unlocks its card and says why; one it carried out says so.
    for (const [id, s] of sent) {
      const r = resultOf(data, s.n);
      const el = $(`item-${id}`);
      if (!r || !el) continue;
      const note = el.querySelector('.note');
      if (r.ok) { note.textContent = `Done at ${hm(r.at)}.`; s.text = note.textContent; s.done = true; continue; }
      note.textContent = `Not done: ${localTimes(r.error, data.now) || `the laptop answered ${r.status}`}.`;
      setLocked(el, false);
      sent.delete(id);
    }
    chooseOpen(data, items, target, [...keep.keys()]);
  }

  // ---- sessions, projects, nudge -----------------------------------------------------------
  const SESSION = { idle: ['muted', 'Idle'], working: ['info', 'Working'], blocked: ['warn', 'Blocked'], done: ['ok', 'Done'] };
  function renderSessions(data) {
    const box = $('sessions');
    const agents = data.agents || [];
    $('sessCount').textContent = agents.length ? String(agents.length) : '';
    if (!agents.length) {
      box.replaceChildren(blank('No session in your folders', 'Sessions opened in herdr inside the profile folders show here.'));
      return;
    }
    const c = h('div', { class: 'card' });
    for (const a of agents) {
      const [cls, word] = SESSION[a.status] || ['muted', 'Unknown'];
      c.append(h('div', { class: 'row siderow' },
        h('span', { class: 'cell' },
          h('span', { class: 'cell__l1' }, h('span', { class: 'row__n', text: a.name || a.folder })),
          h('span', { class: 'cell__l2' }, h('span', { class: 'mono', text: a.id }), ` · ${a.name && a.name !== a.folder ? `${a.folder} · ` : ''}for ${ago(a.sinceMs, data.now)}`)),
        stateEl(cls, word)));
    }
    box.replaceChildren(c);
  }

  const PROJECT = { active: ['ok', 'Active'], paused: ['muted', 'Paused'], pending: ['muted', 'Pending'], error: ['bad', 'Error'] };

  // ---- project rows: Hold and Lift hold -----------------------------------------------------
  // A hold stops new beads only; a bead that is running goes on, so a held row keeps its counts.
  // Rows are rebuilt with every snapshot, so what this page did to a project is kept here, by id.
  const ARMED = 'Hold: only the Mac can lift it';
  const projSent = new Map(); // project id -> { n, at }: the counter of an answer on its way
  const projNote = new Map(); // project id -> { text, at }: the last line said about it
  const setProjNote = (id, text) => projNote.set(id, { text, at: relayNow || Date.now() });
  let armed = null;           // { id, key, timer }: a one-way Hold or a Stop waiting for its second tap
  const armedButtons = (key) => [...document.querySelectorAll('button[data-arm]')].filter((b) => b.dataset.arm === key);
  const disarm = () => {
    if (!armed) return;
    clearTimeout(armed.timer);
    for (const b of armedButtons(armed.key)) b.textContent = b.dataset.word;
    armed = null;
  };
  // A tap on any other button takes the armed one back.
  document.addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest('button') : null;
    if (armed && b && b.dataset.arm !== armed.key) disarm();
  }, true);
  const since = (iso, now) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    if (d.toDateString() === new Date(now || Date.now()).toDateString()) return hm(d.getTime());
    return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${hm(d.getTime())}`;
  };

  // LaunchBox writes its times in UTC ("on hold since 2026-12-18T20:24:00.000Z"). A refusal shows
  // them in the phone's own time, the way the row does.
  const localTimes = (text, now) => String(text || '').replace(/\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z/g, (iso) => since(iso, now));

  // A button that sends one answer about a project. `warn`: it takes a second tap, and this is what it
  // says after the first. The same Hold can be on the project's row and on a card.
  function projectButton(p, { key, word, warn = '', body }, note) {
    const btn = h('button', { class: 'btn', text: warn && armed && armed.key === key ? warn : word, 'data-arm': key, 'data-word': word, 'data-taps': warn ? '2' : '1' });
    if (projSent.has(p.id)) { btn.disabled = true; btn.dataset.sent = ''; }
    btn.addEventListener('click', async () => {
      if (warn && !(armed && armed.key === key)) {
        disarm();
        armed = { id: p.id, key, timer: setTimeout(disarm, 6000) };
        for (const b of armedButtons(key)) b.textContent = warn;
        return;
      }
      disarm();
      btn.disabled = true;
      btn.dataset.sent = '';
      const n = await post(body, note);
      setProjNote(p.id, note.textContent);
      if (n) projSent.set(p.id, { n, at: relayNow || Date.now() }); else { btn.disabled = false; delete btn.dataset.sent; }
    });
    return btn;
  }
  const isHeld = (p) => typeof p.heldAt === 'string' && p.heldAt !== '';
  // The one of Hold and Lift hold that the phone may do now, or null.
  function holdButton(p, note) {
    // The hold time goes back exactly as it came: the laptop compares the two strings.
    if (isHeld(p)) return p.phoneMayUnhold === true ? projectButton(p, { key: `lift ${p.id}`, word: 'Lift hold', body: { action: 'project.unhold', projectId: p.id, heldAt: p.heldAt } }, note) : null;
    if (p.state !== 'active' && p.state !== 'error') return null;
    // Only the Mac could lift it: then it takes a second tap.
    return projectButton(p, { key: `hold ${p.id}`, word: 'Hold', warn: p.phoneMayUnhold === true ? '' : ARMED, body: { action: 'project.hold', projectId: p.id, heldAt: null } }, note);
  }
  const projectSig = (p, data) => JSON.stringify([p, p.heldAt ? since(p.heldAt, data.now) : '', (projNote.get(p.id) || {}).text || '', projSent.has(p.id), armed && armed.id === p.id ? armed.key : '']);

  // On a handed-back card: the Hold of its project, or why a retry would be refused.
  function renderCardProject(item, data) {
    const el = $(`item-${item.id}`), box = el && el.querySelector('.card__proj');
    if (!box) return;
    const p = item.projectId && (data.projects || []).find((x) => x.id === item.projectId);
    const sig = p ? projectSig(p, data) : '';
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    if (!p) { box.replaceChildren(); return; }
    const note = h('span', { class: 't-meta projnote', text: (projNote.get(p.id) || {}).text || '' });
    const btn = holdButton(p, note);
    box.replaceChildren(h('span', { class: 't-meta', text: isHeld(p)
      ? `${p.name} is on hold: nothing starts there.${btn ? '' : ' Lift the hold at the Mac.'}`
      : btn ? `Hold ${p.name}: nothing new starts there.` : `${p.name} is ${((PROJECT[p.state] || [])[1] || p.state || 'unknown').toLowerCase()}.` }), ...(btn ? [btn] : []), note);
    setOff(el);
  }

  // The beads that still run in a held project, each with its Stop.
  function stopRows(p, note) {
    return (p.runs || []).map((r) => h('div', { class: 'stoprow' },
      h('span', { class: 't-meta stoprow__t', text: r.title }),
      r.stopping ? stateEl('info', 'Stopping')
        : projectButton(p, { key: `stop ${r.id}`, word: 'Stop', warn: 'Stop: tap again', body: { action: 'project.stop', projectId: p.id, runId: r.id, heldAt: p.heldAt } }, note)));
  }

  function projectRow(p, data) {
    const held = isHeld(p);
    const [cls, word] = held ? ['warn', `Held since ${since(p.heldAt, data.now)}`] : (PROJECT[p.state] || ['muted', p.state || 'Unknown']);
    const note = h('span', { class: 't-meta note projrow__note', text: (projNote.get(p.id) || {}).text || '' });
    const side = h('span', { class: 'projrow__side' }, stateEl(cls, word));
    const btn = holdButton(p, note);
    if (btn) side.append(btn); else if (held) side.append(h('span', { class: 't-meta', text: 'Lift at the Mac' }));
    const running = `${p.running} ${held && p.running > 0 ? 'still running' : 'running'}`;
    return h('div', { class: 'row siderow projrow', id: `proj-${p.id}` },
      h('span', { class: 'cell' },
        h('span', { class: 'cell__l1' }, h('span', { class: 'row__n', text: p.name })),
        // Two parts, so a narrow row breaks after the dot and not inside a count.
        h('span', { class: 'cell__l2' }, h('span', { class: 'mono projrow__n', text: `${running} · ` }), h('span', { class: 'mono projrow__n', text: `${p.ready} ready` }))),
      side, ...stopRows(p, note), note);
  }
  // How each answer about a project ended, worked out before the cards and the rows are drawn: both
  // say it. A line older than 10 minutes goes; a sent answer with no result by then frees its buttons.
  function settleProjects(data) {
    for (const [id, n] of projNote) if (data.now - n.at > ANSWER_LIFE) projNote.delete(id);
    for (const [id, s] of projSent) {
      const r = resultOf(data, s.n);
      if (!r && data.now - s.at <= ANSWER_LIFE) continue;
      projSent.delete(id);
      setProjNote(id, !r ? NO_RESULT : r.ok ? `Done at ${hm(r.at)}.` : `Not done: ${localTimes(r.error, data.now) || `the laptop answered ${r.status}`}.`);
    }
  }
  function renderProjects(data) {
    const box = $('projects');
    const projects = data.projects || [];
    $('projCount').textContent = projects.length ? String(projects.length) : '';
    if (!projects.length) box.replaceChildren(data.launchbox === 'off'
      ? blank('LaunchBox is not on this Mac', 'Projects show here once LaunchBox is installed there. Your sessions work without it.')
      : blank('No LaunchBox project in your folders', 'Projects registered in LaunchBox inside the profile folders show here.'));
    else {
      const c = h('div', { class: 'card' });
      // A row that did not change is kept as it is, so a tap that lands during a refresh is not lost.
      const old = new Map([...box.querySelectorAll('.projrow')].map((el) => [el.id, el]));
      for (const p of projects) {
        const sig = projectSig(p, data);
        const was = old.get(`proj-${p.id}`);
        const el = was && was.dataset.sig === sig ? was : projectRow(p, data);
        el.dataset.sig = sig;
        c.append(el);
      }
      box.replaceChildren(c);
    }
    const waiting = data.waiting || [];
    show('waitingSect', waiting.length > 0);
    $('waitCount').textContent = waiting.length ? String(waiting.length) : '';
    $('waiting').replaceChildren(...waiting.map((w) => h('div', { class: 'row' },
      h('span', { class: 'cell' },
        h('span', { class: 'cell__l1' }, h('span', { class: 'row__n', text: w.title })),
        h('span', { class: 'cell__l2' }, h('span', { class: 'mono', text: w.branch }), ` · ${w.projectName}`)))));
  }

  // The two cards have the colour of the sky at the phone's own hour.
  function paintCards() {
    const now = new Date(), style = getComputedStyle(document.documentElement);
    const tokens = Object.fromEntries([0, 1, 2, 3, 4, 5].map((n) => [`--sky-${n}`, style.getPropertyValue(`--sky-${n}`).trim()]));
    const { b, f } = hourColours(tokens, now.getHours() + now.getMinutes() / 60);
    for (const el of document.querySelectorAll('#overview .over__t')) { el.style.setProperty('--b', b); el.style.setProperty('--f', f); }
  }

  // The first look: the headline says how much waits for you, the cards what runs and what is used.
  function renderOverview(data) {
    const need = (data.items || []).filter((i) => !isNotice(i)).length;
    const said = headline(need);
    // The count is an element of its own. "Nothing needs you" has no number: the 0 stays, not shown.
    $('overNeed').textContent = String(need);
    $('overNeed').hidden = !need;
    $('leadText').textContent = need ? said.slice(String(need).length) : said;
    const working = (data.agents || []).filter((a) => a.status === 'working').length;
    $('overWork').textContent = String(working);
    $('overWorkWord').textContent = working === 1 ? 'session' : 'sessions';
    // While LaunchBox cannot be reached, the snapshot still holds the last numbers read from it.
    const down = data.launchbox === 'down';
    const running = (data.projects || []).reduce((n, p) => n + (p.running || 0), 0);
    $('overRun').textContent = down ? '–' : String(running);
    $('overRunWord').textContent = !down && running === 1 ? 'bead' : 'beads';
    const u = down ? null : data.usage;
    const meter = (name, pct) => {
      const known = Number.isFinite(pct);
      const bar = h('i'); bar.style.width = `${known ? Math.max(0, Math.min(100, pct)) : 0}%`;
      return h('div', {}, h('div', { class: 'use__l' }, name, h('span', { class: 'mono', text: known ? `${pct}%` : 'unknown' })),
        h('div', { class: 'use__b' }, bar));
    };
    $('usage').replaceChildren(...(u ? [meter('5 hours', u.fiveHour), meter('This week', u.sevenDay)] : [h('div', { class: 'use__l', text: data.launchbox === 'off' ? 'Needs LaunchBox' : 'Not known now' })]));
    paintCards();
  }

  function renderNudge(data) {
    const sel = $('nudgeTarget');
    const open = (data.agents || []).filter((a) => a.status === 'idle' || a.status === 'done');
    for (const a of data.agents || []) agentSeqs.set(a.id, a.seq);
    const r = nudgeN && resultOf(data, nudgeN);
    if (r) { $('nudgeNote').textContent = r.ok ? `Delivered to the session at ${hm(r.at)}.` : `Not delivered: ${r.error || r.status}.`; nudgeN = 0; }
    const want = sel.value, typed = !!$('nudgeText').value;
    const opts = open.map((a) => h('option', { value: a.id, text: `${a.name || a.folder} (${a.id}, ${a.status})` }));
    // A reply being typed stays with its session, also when that one gets busy or closes: it must not go to another.
    const there = open.some((a) => a.id === want), keep = typed && !!want && !there;
    if (keep) {
      const a = (data.agents || []).find((x) => x.id === want), off = a ? 'busy' : 'closed';
      opts.unshift(h('option', { value: want, text: a ? `${a.name || a.folder} (${want}, busy)` : `${want} (closed)`, 'data-off': off }));
    }
    sel.replaceChildren(...opts);
    if (keep || there) sel.value = want;
    // With nobody to write to there is no form, unless a reply is in it.
    const form = open.length > 0 || typed;
    show('nudgeForm', form); show('nudgeBusy', !form);
    $('nudgeBusy').textContent = form ? '' : (data.agents || []).length
      ? 'Every session is busy. You can write to one when it is idle or done.'
      : 'No session is open in your folders. You can write to one when it is idle or done.';
    nudgeReady();
  }
  // The send button is off, and says why, while the chosen session cannot take a reply.
  let nudging = false; // a reply is on its way to the relay
  function nudgeReady() {
    const to = $('nudgeTarget').selectedOptions[0], off = to ? to.dataset.off : 'none';
    $('nudgeSend').disabled = nudging || !!off;
    $('nudgeSend').textContent = !off ? 'Send the reply' : to ? `That session is ${off}` : 'No session is idle';
  }

  // ---- closed items, mute, warnings --------------------------------------------------------
  const DONE = { 'dialog.allow': 'Allowed', 'dialog.deny': 'Denied', 'session.reply': 'Replied', 'bead.retry': 'Retried', 'bead.skip': 'Skipped', 'run.stop': 'Stopped', 'item.clear': 'Cleared' };
  const CLOSED = {
    answered: (i) => ['ok', DONE[i.answer] ? `${DONE[i.answer]} from the phone` : 'Answered'],
    desk: () => ['muted', 'Answered at the desk'],
    changed: () => ['warn', 'Changed before your answer: nothing was sent'],
    expired: () => ['muted', 'Expired after a day'],
    replaced: () => ['muted', 'Replaced by a newer one'],
  };
  function renderRecent(data) {
    const recent = data.recent || [];
    show('recentSect', recent.length > 0);
    $('recent').replaceChildren(...recent.map((i) => {
      const [cls, word] = (CLOSED[i.state] || (() => ['muted', i.state]))(i);
      return h('div', { class: 'row siderow' },
        h('span', { class: 'cell' },
          h('span', { class: 'cell__l1' }, h('span', { class: 'row__n', text: i.title })),
          h('span', { class: 'cell__l2' }, stateEl(cls, word))),
        h('span', { class: 't-meta mono', text: i.closedAt ? hm(i.closedAt) : '' }));
    }));
  }

  function renderMute(data) {
    const now = data.now || Date.now();
    $('muteState').textContent = data.hold
      ? 'On hold: no pushes, and LaunchBox starts no new bead. Resume pushes here; LaunchBox resumes from the laptop.'
      : data.muteUntil && data.muteUntil > now ? `Pushes are muted until ${hm(data.muteUntil)}. Items still show here.`
        : 'Pushes are on.';
    const quiet = !!data.hold || !!(data.muteUntil && data.muteUntil > now);
    show('muteChoices', !quiet); show('muteResume', quiet);
    if (!data.hold && data.launchboxPause && data.launchboxPause !== 'off') {
      $('muteState').textContent += ` LaunchBox is paused (${data.launchboxPause}): it starts no new bead until it is resumed at the Mac.`;
    }
  }

  function renderWarnings(data) {
    const parts = [];
    if (data.herdr === 'down') parts.push('herdr cannot be reached on the laptop: sessions are not watched and no key can be sent.');
    if (data.launchbox === 'down') parts.push('LaunchBox cannot be reached on the laptop: beads and runs are not watched.');
    if (data.pushFailingSince) parts.push(`Pushes are failing since ${hm(data.pushFailingSince)}: ${data.pushError || 'unknown error'}. The laptop keeps trying; items still show here.`);
    $('watchText').textContent = parts.join(' ');
    show('watchAlert', parts.length > 0);
  }

  // Why a snapshot was not used, in the owner's words, by the reason word of seal.js.
  const MISMATCH = 'This phone\'s key no longer matches the laptop. Pair again: run frontdesk pair on the laptop.';
  const REFUSED = {
    counter: ['warn', 'Old report', 'The relay sent an older report than one this phone already showed. It was not used.'],
    shape: ['bad', 'Not read', 'The relay sent something that is not a sealed report. It was not used.'],
    version: ['bad', 'Not read', 'The laptop seals in a way this page cannot read. Upload the current page to its host.'],
    pairing: ['bad', 'Key mismatch', MISMATCH],
    seal: ['bad', 'Key mismatch', MISMATCH],
  };
  function refused(reason) {
    const [cls, word, text] = REFUSED[reason] || REFUSED.shape;
    if (reason === 'pairing' || reason === 'seal') toPair();
    else view(rendered ? 'mainView' : '');
    conn(cls, word); banner(text);
  }

  const OLDEST = 1; // the lowest shape of a report that this page can show (SHAPE in src/broker.mjs)
  async function refresh() {
    if (busy || joining) return; busy = true;
    const at = gen;
    try {
      if (!token || !session) { toPair(); return; }
      const res = await api('GET', '/api/state');
      if (at !== gen) return;
      if (res.status === 401) {
        if (!session.opened) {
          await forget();
          toPair('The laptop cancelled this pairing. Run frontdesk pair again and use the new code.');
        } else {
          token = ''; localStorage.removeItem(KEY); clearPage();
          toPair('This phone is no longer paired. Run frontdesk pair on the laptop for a new code.');
        }
        return;
      }
      if (res.status === 429) { view(rendered ? 'mainView' : ''); conn('warn', 'Waiting'); banner('The relay is taking no more requests for a moment. This page will try again shortly.'); return; }
      if (!res.ok) throw new Error(`the relay answered ${res.status}`);
      const state = await res.json();
      lastOk = Date.now();
      // Nothing of the laptop shows before the owner has compared the letters.
      if (!session.rec.matched) { toLetters(); return; }
      if (!state.sealed) {
        if (!session.opened) { toLetters(); return; }
        view(rendered ? 'mainView' : ''); conn('bad', 'Laptop offline');
        banner('The relay holds no report from the laptop. Start the broker there with: frontdesk run');
        return;
      }
      const seen = (await read('counters'))?.snapshot || 0;
      // The same snapshot is read many times, so an equal counter opens; a lower one does not.
      const o = await open(session.keys.toPhone, { dir: 'to-phone', pid: session.keys.pid, last: seen, allowEqual: true }, state.sealed);
      if (at !== gen) return;
      if (!o.ok) {
        // Until the first one opens, the relay may still hold a report sealed for an earlier pairing.
        if (!session.opened) toLetters(); else refused(o.reason);
        return;
      }
      await count((c) => ({ ...c, snapshot: Math.max(c.snapshot, o.n) }));
      if (at !== gen) return;
      session.opened = true;
      const data = { ...o.value, now: state.now || Date.now() };
      // One page serves several people, and each Mac is updated on its own.
      if ((data.shape ?? 1) < OLDEST) {
        clearPage(); view(''); conn('warn', 'Update needed');
        banner('Frontdesk on your Mac is older than this page. On the Mac, in the frontdesk folder, run: node bin/frontdesk.mjs update');
        return;
      }
      if (!(Date.now() - data.laptopAt <= OFFLINE_MS)) {
        conn('bad', 'Laptop offline');
        banner(`The laptop has not reported since ${hm(data.laptopAt)}. What you see may be out of date; answers wait at the relay until it is back.`);
      } else {
        conn('ok', `Live ${hms(lastOk)}`);
        show('alert', false);
      }
      relayNow = data.now;
      renderWarnings(data); renderOverview(data); settleProjects(data); renderItems(data); renderNotices(data); renderSessions(data); renderNudge(data);
      renderProjects(data); renderMute(data); renderRecent(data); renderPages(data);
      rendered = true;
      view('mainView');
    } catch {
      if (at !== gen) return;
      if (session && !session.opened) toLetters(); else view(rendered ? 'mainView' : '');
      conn('bad', 'Offline');
      banner(`The relay cannot be reached${lastOk ? `. The last update was at ${hms(lastOk)}` : ''}. This page tries again every 5 seconds.`);
    } finally { busy = false; }
  }

  $('nudgeSend').addEventListener('click', async () => {
    const text = $('nudgeText').value.trim();
    const agentId = $('nudgeTarget').value;
    if (!agentId) { $('nudgeNote').textContent = 'Pick a session first.'; return; }
    if (!text) { $('nudgeNote').textContent = 'Type a reply first.'; return; }
    // The keyboard goes first. While the box has the focus, iOS keeps its own word suggestion
    // painted over an emptied box, and scrolls to hold the box in view as the rows above change.
    $('nudgeText').blur();
    setTimeout(() => $('nudgeNote').scrollIntoView({ block: 'center' }), 350); // once the keyboard is down
    nudging = true; nudgeReady();
    const n = await post({ action: 'session.reply', agentId, agentSeq: agentSeqs.get(agentId), text }, $('nudgeNote'));
    if (n) { nudgeN = n; $('nudgeText').value = ''; }
    nudging = false; nudgeReady();
  });
  $('nudgeTarget').addEventListener('change', nudgeReady);

  const untilSeven = () => {
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 7, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    return Math.min(1440, Math.max(1, Math.ceil((next - now) / 60000)));
  };
  const mute = async (body, note = $('muteNote')) => { if (await post(body, note)) setTimeout(refresh, 1500); };
  $('muteHour').addEventListener('click', () => mute({ action: 'policy.mute', minutes: 60 }));
  $('muteMorning').addEventListener('click', () => mute({ action: 'policy.mute', minutes: untilSeven() }));
  $('muteResume').addEventListener('click', () => mute({ action: 'policy.resume' }));
  $('muteLineResume').addEventListener('click', () => mute({ action: 'policy.resume' }, $('muteLineNote')));

  // The phone's side of pairing, in this order and no other: the code, then the token and the
  // laptop's commitment, then this phone's keys, then its public key sent, then what the laptop
  // revealed checked against the commitment, then the letters.
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const AGAIN = 'Run frontdesk pair again and use the new code.';
  async function join(code) {
    const note = (text) => { $('pairNote').textContent = text; };
    let res;
    try { res = await api('POST', '/api/pair', { code }, { bearer: '' }); } catch { note('The relay cannot be reached.'); return; }
    if (res.status === 410) { note('That code is used or expired. Get a new one on the laptop: frontdesk pair'); return; }
    if (res.status === 429) { note('Too many tries. Try again shortly.'); return; }
    if (!res.ok) { note('Wrong code. Five wrong tries cancel the code.'); return; }
    const first = await res.json();
    await forget(); // the relay has given a new token, so an earlier pairing is over

    const mine = await makeKeyPair({ extractable: false });
    const phonePublic = await exportPublic(mine.publicKey);
    const keyed = await api('POST', '/api/pair/key', { pub: phonePublic }, { bearer: first.token });
    if (!keyed.ok) { note(`The pairing did not go on. ${AGAIN}`); return; }

    note('Waiting for the Mac.');
    let shown = null;
    for (const end = Date.now() + PAIR_WAIT_MS; !shown && Date.now() < end;) {
      try {
        const r = await api('GET', '/api/pair/reveal?wait=25000', undefined, { bearer: first.token, signal: AbortSignal.timeout(35_000) });
        if (r.status === 401) { note(`The laptop cancelled this pairing. ${AGAIN}`); return; }
        const body = r.ok ? await r.json() : null;
        if (body?.pub && body?.nonce) shown = body;
      } catch { /* a locked screen or a lost network: ask again */ }
      if (!shown) await sleep(1000);
    }
    if (!shown) { note(`The Mac did not answer within 10 minutes. ${AGAIN}`); return; }
    if (await commitment(shown.pub, shown.nonce) !== first.commit) {
      note(`The pairing was changed on the way: the laptop's key is not the one it promised. Nothing was paired. ${AGAIN}`);
      return;
    }

    const rec = { privateKey: mine.privateKey, phonePublic, laptopPublic: shown.pub, matched: false };
    const made = await makeSession(rec);
    await stored('readwrite', (kv) => { kv.put(rec, 'pairing'); kv.put({ snapshot: 0, answer: 0 }, 'counters'); });
    session = made;
    token = first.token; localStorage.setItem(KEY, token);
    history.replaceState(null, '', location.pathname);
    note(''); $('pairCode').value = '';
    toLetters();
  }
  async function pair() {
    const code = $('pairCode').value.replace(/\s+/g, '');
    if (!/^(\d{8}|\d{6})$/.test(code)) { $('pairNote').textContent = 'The code has 8 digits.'; return; }
    joining = true; $('pairBtn').disabled = true; $('pairNote').textContent = 'Pairing';
    try { await join(code); }
    catch { $('pairNote').textContent = `The pairing did not finish. ${AGAIN}`; }
    joining = false; $('pairBtn').disabled = false;
  }
  $('pairBtn').addEventListener('click', pair);

  $('theyMatch').addEventListener('click', async () => {
    if (!session) return;
    const rec = { ...session.rec, matched: true };
    await stored('readwrite', (kv) => { kv.put(rec, 'pairing'); });
    session.rec = rec;
    toLetters();
    refresh();
  });
  // A relay that swapped keys could go on showing forged data: the pairing goes at once.
  const drop = async (message) => { await forget(); mayPair = linked || homeScreen; toPair(message); };
  $('theyDiffer').addEventListener('click', () => drop('Unpaired, and nothing was kept. The letters differed, so answer N on the laptop.'));
  $('unpair').addEventListener('click', () => drop('Unpaired. Nothing of this pairing is kept on the phone.'));

  const start = async () => {
    linked = !!linkCode();
    const rec = await read('pairing');
    if (rec) session = await makeSession(rec, await read('counters'));
    mayPair = linked || homeScreen || !!session;
    refresh();
    setInterval(() => { if (!document.hidden) refresh(); }, 5000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
    window.addEventListener('hashchange', () => {
      scrolled = false;
      if (location.hash.startsWith('#item=')) showPage('needs');
      if (linkCode()) { linked = mayPair = true; $('pairCode').value = ''; }
      refresh();
    });
  };
  // The host may let the phone keep this page for a year. The build in settings.json is always read
  // anew: another one there means this copy is old. It is replaced once; true: the new one loads.
  const older = async (build) => {
    const mine = document.querySelector('meta[name="build"]').content;
    if (!mine || !build || mine === build) return false;
    if (sessionStorage.getItem('frontdeskBuild') === build) { show('oldPage', true); return false; }
    sessionStorage.setItem('frontdeskBuild', build);
    await fetch(location.pathname, { cache: 'reload' }).catch(() => {});
    location.reload();
    return true;
  };
  // A page that cannot work says why, and calls nothing more.
  const cannot = (text) => { view('loadView'); conn('bad', 'Not set up'); $('pairBtn').disabled = true; banner(text); };
  if (!globalThis.crypto?.subtle) { cannot('This address cannot be used: sealing needs https.'); return; }
  // The relay is not this page's own origin: its address comes from settings.json beside the page.
  fetch('settings.json', { cache: 'no-store' })
    .then((res) => { if (!res.ok) throw new Error('settings.json answered ' + res.status); return res.json(); })
    .then(async (settings) => {
      if (!settings || typeof settings.relay !== 'string' || !/^https?:\/\/[^\s/]+\/?$/.test(settings.relay)) throw new Error('settings.json has no relay address');
      relay = settings.relay.replace(/\/+$/, '');
      $('origin').textContent = relay;
      if (await older(settings.build)) return;
      return start().catch(() => cannot('This phone\'s storage cannot be opened, so it cannot keep its keys.'));
    })
    .catch(() => cannot('This page cannot read settings.json, so it does not know where the relay is.'));
})();

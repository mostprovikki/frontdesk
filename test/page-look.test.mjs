// What the phone page must keep while its look changes. It reads the page's files as text, so it needs
// no browser; scripts/ui-check.mjs is the check in WebKit. Neither script is imported or run here.
// Run: node --test --test-reporter=spec test/page-look.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { headline, hourColours, dialogLines, openItem, isNotice, pageMarks } from '../relay/web/look.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const html = read('relay/web/index.html');
const app = read('relay/web/app.js');
const css = read('relay/web/system.css');
const uiCheck = read('scripts/ui-check.mjs');
const mutants = read('scripts/mutants.mjs');

test('a notice that can be cleared is still a notice; a card with any other action is not', () => {
  assert.equal(isNotice({ kind: 'note', actions: ['item.clear'] }), true);
  assert.equal(isNotice({ kind: 'run', actions: [] }), true);
  assert.equal(isNotice({ kind: 'bead', actions: ['bead.skip'] }), false);
  assert.equal(isNotice({ kind: 'bead', actions: ['item.clear', 'bead.skip'] }), false);
  assert.equal(isNotice({ kind: 'turn', actions: [] }), false);
});

test('every id that ui-check.mjs uses is in the page', () => {
  // '#item=...' and '#pair=...' are links, not ids.
  const used = [...new Set([...uiCheck.matchAll(/#([A-Za-z][\w-]*)(?![\w=-])/g)].map((m) => m[1]))];
  for (const id of ['items', 'pairCode', 'item-d1', 'proj-']) assert.ok(used.includes(id), `the search finds #${id} in ui-check.mjs`);
  const fixed = new Set([...html.matchAll(/\sid="([^"]+)"/g), ...app.matchAll(/\bid: '([^']+)'/g)].map((m) => m[1]));
  // app.js makes some ids from a name and an id of the laptop: id: `item-${item.id}`
  const made = [...app.matchAll(/\bid: `([\w-]+-)\$\{/g)].map((m) => m[1]);
  // ui-check.mjs makes some too: `#tab-${name}` reads as "tab-", the start of ids that index.html has.
  const starts = (id) => id.endsWith('-') && [...fixed].some((f) => f.startsWith(id));
  const gone = used.filter((id) => !fixed.has(id) && !starts(id) && !made.some((p) => id.startsWith(p)));
  assert.deepEqual(gone, [], 'ids that are in neither index.html nor app.js');
});

test('every find line of PAGE_MUTANTS is in its file exactly once', () => {
  const list = /const PAGE_MUTANTS = \[\n([\s\S]*?)\n\];/.exec(mutants)?.[1] ?? '';
  const string = String.raw`'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"`;
  const found = [...list.matchAll(new RegExp(String.raw`\bfile: (${string}),[\s\S]*?\bfind: (${string})`, 'g'))]
    .map((m) => m.slice(1).map((s) => s.slice(1, -1).replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c))));
  assert.ok(found.length > 0, 'PAGE_MUTANTS is found');
  assert.equal(found.length, list.match(/\{ name: /g).length, 'every mutant is read');
  for (const [file, find] of found) assert.equal(read(file).split(find).length - 1, 1, `${file}: ${find}`);
});

test('no hex colour is in index.html or app.js', () => {
  for (const [name, text] of [['index.html', html], ['app.js', app]]) {
    assert.deepEqual(text.match(/#[0-9A-Fa-f]{3,8}\b/g) || [], [], name);
  }
});

test('every font size of the page is on the closed list of ui-check.mjs', () => {
  const scale = [.../const scale = \[([^\]]*)\]/.exec(uiCheck)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(scale.includes('14.5px') && !scale.includes('14px'), 'the list is found');
  for (const [name, text] of [['index.html', html], ['app.js', app]]) {
    const sizes = [
      ...[...text.matchAll(/font-size\s*:\s*([^;}"'`]+)/g)].map((m) => m[1].trim()),
      ...[...text.matchAll(/fontSize\s*[=:]\s*['"`]([^'"`]+)/g)].map((m) => m[1].trim()),
      // font: 600 27px/1 var(--mono)   The size is the first length; font: inherit has none.
      ...[...text.matchAll(/\bfont\s*:\s*([^;}"'`]+)/g)].filter((m) => m[1].trim() !== 'inherit')
        .map((m) => /(?:^|\s)([\d.]+[a-z%]+)/.exec(m[1])?.[1] ?? m[1].trim()),
    ];
    if (name === 'index.html') assert.ok(sizes.length > 10, 'the sizes are found');
    assert.deepEqual([...new Set(sizes)].filter((s) => !scale.includes(s)), [], name);
  }
});

const TEXT = ['--ink', '--ink-2', '--ink-3', '--info', '--info-ink', '--bad', '--warn', '--warn-ink', '--ok', '--muted'];
const UNDER = ['--page', '--surface', '--surface-2', '--surface-3'];
const blocks = () => {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const block = (selector) => Object.fromEntries([...plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => m[1].trim() === selector)
    .flatMap((m) => [...m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)].map((t) => [t[1], t[2].trim()])));
  const light = block(':root'), dark = block('[data-theme="dark"]');
  for (const t of [...UNDER, '--ink']) assert.ok(light[t] && dark[t], `${t} is set in both themes`);
  return { light, dark };
};
const themes = () => {
  const { light, dark } = blocks();
  return { light, dark: { ...light, ...dark } };
};
const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
};

test('every text token has a contrast of 4.5 or more on the page and its surfaces, in both themes', () => {
  const low = [];
  for (const [theme, tokens] of Object.entries(themes())) {
    for (const t of [...TEXT, ...UNDER]) assert.match(tokens[t] ?? '', /^#[0-9A-Fa-f]{6}$/, `${theme} ${t} is a plain colour`);
    for (const t of TEXT) for (const u of UNDER) {
      const got = contrast(tokens[t], tokens[u]);
      const pair = `${theme} ${t} ${tokens[t]} on ${u} ${tokens[u]}`;
      if (got < 4.5) low.push(`${pair}: ${got.toFixed(2)}`);
    }
  }
  assert.deepEqual(low, []);
});

// Part 1 of phone.css in the LaunchBox v3 design, copied: the other repo is not there on another machine.
// The dark greys are the owner's choice of 2026-12-29, in place of the design's navy.
const MORNING = {
  light: {
    '--page': '#FFF3E6', '--surface': '#FFFFFF', '--surface-2': '#FFF9F2', '--surface-3': '#FBE7D1',
    '--ink': '#1D2740', '--ink-2': '#56607A', '--ink-3': '#56607A',
    '--line': '#F0DFCC', '--line-2': '#F6EADB', '--line-strong': '#CFC7C0', '--control-edge': '#A29FA4', '--line-dash': '#CFC7C0',
    '--info': '#2447B5', '--info-ink': '#1D3A97', '--info-wash': '#E9F2FA', '--info-edge': '#B9C8E6', '--info-ring': 'rgba(36,71,181,.30)',
    '--bad': '#B3263A', '--bad-wash': '#FDEBDD', '--bad-edge': '#E0A79F',
    '--warn': '#8A5200', '--warn-ink': '#8A5200', '--warn-wash': '#FDEFD3', '--warn-fill': '#8A5200', '--warn-edge': '#E6C489',
    '--ok': '#1C6B45', '--ok-wash': '#E4F1E6', '--ok-edge': '#A9CDB6',
    '--muted': '#56607A', '--muted-wash': '#FBE7D1', '--muted-edge': '#56607A',
    '--shadow-1': '0 10px 30px -14px rgba(120,72,20,.22),0 1px 2px rgba(120,72,20,.06)',
    '--alert': '#FFDDAE', '--alert-ink': '#1D2740', '--sun': '#FFC861',
    '--sky-0': '#16264A', '--sky-1': '#2F5480', '--sky-2': '#8FA9BE', '--sky-3': '#F5C893', '--sky-4': '#FFE2B0', '--sky-5': '#CBE4F4',
  },
  dark: {
    '--page': '#0E0E11', '--surface': '#17171B', '--surface-2': '#1D1D22', '--surface-3': '#27272E',
    '--ink': '#FBF1E4', '--ink-2': '#B4B4BC', '--ink-3': '#B4B4BC',
    '--line': '#2C2C33', '--line-2': '#232329', '--line-strong': '#4A4A54', '--control-edge': '#74747F', '--line-dash': '#4A4A54',
    '--info': '#9DB7FF', '--info-ink': '#B5C9FF', '--info-fill': '#9DB7FF', '--info-fill-hover': '#B5C9FF', '--on-fill': '#0E0E11',
    '--info-wash': '#22283A', '--info-edge': '#52669B', '--info-ring': 'rgba(157,183,255,.38)',
    '--bad': '#FF8E8E', '--bad-wash': '#35211F', '--bad-edge': '#8B4C57',
    '--warn': '#F5BE6B', '--warn-ink': '#F5BE6B', '--warn-wash': '#33291A', '--warn-fill': '#F5BE6B', '--warn-edge': '#7E6440',
    '--ok': '#74D6A0', '--ok-wash': '#1B3026', '--ok-edge': '#3F6F62',
    '--muted': '#B4B4BC', '--muted-wash': '#27272E', '--muted-edge': '#B4B4BC',
    '--shadow-1': '0 14px 34px -16px rgba(0,0,0,.6)',
    '--alert': '#3B2E22', '--alert-ink': '#FBF1E4', '--sun': '#FFD27A',
    '--sky-0': '#162444', '--sky-1': '#2A4871', '--sky-2': '#718A9F', '--sky-3': '#BFA17B', '--sky-4': '#C7B391', '--sky-5': '#9FB4C4',
  },
};

test('the page tokens are the Morning values', () => {
  // Each block by itself: a token that dark only gets from light does not count.
  const own = blocks();
  const plain = (v) => v?.replace(/\s*,\s*/g, ',');
  for (const [theme, want] of Object.entries(MORNING)) {
    const got = Object.fromEntries(Object.keys(want).map((name) => [name, plain(own[theme][name])]));
    assert.deepEqual(got, want, theme);
  }
});

test('the overview keeps its three numbers in order', () => {
  const numbers = [...html.matchAll(/<span\b[^>]*>/g)].map((m) => m[0])
    .filter((tag) => /class="[^"]*\bover__n\b/.test(tag)).map((tag) => /id="([^"]+)"/.exec(tag)?.[1]);
  assert.deepEqual(numbers, ['overNeed', 'overWork', 'overRun']);
  const lead = /<h2 class="lead">([\s\S]*?)<\/h2>/.exec(html)?.[1] ?? '';
  assert.match(lead, /id="overNeed"/, 'the count is inside the headline');
  // What needs the owner comes before the cards.
  const at = ['class="lead"', 'id="items"', 'id="overview"', 'id="overWork"', 'id="overRun"', 'id="usage"', 'id="noticesSect"']
    .map((what) => html.indexOf(what));
  assert.ok(at.every((n) => n > 0), `every part is there: ${at}`);
  assert.deepEqual(at, [...at].sort((a, b) => a - b), 'headline, items, overview, notices');
  assert.equal(html.match(/class="over__t"/g)?.length, 2, 'two cards');
});

// app.js needs a browser to load, so the functions that fill and paint the overview are taken out of
// its text and run on elements that hold only what they use.
const element = () => ({
  textContent: '', hidden: false, kids: [], style: { set: {}, setProperty(k, v) { this.set[k] = v; } },
  replaceChildren(...kids) { this.kids = kids; },
});
const words = (el) => (typeof el === 'string' ? el : [el.textContent, ...el.kids.map(words)].filter(Boolean).join(' '));
function overview({ hour = [8, 30], tokens = {} } = {}) {
  const own = (name) => {
    const text = new RegExp(String.raw`\n  function ${name}\([^)]*\) \{\n[\s\S]*?\n  \}\n`).exec(app)?.[0];
    assert.ok(text, `app.js has the function ${name}`);
    return text;
  };
  const els = {}, cards = [element(), element()];
  const $ = (id) => (els[id] ??= element());
  const h = (tag, attrs = {}, ...kids) => Object.assign(element(), { textContent: attrs.text ?? '', kids });
  const document = { documentElement: {}, querySelectorAll: (q) => (q === '#overview .over__t' ? cards : []) };
  const getComputedStyle = () => ({ getPropertyValue: (name) => ` ${tokens[name] ?? ''}` });
  const Clock = class { getHours() { return hour[0]; } getMinutes() { return hour[1]; } };
  const isNotice = (i) => !!i.notice;
  const renderOverview = new Function('$', 'h', 'headline', 'hourColours', 'isNotice', 'document', 'getComputedStyle', 'Date',
    `${own('paintCards')}${own('renderOverview')} return renderOverview;`)($, h, headline, hourColours, isNotice, document, getComputedStyle, Clock);
  return { els, cards, renderOverview };
}
const SKIES = Object.fromEntries(['light', 'dark'].map((t) => [t, Object.fromEntries(Object.entries(MORNING[t]).filter(([k]) => k.startsWith('--sky-')))]));
const DAY = {
  launchbox: 'ok', usage: { fiveHour: 46, sevenDay: 12 },
  items: [{}, { notice: true }, {}, {}],
  agents: [{ status: 'working' }, { status: 'idle' }], projects: [{ running: 1 }, { running: 1 }, {}],
};

test('the headline says in words how many things need the owner', () => {
  const o = overview({ tokens: SKIES.light });
  const said = (items) => {
    o.renderOverview({ ...DAY, items });
    const { overNeed, leadText } = o.els;
    return { count: overNeed.textContent, seen: (overNeed.hidden ? '' : overNeed.textContent) + leadText.textContent };
  };
  assert.deepEqual(said(DAY.items), { count: '3', seen: '3 things need you' });
  assert.deepEqual(said([{}]), { count: '1', seen: '1 thing needs you' });
  assert.deepEqual(said([]), { count: '0', seen: 'Nothing needs you' });
  assert.deepEqual(said(Array(12).fill({})), { count: '12', seen: '12 things need you' });
});

test('the two cards say what works now and how much of Claude is used', () => {
  const o = overview({ tokens: SKIES.light });
  o.renderOverview(DAY);
  assert.deepEqual([o.els.overWork.textContent, o.els.overWorkWord.textContent], ['1', 'session']);
  assert.deepEqual([o.els.overRun.textContent, o.els.overRunWord.textContent], ['2', 'beads']);
  assert.equal(words(o.els.usage), '5 hours 46% This week 12%');
  o.renderOverview({ ...DAY, usage: { fiveHour: null, sevenDay: 12 } });
  assert.equal(words(o.els.usage), '5 hours unknown This week 12%');
});

test('with LaunchBox not reachable the beads are a dash and the usage is not known', () => {
  const o = overview({ tokens: SKIES.light });
  // The laptop keeps the last projects and usage it read, so old numbers are still in the snapshot.
  o.renderOverview({ ...DAY, launchbox: 'down' });
  assert.deepEqual([o.els.overRun.textContent, o.els.overRunWord.textContent], ['–', 'beads']);
  assert.equal(words(o.els.usage), 'Not known now');
  assert.equal(o.els.overWork.textContent, '1', 'sessions do not come from LaunchBox');
  o.renderOverview({ ...DAY, usage: null });
  assert.equal(o.els.overRun.textContent, '2');
  assert.equal(words(o.els.usage), 'Not known now');
});

test('the cards are painted for the hour of the phone, with each report and each new theme', () => {
  for (const theme of ['light', 'dark']) {
    const o = overview({ hour: [8, 30], tokens: SKIES[theme] });
    o.renderOverview(DAY);
    const want = hourColours(SKIES[theme], 8.5);
    for (const card of o.cards) assert.deepEqual(card.style.set, { '--b': want.b, '--f': want.f }, theme);
  }
  const change = /const theme = \(\) => \{([\s\S]*?)\n  \};/.exec(app)?.[1] ?? '';
  assert.match(change, /dataset\.theme = [\s\S]*paintCards\(\);/, 'a new theme paints them, after it is set');
  assert.match(html, /\.over__t \{[^}]*background: var\(--b, [^}]*color: var\(--f, /, 'the card shows the two colours');
});

// The items part of app.js, run on a small DOM: only what that part uses. Like a browser, it takes
// the focus away from an element that leaves the page, also when it is put back at once.
class El {
  constructor(doc, tag) { Object.assign(this, { doc, tag, attrs: {}, dataset: {}, childNodes: [], parent: null, on: {}, style: { set: {}, setProperty(k, v) { this.set[k] = v; } }, own: '', value: '', disabled: false, className: '' }); }
  get id() { return this.attrs.id ?? ''; }
  get hidden() { return 'hidden' in this.attrs; }
  set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
  get classList() {
    return { toggle: (c, on) => { const all = new Set(this.className.split(' ').filter(Boolean)); if (on) all.add(c); else all.delete(c); this.className = [...all].join(' '); } };
  }
  get children() { return this.childNodes.filter((k) => k instanceof El); }
  get firstElementChild() { return this.children[0] ?? null; }
  get nextElementSibling() { const all = this.parent.children; return all[all.indexOf(this) + 1] ?? null; }
  get textContent() { return this.own + this.childNodes.map((k) => k.textContent ?? k).join(''); }
  set textContent(v) { this.replaceChildren(); this.own = String(v); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  contains(el) { for (let e = el; e; e = e.parent) if (e === this) return true; return false; }
  remove() {
    if (!this.parent) return;
    if (this.contains(this.doc.activeElement)) this.doc.activeElement = null;
    this.parent.childNodes = this.parent.childNodes.filter((k) => k !== this); this.parent = null;
  }
  insertBefore(el, at) {
    if (el instanceof El) { el.remove(); el.parent = this; }
    this.childNodes.splice(at ? this.childNodes.indexOf(at) : this.childNodes.length, 0, el);
  }
  append(...kids) { for (const k of kids) this.insertBefore(k, null); }
  replaceChildren(...kids) { for (const k of this.children) k.remove(); this.childNodes = []; this.own = ''; this.append(...kids); }
  all() { return this.children.flatMap((k) => [k, ...k.all()]); }
  querySelectorAll(q) {
    if (q.startsWith(':scope > .')) return this.children.filter((k) => k.className.split(' ').includes(q.slice(10)));
    const parts = q.split(',').map((x) => x.trim());
    for (const x of parts) assert.match(x, /^\.?[\w-]+$/, `the small DOM knows the selector ${x}`);
    return this.all().filter((k) => parts.some((x) => (x[0] === '.' ? k.className.split(' ').includes(x.slice(1)) : k.tag === x)));
  }
  querySelector(q) { return this.querySelectorAll(q)[0] ?? null; }
  addEventListener(type, run) { this.on[type] = run; }
  click() { return this.disabled ? undefined : this.on.click?.(); }
  focus() { this.doc.activeElement = this; }
  getBoundingClientRect() { return { top: 0 }; }
  scrollIntoView() { this.doc.shown.push(this.id || this.parent.id); }
}
function itemsPage({ hash = '', answer = async () => 7, wideNow = false } = {}) {
  const wide = { matches: wideNow, addEventListener(type, run) { this.turned = run; } };
  const doc = { activeElement: null, shown: [], createElement: (tag) => new El(doc, tag) };
  const root = new El(doc, 'main');
  for (const id of ['items', 'needCount', 'nudgeText', 'notices', 'noticeCount', 'noticesSect']) { const el = new El(doc, 'div'); el.setAttribute('id', id); root.append(el); }
  const $ = (id) => root.all().find((e) => e.id === id) ?? null;
  const helper = /\n  const h = \(tag[\s\S]*?\n  \};\n/.exec(app)?.[0];
  const part = /\n  \/\/ -{4} items -+\n([\s\S]*?)\n  \/\/ -{4} sessions/.exec(app)?.[1];
  assert.ok(helper && part, 'app.js has h() and its items part');
  const timers = [], sent = new Map(), posted = [], location = { hash };
  const page = new Function('$', 'document', 'location', 'sent', 'post', 'setTimeout', 'dialogLines', 'openItem', 'isNotice', 'wide', `
    const renderCardProject = () => {}; // the Hold on a card: checked on the real page (scripts/ui-check.mjs)
    ${helper}
    const ANSWER_LIFE = 600000, NO_RESULT = 'No result came', relayNow = 1000, scrollBy = () => {};
    const show = (id, on) => { $(id).hidden = !on; };
    const ago = () => '1 min', hm = () => '10:00', localTimes = (t) => t;
    const glyph = () => h('span'), blank = (title) => h('div', { class: 'blank', text: title });
    const resultOf = (data, n) => (data.answers || []).find((a) => a.n === n);
    let scrolled = false, rendered = false;
    ${part}
    return { card, renderNotices, render(data) { renderItems(data); rendered = true; }, link(hash) { location.hash = hash; scrolled = false; } };`)(
    $, doc, location, sent, (body) => { posted.push(body); return answer(body); }, (run, ms) => timers.push({ run, ms }), dialogLines, openItem, isNotice, wide);
  const items = () => $('items').querySelectorAll(':scope > .card');
  const head = (id) => $(`item-${id}`).children.find((k) => k.tag === 'button');
  const body = (id) => $(`item-${id}`).querySelector('.card__body');
  return {
    $, doc, posted, items, head, body, link: page.link, notices: page.renderNotices,
    turn: (on) => { wide.matches = on; wide.turned(); },
    render: (list, more = {}) => page.render({ now: 1000, items: list, ...more }),
    // The ids that are open. The button and the body must always say the same.
    open: () => items().map((el) => el.id.slice(5)).filter((id) => {
      assert.equal(head(id).getAttribute('aria-expanded'), String(!body(id).hidden), `${id}: the button and the body agree`);
      return !body(id).hidden;
    }),
    off: (id) => body(id).querySelectorAll('button').map((b) => b.disabled),
    tap: (id) => body(id).querySelector('button').click(),
    pass: (ms) => { for (const t of timers.splice(0)) if (t.ms <= ms) t.run(); else timers.push(t); },
  };
}
const ask = (id, more = {}) => ({ id, kind: 'dialog', title: `Question ${id}`, detail: 'Go?', actions: ['dialog.allow', 'dialog.deny'], code: 'c', created: 0, ...more });
const turn = (id) => ask(id, { kind: 'turn', actions: ['session.reply'] });
const [A, B, C] = ['a', 'b', 'c'].map((id) => ask(id));
const DONE = { answers: [{ n: 7, ok: true, at: 1 }] };

test('the push target is open even when another item is first', () => {
  const p = itemsPage({ hash: '#item=b' });
  p.render([A, B, C]);
  assert.deepEqual(p.open(), ['b']);
  assert.deepEqual(p.off('b'), [false, false], 'a first look can be answered at once');
  p.pass(100);
  assert.deepEqual(p.doc.shown, ['item-b'], 'it is brought into view');
  p.head('c').click();
  p.render([A, B, C]);
  assert.deepEqual(p.open(), ['c'], 'the link is used once: then the owner chooses');
  p.link('#item=a');
  p.render([A, B, C]);
  assert.deepEqual(p.open(), ['a'], 'another push opens its own item');
});

test('each item is an article with a button and a body, and one is open', () => {
  const p = itemsPage();
  p.render([A, turn('b'), ask('v', { actions: [] })]);
  assert.deepEqual(p.items().map((el) => [el.tag, el.id]), [['article', 'item-a'], ['article', 'item-b'], ['article', 'item-v']]);
  assert.deepEqual(p.open(), ['a'], 'with no link and no choice it is the first');
  for (const id of ['a', 'b', 'v']) {
    assert.ok(p.$(`item-${id}`).querySelectorAll('.btn--primary').length <= 1, 'one primary button at most');
    assert.equal(p.$(p.head(id).getAttribute('aria-controls')), p.body(id), 'the button names its body');
  }
  p.head('b').click();
  assert.deepEqual(p.open(), ['b']);
  p.head('b').click();
  assert.deepEqual(p.open(), [], 'a tap on the open one closes it');
  p.render([A, turn('b'), ask('v', { actions: [] }), C]);
  assert.deepEqual(p.open(), [], 'and a refresh does not open one again');
  p.link('#item=c');
  p.render([A, turn('b'), C]);
  assert.deepEqual(p.open(), ['c'], 'a push does');
  assert.match(html, /<div id="items"[^>]*role="group"/, 'they are one group');
});

test('a refresh keeps the open item, the typed reply and the focus', () => {
  const p = itemsPage();
  p.render([A, turn('t'), C]);
  p.head('t').click();
  const el = p.$('item-t'), box = el.querySelector('textarea');
  box.value = 'half a rep'; box.focus();
  p.render([ask('new'), turn('t'), C, ask('late')]);
  assert.equal(p.$('item-t'), el, 'the same element');
  assert.deepEqual([p.open(), box.value, p.doc.activeElement === box], [['t'], 'half a rep', true]);
  assert.deepEqual(p.items().map((x) => x.id), ['item-new', 'item-t', 'item-c', 'item-late'], 'in the order of the report');
  p.render([C, turn('t')]);
  assert.deepEqual([p.items().map((x) => x.id), p.doc.activeElement === box], [['item-c', 'item-t'], true], 'also when the order changes');
  p.render([turn('t'), C]);
  assert.deepEqual([p.items().map((x) => x.id), p.doc.activeElement === box], [['item-t', 'item-c'], true], 'also when its own card is the one that moves');
  // On the phone a focus that is given back can still close the keyboard: a card in its place stays put.
  box.focus = () => assert.fail('the card was taken out of the page');
  p.render([ask('new'), turn('t'), C]);
  assert.equal(p.doc.activeElement, box);
});

test('when an answer is done and its item leaves, the next one that can be answered opens, off for one second', async () => {
  const p = itemsPage(), view = ask('v', { actions: [] });
  p.render([A, B, view, C]);
  p.head('b').click();
  await p.tap('b');
  p.render([A, B, view, C], DONE);
  assert.deepEqual(p.open(), ['b'], 'it stays while its item is in the list');
  assert.match(p.body('b').textContent, /Done at/);
  p.render([A, view, C], DONE);
  assert.deepEqual(p.open(), ['c'], 'not the first, and not one that only shows');
  assert.deepEqual(p.off('c'), [true, true]);
  p.tap('c');
  p.render([A, view, C]);
  assert.deepEqual([p.posted.length, p.off('c')], [1, [true, true]], 'a second tap answers nothing, also after a refresh');
  p.pass(999);
  assert.deepEqual(p.off('c'), [true, true]);
  p.pass(1000);
  assert.deepEqual(p.off('c'), [false, false]);
  await p.tap('c');
  assert.deepEqual(p.posted.map((x) => x.id), ['b', 'c']);
});

test('an item that opens because another was answered at the desk is off for one second too', () => {
  const p = itemsPage();
  p.render([A, B, C]);
  p.render([B, C]);
  assert.deepEqual([p.open(), p.off('b')], [['b'], [true, true]]);
  p.pass(1000);
  assert.deepEqual(p.off('b'), [false, false]);
});

test('an answer on its way is not opened as the next, and its buttons stay off after the second', async () => {
  let arrive;
  const p = itemsPage({ answer: (body) => (body.id === 'b' ? new Promise((r) => { arrive = r; }) : Promise.resolve(7)) });
  p.render([A, B, C]);
  p.head('b').click();
  const going = p.tap('b');
  p.head('a').click();
  await p.tap('a');
  p.render([B, C], DONE);
  assert.deepEqual(p.open(), ['c'], 'b was answered already');
  p.render([B]);
  assert.deepEqual(p.open(), ['b']);
  p.pass(1000);
  assert.deepEqual(p.off('b'), [true, true]);
  arrive(8);
  await going;
});

test('nothing opens by itself while a reply box holds text', async () => {
  for (const where of ['a closed item', 'the nudge']) {
    const p = itemsPage();
    p.render([A, turn('t'), C]);
    const box = where === 'the nudge' ? p.$('nudgeText') : p.$('item-t').querySelector('textarea');
    box.value = 'half a rep';
    await p.tap('a');
    p.render([turn('t'), C], DONE);
    assert.deepEqual(p.open(), [], where);
    p.head('c').click();
    assert.deepEqual([p.open(), p.off('c')], [['c'], [false, false]], 'the owner can open one');
    p.render([turn('t')]);
    assert.deepEqual(p.open(), [], where);
    box.value = '';
    p.render([turn('t')]);
    assert.deepEqual(p.open(), ['t'], `${where}: with the box empty one opens again`);
  }
});

test('an answer that failed or got no result keeps its item open with its note', async () => {
  const p = itemsPage();
  p.render([A, B, C]);
  p.head('b').click();
  await p.tap('b');
  p.render([A, B, C]);
  assert.deepEqual([p.open(), p.off('b')], [['b'], [true, true]], 'on its way');
  assert.equal(p.head('b').disabled, false, 'the button that opens it is never off');
  p.render([A, B, C], { answers: [{ n: 7, ok: false, error: 'the dialog changed' }] });
  assert.deepEqual([p.open(), p.off('b')], [['b'], [false, false]]);
  assert.match(p.body('b').textContent, /Not done: the dialog changed\./);
  await p.tap('b');
  p.render([A, B, C], { now: 700_000 });
  assert.deepEqual([p.open(), p.off('b')], [['b'], [false, false]]);
  assert.match(p.body('b').textContent, /No result came/);
});

test('the dialog text is shown whole, a drawn line as a thin line', () => {
  const p = itemsPage();
  p.render([ask('a', { detail: ' Create file\n────────────\n <b>1</b> & more\n\n 3. No' })]);
  const lines = p.body('a').querySelector('.snippet').children;
  assert.deepEqual(lines.map((l) => (l.className === 'snippet__rule' ? '---' : l.textContent)), [' Create file', '---', ' <b>1</b> & more', '', ' 3. No']);
  assert.doesNotMatch(app, /innerHTML|insertAdjacentHTML|outerHTML/, 'text goes in with textContent only');
  assert.doesNotMatch(/\.snippet \{([^}]*)\}/.exec(html)[1], /max-height|overflow/, 'no scroll box inside the card');
});

test('with no item the list says that nothing needs you', () => {
  const p = itemsPage();
  p.render([A]);
  p.render([]);
  assert.equal(p.$('items').textContent, 'You are done here');
  p.render([B]);
  assert.deepEqual([p.items().length, p.$('items').children.length, p.open()], [1, 1, ['b']]);
});

test('a notice shows its text and has no button', () => {
  const p = itemsPage();
  p.notices({ now: 1000, items: [A, ask('r', { kind: 'run', detail: 'status: timeout', actions: [] })] });
  const [el, ...more] = p.$('notices').children;
  assert.deepEqual([el.id, more.length, p.$('noticeCount').textContent, p.$('noticesSect').hidden], ['item-r', 0, '1', false]);
  assert.equal(el.querySelectorAll('button').length, 0);
  assert.match(el.textContent, /Question r[\s\S]*status: timeout · 1 min ago/);
  p.notices({ now: 1000, items: [A] });
  assert.equal(p.$('noticesSect').hidden, true);
});

test('a wide screen puts the open item beside the list', () => {
  const p = itemsPage({ wideNow: true });
  p.render([A, turn('t'), C]);
  assert.equal(p.$('items').style.set['--n'], '3', 'the open item is as high as the list');
  p.head('t').click(); p.head('t').click();
  assert.deepEqual(p.open(), ['t'], 'a tap on the open one leaves it open');
  const box = p.body('t').querySelector('textarea');
  box.value = 'half a rep';
  p.turn(false);
  assert.deepEqual([p.open(), box.value], [['t'], 'half a rep'], 'turned, it keeps the open item and the reply');
  p.head('t').click();
  p.turn(true);
  assert.deepEqual([p.open(), box.value], [['a'], 'half a rep'], 'turned with none open, the first opens');
  p.render([turn('t'), C]);
  assert.deepEqual(p.open(), ['t'], 'one is always open, also while a reply is typed');
  const wide = /\n  @media \(min-width: 640px\) \{([\s\S]*?)\n  \}/.exec(html)?.[1] ?? '';
  for (const rule of ['repeat(var(--n), auto) 1fr', 'display: contents', 'env(safe-area-inset-left)', 'env(safe-area-inset-right)']) assert.ok(wide.includes(rule), rule);
  assert.match(app, /matchMedia\('\(min-width: 640px\)'\)/, 'the script and the style agree on the width');
});

// The nudge part of app.js: the select says which option is chosen, like a browser.
function nudgePage() {
  const doc = { createElement: (tag) => new El(doc, tag) }, root = new El(doc, 'main');
  for (const id of ['nudgeTarget', 'nudgeText', 'nudgeSend', 'nudgeNote', 'nudgeForm', 'nudgeBusy']) { const el = new El(doc, 'div'); el.setAttribute('id', id); root.append(el); }
  const $ = (id) => root.all().find((e) => e.id === id), sel = $('nudgeTarget');
  let chosen = '';
  Object.defineProperties(sel, {
    selectedOptions: { get: () => { const o = sel.children.find((x) => x.getAttribute('value') === chosen) ?? sel.children[0]; return o ? [Object.assign(o, { dataset: { ...(o.getAttribute('data-off') ? { off: o.getAttribute('data-off') } : {}) } })] : []; } },
    value: { get: () => sel.selectedOptions[0]?.getAttribute('value') ?? '', set: (v) => { chosen = v; } },
  });
  const helper = /\n  const h = \(tag[\s\S]*?\n  \};\n/.exec(app)[0];
  const part = /\n  function renderNudge\(data\) \{[\s\S]*?(?=\n  \/\/ -{4} closed items)/.exec(app)?.[0];
  assert.ok(part, 'app.js has its nudge part');
  const render = new Function('$', 'document', `${helper} const agentSeqs = new Map(), resultOf = () => null, show = (id, on) => { $(id).hidden = !on; }; let nudgeN = 0; ${part} return renderNudge;`)($, doc);
  return { $, sel, render: (...agents) => render({ agents: agents.map(([id, status]) => ({ id, status, folder: 'web', seq: 1 })) }) };
}

test('the reply form keeps its ids when it is hidden', () => {
  const p = nudgePage(), seen = () => [!p.$('nudgeForm').hidden, !p.$('nudgeBusy').hidden, p.$('nudgeSend').disabled];
  p.render(['a', 'idle'], ['b', 'working']);
  assert.deepEqual(seen(), [true, false, false]);
  p.render(['a', 'working'], ['b', 'working']);
  assert.deepEqual(seen(), [false, true, true]);
  assert.equal(p.$('nudgeBusy').textContent, 'Every session is busy. You can write to one when it is idle or done.');
  p.render();
  assert.match(p.$('nudgeBusy').textContent, /^No session is open/);
  p.render(['b', 'done']);
  assert.deepEqual(seen(), [true, false, false]);
  const form = /<div id="nudgeForm"[\s\S]*?<\/div>/.exec(html)[0];
  for (const id of ['nudgeTarget', 'nudgeText', 'nudgeSend']) assert.ok(form.includes(`id="${id}"`), id);
  assert.ok(!form.includes('nudgeNote'), 'the note of the last reply stays when the form goes');
});

test('a reply being typed stays with its session, and the button says why it is off', () => {
  const p = nudgePage();
  p.render(['a', 'idle'], ['b', 'idle']);
  p.sel.value = 'a'; p.$('nudgeText').value = 'half a rep';
  const said = () => [p.sel.value, p.$('nudgeForm').hidden, p.$('nudgeSend').disabled, p.$('nudgeSend').textContent];
  p.render(['a', 'working'], ['b', 'idle']);
  assert.deepEqual(said(), ['a', false, true, 'That session is busy']);
  p.render(['b', 'idle']);
  assert.deepEqual(said(), ['a', false, true, 'That session is closed'], 'it does not go to the other one');
  p.render(['a', 'done'], ['b', 'idle']);
  assert.deepEqual(said(), ['a', false, false, 'Send the reply']);
});

// The pages part of app.js on the small DOM, with the parts of the page it names.
const PAGES = ['needs', 'sessions', 'projects', 'settings'];
const plainHtml = html.replace(/<!--[\s\S]*?-->/g, '');
const main = plainHtml.slice(plainHtml.indexOf('<section id="mainView"'), plainHtml.indexOf('</main>'));
const nav = /<nav\b[\s\S]*?<\/nav>/.exec(main)?.[0] ?? '';
function pagesPage() {
  const doc = { activeElement: null, shown: [], createElement: (tag) => new El(doc, tag) }, root = new El(doc, 'main');
  const add = (to, tag, attrs, cls = '') => {
    const el = new El(doc, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    el.className = cls; to.append(el);
    return el;
  };
  for (const p of PAGES) {
    add(root, 'div', { id: `page-${p}`, ...(p === 'needs' ? {} : { hidden: '' }) });
    const tab = add(root, 'button', { id: `tab-${p}`, ...(p === 'needs' ? { 'aria-current': 'page' } : {}) });
    add(tab, 'span', { hidden: '' }, 'tabbar__mark'); add(tab, 'span', {}, 'unseen');
  }
  for (const id of ['muteLine', 'muteLineText', 'muteLineNote']) add(root, 'span', { id });
  const $ = (id) => root.all().find((e) => e.id === id) ?? null, tops = [];
  const helper = /\n  const h = \(tag[\s\S]*?\n  \};\n/.exec(app)?.[0];
  const part = /\n  \/\/ -{4} pages -+\n([\s\S]*?)\n  \/\/ -{4} items/.exec(app)?.[1];
  assert.ok(helper && part, 'app.js has h() and its pages part');
  const page = new Function('$', 'document', 'scrollTo', 'pageMarks', `${helper}
    const show = (id, on) => { $(id).hidden = !on; }, hm = (ms) => 'time ' + ms;
    ${part}
    return { renderTabs, renderPages };`)($, doc, (x, y) => tops.push([x, y]), pageMarks);
  const mark = (p) => $(`tab-${p}`).querySelector('.tabbar__mark');
  return {
    ...page, $, tops,
    shown: () => PAGES.filter((p) => !$(`page-${p}`).hidden),
    current: () => PAGES.filter((p) => $(`tab-${p}`).getAttribute('aria-current') === 'page'),
    mark: (p) => (mark(p).hidden ? '' : `${mark(p).children[0].className} ${mark(p).textContent}`.trim()),
    said: (p) => $(`tab-${p}`).querySelector('.unseen').textContent,
  };
}

test('the main view has four pages and a bar with a button for each', () => {
  assert.match(nav, /^<nav class="tabbar" aria-label="Pages">/);
  const tabs = [...nav.matchAll(/<button id="tab-(\w+)"([^>]*)>[\s\S]*?<span class="tabbar__t">([^<]*)<\/span>\s*<small class="unseen">/g)]
    .map((m) => [m[1], m[3], /aria-current="page"/.test(m[2])]);
  assert.deepEqual(tabs, [['needs', 'Needs you', true], ['sessions', 'Sessions', false], ['projects', 'Projects', false], ['settings', 'Settings', false]]);
  assert.doesNotMatch(nav, /<button[^>]*\bhidden/, 'no button is hidden');
  assert.equal(plainHtml.match(/<nav\b/g).length, 1, 'the bar is in the main view only, so it is hidden with it');
  const pages = [...main.matchAll(/<div id="page-(\w+)" class="page"( hidden)?>/g)].map((m) => [m[1], !!m[2]]);
  assert.deepEqual(pages, [['needs', false], ['sessions', true], ['projects', true], ['settings', true]]);
});

test('each section is on its page', () => {
  const where = {}, open = [];
  for (const [tag, close, name] of main.matchAll(/<(\/?)(\w+)\b[^>]*>/g)) {
    const id = /\bid="([^"]+)"/.exec(tag)?.[1] ?? '';
    if (close) { if (name === 'div') open.pop(); continue; }
    if (name === 'div') open.push(id);
    if (id) where[id] = open.find((x) => x.startsWith('page-')) ?? 'none';
  }
  assert.deepEqual(open, [], 'every div closes');
  const want = {
    'page-needs': ['overNeed', 'needCount', 'muteLine', 'items', 'overview', 'usage', 'notices', 'recent'],
    'page-sessions': ['sessions', 'sessCount', 'nudgeTarget', 'nudgeText', 'nudgeSend', 'nudgeNote'],
    'page-projects': ['projects', 'projCount', 'waiting'],
    'page-settings': ['muteState', 'muteHour', 'muteMorning', 'muteResume', 'muteNote', 'origin', 'unpair'],
    none: PAGES.map((p) => `tab-${p}`),
  };
  for (const [page, ids] of Object.entries(want)) for (const id of ids) assert.equal(where[id], page, id);
});

test('a tap on a button shows its page from the top and hides the other three', () => {
  const p = pagesPage();
  for (const name of ['settings', 'projects', 'sessions', 'needs', 'needs']) {
    p.tops.length = 0;
    p.$(`tab-${name}`).click();
    assert.deepEqual([p.shown(), p.current(), p.tops], [[name], [name], [[0, 0]]]);
  }
});

test('a report changes the marks and neither the page nor the scroll place', () => {
  const p = pagesPage();
  p.$('tab-projects').click(); p.tops.length = 0;
  p.renderPages({ now: 1000, items: [A, B, ask('r', { kind: 'run', actions: [] })], projects: [{ name: 'billing', state: 'error' }] });
  assert.deepEqual([p.shown(), p.current(), p.tops], [['projects'], ['projects'], []]);
  assert.deepEqual(PAGES.map(p.mark), ['badge 2', '', 'dotb', '']);
  assert.deepEqual([p.said('needs'), p.said('projects')], ['2 open', '1 with an error']);
  p.renderPages({ now: 1000 });
  assert.deepEqual(PAGES.map(p.mark), ['', '', '', '']);
  // Nothing that a refresh runs may move the page, also not the functions tested elsewhere.
  const runs = [...app.matchAll(/\n  (?:async )?function (?:refresh|render\w+|chooseOpen|card|place)\([\s\S]*?\n  \}\n/g)].map((m) => m[0]);
  assert.ok(runs.length >= 13, `the functions are found: ${runs.length}`);
  for (const text of runs) assert.doesNotMatch(text, /showPage\(|scrollTo\(/);
});

test('a push shows Needs you from any page, and so does a forgotten pairing', () => {
  const change = /addEventListener\('hashchange', \(\) => \{([\s\S]*?)\n    \}\);/.exec(app)?.[1] ?? '';
  const went = (hash) => {
    const to = [];
    new Function('location', 'showPage', 'linkCode', 'refresh', `let scrolled, linked, mayPair; ${change}`)({ hash }, (n) => to.push(n), () => null, () => {});
    return to;
  };
  assert.deepEqual([went('#item=b'), went('')], [['needs'], []]);
  const clear = /\n  function clearPage\(\) \{([\s\S]*?)\n  \}\n/.exec(app)[1];
  assert.match(clear, /renderTabs\(null\); showPage\('needs'\);/);
  const p = pagesPage();
  p.renderPages({ now: 1, items: [A], hold: true });
  p.renderTabs(null);
  assert.deepEqual([PAGES.map(p.mark), PAGES.map(p.said)], [['', '', '', ''], ['', '', '', '']], 'nothing of the laptop stays');
});

test('while pushes are off or muted a line under the headline says so, with Resume', () => {
  const p = pagesPage();
  const line = (data) => { p.renderPages({ now: 1000, ...data }); return [!p.$('muteLine').hidden, p.$('muteLineText').textContent, p.mark('settings')]; };
  assert.deepEqual(line({}), [false, '', '']);
  assert.deepEqual(line({ muteUntil: 2000 }), [true, 'Pushes are muted until time 2000.', 'dotb']);
  assert.deepEqual(line({ hold: true }), [true, 'Pushes are off.', 'dotb']);
  p.$('muteLineNote').textContent = 'Sent at 10:00.';
  assert.deepEqual(line({ muteUntil: 1000 }), [false, '', ''], 'a mute that ended');
  assert.equal(p.$('muteLineNote').textContent, '', 'its note does not come back with the next mute');
  assert.match(main, /<\/h2>\s*<span id="needCount" hidden><\/span>\s*<div id="muteLine"[\s\S]*?<button id="muteLineResume"[^>]*>Resume<\/button>/);
  assert.match(app, /\$\('muteLineResume'\)\.addEventListener\('click', \(\) => mute\(\{ action: 'policy\.resume' \}, \$\('muteLineNote'\)\)\);/);
});

test('the bar is fixed at the bottom, 58px and the safe area, and goes while a text box has the focus', () => {
  assert.match(html, /--bar: calc\(58px \+ env\(safe-area-inset-bottom\)\);/);
  const bar = /\n  \.tabbar \{([^}]*)\}/.exec(html)?.[1] ?? '';
  for (const rule of ['position: fixed;', 'bottom: 0;', 'box-sizing: border-box;', 'height: var(--bar);', 'padding-bottom: env(safe-area-inset-bottom);']) assert.ok(bar.includes(rule), rule);
  assert.match(html, /\.phone \{[^}]*padding: 8px 14px calc\(var\(--bar\) \+ \d+px\);/, 'the last line of a page is not under it');
  assert.match(html, /body:has\(textarea:focus, input\[type="text"\]:focus\) \.tabbar \{ display: none; \}/);
});

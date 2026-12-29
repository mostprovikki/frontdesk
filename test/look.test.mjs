// The pure parts of the phone page's look. Run: node --test --test-reporter=spec test/look.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { headline, greeting, dialogLines, openItem, hourColours, isNotice, pageMarks, appearanceOf, themeFor } from '../relay/web/look.js';

test('dialogLines never drops a line that has a word in it', () => {
  const text = [
    ' Create file', '', '────────────', '  1 sample', '──────── Bash', 'x--------', '-------- 3. No',
    '| -------- |', '  2. Yes, and don\'t ask again  ', '--------.', '\tindented',
  ].join('\n');
  const lines = dialogLines(text);
  assert.equal(lines.length, text.split('\n').length, 'one entry for each line');
  assert.deepEqual(lines.map((l) => (l.rule ? '────────────' : l.text)), text.split('\n'), 'each other line is unchanged');
  assert.deepEqual(lines.map((l, i) => (l.rule ? i : -1)).filter((i) => i >= 0), [2], 'only the drawn line is a rule');
});

test('dialogLines takes 8 or more of any dash for a rule, and 7 for text', () => {
  for (const c of '─━╌╍┄┅═-_') {
    assert.deepEqual(dialogLines(c.repeat(8)), [{ rule: true }], c);
    assert.deepEqual(dialogLines(c.repeat(90)), [{ rule: true }], c);
    assert.deepEqual(dialogLines(c.repeat(7)), [{ text: c.repeat(7) }], c);
  }
  assert.deepEqual(dialogLines('  ────────  '), [{ rule: true }], 'space around it does not matter');
  assert.deepEqual(dialogLines('----════'), [{ rule: true }], 'mixed dashes are a rule too');
  assert.deepEqual(dialogLines('        '), [{ text: '        ' }], 'spaces alone are not a rule');
  assert.deepEqual(dialogLines(''), [{ text: '' }]);
});

test('headline says how many things need you', () => {
  assert.equal(headline(0), 'Nothing needs you');
  assert.equal(headline(1), '1 thing needs you');
  assert.equal(headline(2), '2 things need you');
  assert.equal(headline(11), '11 things need you');
});

test('openItem: the push target, else the one the owner opened, else the first', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.equal(openItem(items, 'c', 'b'), 'c');
  assert.equal(openItem(items, '', 'b'), 'b');
  assert.equal(openItem(items, 'gone', 'b'), 'b', 'a target that left the list does not count');
  assert.equal(openItem(items, 'gone', 'gone too'), 'a');
  assert.equal(openItem(items), 'a');
  assert.equal(openItem([], 'a', 'b'), null);
});

const ON = { state: 'on' };
const REPORT = {
  items: [{ kind: 'dialog', actions: [] }, { kind: 'bead', actions: ['bead.retry'] }, { kind: 'run', actions: [] }],
  agents: [{ status: 'working' }, { status: 'idle' }],
  projects: [{ name: 'api', state: 'active' }, { name: 'web', state: 'paused' }],
};

test('a project with an error puts a dot on Projects', () => {
  assert.equal(pageMarks(REPORT, ON).projects.dot, false);
  const one = pageMarks({ ...REPORT, projects: [...REPORT.projects, { name: 'billing', state: 'error' }] }, ON);
  assert.deepEqual(one.projects, { count: 0, dot: true, say: '1 with an error' });
  assert.deepEqual([one.needs.dot, one.sessions.dot, one.settings.dot], [false, false, false], 'and on no other page');
  const two = pageMarks({ projects: [{ name: 'a', state: 'error' }, { name: 'b', state: 'error' }] }, ON);
  assert.equal(two.projects.say, '2 with an error');
});

test('the count on Needs you leaves the notices out', () => {
  assert.deepEqual(REPORT.items.map(isNotice), [false, false, true]);
  assert.deepEqual(pageMarks(REPORT, ON).needs, { count: 2, dot: false, say: '2 open' });
  assert.deepEqual(pageMarks({}, ON).needs, { count: 0, dot: false, say: 'nothing now' });
});

test('Settings has a dot while pushes are off or muted, and says which', () => {
  assert.deepEqual(pageMarks(REPORT, ON).settings, { count: 0, dot: false, say: 'pushes on' });
  assert.deepEqual(pageMarks(REPORT, { state: 'muted', until: '22:10' }).settings, { count: 0, dot: true, say: 'pushes muted until 22:10' });
  assert.deepEqual(pageMarks(REPORT, { state: 'off' }).settings, { count: 0, dot: true, say: 'pushes off' });
});

test('Sessions and Projects say in one line what they hold', () => {
  const m = pageMarks(REPORT, ON);
  assert.deepEqual([m.sessions.say, m.projects.say], ['1 working · 1 free', 'all fine']);
  assert.deepEqual([pageMarks({}, ON).sessions.say, pageMarks({}, ON).projects.say], ['none', 'none']);
  assert.equal(pageMarks({ agents: [{ status: 'blocked' }, { status: 'done' }] }, ON).sessions.say, '1 blocked · 1 free');
  assert.equal(pageMarks({ projects: [{ state: 'error' }, { heldAt: 'x' }] }, ON).projects.say, '1 with an error · 1 held');
  assert.equal(pageMarks({ ...REPORT, launchbox: 'down' }, ON).projects.say, 'not reachable');
});

test('while the page loads it greets by the hour of the phone', () => {
  assert.deepEqual([0, 4, 5, 11, 12, 17, 18, 23].map((h) => greeting(h).slice(5)), ['evening', 'evening', 'morning', 'morning', 'afternoon', 'afternoon', 'evening', 'evening']);
});

// The sky of the approved design, light and dark.
const SKY = {
  light: ['#16264A', '#2F5480', '#8FA9BE', '#F5C893', '#FFE2B0', '#CBE4F4'],
  dark: ['#162444', '#2A4871', '#718A9F', '#BFA17B', '#C7B391', '#9FB4C4'],
};
const tokens = (list) => Object.fromEntries(list.map((c, i) => [`--sky-${i}`, c]));
const numbers = (rgb) => {
  assert.match(rgb, /^rgb\(\d{1,3}, \d{1,3}, \d{1,3}\)$/);
  return rgb.match(/\d+/g).map(Number);
};
const light = (c) => {
  const [r, g, b] = c.map((x) => x / 255).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [light(a), light(b)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
};

test('hourColours keeps a contrast of 5 or more at every hour, in both themes', () => {
  for (const [theme, list] of Object.entries(SKY)) {
    for (let hour = 0; hour < 24; hour += 0.25) {
      const { b, f } = hourColours(tokens(list), hour);
      const got = contrast(numbers(b), numbers(f));
      assert.ok(got >= 5, `${theme} ${hour}: ${b} with ${f} is ${got.toFixed(2)}`);
    }
  }
});

test('hourColours follows the day: the night token at midnight, the day token at noon', () => {
  const t = tokens(SKY.light);
  assert.deepEqual(hourColours(t, 0), { b: 'rgb(22, 38, 74)', f: 'rgb(255, 255, 255)' });
  assert.deepEqual(hourColours(t, 12), { b: 'rgb(203, 228, 244)', f: 'rgb(20, 32, 58)' });
  assert.deepEqual(hourColours(t, 24), hourColours(t, 0));
  assert.deepEqual(hourColours(t, -1), hourColours(t, 23));
  assert.notDeepEqual(hourColours(t, 9), hourColours(t, 10), 'the hours between two tokens are mixed');
  // getPropertyValue can give a token with a space in front.
  assert.deepEqual(hourColours(tokens(SKY.light.map((c) => ' ' + c)), 12), hourColours(t, 12));
});

test('the page follows the phone unless the owner chose light or dark', () => {
  assert.equal(themeFor('phone', false), 'light');
  assert.equal(themeFor('phone', true), 'dark');
  for (const phoneDark of [true, false]) {
    assert.equal(themeFor('light', phoneDark), 'light');
    assert.equal(themeFor('dark', phoneDark), 'dark');
  }
});

test('a stored appearance that is missing or unknown reads as the phone', () => {
  for (const kept of [null, '', 'phone', 'Dark', 'constructor']) assert.equal(appearanceOf(kept), 'phone', String(kept));
  assert.equal(appearanceOf('light'), 'light');
  assert.equal(appearanceOf('dark'), 'dark');
});

// The pure parts of the page's look: words and colours worked out from values, with no DOM, so
// npm test can run them. app.js puts what they return on the page.

// Light or dark. The choice the phone keeps is 'light' or 'dark'; anything else means as the phone is.
export const appearanceOf = (kept) => (kept === 'light' || kept === 'dark' ? kept : 'phone');
export const themeFor = (choice, phoneDark) => (choice === 'phone' ? (phoneDark ? 'dark' : 'light') : choice);

// The headline: how many things need the owner, in words.
export const headline = (n) => (n === 0 ? 'Nothing needs you' : n === 1 ? '1 thing needs you' : `${n} things need you`);

// A notice (a failed run, a note from the laptop) asks nothing of the owner, so it is not counted. It
// can be cleared, and that is all.
export const isNotice = (i) => i.kind !== 'dialog' && i.kind !== 'turn' && !(i.actions || []).some((a) => a !== 'item.clear');

// The first word of the page while it loads.
export const greeting = (hour) => (hour < 5 || hour >= 18 ? 'Good evening' : hour < 12 ? 'Good morning' : 'Good afternoon');

// What the bar says about each page: { count, dot, say }. count: a number to show, 0 for none. dot:
// something there is not as it should be. say: what the page holds, for a wide screen and for a
// screen reader, so nothing hides behind a name.
// pushes: { state: 'on' | 'muted' | 'off', until: the end of a mute, as text }.
export function pageMarks(data, pushes) {
  const need = (data.items || []).filter((i) => !isNotice(i)).length;
  const agents = data.agents || [], projects = data.projects || [];
  const having = (list, ...is) => list.filter((x) => is.includes(x.status)).length;
  const working = having(agents, 'working'), blocked = having(agents, 'blocked'), free = having(agents, 'idle', 'done');
  const wrong = projects.filter((p) => p.state === 'error').length, held = projects.filter((p) => p.heldAt).length;
  const some = (...parts) => parts.filter(([n]) => n).map(([n, word]) => `${n} ${word}`).join(' · ');
  return {
    needs: { count: need, dot: false, say: some([need, 'open']) || 'nothing now' },
    sessions: { count: 0, dot: false, say: some([working, 'working'], [blocked, 'blocked'], [free, 'free']) || 'none' },
    projects: {
      count: 0, dot: wrong > 0,
      say: data.launchbox === 'down' ? 'not reachable' : some([wrong, 'with an error'], [held, 'held']) || (projects.length ? 'all fine' : 'none'),
    },
    settings: { count: 0, dot: pushes.state !== 'on', say: pushes.state === 'muted' ? `pushes muted until ${pushes.until}` : `pushes ${pushes.state}` },
  };
}

// The lines of a dialog's text: { rule: true } for a line drawn with 8 or more dashes and nothing
// else, { text } for every other line, unchanged, so no word of a question is ever lost.
const RULE = /^\s*[─━╌╍┄┅═\-_]{8,}\s*$/;
export const dialogLines = (text) => text.split('\n').map((line) => (RULE.test(line) ? { rule: true } : { text: line }));

// The id of the one open item: the push target, else the one the owner opened, else the first. An id
// that left the list does not count. null when the list is empty.
export const openItem = (items, target, chosen) =>
  [target, chosen].find((id) => items.some((i) => i.id === id)) ?? items[0]?.id ?? null;

// The sky of LaunchBox: [hour, number of the --sky token]. Between two of them the colours are mixed.
const SKY = [[0, 0], [4, 1], [6, 2], [7.5, 3], [8.75, 4], [11.5, 5], [16, 5], [18.5, 3], [20.5, 1], [22, 0], [24, 0]];
const DARK = [20, 32, 58], WHITE = [255, 255, 255], BLACK = [0, 0, 0];
const CONTRAST = 5;

const parse = (hex) => [1, 3, 5].map((i) => parseInt(hex.trim().slice(i, i + 2), 16));
const luminance = (c) => {
  const [r, g, b] = c.map((x) => x / 255).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
};
const mix = (a, b, part) => a.map((v, i) => v + (b[i] - v) * part);
const css = (c) => `rgb(${c.join(', ')})`;

// The colours of a card painted with the hour: { b: background, f: text }. tokens holds --sky-0 to
// --sky-5 as #RRGGBB. The background moves away from the text until the text is easy to read.
export function hourColours(tokens, hour) {
  const h = ((hour % 24) + 24) % 24;
  const next = SKY.findIndex(([at]) => at > h);
  const [from, a] = SKY[next - 1], [to, b] = SKY[next];
  let back = mix(parse(tokens[`--sky-${a}`]), parse(tokens[`--sky-${b}`]), (h - from) / (to - from));
  const text = contrast(back, DARK) >= contrast(back, WHITE) ? DARK : WHITE;
  const away = text === DARK ? WHITE : BLACK;
  // The rounded colour is the one judged: it is the one the page shows.
  while (contrast(back.map(Math.round), text) < CONTRAST) back = mix(back, away, 0.06);
  return { b: css(back.map(Math.round)), f: css(text) };
}

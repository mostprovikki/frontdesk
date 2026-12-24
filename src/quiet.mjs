// A log that does not repeat itself: the same line again within `everyMs` is left out and
// counted, and the count is written with the next line that does go out.
export function quietRepeats(write, { everyMs = 60_000, now = Date.now } = {}) {
  let last = null, since = 0, held = 0;
  const more = () => `${last} (${held} more in the last minute)`;
  return (line) => {
    const t = now();
    if (line === last && t - since < everyMs) { held++; return; }
    if (line === last) {
      write(held ? more() : line);
    } else {
      if (held) write(more());
      write(line);
      last = line;
    }
    since = t; held = 0;
  };
}

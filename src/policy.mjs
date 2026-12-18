// The owner's contact policy: classes, the push decision, digest times. One file per profile,
// edited by the owner and readable by the owner only.
import fs from 'node:fs';
import path from 'node:path';
import { ensurePrivate } from './config.mjs';

export const DEFAULT_POLICY = Object.freeze({
  digestTimes: Object.freeze(['13:00', '19:00']),
  ratePerHour: 12,
  deskGraceSec: 20,
  deskIdleSec: 60,
  deskDelaySec: 120,
  minWorkSec: 120,
  // The class of each kind of item: urgent, normal or low (spec 6.1).
  classes: Object.freeze({ dialog: 'normal', bead: 'normal', run: 'normal', turnQuestion: 'normal', turnDone: 'low', beadFinished: 'low' }),
});
const CLASSES = ['urgent', 'normal', 'low'];
const NUMBERS = ['ratePerHour', 'deskGraceSec', 'deskIdleSec', 'deskDelaySec', 'minWorkSec'];

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

// Missing keys take the defaults. An unknown key or a bad value is reported through warn and the
// default is kept, so a typo shows in the broker's log instead of silently doing nothing.
export function loadPolicy(file, { warn = () => {} } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(DEFAULT_POLICY, null, 2) + '\n', { mode: 0o600 });
  ensurePrivate(file);
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`policy: ${file} is not JSON (${e.message})`); }
  const p = { ...DEFAULT_POLICY, digestTimes: [...DEFAULT_POLICY.digestTimes], classes: { ...DEFAULT_POLICY.classes } };
  for (const k of Object.keys(raw)) if (!(k in DEFAULT_POLICY)) warn(`policy: unknown key "${k}" in ${file}`);
  if ('digestTimes' in raw) {
    if (Array.isArray(raw.digestTimes) && raw.digestTimes.every((t) => TIME.test(t))) p.digestTimes = [...raw.digestTimes];
    else warn('policy: digestTimes must be a list of "HH:MM"; the default is used');
  }
  for (const k of NUMBERS) {
    if (!(k in raw)) continue;
    if (Number.isFinite(raw[k]) && raw[k] >= 0) p[k] = raw[k];
    else warn(`policy: ${k} must be a number of 0 or more; the default is used`);
  }
  for (const [k, v] of Object.entries(raw.classes || {})) {
    if (!(k in DEFAULT_POLICY.classes)) warn(`policy: unknown class key "classes.${k}"`);
    else if (!CLASSES.includes(v)) warn(`policy: classes.${k} must be urgent, normal or low; the default is used`);
    else p.classes[k] = v;
  }
  return p;
}

export function classify(item, policy = DEFAULT_POLICY) {
  const c = policy.classes || DEFAULT_POLICY.classes;
  if (item.kind === 'note') return CLASSES.includes(item.cls) ? item.cls : 'normal';
  if (item.kind === 'turn') return item.source?.question ? c.turnQuestion : c.turnDone;
  if (item.kind === 'bead') return item.source?.finished ? c.beadFinished : c.bead;
  return c[item.kind] || 'normal';
}

// push: send now. digest: keep for the next digest. wait: the owner is at the desk; ask again
// later. collapse: over the hourly limit; count it in one "more items" push. silent: muted.
// page: shown on the page, never pushed (D13).
export function decide(item, { nowMs, idleSec, pushesLastHour, muteUntilMs }, policy = DEFAULT_POLICY) {
  // D13 (owner, 2026-12-18): LaunchBox retries an uncapped hand-back by itself within a minute,
  // so a push for it goes stale. It stays on the page only. A capped or stranded one, or one from
  // a LaunchBox that does not say (capped null), is pushed as before.
  if (item.kind === 'bead' && item.source?.handBack === 'handed-back' && item.source?.capped === false) return 'page';
  if (muteUntilMs > nowMs) return 'silent';
  const cls = item.cls || classify(item, policy);
  if (cls === 'low') return 'digest';
  const ageSec = (nowMs - item.created) / 1000;
  // Urgent skips the desk wait only; the hourly limit holds for every class.
  if (cls !== 'urgent' && idleSec < policy.deskIdleSec && ageSec < policy.deskDelaySec) return 'wait';
  if (pushesLastHour >= policy.ratePerHour) return 'collapse';
  return 'push';
}

// True when a digest time has passed since the last digest. Only the latest passed time counts,
// so a Mac that slept through several gets one digest.
export function digestDue(nowMs, lastDigestMs, times) {
  let latest = -Infinity;
  const day = new Date(nowMs);
  for (let back = 0; back < 2; back++) {
    for (const t of times || []) {
      const m = TIME.exec(t);
      if (!m) continue;
      const at = new Date(day.getFullYear(), day.getMonth(), day.getDate() - back, Number(m[1]), Number(m[2])).getTime();
      if (at <= nowMs && at > latest) latest = at;
    }
  }
  return latest > (lastDigestMs || 0);
}

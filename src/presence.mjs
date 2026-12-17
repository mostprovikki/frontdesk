// Seconds since the owner last used the Mac's keyboard or pointer, from the system's idle time.
// Unknown counts as away (Infinity), so a push is never held back by a failed read.
import { run as defaultRun } from './exec.mjs';

export async function idleSeconds({ run = defaultRun } = {}) {
  try {
    const out = await run('ioreg', ['-c', 'IOHIDSystem'], { timeoutMs: 5000 });
    if (out.code !== 0) return Infinity;
    const m = /"HIDIdleTime"\s*=\s*(\d+)/.exec(out.stdout);
    return m ? Number(m[1]) / 1e9 : Infinity;
  } catch {
    return Infinity;
  }
}

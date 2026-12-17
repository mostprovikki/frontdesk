// Append-only log of every action the broker was asked to take, accepted or refused. One JSON
// line per call, in a file readable by the owner only. Codes are never written.
import fs from 'node:fs';
import path from 'node:path';
import { ensurePrivate } from './config.mjs';

export function createAudit({ file, now = Date.now }) {
  return {
    write(entry) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const { code: _code, ...rest } = entry || {};
      fs.appendFileSync(file, JSON.stringify({ at: now(), ...rest }) + '\n', { mode: 0o600 });
      ensurePrivate(file);
    },
  };
}

// Files the command line leaves for the running broker, which listens on nothing. One JSON file
// per entry, written under a temporary name and renamed, so take() never reads half a file.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function createSpool({ dir }) {
  return {
    put(entry) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const name = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      const tmp = path.join(dir, `.${name}.tmp`);
      fs.writeFileSync(tmp, JSON.stringify(entry), { mode: 0o600 });
      fs.renameSync(tmp, path.join(dir, `${name}.json`));
    },
    take() {
      let names;
      try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('.')).sort(); } catch { return []; }
      const out = [];
      for (const f of names) {
        const file = path.join(dir, f);
        try { out.push(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { /* a broken entry is dropped */ }
        fs.rmSync(file, { force: true });
      }
      return out;
    },
  };
}

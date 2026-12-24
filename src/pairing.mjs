// The laptop's pairing with the phone: pairing.json in the profile folder, mode 600. It holds the
// laptop's private key, so it never leaves this folder and is never logged.
//   { pid, laptopPrivate (a JWK), laptopPublic, phonePublic, pairedAt }
// loadPairing gives the two directions' keys, or null when there is no usable pairing.
import fs from 'node:fs';
import path from 'node:path';
import { deriveKeys, importPrivate } from '../relay/web/seal.js';

const file = (dir) => path.join(dir, 'pairing.json');

export async function loadPairing(dir) {
  try {
    const p = JSON.parse(fs.readFileSync(file(dir), 'utf8'));
    const keys = await deriveKeys(await importPrivate(p.laptopPrivate), p.phonePublic, p.laptopPublic, p.phonePublic);
    if (keys.pid !== p.pid) return null;
    return { pid: keys.pid, toPhone: keys.toPhone, toLaptop: keys.toLaptop };
  } catch {
    return null;
  }
}

export function savePairing(dir, { pid, laptopPrivate, laptopPublic, phonePublic, pairedAt }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file(dir)}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ pid, laptopPrivate, laptopPublic, phonePublic, pairedAt }), { mode: 0o600 });
  fs.renameSync(tmp, file(dir));
  fs.chmodSync(file(dir), 0o600);
}

export function deletePairing(dir) {
  fs.rmSync(file(dir), { force: true });
}

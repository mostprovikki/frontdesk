// The laptop's side of pairing. Two orders are the whole defence (design 5.2): the laptop sends only
// a commitment first, and reveals its public key only after it holds the phone's. Nothing secret
// is printed: no private key, no nonce before the reveal, no token.
import fs from 'node:fs';
import path from 'node:path';
import { makeKeyPair, exportPublic, exportPrivate, commitment, checkCode, deriveKeys } from '../relay/web/seal.js';
import { savePairing, deletePairing } from './pairing.mjs';

const WAIT_TOTAL_MS = 10 * 60_000;
const owedFile = (dir) => path.join(dir, 'reset-owed');

// Gives { ok: true, pid } or { ok: false, reason }. ask(question) gives the typed line.
export async function runPairing({ relay, dir, ask, say, now = Date.now, waitMs = 25_000, pageUrl }) {
  const cancel = async (reason) => {
    try { await relay.cancelPairing(); } catch { /* the relay may be gone; nothing was saved */ }
    return { ok: false, reason };
  };
  const laptop = await makeKeyPair({ extractable: true });
  const laptopPublic = await exportPublic(laptop.publicKey);
  const nonce = Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(32))).toString('base64url');

  // 1. Only the commitment leaves the laptop.
  let code;
  try { code = await relay.startPairing(await commitment(laptopPublic, nonce)); } catch (e) { return { ok: false, reason: e.message }; }
  const base = String(pageUrl).replace(/\/+$/, '');
  // The owner pairs in the Home Screen page, and a link cannot open that page: so the code comes
  // first, to be typed there. The link is the second way, for a phone that shows no field.
  say(`Code ${code.length === 8 ? `${code.slice(0, 4)} ${code.slice(4)}` : code}: type it in Frontdesk on the Home Screen of the phone.`);
  say('Pair only in Frontdesk on the Home Screen, never from a link in a push.');
  say(`If the Home Screen page shows no field for the code, open this on the phone instead: ${base}/#pair=${code}`);

  // 2. Wait for the phone's key.
  const deadline = now() + WAIT_TOTAL_MS;
  let phonePublic = null;
  while (!phonePublic && now() < deadline) {
    try { phonePublic = await relay.phoneKey(waitMs); } catch (e) { return cancel(e.message); }
  }
  if (!phonePublic) {
    say('No phone paired within 10 minutes. Nothing was saved.');
    return cancel('no phone');
  }
  let letters;
  try { letters = await checkCode(laptopPublic, phonePublic); } catch { return cancel('the phone key is not valid'); }

  // 3. Only now the laptop's key and the 32 bytes.
  try { await relay.reveal(laptopPublic, nonce); } catch (e) { return cancel(e.message); }

  // 4. Compare.
  say(`Page host: ${new URL(base).host}`);
  say(`Letters: ${letters}`);
  const answer = String(await ask('The phone shows the same letters? y/N')).trim();
  if (answer !== 'y' && answer !== 'Y') {
    say('Cancelled. Nothing was saved.');
    return cancel('the letters were not confirmed');
  }

  // 5. Save.
  const keys = await deriveKeys(laptop.privateKey, phonePublic, laptopPublic, phonePublic);
  savePairing(dir, { pid: keys.pid, laptopPrivate: await exportPrivate(laptop.privateKey), laptopPublic, phonePublic, pairedAt: now() });
  say('Paired.');
  return { ok: true, pid: keys.pid };
}

// Cuts the old phone off on this Mac: pairing.json goes, and the relay's reset is owed until it is
// done. It needs nothing from the config, so the command line calls it before reading any.
export function cutOff(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  deletePairing(dir);
  fs.writeFileSync(owedFile(dir), '', { mode: 0o600 });
}

// `frontdesk pair` and `frontdesk pair --reset`. A reset deletes pairing.json first (that alone cuts
// a lost phone off), then asks the relay to reset, then pairs. A reset the relay could not do is
// owed: a file says so, and the next pair does it first.
export async function pairCommand({ relay, dir, reset = false, ask, say, now, waitMs, pageUrl }) {
  if (reset) cutOff(dir);
  if (fs.existsSync(owedFile(dir))) {
    try {
      await relay.reset();
      fs.rmSync(owedFile(dir), { force: true });
    } catch (e) {
      say(`${e.message}`);
      say('The old phone can no longer be answered from this Mac. The relay\'s reset is still owed: run frontdesk pair again once the relay is reachable.');
      return { ok: false, reason: 'reset owed' };
    }
  }
  return runPairing({ relay, dir, ask, say, now, waitMs, pageUrl });
}

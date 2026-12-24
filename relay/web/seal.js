// Sealing between the laptop and the phone: keys, a commitment, a check code, seal and open.
// Runs unchanged in Node (>= 22) and in the page: globalThis.crypto.subtle only, nothing from Node.
//
// ECDH P-256 -> HKDF-SHA-256 (salt = SHA-256(laptop public, phone public), one info per direction)
// -> AES-256-GCM, 12-byte random iv, bound data = version, direction, pid, n.
// pid is the first 8 bytes of the salt, base64url.

const subtle = globalThis.crypto.subtle;
const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
const VERSION = 1;
const DIRS = ['to-phone', 'to-laptop'];
const INFO = { 'to-phone': 'frontdesk seal v1 to-phone', 'to-laptop': 'frontdesk seal v1 to-laptop' };
const CHECK_LABEL = 'frontdesk check v1';
const CHECK_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I, no O
const MAX_CT = 512 * 1024; // base64url characters
const B64URL = /^[A-Za-z0-9_-]+$/;

const enc = new TextEncoder();
const dec = new TextDecoder();

// --- base64url ---

function toB64(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64(text) {
  if (typeof text !== 'string' || !B64URL.test(text)) throw new TypeError('not base64url');
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const sha256 = async (bytes) => new Uint8Array(await subtle.digest('SHA-256', bytes));

// --- keys ---

export function makeKeyPair({ extractable = false } = {}) {
  return subtle.generateKey(ECDH, extractable, ['deriveBits']);
}

export async function exportPublic(key) {
  return toB64(await subtle.exportKey('raw', key));
}

export function importPublic(text) {
  return subtle.importKey('raw', fromB64(text), ECDH, true, []);
}

export function exportPrivate(key) {
  return subtle.exportKey('jwk', key);
}

export function importPrivate(jwk) {
  return subtle.importKey('jwk', jwk, ECDH, true, ['deriveBits']);
}

// --- pairing checks ---

export async function commitment(publicText, nonceText) {
  return toB64(await sha256(concat(fromB64(publicText), fromB64(nonceText))));
}

export async function checkCode(laptopPublicText, phonePublicText) {
  const h = await sha256(concat(enc.encode(CHECK_LABEL), fromB64(laptopPublicText), fromB64(phonePublicText)));
  let n = ((h[0] << 24) | (h[1] << 16) | (h[2] << 8) | h[3]) >>> 0;
  let letters = '';
  for (let i = 0; i < 6; i++) {
    letters += CHECK_ALPHABET[n % CHECK_ALPHABET.length];
    n = Math.floor(n / CHECK_ALPHABET.length);
  }
  return `${letters.slice(0, 3)} ${letters.slice(3)}`;
}

// --- session keys ---

export async function deriveKeys(privateKey, peerPublicText, laptopPublicText, phonePublicText) {
  const peer = await importPublic(peerPublicText);
  const shared = await subtle.deriveBits({ name: 'ECDH', public: peer }, privateKey, 256);
  const salt = await sha256(concat(fromB64(laptopPublicText), fromB64(phonePublicText)));
  const base = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const one = (dir) => subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode(INFO[dir]) },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
  return { pid: toB64(salt.subarray(0, 8)), toPhone: await one('to-phone'), toLaptop: await one('to-laptop') };
}

// --- envelopes ---

const bound = (dir, pid, n) => enc.encode(JSON.stringify([VERSION, dir, pid, n]));

export async function seal(key, { dir, pid, n }, value) {
  if (!DIRS.includes(dir)) throw new TypeError(`unknown direction: ${dir}`);
  if (!Number.isSafeInteger(n) || n < 0) throw new TypeError('n must be a whole number');
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: bound(dir, pid, n) }, key, enc.encode(JSON.stringify(value)),
  );
  return { v: VERSION, pid, n, iv: toB64(iv), ct: toB64(ct) };
}

const KEYS = ['ct', 'iv', 'n', 'pid', 'v'];

export function isEnvelope(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const keys = Object.keys(body).sort();
  if (keys.length !== KEYS.length || keys.some((k, i) => k !== KEYS[i])) return false;
  const { v, pid, n, iv, ct } = body;
  return Number.isSafeInteger(v)
    && Number.isSafeInteger(n) && n >= 0
    && typeof pid === 'string' && pid.length <= 64 && B64URL.test(pid)
    && typeof iv === 'string' && iv.length === 16 && B64URL.test(iv)
    && typeof ct === 'string' && ct.length <= MAX_CT && B64URL.test(ct);
}

export async function open(key, { dir, pid, last, allowEqual = false }, envelope) {
  // A missing counter would compare as "not lower" and let a replay through: it is the caller's bug.
  if (!Number.isSafeInteger(last) || last < 0) throw new TypeError('last must be a whole number');
  if (!isEnvelope(envelope)) return { ok: false, reason: 'shape' };
  if (envelope.v !== VERSION) return { ok: false, reason: 'version' };
  if (envelope.pid !== pid) return { ok: false, reason: 'pairing' };
  let value;
  try {
    const plain = await subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(envelope.iv), additionalData: bound(dir, pid, envelope.n) },
      key, fromB64(envelope.ct),
    );
    value = JSON.parse(dec.decode(plain));
  } catch {
    return { ok: false, reason: 'seal' };
  }
  const n = envelope.n;
  if (allowEqual ? n < last : n <= last) return { ok: false, reason: 'counter' };
  return { ok: true, value, n };
}

export function nextCounter(last, nowMs) {
  return Math.max(last + 1, nowMs);
}

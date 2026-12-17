// Bark sender. Bark is a free iPhone push app with an open-source server (github.com/Finb/Bark,
// github.com/Finb/bark-server). The push fields are in bark-server's docs/API_V2.md; the
// encryption format is in Bark's docs/en-us/encryption.md.
import crypto from 'node:crypto';

// AES-128-CBC with PKCS7 padding, key and iv as 16 ASCII characters, output base64.
// The same key, iv and algorithm must be set in the Bark app under "Push Encryption".
export function barkCiphertext(json, key, iv) {
  if (typeof key !== 'string' || Buffer.byteLength(key) !== 16) throw new Error('bark: the encryption key must be 16 characters');
  if (typeof iv !== 'string' || Buffer.byteLength(iv) !== 16) throw new Error('bark: the encryption iv must be 16 characters');
  const cipher = crypto.createCipheriv('aes-128-cbc', Buffer.from(key), Buffer.from(iv));
  return Buffer.concat([cipher.update(json, 'utf8'), cipher.final()]).toString('base64');
}

// What a push says: a fixed word and the item's id, always. The question is on the page, which
// never goes through Bark. Encryption, when it is on, hides the id and the link from the Bark
// server; it does not make the push carry content (owner decision, 2026-12-17).
export function pushText({ id = '' } = {}) {
  return { title: 'Test', body: id ? `Test ${id}` : 'Test', group: 'test' };
}

export const isEncrypted = (cfg) => !!(cfg?.encrypt?.key && cfg?.encrypt?.iv);

// Build the HTTP request for one push. Pure: nothing is sent here.
export function barkRequest(cfg, payload) {
  const server = String(cfg?.server || '').replace(/\/+$/, '');
  if (!server) throw new Error('bark: no server in config.json');
  if (!cfg.deviceKey) throw new Error('bark: no device key in config.json (copy it from the Bark app)');
  const enc = cfg.encrypt;
  if (enc && enc.key && enc.iv) {
    const form = new URLSearchParams({ ciphertext: barkCiphertext(JSON.stringify(payload), enc.key, enc.iv) });
    return {
      url: `${server}/${encodeURIComponent(cfg.deviceKey)}`,
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    };
  }
  return {
    url: `${server}/push`,
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ device_key: cfg.deviceKey, ...payload }),
  };
}

export async function sendBark(cfg, payload, { dryRun = false } = {}) {
  const req = barkRequest(cfg, payload);
  if (dryRun) return { dryRun: true, url: req.url.replace(cfg.deviceKey, '<device key>'), encrypted: !!(cfg.encrypt?.key && cfg.encrypt?.iv) };
  const res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, signal: AbortSignal.timeout(15_000) });
  const text = await res.text();
  return { ok: res.ok, status: res.status, body: text.slice(0, 300), encrypted: !!(cfg.encrypt?.key && cfg.encrypt?.iv) };
}

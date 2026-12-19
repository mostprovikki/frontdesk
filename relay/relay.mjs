#!/usr/bin/env node
// The relay: a mailbox between the broker on the laptop and the page on the phone. It holds the
// broker's last snapshot for the page and queues the page's answers for the broker. It judges
// nothing: the broker checks every answer. Both sides connect to it; it connects to nothing.
//
//   node relay/relay.mjs            serve on 127.0.0.1 (this Mac only)
//   node relay/relay.mjs --lan      serve on every interface, so a phone on the same Wi-Fi can reach it
//
// The port is FRONTDESK_RELAY_PORT, else "port" in relay/config.json, else 43000 (the scratch
// block of the port registry). A busy port is an error: the relay never moves to another one.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ANSWER_MAX = 16 * 1024;      // an answer larger than this is refused with 413
const SNAPSHOT_MAX = 256 * 1024;   // a snapshot larger than this is refused with 413
const HARD_BODY = 1024 * 1024;     // a body larger than this is cut off
const KEEP_MS = 7 * 86_400_000;    // answers are kept at most this long
const OFFLINE_MS = 180_000;        // no snapshot for this long: the laptop is offline
const str = (v) => (typeof v === 'string' ? v : null);

export function createRelay({
  phoneToken, brokerToken, dataFile = null,
  pollMaxMs = 25_000, pairTtlMs = 10 * 60_000,
  now = () => Date.now(), webDir = path.join(HERE, 'web'),
} = {}) {
  if (!phoneToken || !brokerToken) throw new Error('relay: phoneToken and brokerToken are required');
  if (phoneToken === brokerToken) throw new Error('relay: the two tokens must differ');

  // What survives a restart: the snapshot, the answers the broker has not yet taken, the counter.
  let snapshot = null, snapshotAt = null, seq = 0, events = [];
  const waiters = new Set(); // broker polls that wait
  let pairing = null;        // { code, expires, tries }

  if (dataFile && fs.existsSync(dataFile)) {
    try {
      const d = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
      snapshot = d.snapshot ?? null; snapshotAt = d.snapshotAt ?? null;
      seq = Number(d.seq) || 0; events = Array.isArray(d.events) ? d.events : [];
    } catch {
      fs.renameSync(dataFile, `${dataFile}.bad-${now()}`);
    }
  }

  function save() {
    if (!dataFile) return;
    fs.mkdirSync(path.dirname(dataFile), { recursive: true, mode: 0o700 });
    const tmp = `${dataFile}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ snapshot, snapshotAt, seq, events }), { mode: 0o600 });
    fs.renameSync(tmp, dataFile);
    fs.chmodSync(dataFile, 0o600);
  }

  const drop = (since = 0) => {
    const cutoff = now() - KEEP_MS;
    const before = events.length;
    events = events.filter((e) => e.seq > since && e.at >= cutoff);
    return events.length !== before;
  };

  const digest = (v) => crypto.createHash('sha256').update(String(v)).digest();
  const same = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));
  const bearer = (req) => (/^Bearer (.+)$/.exec(req.headers.authorization || '') || [])[1] || '';

  const send = (res, code, body, type) => {
    if (res.writableEnded) return;
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(code, {
      'content-type': type || (typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json'),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(text);
  };

  const readJson = (req, max) => new Promise((resolve, reject) => {
    const fail = (code, message) => reject(Object.assign(new Error(message), { code }));
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
      req.resume();
      return fail(415, 'content-type must be application/json');
    }
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > HARD_BODY) req.destroy();
      else if (size <= max) chunks.push(c);
    });
    req.on('end', () => {
      if (size > max) return fail(413, 'body is too large');
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { fail(400, 'body is not JSON'); }
    });
    req.on('error', () => fail(400, 'request failed'));
  });
  const readObject = async (req, max) => {
    const body = await readJson(req, max);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Object.assign(new Error('body must be a JSON object'), { code: 400 });
    return body;
  };

  const file = (res, name, type) => {
    try { send(res, 200, fs.readFileSync(path.join(webDir, name), 'utf8'), type); }
    catch { send(res, 404, { error: `${name} is missing` }); }
  };

  function newPairingCode() {
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    pairing = { code, expires: now() + pairTtlMs, tries: 0 };
    return code;
  }

  async function pair(req, res) {
    const body = await readObject(req, ANSWER_MAX);
    if (!pairing || now() > pairing.expires) { pairing = null; return send(res, 410, { error: 'no pairing code is active' }); }
    if (!same(typeof body.code === 'string' ? body.code.slice(0, 32) : '', pairing.code)) {
      if (++pairing.tries >= 5) pairing = null;
      return send(res, 403, { error: 'wrong pairing code' });
    }
    pairing = null;
    send(res, 200, { token: phoneToken });
  }

  async function phoneApi(req, res, url) {
    const p = url.pathname, m = req.method;
    if (m === 'GET' && p === '/api/state') {
      const t = now();
      return send(res, 200, {
        ...(snapshot || {}),
        now: t,
        laptopSeenAt: snapshotAt,
        offline: snapshotAt === null || t - snapshotAt > OFFLINE_MS,
      });
    }
    if (m === 'POST' && p === '/api/answer') {
      const body = await readObject(req, ANSWER_MAX);
      // Fields are passed on as they are, whole; the broker decides what they mean.
      const e = {
        seq: ++seq, at: now(), type: 'answer',
        id: str(body.id), action: str(body.action), code: str(body.code), text: str(body.text), agentId: str(body.agentId),
        minutes: typeof body.minutes === 'number' ? body.minutes : null,
        agentSeq: typeof body.agentSeq === 'number' ? body.agentSeq : null,
        projectId: str(body.projectId), heldAt: str(body.heldAt),
      };
      drop(0);
      events.push(e);
      save();
      for (const wake of [...waiters]) wake();
      return send(res, 202, { queued: true, seq: e.seq });
    }
    send(res, 404, { error: 'not found' });
  }

  async function brokerApi(req, res, url) {
    const p = url.pathname, m = req.method;
    if (m === 'PUT' && p === '/b/snapshot') {
      snapshot = await readObject(req, SNAPSHOT_MAX);
      snapshotAt = now();
      save();
      return send(res, 200, { ok: true });
    }
    if (m === 'GET' && p === '/b/poll') {
      let since = Math.max(0, Number(url.searchParams.get('since')) || 0);
      // A broker ahead of the counter means the relay lost its data: give it everything.
      if (since > seq) since = 0;
      // What the broker asks past has reached it, so it need not be kept.
      if (drop(since)) save();
      const wait = Math.min(Math.max(Number(url.searchParams.get('wait')) || 0, 0), pollMaxMs);
      const ready = () => events.filter((e) => e.seq > since);
      if (ready().length || !wait) return send(res, 200, { events: ready(), seq });
      let timer = null;
      const done = () => { clearTimeout(timer); waiters.delete(done); send(res, 200, { events: ready(), seq }); };
      timer = setTimeout(done, wait);
      waiters.add(done);
      res.on('close', () => { clearTimeout(timer); waiters.delete(done); });
      return;
    }
    if (m === 'POST' && p === '/b/pairing') {
      await readJson(req, ANSWER_MAX);
      return send(res, 200, { code: newPairingCode(), validForSeconds: Math.round(pairTtlMs / 1000) });
    }
    send(res, 404, { error: 'not found' });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://relay');
      const p = url.pathname, m = req.method;
      if (m === 'GET' && p === '/healthz') return send(res, 200, { ok: true });
      if (m === 'GET' && (p === '/' || p === '/index.html')) return file(res, 'index.html', 'text/html; charset=utf-8');
      if (m === 'GET' && p === '/system.css') return file(res, 'system.css', 'text/css; charset=utf-8');
      if (m === 'POST' && p === '/api/pair') return await pair(req, res);
      if (p.startsWith('/api/')) {
        if (!same(bearer(req), phoneToken)) return send(res, 401, { error: 'the phone token is required' });
        return await phoneApi(req, res, url);
      }
      if (p.startsWith('/b/')) {
        if (!same(bearer(req), brokerToken)) return send(res, 401, { error: 'the broker token is required' });
        return await brokerApi(req, res, url);
      }
      send(res, 404, { error: 'not found' });
    } catch (e) {
      send(res, Number.isInteger(e.code) ? e.code : 500, { error: Number.isInteger(e.code) ? e.message : 'relay error' });
    }
  });

  function close() {
    for (const wake of [...waiters]) wake();
    return new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); });
  }

  return { server, close, newPairingCode };
}

// ---------------------------------------------------------------------------------------------
// Config: tokens live in config.json beside this file, readable by the owner only.
export function loadConfig(file = path.join(HERE, 'config.json')) {
  if (!fs.existsSync(file)) {
    const fresh = {
      port: 43000,
      phoneToken: crypto.randomBytes(24).toString('base64url'),
      brokerToken: crypto.randomBytes(24).toString('base64url'),
      publicUrl: '',
      bark: { server: 'https://api.day.app', deviceKey: '', encrypt: { key: '', iv: '' } },
    };
    fs.writeFileSync(file, JSON.stringify(fresh, null, 2) + '\n', { mode: 0o600 });
  }
  fs.chmodSync(file, 0o600);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// The Mac's addresses a phone on the same network can use: Wi-Fi and Ethernet (en*) only, never
// a VPN tunnel (utun*) or a virtual bridge, whose address the phone cannot reach.
export function lanAddresses(ifaces = os.networkInterfaces()) {
  return Object.entries(ifaces).filter(([name]) => /^en\d+$/.test(name))
    .sort(([a], [b]) => Number(a.slice(2)) - Number(b.slice(2)))
    .flatMap(([, list]) => list || [])
    .filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address);
}

function main() {
  const cfg = loadConfig();
  const lan = process.argv.includes('--lan');
  const port = Number(process.env.FRONTDESK_RELAY_PORT) || Number(cfg.port) || 43000;
  const relay = createRelay({ phoneToken: cfg.phoneToken, brokerToken: cfg.brokerToken, dataFile: path.join(HERE, 'data', 'relay.json') });
  relay.server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.error(`relay: port ${port} is busy. Find the owner with: lsof -nP -iTCP:${port} -sTCP:LISTEN . The relay does not move to another port.`);
    else console.error(`relay: ${e.message}`);
    process.exit(1);
  });
  relay.server.listen(port, lan ? '0.0.0.0' : '127.0.0.1', () => {
    console.log(`relay: listening on ${lan ? 'every interface' : '127.0.0.1 only'}, port ${port}`);
    console.log(`relay: on this Mac     http://127.0.0.1:${port}/`);
    if (lan) for (const a of lanAddresses()) console.log(`relay: on the same Wi-Fi http://${a}:${port}/`);
    else console.log('relay: a phone cannot reach it in this mode. Start it with --lan for the phone test.');
    console.log(`relay: pairing code ${relay.newPairingCode()} (10 minutes, one use). A new one: node bin/frontdesk.mjs pair`);
  });
  const stop = () => relay.close().then(() => process.exit(0));
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();

#!/usr/bin/env node
// The relay: a mailbox between the broker on the laptop and the page on the phone. It holds the
// broker's last sealed snapshot for the page and queues the page's sealed answers for the broker.
// It cannot open either, and stores only the envelope: it judges nothing, the broker checks every
// answer after opening it. Both sides connect to it; it connects to nothing.
//
// One relay serves several people, a box for each: the host, whose tokens are in the config, and
// the guests the host invited (people.json beside the data file). A request reaches a box by its
// token and by nothing else; no route takes a person's name, but for the three only the host may use.
//
//   node relay/relay.mjs            serve on "listen" of the config (default 127.0.0.1)
//
// The relay serves no page: the page lives elsewhere and calls it, and only from "allowOrigin".
// The config is the file FRONTDESK_RELAY_CONFIG names, else relay/config.json; with the variable
// set, the data file is relay.json in the same folder.
// Limits per minute: "rate": { "pairPerMin", "perMin" } in the config, pairPerMin for the phone's
// pairing requests and perMin for the rest. A request with a good token counts for its box, so
// people behind one address do not use up each other's; any other counts for its address. The
// host's broker is never limited. "queueMax" caps the answers that wait for a broker, "peopleMax"
// the guests, "addressMax" the counts kept for addresses at one time (10,000; one address has
// up to two, pairing and the rest; past it the one seen longest ago goes, a box's never). Over a
// limit, 429. This bounds the memory: a sender with many addresses is still not limited.
// With "trustProxy" true the client address is the one the proxy puts in X-Forwarded-For.
// The port is FRONTDESK_RELAY_PORT, else "port" in the config, else 43000 (the scratch
// block of the port registry). A busy port is an error: the relay never moves to another one.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEnvelope } from './web/seal.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ANSWER_MAX = 16 * 1024;      // an answer larger than this is refused with 413
const SNAPSHOT_MAX = 256 * 1024;   // a snapshot larger than this is refused with 413
const HARD_BODY = 1024 * 1024;     // a body larger than this is cut off
const KEEP_MS = 7 * 86_400_000;    // answers are kept at most this long
const WINDOW_MS = 60_000;          // the rate limit counts requests in this time
const QUEUE_RETRY_S = 30;          // when to try again after a full queue
const HOST = '';                   // the host's box; a guest's name is never empty
const PAIR_ROUTES = new Set(['/api/pair', '/api/pair/key', '/api/pair/reveal']);
// A commitment, a public key or a nonce is an opaque short string: base64url characters only.
const short = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,400}$/.test(v);

export function createRelay({
  phoneToken: configPhoneToken, brokerToken, dataFile: hostFile = null,
  pollMaxMs = 25_000, pairTtlMs = 10 * 60_000,
  now = () => Date.now(), allowOrigin = '',
  rate: { pairPerMin = 20, perMin = 300 } = {}, queueMax = 100, peopleMax = 50, addressMax = 10_000, trustProxy = false,
} = {}) {
  if (!configPhoneToken || !brokerToken) throw new Error('relay: phoneToken and brokerToken are required');
  if (configPhoneToken === brokerToken) throw new Error('relay: the two tokens must differ');
  // A limit that is not a number would compare false and so limit nothing.
  for (const [name, v] of Object.entries({ pairPerMin, perMin, queueMax, peopleMax, addressMax })) {
    if (!Number.isInteger(v) || v < 1) throw new Error(`relay: ${name} must be a whole number above 0`);
  }
  // Each pairing under way needs two digits of its own, and there are 100 of them.
  if (peopleMax > 90) throw new Error('relay: peopleMax can be 90 at most');

  const digest = (v) => crypto.createHash('sha256').update(String(v)).digest();
  const sameHash = (a, b) => crypto.timingSafeEqual(a, b);
  const same = (a, b) => sameHash(digest(a), digest(b));
  const bearer = (req) => (/^Bearer (.+)$/.exec(req.headers.authorization || '') || [])[1] || '';

  // Requests counted in one window for each box or address. Ended windows are forgotten once a
  // window, so the maps hold only what was seen lately. Anyone can add an address, so those are
  // apart and have a cap; the boxes are few.
  const boxWindows = new Map(), addressWindows = new Map(); // "kind who" -> { from, count }
  let sweptAt = now();
  const ended = (w, t) => t - w.from >= WINDOW_MS || t < w.from;
  const addressOf = (req) => {
    // The last entry is the one the proxy wrote.
    const forwarded = trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() : '';
    return forwarded.slice(0, 64) || req.socket.remoteAddress || '';
  };
  // Counts the request. Gives 0 when it may go on, else the seconds until it may come again.
  function overLimit(windows, who, pairingRequest) {
    const t = now();
    if (t - sweptAt >= WINDOW_MS || t < sweptAt) {
      for (const map of [boxWindows, addressWindows]) for (const [k, w] of map) if (ended(w, t)) map.delete(k);
      sweptAt = t;
    }
    const key = `${pairingRequest ? 'pair' : 'other'} ${who}`;
    let w = windows.get(key);
    if (!w || ended(w, t)) w = { from: t, count: 0 };
    windows.delete(key); windows.set(key, w); // the last one seen is at the end
    if (addressWindows.size > addressMax) addressWindows.delete(addressWindows.keys().next().value);
    w.count += 1;
    return w.count > (pairingRequest ? pairPerMin : perMin) ? Math.ceil((w.from + WINDOW_MS - t) / 1000) : 0;
  }
  const tooMany = (req, res, seconds, error) => {
    req.resume();
    res.setHeader('retry-after', String(seconds));
    send(res, 429, { error });
  };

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

  // ---- one person's box ----------------------------------------------------------------------
  function createBox({ dataFile, brokerHash, firstPhoneToken }) {
    let gone = false; // the person was removed
    const isBroker = (token) => sameHash(digest(token), brokerHash);

    // What survives a restart: the sealed snapshot, the sealed answers the broker has not yet taken, the counter.
    let snapshot = null, snapshotAt = null, seq = 0, events = [];
    const waiters = new Set(); // broker polls that wait
    // The phone token lives in the data file; the config's value is used once, when it has none.
    let phoneToken = firstPhoneToken;
    // { commit, code, expires, tries, fetched, phonePub, reveal }; code is null once it is used.
    let pairing = null;
    const pairWaiters = new Set(); // laptop and phone polls that wait for the other side's step

    if (dataFile && fs.existsSync(dataFile)) {
      try {
        const d = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
        snapshot = isEnvelope(d.sealed) ? d.sealed : null; snapshotAt = snapshot ? (d.snapshotAt ?? null) : null;
        if (typeof d.phoneToken === 'string' && d.phoneToken && !isBroker(d.phoneToken)) phoneToken = d.phoneToken;
        seq = Number(d.seq) || 0; events = Array.isArray(d.events) ? d.events.filter((e) => isEnvelope(e?.sealed)) : [];
      } catch {
        fs.renameSync(dataFile, `${dataFile}.bad-${now()}`);
      }
    }

    function save() {
      if (!dataFile || gone) return; // a removed box leaves no file behind
      fs.mkdirSync(path.dirname(dataFile), { recursive: true, mode: 0o700 });
      const tmp = `${dataFile}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify({ sealed: snapshot, snapshotAt, seq, events, phoneToken }), { mode: 0o600 });
      fs.renameSync(tmp, dataFile);
      fs.chmodSync(dataFile, 0o600);
    }

    const drop = (since = 0) => {
      const cutoff = now() - KEEP_MS;
      const before = events.length;
      events = events.filter((e) => e.seq > since && e.at >= cutoff);
      return events.length !== before;
    };

    const newPhoneToken = () => { phoneToken = crypto.randomBytes(24).toString('base64url'); save(); };
    const wakePairing = () => { for (const wake of [...pairWaiters]) wake(); };

    // A long poll for a pairing step: answers at once when there is something, else after wait ms.
    function waitFor(req, res, url, read) {
      const wait = Math.min(Math.max(Number(url.searchParams.get('wait')) || 0, 0), pollMaxMs);
      if (read().ready || !wait) return send(res, 200, read().body);
      let timer = null;
      const done = () => { clearTimeout(timer); pairWaiters.delete(done); send(res, 200, read().body); };
      timer = setTimeout(done, wait);
      pairWaiters.add(done);
      res.on('close', () => { clearTimeout(timer); pairWaiters.delete(done); });
    }

    async function startPairing(req, res) {
      const body = await readObject(req, ANSWER_MAX);
      if (!short(body.commit)) return send(res, 400, { error: 'commit must be a short base64url string' });
      pairing = null;
      const code = freeSlot() + String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
      pairing = { commit: body.commit, code, expires: now() + pairTtlMs, tries: 0, fetched: false, phonePub: null, reveal: null };
      wakePairing();
      send(res, 200, { code, validForSeconds: Math.round(pairTtlMs / 1000) });
    }

    function pair(body, res) {
      if (!pairing || !pairing.code || now() > pairing.expires) { if (pairing && !pairing.fetched) pairing = null; return send(res, 410, { error: 'no pairing code is active' }); }
      if (!same(typeof body.code === 'string' ? body.code.slice(0, 32) : '', pairing.code)) {
        if (++pairing.tries >= 5) pairing = null;
        return send(res, 403, { error: 'wrong pairing code' });
      }
      pairing.code = null; pairing.fetched = true;
      newPhoneToken(); // an earlier phone's token stops working
      send(res, 200, { token: phoneToken, commit: pairing.commit });
    }

    async function phoneKey(req, res) {
      const body = await readObject(req, ANSWER_MAX);
      if (!short(body.pub)) return send(res, 400, { error: 'pub must be a short base64url string' });
      if (!pairing || !pairing.fetched || pairing.phonePub) return send(res, 409, { error: 'the phone key is not expected now' });
      pairing.phonePub = body.pub;
      wakePairing();
      send(res, 200, { ok: true });
    }

    async function reveal(req, res) {
      const body = await readObject(req, ANSWER_MAX);
      if (!short(body.pub) || !short(body.nonce)) return send(res, 400, { error: 'pub and nonce must be short base64url strings' });
      if (!pairing || !pairing.phonePub) return send(res, 409, { error: 'the phone key is not there yet' });
      pairing.reveal = { pub: body.pub, nonce: body.nonce };
      wakePairing();
      send(res, 200, { ok: true });
    }

    // A pairing that no phone joined handed out no token: cancelling it leaves the paired phone alone.
    function cancel() {
      const joined = !!pairing?.fetched;
      pairing = null;
      if (joined) newPhoneToken();
      wakePairing();
    }
    function reset() {
      snapshot = null; snapshotAt = null; events = [];
      pairing = null;
      newPhoneToken(); // saves too
      wakePairing();
    }

    async function phoneApi(req, res, url) {
      const p = url.pathname, m = req.method;
      if (m === 'GET' && p === '/api/state') {
        const t = now();
        return send(res, 200, { sealed: snapshot, now: t, laptopSeenAt: snapshotAt });
      }
      if (m === 'POST' && p === '/api/pair/key') return await phoneKey(req, res);
      if (m === 'GET' && p === '/api/pair/reveal') {
        return waitFor(req, res, url, () => ({ ready: !!pairing?.reveal, body: { pub: pairing?.reveal?.pub ?? null, nonce: pairing?.reveal?.nonce ?? null } }));
      }
      if (m === 'POST' && p === '/api/answer') {
        const body = await readObject(req, ANSWER_MAX);
        // Only an envelope is kept, whole and unread; the broker opens it and decides what it means.
        if (!isEnvelope(body.sealed)) return send(res, 400, { error: 'the answer must be a sealed envelope' });
        drop(0);
        // A full queue refuses the new answer; the ones that wait stay.
        if (events.length >= queueMax) return tooMany(req, res, QUEUE_RETRY_S, 'too many answers wait for the laptop');
        const e = { seq: ++seq, at: now(), sealed: body.sealed };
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
        const body = await readObject(req, SNAPSHOT_MAX);
        if (!isEnvelope(body.sealed)) return send(res, 400, { error: 'the snapshot must be a sealed envelope' });
        snapshot = body.sealed;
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
      if (m === 'POST' && p === '/b/pairing') return await startPairing(req, res);
      if (m === 'GET' && p === '/b/pairing') {
        return waitFor(req, res, url, () => ({ ready: !!pairing?.phonePub, body: { pub: pairing?.phonePub ?? null } }));
      }
      if (m === 'POST' && p === '/b/pairing/reveal') return await reveal(req, res);
      if (m === 'POST' && p === '/b/pairing/cancel') { await readObject(req, ANSWER_MAX); cancel(); return send(res, 200, { ok: true }); }
      if (m === 'POST' && p === '/b/reset') { await readObject(req, ANSWER_MAX); reset(); return send(res, 200, { ok: true }); }
      send(res, 404, { error: 'not found' });
    }

    return {
      phoneApi, brokerApi, pair, isBroker,
      isPhone: (token) => same(token, phoneToken),
      // The first two digits of the code under way, or null.
      slot: () => (pairing?.code && now() <= pairing.expires ? pairing.code.slice(0, 2) : null),
      lastReport: () => snapshotAt,
      wake: () => { for (const wake of [...waiters, ...pairWaiters]) wake(); },
      setBroker(hash) { brokerHash = hash; this.wake(); },
      end() { gone = true; snapshot = null; events = []; pairing = null; this.wake(); },
    };
  }

  // ---- the people ----------------------------------------------------------------------------
  // people.json: { name: { brokerHash (hex), addedAt } }. A guest's broker token itself is not kept.
  const boxes = new Map([[HOST, createBox({ dataFile: hostFile, brokerHash: digest(brokerToken), firstPhoneToken: configPhoneToken })]]);
  const peopleFile = hostFile && path.join(path.dirname(hostFile), 'people.json');
  const guestFile = (name) => hostFile && path.join(path.dirname(hostFile), 'people', `${name}.json`);
  const isName = (v) => typeof v === 'string' && /^[a-z][a-z0-9]{0,19}$/.test(v);
  const fresh = () => crypto.randomBytes(24).toString('base64url');
  let people = {};
  const openBox = (name) => boxes.set(name, createBox({ dataFile: guestFile(name), brokerHash: Buffer.from(people[name].brokerHash, 'hex'), firstPhoneToken: fresh() }));
  if (peopleFile && fs.existsSync(peopleFile)) {
    try {
      for (const [name, v] of Object.entries(JSON.parse(fs.readFileSync(peopleFile, 'utf8')))) {
        if (isName(name) && /^[0-9a-f]{64}$/.test(v?.brokerHash)) people[name] = { brokerHash: v.brokerHash, addedAt: Number(v.addedAt) || 0 };
      }
    } catch (e) {
      // The host's own box goes on. The guests are out until they are invited again.
      console.error(`relay: people.json cannot be read, so no guest is known: ${e.message}`);
      fs.renameSync(peopleFile, `${peopleFile}.bad-${now()}`);
      people = {};
    }
    for (const name of Object.keys(people)) openBox(name);
  }
  // The file first, then the memory: a disk that refuses leaves the list as it was.
  function savePeople(next) {
    if (!peopleFile) { people = next; return; }
    fs.mkdirSync(path.dirname(peopleFile), { recursive: true, mode: 0o700 });
    const tmp = `${peopleFile}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(tmp, peopleFile);
    people = next;
  }
  // A guest's file, and the copies of one that could not be read.
  function removeFiles(name) {
    if (!hostFile) return;
    const at = path.dirname(guestFile(name));
    for (const f of fs.existsSync(at) ? fs.readdirSync(at) : []) if (f.startsWith(`${name}.json`)) fs.rmSync(path.join(at, f), { force: true });
  }
  const boxOf = (test) => { for (const [name, box] of boxes) if (test(box)) return name; return null; };
  // Two digits that no pairing under way has. They tell the relay which pairing a code is for.
  function freeSlot() {
    const used = new Set([...boxes.values()].map((b) => b.slot()));
    const free = Array.from({ length: 100 }, (_, i) => String(i).padStart(2, '0')).filter((x) => !used.has(x));
    return free[crypto.randomInt(0, free.length)];
  }

  // The host's three routes. The token of a new guest is in this one answer and nowhere else.
  async function peopleApi(req, res, p) {
    if (req.method === 'GET' && p === '/b/people') {
      return send(res, 200, { people: Object.keys(people).sort().map((name) => ({ name, addedAt: people[name].addedAt, lastReport: boxes.get(name)?.lastReport() ?? null })) });
    }
    if (req.method !== 'POST' || !['/b/people', '/b/people/remove'].includes(p)) return send(res, 404, { error: 'not found' });
    const { name, again } = await readObject(req, ANSWER_MAX);
    if (!isName(name)) return send(res, 400, { error: 'a name is one short word, a to z and 0 to 9' });
    const there = Object.hasOwn(people, name);
    if (p === '/b/people/remove') {
      if (!there) return send(res, 404, { error: `there is no ${name}` });
      // Out first, whatever the disk does. The name stays on the list until the rest is done, so
      // the host sees an unfinished removal and can ask again.
      const box = boxes.get(name);
      boxes.delete(name); box?.end();
      removeFiles(name);
      const { [name]: _gone, ...rest } = people;
      savePeople(rest);
      return send(res, 200, { ok: true });
    }
    if (there && again !== true) return send(res, 409, { error: `${name} is there already` });
    if (!there && again === true) return send(res, 404, { error: `there is no ${name}` });
    if (!there && Object.keys(people).length >= peopleMax) return send(res, 409, { error: `this relay takes ${peopleMax} guests at most` });
    const token = fresh(), hash = digest(token);
    if (!boxes.has(name)) removeFiles(name); // nothing of an earlier person of that name
    savePeople({ ...people, [name]: { brokerHash: hash.toString('hex'), addedAt: there ? people[name].addedAt : now() } });
    if (boxes.has(name)) boxes.get(name).setBroker(hash); else openBox(name);
    send(res, 200, { token });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://relay');
      const p = url.pathname, m = req.method;
      // The page is served from elsewhere. Only the one allowed origin may call; the broker and
      // curl send no Origin and go on to the token check.
      const origin = req.headers.origin;
      if (origin !== undefined) {
        if (!allowOrigin || origin !== allowOrigin) return send(res, 403, { error: 'this origin is not allowed' });
        res.setHeader('access-control-allow-origin', allowOrigin);
        res.setHeader('vary', 'Origin');
      }
      // Whose box this is: the token alone says so. null: no good token.
      const token = bearer(req);
      const who = p.startsWith('/b/') ? boxOf((b) => b.isBroker(token)) : p.startsWith('/api/') ? boxOf((b) => b.isPhone(token)) : null;
      // The host's broker is never limited, so its poll and snapshot cannot be starved.
      // A wrong token is counted like anything else, for its address.
      if (!(who === HOST && p.startsWith('/b/'))) {
        const pairing = m !== 'OPTIONS' && PAIR_ROUTES.has(p);
        const seconds = who === null ? overLimit(addressWindows, addressOf(req), pairing)
          : overLimit(boxWindows, `${p.startsWith('/b/') ? 'broker' : 'phone'} ${who}`, pairing);
        if (seconds) return tooMany(req, res, seconds, 'too many requests');
      }
      if (origin !== undefined) {
        if (m === 'OPTIONS') {
          res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
          res.setHeader('access-control-allow-headers', 'authorization, content-type');
          res.setHeader('access-control-max-age', '600');
          res.writeHead(204, { 'cache-control': 'no-store' });
          return res.end();
        }
      }
      if (m === 'GET' && p === '/healthz') return send(res, 200, { ok: true });
      if (m === 'POST' && p === '/api/pair') {
        const body = await readObject(req, ANSWER_MAX);
        // The first two digits name the pairing, so a wrong guess counts against that one only.
        const code = typeof body.code === 'string' && /^\d{8}$/.test(body.code) ? body.code : '';
        const at = code ? boxOf((b) => b.slot() === code.slice(0, 2)) : null;
        if (at === null) return send(res, 410, { error: 'no pairing code is active' });
        return boxes.get(at).pair(body, res);
      }
      if (p.startsWith('/api/')) {
        if (who === null) return send(res, 401, { error: 'the phone token is required' });
        return await boxes.get(who).phoneApi(req, res, url);
      }
      if (p.startsWith('/b/')) {
        if (who === null) return send(res, 401, { error: 'the broker token is required' });
        if (p === '/b/people' || p.startsWith('/b/people/')) {
          if (who !== HOST) return send(res, 403, { error: 'only the host of this relay can do that' });
          return await peopleApi(req, res, p);
        }
        return await boxes.get(who).brokerApi(req, res, url);
      }
      send(res, 404, { error: 'not found' });
    } catch (e) {
      send(res, Number.isInteger(e.code) ? e.code : 500, { error: Number.isInteger(e.code) ? e.message : 'relay error' });
    }
  });

  // The proxy in front keeps an idle connection for 2 minutes. Node's default is 5 seconds, and a
  // request sent down a connection the relay is just closing comes back to the phone as a 502.
  server.keepAliveTimeout = 125_000;
  server.headersTimeout = 130_000;

  function close() {
    for (const box of boxes.values()) box.wake();
    return new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); });
  }

  return { server, close };
}

// ---------------------------------------------------------------------------------------------
// Config: tokens live in a config file readable by the owner only: the file FRONTDESK_RELAY_CONFIG
// names, else config.json beside this file.
export function loadConfig(file = process.env.FRONTDESK_RELAY_CONFIG || path.join(HERE, 'config.json')) {
  if (!fs.existsSync(file)) {
    const fresh = {
      port: 43000,
      listen: '127.0.0.1',
      allowOrigin: '',
      trustProxy: false,
      phoneToken: crypto.randomBytes(24).toString('base64url'),
      brokerToken: crypto.randomBytes(24).toString('base64url'),
      publicUrl: '',
      bark: { server: 'https://api.day.app', deviceKey: '', encrypt: { key: '', iv: '' } },
    };
    fs.writeFileSync(file, JSON.stringify(fresh, null, 2) + '\n', { mode: 0o600 });
  }
  fs.chmodSync(file, 0o600);
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  // A config written by hand or by deploy.sh may hold no token yet. Each missing one is made
  // once and saved, so the next start reads the same.
  const missing = ['phoneToken', 'brokerToken'].filter((k) => !cfg[k]);
  if (missing.length) {
    for (const k of missing) cfg[k] = crypto.randomBytes(24).toString('base64url');
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  return { listen: '127.0.0.1', allowOrigin: '', trustProxy: false, ...cfg };
}

function main() {
  if (process.argv.length > 2) { console.error(`relay: unknown argument ${process.argv[2]}. The relay takes none: listen, allowOrigin and the port are in its config.`); process.exit(2); }
  const configFile = process.env.FRONTDESK_RELAY_CONFIG || '';
  const cfg = loadConfig();
  const port = Number(process.env.FRONTDESK_RELAY_PORT) || Number(cfg.port) || 43000;
  const dataFile = configFile ? path.join(path.dirname(configFile), 'relay.json') : path.join(HERE, 'data', 'relay.json');
  const relay = createRelay({ phoneToken: cfg.phoneToken, brokerToken: cfg.brokerToken, dataFile, allowOrigin: cfg.allowOrigin,
    rate: cfg.rate, queueMax: cfg.queueMax, peopleMax: cfg.peopleMax, addressMax: cfg.addressMax, trustProxy: cfg.trustProxy === true });
  relay.server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.error(`relay: port ${port} is busy. Find the owner with: lsof -nP -iTCP:${port} -sTCP:LISTEN . The relay does not move to another port.`);
    else console.error(`relay: ${e.message}`);
    process.exit(1);
  });
  relay.server.listen(port, cfg.listen, () => {
    console.log(`relay: listening on ${cfg.listen}, port ${port}`);
  });
  const stop = () => relay.close().then(() => process.exit(0));
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();

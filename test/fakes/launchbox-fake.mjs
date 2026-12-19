// A fake LaunchBox for tests: an http server on port 0 that records each request's method, path
// and headers and serves what the test sets. Routes the test did not set answer 404. A route set
// to { drop: true } closes the connection without an answer.
import http from 'node:http';

export async function startLaunchBoxFake(t) {
  const requests = [];
  const routes = new Map(); // 'GET /api/v2/inbox' -> { status, body } | (req, body) => { status, body }
  let forced = null;        // { status, body } for every request
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const path = req.url;
      requests.push({ method: req.method, path, headers: req.headers, body: raw });
      const key = `${req.method} ${path.split('?')[0]}`;
      let out = forced || routes.get(key);
      if (typeof out === 'function') out = out(req, raw);
      if (out?.drop) { req.socket.destroy(); return; } // LaunchBox went away mid-request
      out = out || { status: 404, body: { error: 'not found' } };
      res.writeHead(out.status ?? 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out.body ?? {}));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const close = () => new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); });
  t?.after?.(close);
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    set(key, out) { routes.set(key, out); },
    force(out) { forced = out; },
    close,
  };
}

export const inboxBody = (handedBack = [], waiting = []) => ({ asOf: new Date(0).toISOString(), count: handedBack.length + waiting.length, waiting, handedBack, errors: [] });

// One row of GET /api/projects with the keys LaunchBox sends (rowToProject in its lib/db.js, decorated in server.js).
export const projectRow = ({ id, name = id, path, state = 'active', heldAt = null, phoneMayUnhold = false, held = 0, readyCount = 0 }) => ({
  id, name, path, state, heldAt, phoneMayUnhold, leases: { held }, readyCount, ready: { count: readyCount },
});
export const projectsBody = (rows) => ({ projects: rows });

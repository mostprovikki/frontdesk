// LaunchBox client. LaunchBox is the owner's local scheduler; it listens on loopback only and
// every request carries its capability token, read fresh from the token file each time.
import fs from 'node:fs';

export class LaunchBoxError extends Error {
  constructor(status, message) { super(message); this.name = 'LaunchBoxError'; this.status = status; }
}

const PAUSE_MODES = ['off', 'hold'];
const seg = (v) => encodeURIComponent(String(v));

export function createLaunchBox({ url, tokenFile, fetchFn = fetch } = {}) {
  const base = String(url || '').replace(/\/+$/, '');

  function token() {
    let t = '';
    try { t = fs.readFileSync(tokenFile, 'utf8').trim(); } catch { /* reported below */ }
    if (!t) throw new LaunchBoxError(0, `launchbox: no token in ${tokenFile}`);
    return t;
  }

  async function req(method, path, body) {
    const headers = { authorization: `Bearer ${token()}` };
    const write = method !== 'GET';
    if (write) headers['content-type'] = 'application/json';
    let res;
    try {
      res = await fetchFn(base + path, {
        method, headers, body: write ? JSON.stringify(body ?? {}) : undefined, signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new LaunchBoxError(0, `launchbox: cannot reach ${base} (${e.cause?.code || e.message})`);
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) throw new LaunchBoxError(res.status, `launchbox: ${method} ${path.split('?')[0]} ${res.status} ${data?.error || ''}`.trim());
    return data;
  }

  return {
    inbox: () => req('GET', '/api/v2/inbox'),
    runs({ status, limit } = {}) {
      const q = new URLSearchParams();
      if (status) q.set('status', status);
      if (limit) q.set('limit', String(limit));
      const qs = q.toString();
      return req('GET', `/api/runs${qs ? `?${qs}` : ''}`);
    },
    projects: () => req('GET', '/api/projects'),
    jobs: () => req('GET', '/api/jobs'),
    pauseStatus: () => req('GET', '/api/pause'),
    usage: () => req('GET', '/api/usage'),
    stopRun: (runId) => req('POST', `/api/runs/${seg(runId)}/stop`),
    holdBead: (projectId, beadId) => req('POST', `/api/v2/projects/${seg(projectId)}/beads/${seg(beadId)}/hold`),
    pollProject: (projectId) => req('POST', `/api/projects/${seg(projectId)}/poll`),
    async pause(mode) {
      if (!PAUSE_MODES.includes(mode)) throw new LaunchBoxError(0, `launchbox: pause mode must be ${PAUSE_MODES.join(' or ')}`);
      return req('PUT', '/api/pause', { mode });
    },
  };
}

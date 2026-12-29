// LaunchBox client. LaunchBox is the owner's local scheduler; it listens on loopback only and
// every request carries its capability token, read fresh from the token file each time.
import fs from 'node:fs';

export class LaunchBoxError extends Error {
  // `code` and `reason` are LaunchBox's own words for a refusal (its body's `code` and `error`).
  constructor(status, message, { code = null, reason = null } = {}) {
    super(message); this.name = 'LaunchBoxError'; this.status = status; this.code = code; this.reason = reason;
  }
}

const PAUSE_MODES = ['off', 'hold'];
const seg = (v) => encodeURIComponent(String(v));

// Stands in where the config says launchbox: false. Every request fails, and `off` says why nobody
// should make one.
export const noLaunchBox = () => new Proxy({ off: true }, {
  get: (o, k) => (k === 'off' ? true : async () => { throw new LaunchBoxError(0, 'LaunchBox is switched off on this Mac'); }),
});

// The bead runs that have not ended: { id, projectId, title, startedAt, stopping }. A run names only its
// job; the job's params name the project and the bead (LaunchBox, lib/projects.js). A job that is no
// bead is left out. jobs: the list of lb.jobs(), where it was read already.
export async function liveBeadRuns(lb, jobs = null) {
  const list = jobs ?? (await lb.jobs())?.jobs ?? [];
  const byId = new Map(list.map((j) => [j.id, j]));
  const out = [];
  for (const status of ['running', 'queued']) {
    for (const r of (await lb.runs({ status, limit: 200 }))?.runs || []) {
      const job = byId.get(r.jobId), p = job?.params;
      if (r.status !== status || !p?._beadId || !p._projectId) continue;
      out.push({ id: r.id, projectId: p._projectId, title: p._beadTitle || p._beadId, startedAt: r.startedAt ?? null, stopping: !!r.meta?.stopReason });
    }
  }
  return out;
}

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
    if (!res.ok) {
      const own = (v) => (typeof v === 'string' && v ? v : null);
      throw new LaunchBoxError(res.status, `launchbox: ${method} ${path.split('?')[0]} ${res.status} ${data?.error || ''}`.trim(), { code: own(data?.code), reason: own(data?.error) });
    }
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
    // Retry one handed-back bead now; `runId` is the hand-back the owner saw.
    retryBead: (projectId, beadId, runId) => req('POST', `/api/v2/projects/${seg(projectId)}/beads/${seg(beadId)}/retry`, { runId }),
    holdProject: (projectId) => req('POST', `/api/v2/projects/${seg(projectId)}/hold`),
    // One argument only: the broker is never "at the Mac", so nothing here can send `atMac`.
    unholdProject: (projectId) => req('DELETE', `/api/v2/projects/${seg(projectId)}/hold`),
    async pause(mode) {
      if (!PAUSE_MODES.includes(mode)) throw new LaunchBoxError(0, `launchbox: pause mode must be ${PAUSE_MODES.join(' or ')}`);
      return req('PUT', '/api/pause', { mode });
    },
  };
}

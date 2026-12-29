// The broker's side of the relay: put the sealed snapshot, take the queued sealed answers, run a
// pairing (the commitment goes in, a code of 8 digits comes out; then the phone's key, the reveal) or reset it. Outbound requests only. It passes
// envelopes through and opens nothing.
export class RelayError extends Error {
  constructor(status, message) { super(message); this.name = 'RelayError'; this.status = status; }
}

export function createRelayClient({ url, token, fetchFn = fetch } = {}) {
  const base = String(url || '').replace(/\/+$/, '');

  async function call(method, path, body, timeoutMs = 15_000) {
    let res;
    try {
      res = await fetchFn(base + path, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new RelayError(0, `relay: cannot reach ${base} (${e.cause?.code || e.name})`);
    }
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok) throw new RelayError(res.status, `relay: ${method} ${path.split('?')[0]} ${res.status} ${data?.error || ''}`.trim());
    return data;
  }

  return {
    putSnapshot: (sealed) => call('PUT', '/b/snapshot', { sealed }),
    poll: (since = 0, waitMs = 25_000) => call('GET', `/b/poll?since=${Number(since) || 0}&wait=${Number(waitMs) || 0}`, undefined, (Number(waitMs) || 0) + 15_000),
    startPairing: async (commit) => (await call('POST', '/b/pairing', { commit })).code,
    // The phone's public key, or null when none came within waitMs.
    phoneKey: async (waitMs = 25_000) => (await call('GET', `/b/pairing?wait=${Number(waitMs) || 0}`, undefined, (Number(waitMs) || 0) + 15_000)).pub ?? null,
    reveal: (pub, nonce) => call('POST', '/b/pairing/reveal', { pub, nonce }),
    cancelPairing: () => call('POST', '/b/pairing/cancel', {}),
    reset: () => call('POST', '/b/reset', {}),
    // The host's three: who else uses this relay, a box for one more, and one less.
    people: async () => (await call('GET', '/b/people')).people,
    invite: async (name, again = false) => (await call('POST', '/b/people', { name, ...(again ? { again: true } : {}) })).token,
    removePerson: (name) => call('POST', '/b/people/remove', { name }),
  };
}

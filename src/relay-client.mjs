// The broker's side of the relay: put the snapshot, take the queued answers, ask for a pairing
// code. Outbound requests only.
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
    putSnapshot: (snapshot) => call('PUT', '/b/snapshot', snapshot),
    poll: (since = 0, waitMs = 25_000) => call('GET', `/b/poll?since=${Number(since) || 0}&wait=${Number(waitMs) || 0}`, undefined, (Number(waitMs) || 0) + 15_000),
    newPairingCode: async () => (await call('POST', '/b/pairing', {})).code,
  };
}

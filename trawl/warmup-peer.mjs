// A container that prepares sessions before it opens its port holds it only while another container under the same
// network alias serves: alone, after a reboot or a crash, it opens at once.
import { lookup as dnsLookup } from 'node:dns/promises';
import { networkInterfaces } from 'node:os';

const PEER_TIMEOUT_MS = 2_000;

// What `read` makes of the first good answer to `path` from another container under `host`; null without one.
async function ask(host, port, path, read, { lookup = dnsLookup, interfaces = networkInterfaces,
  fetcher = fetch, timeoutMs = PEER_TIMEOUT_MS } = {}) {
  let addresses;
  try { addresses = await lookup(host, { all: true }); } catch { return null; }
  const own = new Set(Object.values(interfaces()).flat().map(entry => entry?.address));
  for (const { address, family } of addresses) {
    if (own.has(address)) continue;
    const origin = family === 6 ? `http://[${address}]:${port}` : `http://${address}:${port}`;
    try {
      const response = await fetcher(`${origin}${path}`, { signal: AbortSignal.timeout(timeoutMs) });
      if (response.ok) return await read(response);
      await response.body?.cancel();
    } catch { /* That address does not serve. */ }
  }
  return null;
}

/** Whether another container under the network name `host` answers its health check on `port`. */
export async function warmupPeerServing(host, port, options) {
  return await ask(host, port, '/health', async response => { await response.body?.cancel(); return true; }, options) ?? false;
}

/** The metrics of another container under the network name `host`, as text; null when none answers. */
export async function warmupPeerMetrics(host, port, options) {
  return ask(host, port, '/metrics', response => response.text(), options);
}

import { describe, expect, it } from 'vitest';
import { ProxyAgent } from 'undici';
import { PolarisTracker } from './adapter.js';

describe('polaris-transport live retrieval', () => {
  const ready = Boolean(process.env.POLARIS_TRANSPORT_PROXY_URL);
  async function lookup(number: string) {
    const proxy = new URL(process.env.POLARIS_TRANSPORT_PROXY_URL!);
    const dispatcher = new ProxyAgent({ uri: proxy.origin, ...(proxy.username
      ? { token: `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}` } : {}) });
    try {
      const fetcher: typeof fetch = (input, init) => fetch(input, { ...init, dispatcher } as RequestInit);
      return await new PolarisTracker({ fetcher }).fetch(number, { budgetMs: 30_000 });
    } finally { await dispatcher.close(); }
  }

  it.skipIf(!ready || !process.env.POLARIS_TRANSPORT_TRACKING_NUMBER)('reads a PRO through a route the trace service answers', async () => {
    const result = await lookup(process.env.POLARIS_TRANSPORT_TRACKING_NUMBER!);
    expect(result.last_status_text).toBeTruthy();
    expect(result.events!.every(event => event.description && event.time)).toBe(true);
  }, 40_000);

  it.skipIf(!ready || !process.env.POLARIS_TRANSPORT_UNKNOWN_NUMBER)('preserves the trace service\'s negative answer', async () => {
    await expect(lookup(process.env.POLARIS_TRANSPORT_UNKNOWN_NUMBER!)).rejects.toHaveProperty('kind', 'not_found');
  }, 40_000);
});

import { ProxyAgent } from 'undici';
import { describe, expect, it } from 'vitest';
import { WardTracker } from './adapter.js';

// Ward's tracker answers only connections from the United States and Canada: the lookup goes through a proxy there.
const ready = Boolean(process.env.WARD_TRUCKING_PROXY_URL);

async function lookup(number: string) {
  const proxy = new URL(process.env.WARD_TRUCKING_PROXY_URL!);
  const dispatcher = new ProxyAgent({ uri: proxy.origin, ...(proxy.username
    ? { token: `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}` } : {}) });
  try {
    const fetcher: typeof fetch = (input, init) => fetch(input, { ...init, dispatcher } as RequestInit);
    return await new WardTracker({ fetcher }).fetch(number, { budgetMs: 30_000 });
  } finally {
    await dispatcher.close();
  }
}

describe('Ward Transport & Logistics live', () => {
  it.skipIf(!ready || !process.env.WARD_TRUCKING_TRACKING_NUMBER)('reads a PRO\'s movements', async () => {
    const result = await lookup(process.env.WARD_TRUCKING_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every(event => !/^Received by\b/i.test(event.description ?? ''))).toBe(true);
  }, 40_000);

  it.skipIf(!ready || !process.env.WARD_TRUCKING_UNKNOWN_NUMBER)('answers not found for a PRO Ward does not hold', async () => {
    await expect(lookup(process.env.WARD_TRUCKING_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 40_000);
});

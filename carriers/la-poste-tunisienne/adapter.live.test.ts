import { describe, expect, it } from 'vitest';
import { ProxyAgent } from 'undici';
import { LaPosteTunisienneTracker } from './adapter.js';

describe('la-poste-tunisienne country-scoped retrieval', () => {
  const ready = Boolean(process.env.LA_POSTE_TUNISIENNE_PROXY_URL);
  async function lookup(number: string) {
    const proxy = new URL(process.env.LA_POSTE_TUNISIENNE_PROXY_URL!);
    const dispatcher = new ProxyAgent({ uri: proxy.origin,
      token: `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}` });
    try {
      const fetcher: typeof fetch = (input, init) => fetch(input, { ...init, dispatcher } as RequestInit);
      return await new LaPosteTunisienneTracker({ fetcher }).fetch(number, { budgetMs: 50_000 });
    } finally { await dispatcher.close(); }
  }

  it.skipIf(!ready || !process.env.LA_POSTE_TUNISIENNE_TRACKING_NUMBER)('reads the item history through Tunisian egress', async () => {
    const result = await lookup(process.env.LA_POSTE_TUNISIENNE_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every(event => event.description && event.local_time)).toBe(true);
  }, 60_000);

  it.skipIf(!ready || !process.env.LA_POSTE_TUNISIENNE_UNKNOWN_NUMBER)('preserves the tracker\'s negative answer', async () => {
    await expect(lookup(process.env.LA_POSTE_TUNISIENNE_UNKNOWN_NUMBER!)).rejects.toHaveProperty('kind', 'not_found');
  }, 60_000);
});

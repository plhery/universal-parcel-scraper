import { ProxyAgent } from 'undici';
import { describe, expect, it } from 'vitest';
import { HerculesTracker } from './adapter.js';

// Hercules refuses the tracking post from Europe: the lookup goes through a proxy in the United States or Canada.
const ready = Boolean(process.env.HERCULES_FREIGHT_PROXY_URL);

async function lookup(number: string) {
  const proxy = new URL(process.env.HERCULES_FREIGHT_PROXY_URL!);
  const dispatcher = new ProxyAgent({ uri: proxy.origin, ...(proxy.username
    ? { token: `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}` } : {}) });
  try {
    const fetcher: typeof fetch = (input, init) => fetch(input, { ...init, dispatcher } as RequestInit);
    return await new HerculesTracker({ fetcher }).fetch(number, { budgetMs: 30_000 });
  } finally {
    await dispatcher.close();
  }
}

describe('Hercules Freight live', () => {
  it.skipIf(!ready || !process.env.HERCULES_FREIGHT_TRACKING_NUMBER)('reads a PRO\'s milestones', async () => {
    const result = await lookup(process.env.HERCULES_FREIGHT_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every(event => Boolean(event.time)
      && (event.stage !== undefined || /^(?:Pro on Hold|Appt scheduled for )/.test(event.description ?? '')))).toBe(true);
  }, 40_000);

  it.skipIf(!ready || !process.env.HERCULES_FREIGHT_UNKNOWN_NUMBER)('answers not found for a PRO Hercules does not hold', async () => {
    await expect(lookup(process.env.HERCULES_FREIGHT_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 40_000);
});

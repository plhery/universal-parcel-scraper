import { describe, expect, it } from 'vitest';
import { createTracker } from '../../facade/index.js';

const { TEMU_ORDER_TRACKING_URL: link, TEMU_ORDER_TRACKING_NUMBER: number, FLARESOLVERR_URL: trawlUrl } = process.env;

describe('Temu order live tracking links', () => {
  it.skipIf(!link || !number || !trawlUrl)('reads the steps of the supplied Share tracking link', { timeout: 90_000 }, async () => {
    const answer = await createTracker({ providers: [], trawlUrl }).track({ carrier: 'temu-order', number: number!, trackingUrl: link! });
    expect(answer).toMatchObject({ carrier: 'temu-order', source: 'temu-order' });
    expect(answer.result.current_stage).toBeDefined();
    expect(answer.result.events?.length).toBeGreaterThan(0);
    expect(JSON.stringify(answer)).not.toContain(new URL(link!).pathname.slice(1));
  });
});

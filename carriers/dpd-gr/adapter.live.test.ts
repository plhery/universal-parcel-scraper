import { describe, expect, it } from 'vitest';
import { TrawlClient } from '../../core/transport/index.js';
import { DpdGrTracker } from './adapter.js';

const trawl = TrawlClient.fromEnvironment();

describe('DPD Greece live retrieval', () => {
  it.skipIf(!trawl || !process.env.DPD_GR_TRACKING_NUMBER)('retrieves dated history for the requested waybill through the tracker page', async () => {
    const result = await new DpdGrTracker({ trawl }).fetch(process.env.DPD_GR_TRACKING_NUMBER!, { budgetMs: 60_000 });
    expect(result.events?.length).toBeGreaterThan(0);
    expect(result.events!.every(event => event.time && event.provider_code)).toBe(true);
  }, 70_000);

  it.skipIf(!trawl || !process.env.DPD_GR_UNKNOWN_NUMBER)('reads the not-found page for an unknown waybill as not found', async () => {
    await expect(new DpdGrTracker({ trawl }).fetch(process.env.DPD_GR_UNKNOWN_NUMBER!, { budgetMs: 60_000 }))
      .rejects.toMatchObject({ kind: 'not_found' });
  }, 70_000);
});

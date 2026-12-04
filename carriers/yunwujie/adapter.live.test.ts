import { describe, expect, it } from 'vitest';
import { YunwujieTracker } from './adapter.js';

describe('YUNWUJIE live retrieval', () => {
  it.skipIf(!process.env.YUNWUJIE_TRACKING_NUMBER)('retrieves the shipment’s history', async () => {
    const result = await new YunwujieTracker().fetch(process.env.YUNWUJIE_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    // Every row keeps its wall clock.
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.YUNWUJIE_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new YunwujieTracker().fetch(process.env.YUNWUJIE_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});

import { describe, expect, it } from 'vitest';
import { createTracker } from '../../facade/index.js';

describe('Budbee live tracking links', () => {
  it.skipIf(!process.env.BUDBEE_TRACKING_NUMBER || !process.env.BUDBEE_TRACKING_URL)('retrieves the parcel from the supplied link', async () => {
    const answer = await createTracker({ providers: [] }).track({ carrier: 'budbee', number: process.env.BUDBEE_TRACKING_NUMBER!, trackingUrl: process.env.BUDBEE_TRACKING_URL! });
    expect(answer).toMatchObject({ carrier: 'budbee', source: 'budbee' });
    expect(answer.result.current_stage).toBeTruthy();
    expect(answer.result.events.every(event => event.time && event.description)).toBe(true);
  });
});

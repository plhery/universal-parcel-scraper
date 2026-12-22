import { describe, expect, it } from 'vitest';
import { TrawlClient } from '../../core/transport/trawl.js';
import { StallionTracker } from './adapter.js';

const trawl = process.env.TRAWL_URL ? new TrawlClient(process.env.TRAWL_URL) : null;

describe('Stallion Express live browser retrieval', () => {
  it.skipIf(!trawl || !process.env.STALLION_EXPRESS_TRACKING_NUMBER)('retrieves the shipment history', async () => {
    const result = await new StallionTracker({ trawl }).fetch(process.env.STALLION_EXPRESS_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => /Z$/.test(event.time ?? ''))).toBe(true);
    expect(result.last_status_text).toBeTruthy();
  });
  it.skipIf(!trawl || !process.env.STALLION_EXPRESS_UNKNOWN_NUMBER)('identifies the not-found answer', async () => {
    await expect(new StallionTracker({ trawl }).fetch(process.env.STALLION_EXPRESS_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  });
});

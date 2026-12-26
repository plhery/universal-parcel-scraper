import { describe, expect, it } from 'vitest';
import { DHLSessionError, DHLTracker } from './adapter.js';
import { askWithPostcode, readPointReply } from './point.js';

const endpoint = process.env.DHL_DEVTOOLS_WS_ENDPOINT?.trim() || '', number = process.env.DHL_TRACKING_NUMBER?.trim() || '';

describe('DHL public tracking live', () => {
  it('distinguishes an explicit no-data response from a rejected HTTP session', async () => {
    try {
      const result = await new DHLTracker({ directTimeoutMs: 20_000, trawl: null }).fetch('LF000000005DE');
      expect(result).toMatchObject({ status: 'unknown', events: [], expected_delivery: null });
    } catch (error) {
      expect(error).toBeInstanceOf(DHLSessionError);
    }
  });

  it.skipIf(!endpoint || !number)('gets DHL’s own refusal of a wrong postcode through its page', async () => {
    const reply = await askWithPostcode({ endpoint, number, postcode: '10115', timeoutMs: 25_000 });
    expect(() => readPointReply(reply, number)).toThrow(expect.objectContaining({ reason: 'postcode_mismatch' }));
  }, 30_000);
});

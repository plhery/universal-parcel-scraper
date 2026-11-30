import { describe, expect, it } from 'vitest';
import { YbdTracker } from './adapter.js';

// ParcelPanel's public sample, unless another is set outside the repository, and a number in the same layout whose
// serial sits far below the range in use.
const NUMBER = process.env.YBDEXPRESS_TRACKING_NUMBER ?? 'JCZ0716018213DH';
const UNKNOWN = process.env.YBDEXPRESS_UNKNOWN_NUMBER ?? 'JCZ0000000000DH';

describe('Ybd Express live retrieval', () => {
  it('retrieves the waybill history', async () => {
    const result = await new YbdTracker().fetch(NUMBER);
    expect(result.events!.length).toBeGreaterThan(0);
    // A scan has its instant when its row states an offset, else its wall clock; none is still ahead of the lookup.
    expect(result.events!.every((event) => event.description
      && (event.time ? Date.parse(event.time) <= Date.now() : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(event.local_time))))).toBe(true);
  }, 30_000);

  it('reads an unknown waybill as not found', async () => {
    // The platform answers "service is busy" to a lookup sent right after another.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await expect(new YbdTracker().fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});

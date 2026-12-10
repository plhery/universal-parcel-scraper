import { describe, expect, it } from 'vitest';
import { UnLineTracker } from './adapter.js';

describe('Un-line live retrieval', () => {
  it.skipIf(!process.env.UN_LINE_TRACKING_NUMBER)('retrieves the shipment’s scans', async () => {
    const result = await new UnLineTracker().fetch(process.env.UN_LINE_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    // Every scan keeps its wall clock.
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.UN_LINE_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new UnLineTracker().fetch(process.env.UN_LINE_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});

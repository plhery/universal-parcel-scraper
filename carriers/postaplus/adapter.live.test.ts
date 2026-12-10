import { describe, expect, it } from 'vitest';
import { PostaPlusTracker } from './adapter.js';

describe('PostaPlus live retrieval', () => {
  it.skipIf(!process.env.POSTAPLUS_TRACKING_NUMBER)('retrieves the waybill’s scans', async () => {
    const result = await new PostaPlusTracker().fetch(process.env.POSTAPLUS_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    // Asked on UTC, every scan is an instant.
    expect(result.events!.every((event) => event.description && event.time?.endsWith('Z') && !event.local_time)).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.POSTAPLUS_UNKNOWN_NUMBER)('reads an unknown waybill as not found', async () => {
    await expect(new PostaPlusTracker().fetch(process.env.POSTAPLUS_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});

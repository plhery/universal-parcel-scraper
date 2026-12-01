import { describe, expect, it } from 'vitest';
import { QianyiMujieTracker } from './adapter.js';

describe('Qianyi Mujie live retrieval', () => {
  it.skipIf(!process.env.QIANYI_MUJIE_TRACKING_NUMBER)('retrieves the parcel’s history', async () => {
    const result = await new QianyiMujieTracker().fetch(process.env.QIANYI_MUJIE_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    // Every scan keeps the wall clock the tracker gives it.
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.QIANYI_MUJIE_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new QianyiMujieTracker().fetch(process.env.QIANYI_MUJIE_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});

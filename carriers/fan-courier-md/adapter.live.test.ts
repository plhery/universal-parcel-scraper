import { describe, expect, it } from 'vitest';
import { FanCourierMdTracker } from './adapter.js';

const positive = process.env.FAN_COURIER_MD_TRACKING_NUMBER;
const unknown = process.env.FAN_COURIER_MD_UNKNOWN_NUMBER;

describe('FAN Courier Moldova live retrieval', () => {
  it.skipIf(!positive)('reads the history on wall clocks', async () => {
    const result = await new FanCourierMdTracker().fetch(positive!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 45_000);
  it.skipIf(!unknown)('reads an unknown AWB as not found', async () => {
    await expect(new FanCourierMdTracker().fetch(unknown!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});

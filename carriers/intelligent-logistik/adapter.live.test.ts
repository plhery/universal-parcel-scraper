import { describe, expect, it } from 'vitest';
import { IntelligentLogistikTracker } from './adapter.js';

const positive = process.env.INTELLIGENT_LOGISTIK_TRACKING_NUMBER;
const unknown = process.env.INTELLIGENT_LOGISTIK_UNKNOWN_NUMBER;

describe('Intelligent Logistik live retrieval', () => {
  it.skipIf(!positive)('reads the history on wall clocks', async () => {
    const result = await new IntelligentLogistikTracker().fetch(positive!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 45_000);
  it.skipIf(!unknown)('reads an unknown AWB as not found', async () => {
    await expect(new IntelligentLogistikTracker().fetch(unknown!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});

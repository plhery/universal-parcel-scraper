import { describe, expect, it } from 'vitest';
import { IntereuropaTracker } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const tracker = new IntereuropaTracker();
const LISTED = numbers.records.find((record) => record.number.startsWith('NRSI'))!.number;

describe('Intereuropa live retrieval', () => {
  it.skipIf(!process.env.INTEREUROPA_TRACKING_NUMBER)('reads a current order’s statuses', async () => {
    const { events } = await tracker.fetch(process.env.INTEREUROPA_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(events!.length).toBeGreaterThan(0);
    expect(events!.every((event) => event.description && Date.parse(event.time!) <= Date.now())).toBe(true);
  }, 30_000);

  it('tells a public order without a status from an unknown number', async () => {
    await expect(tracker.fetch(LISTED, { budgetMs: 20_000 })).rejects.toMatchObject({ name: 'NoHistoryError', reason: 'listed' });
  }, 30_000);
});

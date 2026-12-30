import { describe, expect, it } from 'vitest';
import { createTracker } from '../../facade/index.js';
import { CntoinTracker } from './adapter.js';

describe('CNTOIN live retrieval', () => {
  it.skipIf(!process.env.CNTOIN_TRACKING_NUMBER)('retrieves the history of the requested waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.CNTOIN_TRACKING_NUMBER!, carrier: 'cntoin' });
    expect(answer).toMatchObject({ carrier: 'cntoin', source: 'cntoin' });
    expect(answer.attempts[0]).toMatchObject({ source: 'cntoin', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && (event.time || event.local_time))).toBe(true);
  }, 30_000);

  it('reads the page’s own example, which the tracker no longer holds, as no history', async () => {
    await expect(new CntoinTracker().fetch('B105615218', { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
  }, 30_000);
});

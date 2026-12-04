import { describe, expect, it } from 'vitest';
import { createTracker } from '../../facade/index.js';
import { BicLogiTracker } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

// The public sample the tracker still holds, unless another number is given.
const NUMBER = process.env.BIC_LOGI_SERVICE_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('BicLogi Service live retrieval', () => {
  it('retrieves the requested delivery with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'bic-logi-service' });
    expect(answer).toMatchObject({ carrier: 'bic-logi-service', source: 'bic-logi-service' });
    expect(answer.attempts[0]).toMatchObject({ source: 'bic-logi-service', kind: 'ok' });
    // Rows on their depot's wall clock, none in the future.
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && event.local_time && event.local_time <= new Date().toISOString())).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.BIC_LOGI_SERVICE_UNKNOWN_NUMBER ?? '2712000000000';
    await expect(new BicLogiTracker().fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});

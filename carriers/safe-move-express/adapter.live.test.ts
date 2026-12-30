import { describe, expect, it } from 'vitest';
import { createTracker } from '../../facade/index.js';
import { SafeMoveTracker } from './adapter.js';

const NUMBER = process.env.SAFE_MOVE_TRACKING_NUMBER;

describe('Safe Move Express live retrieval', () => {
  it.skipIf(!NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER!, carrier: 'safe-move-express' });
    expect(answer).toMatchObject({ carrier: 'safe-move-express', source: 'safe-move-express' });
    expect(answer.attempts[0]).toMatchObject({ source: 'safe-move-express', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && event.provider_code && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown waybill as not found', async () => {
    await expect(new SafeMoveTracker().fetch('TEST0000000000', { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});

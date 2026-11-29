import { describe, expect, it } from 'vitest';
import { createTracker } from '../../facade/index.js';

// Yinghui publishes no sample, so the live test needs a waybill from outside Git.
const NUMBER = process.env.YINGHUI_TRACKING_NUMBER;

describe.skipIf(!NUMBER)('Yinghui International live retrieval', () => {
  it('retrieves the waybill history with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER!, carrier: 'yinghui' });
    expect(answer).toMatchObject({ carrier: 'yinghui', source: 'yinghui' });
    expect(answer.attempts[0]).toMatchObject({ source: 'yinghui', kind: 'ok' });
    const { result } = answer;
    expect(result.events.length).toBeGreaterThan(0);
    expect(result.events.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);
});

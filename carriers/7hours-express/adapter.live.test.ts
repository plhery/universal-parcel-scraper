import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample's tracking link, unless another is given.
const LINK = process.env.SEVEN_HOURS_TRACKING_URL ?? `https://api.7hoursexpress.com/tracking/?objectId=${numbers.records[0]!.number}`;
const ORDER = new URL(LINK).searchParams.get('objectId')!;

describe('7 Hours Express live retrieval', () => {
  it('retrieves the order its link names, or lists it without a row yet', async () => {
    const answer = await direct().track({ number: ORDER.toUpperCase(), trackingUrl: LINK }, { budgetMs: 30_000 }).catch((error: unknown) => error);
    if (answer instanceof Error) {
      // The public sample is a known order the service holds no row for.
      expect(answer).toMatchObject({ name: 'NoHistoryError', reason: 'listed' });
      return;
    }
    expect(answer).toMatchObject({ last_status_text: expect.any(String), last_update_local: expect.any(String) });
    for (const event of (answer as { events: Array<{ local_time?: string }> }).events) expect(event.local_time).toEqual(expect.any(String));
  }, 45_000);

  it('reads the order id in capitals, as a tracking number keeps it, as not found', async () => {
    const other = process.env.SEVEN_HOURS_UNKNOWN_ORDER ?? ORDER.toUpperCase();
    await expect(direct().track({ number: other.toUpperCase(), trackingUrl: `https://api.7hoursexpress.com/tracking/?objectId=${other}` }, { budgetMs: 30_000 }))
      .rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});

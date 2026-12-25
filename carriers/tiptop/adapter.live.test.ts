import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import samples from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const PUBLIC_SAMPLE = samples.records.find((record) => record.evidence === 'public_shipment_report')!.number;

describe('TipTop live retrieval', () => {
  it('retrieves the history of a public sample, or of the requested parcel, with providers disabled', async () => {
    const number = process.env.TIPTOP_TRACKING_NUMBER || PUBLIC_SAMPLE;
    const answer = await createTracker({ providers: [] }).track({ number, carrier: 'tiptop' });
    expect(answer).toMatchObject({ carrier: 'tiptop', source: 'tiptop' });
    expect(answer.attempts[0]).toMatchObject({ source: 'tiptop', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && (event.time ?? event.local_time))).toBe(true);
  }, 45_000);

  it.skipIf(!process.env.TIPTOP_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.TIPTOP_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});

import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, unless another PRO number is given.
const NUMBER = process.env.JTS_EXPRESS_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('JTS Express live retrieval', () => {
  it('retrieves the requested PRO number with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'jts-express' });
    expect(answer).toMatchObject({ carrier: 'jts-express', source: 'jts-express' });
    expect(answer.attempts[0]).toMatchObject({ source: 'jts-express', kind: 'ok' });
    const { events } = answer.result;
    expect(events.length).toBeGreaterThan(0);
    // Every scan has its wording and a clock: an instant with its offset, a wall clock or a day.
    expect(events.every((event) => event.description
      && (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/.test(String(event.time))
        || /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2})?$/.test(String(event.local_time))))).toBe(true);
    expect(JSON.stringify(answer.result)).not.toMatch(/objConsignee|objShipper|collHistories/);
  }, 30_000);

  it('recognizes the requested PRO number', async () => {
    await expect(direct().recognize!(NUMBER)).resolves.toMatchObject({ known: true });
  }, 30_000);

  it('reads an unknown PRO number as not found', async () => {
    await expect(direct().track({ number: process.env.JTS_EXPRESS_UNKNOWN_NUMBER ?? '999999990' }))
      .rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});

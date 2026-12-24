import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('J&T Express Germany live retrieval', () => {
  it.skipIf(!process.env.J_AND_T_DE_TRACKING_NUMBER)('retrieves the history of the requested waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.J_AND_T_DE_TRACKING_NUMBER!, carrier: 'j-and-t-de' });
    expect(answer).toMatchObject({ carrier: 'j-and-t-de', source: 'j-and-t-de' });
    expect(answer.attempts[0]).toMatchObject({ source: 'j-and-t-de', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    // Every scan time is an instant in UTC, the zone the request names.
    expect(answer.result.events.every((event) => event.description && !event.local_time
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(String(event.time)))).toBe(true);
  }, 45_000);

  // J&T locks a waybill after a few wrong postcodes: give the recipient's own.
  it.skipIf(!process.env.J_AND_T_DE_TRACKING_NUMBER || !process.env.J_AND_T_DE_POSTCODE)('names the pickup point of a parcel waiting there for the recipient\'s postcode, in an unchanged history', async () => {
    const number = process.env.J_AND_T_DE_TRACKING_NUMBER!;
    const anonymous = await direct().track({ number }, { budgetMs: 15_000 });
    const { pickup_point: point, ...history } = await direct().track({ number, postcode: process.env.J_AND_T_DE_POSTCODE }, { budgetMs: 15_000 });
    expect(history).toEqual(anonymous);
    if (anonymous.current_stage === 'ready_for_pickup') expect(point).toMatch(/\S\n\S/);
    else expect(point).toBeUndefined();
  }, 35_000);

  it.skipIf(!process.env.J_AND_T_DE_TRACKING_NUMBER)('recognizes the requested waybill', async () => {
    await expect(direct().recognize!(process.env.J_AND_T_DE_TRACKING_NUMBER!)).resolves.toMatchObject({ known: true });
  });

  it.skipIf(!process.env.J_AND_T_DE_UNKNOWN_NUMBER)('reads an unknown waybill as not found', async () => {
    await expect(direct().track({ number: process.env.J_AND_T_DE_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(direct().recognize!(process.env.J_AND_T_DE_UNKNOWN_NUMBER!)).resolves.toMatchObject({ known: false });
  });
});

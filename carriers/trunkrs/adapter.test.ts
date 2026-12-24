import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierDefinition, carrierRequirements, requirementSatisfied } from '../../core/catalog/index.js';
import { normalizeCarrierInputs } from '../../core/catalog/inputs.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { parseTrackingInput } from '../../core/detection/index.js';
import { InputRequiredError, InvalidInputError, NoHistoryError } from '../../core/errors/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, TRUNKRS_API, TrunkrsTracker } from './adapter.js';
import { normalizeTrunkrsNumber, normalizeTrunkrsPostcode, parseTrunkrs } from './parser.js';
import { statusMap, trunkrsStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = '400000001';
const OUT = '400000002';
const EXPECTED = '400000003';
const POSTCODE = '1000 ZZ';

type Row = Record<string, unknown>;
type Shipment = Row & { currentState: Row; stateHistory: Row[]; deliveryAttempts: Row[]; timeSlot: Row; recipientLocation: Row };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Shipment;
const changed = (name: string, change: (shipment: Shipment) => void) => {
  const shipment = fixture(name);
  change(shipment);
  return shipment;
};
/** The parcel out for delivery, put in another state later that day. */
const later = (state: string, reasonCode: string | null = null, setAt = '2026-07-14T19:00:00.000Z', more: Row = {}) => parseTrunkrs(changed('out-for-delivery', (shipment) => {
  shipment.stateHistory.push({ stateName: state, setAt, reasonCode });
  Object.assign(shipment.currentState, { stateName: state, setAt, reasonCode });
  Object.assign(shipment, more);
}), OUT);
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const failure = (pending: Promise<unknown>) => pending.then(() => undefined, (error: unknown) => error as Record<string, unknown>);

describe('Trunkrs lookup', () => {
  it('asks the tracking page’s service once, with the number and the postcode as its credentials', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('out-for-delivery')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new TrunkrsTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 400 000 002 ', ' 1000  zz ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'out_for_delivery' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(TRUNKRS_API);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'application/json', Authorization: `Basic ${btoa('400000002:1000ZZ')}`, 'User-Agent': 'SyntheticHost/1.0' } });
    expect(init!.body).toBeUndefined();
    expect(new Headers(init!.headers).has('cookie')).toBe(false);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'trunkrs', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('asks nothing without the postcode, for another shape of number, or once the lookup is cancelled', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const postcode of [undefined, null, '  ']) {
      await expect(carrier(fetcher).track({ number: OUT, postcode })).rejects.toBeInstanceOf(InputRequiredError);
    }
    await expect(carrier(fetcher).track({ number: OUT, postcode: '1000/ZZ' })).rejects.toBeInstanceOf(InvalidInputError);
    for (const number of ['40000000', '4000000000', 'A00000001', 'SAMPLEORDER', '4'.repeat(80)]) {
      await expect(carrier(fetcher).track({ number, postcode: POSTCODE }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: OUT, postcode: POSTCODE }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeTrunkrsNumber('400-000-002')).toBe(OUT);
    expect(normalizeTrunkrsPostcode(' 1000   zz ')).toBe('1000ZZ');
    expect(carrier(fetcher).recognize).toBeUndefined();
  });

  it('reads the 401 of an unknown number or a wrong postcode as inconclusive, and keeps a moved route, a block and a broken reply apart', async () => {
    const lookup = (body: unknown, init?: ResponseInit) => failure(carrier(vi.fn<typeof fetch>().mockImplementation(async () => reply(body, init)))
      .track({ number: OUT, postcode: POSTCODE }));
    expect(await lookup(fixture('unauthorized'), { status: 401 })).toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    expect(await lookup('', { status: 302, headers: { Location: 'https://trunkrs.nl/' } })).toMatchObject({ kind: 'transport' });
    for (const status of [200, 401]) {
      expect(await lookup('<!DOCTYPE html><html><title>Just a moment...</title></html>', { status, headers: { 'Content-Type': 'text/html' } }))
        .toMatchObject({ kind: 'challenge' });
    }
    expect(await lookup('{"trunkrsNr":')).toMatchObject({ kind: 'schema' });
    expect(await lookup('null')).toMatchObject({ kind: 'schema' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance'], [404, 'transport']] as const)(
    'preserves HTTP %s as %s, without a retry or the postcode in its details', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('{"message":"synthetic"}', { status,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '30' } }));
      const error = await failure(carrier(fetcher).track({ number: OUT, postcode: POSTCODE }));
      expect(error).toMatchObject({ kind, status });
      const kept = JSON.stringify({ ...error, message: error!.message });
      for (const secret of ['1000ZZ', '1000 ZZ', btoa('400000002:1000ZZ')]) expect(kept).not.toContain(secret);
      if (status === 429) expect(error).toMatchObject({ retryAfterMs: 30_000 });
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

  it('tries once more when the service cannot be reached, within the budget', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockImplementation(async () => reply(fixture('delivered')));
    await expect(carrier(fetcher).track({ number: DELIVERED, postcode: POSTCODE })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const down = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    await expect(carrier(down).track({ number: DELIVERED, postcode: POSTCODE })).rejects.toMatchObject({ kind: 'transport' });
    expect(down).toHaveBeenCalledTimes(2);
    const hanging = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    await expect(carrier(hanging).track({ number: DELIVERED, postcode: POSTCODE }, { budgetMs: 60 })).rejects.toThrow();
    expect(hanging.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
    const large = vi.fn<typeof fetch>(async () => new Response(new Uint8Array(600_000)));
    await expect(carrier(large).track({ number: DELIVERED, postcode: POSTCODE })).rejects.toThrow('unexpectedly large');
  });

  it('tracks a chosen Trunkrs parcel with its postcode, and leaves one without it to other sources', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('delivered')));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    await expect(tracker.track({ number: DELIVERED, carrier: 'trunkrs', postcode: '1000zz' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'trunkrs', source: 'trunkrs', result: { current_stage: 'delivered' } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(tracker.track({ number: DELIVERED, carrier: 'trunkrs' }, { budgetMs: 3000 }))
      .rejects.toMatchObject({ attempts: [{ source: 'trunkrs', kind: 'input_required' }] });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('Trunkrs shipments', () => {
  it('keeps a delivery to a neighbour with each state once, who took it and where it was to go', () => {
    const result = normalizeCarrierResult(parseTrunkrs(fixture('delivered'), DELIVERED));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', expected_delivery: null,
      last_status_text: 'Shipment delivered at neighbour (Voorbeeldstraat 3)', delivered_at: result.events![0]!.time, signed_by: 'Robin Voorbeeld',
      sender_name: 'Example Shop', receiver_name: 'Sam Sample', receiver_address: 'Voorbeeldstraat 1\n1000ZZ Voorbeeldstad', destination_country: 'NL', delivery_note: 'Door code 0000' });
    expect(viewerText(result)).not.toMatch(/Door code|Voorbeeldstraat 1|Sam Sample/);
    expect(result).not.toHaveProperty('expected_delivery_from');
    expect(result.events!.map((event) => [new Date(event.time!).toISOString().slice(0, 16), event.provider_code, event.stage, event.description])).toEqual([
      ['2026-03-04T18:22', 'SHIPMENT_DELIVERED_TO_NEIGHBOR', 'delivered', 'Shipment delivered at neighbour (Voorbeeldstraat 3)'],
      ['2026-03-04T15:20', 'SHIPMENT_ACCEPTED_BY_DRIVER', 'out_for_delivery', 'On its way'],
      ['2026-03-04T10:12', 'SHIPMENT_SORTED', 'in_transit', 'Sorted'],
      ['2026-03-03T18:45', 'SHIPMENT_NOT_DELIVERED:RECIPIENT_NOT_AT_HOME', 'failed_attempt', 'Shipment was not delivered (nobody was at home)'],
      ['2026-03-03T15:10', 'SHIPMENT_ACCEPTED_BY_DRIVER', 'out_for_delivery', 'On its way'],
      ['2026-03-03T13:40', 'SHIPMENT_SORTED_AT_SUB_DEPOT', 'in_transit', 'Sorted at sub-depot'],
      ['2026-03-03T10:05', 'SHIPMENT_SORTED', 'in_transit', 'Sorted'],
      ['2026-03-02T12:00', 'DATA_PROCESSED', 'registered', 'Shipment expected'],
    ]);
  });

  it('leaves out the staff’s notes, the route and the positions', () => {
    const kept = JSON.stringify([parseTrunkrs(fixture('delivered'), DELIVERED), parseTrunkrs(fixture('out-for-delivery'), OUT)]);
    for (const value of ['sample-staff', 'Handsorted', 'synthetic-route', 'ON_ROUTE', '52.', 'B.V.', 'driverId']) expect(kept, value).not.toContain(value);
  });

  it('gives the driver’s window, and the planned slot of a parcel that is only announced', () => {
    const out = parseTrunkrs(fixture('out-for-delivery'), OUT);
    expect(out).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'On its way' });
    expect([out.expected_delivery_from, out.expected_delivery].map((time) => Date.parse(time!))).toEqual(['2026-07-14T16:40:00Z', '2026-07-14T17:10:00Z'].map(Date.parse));
    expect(out).not.toHaveProperty('delivered_at');
    const expected = parseTrunkrs(fixture('expected'), EXPECTED);
    expect(expected).toMatchObject({ current_stage: 'registered', last_status_text: 'Shipment expected' });
    expect(expected.events).toHaveLength(1);
    expect(Date.parse(expected.expected_delivery!)).toBe(Date.parse('2026-05-13T20:30:00Z'));
    for (const timeSlot of [null, {}, { from: '2026-05-13T20:30:00Z', to: '2026-05-13T15:00:00Z' }, { from: 'today', to: 'tonight' }]) {
      const result = parseTrunkrs(changed('expected', (shipment) => { shipment.timeSlot = timeSlot as Row; }), EXPECTED);
      expect(result.expected_delivery).toBeNull();
      expect(result).not.toHaveProperty('expected_delivery_from');
    }
  });

  it('drops the window a missed round or a later scan has left behind, and takes the next day’s', () => {
    const evening = { from: '2026-07-14T19:30:00.000Z', to: '2026-07-14T20:30:00.000Z' };
    const tomorrow = { from: '2026-07-15T15:00:00.000Z', to: '2026-07-15T20:30:00.000Z' };
    expect(later('SHIPMENT_SORTED').expected_delivery).toBeNull();
    for (const [state, reason] of [['SHIPMENT_NOT_DELIVERED', 'RECIPIENT_NOT_AT_HOME'], ['SHIPMENT_NOT_DELIVERED', 'NO_TIME_LEFT_IN_TIMESLOT'],
      ['SHIPMENT_DELAYED_AFTER_SORTED', null], ['EXCEPTION_SHIPMENT_MISS_SORTED', null]] as const) {
      expect(later(state, reason, undefined, { timeSlot: evening }).expected_delivery, state).toBeNull();
      expect(Date.parse(later(state, reason, undefined, { timeSlot: tomorrow }).expected_delivery!), state).toBe(Date.parse(tomorrow.to));
    }
    for (const state of ['EXCEPTION_SHIPMENT_LOST', 'RETURN_SHIPMENT_TO_SENDER', 'EXCEPTION_SHIPMENT_CANCELLED_BY_SENDER']) {
      expect(later(state, null, undefined, { timeSlot: tomorrow }).expected_delivery, state).toBeNull();
    }
  });

  it('reads the way back as an exception until the shop has the parcel', () => {
    for (const state of ['RETURN_SHIPMENT_TO_SENDER', 'RETURN_ASSIGNED_TO_LINEHAUL', 'RETURN_ACCEPTED_BY_PICKUP_DRIVER', 'EXCEPTION_RETURN_NOT_ACCEPTED_BY_SENDER']) {
      const back = later(state);
      expect(back, state).toMatchObject({ status: 'exception', current_stage: 'exception' });
      expect(back.events![0], state).toMatchObject({ stage: 'exception', return_state: 'under_way' });
      expect(back.events![1], state).not.toHaveProperty('return_state');
    }
    const arrived = later('RETURN_ACCEPTED_BY_SENDER');
    expect(arrived).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(arrived.events![0]).not.toHaveProperty('return_state');
    expect(later('EXCEPTION_SHIPMENT_LOST').events![0]).not.toHaveProperty('return_state');
  });

  it('stages a parcel that was not delivered by its reason', () => {
    expect(later('SHIPMENT_NOT_DELIVERED', 'BUSINESS_CLOSED')).toMatchObject({ current_stage: 'failed_attempt',
      last_status_text: 'Shipment was not delivered (the business address was closed)' });
    expect(later('SHIPMENT_NOT_DELIVERED')).toMatchObject({ current_stage: 'failed_attempt', last_status_text: 'Shipment was not delivered' });
    expect(later('SHIPMENT_NOT_DELIVERED', 'NOT_PLANNED')).toMatchObject({ current_stage: 'in_transit' });
    expect(later('SHIPMENT_NOT_DELIVERED', 'REFUSED_BY_CUSTOMER')).toMatchObject({ current_stage: 'exception' });
    // A reason the page does not know keeps the failed attempt, in its own words.
    expect(later('SHIPMENT_NOT_DELIVERED', 'SAMPLE_REASON')).toMatchObject({ current_stage: 'failed_attempt',
      last_status_text: 'Shipment was not delivered (sample reason)' });
    // The reason is read from whichever row has it.
    const result = parseTrunkrs(changed('out-for-delivery', (shipment) => {
      shipment.stateHistory.push({ stateName: 'SHIPMENT_NOT_DELIVERED', setAt: '2026-07-14T19:00:00.000Z', reasonCode: null });
      Object.assign(shipment.currentState, { stateName: 'SHIPMENT_NOT_DELIVERED', setAt: '2026-07-14T19:00:00.200Z', reasonCode: 'BAD_ADDRESS' });
    }), OUT);
    expect(result.events!.filter((event) => event.stage === 'failed_attempt').map((event) => event.provider_code)).toEqual(['SHIPMENT_NOT_DELIVERED:BAD_ADDRESS']);
  });

  it('keeps the stage of a parcel whose delivery is only changed', () => {
    const moved = later('CHANGE_SHIPMENT_POST_PONED', null, undefined, { timeSlot: { from: '2026-07-16T15:00:00Z', to: '2026-07-16T20:30:00Z' } });
    expect(moved).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Delivery postponed' });
    expect(moved.events![0]).not.toHaveProperty('stage');
    expect(Date.parse(moved.expected_delivery!)).toBe(Date.parse('2026-07-16T20:30:00Z'));
  });

  it('counts a shipment only when it bears the number asked', () => {
    expect(() => parseTrunkrs(fixture('delivered'), OUT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseTrunkrs(changed('delivered', (shipment) => { shipment.trunkrsNr = 400000001; }), DELIVERED)).toMatchObject({ current_stage: 'delivered' });
    expect(() => parseTrunkrs(changed('delivered', (shipment) => { delete shipment.trunkrsNr; }), DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a shipment without a state as no history, and rejects a changed reply', () => {
    expect(() => parseTrunkrs(changed('expected', (shipment) => { shipment.currentState = null as never; }), EXPECTED)).toThrow(NoHistoryError);
    for (const change of [
      (shipment: Shipment) => { shipment.stateHistory = 'none' as never; },
      (shipment: Shipment) => { shipment.stateHistory = [null as never]; },
      (shipment: Shipment) => { shipment.stateHistory[0]!.setAt = '2026-03-02 12:00'; },
      (shipment: Shipment) => { delete shipment.stateHistory[0]!.setAt; },
      (shipment: Shipment) => { delete shipment.stateHistory[0]!.stateName; },
      (shipment: Shipment) => { shipment.stateHistory[0]!.stateName = 'Shipment sorted!'; },
      (shipment: Shipment) => { shipment.stateHistory[0]!.reasonCode = { code: 1 }; },
      (shipment: Shipment) => { shipment.stateHistory = Array.from({ length: 501 }, () => shipment.stateHistory[0]!); },
      (shipment: Shipment) => { shipment.currentState = 'SHIPMENT_DELIVERED' as never; },
      (shipment: Shipment) => { shipment.recipientLocation = [] as never; },
    ]) {
      expect(() => parseTrunkrs(changed('delivered', change), DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseTrunkrs(null, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});

describe('Trunkrs numbers, postcode and links', () => {
  it('lets the form take a Dutch or Belgian postcode beside the number, or none', () => {
    expect(carrierDefinition('trunkrs').tracking).toMatchObject({ adapter: 'trunkrs' });
    expect(carrierDefinition('trunkrs').tracking).not.toHaveProperty('recognition');
    const [requirement] = carrierRequirements('trunkrs', DELIVERED);
    expect(requirement).toMatchObject({ field: 'postcode', validator: 'internationalPostcode', autoComplete: 'postal-code', optional: true });
    expect(requirementSatisfied(requirement!, '  ')).toBe(true);
    for (const value of ['1000 ZZ', '1000zz', '1000']) expect(requirementSatisfied(requirement!, value), value).toBe(true);
    for (const value of ['0100 ZZ', '1000 Z', '10001', 'ZZ1000']) expect(requirementSatisfied(requirement!, value), value).toBe(false);
    // Browsers compile the field's pattern with the `v` flag.
    expect(() => new RegExp(requirement!.pattern!, 'v')).not.toThrow();
    expect(normalizeCarrierInputs('trunkrs', DELIVERED, '', ' 1000  zz ')).toEqual({ trackingUrl: null, postcode: '1000 ZZ', phoneDigits: null, houseNumber: null });
    expect(normalizeCarrierInputs('trunkrs', DELIVERED, '', '')).toEqual({ trackingUrl: null, postcode: null, phoneDigits: null, houseNumber: null });
  });

  it('reads the number from the links of its notifications and of its form', () => {
    for (const link of [`https://parcel.trunkrs.nl/${DELIVERED}/1000ZZ`, `https://parcel.trunkrs.nl/barcode/${DELIVERED}`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: DELIVERED, carrier: 'trunkrs', source: 'link' });
    }
  });
});

describe('Trunkrs status vocabulary', () => {
  it('records every state the tracking page knows with the stage the map gives it', () => {
    for (const entry of statuses.entries as { code?: string; stage?: string; unmapped?: boolean }[]) {
      if (!entry.code) continue;
      if (entry.unmapped) {
        expect(statusMap.stage(entry.code, 'synthetic wording'), entry.code).toBeUndefined();
        expect(trunkrsStage(entry.code), entry.code).toBeNull();
        expect(statusMapAnswer({ carrier: 'trunkrs', providerCode: entry.code, description: 'Synthetic change' }), entry.code).toMatchObject({ kind: 'intentional_gap' });
        continue;
      }
      expect(statusMap.stage(entry.code, 'synthetic wording'), entry.code).toBe(entry.stage);
      expect(trunkrsStage(entry.code), entry.code).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'trunkrs', providerCode: 'toString', description: 'Synthetic scan' })).toEqual({ kind: 'unknown' });
    // A state the page does not know falls to the shared wording rules.
    expect(trunkrsStage('SHIPMENT_OUT_FOR_DELIVERY')).toMatchObject({ stage: 'out_for_delivery' });
    expect(trunkrsStage('SAMPLE_NOTE')).toBeNull();
  });
});

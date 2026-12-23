import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, PAGE } from './adapter.js';
import { parsePostPlusReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const [parcel] = JSON.parse(found) as [Record<string, unknown> & { events: Record<string, unknown>[] }];
const asked = parcel.parcelNr as string;
const sender = parcel.senderParcelNr as string;
const withParcel = (fields: Record<string, unknown>) => JSON.stringify([{ ...parcel, ...fields }]);
const scan = (eventCode: string, eventCategory: string, eventTime: string, eventMessage = '', eventLocation = 'BA') =>
  ({ eventCode, eventCategory, eventTime, eventMessage, eventLocation });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('PostPlus', () => {
  it('reads the events newest first with their stated offsets, staged by their codes, and the destination country', () => {
    const result = parsePostPlusReply(found, ` ${asked.toLowerCase()} `);
    expect(result.events!.map(({ time, location, description, provider_code, stage }) => [time, location, description, provider_code, stage])).toEqual([
      ['2026-04-29T12:46:03Z', 'Bosnia & Herzegovina', 'Delivered', 'DELIVERED', 'delivered'],
      ['2026-04-27T13:43:30+03:00', undefined, 'Departed from office of exchange', 'OFFICE_OF_EXCHANGE_DEPARTED', 'in_transit'],
      ['2026-04-23T11:41:49Z', undefined, 'Insert item into bag (Otb)', 'OFFICE_OF_EXCHANGE_SORTING', 'in_transit'],
      ['2026-04-23T11:41:00Z', undefined, 'Receive item at office of exchange (Otb)', 'OFFICE_OF_EXCHANGE_RECEIVED', 'in_transit'],
      ['2026-04-20T06:22:27Z', undefined, 'Office of exchange pre-alert/posting', 'OFFICE_OF_EXCHANGE_PREALERT', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2026-04-29T12:46:03Z', expected_delivery: null, destination_country: 'BA' });
    // The delivery carrier tracks it under the number asked, and the sender's reference stays out.
    expect(result).not.toHaveProperty('delivery_tracking_number');
    expect(JSON.stringify(result)).not.toContain(sender);
  });

  it("finds the parcel under the sender's number too, with the carrier's number as the hand-off", () => {
    const result = parsePostPlusReply(found, sender);
    expect(result).toMatchObject({ current_stage: 'delivered', delivery_tracking_number: asked });
    expect(result).not.toHaveProperty('delivery_carrier');
    const handed = (carrier: string, carrierParcelNr: string, carrierUrl?: string) =>
      parsePostPlusReply(withParcel({ carrier, carrierParcelNr, ...(carrierUrl ? { carrierUrl } : {}) }), asked);
    expect(handed('Packeta', 'z 1234567890')).toMatchObject({ delivery_carrier: 'packeta', delivery_tracking_number: 'Z1234567890' });
    // A carrier the catalog does not confirm by the number's shape keeps the number alone.
    expect(handed('Speedy', '61234567890')).not.toHaveProperty('delivery_carrier');
    expect(handed('Speedy', '61234567890')).toMatchObject({ delivery_tracking_number: '61234567890' });
    expect(handed('Post', 'Z1234567890', 'http://example.test/')).not.toHaveProperty('delivery_carrier');
  });

  it('names the delivery carrier alone when it tracks the parcel under the number asked', () => {
    const handed = (carrier: string) => parsePostPlusReply(withParcel({ carrier, carrierParcelNr: asked }), asked);
    // Pakettipiste has no rule of its own that could claim a number.
    expect(handed('Pakettipiste')).toMatchObject({ delivery_carrier: 'pakettipiste' });
    expect(handed('Pakettipiste')).not.toHaveProperty('delivery_tracking_number');
    for (const carrier of ['Post', 'PostPlus']) expect(handed(carrier), carrier).not.toHaveProperty('delivery_carrier');
  });

  it('keeps an offset-less time as a wall clock, names places as the page does, and leaves notices out of the stage', () => {
    const result = parsePostPlusReply(withParcel({ events: [
      scan('OFFICE_OF_EXCHANGE_DEPARTED', 'Terminal', '2026-05-02T08:00:00+02:00', 'Departed from office of exchange', 'PPLUS'),
      scan('', 'AirTransport', '2026-05-02T18:30:00Z', 'Arrived at the airport', 'BEG'),
      scan('HELD_BY_CUSTOMS', 'Customs', '2026-05-03T09:15', 'Held by customs', 'RS_'),
      scan('INFO', 'Info', '2026-05-03T10:00:00Z', 'Documents requested from the sender', 'XYZ'),
      scan('SOMETHING_NEW', 'Info', '2026-05-03T11:00:00Z', 'Something new'),
    ] }), asked);
    expect(result.events!.map(({ time, local_time, location, stage }) => [time ?? local_time, location, stage])).toEqual([
      ['2026-05-03T11:00:00Z', 'Bosnia & Herzegovina', undefined],
      ['2026-05-03T10:00:00Z', 'XYZ', undefined],
      ['2026-05-03T09:15:00', 'Serbia', 'customs'],
      ['2026-05-02T18:30:00Z', 'Belgrade (BEG)', 'in_transit'],
      ['2026-05-02T08:00:00+02:00', undefined, 'in_transit'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', last_status_text: 'Held by customs',
      last_update: '2026-05-03T11:00:00Z' });
    const unknownCode = parsePostPlusReply(withParcel({ events: [scan('NEW_CODE', 'Creation', '2026-05-01T08:00:00Z')] }), asked);
    expect(unknownCode).toMatchObject({ current_stage: 'registered', last_status_text: 'NEW_CODE' });
  });

  it("reads the flight's notice of arrival and the customs clearance by their codes, as movements", () => {
    const result = parsePostPlusReply(withParcel({ events: [
      scan('OFFICE_OF_EXCHANGE_PREALERT', 'Terminal', '2026-05-01T08:00:00Z', 'Office of exchange pre-alert/posting', 'PPLUS'),
      scan('NOTICE_OF_ARRIVAL', 'AirTransport', '2026-05-03T19:00:00+01:00', 'Notice of Arrival', 'AMS'),
      scan('RECORD_ITEM_CUSTOMS_INFO_INB', 'Customs', '2026-05-05T10:56:07Z', 'Item presentation notification sent', 'NLD'),
      scan('RELEASED_FROM_CUSTOMS', 'Customs', '2026-05-05T10:57:15Z', 'Customs clearance completed', 'NLD'),
    ] }), asked);
    expect(result.events!.map(({ provider_code, stage, stage_source }) => [provider_code, stage, stage_source])).toEqual([
      ['RELEASED_FROM_CUSTOMS', 'in_transit', 'carrier_map'],
      ['RECORD_ITEM_CUSTOMS_INFO_INB', 'customs', 'carrier_map'],
      ['NOTICE_OF_ARRIVAL', 'in_transit', 'carrier_map'],
      ['OFFICE_OF_EXCHANGE_PREALERT', 'registered', 'carrier_map'],
    ]);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Customs clearance completed' });
  });

  it('names the locker or shop a parcel waits at and was collected from', () => {
    const waiting = scan('ITEM_AT_COLLECTION_POINT', 'LastMileDelivery', '2026-05-06T15:45:11+01:00', 'Dropped off at locker by courier', 'Example Shop Main Street');
    const point = (...events: unknown[]) => parsePostPlusReply(withParcel({ events: [
      scan('ITEM_AT_DESTINATION_FACILITY', 'AtDestination', '2026-05-05T21:47:37+01:00', 'Sorted', 'Example Depot'), ...events] }), asked).pickup_point;
    expect(point()).toBeUndefined();
    expect(point(waiting)).toBe('Example Shop Main Street');
    expect(point(waiting, scan('INFO', 'Info', '2026-05-06T16:00:00+01:00', 'Reminder sent'))).toBe('Example Shop Main Street');
    expect(point(waiting, scan('DELIVERED', 'LastMileDelivery', '2026-05-06T15:59:35+01:00', 'Picked up at locker by customer', 'Example Shop Main Street')))
      .toBe('Example Shop Main Street');
    // Not collected in time: the courier takes it back to the depot.
    expect(point(waiting, scan('IN_LOCAL_TRANSIT', 'Transit', '2026-05-10T11:16:24+01:00', 'Picked up at locker by courier', 'Example Depot'))).toBeUndefined();
    // A country or a code names no point.
    for (const place of ['DK', '5412', 'AMS']) expect(point({ ...waiting, eventLocation: place }), place).toBeUndefined();
    // Nor is a point's number alone a place.
    const numbered = parsePostPlusReply(withParcel({ events: [{ ...waiting, eventLocation: '0042' }] }), asked);
    expect(numbered.events![0]).not.toHaveProperty('location');
  });

  it('reads the movements after a return as the trip back to the sender', () => {
    const result = parsePostPlusReply(withParcel({ events: [
      scan('IN_DELIVERY', 'LastMileDelivery', '2026-05-04T08:00:00Z', 'Out for delivery'),
      scan('RETURNED', 'ReturnHandling', '2026-05-10T08:00:00Z', 'Returned to sender'),
      scan('OFFICE_OF_EXCHANGE_RECEIVED', 'Terminal', '2026-05-15T08:00:00Z', 'Receive item at office of exchange', 'PPLUS'),
      scan('DELIVERED', 'LastMileDelivery', '2026-05-20T08:00:00Z', 'Delivered', 'CN'),
    ] }), asked);
    expect(result.events!.map(({ stage, return_state }) => [stage, return_state]))
      .toEqual([['returned', undefined], ['exception', 'under_way'], ['exception', 'under_way'], ['out_for_delivery', undefined]]);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned' });
    const attempted = parsePostPlusReply(withParcel({ events: [scan('DELIVERY_ATTEMPT', 'LastMileDelivery', '2026-05-04T08:00:00Z', 'Notice left')] }), asked);
    expect(attempted).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
  });

  it('reads [] as not found, a parcel without events as no history, and a reply for another number or a refusal as inconclusive', () => {
    expect(() => parsePostPlusReply(missing, 'ZZ000000000NL')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parsePostPlusReply(withParcel({ events: [] }), asked)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    expect(() => parsePostPlusReply(withParcel({ events: [], carrier: 'Packeta', carrierParcelNr: 'Z1234567890' }), asked))
      .toThrow(expect.objectContaining({ deliveryCarrier: 'packeta', deliveryTrackingNumber: 'Z1234567890' }));
    expect(() => parsePostPlusReply(found, 'ZZ000000000NL')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePostPlusReply(JSON.stringify([parcel, parcel]), asked)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePostPlusReply('{"error":"invalid_code"}', asked, 400)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePostPlusReply('{"error":"forbidden"}', asked, 403)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parsePostPlusReply('{"error":"not_configured"}', asked, 503)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parsePostPlusReply('{"error":"rate_limited"}', asked, 400)).toThrow(expect.objectContaining({ kind: 'rate_limited' }));
    expect(() => parsePostPlusReply('[]', asked, 404)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parsePostPlusReply('<html><title>Just a moment...</title></html>', asked)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '{}', JSON.stringify(['x']), withParcel({ events: {} }), withParcel({ events: ['x'] }),
      withParcel({ events: [scan('DELIVERED', 'LastMileDelivery', '29.04.2026 12:46')] }),
      withParcel({ events: [scan('DELIVERED', 'LastMileDelivery', '2026-02-30T12:46:03Z')] })]) {
      expect(() => parsePostPlusReply(body, asked), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it("asks for the number alone with the tracking page's address, and treats another HTTP answer as an unavailable tracker", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'zz 000000000 nl' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ZZ000000000NL')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?code=ZZ000000000NL`);
    expect(new Headers(init!.headers).get('Referer')).toBe(PAGE);
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(asked)).resolves.toMatchObject({ known: true });
    for (const number of ['LV10;2226384UZ', 'ABCDEFGH', 'L1', 'X'.repeat(40) + '1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"error":"rate_limited"}', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: asked })).rejects.toMatchObject({ kind: 'rate_limited' });
    const refused = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"error":"forbidden"}', { status: 403 }));
    await expect(adapter(environment(refused)).track({ number: asked })).rejects.toMatchObject({ kind: 'transport' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: asked })).rejects.toMatchObject({ kind: 'transport' });
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createTracker } from '../../facade/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, HellmannTracker } from './adapter.js';
import { hellmannPackageUrl, normalizeHellmannPackage, parseHellmannPackage } from './parser.js';
import { hellmannStage } from './status.js';

const NUMBER = '00937284651028374650', OTHER = '00000000000000000017';
const fixture = JSON.parse(readFileSync(new URL('./fixtures/summary.json', import.meta.url), 'utf8')) as Record<string, unknown>;
const steps = JSON.parse(readFileSync(new URL('./fixtures/steps.json', import.meta.url), 'utf8')) as Record<string, unknown> & { roadTransportPlanIcons: Record<string, unknown> };
const parse = (value: unknown = fixture, number = NUMBER) => parseHellmannPackage(JSON.stringify(value), number);
const page = () => new Response(JSON.stringify(fixture), { headers: { 'Content-Type': 'application/json' } });
const make = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Hellmann anonymous road package summary', () => {
  it('reads the dated steps of a shipment of several packages, each in the page\'s words and on its wall clock', () => {
    const result = parse(steps);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Your shipment has been delivered', last_update: null, last_update_local: '2026-02-10T08:58:00', expected_delivery: null });
    // The drive to the region has no clock: the page shows it so, and no scan is made of it.
    expect(result.events).toEqual([
      { local_time: '2026-02-10T08:58:00', description: 'Your shipment has been delivered', stage: 'delivered', stage_source: 'carrier_map' },
      { local_time: '2026-02-10T07:43:00', description: 'We’re delivering your shipment', stage: 'out_for_delivery', stage_source: 'carrier_map' },
      { local_time: '2026-02-09T04:19:00', description: 'The shipment has arrived in your region', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2026-02-03T15:47:00', description: 'We have picked up your shipment', stage: 'accepted', stage_source: 'carrier_map' },
      { local_time: '2026-02-03T11:21:34', description: 'Your shipment was announced digitally', stage: 'registered', stage_source: 'carrier_map' },
    ]);
    expect(result.summary_only).toBeUndefined();
    expect(JSON.stringify(result)).not.toMatch(/SYNTHETIC|56012345678|009372/);
  });

  /** The shipment before its delivery, with the steps after `last` still open. */
  const before = (last: 'shipmentDischargedIcon' | 'shipmentOnRouteToConsigneeIcon', changed: Record<string, unknown> = {}, icons: Record<string, unknown> = {}) => {
    const round = last === 'shipmentOnRouteToConsigneeIcon';
    return { ...steps, roadStatusFilter: round ? 'IN_DELIVERY' : 'ON_SCHEDULE', estimatedDeliveryToday: null,
      latestActualDateTime: round ? '2026-02-10T07:43:00' : '2026-02-09T04:19:00', ...changed, roadTransportPlanIcons: { ...steps.roadTransportPlanIcons,
        ...(round ? {} : { shipmentOnRouteToConsigneeIcon: false, shipmentOnRouteToConsigneeIconDate: null }),
        shipmentDeliveredIcon: false, shipmentDeliveredIconDate: null, ...icons } };
  };

  it('takes the stage from the last step the shipment has reached', () => {
    expect(parse(before('shipmentDischargedIcon', { latestActualDateTime: '2026-02-09T16:32:00' })).last_update_local).toBe('2026-02-09T04:19:00');
    expect(parse(before('shipmentDischargedIcon', { latestActualDateTime: null })).events).toHaveLength(3);
    expect(parse(before('shipmentDischargedIcon'))).toMatchObject({ current_stage: 'in_transit', expected_delivery: null,
      last_status_text: 'The shipment has arrived in your region', last_update_local: '2026-02-09T04:19:00' });
    expect(parse(before('shipmentOnRouteToConsigneeIcon'))).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'We’re delivering your shipment' });
    // A step without its clock still counts, and one whose clock can't be read is no scan.
    const undated = parse(before('shipmentDischargedIcon', {}, { shipmentDischargedIconDate: '09.02.2026' }));
    expect(undated).toMatchObject({ current_stage: 'in_transit', last_status_text: 'The shipment has arrived in your region' });
    expect(undated.events).toHaveLength(2);
  });

  it('words the drive abroad as the page does, and names a step\'s place', () => {
    const abroad = parse(before('shipmentDischargedIcon', { reportType: 'INTERNATIONAL' }, { shipmentOnRouteToDepotIconDate: '2026-02-04T18:36:00',
      shipmentDischargedLocation: 'AT/LINZ', shipmentWasTakenOverLocation: 'OSNABRUECK' }));
    expect(abroad.events?.map(event => [event.description, event.stage, event.location])).toEqual([
      ['The shipment has arrived in the destination country', 'in_transit', 'LINZ, AT'],
      ['We’re on the way to the destination country', 'in_transit', undefined],
      ['We have picked up your shipment', 'accepted', undefined],
      ['Your shipment was announced digitally', 'registered', undefined],
    ]);
  });

  it('gives the announced delivery until the shipment is delivered', () => {
    const due = (changed: Record<string, unknown>) => parse(before('shipmentOnRouteToConsigneeIcon', changed)).expected_delivery;
    expect(due({ estimatedDeliveryToday: '08:27-09:27', edaPredictionDate: '2026-02-12' })).toBe('2026-02-10 08:27–09:27');
    expect(due({ deliveryNotificationDate: '11022026 09:30-13:30' })).toBe('2026-02-11 09:30–13:30');
    expect(due({ deliveryNotificationDate: '11022026', edaPredictionDate: '2026-02-12' })).toBe('2026-02-11');
    expect(due({ edaPredictionDate: '2026-02-12T00:00:00', premiumServiceFixDate: '2026-02-13T00:00:00' })).toBe('2026-02-13');
    expect(due({ edaPredictionDate: '2026-02-12' })).toBe('2026-02-12');
    // The hours of today name no day before the delivery round has begun.
    expect(parse(before('shipmentDischargedIcon', { estimatedDeliveryToday: '08:27-09:27' })).expected_delivery).toBeNull();
    expect(parse({ ...steps, edaPredictionDate: '2026-02-12' }).expected_delivery).toBeNull();
  });

  it('does not call a package delivered when the shipment lacks one or went back', () => {
    for (const missing of [{ shortageWasDelivered: true }, { shortageWillDelivered: true }, { shortageRedeliveryDate: '2026-02-12' }]) {
      expect(parse({ ...steps, ...missing })).toMatchObject({ current_stage: 'in_transit', last_status_text: 'The shipment has been partly delivered',
        events: expect.arrayContaining([expect.objectContaining({ local_time: '2026-02-10T08:58:00', stage: 'in_transit' })]) });
      expect(parse({ ...steps, ...missing, collis: [{ nve: OTHER, status: 'IN_CLARIFICATION' }, { nve: NUMBER, status: 'DELIVERED' }] }))
        .toMatchObject({ current_stage: 'delivered' });
    }
    expect(parse({ ...steps, returnShipmentOriginal: true })).toMatchObject({ current_stage: 'returned',
      last_status_text: 'Your shipment has been returned to the sender' });
  });

  it('keeps a direct load, which goes by other steps, a current status alone', () => {
    expect(parse({ ...before('shipmentOnRouteToConsigneeIcon'), roadProduct: 'DirectLoad' }))
      .toMatchObject({ current_stage: 'unknown', last_status_text: 'IN_DELIVERY', events: [], summary_only: true });
  });

  it('gives a reply without clocks as a current status, and invents no scans', () => {
    const result = parse();
    expect(result).toMatchObject({ current_stage: 'delivered', status: 'delivered', summary_only: true,
      last_status_text: 'Your shipment has been delivered', last_update: null, last_update_local: '2026-02-10T08:58:00', events: [], expected_delivery: null, service_name: 'Groupage' });
    expect(result.delivered_at).toBeUndefined();
    expect(JSON.stringify(result)).not.toMatch(/SYNTHETIC|56012345678|consignor|consignee|nve/);
  });

  it('requires the exact whole package among the carrier result collis, not a URL or shipment reference echo', () => {
    expect(() => parse(fixture, OTHER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse({ ...fixture, collis: [{ nve: OTHER }], depShipmentNumber: NUMBER })).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse({ ...fixture, collis: [{ nve: NUMBER }, { nve: NUMBER }] })).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse({ ...fixture, collis: [{ nve: Number(NUMBER) }] })).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('requires a supported shipment structure and bounded package list', () => {
    for (const changed of [null, [], {}, { ...fixture, internalShipmentId: '' }, { ...fixture, internalShipmentId: 56012345678 },
      { ...fixture, collis: [] }, { ...fixture, collis: Array.from({ length: 101 }, () => ({ nve: NUMBER })) },
      { ...fixture, roadTransportPlanIcons: {} }, { ...fixture, roadStatusFilter: 'delivered' }]) {
      expect(() => parse(changed)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('does not turn contradictory or unsupported road states into delivery', () => {
    expect(() => parse({ ...fixture, roadTransportPlanIcons: { shipmentDeliveredIcon: false } }))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse({ ...fixture, roadStatusFilter: 'OPEN' })).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const wording of ['OPEN', 'ON_SCHEDULE', 'IN_DELIVERY', 'IN_CLARIFICATION', 'SAMPLE_NEW_STATUS']) {
      expect(hellmannStage(wording)).toBeNull();
      expect(parse({ ...fixture, roadStatusFilter: wording, roadTransportPlanIcons: { shipmentDeliveredIcon: false } }))
        .toMatchObject({ current_stage: 'unknown', summary_only: true, events: [] });
    }
  });

  it('does not borrow a sibling package delivery from the shipment summary', () => {
    expect(() => parse({ ...fixture, collis: [{ nve: OTHER, status: 'DELIVERED' }, { nve: NUMBER, status: 'IN_TRANSIT' }] }))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse({ ...fixture, collis: [{ nve: OTHER, status: 'DELIVERED' }, { nve: NUMBER, status: null }] }))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const status of ['IN_TRANSIT', 'DELIVERED']) {
      expect(parse({ ...fixture, collis: [{ nve: OTHER, status }, { nve: NUMBER, status: 'DELIVERED' }] })).toMatchObject({ current_stage: 'delivered' });
    }
    expect(parse({ ...fixture, collis: [{ nve: NUMBER }] }))
      .toMatchObject({ current_stage: 'delivered', summary_only: true, events: [] });
    expect(() => parse({ ...fixture, collis: [{ nve: NUMBER, status: 'IN_TRANSIT' }] }))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse({ ...fixture, collis: [{ nve: NUMBER, status: 42 }] }))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('validates the raw calendar clock and preserves any explicit offset', () => {
    for (const clock of ['', null, '2026-02-30T08:58:00', '2026-02-10', '2026-02-10T25:58:00', '10.02.2026 08:58', '2026-02-10T08:58:00 garbage']) {
      expect(() => parse({ ...fixture, latestActualDateTime: clock })).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    for (const clock of ['2026-02-10T08:58:00Z', '2026-02-10T08:58:00+02:00', '2026-02-10T08:58:00.123-03:00']) {
      expect(parse({ ...fixture, latestActualDateTime: clock })).toMatchObject({ last_update: clock, last_update_local: clock, events: [] });
    }
  });

  it('keeps blocked HTML and malformed JSON distinct from a missing shipment', () => {
    expect(() => parseHellmannPackage('<title>Just a moment</title>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const text of ['<html>unfinished</html>', '{}', '{"error":"synthetic missing"}']) {
      expect(() => parseHellmannPackage(text, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('uses one supplied whole-NVE guest request, with no auth, postcode, POD or form session', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      expect(url.origin).toBe('https://public-road.tracking.hellmann.net');expect(url.pathname).toBe('/public/api/v1/road/search');
      expect([...url.searchParams]).toEqual([['hps.collino', NUMBER]]);
      expect(init?.method ?? 'GET').toBe('GET');expect(init?.body).toBeUndefined();expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(new Headers(init?.headers).has('Authorization')).toBe(false);expect(new Headers(init?.headers).has('Cookie')).toBe(false);
      return page();
    });
    expect((await new HellmannTracker({ fetcher }).fetch(NUMBER, { budgetMs: 5000 })).summary_only).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('preserves HTTP failure and rate-limit categories rather than finalizing an unbound 404', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"error":"synthetic not found"}', { status: 404 }));
    await expect(make(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport', status: 404 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const limited = vi.fn<typeof fetch>().mockResolvedValue(new Response('synthetic limited', { status: 429, headers: { 'Retry-After': '5' } }));
    await expect(make(limited).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 5000 });
  });

  it('rejects out-of-scope identifiers and pre-cancelled requests before egress', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const raw of ['', '12345678', '1'.repeat(20), '00' + '1'.repeat(19), 'https://other.invalid/track']) {
      expect(() => normalizeHellmannPackage(raw)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    expect(normalizeHellmannPackage(NUMBER.replace(/(.{4})/g, '$1 '))).toBe(NUMBER);
    expect(new URL(hellmannPackageUrl(NUMBER)).searchParams.get('hps.collino')).toBe(NUMBER);
    await expect(make(fetcher).track({ number: NUMBER }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('serves a selected package through the facade without promoting SSCC shape to carrier ownership', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(page());
    expect(await createTracker({ fetcher, providers: [], env: {} }).track({ number: NUMBER, carrier: 'hellmann' }, { budgetMs: 5000 }))
      .toMatchObject({ source: 'hellmann', carrier: 'hellmann', result: { current_stage: 'delivered', summary_only: true, events: [], last_update_local: '2026-02-10T08:58:00' } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

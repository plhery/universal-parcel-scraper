import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { bookingReference, normalizeWaybill, parseBooking, swissPortal } from './parser.js';

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
// Synthetic replies for 724-12345675, in the layout the portal's script reads; the not-found reply is the portal's own.
const found = fixture('found.json');
const search = fixture('search.json');
const notFound = fixture('not-found.json');
const WAYBILL = '72412345675';
const normalizeSwissWorldCargoNumber = (raw: string) => normalizeWaybill(raw, swissPortal);
const parseSwissWorldCargo = (data: unknown, number: string) => parseBooking(data, number, swissPortal);
const signIn = () => Response.json({ access_token: 'guest-token-for-tests-only', token_type: 'bearer', expires_in: 16199 });
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

type Milestone = { statusDate: { achieved: string } };
type Booking = { data: { orderItems: { orderItem: { productInfo: { airCapacity: { destination: { code: string } } }; fulfillmentInfo: { serviceInfo: { milestone: Milestone[] } } }[] } } };
const withMilestones = (from: number, change?: (milestones: Milestone[]) => void, destination?: string): Booking => {
  const data = structuredClone(found) as Booking;
  const item = data.data.orderItems.orderItem[0]!;
  item.fulfillmentInfo.serviceInfo.milestone = item.fulfillmentInfo.serviceInfo.milestone.slice(from);
  change?.(item.fulfillmentInfo.serviceInfo.milestone);
  if (destination) item.productInfo.airCapacity.destination.code = destination;
  return data;
};

describe('SWISS WorldCargo air waybills', () => {
  it('takes the 724 prefix with or without a separator, or the serial alone, and checks its digit', () => {
    expect(normalizeSwissWorldCargoNumber('724-12345675')).toBe(WAYBILL);
    expect(normalizeSwissWorldCargoNumber(' 724 1234 5675 ')).toBe(WAYBILL);
    expect(normalizeSwissWorldCargoNumber('72412345675')).toBe(WAYBILL);
    expect(normalizeSwissWorldCargoNumber('12345675')).toBe(WAYBILL);
    for (const number of ['724-12345676', '020-12345675', '7241234567', 'LX12345675']) {
      expect(() => normalizeSwissWorldCargoNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('signs in as the guest client, finds the waybill’s booking and reads its delivery', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(signIn())
      .mockResolvedValueOnce(Response.json(search))
      .mockResolvedValueOnce(Response.json(found));
    const result = await tracker(fetcher).track({ number: '724-12345675' });

    expect(fetcher).toHaveBeenCalledTimes(3);
    const [[tokenUrl, tokenInit], [searchUrl, searchInit], [bookingUrl, bookingInit]] = fetcher.mock.calls as [[string, RequestInit], [string, RequestInit], [string, RequestInit]];
    expect(tokenUrl).toBe('https://offerandorder.swissworldcargo.com/api/uaa/guest/oauth/token?productName=offerandorder');
    expect(Object.fromEntries(new URLSearchParams(String(tokenInit.body)))).toEqual({ tenant: 'LX', client_id: 'mercator', client_secret: '' });
    expect(searchUrl).toBe('https://offerandorder.swissworldcargo.com/api/order/services/cargo/v1/orders/actions/search?view=summary');
    const searchHeaders = new Headers(searchInit.headers);
    expect([searchHeaders.get('authorization'), searchHeaders.get('x-tenant'), searchHeaders.get('app-id')])
      .toEqual(['Bearer guest-token-for-tests-only', 'LX', 'OO002']);
    expect(JSON.parse(String(searchInit.body))).toMatchObject({ orderFilter: { airCapacity: { documentNumbers: [WAYBILL] } } });
    expect(bookingUrl).toBe('https://offerandorder.swissworldcargo.com/api/order/services/cargo/v1/orders/b10000001');
    expect(new Headers(bookingInit.headers).get('authorization')).toBe('Bearer guest-token-for-tests-only');
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', provider_code: 'DLV',
      last_status_text: 'Delivered to the Consignee', last_update: null, last_update_local: '2026-03-12T14:05', expected_delivery: null,
    });
  });

  it('keeps each station’s wall clock, the reply’s sequence and the flights in the wording, once each', () => {
    const { events = [] } = parseSwissWorldCargo(found, WAYBILL);
    expect(events.map(event => [event.provider_code, event.location, event.local_time, event.stage])).toEqual([
      ['DLV', 'ORD', '2026-03-12T14:05', 'delivered'],
      ['NFD', 'ORD', '2026-03-11T09:12', 'ready_for_pickup'],
      ['RCF', 'ORD', '2026-03-11T08:40', 'in_transit'],
      ['ARR', 'ORD', '2026-03-10T15:20', 'in_transit'],
      ['DEP', 'ZRH', '2026-03-10T13:05', 'in_transit'],
      ['MAN', 'ZRH', '2026-03-10T11:30', undefined],
      ['RCS', 'ZRH', '2026-03-09T16:45', 'accepted'],
      ['BKD', 'ZRH', '2026-03-06T10:02', 'registered'],
    ]);
    expect(events.some(event => event.time)).toBe(false);
    expect(events[4]).toMatchObject({ description: 'Departed to ORD on Flight LX-0008, 10 Mar 2026, ZRH-ORD' });
  });

  it('reads the latest step that has a stage while the goods travel, and a notice away from the destination as a step on the way', () => {
    expect(parseSwissWorldCargo(withMilestones(4), WAYBILL)).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', provider_code: 'DEP', last_update_local: '2026-03-10T13:05',
    });
    expect(parseSwissWorldCargo(withMilestones(5), WAYBILL)).toMatchObject({ provider_code: 'RCS', current_stage: 'accepted' });
    expect(parseSwissWorldCargo(withMilestones(1), WAYBILL)).toMatchObject({ provider_code: 'NFD', current_stage: 'ready_for_pickup' });
    expect(parseSwissWorldCargo(withMilestones(1, undefined, 'MIA'), WAYBILL)).toMatchObject({ provider_code: 'NFD', current_stage: 'in_transit' });
  });

  it('reads the product booked and the whole waybill’s weight, only when it is in kilograms', () => {
    expect(parseSwissWorldCargo(found, WAYBILL)).toMatchObject({ service_name: 'General Cargo', weight_kg: 145 });
    const weighed = (quantityInfo: unknown) => {
      const data = structuredClone(found) as { data: { orderItems: { orderItem: { productInfo: { airCapacity: Record<string, unknown> } }[] } } };
      Object.assign(data.data.orderItems.orderItem[0]!.productInfo.airCapacity, { cargoInfo: { quantityInfo }, product: null });
      return parseSwissWorldCargo(data, WAYBILL);
    };
    for (const quantity of [[{ weight: { value: 145, unit: { code: 'L' } } }], [{ weight: { value: 0, unit: { code: 'K' } } }], [], null]) {
      expect(weighed(quantity)).not.toHaveProperty('weight_kg');
    }
    expect(weighed(null)).not.toHaveProperty('service_name');
  });

  it('requires the requested waybill in the search and the booking', () => {
    expect(bookingReference(search, WAYBILL, swissPortal)).toBe('10000001');
    expect(() => bookingReference(search, '72400000011', swissPortal)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSwissWorldCargo(found, '72400000011')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reports the search’s answer for a waybill without a booking as not found, and recognizes only a booked one', async () => {
    const missing = () => vi.fn<typeof fetch>().mockResolvedValueOnce(signIn()).mockResolvedValueOnce(Response.json(notFound, { status: 404 }));
    const fetcher = missing();
    await expect(tracker(fetcher).track({ number: '724-99999900' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    await expect(tracker(missing()).recognize!('724-99999900')).resolves.toEqual({ known: false });
    const booked = vi.fn<typeof fetch>().mockResolvedValueOnce(signIn()).mockResolvedValueOnce(Response.json(search))
      .mockResolvedValueOnce(Response.json(found));
    await expect(tracker(booked).recognize!(WAYBILL)).resolves.toMatchObject({ known: true });
  });

  it('starts over with a new guest session when the first attempt does not reach the portal', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(signIn())
      .mockResolvedValueOnce(Response.json(search))
      .mockResolvedValueOnce(Response.json(found));
    await expect(tracker(fetcher).track({ number: WAYBILL })).resolves.toMatchObject({ provider_code: 'DLV' });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('does not take a refusal, a rate limit, a moved service or an unreadable reply for a missing waybill', async () => {
    const run = (...replies: Response[]) => {
      const fetcher = vi.fn<typeof fetch>();
      for (const reply of replies) fetcher.mockResolvedValueOnce(reply);
      return tracker(fetcher).track({ number: WAYBILL });
    };
    await expect(run(new Response('<html><title>Access Denied</title></html>', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(run(Response.json({ error: 'unauthorized' }, { status: 401 }))).rejects.toMatchObject({ kind: 'schema' });
    await expect(run(Response.json({ token_type: 'bearer' }))).rejects.toMatchObject({ kind: 'schema' });
    await expect(run(new Response('', { status: 302, headers: { Location: '/maintenance' } }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(run(signIn(), new Response('', { status: 429 }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(run(new Response('', { status: 404 }))).rejects.toMatchObject({ kind: 'transport' });
    // The search fails this way when a request lacks the portal's application header.
    await expect(run(signIn(), Response.json({ errors: [{}] }, { status: 500 }))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(run(signIn(), new Response('', { status: 404 }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(run(signIn(), Response.json({ status: 'failure', errors: [{ error_code: 'SERVICE_DOWN' }] }, { status: 404 })))
      .rejects.toMatchObject({ kind: 'transport' });
    await expect(run(signIn(), new Response('<html></html>'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(run(signIn(), Response.json(search), new Response('<html></html>'))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('reads the search’s latest milestone when the portal opens the booking only behind a reCAPTCHA', async () => {
    const guarded = (listed: unknown) => vi.fn<typeof fetch>()
      .mockResolvedValueOnce(signIn())
      .mockResolvedValueOnce(Response.json(listed))
      .mockResolvedValueOnce(Response.json(fixture('verification.json'), { status: 400 }));
    const listed = fixture('search-dusseldorf-boston.json') as { data: { order: { orderItems: { orderItem: Record<string, unknown>[] } }[] } };
    await expect(tracker(guarded(listed)).track({ number: '724-79128976' })).resolves.toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', provider_code: 'DLV',
      last_status_text: 'Delivered to the Consignee', last_update: null, last_update_local: '2026-02-02T18:52', expected_delivery: null,
      service_name: 'General Cargo', weight_kg: 31, history_truncated: true,
      events: [{ local_time: '2026-02-02T18:52', description: 'Delivered to the Consignee', provider_code: 'DLV', location: 'BOS',
        stage: 'delivered', stage_source: 'carrier_map' }],
    });
    const booked = structuredClone(listed);
    booked.data.order[0]!.orderItems.orderItem[0]!.fulfillmentInfo = null;
    await expect(tracker(guarded(booked)).track({ number: '724-79128976' })).rejects.toMatchObject({ name: 'NoHistoryError', reason: 'listed' });
    await expect(tracker(guarded(booked)).recognize!('72479128976')).resolves.toMatchObject({ known: true });
  });

  it('reads a booking without milestones as known without history, and refuses milestones it cannot read', () => {
    expect(() => parseSwissWorldCargo(withMilestones(9), WAYBILL)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    for (const achieved of ['12/03/2026 14:05', '2026-02-30 10:00:00', '2026-03-12 24:05:00', '']) {
      const unreadable = withMilestones(0, (milestones) => { milestones[0]!.statusDate.achieved = achieved; });
      expect(() => parseSwissWorldCargo(unreadable, WAYBILL), achieved).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseSwissWorldCargo({ status: 'success', data: { orderItems: {} } }, WAYBILL)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});

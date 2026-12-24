import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import { dayRossOrder, parseDayRoss } from './parser.js';
import { viewerText } from '../../testing/viewerText.js';

const number = 'A99900001';
const order = { shipmentNumber: number, probillNumber: null, orderId: 99900001 };
const search = { total: 1, orderItems: [order] };
const state = { sitecore: { context: { profileData: { basic_info: { isAuthenticated: false }, app_settings: { service_apiKey: 'synthetic.guest.token' } } } } };
const page = `<script type="application/json" id="__JSS_STATE__">${JSON.stringify(state)}</script>`;
const found = () => ({ ...order, status: 'Delivered', serviceLevelDescription: 'Standard', signedBy: 'SAMPLE SIGNER',
  from: { companyName: 'PRIVATE', city: 'Sampleton', provinceCode: 'ZZ', countryCode: 'CA', postalCode: 'PRIVATE' },
  to: { companyName: 'PRIVATE', contactName: 'PRIVATE', contactEmail: 'PRIVATE', city: 'Example City', provinceCode: 'ZZ', countryCode: 'CA',
    postalCode: 'PRIVATE' }, weight: { value: 190, unitOfMeasure: '' }, tracking: [
  { date: '2026-04-16T00:00:00', touchPoints: [
    { status: 'Order accepted', statusCode: 'AVAIL', time: '2026-04-16T10:00:00', city: 'Example City' },
    { status: 'Shipment Picked Up', statusCode: 'DEPSHIP', time: '2026-04-16T11:00:00', city: 'Example City' },
    { status: 'POSITION', statusCode: 'POSITION', time: '2026-04-16T11:30:00', city: 'Example City' },
    { status: 'Delivered', statusCode: 'COMPLETE', time: '2026-04-16T12:00:00', city: 'Example City' },
  ] },
] });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const service = (details = found(), searched: unknown = search) => vi.fn<typeof fetch>(async input => {
  const url = String(input);
  if (url.includes('azurewebsites.net')) return new Response(page);
  if (url.includes('/TrackOrders?')) return json(searched);
  return json(details);
});
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, env: {}, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER });

describe('Day & Ross', () => {
  it('uses the anonymous guest session and passes the internal order id to the history request', async () => {
    const fetcher = service();
    const answer = await createTracker({ fetcher, env: {}, providers: [] }).track({ number, carrier: 'day-ross' }, { budgetMs: 5000 });
    expect(answer).toMatchObject({ carrier: 'day-ross', source: 'day-ross', result: { current_stage: 'delivered',
      last_update: '2026-04-16T12:00:00-03:00', last_update_local: '2026-04-16T12:00:00', service_name: 'Standard',
      receiver_address: 'Example City, ZZ', destination_country: 'CA', signed_by: 'SAMPLE SIGNER' } });
    expect(viewerText(answer.result)).not.toMatch(/Example City, ZZ|SAMPLE SIGNER/);
    expect(answer.result).not.toHaveProperty('weight_kg');
    expect(answer.result.events).toHaveLength(3);
    expect(JSON.stringify(answer.result)).not.toContain('PRIVATE');
    expect(String(fetcher.mock.calls[2]![0])).toContain('probillNumber=99900001');
    expect(fetcher.mock.calls[1]![1]?.headers).toMatchObject({ Authorization: 'Bearer synthetic.guest.token' });
    expect(fetcher.mock.calls.every(([, init]) => init?.signal instanceof AbortSignal)).toBe(true);
  });

  it('reads a round that did not deliver as a failed attempt, and the late shipment before it as an exception', () => {
    const details = found();
    details.status = 'In Transit';
    details.tracking[0]!.touchPoints.splice(3, 1,
      { status: 'Driver arrived at destination', statusCode: 'ARRCONS', time: '2026-04-16T12:00:00', city: 'Example City' },
      { status: 'Shipment delayed -- Attempt to contact consignee', statusCode: 'SVCFAILURE', time: '2026-04-16T12:04:00', city: 'Example City' },
      { status: 'Attempted delivery -- will re-attempt - Shipment delayed', statusCode: 'ATTDELNORE', time: '2026-04-16T12:06:00', city: 'Example City' });
    const result = parseDayRoss(details, number, order);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    expect(result.events!.slice(0, 3).map((event) => event.stage)).toEqual(['failed_attempt', 'exception', 'out_for_delivery']);
  });

  it('reads the day the tracker plans the delivery for, with its appointment’s hours, until the delivery', () => {
    const planned = (dates: Record<string, unknown>, status = 'In Transit') => {
      const details = { ...found(), status, ...dates };
      if (status !== 'Delivered') details.tracking[0]!.touchPoints.splice(3, 1);
      return parseDayRoss(details, number, order);
    };
    const appointment = { deliveryAppointment: '2026-04-18T08:00:00', deliverByEnd: '2026-04-18T17:00:00', estimatedDeliveryDate: '2026-04-17T17:00:00' };
    expect(planned(appointment)).toMatchObject({ current_stage: 'accepted', expected_delivery: '2026-04-18 08:00–17:00' });
    expect(planned(appointment)).not.toHaveProperty('signed_by');
    // The delivery date is the day it was delivered, never a plan.
    expect(planned({ deliveryDate: '2026-04-20T10:00:00' }).expected_delivery).toBeNull();
    expect(planned({ estimatedDeliveryDate: '2026-04-17T17:00:00' }).expected_delivery).toBe('2026-04-17');
    // A day behind the scans is the plan they overtook.
    expect(planned({ estimatedDeliveryDate: '2026-04-15T17:00:00' }).expected_delivery).toBeNull();
    expect(planned({}).expected_delivery).toBeNull();
    expect(planned(appointment, 'Delivered').expected_delivery).toBeNull();
  });

  it('refuses reference-only, ambiguous and mismatched results', () => {
    expect(dayRossOrder(search, number)).toEqual(order);
    for (const result of [{ total: 2, orderItems: [order, order] }, { total: 1, orderItems: [{ ...order, shipmentNumber: 'A99900002' }] }]) {
      expect(() => dayRossOrder(result, number)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    const wrong = { ...found(), orderId: 'another-order' };
    expect(() => parseDayRoss(wrong, number, order)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const badClock = found(); badClock.tracking[0]!.touchPoints[0]!.time = '2026-02-30T12:00:00';
    expect(() => parseDayRoss(badClock, number, order)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps older-system searches inconclusive and recognizes only a shipment the carrier binds', async () => {
    await expect(carrier(service()).recognize!(number)).resolves.toMatchObject({ known: true, lastActivityAt: null });
    const empty = service(found(), { total: 0, orderItems: [] });
    await expect(carrier(empty).track({ number: 'A99999999' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(empty).track({ number: 'SML9999999' })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('removes guest credentials from upstream failures and respects cancellation', async () => {
    const fetcher = vi.fn<typeof fetch>(async input => String(input).includes('azurewebsites.net') ? new Response(page) : json({ error: 'outage' }, 500));
    const error: unknown = await carrier(fetcher).track({ number }).catch(value => value);
    expect(error).toMatchObject({ kind: 'indeterminate' });
    expect(JSON.stringify(error)).not.toContain('synthetic.guest.token');
    expect(fetcher).toHaveBeenCalledTimes(2);
    await expect(carrier(fetcher).track({ number }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

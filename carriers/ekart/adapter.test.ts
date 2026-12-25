import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, EkartTracker } from './adapter.js';
import { parseEkart } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };
import { ekartScan, ekartWords, statusMap } from './status.js';
const NUMBER = 'FMPP9999999980';
const RETURN = 'BSIC0000000001';
const load = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const fixture = () => load('delivered');

describe('Ekart parser', () => {
  it('binds the map key, preserves dated history and drops the estimate once delivered', () => {
    const result = parseEkart(fixture(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-01-03T16:00:00Z', delivered_at: '2026-01-03T16:00:00Z' });
    expect(result.expected_delivery).toBeUndefined();
    expect(result.events).toHaveLength(3);
    expect(result.events?.[2]).toMatchObject({ stage: 'registered', stage_source: 'carrier_map', description: 'Pickup Requested' });
    const moving = fixture(); moving[NUMBER].shipmentTrackingDetails.pop();
    expect(parseEkart(moving, NUMBER)).toMatchObject({ status: 'out_for_delivery', expected_delivery: '2026-01-03T16:00:00Z' });
    // The last second of a day in India is that day, at no hour.
    moving[NUMBER].expectedDeliveryDate = Date.parse('2026-01-04T23:59:59+05:30');
    expect(parseEkart(moving, NUMBER).expected_delivery).toBe('2026-01-04');
    // A scan after the delivery brings no estimate back.
    const after = fixture();
    after[NUMBER].shipmentTrackingDetails.push({ date: Date.parse('2026-01-03T17:00:00Z'), city: 'Example hub', statusDetails: 'Received at Example Hub' });
    expect(parseEkart(after, NUMBER)).toMatchObject({ current_stage: 'in_transit' });
    expect(parseEkart(after, NUMBER).expected_delivery).toBeUndefined();
  });
  it('gives the town the parcel goes to as its address', () => {
    expect(parseEkart(fixture(), NUMBER).receiver_address).toBe('Example destination');
    expect(viewerText(parseEkart(fixture(), NUMBER))).not.toContain('Example destination');
    for (const destinationCity of [undefined, null, ' ', '-', 7]) {
      const value = fixture(); value[NUMBER].destinationCity = destinationCity;
      expect(parseEkart(value, NUMBER)).not.toHaveProperty('receiver_address');
    }
  });
  it('estimates the day a missed round is put off to, unless Ekart\'s own estimate comes later', () => {
    const missed = (expectedDeliveryDate: unknown, ...later: string[]) => {
      const value = fixture();
      const scans = ['Unsuccessful Undelivered. (Rescheduled to: 2026-01-05)', ...later];
      value[NUMBER].shipmentTrackingDetails.splice(2, 1, ...scans.map((statusDetails, index) => ({ date: 1767434400000 + index * 3600_000, city: 'Example hub', statusDetails })));
      value[NUMBER].expectedDeliveryDate = expectedDeliveryDate;
      return parseEkart(value, NUMBER).expected_delivery;
    };
    expect(missed(1767456000000)).toBe('2026-01-05');
    expect(missed(null, 'Unsuccessful Unable to attempt delivery due to operational issues')).toBe('2026-01-05');
    expect(missed(Date.parse('2026-01-06T23:59:59+05:30'))).toBe('2026-01-06');
    // The next round, or the return, ends it.
    expect(missed(null, 'Out For Delivery')).toBeUndefined();
    expect(missed(null, 'Marked RTO: ORDER_REJECT')).toBeUndefined();
  });
  it('maps scan codes and follows the return leg back to the seller', () => {
    const result = parseEkart(load('return'), RETURN);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map', last_status_text: 'Inscanned at DH - OriginHub_AAA' });
    expect(result.expected_delivery).toBeUndefined();
    const history = [...result.events!].reverse();
    // The round's second outcome, an hour after the first, is the same attempt.
    expect(history.map(event => event.stage_source)).toEqual([...Array(13).fill('carrier_map'), 'none', ...Array(4).fill('carrier_map')]);
    expect(history.map(event => event.stage)).toEqual([
      'registered', 'registered', 'registered', 'accepted', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit',
      'out_for_delivery', 'failed_attempt', 'failed_attempt', ...Array(4).fill('exception')]);
    expect(history.map(event => event.provider_leg ?? 'outward')).toEqual([...Array(14).fill('outward'), ...Array(4).fill('return')]);
    expect(history[0]).toMatchObject({ provider_code: 'OutForPickupEvent', location: 'Example origin', time: '2026-01-01T00:00:00Z' });
    expect(history[11]).not.toHaveProperty('provider_code');
    expect(history[14]).toMatchObject({ provider_code: 'ShipmentRtoConfirmed', provider_leg: 'return' });
  });
  it('reads a delivery on the return leg as returned and a cancelled pickup as the end of the estimate', () => {
    const value = load('return'); value[RETURN].shipmentTrackingDetails.push({ date: 1767290400000, city: 'Example origin', statusDetails: 'Delivered' });
    const returned = parseEkart(value, RETURN);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map' });
    expect(returned.events?.[0]).toMatchObject({ description: 'Delivered', stage: 'returned', provider_leg: 'return' });
    expect(returned.delivered_at).toBeUndefined();
    const cancelled = load('return'); cancelled[RETURN].shipmentTrackingDetails.splice(1);
    cancelled[RETURN].shipmentTrackingDetails.push({ date: 1767229200000, city: 'Example origin', statusDetails: 'PickupCancel - OriginHub_AAA_PL' });
    const result = parseEkart(cancelled, RETURN);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', events: [{ provider_code: 'PickupCancel' }, { stage: 'registered' }] });
    expect(result.expected_delivery).toBeUndefined();
    expect(parseEkart(load('return'), RETURN).events?.at(-1)).not.toHaveProperty('provider_leg');
  });
  it('reads a hub named after "Received at" or "Dispatched to" as transit, not acceptance', () => {
    for (const statusDetails of ['Received at Example Hub', 'Dispatched to ExampleHub_AAA']) {
      const value = fixture(); value[NUMBER].shipmentTrackingDetails.splice(1, 2, { date: 1767400000000, city: 'Example hub', statusDetails });
      expect(parseEkart(value, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', expected_delivery: '2026-01-03T16:00:00Z' });
    }
  });
  it('reads the hub a booking names before the pickup as part of the booking', () => {
    const at = Date.parse('2026-01-02T04:00:00Z');
    const stages = (...scans: [minutes: number, statusDetails: string][]) => {
      const value = fixture(); value[NUMBER].shipmentTrackingDetails = scans.map(([minutes, statusDetails]) => ({ date: at + minutes * 60_000, city: 'Example hub', statusDetails }));
      const result = parseEkart(value, NUMBER);
      return [result.current_stage, ...result.events!.map(event => event.stage).reverse()];
    };
    expect(stages([0, 'Shipment Created'], [1, 'Dispatched to ExampleHub_AAA'])).toEqual(['registered', 'registered', 'registered']);
    expect(stages([0, 'Dispatched to ExampleHub_AAA'], [1, 'Shipment Created'], [300, 'Pickup From Seller'])).toEqual(['accepted', 'registered', 'registered', 'accepted']);
    // Once Ekart has the parcel, or hours after the booking, it is on its way there.
    expect(stages([0, 'Shipment Created'], [1, 'Pickup From Seller'], [2, 'Dispatched to ExampleHub_AAA'])).toEqual(['in_transit', 'registered', 'accepted', 'in_transit']);
    expect(stages([0, 'Shipment Created'], [300, 'Dispatched to ExampleHub_AAA'])).toEqual(['in_transit', 'registered', 'in_transit']);
  });
  it('gives a scan that sends the parcel on to a hub no place, as its town is the hub\'s', () => {
    const value = fixture();
    value[NUMBER].shipmentTrackingDetails.splice(1, 2, ...['Received at Example Hub', 'Dispatched to ExampleHub_AAA', 'Expected - ExampleHub_AAA', 'RtoExpected - ExampleHub_AAA', 'Received at ExampleHub_AAA']
      .map((statusDetails, index) => ({ date: 1767400000000 + index * 3600_000, city: index ? 'Next town' : 'Example hub', statusDetails })));
    expect(parseEkart(value, NUMBER).events!.map(event => event.location)).toEqual(['Next town', undefined, undefined, undefined, 'Example hub', 'Example origin']);
  });
  it('reads an undelivered attempt and the update written with it as a failed attempt, not a delivery', () => {
    // In place of the delivery, after the run out for delivery.
    const value = fixture();
    value[NUMBER].shipmentTrackingDetails.splice(2, 1,
      { date: 1767434400000, city: 'Example hub', statusDetails: 'ShipmentUndeliveredAttempted - ExampleHub_AAA' },
      { date: 1767434400000, city: 'Example hub', statusDetails: 'undelivered_update - ExampleHub_AAA' });
    const result = parseEkart(value, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', current_stage_source: 'carrier_map' });
    // The update is the same attempt told again.
    expect(result.events!.slice(0, 2).map(({ provider_code, stage, stage_source }) => [provider_code, stage, stage_source]))
      .toEqual([['undelivered_update', 'failed_attempt', 'none'], ['ShipmentUndeliveredAttempted', 'failed_attempt', 'carrier_map']]);
    expect(result.delivered_at).toBeUndefined();
  });
  it('reads a round\'s outcome and its reason, told an hour or two apart, as one failed attempt', () => {
    const value = fixture();
    value[NUMBER].shipmentTrackingDetails.splice(2, 1,
      { date: 1767434400000, city: 'Example hub', statusDetails: 'Unsuccessful Undelivered. (Rescheduled to: 2026-01-04)' },
      { date: 1767440400000, city: 'Example hub', statusDetails: 'Unsuccessful Delivery attempt failed(No response from customer)' });
    const result = parseEkart(value, NUMBER);
    expect(result).toMatchObject({ current_stage: 'failed_attempt', current_stage_source: 'carrier_map' });
    expect(result.events!.slice(0, 2).map(({ stage, stage_source }) => [stage, stage_source]))
      .toEqual([['failed_attempt', 'none'], ['failed_attempt', 'carrier_map']]);
  });
  it('reads a round\'s "Unsuccessful" outcome in prose as a failed attempt, and a pickup run\'s as the parcel still with the seller', () => {
    expect(statusMap.stage(null, 'Unsuccessful Unable to attempt delivery due to operational issues')).toBe('failed_attempt');
    expect(statusMap.stage(null, 'Unsuccessful Undelivered. (Rescheduled to: 2026-01-04)')).toBe('failed_attempt');
    expect(statusMap.stage(null, 'Unsuccessful pickup attempt')).toBe('registered');
    // As results show them, without the label.
    for (const shown of ['Unable to attempt delivery due to operational issues', 'Not delivered. (Rescheduled to: 2026-01-04)', 'Delivery attempt failed(No response from customer)']) {
      expect(statusMap.stage(null, shown), shown).toBe('failed_attempt');
    }
    // After the pickup request, the failed pickup run is no failed delivery attempt.
    const value = fixture();
    value[NUMBER].shipmentTrackingDetails.splice(1, 2, { date: 1767232800000, city: 'Example origin', statusDetails: 'Unsuccessful pickup attempt' });
    const result = parseEkart(value, NUMBER);
    expect(result.events?.[0]).toMatchObject({ description: 'Unsuccessful pickup attempt', stage: 'registered', stage_source: 'carrier_map' });
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered' });
  });
  it('reads "Marked RTO" and its reason in prose as the start of the return to the seller', () => {
    expect(ekartScan('Marked RTO: ORDER_REJECT')).toEqual({ stage: 'exception', returning: true });
    for (const description of ['Marked RTO: ORDER_REJECT', 'Return to the seller: order refused']) {
      expect(statusMapAnswer({ carrier: 'ekart', description }), description).toEqual({ kind: 'mapped', stage: 'exception' });
    }
    const value = fixture();
    value[NUMBER].shipmentTrackingDetails.splice(2, 1,
      { date: 1767434400000, city: 'Example hub', statusDetails: 'Marked RTO: ORDER_REJECT' },
      { date: 1767438000000, city: 'Example hub', statusDetails: 'Delivered' });
    const result = parseEkart(value, NUMBER);
    expect(result).toMatchObject({ current_stage: 'returned' });
    expect(result.events?.[0]).toMatchObject({ provider_leg: 'return' });
  });
  it('replays every recorded status through the map', () => {
    for (const entry of statuses.entries) {
      const description = 'code' in entry && entry.code ? `${entry.code} - ExampleHub_AAA` : entry.wording === 'Received at' || entry.wording === 'Dispatched to' ? `${entry.wording} ExampleHub` : entry.wording!;
      expect(ekartScan(description).stage, description).toBe(entry.stage);
    }
    // The words results show for a code read as the code does.
    for (const entry of statuses.entries) {
      if ('code' in entry && entry.code) expect(statusMapAnswer({ carrier: 'ekart', description: ekartWords(`${entry.code} - ExampleHub_AAA`) }), entry.code).toEqual({ kind: 'mapped', stage: entry.stage });
    }
    // The hand-over to a hub begun, before that hub receives the parcel.
    expect(statusMapAnswer({ carrier: 'ekart', description: 'handover_initiated - Motherhub_EXA_AAA' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });
  it('shows an operational code in words before its hub, and prose as Ekart writes it', () => {
    expect(['InscannedAtDH', 'PrimaryDHInscan', 'OutForPickupEvent', 'dispatched_to_tc', 'handover_initiated', 'received', 'ShipmentUndeliveredAttempted', 'RtoExpected']
      .map(code => ekartWords(`${code} - ExampleHub_AAA`))).toEqual(['Inscanned at DH', 'Primary DH inscan', 'Out for pickup', 'Dispatched to TC', 'Handover initiated', 'Received',
      'Shipment undelivered attempted', 'RTO expected'].map(words => `${words} - ExampleHub_AAA`));
    for (const prose of ['Shipment Created', 'Received at ExampleHub_AAA', 'Dispatched to LKO/BTS', 'Out For Delivery', 'Delivery attempt failed(No response from customer)']) expect(ekartWords(prose)).toBe(prose);
    const [last] = parseEkart(load('return'), RETURN).events!;
    expect(last).toMatchObject({ provider_code: 'InscannedAtDH', description: 'Inscanned at DH - OriginHub_AAA', provider_leg: 'return' });
  });
  it('rejects mixed identities and malformed rows', () => {
    const value = fixture(); value.OTHER0000000001 = value[NUMBER];
    expect(() => parseEkart(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const wrong = fixture(); wrong.FMPP9999999999 = wrong[NUMBER]; delete wrong[NUMBER];
    expect(() => parseEkart(wrong, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    for (const row of [null, {}, { date: 1767456000000, statusDetails: {} }]) {
      const value = fixture(); value[NUMBER].shipmentTrackingDetails[0] = row;
      expect(() => parseEkart(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
  it('keeps unknown history and unresolved clocks inconclusive without inventing 1970 dates', () => {
    expect(() => parseEkart({}, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    const value = fixture(); value[NUMBER].shipmentTrackingDetails = [];
    expect(() => parseEkart(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: undefined }));
    value[NUMBER].shipmentTrackingDetails = [{ date: 1767456000, statusDetails: 'New operation', city: 'Example depot' }];
    expect(parseEkart(value, NUMBER)).toMatchObject({ status: 'unknown', last_update: null, events: [{ provider_time_text: '1767456000' }] });
    expect(parseEkart(value, NUMBER).current_stage).toBeUndefined();
  });
  it('retains the provider newest scan when its clock is unresolved', () => {
    const value = fixture(); value[NUMBER].shipmentTrackingDetails.at(-1).date = 'unknown';
    const result = parseEkart(value, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: null });
    expect(result.events?.[0]).toMatchObject({ description: 'Delivered', provider_time_text: 'unknown' });
    expect(result.delivered_at).toBeUndefined();
  });
  it('deduplicates rows, bounds history and validates every retained input row', () => {
    const value = fixture(); value[NUMBER].shipmentTrackingDetails.push(value[NUMBER].shipmentTrackingDetails[0]);
    expect(parseEkart(value, NUMBER).events).toHaveLength(3);
    value[NUMBER].shipmentTrackingDetails = Array.from({ length: 1001 }, () => value[NUMBER].shipmentTrackingDetails[0]);
    expect(() => parseEkart(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});
describe('Ekart retrieval', () => {
  it('bootstraps separate CSRF cookie sessions and forwards host identity', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      if (String(url).includes('/shipmenttrack/')) {
        const response = new Response('<meta name="csrf-token" content="synthetic-csrf">', { headers: { 'Set-Cookie': 'session=synthetic-session; Path=/; Secure' } });
        Object.defineProperty(response, 'url', { value: String(url) }); return response;
      }
      expect(new Headers(init?.headers).get('Cookie')).toContain('session=synthetic-session');
      return new Response(JSON.stringify(fixture()));
    });
    await new EkartTracker({ fetcher, userAgent: 'Synthetic tracker' }).fetch(NUMBER);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [url, init] = fetcher.mock.calls[1]!;
    expect(url).toBe('https://ekartlogistics.com/ekartlogistics-web-routes-api/ekartlogistics-web-proxy/trackings/v2');
    expect(init).toMatchObject({ method: 'POST', body: JSON.stringify({ tracking_ids: NUMBER }), cache: 'no-store', redirect: 'manual' });
    expect(new Headers(init?.headers).get('csrf-token')).toBe('synthetic-csrf');
    expect(new Headers(init?.headers).get('x-user-agent')).toBe('Synthetic tracker EKCL/website/1');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });
  it('recognizes a number with history, reads its empty answer as unknown, and asks nothing for another shape', async () => {
    const replying = (body: unknown) => vi.fn<typeof fetch>().mockImplementation(async (url) => String(url).includes('/shipmenttrack/')
      ? new Response('<meta name="csrf-token" content="synthetic-csrf">') : new Response(JSON.stringify(body)));
    const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(carrier(replying(fixture())).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    await expect(carrier(replying({})).recognize!(NUMBER)).resolves.toEqual({ known: false });
    const unused = vi.fn<typeof fetch>();
    await expect(carrier(unused).recognize!('FMPP123')).resolves.toEqual({ known: false });
    expect(unused).not.toHaveBeenCalled();
  });
  it('keeps a session reset separate from unknown parcel history', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 205 }));
    await expect(new EkartTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
  });
  it('does no I/O for invalid or aborted input, and bounds bootstrap bodies', async () => {
    const unused = vi.fn<typeof fetch>();
    await expect(new EkartTracker({ fetcher: unused }).fetch('123')).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(new EkartTracker({ fetcher: unused }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(unused).not.toHaveBeenCalled();
    const oversized = vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(500_001)));
    await expect(new EkartTracker({ fetcher: oversized }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
  });
});

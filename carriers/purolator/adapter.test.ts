import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { adapter, PurolatorTracker } from './adapter.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { normalizePurolatorNumber, parsePurolator } from './parser.js';
import { statusMap } from './status.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { detectCarrierMatch } from '../../core/detection/index.js';

const NUMBER = '199999999977';
const OTHER = '100000000002';
const fixture = JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));
const payload = () => structuredClone(fixture);

describe('Purolator direct tracking', () => {
  it('confirms ambiguous PINs through HTTP while preserving identity and failure kinds', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(payload())));
    const carrier = adapter({ fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    await expect(carrier.recognize!(NUMBER, { budgetMs: 1000 })).resolves.toMatchObject({ known: true, lastActivityAt: null });
    await expect(carrier.recognize!('invalid')).resolves.toMatchObject({ known: false });
    expect(fetcher).toHaveBeenCalledOnce();
    fetcher.mockResolvedValue(new Response(JSON.stringify(payload())));
    await expect(carrier.recognize!(OTHER)).rejects.toMatchObject({ kind: 'schema' });
    fetcher.mockResolvedValue(new Response('Too many requests', { status: 429, headers: { 'Retry-After': '60' } }));
    await expect(carrier.recognize!(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 60_000 });
    fetcher.mockResolvedValue(Response.json({ searchResult: [{ sequenceId: 1, trackingId: NUMBER, status: 'NOT FOUND', shipmentIndex: -1 }], shipment: [] }));
    await expect(carrier.recognize!(NUMBER)).resolves.toEqual({ known: false });
  });
  it('maps each historical code and preserves cross-country clocks without assigning a zone', () => {
    const result = normalizeCarrierResult(parsePurolator(payload(), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Shipment delivered',
      last_update: null, last_update_local: '2026-01-04T14:00:00', expected_delivery: null });
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'ready_for_pickup', 'failed_attempt', 'out_for_delivery', 'in_transit', 'accepted', 'registered']);
    expect(result.events?.[0]).toMatchObject({ local_time: '2026-01-04T14:00:00', location: 'Example City, QC, CA', provider_code: '9500' });
    expect(result.events?.every((event) => !event.time)).toBe(true);
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.weight_kg).toBeCloseTo(0.90718474);
  });

  it("keeps the country alone of a scan whose town is the carrier's own name", () => {
    const value = payload();
    value.shipment[0].package[0].events.at(-1).location = { city: 'PUROLATOR', countryCode: 'CA' };
    expect(parsePurolator(value, NUMBER).events?.at(-1)).toMatchObject({ provider_code: '3010', location: 'CA' });
  });

  it('keeps who signed and the recipient with their address and postcode, where the reply gives them', () => {
    expect(normalizeCarrierResult(parsePurolator(payload(), NUMBER)))
      .toMatchObject({ signed_by: 'Private Signature', receiver_name: 'Private Recipient', receiver_address: 'Private Address, Z0Z0Z0' });
    const value = payload();
    // A picture, and a parcel the counter still holds, name no signer.
    value.shipment[0].package[0].details.deliveryDetails.signature = 'https://example.test/signature.png';
    expect(parsePurolator(value, NUMBER)).not.toHaveProperty('signed_by');
    const waiting = payload(); waiting.shipment[0].package[0].events.shift();
    expect(parsePurolator(waiting, NUMBER)).not.toHaveProperty('signed_by');
    delete waiting.shipment[0].details;
    expect(parsePurolator(waiting, NUMBER)).not.toHaveProperty('receiver_address');
  });

  it('reads a delivery that the pickup follows as the hand-over to the counter', () => {
    const scan = (dateTime: string, code: string, description: string) => ({ dateTime, code, description, location: { city: 'Example City', provinceState: 'QC', countryCode: 'CA' } });
    const value = payload();
    const { events } = value.shipment[0].package[0];
    events.splice(0, 3, scan('2026-01-03 16:02:00', '9550', 'Available for pickup for 5 business days from arrival date at the counter'), scan('2026-01-03 16:00:00', '9000', 'Shipment delivered'));
    const waiting = parsePurolator(value, NUMBER);
    expect(waiting).toMatchObject({ current_stage: 'ready_for_pickup', status: 'in_transit' });
    expect(waiting).not.toHaveProperty('signed_by');
    expect(waiting.events![1]).toMatchObject({ provider_code: '9000', description: 'Delivered to the pickup counter', original_description: 'Shipment delivered', stage: 'ready_for_pickup' });
    expect(statusMap.stage('9000', waiting.events![1]!.description!)).toBe('ready_for_pickup');
    // The same on a second round, whose codes end in 1.
    const again = structuredClone(value);
    again.shipment[0].package[0].events[1].code = '9001';
    expect(parsePurolator(again, NUMBER).events![1]).toMatchObject({ provider_code: '9001', description: 'Delivered to the pickup counter', stage: 'ready_for_pickup' });
    expect(statusMap.stage('9001', 'Delivered to the pickup counter')).toBe('ready_for_pickup');
    // The collection there is the delivery, and so is a 9000 nothing follows.
    events.unshift(scan('2026-01-04 14:00:00', '9500', 'Shipment delivered'));
    expect(parsePurolator(value, NUMBER).events!.slice(0, 3).map(({ stage }) => stage)).toEqual(['delivered', 'ready_for_pickup', 'ready_for_pickup']);
    events.splice(0, 2);
    expect(parsePurolator(value, NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Shipment delivered' });
  });

  it('maps the delivery, label, delay and address codes the tracker also sends', () => {
    const scan = (code: string, description: string) => ({ dateTime: '2026-01-05 10:00:00', code, description, location: { city: 'Example City', provinceState: 'QC', countryCode: 'CA' } });
    for (const [code, description, status, stage] of [
      ['9000', 'Shipment delivered', 'delivered', 'delivered'],
      ['9001', 'Shipment delivered', 'delivered', 'delivered'],
      ['3000', 'Shipper created a label', 'pending', 'registered'],
      ['2300', 'Picked up by Purolator', 'in_transit', 'accepted'],
      ['2385', 'Picking up from shipper location - pending arrival and induction at Purolator', 'in_transit', 'accepted'],
      ['1310', 'Arrived at sort facility', 'in_transit', 'in_transit'],
      ['4061', 'Arrived at sort facility', 'in_transit', 'in_transit'],
      ['4201', 'On vehicle for delivery', 'out_for_delivery', 'out_for_delivery'],
      ['0510', 'Delayed in transit due to rail delay', 'in_transit', 'in_transit'],
      ['7810', 'Cleared customs', 'in_transit', 'in_transit'],
      ['6500', 'Address correction required - resolution in progress', 'exception', 'exception'],
      ['9230', 'Address correction required - missing entry code', 'exception', 'failed_attempt'],
      ['9250', 'Attempted delivery - receiver unavailable', 'exception', 'failed_attempt'],
      ['6530', 'Illegible label - update required', 'exception', 'exception'],
      ['6730', "Shipment being redirected at customer's request", 'in_transit', 'in_transit'],
      ['4300', 'Delayed due to sorting error', 'in_transit', 'in_transit'],
      ['9620', 'Shipment unclaimed - to be returned to sender', 'exception', 'exception'],
      ['9330', 'Delivery rescheduled for the next business day', 'exception', 'failed_attempt'],
    ] as const) {
      const value = payload(); value.shipment[0].package[0].events.unshift(scan(code, description));
      const result = normalizeCarrierResult(parsePurolator(value, NUMBER));
      expect(result).toMatchObject({ status, current_stage: stage });
      expect(result.events?.[0]).toMatchObject({ provider_code: code, stage });
    }
  });

  it('keeps the estimated delivery day only while the parcel is on its way, and reads the destination country', () => {
    const value = payload(); value.shipment[0].package[0].events.splice(0, 4);
    value.shipment[0].details.receiverCountryCode = 'CA';
    expect(parsePurolator(value, NUMBER)).toMatchObject({ status: 'in_transit', expected_delivery: '2026-01-03', destination_country: 'CA' });
    value.shipment[0].package[0].estimatedDeliveryDate = '2026-01-02';
    expect(parsePurolator(value, NUMBER).expected_delivery).toBe('2026-01-02');
    // A day that passed without a visit stays on a late parcel. A missed one ends it, until a later day is given.
    value.shipment[0].package[0].estimatedDeliveryDate = '2026-01-01';
    expect(parsePurolator(value, NUMBER)).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-01-01' });
    const missed = payload(); missed.shipment[0].package[0].events.splice(0, 2);
    const visit = missed.shipment[0].package[0].events[0].dateTime.slice(0, 10);
    for (const [day, read] of [['2026-01-01', null], [visit, null], ['2026-01-09', '2026-01-09']]) {
      missed.shipment[0].package[0].estimatedDeliveryDate = day;
      expect(parsePurolator(missed, NUMBER), day).toMatchObject({ current_stage: 'failed_attempt', expected_delivery: read });
    }
    // The hours the page prints after the day: a time, or the evening's.
    for (const [given, read] of [['2026-01-03 12:00:00', '2026-01-03 12:00'], ['2026-01-03 17:00 - 21:00', '2026-01-03 17:00–21:00'], ['2026-01-03 00:00:00', '2026-01-03']]) {
      value.shipment[0].package[0].estimatedDeliveryDate = given;
      expect(parsePurolator(value, NUMBER).expected_delivery).toBe(read);
    }
    for (const day of ['2026-02-30', '03/01/2026', 20260103]) {
      value.shipment[0].package[0].estimatedDeliveryDate = day;
      expect(parsePurolator(value, NUMBER).expected_delivery).toBeNull();
    }
    const pickup = payload(); pickup.shipment[0].package[0].events.shift();
    expect(parsePurolator(pickup, NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup', expected_delivery: null });
    // Nobody collected it: a day in the wait was no late one, and a new day still ahead is told.
    const uncollected = pickup.shipment[0].package[0];
    uncollected.events.unshift({ ...uncollected.events[0], dateTime: '2026-01-12 09:00:00', code: '9620', description: 'Shipment unclaimed - to be returned to sender' });
    for (const [day, read] of [['2026-01-06', null], ['2026-01-14', '2026-01-14']]) {
      uncollected.estimatedDeliveryDate = day;
      expect(parsePurolator(pickup, NUMBER), day!).toMatchObject({ current_stage: 'exception', expected_delivery: read });
    }
    expect(parsePurolator(payload(), NUMBER).expected_delivery).toBeNull();
    value.shipment[0].details.receiverCountryCode = 'Canada';
    expect(parsePurolator(value, NUMBER)).not.toHaveProperty('destination_country');
  });

  it('names the business days the page counts instead of a day, while the parcel is on its way', () => {
    const value = payload(); value.shipment[0].package[0].events.splice(0, 4);
    Object.assign(value.shipment[0].package[0], { estimatedDeliveryDate: null, transitDays: 3 });
    expect(parsePurolator(value, NUMBER)).toMatchObject({ expected_delivery: null, unread_estimates: ['package.transitDays'] });
    const delivered = payload(); delivered.shipment[0].package[0].transitDays = 3;
    expect(parsePurolator(delivered, NUMBER)).not.toHaveProperty('unread_estimates');
  });

  it('names the shipment and its packages when the reply lists all of several', () => {
    expect(parsePurolator(payload(), NUMBER)).not.toHaveProperty('shipment_number');
    const value = payload(); const shipment = value.shipment[0];
    const pieces = [NUMBER, '199999999985', '199999999993'];
    shipment.package.push({ pin: pieces[1], events: null }, { pin: pieces[2], events: null });
    shipment.pieceTotalCount = 3;
    expect(parsePurolator(value, NUMBER)).toMatchObject({ shipment_number: NUMBER, piece_numbers: pieces });
    shipment.pieceTotalCount = 4;
    const partial = parsePurolator(value, NUMBER);
    expect(partial).not.toHaveProperty('shipment_number');
    expect(partial).not.toHaveProperty('piece_numbers');
  });

  it("gives Canada Post's number for a parcel handed to it, beside the scan the page links it from", () => {
    const value = payload(); const item = value.shipment[0].package[0]; item.events.splice(0, 4);
    item.lastEvent = { ...item.events[0], partnerPin: '1000000000000001' };
    expect(parsePurolator(value, NUMBER)).not.toHaveProperty('delivery_tracking_number');
    Object.assign(item.events[0], { code: '4100', reasonCode: 'CPC', description: 'Example transfer to Canada Post' });
    expect(parsePurolator(value, NUMBER)).toMatchObject({ delivery_carrier: 'canada-post', delivery_tracking_number: '1000000000000001' });
    item.lastEvent.partnerPin = 'not a number';
    expect(parsePurolator(value, NUMBER)).not.toHaveProperty('delivery_carrier');
  });

  it('binds the returned search indexes to an exact unique package rather than selecting the first shipment', () => {
    const wrongSearch = payload(); wrongSearch.searchResult[0].trackingId = OTHER;
    const wrongItem = payload(); wrongItem.shipment[0].package[0].pin = OTHER;
    const duplicate = payload(); duplicate.shipment[0].package.push(duplicate.shipment[0].package[0]);
    const missingIndex = payload(); delete missingIndex.searchResult[0].packageIndex;
    const badIndex = payload(); badIndex.searchResult[0].shipmentIndex = 99;
    const refSearch = payload(); refSearch.searchResult[0].type = 'REFERENCE';
    for (const value of [null, {}, wrongSearch, wrongItem, duplicate, missingIndex, badIndex, refSearch]) {
      expect(() => parsePurolator(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    const multiple = payload(); multiple.shipment[0].package.unshift({ ...payload().shipment[0].package[0], pin: OTHER, events: [] });
    multiple.shipment[0].pieceTotalCount = 2; multiple.searchResult[0].packageIndex = 1;
    expect(parsePurolator(multiple, NUMBER)).toMatchObject({ status: 'delivered' });
    expect(parsePurolator(multiple, NUMBER)).not.toHaveProperty('weight_kg');
  });

  it('preserves newest-first order across offset and unresolved clocks, never moving old delivery to current', () => {
    const value = payload(); value.shipment[0].package[0].events[1].dateTime = '2026-01-03T16:00:00-05:00';
    const result = parsePurolator(value, NUMBER);
    expect(result.last_update).toBeNull();
    expect(result.last_update_local).toBe('2026-01-04T14:00:00');
    expect(result.events?.[1]?.time).toBe('2026-01-03T16:00:00-05:00');
    value.shipment[0].package[0].events.unshift({ dateTime: '2026-01-05 10:00:00', code: 'NEW', description: 'Unfamiliar provider wording' });
    expect(parsePurolator(value, NUMBER)).toMatchObject({ status: 'unknown', last_status_text: 'Unfamiliar provider wording', last_update_local: '2026-01-05T10:00:00' });
    expect(parsePurolator(value, NUMBER)).not.toHaveProperty('current_stage');
    value.shipment[0].package[0].events[0].dateTime = '2026-02-30 10:00:00';
    expect(parsePurolator(value, NUMBER).events?.[0]).toMatchObject({ provider_time_text: '2026-02-30 10:00:00' });
    expect(parsePurolator(value, NUMBER).events?.[0]).not.toHaveProperty('local_time');
    value.shipment[0].package[0].events[0].dateTime = '2026-01-05T10:00:00+99:00';
    expect(parsePurolator(value, NUMBER).events?.[0]).toMatchObject({ provider_time_text: '2026-01-05T10:00:00+99:00' });
    expect(parsePurolator(value, NUMBER).events?.[0]).not.toHaveProperty('time');
  });

  it('leaves arbitrary prototype property names unmapped', () => {
    for (const code of ['constructor', 'toString', '__proto__']) {
      const value = payload();
      value.shipment[0].package[0].events.unshift({ code, description: 'Unfamiliar provider wording', dateTime: '2026-01-05 10:00:00' });
      const result = normalizeCarrierResult(parsePurolator(value, NUMBER));
      expect(result.status).toBe('unknown');
      expect(result).not.toHaveProperty('current_stage');
      expect(result.events?.[0]).not.toHaveProperty('stage');
    }
  });

  it('does not mistake pickup availability for delivery even when the presentation summary says delivered', () => {
    const value = payload(); value.shipment[0].package[0].events.shift();
    expect(normalizeCarrierResult(parsePurolator(value, NUMBER))).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup' });
    expect(parsePurolator(value, NUMBER)).not.toHaveProperty('delivered_at');
    value.shipment[0].package[0].events[0].dateTime = '2026-01-03T16:00:00-05:00';
    expect(parsePurolator(value, NUMBER).last_update).toBe('2026-01-03T16:00:00-05:00');
    const delivered = payload(); delivered.shipment[0].package[0].events[0].dateTime = '2026-01-04T14:00:00-05:00';
    expect(parsePurolator(delivered, NUMBER).delivered_at).toBe('2026-01-04T14:00:00-05:00');
  });

  it('rejects incomplete and empty histories, excessive rows and ambiguous unknown replies', () => {
    for (const scan of [null, {}, { code: '3010' }]) {
      const value = payload(); value.shipment[0].package[0].events.unshift(scan);
      expect(() => parsePurolator(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    const empty = payload(); empty.shipment[0].package[0].events = [];
    expect(() => parsePurolator(empty, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    const excessive = payload(); excessive.shipment[0].package[0].events = Array.from({ length: 501 }, () => payload().shipment[0].package[0].events[0]);
    expect(() => parsePurolator(excessive, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    const conflict = { searchResult: [{ sequenceId: 1, trackingId: NUMBER, status: 'CONFLICT', shipmentIndex: -1,
      errors: [{ code: '2003', description: 'The search criteria provided results in more than one PIN returned.  Please refine the search criteria.' }] }], shipment: [] };
    expect(() => parsePurolator(conflict, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePurolator(conflict, NUMBER)).not.toThrowError(expect.objectContaining({ reason: 'portal_not_found' }));
  });

  it('marks a NOT FOUND reply as an answer about the number, not an outage', () => {
    const missing = { searchResult: [{ sequenceId: 1, trackingId: NUMBER, status: 'NOT FOUND', shipmentIndex: -1 }], shipment: [] };
    expect(() => parsePurolator(missing, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    expect(() => parsePurolator({ ...missing, searchResult: [{ ...missing.searchResult[0], trackingId: OTHER }] }, NUMBER))
      .toThrowError(expect.objectContaining({ kind: 'schema' }));
    const listed = { ...missing, shipment: payload().shipment };
    expect(() => parsePurolator(listed, NUMBER)).not.toThrowError(expect.objectContaining({ reason: 'portal_not_found' }));
  });

  it('deduplicates scans, bounds text and excludes references and proof links', () => {
    const value = payload(); value.shipment[0].package[0].events.push(structuredClone(value.shipment[0].package[0].events[0]));
    expect(parsePurolator(value, NUMBER).events).toHaveLength(7);
    expect(JSON.stringify(parsePurolator(value, NUMBER))).not.toMatch(/Private Reference|private-proof|estimatedDeliveryDate/);
    value.shipment[0].details.weight = { unit: 'KG', value: 2.5 };
    expect(parsePurolator(value, NUMBER).weight_kg).toBe(2.5);
    for (const weight of [{ unit: 'KG', value: 0 }, { unit: 'LB', value: -1 }, { unit: 'OZ', value: 1 }]) {
      value.shipment[0].details.weight = weight;
      expect(parsePurolator(value, NUMBER)).not.toHaveProperty('weight_kg');
    }
    value.shipment[0].package[0].events[0].description = 'x'.repeat(600);
    expect(parsePurolator(value, NUMBER).events?.[0]?.description).toHaveLength(500);
  });

  it('uses the actual anonymous POST and no account, session bootstrap or retry', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(payload())));
    await new PurolatorTracker({ fetcher }).fetch(NUMBER);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, request] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://public-tracking.purolator.com/tracking/data');
    expect(request?.method).toBe('POST');
    expect(JSON.parse(String(request?.body))).toEqual({ search: [{ trackingId: NUMBER, sequenceId: 1, eventSortOrder: 'd' }], language: 'en' });
    const headers = new Headers(request?.headers);
    expect(headers.get('User-Agent')).toMatch(/Mozilla\/5.0.*Chrome\/\d+/);
    expect(headers.get('x-api-key')).toBeTruthy();
    expect(headers.has('Authorization')).toBe(false);
    expect(headers.has('Cookie')).toBe(false);
    expect(normalizePurolatorNumber('199 999 999.977')).toBe(NUMBER);
    for (const invalid of ['123', 'BYS000000000', `${NUMBER}?tracking=other`]) expect(() => normalizePurolatorNumber(invalid)).toThrow(InvalidInputError);
  });

  it('accepts PINs that start with a 6 and offers them only when they pass the Luhn check', () => {
    expect(normalizePurolatorNumber('600 000 000 007')).toBe('600000000007');
    expect(() => normalizePurolatorNumber('700000000005')).toThrow(InvalidInputError);
    expect(detectCarrierMatch('600000000007').candidates).toContain('purolator');
    expect(detectCarrierMatch('600000000008').candidates).not.toContain('purolator');
  });

  it('classifies explicit AWS challenge replies, generic missing resources, malformed JSON, throttling and outages separately', async () => {
    const fetcher = vi.fn<typeof fetch>(); const tracker = new PurolatorTracker({ fetcher });
    for (const [status, action, body, kind] of [
      [405, 'captcha', '<html>AWS challenge</html>', 'challenge'],
      [202, 'challenge', '', 'challenge'],
      [405, '', '', 'indeterminate'],
      [404, '', '<h1>Not found</h1>', 'indeterminate'],
      [410, '', '', 'indeterminate'],
      [403, '', 'Forbidden', 'challenge'],
      [503, '', 'Unavailable', 'maintenance'],
      [200, '', '<h1>Unexpected service page</h1>', 'schema'],
    ] as const) {
      fetcher.mockResolvedValue(new Response(body, { status, headers: { 'x-amzn-waf-action': action } }));
      await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind });
    }
    fetcher.mockResolvedValue(new Response('Too many requests', { status: 429, headers: { 'Retry-After': '600' } }));
    await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 600_000 });
  });

  it('stops on cancellation before and during the request and respects exhausted budgets', async () => {
    const fetcher = vi.fn<typeof fetch>(); const tracker = new PurolatorTracker({ fetcher });
    const cancelled = new AbortController(); cancelled.abort();
    await expect(tracker.fetch(NUMBER, { signal: cancelled.signal })).rejects.toMatchObject({ name: 'AbortError' });
    await expect(tracker.fetch(NUMBER, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(fetcher).not.toHaveBeenCalled();
    const controller = new AbortController();
    fetcher.mockImplementation(async (_url, request) => { controller.abort(); expect(request?.signal?.aborted).toBe(true); throw request?.signal?.reason; });
    await expect(tracker.fetch(NUMBER, { signal: controller.signal })).rejects.toMatchObject({ kind: 'transport' });
  });
});

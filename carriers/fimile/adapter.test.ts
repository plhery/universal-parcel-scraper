import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseFimileReply } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const row = reply.data[0];
const withRow = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, data: [{ ...row, ...fields }] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('FIMILE', () => {
  it('reads the events newest first in the page’s wording, once each, without the ones the page hides, staged by their type', () => {
    const result = parseFimileReply(found, ' fm2026031000001 ');
    expect(result.events!.map(({ time, location, description, stage, provider_code }) => [time, location, description, stage, provider_code])).toEqual([
      ['2026-03-13T20:33:00.000Z', 'Example City, CA, US', 'Delivery documentation.', undefined, 'delivery_documentation'],
      ['2026-03-13T20:32:05.000Z', 'Example City, CA, US', 'Delivered.', 'delivered', 'delivered'],
      ['2026-03-13T15:00:00.000Z', 'Example City, CA, US', 'The package is out for delivery.', 'out_for_delivery', 'out_for_delivery'],
      ['2026-03-12T22:10:00.000Z', 'Example City, CA, US', 'Delivery failed: Customer cannot be reached', 'failed_attempt', 'delivery_failed'],
      ['2026-03-12T15:05:41.000Z', 'Example City, CA, US', 'The package is out for delivery.', 'out_for_delivery', 'out_for_delivery'],
      ['2026-03-11T16:40:12.000Z', 'Ontario, CA, US', 'Your package has arrived at the warehouse.', 'in_transit', 'warehouse_received'],
      ['2026-03-10T02:15:00.000Z', 'Ontario, CA, US', 'Order received.', 'registered', 'order_created'],
    ]);
    // The proof of delivery after it is a notice: the delivery stands.
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivery documentation.', last_update: '2026-03-13T20:33:00.000Z', expected_delivery: null });
  });

  it('reads where the parcel was left, in the page’s words, and who took it, once delivered', () => {
    expect(parseFimileReply(found, 'FM2026031000001')).toMatchObject({ delivery_note: 'Front Door' });
    const delivered = (fields: Record<string, unknown>, eventType = 'DELIVERED') => parseFimileReply(withRow({
      events: [{ eventType, eventTime: '2026-03-13T20:32:05Z', ...fields }] }), 'FM2026031000001');
    const result = delivered({ receiptLocation: 'Behind the blue gate', receiverName: 'J***', consignee: 'Sample Person' });
    expect(result).toMatchObject({ delivery_note: 'Behind the blue gate', signed_by: 'Sample Person' });
    expect(viewerText(result)).not.toMatch(/blue gate|Sample Person/);
    for (const other of [delivered({}), delivered({ receiverName: 'J***' }), delivered({ deliveryLocation: 'garage', consignee: 'Sample Person' }, 'OUT_FOR_DELIVERY')]) {
      expect(other).not.toHaveProperty('delivery_note');
      expect(other).not.toHaveProperty('signed_by');
    }
  });

  it('reads a freight shipment’s partner codes and wall clocks, its cancellation and its unknown codes as the page does', () => {
    const freight = parseFimileReply(withRow({ businessType: 'LTL', events: [
      { eventType: 'UNALLOCATED', eventTime: '2026-03-09 08:00:00' },
      { eventType: 'XML', eventTime: '2026-03-09 09:00:00', remark: 'EDI' },
      { eventType: 'COB', eventTime: '2026-03-10 11:30', eventLocation: { city: 'Example', stateProvince: 'NJ', countryCode: 'US', street1: '1 Example Street' } },
      { eventType: 'Departed Service Center In Example, NJ', eventTime: '2026-03-11 06:00:00', eventLocation: { city: 'Example', stateProvince: 'NJ', countryCode: 'US' } },
      { eventType: 'NEW_PARTNER_CODE', eventTime: '2026-03-12 07:15:00' },
    ] }), 'FM2026031000001');
    expect(freight.events!.map(({ local_time, time, location, description, stage }) => [local_time, time, location, description, stage])).toEqual([
      ['2026-03-12T07:15:00', undefined, undefined, 'NEW_PARTNER_CODE', undefined],
      ['2026-03-11T06:00:00', undefined, 'Example, NJ, US', 'Has left the service center.', 'in_transit'],
      ['2026-03-10T11:30:00', undefined, 'Example, NJ, US', 'Package in transit.', 'in_transit'],
      ['2026-03-09T09:00:00', undefined, undefined, 'Shipment information has been sent to Maersk.', 'registered'],
    ]);
    expect(freight).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'NEW_PARTNER_CODE', last_update: null, last_update_local: '2026-03-12T07:15:00' });
    const cancelled = parseFimileReply(withRow({ events: [{ eventType: 'EXCEPTION_CANCEL', remark: 'Shipment Cancelled', eventTime: '2026-03-10T08:00:00-07:00' }] }), 'FM2026031000001');
    expect(cancelled).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'The order has been cancelled.', last_update: '2026-03-10T15:00:00.000Z' });
  });

  it('reads a parcel sent back as returned once its sender has it, not at the warehouse', () => {
    const back = parseFimileReply(withRow({ events: [{ eventType: 'RETURNING', eventTime: '2026-03-14T08:00:00-07:00' },
      { eventType: 'RETURN_RECEIVED', eventTime: '2026-03-15T08:00:00-07:00' }, { eventType: 'RETURNED', eventTime: '2026-03-17T08:00:00-07:00' }] }), 'FM2026031000001');
    expect(back.events!.map(({ provider_code, stage, return_state }) => [provider_code, stage, return_state])).toEqual([
      ['returned', 'returned', undefined], ['return_received', 'exception', 'under_way'], ['returning', 'exception', undefined]]);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'returned' });
  });

  it('answers the app by the event types its statuses.json records', () => {
    const { entries } = JSON.parse(fixture('../statuses.json')) as { entries: { code: string; stage?: string }[] };
    for (const { code, stage } of entries) {
      expect(statusMap.stage(code, 'any wording'), code).toBe(stage);
      expect(statusMap.gaps.some((gap) => gap.code === code), code).toBe(!stage);
    }
    expect(statusMap.stage('COB', 'cob')).toBe('in_transit');
    expect(statusMap.codeKey!('Departed Service Center In Example, NJ')).toBe('departed_service_center');
  });

  it('reads no events as not found, a held number without events as no history, and a refusal or another row as inconclusive', () => {
    expect(() => parseFimileReply(missing, 'FMZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseFimileReply(missing, 'FMZZ00000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseFimileReply(withRow({ events: [] }), 'FM2026031000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseFimileReply(withRow({ events: [{ eventType: 'FEDEX_TRANSFERRED', eventTime: '2026-03-11T19:00:00Z' }] }), 'FM2026031000001'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseFimileReply(JSON.stringify({ code: 1, msg: '系统异常，请稍后再试', i18nCode: null, data: null }), 'FM2026031000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseFimileReply('<html><script>var acw_sc__v2 = 1;</script></html>', 'FM2026031000001')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '[]', JSON.stringify({ code: 200, data: 'x' }), withRow({ events: {} }), withRow({ events: ['x'] }),
      withRow({ events: [{ eventType: 'DELIVERED', eventTime: '13/03/2026 20:32' }] }), withRow({ events: [{ eventType: 'DELIVERED', eventTime: '2026-02-30 10:32:00' }] })]) {
      expect(() => parseFimileReply(body, 'FM2026031000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'fmzz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('FMZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(init!.body))).toEqual({ trackingNumbers: ['FMZZ00000001'] });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('FM2026031000001')).resolves.toMatchObject({ known: true });
    for (const number of ['FM2026;0001', 'ABCDEFGH', 'FM1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'FM2026031000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: 'FM2026031000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});

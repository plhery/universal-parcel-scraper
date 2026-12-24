import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, COURIER_PLUS_LOOKUP, COURIER_PLUS_PAGE, COURIER_PLUS_PUBLIC_TOKEN, courierPlusRequest, CourierPlusTracker, normalizeCourierPlusNumber,
  parseCourierPlusReply } from './adapter.js';
import { viewerText } from '../../testing/viewerText.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = '2N10000000001';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (...data: unknown[]) => JSON.stringify({ status: 200, success: true, message: 'Shipment details retrieved', data });
const row = (date: unknown, status: string, location = '') => ({ status, location, date });

describe('CourierPlus replies', () => {
  it('reads the shipment’s rows newest first on their wall clocks, with its estimate, its destination and who took it', () => {
    const result = parseCourierPlusReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description, location }) => [local_time, description, location ?? null])).toEqual([
      ['2026-03-11T14:20:00', 'Package Delivered', 'Lekki, Lagos'],
      ['2026-03-11T08:05:00', 'Out For Delivery', 'Lekki, Lagos'],
      ['2026-03-10T19:40:00', 'Arrived at Facility', 'Ikeja Hub, Lagos'],
      ['2026-03-09T22:10:00', 'In Transit', null],
      ['2026-03-09T09:30:00', 'Shipment Created', 'Wuse, Abuja'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Package Delivered', last_update: null,
      last_update_local: '2026-03-11T14:20:00', expected_delivery: '2026-03-12', receiver_address: 'Lagos', signed_by: 'A. Recipient' });
    expect(viewerText(result)).not.toMatch(/Lagos|A\. Recipient/);
    expect(JSON.stringify(result)).not.toMatch(/FCT/);
    // Only a delivery names who took the parcel.
    const moving = parseCourierPlusReply(answer({ awbNo: NUMBER, tracking_status: [{ ...row('2026-03-11 08:05:00', 'Out For Delivery'),
      destination: 'Lagos', pod: 'A. Recipient' }] }), NUMBER);
    expect(moving).toMatchObject({ current_stage: 'out_for_delivery', receiver_address: 'Lagos' });
    expect(moving).not.toHaveProperty('signed_by');
  });

  it('reads a clock with an offset as an instant, and an undelivered row as no delivery', () => {
    const result = parseCourierPlusReply(answer({ awbNo: NUMBER, tracking_status: [row('2026-03-11T09:00:00.000000Z', 'Undelivered', 'Lekki, Lagos'),
      row('2026-03-10 19:40', 'Arrived at Facility'), { status: 'Shipment Created', date: '', scanDate: '2026-03-09 09:30:00.000' }] }), NUMBER);
    expect(result.events!.map(({ time, local_time }) => [time ?? null, local_time ?? null]))
      .toEqual([['2026-03-11T09:00:00Z', null], [null, '2026-03-10T19:40:00'], [null, '2026-03-09T09:30:00']]);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_update: '2026-03-11T09:00:00Z', expected_delivery: null });
  });

  it('reads the service’s empty answer as not found, failures and other numbers as inconclusive', () => {
    expect(() => parseCourierPlusReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [JSON.stringify({ status: 500, success: false, message: 'Server error', data: [] }),
      JSON.stringify({ status: 200, success: true, message: 'Request received', data: [] }),
      answer({ awbNo: '2N10000000002', tracking_status: [row('2026-03-02 01:30:00', 'Package Delivered')] })]) {
      expect(() => parseCourierPlusReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(parseCourierPlusReply(answer({ awbNo: '2N10000000002', tracking_status: [] }, { awbNo: NUMBER,
      tracking_status: [row('2026-03-02 01:30:00', 'Package Delivered')] }), NUMBER)).toMatchObject({ status: 'delivered' });
  });

  it('reads a shipment without rows as without history, and other replies as schema errors', () => {
    expect(() => parseCourierPlusReply(answer({ awbNo: NUMBER, tracking_status: [] }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ success: true, data: {} }), answer('x'), answer({ tracking_status: {} }),
      answer({ tracking_status: ['x'] }), answer({ tracking_status: [row('soon', 'Package Delivered')] }),
      answer({ tracking_status: [row('2026-02-30 10:00:00', 'Package Delivered')] })]) {
      expect(() => parseCourierPlusReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeCourierPlusNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['2N12', 'COURIERPLUS', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeCourierPlusNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['CourierPlus', 'Courier Plus', 'CourierPlus Nigeria', 'CourierPlus Services Limited']) expect(carrierIdFromName(name), name).toBe('courier-plus-ng');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('courier-plus-ng');
  });
});

describe('CourierPlus tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, init?.body, headers.get('referer'), headers.get('content-type'), headers.get('publicapiaccesstoken')])
        .toEqual([COURIER_PLUS_LOOKUP, 'POST', courierPlusRequest(NUMBER), COURIER_PLUS_PAGE, 'application/vnd.api+json', COURIER_PLUS_PUBLIC_TOKEN]);
      expect(headers.get('idm-key')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      return reply();
    });
    return { fetcher, tracker: new CourierPlusTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the page does and reads its answers', async () => {
    expect([COURIER_PLUS_LOOKUP, courierPlusRequest(NUMBER)])
      .toEqual(['https://client-api.courierplus-ng.com/api/v1/public/track', `{"tracking_no":["${NUMBER}"]}`]);
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited, refused and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('{"message":"Unauthenticated."}', 401)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});

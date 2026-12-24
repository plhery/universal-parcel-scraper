import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, normalizeTransExpressNumber, parseTransExpress, TRANS_EXPRESS_LOOKUP, TRANS_EXPRESS_PAGE, TransExpressTracker } from './adapter.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const NUMBER = 'BA000000';
const parcel = (fields: Record<string, unknown>) => JSON.stringify({ data: { waybillId: NUMBER, ...fields } });

describe('Trans Express replies', () => {
  it('reads a parcel\'s rows newest first, once each, on the Sri Lankan clock', () => {
    const result = parseTransExpress(fixture('returned'), 'ba 000000');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-11T09:20:15', 'Received at HO return item', 'exception'],
      ['2026-03-09T16:41:02', 'Failed to deliver', 'failed_attempt'],
      ['2026-03-09T08:15:00', 'Out for delivery', 'out_for_delivery'],
      ['2026-03-07T21:05:00', 'Received at destination', 'in_transit'],
      ['2026-03-06T14:30:00', 'Collected at sorting center', 'in_transit'],
      ['2026-03-05T10:12:40', 'Processing', 'registered'],
    ]);
    expect(result.events!.map(({ return_state: state }) => state)).toEqual(['under_way', undefined, undefined, undefined, undefined, undefined]);
    expect(result.events![1]).toMatchObject({ original_description: 'Failed to deliver: Customer not at home' });
    expect(result.events![4]).toMatchObject({ location: 'Example Sorting Centre' });
    expect(result).toMatchObject({ current_stage: 'exception', last_status_text: 'Received at HO return item', last_update: null,
      last_update_local: '2026-03-11T09:20:15', expected_delivery: null, receiver_name: 'Example Customer',
      receiver_address: '1 Example Road\nPeradeniya, Kandy', sender_name: 'Example Shop', weight_kg: 1.25 });
    for (const value of ['Example Customer', '1 Example Road']) expect(viewerText(result), value).not.toContain(value);
    // The staff, the phone and the order's own number stay out.
    expect(JSON.stringify(result)).not.toMatch(/Clerk|0770000000|ORDER-1|2500/);
  });

  it('reads the state of a parcel without rows, and the other names the page accepts for a row', () => {
    expect(parseTransExpress(parcel({ status: 'Delivered', statusChangeDate: '2026-03-09 16:41:02' }), NUMBER))
      .toMatchObject({ status: 'delivered', events: [{ local_time: '2026-03-09T16:41:02', description: 'Delivered' }] });
    const result = parseTransExpress(parcel({ customer: { name: 'Example Customer', address: '1 Example Road' }, trackingHistory: [
      { toStatusName: 'Out For Delivery', changed_at: '2026-03-09T02:45:00Z' }, { status: 'Delivered', timestamp: '2026-03-09T11:11:02+00:00' }] }), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', delivered_at: '2026-03-09T11:11:02Z', receiver_name: 'Example Customer' });
    expect(result.events!.map(({ time }) => time)).toEqual(['2026-03-09T11:11:02Z', '2026-03-09T02:45:00Z']);
    expect(result).not.toHaveProperty('sender_name');
    expect(result.receiver_address).toBe('1 Example Road');
    // A town the address names already is not said twice.
    const full = parcel({ deliveryAddress: '1 Example Road, Peradeniya', city: 'PERADENIYA', district: 'Kandy', status: 'Delivered', statusChangeDate: '2026-03-09 16:41:02' });
    expect(parseTransExpress(full, NUMBER).receiver_address).toBe('1 Example Road, Peradeniya\nKandy');
  });

  it('reads a parcel without a state as listed without history, and other replies as unreadable', () => {
    expect(() => parseTransExpress(parcel({ status: null, trackingHistory: [] }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', '{"data":null}', JSON.stringify({ data: { waybillId: 'BA000009', status: 'Delivered' } }),
      parcel({ trackingHistory: {} }), parcel({ trackingHistory: [{ newStatus: 'DELIVERED', changedAt: '09/03/2026' }] })]) {
      expect(() => parseTransExpress(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes six to twenty letters and digits, digits among them', () => {
    expect(normalizeTransExpressNumber(' wd 000000 ')).toBe('WD000000');
    expect(normalizeTransExpressNumber('00000000')).toBe('00000000');
    for (const other of ['12345', 'WAYBILL', 'BA/000000', '000000000000000000000', '']) {
      expect(() => normalizeTransExpressNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Trans Express statuses', () => {
  it('stages each state the app names, as words or as the service\'s own names', () => {
    for (const { wording, stage } of statuses.entries) {
      for (const state of [wording, wording.toUpperCase().replace(/[ -]/g, '_')]) {
        const result = parseTransExpress(parcel({ status: state, statusChangeDate: '2026-03-09T16:41:02' }), NUMBER);
        expect(result.current_stage, state).toBe(stage);
      }
      expect(statusMapAnswer({ carrier: 'trans-express-lk', description: wording }).kind, wording).toBe('mapped');
    }
  });
});

describe('Trans Express tracker', () => {
  const json = { 'Content-Type': 'application/json' };
  const service = (...replies: (() => Response)[]) => {
    const fetcher = vi.fn<typeof fetch>();
    for (const reply of replies) fetcher.mockImplementationOnce(async () => reply());
    return fetcher;
  };
  const track = (fetcher: typeof fetch) => new TransExpressTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER);

  it('asks the public lookup as the page does', async () => {
    const fetcher = service(() => new Response(fixture('returned'), { headers: json }));
    await expect(adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }).track({ number: 'ba000000' }))
      .resolves.toMatchObject({ current_stage: 'exception' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect([String(url), init!.method]).toEqual([TRANS_EXPRESS_LOOKUP, 'POST']);
    expect(JSON.parse(String(init!.body))).toEqual({ url: '/v1/orders/public/track/BA000000', basePath: 'CORE' });
    expect(new Headers(init!.headers).get('referer')).toBe(TRANS_EXPRESS_PAGE);
  });

  it('reads the service\'s own refusal as not found, and keeps failures apart from it', async () => {
    await expect(track(service(() => new Response(fixture('not-found'), { status: 400, headers: json })))).rejects.toMatchObject({ kind: 'not_found' });
    for (const [status, body, kind] of [
      [429, '', 'rate_limited'], [401, '{"error":"Unexpected error"}', 'challenge'], [403, '', 'challenge'], [404, '<html></html>', 'transport'],
      [400, '{"data":null,"error":"Unexpected error"}', 'schema'], [400, '<html></html>', 'schema'], [200, '<html></html>', 'schema'],
    ] as const) {
      await expect(track(service(() => new Response(body, { status, headers: json }))), `${status} ${body}`).rejects.toMatchObject({ kind });
    }
  });

  it('asks once more when a request does not reach the service', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockImplementation(async () => new Response(fixture('returned'), { headers: json }));
    await expect(track(fetcher)).resolves.toMatchObject({ current_stage: 'exception' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

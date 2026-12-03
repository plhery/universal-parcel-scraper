import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { normalizeTransExpressNumber, parseTransExpressCod, parseTransExpressDomestic, TRANS_EXPRESS_PAGE, transExpressCodLookup,
  transExpressDomesticLookup, TransExpressTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const NUMBER = '20260301';

describe('Trans Express replies', () => {
  it('reads a cash-on-delivery parcel\'s rows newest first, once each, without people or remarks', () => {
    const result = parseTransExpressCod(fixture('cod-found.json'), NUMBER);
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-09T16:41:02', 'Delivered', 'delivered'],
      ['2026-03-09T08:15:00', 'Out for Delivery', 'out_for_delivery'],
      ['2026-03-07T21:05:00', 'Dispatched to Branch', expect.any(String)],
      ['2026-03-06T14:30:00', 'Picked Up', expect.any(String)],
      // Wording the shared rules do not know stays unstaged.
      ['2026-03-05T10:12:40', 'Processing', undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-03-09T16:41:02', expected_delivery: null });
    expect(JSON.stringify(result)).not.toMatch(/Example|0770000000|ORDER-1/);
  });

  it('reads a domestic parcel\'s rows', () => {
    const result = parseTransExpressDomestic(fixture('domestic-found.json'), '300260301');
    expect(result.events!.map(({ local_time, description }) => [local_time, description])).toEqual([
      ['2026-03-03T07:45:00', 'In Transit'], ['2026-03-02T09:00:00', 'Order Placed'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', last_status_text: 'In Transit' });
    expect(JSON.stringify(result)).not.toMatch(/Example|Bag 12/);
  });

  it('reads a parcel without rows as listed without history, and other replies as unreadable', () => {
    const cod = (rows: unknown[]) => JSON.stringify({ status_code: 200, data: [{ key: 'tracking_history', value: rows }] });
    expect(() => parseTransExpressCod(cod([{ status_name: null, status_created_at: '2026-03-05 10:12:40' }]), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ data: [] }), cod([{ status_name: 'Delivered', status_created_at: '09/03/2026' }])]) {
      expect(() => parseTransExpressCod(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseTransExpressDomestic('{"data":[]}', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('takes 8 or 9 digits', () => {
    expect(normalizeTransExpressNumber(' 2026 0301 ')).toBe(NUMBER);
    for (const other of ['1234567', '1234567890', 'TE123456', '']) {
      expect(() => normalizeTransExpressNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Trans Express tracker', () => {
  const tracker = (fetcher: typeof fetch) => new TransExpressTracker({ fetcher, recorder: NOOP_RECORDER });
  const json = { 'Content-Type': 'application/json' };
  const services = (cod: () => Response, domestic?: () => Response) => vi.fn<typeof fetch>(async (url, init) => {
    expect(new Headers(init?.headers).get('referer')).toBe(TRANS_EXPRESS_PAGE);
    if (String(url) === transExpressCodLookup(NUMBER)) return cod();
    expect(String(url)).toBe(transExpressDomesticLookup(NUMBER));
    if (!domestic) throw new Error('the domestic service was asked');
    return domestic();
  });

  it('asks the cash-on-delivery service, then the domestic one, and reads a waybill neither holds as not found', async () => {
    await expect(tracker(services(() => new Response(fixture('cod-found.json'), { headers: json }))).fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    const codMissing = () => new Response(fixture('cod-not-found.json'), { status: 422, headers: json });
    await expect(tracker(services(codMissing, () => new Response(fixture('domestic-found.json'), { status: 201, headers: json }))).fetch(NUMBER))
      .resolves.toMatchObject({ status: 'in_transit' });
    await expect(tracker(services(codMissing, () => new Response(fixture('domestic-not-found.json'), { headers: json }))).fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'not_found' });
  });

  it('keeps failures apart from a missing waybill', async () => {
    const codMissing = () => new Response(fixture('cod-not-found.json'), { status: 422, headers: json });
    for (const [fetcher, kind] of [
      [services(() => new Response('', { status: 429 })), 'rate_limited'],
      [services(() => new Response('', { status: 403 })), 'challenge'],
      [services(() => new Response('<html></html>', { status: 404 })), 'transport'],
      [services(() => new Response('{"error":{"waybill_id":["The waybill id field is required."]}}', { status: 422, headers: json })), 'schema'],
      [services(codMissing, () => new Response('{"data":null}', { headers: json })), 'schema'],
    ] as const) {
      await expect(tracker(fetcher).fetch(NUMBER)).rejects.toMatchObject({ kind });
    }
    await expect(tracker(services(codMissing, () => new Response('{"message":"Server Error"}', { status: 500, headers: json }))).fetch(NUMBER))
      .rejects.toMatchObject({ name: 'UpstreamHttpError', status: 500 });
  });
});

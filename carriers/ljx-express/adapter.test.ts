import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LJX_LOOKUP, LJX_PAGE, LjxTracker, normalizeLjxNumber, parseLjxReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
// The synthetic parcel of found.json, and the invented number the service answered not-found.json for.
const NUMBER = 'LJX1000000001';
const UNKNOWN = 'LJX1234567890';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const entry = (fields: Record<string, unknown>) => ({ startCountryName: '', countryName: '', waybillNo: NUMBER, trackingStatus: 10, tracking: '', ...fields });
const answer = (...data: unknown[]) => JSON.stringify({ code: 200, data, message: 'success' });
const rows = [{ code: 200, occurTime: '2026-03-04 22:10', message: 'Departed from origin airport' },
  { code: 200, occurTime: '2026-03-05T08:00:00Z', message: 'Out for delivery' }];

describe('LJX Express replies', () => {
  it('reads the entry’s rows newest first on the clocks they state, delivered when the page files it so', () => {
    const result = parseLjxReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ time, local_time, description }) => [time ?? local_time, description])).toEqual([
      ['2026-03-11T14:20:00', 'Delivered, front door'],
      ['2026-03-10T08:05:00-07:00', 'Out for delivery'],
      ['2026-03-04T22:10:00', 'Departed from origin airport'],
      ['2026-03-02T09:30:00', 'Shipment information received'],
    ]);
    expect(result.events![1]).not.toHaveProperty('local_time');
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered, front door', last_update: null, last_update_local: '2026-03-11T14:20:00', destination_country_name: '美国' });
  });

  it('stages an in-transit entry by its rows, and a settled status over them', () => {
    expect(parseLjxReply(answer(entry({ tracking: rows })), NUMBER)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery',
      last_status_text: 'Out for delivery', last_update: '2026-03-05T08:00:00Z' });
    expect(parseLjxReply(answer(entry({ tracking: rows, trackingStatus: 60 })), NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup',
      current_stage_source: 'carrier_map' });
    expect(parseLjxReply(answer(entry({ tracking: [{ occurTime: '2026-03-04 22:10', message: 'Lorem ipsum' }], countryName: 'United States' })), NUMBER))
      .toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', destination_country: 'US' });
  });

  it('reads an unknown number’s entry as not found, failures and other numbers as inconclusive', () => {
    expect(() => parseLjxReply(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [missing, JSON.stringify({ code: 1001, data: null, message: '参数错误' }), answer()]) {
      expect(() => parseLjxReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads a held entry without rows as without history, and other replies as schema errors', () => {
    for (const body of [answer(entry({ trackingStatus: 20, countryName: '美国' })), answer(entry({ tracking: [] })),
      answer(entry({ tracking: [{ occurTime: '', message: 'Order created' }] }))]) {
      expect(() => parseLjxReply(body, NUMBER), body).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    for (const body of ['<html></html>', '{}', answer('x'), answer({ trackingStatus: 20 }), answer(entry({ trackingStatus: '20' })),
      answer(entry({ tracking: {} })), answer(entry({ tracking: [{ occurTime: 'soon', message: 'Delivered' }] }))]) {
      expect(() => parseLjxReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeLjxNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['LJ12', 'LJXEXPRESS', 'LJX_1000001', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeLjxNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['LJX Express', '零界限国际物流', 'Lingjiexian']) expect(carrierIdFromName(name), name).toBe('ljx-express');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('ljx-express');
  });
});

describe('LJX Express tracker', () => {
  const tracker = (number: string, reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, init?.body, headers.get('content-type'), headers.get('referer')])
        .toEqual([LJX_LOOKUP, 'POST', JSON.stringify({ waybillNos: [number] }), 'application/json', LJX_PAGE]);
      return reply();
    });
    return { fetcher, tracker: new LjxTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the page does and reads its answers', async () => {
    expect(LJX_LOOKUP).toBe('https://api.ljxex.com/logistics/customer/open/track');
    await expect(tracker(NUMBER, json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(UNKNOWN, json(missing)).tracker.fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(UNKNOWN, json(missing));
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(NUMBER, json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(NUMBER, json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(NUMBER, json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, HOTCHEER_LOOKUP, HOTCHEER_ORIGIN, HotcheerTracker, normalizeHotcheerNumber, parseHotcheerReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'HC1234567890';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (data: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ code: 200, message: '', data: [{ searchNo: NUMBER, orderNo: 'HQ1', trackingNumber: '', data, ...extra }] });

describe('Hotcheer International Freight replies', () => {
  it('reads the onward parcel’s rows newest first, without postcodes', () => {
    const result = parseHotcheerReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description, location }) => [local_time, description, location])).toEqual([
      ['2026-03-12T15:20:00', 'Delivered', 'LOS ANGELES, CA'],
      ['2026-03-12T09:05:00', 'Out for delivery', 'LOS ANGELES, CA'],
      ['2026-03-09T18:40:00', '已从深圳发出', '深圳'],
      ['2026-03-07T11:00:00', '已入库', undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-03-12T15:20:00', expected_delivery: null, delivery_tracking_number: '1Z0000000000000001' });
  });

  it('reads the country, postcode and onward number the page labels, the postcode for the owner alone', () => {
    const row = [{ localDate: '2026-03-12 09:05', info: 'Out for delivery', location: '' }];
    const result = parseHotcheerReply(answer(row, { trackingNumber: '1Z0000000000000001', country: '美国', recipientZipCode: '99950' }), NUMBER);
    expect(result).toMatchObject({ destination_country: 'US', receiver_address: '99950', delivery_tracking_number: '1Z0000000000000001' });
    expect(viewerText(result)).not.toContain('99950');
    const without = parseHotcheerReply(answer(row, { trackingNumber: NUMBER, country: '', recipientZipCode: '-' }), NUMBER);
    for (const field of ['destination_country', 'receiver_address', 'delivery_tracking_number']) expect(without, field).not.toHaveProperty(field);
  });

  it('reads the entry’s own rows when it has them', () => {
    const result = parseHotcheerReply(answer([{ localDate: '2026-03-12 09:05', info: 'Out for delivery', location: '' }]), NUMBER);
    expect(result).toMatchObject({ status: 'out_for_delivery', events: [{ local_time: '2026-03-12T09:05:00', description: 'Out for delivery' }] });
  });

  it('reads an entry with the number alone as not found, failures and other numbers as inconclusive', () => {
    expect(() => parseHotcheerReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [JSON.stringify({ code: 500, message: 'error', data: null }), JSON.stringify({ code: 200, data: [] }),
      JSON.stringify({ code: 200, data: [{ searchNo: 'HC1234567891', orderNo: 'HQ1', data: [] }] })]) {
      expect(() => parseHotcheerReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads an order without rows as without history, and other replies as schema errors', () => {
    for (const body of [answer([]), answer([{ localDate: '2026-03-12 09:05:00', info: '' }])]) {
      expect(() => parseHotcheerReply(body, NUMBER), body).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    for (const body of ['<html></html>', '{}', JSON.stringify({ code: 200, data: {} }), JSON.stringify({ code: 200, data: ['x'] }),
      answer(['x']), answer([{ info: 'Delivered', localDate: 'soon' }]), answer([{ info: 'Delivered', localDate: '2026-02-30 10:00' }])]) {
      expect(() => parseHotcheerReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeHotcheerNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['HC12', 'HOTCHEER', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeHotcheerNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Hotcheer International Freight', '昊琪运通', '深圳市昊琪运通国际货运代理有限公司']) expect(carrierIdFromName(name), name).toBe('hotcheer');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('hotcheer');
  });
});

describe('Hotcheer International Freight tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), init?.method, JSON.parse(String(init?.body)), new Headers(init?.headers).get('origin')])
        .toEqual([HOTCHEER_LOOKUP, 'POST', { trackNumbers: NUMBER }, HOTCHEER_ORIGIN]);
      return reply();
    });
    return { fetcher, tracker: new HotcheerTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the page does and reads its answers', async () => {
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ last_status_text: 'Delivered' });
    await expect(tracker(json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});

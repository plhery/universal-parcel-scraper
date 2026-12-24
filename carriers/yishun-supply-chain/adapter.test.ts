import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeYishunNumber, parseYishunReply, YISHUN_LOOKUP, YISHUN_PAGE, YishunTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'ES1000000001';
const UNKNOWN = 'ES1234567890';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (result: Record<string, unknown>) => JSON.stringify({ results: [{ billid: NUMBER, ...result }] });

describe('Yishun Supply Chain replies', () => {
  it('reads the waybill’s rows and its linked waybill’s, newest first on their wall clocks', () => {
    const result = parseYishunReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location ?? null, stage ?? null])).toEqual([
      ['2026-03-07T16:45:00', 'Delivered', 'Lahore', 'delivered'],
      ['2026-03-07T08:05:00', 'Out for delivery', 'Lahore', 'out_for_delivery'],
      ['2026-03-04T09:20:00', 'Departed from facility', 'Shenzhen', 'in_transit'],
      ['2026-03-02T18:30:00', 'Shipment picked up', 'Shenzhen', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-03-07T16:45:00', delivery_tracking_number: 'PK0000000001', expected_delivery: null, destination_country: 'PK' });
  });

  it('takes a destination only when it is a country', () => {
    const to = (destination: unknown) => parseYishunReply(answer({ destination, items: [{ date: '2026-03-02 18:30', detail: 'Shipment picked up' }] }), NUMBER);
    expect(to('巴基斯坦').destination_country).toBe('PK');
    for (const value of ['Lahore', '', null, {}]) expect(to(value)).not.toHaveProperty('destination_country');
  });

  it('reads the firm’s unknown answer as not found, and its other failures as inconclusive', () => {
    expect(() => parseYishunReply(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [answer({ error: true, description: '系统繁忙' }), JSON.stringify({ error: '查询失败' }), missing]) {
      expect(() => parseYishunReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads a waybill without rows as without history, and other replies as schema errors', () => {
    expect(() => parseYishunReply(answer({ items: [] }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', answer({ items: {} }), answer({ items: ['x'] }), answer({ items: [{ date: 'soon', detail: 'Delivered' }] }),
      answer({ items: [{ date: '2026-02-30 10:00', detail: 'Delivered' }] })]) {
      expect(() => parseYishunReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeYishunNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['ES12', 'YISHUNEXP', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeYishunNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Yishun Supply Chain', 'ESL', '奕顺供应链', '深圳奕顺供应链有限公司', 'Shenzhen Yishun Supply Chain']) {
      expect(carrierIdFromName(name), name).toBe('yishun-supply-chain');
    }
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('yishun-supply-chain');
  });
});

describe('Yishun Supply Chain tracker', () => {
  const tracker = (reply: () => Response, number = NUMBER) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), init?.method, String(init?.body), new Headers(init?.headers).get('referer')])
        .toEqual([YISHUN_LOOKUP, 'POST', JSON.stringify({ bills: number }), YISHUN_PAGE]);
      return reply();
    });
    return { fetcher, tracker: new YishunTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the page does and reads its answers', async () => {
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing), UNKNOWN).tracker.fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing), UNKNOWN);
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});

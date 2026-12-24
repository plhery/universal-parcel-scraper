import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ANYU_YUNTONG_LOOKUP, AnyuYuntongTracker, anyuYuntongQuery, normalizeAnyuYuntongNumber, parseAnyuYuntongReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'AY1234567890';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (events: unknown) => JSON.stringify({ Code: 1, Msg: '', Data: [{ number: NUMBER, oriNumber: '', events }] });

describe('Anyu Yuntong International Logistics replies', () => {
  it('reads the waybill’s rows newest first, in both wordings', () => {
    const result = parseAnyuYuntongReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description }) => [local_time, description])).toEqual([
      ['2026-03-12T15:20:00', 'Delivered / 已签收'],
      ['2026-03-11T08:05:00', 'Out for delivery / 派送中'],
      ['2026-03-07T11:00:00', '已入库'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered / 已签收', last_update: null,
      last_update_local: '2026-03-12T15:20:00', expected_delivery: null });
    expect(result).toMatchObject({ destination_country: 'AE', delivery_tracking_number: '1Z0000000000000003' });
    expect(JSON.stringify(result)).not.toContain('DUBAI');
  });

  it('gives an onward number only when it is another than the waybill, and a country only when it is one', () => {
    const read = (fields: Record<string, unknown>, asked = NUMBER) => {
      const reply = JSON.parse(found) as { Data: Record<string, unknown>[] };
      Object.assign(reply.Data[0]!, fields);
      return parseAnyuYuntongReply(JSON.stringify(reply), asked);
    };
    for (const oriNumber of ['', NUMBER, null, '转单中', 7]) expect(read({ oriNumber }), String(oriNumber)).not.toHaveProperty('delivery_tracking_number');
    expect(read({}, '1Z0000000000000003')).not.toHaveProperty('delivery_tracking_number');
    expect(read({ destCountry: '沙特阿拉伯' }).destination_country).toBe('SA');
    for (const destCountry of ['', '中东', null]) expect(read({ destCountry }), String(destCountry)).not.toHaveProperty('destination_country');
  });

  it('finds the waybill by its transfer number too', () => {
    expect(parseAnyuYuntongReply(found, '1Z0000000000000003').events).toHaveLength(3);
  });

  it('reads the lookup’s not-held answer as not found, other answers and other numbers as inconclusive', () => {
    expect(() => parseAnyuYuntongReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [JSON.stringify({ Code: 0, Msg: 'token error', Data: '' }), JSON.stringify({ Code: 2, Msg: '', Data: '' }),
      JSON.stringify({ Code: 1, Msg: '', Data: [] }), JSON.stringify({ Code: 1, Data: [{ number: 'AY1234567891', events: [] }] })]) {
      expect(() => parseAnyuYuntongReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads a waybill without rows as without history, and other replies as schema errors', () => {
    for (const body of [answer([]), answer(null), answer([{ time: '2026-03-12 09:05:00', content: '', en_content: '' }])]) {
      expect(() => parseAnyuYuntongReply(body, NUMBER), body).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    for (const body of ['<html></html>', '{}', JSON.stringify({ Code: 1, Data: '' }), JSON.stringify({ Code: 1, Data: ['x'] }),
      answer('x'), answer(['x']), answer([{ content: '已签收', time: 'soon' }]), answer([{ content: '已签收', time: '2026-02-30 10:00' }])]) {
      expect(() => parseAnyuYuntongReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeAnyuYuntongNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['AY12', 'ANYUYUNTONG', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeAnyuYuntongNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Anyu Yuntong International Logistics', '安宇运通', '深圳市安宇运通国际物流有限公司']) {
      expect(carrierIdFromName(name), name).toBe('anyu-yuntong');
    }
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('anyu-yuntong');
  });
});

describe('Anyu Yuntong International Logistics tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), init?.method]).toEqual([anyuYuntongQuery(NUMBER), 'GET']);
      expect(String(url).startsWith(`${ANYU_YUNTONG_LOOKUP}?tracking_number=${NUMBER}&token=`)).toBe(true);
      return reply();
    });
    return { fetcher, tracker: new AnyuYuntongTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the lookup as the page does and reads its answers', async () => {
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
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

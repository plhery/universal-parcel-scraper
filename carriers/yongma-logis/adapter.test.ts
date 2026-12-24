import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, normalizeYongmaNumber, parseYongmaReply, yongmaCodeStage, YONGMA_LOOKUP, yongmaPage, yongmaRequest, yongmaStepStage,
  YongmaTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = '123456789012';
const text = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/text;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = ({ rows = [] as unknown[], orders = [] as unknown[], goods = [] as unknown[], misses = [] as unknown[] }) =>
  JSON.stringify({ resultList3: goods, resultList4: misses, resultList1: rows, resultList2: orders, paramMap: { owr_ord_no: NUMBER } });
const row = (YMD: unknown, SEND_STATUS: unknown, CENTER_NAME: unknown = '김포HUB') => ({ YMD, CENTER_NAME, SEND_STATUS, PHONE: '0212345678' });

describe('Yongma Logis replies', () => {
  it('reads the rows and failed deliveries newest first on their wall clocks, staged by the order’s status code', () => {
    const result = parseYongmaReply(found, NUMBER);
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location ?? null, stage ?? null])).toEqual([
      ['2026-03-12T00:00:00', '배송완료', '송파DC', 'delivered'],
      ['2026-03-11T14:20:00', '1차 미배송: 수취인 부재', null, 'failed_attempt'],
      ['2026-03-11T00:00:00', '배송 DC', '송파DC', 'in_transit'],
      ['2026-03-10T00:00:00', 'HUB', '김포HUB', 'in_transit'],
      ['2026-03-09T00:00:00', '인수', '김포HUB', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '배송완료', last_update: null, last_update_local: '2026-03-12T00:00:00', expected_delivery: null });
    expect(result).toMatchObject({ sender_name: '예시제약', receiver_name: '예시약국', receiver_address: '서울특별시 송파구 예시로 2',
      courier_name: '김용마', courier_phone: '01033334444' });
    expect(viewerText(result)).not.toMatch(/김용마|3333|예시약국|송파구/);
    // The sender's address, the vehicle, the goods, the quantities and the centres' phones stay out.
    expect(JSON.stringify(result)).not.toMatch(/예시상품|12가|김포시|0212345678|2\/2\/0/);
    // Before the round, the driver may be another leg's.
    const early = parseYongmaReply(answer({ orders: [{ DELI_STS_CD: '200', DRV_NM: '김용마', MPNO: '01033334444', STOP_NM: '예*약국' }] }), NUMBER);
    for (const field of ['courier_name', 'courier_phone', 'receiver_name']) expect(early).not.toHaveProperty(field);
  });

  it('sorts the codes into the window’s steps and reads rows worded as one', () => {
    expect(['100', 200, '350', '401', '500', '560', '600', '700', '701', '650', '', null].map((code) => yongmaCodeStage(code)?.stage)).toEqual([
      'accepted', 'in_transit', 'in_transit', 'in_transit', 'out_for_delivery', 'out_for_delivery', 'delivered', 'returned', 'returned',
      undefined, undefined, undefined]);
    expect(['인수', 'hub', '배송DC', '배송 중', '배송완료', '배송출발'].map(yongmaStepStage))
      .toEqual(['accepted', 'in_transit', 'in_transit', 'out_for_delivery', 'delivered', undefined]);
    // Without a code the window sorts, the rows set the stage; clocks come packed, dotted or with a fraction.
    const rows = [row('20260309', '인수'), row('2026.03.10 08:30', 'Out for delivery', '-'), row(null, '배송완료'), row('2026-03-10 09:00:00.0', '')];
    const unsorted = parseYongmaReply(answer({ rows, orders: [{ DELI_STS_CD: '999', OWR_ORD_NO: NUMBER }] }), NUMBER);
    expect(unsorted.events!.map(({ local_time, description, location }) => [local_time, description, location ?? null])).toEqual([
      ['2026-03-10T08:30:00', 'Out for delivery', null],
      ['2026-03-09T00:00:00', '인수', '김포HUB'],
    ]);
    expect(unsorted).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Out for delivery' });
    expect(parseYongmaReply(answer({ rows, orders: [{ DELI_STS_CD: '700' }] }), NUMBER))
      .toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map' });
  });

  it('keeps the direction the list runs in for rows of one day', () => {
    const newestFirst = [row('2026-03-11', '배송완료'), row('2026-03-10', 'B'), row('2026-03-10', 'A')];
    expect(parseYongmaReply(answer({ rows: newestFirst }), NUMBER).events!.map(({ description }) => description)).toEqual(['배송완료', 'B', 'A']);
    const oldestFirst = [row('2026-03-10', 'A'), row('2026-03-10', 'B'), row('2026-03-11', '배송완료')];
    expect(parseYongmaReply(answer({ rows: oldestFirst }), NUMBER).events!.map(({ description }) => description)).toEqual(['배송완료', 'B', 'A']);
  });

  it('reads four empty lists as not found, other numbers as inconclusive', () => {
    expect(() => parseYongmaReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const other = answer({ rows: [row('2026-03-10', 'HUB')], orders: [{ DELI_STS_CD: '200', OWR_ORD_NO: '123456789013' }] });
    expect(() => parseYongmaReply(other, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseYongmaReply(answer({ rows: [row('2026-03-10', 'HUB')], orders: [{ DELI_STS_CD: '200', OWR_ORD_NO: '1234-5678-9012' }] }), NUMBER))
      .toMatchObject({ current_stage: 'in_transit' });
  });

  it('stands an order without rows on its code, and reads one without either as without history', () => {
    expect(parseYongmaReply(answer({ orders: [{ DELI_STS_CD: '500', OWR_ORD_NO: NUMBER }] }), NUMBER)).toEqual({ status: 'out_for_delivery',
      current_stage: 'out_for_delivery', current_stage_source: 'carrier_map', last_status_text: '배송중', last_update: null, expected_delivery: null,
      summary_only: true, events: [] });
    for (const body of [answer({ goods: [{ ITEM_ITEM_NM: '예시상품' }] }), answer({ orders: [{ OWR_ORD_NO: NUMBER }], rows: [row('', '인수')] })]) {
      expect(() => parseYongmaReply(body, NUMBER), body).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
  });

  it('reads other replies as schema errors', () => {
    const lists = JSON.parse(missing) as Record<string, unknown>;
    for (const body of ['<html></html>', '{}', '[]', JSON.stringify({ ...lists, resultList1: null }), JSON.stringify({ ...lists, resultList4: {} }),
      answer({ rows: ['x'] }), answer({ orders: ['x'] }), answer({ misses: ['x'] }), answer({ rows: [row('soon', '인수')] }),
      answer({ rows: [row('2026-02-30', '인수')] }), answer({ misses: [{ ODR_NO: 1, NDLVY_RESN_NM: '부재', NDLVY_DTM: '11/03/2026' }] })]) {
      expect(() => parseYongmaReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 30 letters, digits and hyphens with a digit', () => {
    expect(normalizeYongmaNumber(' yl-1234 5678 ')).toBe('YL-12345678');
    for (const other of ['12345', 'YONGMA-LOGIS', `${NUMBER},${NUMBER}`, '1'.repeat(31)]) {
      expect(() => normalizeYongmaNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Yongma Logis', '용마로지스', 'YONGMA LOGIS CO., LTD.']) expect(carrierIdFromName(name), name).toBe('yongma-logis');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('yongma-logis');
  });
});

describe('Yongma Logis tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, init?.body, headers.get('referer'), headers.get('content-type')])
        .toEqual([YONGMA_LOOKUP, 'POST', yongmaRequest(NUMBER), yongmaPage(NUMBER), 'application/json']);
      return reply();
    });
    return { fetcher, tracker: new YongmaTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the tracking window does and reads its answers', async () => {
    expect([YONGMA_LOOKUP, yongmaRequest(NUMBER), yongmaPage(NUMBER)]).toEqual([
      'https://ylis.yongmalogis.co.kr/task/cmm/modalDeliveryCargoTrace/selectDeliveryCargoTrace.do',
      `{"ord_dt":"","owr_cd":"","ord_no":"","owr_ord_no":"${NUMBER}","call_type":""}`,
      `https://ylis.yongmalogis.co.kr/cmm/modalDeliveryCargoTrace.do?ordno=${NUMBER}`,
    ]);
    await expect(tracker(text(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(text(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(text(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(text('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(text('', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(text('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});

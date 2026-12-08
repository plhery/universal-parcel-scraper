import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, GK_GLOBAL_LOOKUP, GK_GLOBAL_PAGE, gkGlobalLevel, gkGlobalRequest, GkGlobalTracker, normalizeGkGlobalNumber,
  parseGkGlobalReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const delivered = fixture('delivered.json');
const NUMBER = '123456789012';
const html = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (fields: Record<string, unknown>) => `\n\n\r\n${JSON.stringify({ page: 1, total: 1, ...fields })}`;
const row = (time: unknown, kind: unknown, kind2: unknown, where: unknown = '김포센터') => ({ kind, time, where, kind2 });

describe('GK Global replies', () => {
  it('reads the rows newest first on their wall clocks, staged by the step the page lights', () => {
    const result = parseGkGlobalReply(found, NUMBER);
    expect(result.events!.map(({ local_time, description, location }) => [local_time, description, location ?? null])).toEqual([
      ['2026-03-10T13:05:00', '배송 - 배송완료', null],
      ['2026-03-10T08:30:00', '상차 - 기사배차', '김포센터'],
      ['2026-03-09T10:12:00', '접수 - 주문접수', '김포센터'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '배송 - 배송완료', last_update: null, last_update_local: '2026-03-10T13:05:00', expected_delivery: null });
  });

  it('reads a live waybill: its steps and statuses by the map, and a place column that repeats them as no place', () => {
    const result = parseGkGlobalReply(delivered, '24112000002');
    expect(result.events!.map(({ local_time, description, location, stage, stage_source }) =>
      [local_time, description, location ?? null, stage, stage_source])).toEqual([
      ['2024-11-22T11:16:00', '배송완료 - 배송/설치 완료', null, 'delivered', 'carrier_map'],
      ['2024-11-22T06:28:00', '직원 배송중', null, 'out_for_delivery', 'carrier_map'],
      ['2024-11-20T14:17:00', '배송 상차중', 'GK', 'accepted', 'carrier_map'],
      ['2024-11-20T07:36:00', '주문접수 - 배송 준비중', 'GK', 'registered', 'carrier_map'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_update_local: '2024-11-22T11:16:00' });
    expect(() => parseGkGlobalReply(delivered, '24112000003')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('lights a step for the levels the page compares, and reads the rows without one', () => {
    expect([0, 1, 2, 3, 4, 5, '3', '03', ' 2', null].map((level) => gkGlobalLevel(level)?.stage)).toEqual([undefined, 'registered', 'accepted',
      'out_for_delivery', 'delivered', undefined, 'out_for_delivery', undefined, undefined, undefined]);
    expect(gkGlobalLevel(2)?.sentence).toBe('기사가 배차되어 상차중입니다.');
    // Rows from an object keyed by position, packed and dotted clocks, a date alone, a row without a clock and one
    // with a single column.
    const rows = { '': '', 0: row('20260309101200', '접수', '주문접수'), 1: row('2026.03.10', '상차', ''), 2: row('', '배송', '배송중'),
      3: row('2026/03/10 18:40', '', 'Out for delivery', '') };
    const unlit = parseGkGlobalReply(answer({ records: '4', invoiceNo: NUMBER, rows }), NUMBER);
    expect(unlit.events!.map(({ local_time, description }) => [local_time, description])).toEqual([
      ['2026-03-10T18:40:00', 'Out for delivery'],
      ['2026-03-10T00:00:00', '상차'],
      ['2026-03-09T10:12:00', '접수 - 주문접수'],
    ]);
    expect(unlit).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Out for delivery' });
    expect(parseGkGlobalReply(answer({ records: 1, level: 3, rows: [row('2026-03-10 08:30', '상차', '기사배차')] }), NUMBER))
      .toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map' });
  });

  it('keeps the direction the list runs in for rows of one clock', () => {
    const rows = [row('2026-03-10 13:05', '배송', '배송완료'), row('2026-03-10 08:30', '상차', 'B'), row('2026-03-10 08:30', '상차', 'A')];
    expect(parseGkGlobalReply(answer({ records: 3, rows }), NUMBER).events!.map(({ description }) => description))
      .toEqual(['배송 - 배송완료', '상차 - B', '상차 - A']);
  });

  it('reads no records as not found, an empty answer and other numbers as inconclusive', () => {
    expect(() => parseGkGlobalReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseGkGlobalReply(answer({ records: '0', rows: [] }), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of ['', '\n\r\n', answer({ records: 1, invoiceNo: '123456789013', rows: [row('2026-03-10 08:30', '상차', '기사배차')] })]) {
      expect(() => parseGkGlobalReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(parseGkGlobalReply(answer({ records: 1, invoiceNo: '1234-5678-9012', rows: [row('2026-03-10 08:30', '상차', '기사배차')] }), NUMBER))
      .toMatchObject({ last_status_text: '상차 - 기사배차' });
  });

  it('reads records without dated rows as without history, and other replies as schema errors', () => {
    expect(() => parseGkGlobalReply(answer({ records: 1, level: 1, rows: [row('', '접수', '')] }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', 'Warning: mysql_connect()', '{}', '[]', answer({ records: 'x' }), answer({ records: -1 }), answer({ records: 1 }),
      answer({ records: 2, rows: [row('2026-03-10 08:30', '상차', '')] }), answer({ records: 1, rows: ['x'] }), answer({ records: 301, rows: [] }),
      answer({ records: 1, rows: [row('soon', '상차', '')] }), answer({ records: 1, rows: [row('2026-02-30 08:30', '상차', '')] }),
      answer({ records: 1, rows: [row('2026-03-10 24:30', '상차', '')] })]) {
      expect(() => parseGkGlobalReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 20 digits, leaving out spaces and hyphens', () => {
    expect(normalizeGkGlobalNumber(' 1234-5678 9012 ')).toBe(NUMBER);
    for (const other of ['12345', 'GK1234567890', `${NUMBER},${NUMBER}`, '1'.repeat(21)]) {
      expect(() => normalizeGkGlobalNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s name and claims no shape', () => {
    expect(carrierIdFromName('GK Global')).toBe('gk-global-kr');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('gk-global-kr');
  });
});

describe('GK Global tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, init?.body, headers.get('referer'), headers.get('content-type')])
        .toEqual([GK_GLOBAL_LOOKUP, 'POST', `num=${NUMBER}`, GK_GLOBAL_PAGE, 'application/x-www-form-urlencoded; charset=UTF-8']);
      return reply();
    });
    return { fetcher, tracker: new GkGlobalTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the page does and reads its answers', async () => {
    expect([GK_GLOBAL_LOOKUP, gkGlobalRequest(NUMBER)]).toEqual(['https://gkglobal.co.kr/invoice/tracking.php', `num=${NUMBER}`]);
    await expect(tracker(html(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(html(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(html(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(html('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(html('', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(html('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});

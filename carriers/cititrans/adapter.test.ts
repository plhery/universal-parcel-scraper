import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, CITITRANS_LOOKUP, CITITRANS_PAGE, cititransRequest, CititransTracker, normalizeCititransNumber, parseCititransReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'CT1000000001';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (...data: unknown[]) => JSON.stringify({ code: 200, message: '操作成功', data });
const row = (tracking_date: unknown, tracking_detail_en: string, tracking_gmt = '') => ({ tracking_date, tracking_gmt, tracking_detail_en, tracking_detail_cn: '' });

describe('Cititrans replies', () => {
  it('reads the parcel’s rows newest first as instants in their zones', () => {
    const result = parseCititransReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ time, description }) => [time, description])).toEqual([
      ['2026-03-11T14:20:00+03:00', 'Delivered'],
      ['2026-03-10T08:05:00+03:00', 'Out for delivery'],
      ['2026-03-08T16:30:00+03:00', '货物完成清关'],
      ['2026-03-04T22:10:00+08:00', 'Departed from the origin warehouse'],
      ['2026-03-02T09:30:00+08:00', 'Shipment information received'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update: '2026-03-11T14:20:00+03:00', expected_delivery: null });
  });

  it('reads the zone’s other spellings, and keeps a row without one on its wall clock', () => {
    const result = parseCititransReply(answer({ waybillNo: NUMBER, track: [row('2026-03-10 08:05', 'Out for delivery', 'GMT+3'),
      row('2026-03-09 07:00:00', 'Arrived at the destination hub'), row('2026-03-08 07:00:00', 'Departed', 'Asia/Shanghai'),
      row('2026-03-07T06:00:00Z', 'Shipment information received')] }), NUMBER);
    expect(result.events!.map(({ time, local_time }) => [time ?? null, local_time ?? null])).toEqual([
      ['2026-03-10T08:05:00+03:00', null], [null, '2026-03-09T07:00:00'], [null, '2026-03-08T07:00:00'], ['2026-03-07T06:00:00Z', null]]);
    expect(result).toMatchObject({ status: 'out_for_delivery', last_update: '2026-03-10T08:05:00+03:00' });
    expect(parseCititransReply(answer({ track: [row('2026-03-09 07:00:00', 'In transit', '+0800')] }), NUMBER).events![0]!.time)
      .toBe('2026-03-09T07:00:00+08:00');
  });

  it('reads an empty list as not found, failures and other numbers as inconclusive', () => {
    expect(() => parseCititransReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [JSON.stringify({ code: 500, message: '系统异常', data: null }), JSON.stringify({ code: 200, message: '操作成功', data: null }),
      answer({ waybillNo: 'CT1000000002', customerNo: 'SHOP-1', track: [row('2026-03-02 01:30:00', 'Delivered')] })]) {
      expect(() => parseCititransReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(parseCititransReply(answer({ waybillNo: 'CT1000000002', track: [] }, { waybillNo: 'CT1000000003', customerNo: NUMBER,
      track: [row('2026-03-02 01:30:00', 'Delivered', '+08:00')] }), NUMBER)).toMatchObject({ status: 'delivered' });
  });

  it('reads a parcel without rows as without history, and other replies as schema errors', () => {
    expect(() => parseCititransReply(answer({ waybillNo: NUMBER, track: [] }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ code: 200, data: {} }), answer('x'), answer({ track: {} }), answer({ track: ['x'] }),
      answer({ track: [row('soon', 'Delivered')] }), answer({ track: [row('2026-02-30 10:00', 'Delivered')] })]) {
      expect(() => parseCititransReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeCititransNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['CT12', 'CITITRANS', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeCititransNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Cititrans', 'CITITRANS', '亦邦物流']) expect(carrierIdFromName(name), name).toBe('cititrans');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('cititrans');
  });
});

describe('Cititrans tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, init?.body, headers.get('referer'), headers.get('content-type')])
        .toEqual([CITITRANS_LOOKUP, 'POST', cititransRequest(NUMBER), CITITRANS_PAGE, 'application/json']);
      return reply();
    });
    return { fetcher, tracker: new CititransTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the page’s parcel tab does and reads its answers', async () => {
    expect([CITITRANS_LOOKUP, cititransRequest(NUMBER)])
      .toEqual(['https://www.cititrans.com/dcat/trkOrderShow/getOrderTrackingOms', `{"nos":[{"waybillNo":"${NUMBER}"}]}`]);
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

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeRuiqiNumber, parseRuiqiReply, RUIQI_PAGE, ruiqiLookup, RuiqiTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const NUMBER = 'RQGB100000000001';
// The invented number of the live not-found answer.
const UNKNOWN = 'RQUS999999999980';
const missing = fixture('not-found.json');
const echoed = fixture('not-found-echo.json');
const READ_AT = Date.UTC(2026, 2, 12);
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const waybill = (fields: Record<string, unknown>) => ({ ReferenceNo: '', TrackingNo: '', Destination: '', LocalTime: '', LatestStatus: '',
  Recipient: '', Tracks: [], ...fields });
const answer = (number: string, ...waybills: unknown[]) => JSON.stringify({ Success: true, DocumentCode: number, Found: true, Waybills: waybills });
const row = (Date: string, Record: string, Location = '') => ({ Date, Location, Record });

describe('Ruiqi Logistics replies', () => {
  it('reads the waybill’s rows newest first on their wall clocks, with who signed', () => {
    const result = parseRuiqiReply(found, NUMBER.toLowerCase(), READ_AT);
    expect(result.events!.map(({ local_time, description, location }) => [local_time, description, location ?? null])).toEqual([
      ['2026-03-11T14:20:00', 'Delivered, signed by Synthetic Clerk', 'LONDON'],
      ['2026-03-10T07:45:00', 'Out for delivery', null],
      ['2026-03-05T03:10:00', 'Arrived at destination country', 'LONDON HEATHROW'],
      ['2026-03-04T22:10:00', '航班起飞', '深圳'],
      ['2026-03-02T09:30:00', '快件已到达深圳仓库', '深圳'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered, signed by Synthetic Clerk', signed_by: 'Synthetic Clerk', last_update: null,
      last_update_local: '2026-03-11T14:20:00' });
    expect(JSON.stringify(result)).not.toMatch(/Synthetic Recipient|LASTMILE/);
  });

  it('holds back rows dated after the lookup on the platform’s clock', () => {
    const rows = [row('2026-03-15 10:00:00', 'Delivered', 'LONDON'), row('2026-03-11 08:00:00', 'Departed from origin airport', 'SHENZHEN')];
    expect(parseRuiqiReply(answer(NUMBER, waybill({ ReferenceNo: NUMBER, Tracks: rows })), NUMBER, READ_AT)).toMatchObject({
      status: 'in_transit', last_status_text: 'Departed from origin airport', written_ahead: ['2026-03-15T10:00:00'] });
    expect(() => parseRuiqiReply(answer(NUMBER, waybill({ ReferenceNo: NUMBER, Tracks: rows.slice(0, 1) })), NUMBER, READ_AT))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'written_ahead', writtenAhead: ['2026-03-15T10:00:00'] }));
  });

  it('reads the relay’s not-found answer and the page’s echo of an unknown number as not found, and nothing else', () => {
    expect(() => parseRuiqiReply(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseRuiqiReply(echoed, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseRuiqiReply(answer(UNKNOWN, waybill({ ReferenceNo: UNKNOWN, LatestStatus: '/' })), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'not_found' }));
    const empty = (fields: Record<string, unknown>) => JSON.stringify({ Success: true, DocumentCode: UNKNOWN, Found: false, Waybills: [], ...fields });
    for (const body of [JSON.stringify({ Success: false, DocumentCode: UNKNOWN, Found: false, Message: '单号不能为空', Waybills: [] }),
      JSON.stringify({ Success: false, DocumentCode: UNKNOWN, Found: false, Message: '未查询到该单号的轨迹信息', Waybills: [] }),
      empty({}), empty({ Message: '查询系统超时' }), empty({ Message: '未查询到该单号的轨迹信息', Waybills: [waybill({ ReferenceNo: UNKNOWN })] }),
      empty({ Found: true, Message: '未查询到该单号的轨迹信息' }), answer(UNKNOWN),
      answer('RQUS999999999981', waybill({ ReferenceNo: 'RQUS999999999981' })),
      answer(UNKNOWN, waybill({ ReferenceNo: UNKNOWN }), waybill({ ReferenceNo: UNKNOWN })),
      answer(UNKNOWN, waybill({ ReferenceNo: 'SHOP-REF-1', TrackingNo: 'RQUS999999999981', Tracks: [row('2026-03-02 09:30:00', 'Shipment information received')] }))]) {
      expect(() => parseRuiqiReply(body, UNKNOWN), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads an order the page holds without rows as without history', () => {
    for (const fields of [{ ReferenceNo: UNKNOWN, TrackingNo: UNKNOWN }, { ReferenceNo: UNKNOWN, Destination: 'US', LocalTime: '/' }]) {
      expect(() => parseRuiqiReply(answer(UNKNOWN, waybill(fields)), UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    }
  });

  it('takes a lone waybill with rows for Ruiqi’s own number once the delivery carrier’s number has its column', () => {
    const lone = waybill({ ReferenceNo: 'SHOP-REF-1', TrackingNo: 'LASTMILE00000001', Tracks: [row('2026-03-02 09:30:00', 'Shipment information received')] });
    expect(parseRuiqiReply(answer(NUMBER, lone), NUMBER, READ_AT)).toMatchObject({ status: 'pending', current_stage: 'registered' });
    expect(parseRuiqiReply(answer('LASTMILE00000001', lone), 'LASTMILE00000001', READ_AT).events).toHaveLength(1);
    expect(() => parseRuiqiReply(answer('SHOP-REF-2', lone), 'SHOP-REF-2', READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads other replies as schema errors', () => {
    for (const body of ['<html></html>', '{}', JSON.stringify({ Success: true, DocumentCode: NUMBER, Found: true, Waybills: {} }), answer(NUMBER, 'x'),
      answer(NUMBER, waybill({ ReferenceNo: NUMBER, Tracks: {} })), answer(NUMBER, waybill({ ReferenceNo: 1 })),
      answer(NUMBER, waybill({ ReferenceNo: NUMBER, Tracks: [row('soon', 'Delivered')] })),
      answer(NUMBER, waybill({ ReferenceNo: NUMBER, Tracks: [row('2026-02-30 10:00:00', 'Delivered')] }))]) {
      expect(() => parseRuiqiReply(body, NUMBER, READ_AT), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 40 letters, digits and dashes', () => {
    expect(normalizeRuiqiNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['RQ123', `${NUMBER},${NUMBER}`, 'RQ--1234567', '1'.repeat(41)]) {
      expect(() => normalizeRuiqiNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and its own numbers’ shape', () => {
    for (const name of ['Ruiqi Logistics', 'Ruiqi', 'Ruiqi Express', '锐骑物流', '深圳市锐骑物流有限公司']) expect(carrierIdFromName(name), name).toBe('ruiqi');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).toContain('ruiqi');
    expect(detectCarrierMatch('LASTMILE00000001').candidates ?? []).not.toContain('ruiqi');
  });
});

describe('Ruiqi Logistics tracker', () => {
  const tracker = (reply: () => Response, number = NUMBER) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), headers.get('referer'), headers.get('origin')]).toEqual([ruiqiLookup(number), RUIQI_PAGE, 'https://www.ruiqiexpress.com']);
      return reply();
    });
    return { fetcher, tracker: new RuiqiTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the relay the tracking bar asks and reads its answers', async () => {
    expect(ruiqiLookup(NUMBER)).toBe(`https://trackapi.ruiqiexpress.com/api/hualei/track?documentCode=${NUMBER}`);
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing), UNKNOWN).tracker.fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing), UNKNOWN);
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    // The relay is read through a dispatcher that trusts its expired certificate.
    expect((fetcher.mock.calls[0]![1] as { dispatcher?: unknown }).dispatcher).toBeDefined();
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});

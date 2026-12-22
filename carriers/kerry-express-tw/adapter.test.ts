import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { KE_LOOKUP, kePage, KerryExpressTwTracker, normalizeKeNumber, parseKeReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.txt');
const missing = fixture('not-found.txt');
const NUMBER = '40500000001';
/** A handler reply with this message. */
const reply = (message: unknown, success = true) => `({success:${success},msg: ${JSON.stringify(JSON.stringify(message))}})`;
const course = (rows: Record<string, unknown>[]) => reply({ statusCode: '200', result: [{ pieces: 1, course: rows }], error: '執行成功' });

describe('KE replies', () => {
  it('reads the rows newest first as Taiwan wall clocks, once each, with the delivered name mapped', () => {
    const result = parseKeReply(found, NUMBER);
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location, stage])).toEqual([
      ['2026-03-09T14:32:00', '配達,已完成簽收', '台北營業所', 'delivered'],
      ['2026-03-09T08:10:00', '配送中', '台北營業所', 'out_for_delivery'],
      ['2026-03-08T21:45:00', '轉運中', '桃園轉運中心', 'in_transit'],
      ['2026-03-08T16:20:00', '已集貨', '新竹營業所', undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '配達,已完成簽收', last_update: null, last_update_local: '2026-03-09T14:32:00', expected_delivery: null });
    // Minguo years, a full-width comma, seconds and a time after its date read the same way.
    const minguo = parseKeReply(course([{ statusIdName: '配達，已完成簽收', processCargoCrtDate: '115/3/9', processCargoCrtTime: '2026-03-09T14:32:05' }]), NUMBER);
    expect(minguo.events).toEqual([{ local_time: '2026-03-09T14:32:05', description: '配達，已完成簽收', provider_code: '配達,已完成簽收',
      stage: 'delivered', stage_source: 'carrier_map' }]);
  });

  it('reads an empty result as not found, and other answers as inconclusive or unreadable', () => {
    expect(() => parseKeReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseKeReply(course([]), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of [reply({ statusCode: '200', result: [] }, false), reply({ statusCode: '500', result: [], error: 'failed' })]) {
      expect(() => parseKeReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    for (const body of ['<html>No Data.</html>', '({success:true,msg: "not json"})', reply({ statusCode: '200', result: {} }),
      reply({ statusCode: '200', result: [{ course: {} }] }), course([{ statusIdName: '配送中', processCargoCrtDate: '2026/02/30', processCargoCrtTime: '08:10' }]),
      course([{ statusIdName: '配送中', processCargoCrtDate: '09/03/2026', processCargoCrtTime: '08:10' }]),
      course([{ statusIdName: '配送中', processCargoCrtDate: '2026/03/09', processCargoCrtTime: '' }])]) {
      expect(() => parseKeReply(body, NUMBER), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 8, 10 or 11 digits', () => {
    expect(normalizeKeNumber(' 405-0000 0001 ')).toBe(NUMBER);
    for (const number of ['12345678', '1234567890']) expect(normalizeKeNumber(number)).toBe(number);
    for (const other of ['1234567', '123456789', '123456789012', 'A2345678', `${NUMBER}&Action=1`]) {
      expect(() => normalizeKeNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('KE tracker', () => {
  it('posts the number as the list page does, without a picture code', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, headers.get('referer'), headers.get('cookie')]).toEqual([KE_LOOKUP, 'POST', kePage(NUMBER), null]);
      expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({ queryId: `"${NUMBER}"`, Action: 'getKtjData' });
      return new Response(found, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    });
    const tracker = (fetch: typeof fetcher) => new KerryExpressTwTracker({ fetcher: fetch, recorder: NOOP_RECORDER });
    await expect(tracker(fetcher).fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    for (const [status, kind] of [[429, 'rate_limited'], [403, 'challenge'], [404, 'transport']] as const) {
      await expect(tracker(vi.fn<typeof fetch>(async () => new Response('', { status }))).fetch(NUMBER)).rejects.toMatchObject({ kind });
    }
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeShuncangNumber, parseShuncangReply, shuncangSecretKey, ShuncangTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// A made-up number; the tracker's answer for it, and a synthetic found reply in the shape the page reads.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = fixture('not-found.json');
const FOUND = fixture('found.json');
const withRecord = (change: (record: Record<string, unknown>) => Record<string, unknown>) => {
  const reply = JSON.parse(FOUND) as { data: Array<Record<string, unknown>> };
  return JSON.stringify({ ...reply, data: reply.data.map(change) });
};
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Shuncang Express', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Shuncang Express', '顺仓', '顺仓科技']) expect(carrierIdFromName(name), name).toBe('shuncang-express');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('shuncang-express');
  });

  it('sends the number and the page’s key as the page does, and reads a record with code 0 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    const url = new URL(String(fetcher.mock.calls[0]![0]));
    expect(`${url.origin}${url.pathname}`).toBe('http://120.79.98.64:8888/prod-api/order/track/html/getTrackByTrackNoNumberList');
    expect(Object.fromEntries(url.searchParams)).toEqual({ waybillStr: UNKNOWN, secretkey: 'tEr2jfkss9hwtQhmkUu/nQ==' }); // gitleaks:allow
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual' });
    expect(shuncangSecretKey()).toBe('tEr2jfkss9hwtQhmkUu/nQ=='); // gitleaks:allow
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first at the instants their UTC+8 clock gives, with its offset', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(FOUND));
    const result = await adapter(environment(fetcher)).track({ number: UNKNOWN });
    expect(result.events!.map((event) => [event.time, event.description, event.location])).toEqual([
      ['2026-11-22T16:20:00+08:00', 'Arrived at the destination sorting centre', 'London'],
      ['2026-11-19T23:05:00+08:00', '航班已起飞', '深圳'],
      ['2026-11-18T10:30:00+08:00', '快件已到达顺仓深圳仓', '深圳'],
    ]);
    expect(result.events!.every((event) => event.local_time === undefined)).toBe(true);
    expect(result).toMatchObject({ status: 'in_transit', last_update: '2026-11-22T16:20:00+08:00', destination_country: 'GB',
      delivery_tracking_number: 'TRANSFER0000001' });
    expect(result).not.toHaveProperty('delivery_carrier');
    // A transfer number that repeats the waybill, or none, is no second number.
    for (const trackNumber of [UNKNOWN, null]) {
      expect(parseShuncangReply(withRecord((record) => ({ ...record, trackNumber })), UNKNOWN)).not.toHaveProperty('delivery_tracking_number');
    }
  });

  it('reads delivery by its wording, and a record without rows as no history', () => {
    const delivered = parseShuncangReply(withRecord((record) => ({ ...record,
      trackInfoList: [{ info: 'Delivered', location: 'London', trackDateUtc8: '2026-11-24 18:00:00' }] })), UNKNOWN);
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(() => parseShuncangReply(withRecord((record) => ({ ...record, trackInfoList: null })), UNKNOWN))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('never reads a reply for another number, a refusal, a malformed or challenged reply as not found', () => {
    const read = (body: string) => () => parseShuncangReply(body, UNKNOWN);
    expect(read(NOT_FOUND.replace(UNKNOWN, 'TEST0000000002'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"msg":"非法请求","code":500}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"msg":"操作成功","code":200,"data":null}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(withRecord((record) => ({ ...record, code: 500 })))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(withRecord((record) => ({ ...record, trackInfoList: [{ info: '运输中', trackDateUtc8: 'yesterday' }] }))))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html><h1>502 Bad Gateway</h1></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable, and sends nothing for a bad number', async () => {
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('Bad Gateway', { status: 502 }));
    await expect(new ShuncangTracker({ fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['T1', 'TEST,0001', 'ABCDEFG', '1'.repeat(41)]) {
      await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(unused).not.toHaveBeenCalled();
    expect(normalizeShuncangNumber('sc-2026 0001')).toBe('SC-20260001');
  });
});

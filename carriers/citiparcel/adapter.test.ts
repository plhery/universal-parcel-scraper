import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, CITIPARCEL_LOOKUP, CitiparcelTracker, normalizeCitiparcelNumber, parseCitiparcelReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// Made-up numbers: the synthetic shipment's, and one the tracker answers as unknown.
const NUMBER = 'CYD2612000017';
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = fixture('not-found.json');
const FOUND = fixture('found.json');
const withRecord = (change: (record: Record<string, unknown>) => Record<string, unknown>) => {
  const reply = JSON.parse(FOUND) as { data: Array<Record<string, unknown>> };
  return JSON.stringify({ ...reply, data: reply.data.map(change) });
};
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Citiparcel', () => {
  it('takes both brands’ names and claims no shape', () => {
    for (const name of ['Citiparcel', '诚邮达', 'i-eparcel', '爱派仓配']) expect(carrierIdFromName(name), name).toBe('citiparcel');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('citiparcel');
  });

  it('sends the number under the box’s client code, and reads a record with code 0 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    const url = new URL(String(fetcher.mock.calls[0]![0]));
    expect(`${url.origin}${url.pathname}`).toBe(CITIPARCEL_LOOKUP);
    expect(CITIPARCEL_LOOKUP).toBe('http://i-eparcel.com/prod-api/api/aiProvides/getTrackByTrackNoNumberList');
    expect(Object.fromEntries(url.searchParams)).toEqual({ clientCode: 'CYD-FY065', waybillStr: UNKNOWN });
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual' });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first at the instants their UTC+8 clock gives, with its offset', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(FOUND));
    const result = await adapter(environment(fetcher)).track({ number: NUMBER });
    expect(result.events!.map((event) => [event.time, event.description, event.location])).toEqual([
      ['2026-11-22T16:20:00+08:00', 'Arrived at the destination sorting facility', 'Los Angeles'],
      ['2026-11-19T23:05:00+08:00', '航班已起飞', '深圳'],
      ['2026-11-18T10:30:00+08:00', '快件已到达仓库 已收货', '深圳'],
    ]);
    expect(result.events!.every((event) => event.local_time === undefined)).toBe(true);
    expect(result).toMatchObject({ status: 'in_transit', last_update: '2026-11-22T16:20:00+08:00', destination_country: 'US' });
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
  });

  it('reads delivery by its wording, and a record without rows as no history', () => {
    const delivered = parseCitiparcelReply(withRecord((record) => ({ ...record,
      trackInfoList: [{ info: 'Delivered', location: 'Los Angeles', trackDateUtc8: '2026-11-24 18:00:00' }] })), NUMBER);
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(() => parseCitiparcelReply(withRecord((record) => ({ ...record, trackInfoList: [] })), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('never reads a reply for another number, a refusal, a malformed or challenged reply as not found', () => {
    const read = (body: string) => () => parseCitiparcelReply(body, UNKNOWN);
    expect(read(NOT_FOUND.replace(UNKNOWN, 'TEST0000000002'))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"msg":"客户不存在!","code":500}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"msg":"操作成功","code":200,"data":null}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(NOT_FOUND.replace('"code":0', '"code":500'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseCitiparcelReply(withRecord((record) => ({ ...record, trackInfoList: [{ info: '运输中', trackDateUtc8: 'yesterday' }] })), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html><h1>502 Bad Gateway</h1></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable, retries only a failed request, and sends nothing for a bad number', async () => {
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('Bad Gateway', { status: 502 }));
    await expect(new CitiparcelTracker({ fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const limited = vi.fn<typeof fetch>().mockImplementation(async () => reply('', { status: 429 }));
    await expect(new CitiparcelTracker({ fetcher: limited }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'rate_limited' });
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network')).mockResolvedValueOnce(reply(FOUND));
    await expect(new CitiparcelTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ status: 'in_transit' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const unused = vi.fn<typeof fetch>();
    for (const number of ['T1', 'TEST,0001', 'ABCDEFG', '1'.repeat(41)]) {
      await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(unused).not.toHaveBeenCalled();
    expect(normalizeCitiparcelNumber('cyd-2026 0001')).toBe('CYD-20260001');
    expect(adapter(environment(unused))).toMatchObject({ id: 'citiparcel', steps: ['direct', 'retry'], recordsSteps: true });
  });
});

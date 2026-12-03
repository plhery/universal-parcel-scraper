import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeQianxiangBoxNumber, parseQianxiangBoxReply, QianxiangBoxTracker } from './adapter.js';

// A made-up number, and the portal's answer for a number it does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"code":200,"message":"ok","data":[]}';
const row = (id: number, recordType: string, eventTime: string, description = '', location = '') => ({ id, recordType, eventTime, description, location });
// A synthetic found reply in the shape the portal's script reads.
const waybill = (extra: Record<string, unknown> = {}) => ({ waybillNo: UNKNOWN, displayStatus: '运输中', destination: 'ES',
  recordDesc: '已到达马德里分拨中心', records: [
    row(3, '运输中', '2026-11-22T08:15:00.123456', '已到达马德里分拨中心', 'Madrid'),
    row(2, '出仓', '2026-11-20T10:00:00', '包裹已出仓'),
    row(1, '已入仓', '2026-11-18T09:30:00', '', 'Shenzhen'),
  ], ...extra });
const answer = (...waybills: unknown[]) => JSON.stringify({ code: 200, message: 'ok', data: waybills });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Qianxiang Box', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Qianxiang Box', '千象盒子', '千象海外仓']) expect(carrierIdFromName(name), name).toBe('qianxiang-box');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('qianxiang-box');
  });

  it('posts the number as the portal does and reads an empty result as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://track.qxbox.com/api/express/tracking/batch-query');
    const init = fetcher.mock.calls[0]![1]!;
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json' } });
    expect(JSON.parse(init.body as string)).toEqual({ waybillNos: [UNKNOWN] });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first on the days the portal shows, staged by their type', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(answer(waybill())));
    const result = await adapter(environment(fetcher)).track({ number: UNKNOWN });
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.description, event.location])).toEqual([
      ['2026-11-22', '运输中', '已到达马德里分拨中心', 'Madrid'],
      ['2026-11-20', '出仓', '包裹已出仓', undefined],
      ['2026-11-18', '已入仓', '已入仓', 'Shenzhen'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: null,
      last_update_local: '2026-11-22', destination_country: 'ES' });
  });

  it('keeps an instant the reply writes with an offset, and reads delivery and failed attempts by type', () => {
    const delivered = parseQianxiangBoxReply(answer(waybill({ records: [row(1, '已签收', '2026-11-23T03:00:00Z', 'Entregado')] })), UNKNOWN);
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-11-23T03:00:00.000Z' });
    const missed = parseQianxiangBoxReply(answer(waybill({ records: [row(1, '联系不上收件人', '2026-11-23 10:00:00')] })), UNKNOWN);
    expect(missed).toMatchObject({ current_stage: 'failed_attempt', last_status_text: '联系不上收件人' });
  });

  it('picks the waybill named by the number, and reads a waybill without rows as no history', () => {
    expect(parseQianxiangBoxReply(answer(waybill({ waybillNo: 'TEST0000000002' }), waybill()), UNKNOWN).events).toHaveLength(3);
    expect(() => parseQianxiangBoxReply(answer(waybill({ waybillNo: 'TEST0000000002' })), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseQianxiangBoxReply(answer(waybill({ records: [] })), UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('never reads a refusal, a malformed or challenged reply as not found', () => {
    const read = (body: string) => () => parseQianxiangBoxReply(body, UNKNOWN);
    expect(read('{"code":500,"message":"服务器错误","data":[]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"code":200,"message":"ok","data":null}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer(waybill({ records: [row(1, '出仓', 'yesterday')] })))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer(waybill({ records: [row(1, '出仓', '2026-02-30T10:00:00')] })))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html><h1>502 Bad Gateway</h1></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the portal being unavailable, and sends nothing for a bad number', async () => {
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('Forbidden', { status: 403 }));
    await expect(new QianxiangBoxTracker({ fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['T1', 'TEST/0001', 'ABCDEFG', '1'.repeat(61)]) {
      await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(unused).not.toHaveBeenCalled();
    expect(normalizeQianxiangBoxNumber('rv12709-260606-0001')).toBe('RV12709-260606-0001');
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ChenhangTracker, normalizeChenhangNumber, parseChenhangReply } from './adapter.js';

// A made-up number; the tracker's answer for it, and a synthetic order in the layout the page's script reads.
const UNKNOWN = 'TEST0000000001';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const NOT_FOUND = fixture('not-found.json');
const FOUND = JSON.parse(fixture('found-synthetic.json')) as { body: Array<Record<string, unknown>> };
const order = (extra: Record<string, unknown> = {}) => JSON.stringify({ ...FOUND, body: [{ ...FOUND.body[0], ...extra }] });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Chenhang International', () => {
  it('takes the firm’s names, claims no shape, and only its own code’s links on the shared i-oms host', () => {
    for (const name of ['Chenhang International', 'Huizhou Chenhang International Freight Forwarding Co., LTD']) {
      expect(carrierIdFromName(name), name).toBe('chenhang-international');
    }
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('chenhang-international');
    const page = (companyNo: string) => `https://www.i-oms.cn/#/ImplantOrdertracking?to=one&serialNumber=${UNKNOWN}&options=0&companyNo=${companyNo}`;
    expect(parseTrackingInput(page('CHYT')).carrier).toBe('chenhang-international');
    expect(parseTrackingInput(page('TEST')).carrier).not.toBe('chenhang-international');
  });

  it('posts the number with the firm’s code as the page does and reads an empty answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://www.i-oms.cn/oms-web/batchTimeTracking/1.0');
    const init = fetcher.mock.calls[0]![1]!;
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    const form = new URLSearchParams(init.body as string);
    expect(JSON.parse(form.get('head')!)).toMatchObject({ appid: 'LeonPC', command: 'batchTimeTracking', version: '1.0' });
    expect(JSON.parse(form.get('body')!)).toEqual({ serialNumber: UNKNOWN, options: '0', companyNo: 'CHYT', companyId: 0,
      showcode: false, optType: 'externalPage_batchTimeTracking' });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(() => parseChenhangReply('{"message":"请求成功","result_code":0,"body":[]}', UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('reads the rows newest first on their scan clocks, staged by the shared wording rules', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(order()));
    const result = await adapter(environment(fetcher)).track({ number: UNKNOWN });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage])).toEqual([
      ['2026-11-30T13:22:00', 'Delivered', 'Ontario, CA', 'delivered'],
      ['2026-11-24T07:05:00', 'Arrived at destination port', 'Los Angeles', 'in_transit'],
      ['2026-11-05T18:40:00', 'Departed from origin port', '深圳', 'in_transit'],
      ['2026-11-02T10:15:00', '货物已入仓', '惠州', undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: null,
      last_update_local: '2026-11-30T13:22:00', destination_country: 'US' });
    expect(result).not.toHaveProperty('delivery_tracking_number');
  });

  it('finds the order by its reference or transfer number, and keeps an instant written with an offset', () => {
    expect(parseChenhangReply(order({ orderNo: 'X', waybillNo: 'Y', refNo: UNKNOWN }), UNKNOWN).events).toHaveLength(4);
    expect(parseChenhangReply(order({ orderNo: 'X', waybillNo: 'Y', transNo: UNKNOWN }), UNKNOWN).events).toHaveLength(4);
    const result = parseChenhangReply(order({ datas: [{ scanTime: null, uploadDate: '2026-11-30T03:00:00+08:00', status: 'Delivered' }] }), UNKNOWN);
    expect(result).toMatchObject({ status: 'delivered', last_update: '2026-11-29T19:00:00.000Z' });
  });

  it('reads only the order named by the number, and an order without rows as no history', () => {
    const other = { orderNo: 'TEST0000000002', refNo: '', waybillNo: 'TEST0000000002', transNo: '' };
    expect(() => parseChenhangReply(order(other), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseChenhangReply(order({ datas: [] }), UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('never reads a refusal, a malformed or challenged reply as not found', () => {
    const read = (body: string) => () => parseChenhangReply(body, UNKNOWN);
    expect(read('{"message":"没有接收到编号参数！","result_code":20033}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"message":"请求成功"}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"result_code":0,"body":{}}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(order({ datas: [{ scanTime: 'yesterday', status: 'Delivered' }] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(order({ datas: [{ scanTime: '2026-02-30 10:00:00', status: 'Delivered' }] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html><h1>502 Bad Gateway</h1></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the lookup being unavailable, and sends nothing for a bad number', async () => {
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('Bad Gateway', { status: 502 }));
    await expect(new ChenhangTracker({ fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['T1', 'TEST/0001', 'ABCDEFG', '1'.repeat(41)]) {
      await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(unused).not.toHaveBeenCalled();
    expect(normalizeChenhangNumber('chyt-123 456')).toBe('CHYT-123456');
  });
});

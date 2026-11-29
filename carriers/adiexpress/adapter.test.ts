import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ADI_API, AdiTracker } from './adapter.js';
import { normalizeAdiNumber, parseAdi } from './parser.js';
import { adiStage, statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number;
const UNKNOWN = 'BT9999999917';
type Name = 'in-transit' | 'not-found';
type Row = { time: string; context: string; comment: string | null };
type Reply = { status: string; code: number; message: string; data: { show_str: string; show_no: string; from: string; to: string; routes: Row[] } };
const text = (name: Name) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (name: Name) => JSON.parse(text(name)) as Reply;
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, ...init });
const withData = (change: Partial<Reply['data']>): Reply => {
  const payload = json('in-transit');
  return { ...payload, data: { ...payload.data, ...change } };
};

describe('ADIExpress tracking lookup', () => {
  it('posts the whole number to etrackie through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(text('in-transit')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new AdiTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(` ${NUMBER.slice(0, 4)}-${NUMBER.slice(4)} `.toLowerCase(), { budgetMs: 5000 });
    expect(result.events).toHaveLength(4);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(ADI_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(init!.body).toBe(JSON.stringify({ reference_no: NUMBER }));
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'adiexpress', step: 'direct', outcome: 'ok' }));
  });

  it('reads the sample newest first on its wall clock, with the Hongkong Post number onward', () => {
    expect(parseAdi(json('in-transit'), NUMBER)).toEqual({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: '【法国巴黎】航空运输途中', last_update: null, last_update_local: '2018-05-31T19:14:06', expected_delivery: null,
      delivery_carrier: 'hongkong-post', delivery_tracking_number: 'EL293998556HK', events: [
        { local_time: '2018-05-31T19:14:06', location: '法国巴黎', description: '【法国巴黎】航空运输途中', stage: 'in_transit', stage_source: 'carrier_map' },
        { local_time: '2018-05-30T16:12:45', location: '法国巴黎', description: '【法国巴黎】已付款，等待发运回国', stage: 'accepted', stage_source: 'carrier_map' },
        { local_time: '2018-05-30T16:12:40', location: '法国巴黎', description: '【法国巴黎】已称重，等待付款', stage: 'accepted', stage_source: 'carrier_map' },
        { local_time: '2018-05-30T11:15:51', location: '法国巴黎', description: '【法国巴黎】已生成订单，等待称重', stage: 'registered', stage_source: 'carrier_map' },
      ] });
  });

  it('names an onward carrier only when detection gives the onward number to one carrier', () => {
    for (const show_no of ['', '1234', 'EL1234HK', NUMBER]) {
      const result = parseAdi(withData({ show_no }), NUMBER);
      expect(result, show_no).not.toHaveProperty('delivery_carrier');
      expect(result, show_no).not.toHaveProperty('delivery_tracking_number');
    }
    expect(parseAdi(withData({ show_no: 'el 293 998 556 hk' }), NUMBER)).toMatchObject({ delivery_carrier: 'hongkong-post' });
  });

  it('reads the tracker\'s unknown-order answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseAdi(json('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseAdi({ status: 'failed', code: 400, message: '系统繁忙', data: [] }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAdi({ status: 'failed', code: 429, message: '暂未查到与您单号相关的物流信息', data: null }, UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAdi({ message: '获取成功' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseAdi({ status: 'success', code: 200, data: [] }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseAdi(withData({ routes: [] }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseAdi(withData({ routes: [{ time: '2018-05-31 19:14', context: '航空运输途中', comment: null }] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new AdiTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(text('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(text('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(text('not-found'), { status: 500 })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://etrackie.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { headers: { 'content-type': 'text/html' } })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<!DOCTYPE html><html><title>etrackie.com</title></html>', { headers: { 'content-type': 'text/html' } })).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts letters and digits only, one number, without a request', async () => {
    expect(normalizeAdiNumber(NUMBER.toLowerCase())).toBe(NUMBER);
    for (const number of ['BT152', 'ADIEXPRESS', `BT${'2'.repeat(30)}`, `${NUMBER},${UNKNOWN}`, '']) {
      expect(() => normalizeAdiNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new AdiTracker({ fetcher }).fetch('BT1525&x=1')).rejects.toMatchObject({ kind: 'invalid_input' });
    const controller = new AbortController();
    controller.abort();
    await expect(new AdiTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'adiexpress', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('offers ADIExpress for no number shape', () => {
    for (const record of numbers.records) expect(detectCarrierMatch(record.number).candidates).not.toContain('adiexpress');
  });

  it('maps each text in statuses.json, whatever the city, else by the shared wording rules', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    expect(statusMap.stage(null, normalizeStatusWording('【法国里昂】航空运输途中'))).toBe('in_transit');
    expect(statusMap.stage(null, '新的状态')).toBeUndefined();
    expect(adiStage('【中国上海】已签收')).toMatchObject({ stage: 'delivered' });
    expect(adiStage('新的状态')).toBeNull();
  });
});

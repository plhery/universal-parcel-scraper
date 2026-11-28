import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, FLYING_PARCEL_STATUS, FlyingParcelTracker, flyingParcelText, normalizeFlyingParcelNumber, parseFlyingParcel } from './adapter.js';
import { flyingParcelJson } from './parser.js';
import { flyingParcelStage, statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number;
const UNKNOWN = 'FX9999999VAN';
type Fixture = 'customs' | 'not-found';
const text = (name: Fixture) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (name: Fixture) => JSON.parse(text(name)) as { data: { workOrderLogs: { time: string; context: string }[] }[] };
const response = (body: BodyInit, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json;charset=UTF-8' }, ...init });

describe('Flying Parcel tracking lookup', () => {
  it('asks the tracking service for the whole waybill through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(text('customs')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const spaced = `${NUMBER.slice(0, 2)} ${NUMBER.slice(2, 6)}-${NUMBER.slice(6)}`.toLowerCase();
    const result = await new FlyingParcelTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(spaced, { budgetMs: 5000 });
    expect(result).toMatchObject({ current_stage: 'customs', delivery_carrier: 'sf-express' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(FLYING_PARCEL_STATUS);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), body: JSON.stringify([NUMBER]),
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'flyingparcel', step: 'direct', outcome: 'ok' }));
  });

  it('reads the test number on its wall clocks, with SF Express as the courier in China', () => {
    const result = parseFlyingParcel(json('customs'), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', current_stage_source: 'carrier_map',
      last_status_text: '清关中', last_update: null, last_update_local: '2026-04-30T05:38:19', expected_delivery: null,
      delivery_carrier: 'sf-express', delivery_tracking_number: 'SF5131903518044' });
    const events = result.events!;
    expect(events).toHaveLength(8);
    expect(events.map((event) => event.stage)).toEqual(['customs', 'in_transit', 'in_transit', 'accepted', 'accepted', 'accepted',
      'registered', 'registered']);
    expect(events[2]).toEqual({ local_time: '2026-04-27T18:50:14', description: '已出库,航班编号为MF806', stage: 'in_transit',
      stage_source: 'carrier_map' });
    expect(events.at(-1)).toEqual({ local_time: '2026-04-23T19:18:17', description: '运单生成', stage: 'registered', stage_source: 'carrier_map' });
    expect(events.every((event) => !('time' in event) && !('location' in event))).toBe(true);
  });

  it('reads rows in any order newest first, once each, without a clause that gives a phone', () => {
    const payload = json('customs');
    const logs = payload.data[0]!.workOrderLogs;
    logs.reverse().push({ ...logs[0]! }, { time: '2026-05-01 09:00:00', context: '异常件，有问题联系客服，客服电话 13800000000' });
    const events = parseFlyingParcel(payload, NUMBER).events!;
    expect(events).toHaveLength(9);
    expect(events[0]).toMatchObject({ description: '异常件，有问题联系客服', stage: 'exception' });
    expect(events.at(-1)).toMatchObject({ description: '运单生成' });
    expect(flyingParcelText('已签收，签收人：某某')).toBe('已签收');
    expect(flyingParcelText('派件员 某某 13800000000')).toBe('');
  });

  it('reads the empty answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseFlyingParcel(json('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseFlyingParcel(json('customs'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFlyingParcel(flyingParcelJson(text('customs').replace('"time":"2026-04-30 05:38:19"', '"time":"2026-04-31 05:38:19"')), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFlyingParcel(flyingParcelJson(text('customs').replace(/"workOrderLogs":\[[^\]]*\]/, '"workOrderLogs":[]')), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseFlyingParcel({ code: 500, msg: '系统繁忙', data: null }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseFlyingParcel({ code: 200, msg: null }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: BodyInit, init?: ResponseInit) => new FlyingParcelTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(NUMBER, { budgetMs: 5000 });
    await expect(new FlyingParcelTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(text('not-found'))) })
      .fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(text('customs'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://flyingparcel.ca/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts a waybill shape only, without a request', async () => {
    expect(normalizeFlyingParcelNumber(` ${NUMBER} `)).toBe(NUMBER);
    for (const number of ['FX22', 'ABCDEFGHIJ', '1'.repeat(31), 'FX2204/282VAN', '']) {
      expect(() => normalizeFlyingParcelNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new FlyingParcelTracker({ fetcher }).fetch('FX22')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    const controller = new AbortController();
    controller.abort();
    await expect(new FlyingParcelTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'flyingparcel', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('maps its rows by their wording and leaves the hold notices without a stage', () => {
    expect(flyingParcelStage('已出库,航班编号为MF000')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(flyingParcelStage('海关查验中,请耐心等待')).toEqual({ stage: 'customs', source: 'carrier_map' });
    expect(flyingParcelStage('交通管制')).toBeNull();
    expect(statusMap.stage(null, '已登机')).toBe('in_transit');
    expect(statusMap.stage('1', '已登机')).toBeUndefined();
    expect(statusMap.gaps.map((gap) => gap.wording)).toEqual(['交通管制', '疫情物流管控']);
  });
});

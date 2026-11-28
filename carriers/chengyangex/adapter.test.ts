import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, CHENGYANGEX_LOOKUP, ChengyangexTracker, chengyangexLookupUrl, chengyangexText, normalizeChengyangexNumber,
  parseChengyangex } from './adapter.js';
import { statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number;
const UNKNOWN = 'IL1234567890123';
type Fixture = 'cleared' | 'not-found';
const text = (name: Fixture) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (name: Fixture) => JSON.parse(text(name)) as Record<string, unknown>;
const response = (body: BodyInit, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, ...init });

describe('Chengyang Express tracking lookup', () => {
  it('asks the home page\'s lookup for the whole number through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(text('cleared')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const spaced = `${NUMBER.slice(0, 2)} ${NUMBER.slice(2, 8)}-${NUMBER.slice(8)}`.toLowerCase();
    const result = await new ChengyangexTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(spaced, { budgetMs: 5000 });
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: '已完成' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(chengyangexLookupUrl(NUMBER));
    expect(String(url)).toBe(`${CHENGYANGEX_LOOKUP}?OrderNo=${NUMBER}`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'chengyangex', step: 'direct', outcome: 'ok' }));
  });

  it('reads the public sample newest first on wall clocks alone, the closing notice passed over', () => {
    const result = parseChengyangex(json('cleared'), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: '已完成', last_update: null, last_update_local: '2023-12-09T22:37:00', expected_delivery: null,
      destination_country: 'CN' });
    const events = result.events!;
    expect(events.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2023-12-09T22:37:00', '已完成', undefined],
      ['2023-04-07T09:32:37', '清关完成，已转至中国境内快递，等待包裹揽收', 'in_transit'],
      ['2023-04-03T09:04:16', '已到达国内转运点，清关中', 'customs'],
      ['2023-04-03T07:06:14', '航班落地，等待清关', 'in_transit'],
      ['2023-03-25T12:07:18', '航班起飞, 飞往中国', 'in_transit'],
      ['2023-03-24T12:15:04', '货物送机场，等待航班', 'in_transit'],
      ['2023-03-24T00:04:00', '操作中心已发货', 'in_transit'],
      ['2023-03-13T17:04:00', '操作中心核重', 'accepted'],
      ['2023-03-13T17:04:00', '操作中心已签收', 'accepted'],
      ['2023-03-10T04:14:00', '已付款', undefined],
      ['2023-03-10T04:10:00', '预约/待付款', 'registered'],
    ]);
    expect(events.every((event) => event.time === undefined && event.time_zone === undefined)).toBe(true);
    expect(events[6]).toEqual({ local_time: '2023-03-24T00:04:00', location: '芝加哥操作中心', description: '操作中心已发货',
      stage: 'in_transit', stage_source: 'carrier_map' });
    expect(events.filter((event) => event.location).map((event) => event.description))
      .toEqual(['操作中心已发货', '操作中心核重', '操作中心已签收']);
  });

  it('leaves out a bracket or clause that gives a contact', () => {
    expect(chengyangexText('清关完成，已转至中国境内快递，等待包裹揽收')).toBe('清关完成，已转至中国境内快递，等待包裹揽收');
    expect(chengyangexText('已签收（签收人：某某），如有疑问请致电13800000000')).toBe('已签收');
    expect(chengyangexText('电话:13800000000')).toBe('');
  });

  it('reads a repeated row once and a reply with only notices without a stage', () => {
    const payload = json('cleared');
    const rows = payload.Data as Record<string, unknown>[];
    payload.Data = [rows[0], rows[0], rows[9]];
    const result = parseChengyangex(payload, NUMBER);
    expect(result.events!.map((event) => event.description)).toEqual(['已完成', '已付款']);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: '已完成' });
    expect(result).not.toHaveProperty('current_stage');
    expect(result).not.toHaveProperty('destination_country');
  });

  it('reads the unknown answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseChengyangex(json('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseChengyangex({ ...json('not-found'), ErrorInfor: '查询过于频繁' }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseChengyangex({ ...json('not-found'), Data: [] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseChengyangex({ ...json('cleared'), Data: [] }, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    const badClock = text('cleared').replace('2023-04-07 09:32:37', '2023-04-31 09:32:37');
    expect(() => parseChengyangex(JSON.parse(badClock), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseChengyangex({ Result: true, Data: 'none' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseChengyangex({ Result: true, Data: [{ Date: '2023-04-07 09:32:37' }] }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseChengyangex([], NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: BodyInit, init?: ResponseInit) => new ChengyangexTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(NUMBER, { budgetMs: 5000 });
    await expect(new ChengyangexTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(text('not-found'))) })
      .fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(text('cleared'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://www.chengyangex.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts a number shape only, without a request', async () => {
    expect(normalizeChengyangexNumber(` ${NUMBER} `)).toBe(NUMBER);
    expect(normalizeChengyangexNumber('il-8752 3031')).toBe('IL87523031');
    for (const number of ['IL1234', 'ABCDEFGHIJ', '1'.repeat(31), 'IL875230/3100048', '']) {
      expect(() => normalizeChengyangexNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new ChengyangexTracker({ fetcher }).fetch('IL1234')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    const controller = new AbortController();
    controller.abort();
    await expect(new ChengyangexTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'chengyangex', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('maps the sentences seen and leaves the notices without a stage', () => {
    expect(statusMap.stage(null, '操作中心已签收')).toBe('accepted');
    expect(statusMap.stage(null, '已到达国内转运点，清关中')).toBe('customs');
    expect(statusMap.stage(null, '已完成')).toBeUndefined();
    expect(statusMap.stage('1', '操作中心已签收')).toBeUndefined();
    expect(statusMap.gaps.map((gap) => gap.wording)).toEqual(['已付款', '已完成']);
  });
});

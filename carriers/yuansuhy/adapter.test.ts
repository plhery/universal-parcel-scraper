import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, YUANSU_LOOKUP, YuansuTracker } from './adapter.js';
import { normalizeYuansuNumber, parseYuansu } from './parser.js';
import { statusMap, yuansuStage } from './status.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number;
const UNKNOWN = '3009999917';
const READ_AT = Date.parse('2026-11-29T12:00:00Z');
type Name = 'delivered' | 'not-found';
type Reply = { code: number; msg: Array<Record<string, string>> };
const text = (name: Name) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (name: Name) => JSON.parse(text(name)) as Reply;
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json;charset=UTF-8' }, ...init });
const shanghai = (local: string) => ({ time: `${local}+08:00`, time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier', local_time: local });

describe('Yuansu Freight tracking lookup', () => {
  it('posts the whole number as the page\'s form does, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(text('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new YuansuTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(` ${NUMBER.slice(0, 4)}-${NUMBER.slice(4)} `, { budgetMs: 5000 });
    expect(result.events).toHaveLength(6);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(YUANSU_LOOKUP);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(String(init!.body)).toBe(`orderNo=${NUMBER}`);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'yuansuhy', step: 'direct', outcome: 'ok' }));
  });

  it('reads the sample newest first, each row on its Shanghai clock at the centre that scanned it', () => {
    expect(parseYuansu(json('delivered'), NUMBER, READ_AT)).toEqual({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '已签收', last_update: '2024-01-30T10:12:23+08:00', last_update_local: '2024-01-30T10:12:23', expected_delivery: null, events: [
        { ...shanghai('2024-01-30T10:12:23'), description: '已签收', stage: 'delivered', stage_source: 'carrier_map' },
        { ...shanghai('2024-01-29T13:38:03'), description: '正在派件', stage: 'out_for_delivery', stage_source: 'carrier_map' },
        { ...shanghai('2024-01-28T10:27:38'), location: '福州转运中心', description: '已由【福州转运中心】发往【福清市】', stage: 'in_transit', stage_source: 'carrier_map' },
        { ...shanghai('2024-01-28T10:27:11'), location: '福州转运中心', description: '到达【福州转运中心】', stage: 'in_transit', stage_source: 'carrier_map' },
        { ...shanghai('2024-01-25T19:09:23'), location: '上海转运中心', description: '已由【上海转运中心】发往【福州转运中心】', stage: 'in_transit', stage_source: 'carrier_map' },
        { ...shanghai('2024-01-25T15:26:28'), description: '已揽件', stage: 'accepted', stage_source: 'carrier_map' },
      ] });
  });

  it('keeps a clock ahead of the reading as a wall clock alone, and the later slot first on a tie', () => {
    const result = parseYuansu({ code: 1, msg: [{ 1: '已揽件', '1_time': '2026-11-29 10:00:00' }, { 2: '到达【上海转运中心】', '2_time': '2026-11-29 10:00:00' },
      { 3: '正在派件', '3_time': '2026-11-30 09:00:00' }] }, NUMBER, READ_AT);
    expect(result.events!.map((event) => event.description)).toEqual(['正在派件', '到达【上海转运中心】', '已揽件']);
    expect(result.events![0]).not.toHaveProperty('time');
    expect(result.events![1]).toMatchObject({ time: '2026-11-29T10:00:00+08:00' });
    expect(result.last_update).toBeNull();
  });

  it('leaves out a row naming a person or a phone', () => {
    const result = parseYuansu({ code: 1, msg: [{ 1: '已揽件', '1_time': '2024-01-25 15:26:28' },
      { 2: '派送员 示例 15200000000 正在派件', '2_time': '2024-01-29 13:38:03' }] }, NUMBER, READ_AT);
    expect(result.events!.map((event) => event.description)).toEqual(['已揽件']);
  });

  it('reads the tracker\'s unknown-order answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseYuansu(json('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseYuansu({ code: -1, msg: '系统异常' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYuansu({ code: 0, msg: '订单不存在' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYuansu({ msg: [] }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYuansu({ code: 1, msg: '已签收' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYuansu({ code: 1, msg: [] }, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseYuansu({ code: 1, msg: [{ 1: '已揽件', '1_time': '2024-01-25 15:26' }] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYuansu({ code: 1, msg: [{ 1: '已揽件', '1_time': '2024-02-30 15:26:28' }] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYuansu({ code: 1, msg: [{ 1: '已揽件', 2: '已签收', '1_time': '2024-01-25 15:26:28' }] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new YuansuTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(text('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(text('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'http://yuansuhy.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { headers: { 'content-type': 'text/html' } })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<!DOCTYPE html><html><title>鸢速货运</title></html>', { headers: { 'content-type': 'text/html' } })).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts letters and digits only, one number, without a request', async () => {
    expect(normalizeYuansuNumber(` ${NUMBER} `)).toBe(NUMBER);
    for (const number of ['30002', 'YUANSUHY', '3'.repeat(31), `${NUMBER},${UNKNOWN}`, '']) {
      expect(() => normalizeYuansuNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new YuansuTracker({ fetcher }).fetch(`${NUMBER}&x=1`)).rejects.toMatchObject({ kind: 'invalid_input' });
    const controller = new AbortController();
    controller.abort();
    await expect(new YuansuTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'yuansuhy', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('offers Yuansu for no number shape', () => {
    for (const record of numbers.records) expect(detectCarrierMatch(record.number).candidates).not.toContain('yuansuhy');
  });

  it('maps each text in statuses.json, whatever the centres, else by the shared wording rules', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    expect(statusMap.stage(null, normalizeStatusWording('已由【福州转运中心】发往【厦门转运中心】'))).toBe('in_transit');
    expect(statusMap.stage(null, '新的状态')).toBeUndefined();
    expect(yuansuStage('快件已退回')).not.toBeNull();
    expect(yuansuStage('新的状态')).toBeNull();
  });
});

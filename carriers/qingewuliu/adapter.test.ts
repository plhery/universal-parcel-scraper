import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, parseQinge, qingeFormFields, qingeWording, QINGE_QUERY } from './adapter.js';
import { qingeStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import numbers from './numbers.json' with { type: 'json' };

// The fixture is Kuaidi100's example waybill.
const WAYBILL = numbers.records[0]!.number;
const UNKNOWN = '10099999917';
const READ_AT = Date.parse('2026-11-28T12:00:00Z');
const page = (name: 'form' | 'delivered' | 'not-found') => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const parse = (body = page('delivered'), number = WAYBILL) => parseQinge(body, number, READ_AT);
const tracker = (...bodies: string[]) => {
  const fetcher = vi.fn<typeof fetch>();
  for (const body of bodies) fetcher.mockResolvedValueOnce(new Response(body, { status: 200 }));
  return { fetcher, instance: adapter({ fetcher, recorder: NOOP_RECORDER, userAgent: 'SyntheticHost/1.0' } as never) };
};

describe('Qinge Logistics query page', () => {
  it('reads the form, then posts it back with the number through the supplied transport', async () => {
    const { fetcher, instance } = tracker(page('form'), page('delivered'));
    expect(instance).toMatchObject({ id: 'qingewuliu', steps: ['direct', 'retry'], recordsSteps: true });
    await expect(instance.track({ number: WAYBILL }, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [[formUrl, formInit], [postUrl, postInit]] = fetcher.mock.calls as [[string, RequestInit], [string, RequestInit]];
    expect([String(formUrl), String(postUrl)]).toEqual([QINGE_QUERY, QINGE_QUERY]);
    expect(formInit).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(postInit).toMatchObject({ method: 'POST', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(Object.fromEntries(new URLSearchParams(String(postInit.body)))).toEqual({
      __VIEWSTATE: 'U1lOVEhFVElDLVZJRVdTVEFURQ==', __VIEWSTATEGENERATOR: 'E50F0BB6', danhao: WAYBILL, Button1: '立即查询',
    });
  });

  it('reads the example newest first, its signer beside the rows', () => {
    const result = parse();
    expect(result).toEqual(expect.objectContaining({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '已签收', last_update: '2025-12-31T16:57:01+08:00', last_update_local: '2025-12-31T16:57:01', expected_delivery: null, signed_by: '本人' }));
    expect(result.events!.map((event) => [event.local_time, event.location, event.description, event.stage])).toEqual([
      ['2025-12-31T16:57:01', undefined, '已签收', 'delivered'],
      ['2025-12-31T10:06:20', '龙泉驿', '已到【龙泉驿】分拨中心', 'in_transit'],
      ['2025-12-30T19:34:15', undefined, '已运往【甘孜县】的途中', 'in_transit'],
      ['2025-12-30T19:32:17', '龙泉驿', '已到【龙泉驿】分拨中心', 'in_transit'],
      ['2025-12-29T16:56:27', '海霸王', '【海霸王】网点已接件', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.time_zone === 'Asia/Shanghai' && event.time_zone_basis === 'carrier'
      && event.stage_source === 'carrier_map')).toBe(true);
    expect(JSON.stringify(result.events)).not.toMatch(/签收人|本人|感谢/);
    expect(viewerText(result)).not.toContain('本人');
  });

  it('leaves out a signer, the courtesy line and anything after a phone number', () => {
    expect(qingeWording('已签收 签收人：张三，感谢您对本物流的信任，期待再次为您服务')).toBe('已签收');
    expect(qingeWording('已到【龙泉驿】分拨中心 电话13800000000')).toBe('已到【龙泉驿】分拨中心');
  });

  it('names who signed only on a delivery, and only a name', () => {
    const signed = (name: string) => parse(page('delivered').replace('签收人：本人', `签收人：${name}`));
    expect(signed('张三').signed_by).toBe('张三');
    for (const nobody of ['', '***', '13800000000']) expect(signed(nobody)).not.toHaveProperty('signed_by');
    // A row after it that moves the freight on is no delivery.
    const moved = parse(page('delivered').replace('已签收 签收人：本人，感谢您对本物流的信任，期待再次为您服务', '已运往【甘孜县】的途中 签收人：本人'));
    expect(moved.current_stage).toBe('in_transit');
    expect(moved).not.toHaveProperty('signed_by');
  });

  it('answers for the number its box keeps, and reads the no-information picture as not found', () => {
    expect(() => parse(page('delivered'), '10025000603')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(page('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse(page('not-found').replace(/<img src="images\/myxx\.png" id="tishi" \/>/u, ''), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('refuses input that is not a waybill number before any request', async () => {
    const { fetcher, instance } = tracker(page('form'), page('delivered'));
    await expect(instance.track({ number: '甘孜' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(instance.track({ number: '1234' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads a bot check as a challenge and a changed page as a schema failure, never as not found', async () => {
    const check = '<html><head><title>Just a moment...</title></head><body>cf-turnstile</body></html>';
    expect(() => qingeFormFields(check)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parse(check)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    await expect(tracker(page('form'), check).instance.track({ number: WAYBILL }, { budgetMs: 5000 }))
      .rejects.toMatchObject({ kind: 'challenge' });
    expect(() => qingeFormFields('<html><body>维护中</body></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(page('delivered').replace('2025-12-31 16:57:01', '2025-02-30 16:57:01')))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(page('delivered').replace('<td>地点和跟踪进度</td>', '<td>备注</td>')))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('stages every recorded wording by the map', () => {
    for (const entry of statuses.entries) {
      const wording = entry.wording.replaceAll('…', '康定');
      expect(qingeStage(wording)).toEqual({ stage: entry.stage, source: 'carrier_map' });
      expect(statusMap.stage(null, wording)).toBe(entry.stage);
    }
  });
});

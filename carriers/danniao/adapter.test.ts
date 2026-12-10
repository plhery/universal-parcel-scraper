import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseDanniaoReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const wrong = fixture('wrong-number.json');
const reply = JSON.parse(found);
const row = reply.data[0];
const withRow = (changes: Record<string, unknown>) => JSON.stringify({ ...reply, data: [{ ...row, ...changes }] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Danniao Express', () => {
  it('suggests Danniao for fifteen digits from 61 or 62 and asks it first only about a parcel in China', () => {
    for (const number of ['611999999999990', '621999999999990']) {
      expect(detectCarrierMatch(number).candidates, number).toContain('danniao');
      expect(recognitionAskedCarriers(number, { countryHint: 'CN' })[0], number).toBe('danniao');
      expect(recognitionAskedCarriers(number, { countryHint: 'FI' }), number).not.toContain('danniao');
      expect(recognitionAskedCarriers(number), number).not.toContain('danniao');
    }
    for (const other of ['631999999999990', '601999999999990', '61199999999999', '6119999999999900']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('danniao');
    }
  });

  it('reads the scans newest first as China times, once each, without people, phones or courtesies, staged by action or the shared wording rules', () => {
    const result = parseDanniaoReply(found, ' dn2026030200001 ');
    expect(result.events!.map(({ time, description, location, provider_code, stage }) => [time, description, location, provider_code, stage])).toEqual([
      ['2026-03-14T18:20:11+08:00', '[菜鸟驿站]您已在杭州文三路店完成取件', '杭州市', 'STA_SIGN', 'delivered'],
      ['2026-03-14T10:05:32+08:00', '[菜鸟驿站]您的快件已暂存至杭州文三路店菜鸟驿站，请凭取货码及时领取', '杭州市', 'STA_INBOUND', 'ready_for_pickup'],
      ['2026-03-14T08:12:40+08:00', '杭州文三路营业部 的派件员正在为您派件', '杭州市', 'SENT_SCAN', 'out_for_delivery'],
      ['2026-03-13T22:10:00+08:00', '快件已到达【杭州转运中心】', '杭州市', 'ARRIVAL', 'in_transit'],
      ['2026-03-12T23:41:05+08:00', '快件已从【广州转运中心】发出，下一站【杭州转运中心】', '广州市', 'DEPARTURE', 'in_transit'],
      ['2026-03-12T16:02:18+08:00', '广州白云营业部 已揽收', '广州市', 'GOT', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '[菜鸟驿站]您已在杭州文三路店完成取件', last_update: '2026-03-14T18:20:11+08:00',
      delivered_at: '2026-03-14T18:20:11+08:00', expected_delivery: null, timezone: 'Asia/Shanghai' });
    expect(JSON.stringify(result)).not.toMatch(/13800000000|测试员|感谢|如有疑问/);
    const waiting = parseDanniaoReply(withRow({ logisticsStatus: 'DELIVERING', fullTraceDetail: row.fullTraceDetail.slice(1) }), 'DN2026030200001');
    expect(waiting).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup' });
    expect(waiting).not.toHaveProperty('delivered_at');
  });

  it('reads both unknown answers as not found, an empty list as no history and another answer as inconclusive', () => {
    expect(() => parseDanniaoReply(missing, '621999999999999')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDanniaoReply(wrong, 'DNZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDanniaoReply(withRow({ fullTraceDetail: [] }), 'DN2026030200001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseDanniaoReply(withRow({ fullTraceDetail: null }), 'DN2026030200001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of [JSON.stringify({ code: '5000', msg: '系统繁忙', data: null }), withRow({ success: false, errorCode: 'systemError', errorMsg: '系统繁忙' }),
      withRow({ mailNo: 'DN2026030200002' })]) {
      expect(() => parseDanniaoReply(body, 'DN2026030200001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ code: '2000', data: {} }), withRow({ success: 'yes' }), withRow({ fullTraceDetail: {} }),
      withRow({ fullTraceDetail: ['x'] }), withRow({ fullTraceDetail: [{ desc: '快件已揽收', time: '14/03/2026 10:32' }] }),
      withRow({ fullTraceDetail: [{ desc: '快件已揽收', time: '2026-02-30 10:32:00' }] })]) {
      expect(() => parseDanniaoReply(body, 'DN2026030200001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the number alone as the home page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '621 9999 9999 9999' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('621999999999999')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?mailNoList=621999999999999`);
    expect(init).toMatchObject({ method: 'GET' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('DN2026030200001')).resolves.toMatchObject({ known: true });
    for (const number of ['DN2026&mailNoList=1', 'ABCDEFGHIJ', 'DN1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'DN2026030200001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/' } }));
    await expect(adapter(environment(moved)).track({ number: 'DN2026030200001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});

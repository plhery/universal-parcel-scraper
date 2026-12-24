import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, normalizeSuningNumber, parseSuningReply, SUNING_LOOKUP, SUNING_PAGE, suningStage, SuningTracker,
  suningWording } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const delivered = fixture('delivered.json');
const returned = fixture('returned.json');
const store = fixture('store.json');
const missing = fixture('not-found.json');
const NUMBER = 'SN6600089421478';
const UNKNOWN = 'SN0000000000001';
const reply = (body: string, status = 200, type = 'application/json;charset=UTF-8') => () =>
  new Response(body, { status, headers: { 'Content-Type': type } });
const rows = (list: readonly (readonly [string, string])[]) => JSON.stringify({ stepList: list.map(([time, context]) => ({ context, time })) });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Suning Logistics replies', () => {
  it("reads a public sample's rows newest first on their wall clocks, with the courier as fields", () => {
    const result = parseSuningReply(delivered, NUMBER);
    expect(result.events!.map(({ local_time, description, provider_code, location, stage, stage_source }) =>
      [local_time, description, provider_code ?? null, location ?? null, stage ?? null, stage_source ?? null]).slice(0, 6)).toEqual([
      ['2026-11-04T12:31:48', '已签收，感谢使用苏宁快递，期待再次为您服务', '已签收', null, 'delivered', 'wording:language'],
      ['2026-11-04T12:01:56', '订单待快递员提货配送，请您耐心等待保持电话通畅', '待快递员提货配送', null, 'out_for_delivery', 'carrier_map'],
      ['2026-11-03T10:38:36', '包裹将在您要求更改的时间内送达，更改后的收货日期为2026-11-04，请耐心等待', '要求更改', null, 'in_transit', 'carrier_map'],
      ['2026-11-02T14:41:10', '派送已改期，下次送货时间2026-11-04，如有疑问请联系在线客服', '改期', null, 'in_transit', 'carrier_map'],
      ['2026-11-01T20:22:09', '订单待快递员提货配送，请您耐心等待保持电话通畅', '待快递员提货配送', null, 'out_for_delivery', 'carrier_map'],
      ['2026-11-01T20:20:11', '您的快件已到达【北京顺平快运站】', '已到达', '北京顺平快运站', 'in_transit', 'wording:language'],
    ]);
    expect(result.events!.at(-1)).toMatchObject({ local_time: '2026-10-28T19:46:11', description: '包裹已揽收', stage: 'accepted' });
    expect(result.events!.find((event) => event.description?.startsWith('【广州物流中心】已发出'))).toMatchObject({
      description: '【广州物流中心】已发出，下一站【天津北辰物流中心】', provider_code: '发出', location: '广州物流中心', stage: 'in_transit' });
    expect(result).toEqual({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language', provider_code: '已签收',
      last_status_text: '已签收，感谢使用苏宁快递，期待再次为您服务', last_update: null, last_update_local: '2026-11-04T12:31:48',
      expected_delivery: null, courier_name: '王师傅', courier_phone: '138****0000', events: result.events });
    expect(viewerText(result)).not.toMatch(/王师傅|138\*/);
  });

  it('reads who signed, and the newest day a row gives while the parcel is on its way', () => {
    const signed = parseSuningReply(rows([['2026-11-01 08:00:00', '已签收，签收人【示例甲】，联系电话：025-88888888']]), NUMBER);
    expect(signed.signed_by).toBe('示例甲');
    expect(viewerText(signed)).not.toMatch(/示例甲|88888888/);
    const list: [string, string][] = [['2026-11-01 08:00:00', '您的订单预计2026-11-09送达您手中，示例仓作业准备中']];
    expect(parseSuningReply(rows(list), NUMBER).expected_delivery).toBe('2026-11-09');
    list.push(['2026-11-02 08:00:00', '派送已改期，下次送货时间2026-11-04，如有疑问请联系在线客服']);
    expect(parseSuningReply(rows(list), NUMBER).expected_delivery).toBe('2026-11-04');
  });

  it('reads a refused parcel back with its sender as returned, and a store order as taken in', () => {
    const back = parseSuningReply(returned, 'SN6600089514226');
    expect(back).toMatchObject({ status: 'exception', current_stage: 'returned', provider_code: '返货完成', last_update_local: '2026-12-07T18:28:26' });
    expect(back.events!.find((event) => event.provider_code === '拒收')).toMatchObject({ description: '顾客拒收，如有疑问请联系在线客服', stage: 'exception' });
    expect(parseSuningReply(store, '8419313431414').events!.map(({ provider_code, stage }) => [provider_code, stage])).toEqual([
      ['门店已发货', 'accepted'], ['已完成拣货', 'accepted'], ['作业准备中', 'registered'],
    ]);
  });

  it('takes couriers, signatories and phones out of the wording, and an empty next stop', () => {
    expect(suningWording('已安排上门，快递人员【】')).toBe('已安排上门');
    expect(suningWording('已安排上门，快递人员【示例13800000000】')).toBe('已安排上门');
    expect(suningWording('订单待快递员提货配送，请您耐心等待保持电话通畅，快递员【示例166****0000】')).toBe('订单待快递员提货配送，请您耐心等待保持电话通畅');
    expect(suningWording('已签收，签收人【示例】，联系电话：025-88888888')).toBe('已签收');
    expect(suningWording('【济南大件配送中心】已发出，下一站【】')).toBe('【济南大件配送中心】已发出');
    const result = parseSuningReply(rows([
      ['2026-11-01 08:00:00', '已安排上门，快递人员【示例】'],
      ['2026-11-01 09:00:00', '快递员【示例 13800000000】'],
      ['2026-11-01 10:00:00', '示例通知'],
      ['2026-11-01 10:00:00', '示例通知'],
    ]), NUMBER);
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage ?? null])).toEqual([
      ['2026-11-01T10:00:00', '示例通知', null],
      ['2026-11-01T08:00:00', '已安排上门', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: '示例通知' });
    expect(JSON.stringify(result)).not.toMatch(/示例】|1380000/);
    expect(suningStage(undefined, '示例通知')).toBeNull();
  });

  it('keeps rows on one clock in the order they came, newest last', () => {
    const result = parseSuningReply(rows([['2026-11-01 08:00:00', '包裹已揽收'], ['2026-11-01 08:00:00', '您的快件已到达【示例中心】']]), NUMBER);
    expect(result.events!.map((event) => event.description)).toEqual(['您的快件已到达【示例中心】', '包裹已揽收']);
  });

  it('reads the number alone as not found, another number as inconclusive and other replies as such', () => {
    expect(() => parseSuningReply(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseSuningReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSuningReply('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '[]', '{}', '{"stepList":[]}', '{"stepList":{}}', '{"stepList":[null]}', rows([['soon', '包裹已揽收']]),
      rows([['2026-02-30 10:00:00', '包裹已揽收']]), rows([['2026-11-01 08:00:00', '快递员【示例】']]),
      rows(Array.from({ length: 301 }, () => ['2026-11-01 08:00:00', '包裹已揽收'] as const))]) {
      expect(() => parseSuningReply(body, NUMBER), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 30 letters and digits without spaces or hyphens', () => {
    expect(normalizeSuningNumber(' sn66-0008 9421478 ')).toBe(NUMBER);
    expect(normalizeSuningNumber('8419313431414')).toBe('8419313431414');
    for (const other of ['SN66', 'ABCDEFGH', '1'.repeat(31), `${NUMBER},${NUMBER}`]) {
      expect(() => normalizeSuningNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and suggests it for its SN waybills', () => {
    expect(carrierIdFromName('苏宁物流')).toBe('suning-logistics');
    expect(detectCarrierMatch(NUMBER).candidates).toEqual(['suning-logistics']);
    expect(detectCarrierMatch('SN2A00282098873').candidates).toEqual(['suning-logistics']);
    expect(detectCarrierMatch('8419313431414').candidates ?? []).not.toContain('suning-logistics');
  });
});

describe('Suning Logistics tracker', () => {
  const tracker = (answer: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, String(init?.body), headers.get('referer'), headers.get('x-requested-with')])
        .toEqual([SUNING_LOOKUP, 'POST', `expressNo=${NUMBER}`, SUNING_PAGE, 'XMLHttpRequest']);
      return answer();
    });
    return { fetcher, tracker: new SuningTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the lookup for the waybill and reads its answers', async () => {
    await expect(tracker(reply(delivered)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(reply(missing.replace(UNKNOWN, NUMBER))).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(reply(delivered));
    await expect(adapter(environment(fetcher)).track({ number: NUMBER })).resolves.toMatchObject({ status: 'delivered' });
  });

  it('reads refusals, limits, bot checks and other statuses as such', async () => {
    await expect(tracker(reply('', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(reply('', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(reply('<title>Just a moment...</title>', 200, 'text/html')).tracker.fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(reply('', 404)).tracker.fetch(NUMBER, { budgetMs: 2_000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('asks nothing for a number the page would not search', async () => {
    const { fetcher, tracker: suning } = tracker(reply(delivered));
    await expect(suning.fetch('SN66')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

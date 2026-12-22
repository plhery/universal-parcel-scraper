import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeSgxpressNumber, parseSgxpressReply, sgxpressCode, sgxpressLookup, sgxpressSentence, sgxpressStage, SgxpressTracker, sgxpressWording } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
const NUMBER = '290037233430';
const UNKNOWN = '290000000000';
const READ_AT = Date.parse('2026-12-08T00:00:00Z');
const html = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const page = (rows: readonly (readonly [string, string, string?])[], number = NUMBER) => `<p style="font-size:14px;">追跡番号：${number} </p>`
  + rows.map(([time, text, note]) => `<div class="timeline2-entry"><div class="timeline2-label"><h2><a href="#"><strong>${time}</strong></a></h2>`
  + `<p style="font-size:14px;">${text} <span style="font-size:12px; color:#999;">${note ?? ''}</span></p></div></div>`).join('');

describe('SGXpress replies', () => {
  it("reads the public sample's rows newest first, the Chinese courier's on China's clock and its own as wall clocks", () => {
    const result = parseSgxpressReply(found, NUMBER, READ_AT);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: '签收',
      last_status_text: '经收货人同意，此件放置在其他签收(菜鸟驿站)，如有疑问可优先联系小哥00000000000，可联系部门负责人00000000000',
      last_update: '2026-07-14T11:45:55+08:00', last_update_local: '2026-07-14T11:45:55', delivered_at: '2026-07-14T11:45:55+08:00',
      destination_country: 'CN', delivery_carrier: 'deppon', delivery_tracking_number: 'DPK000000000000' });
    const events = result.events!;
    expect(events).toHaveLength(18);
    expect(events.slice(0, 3)).toEqual([
      { time: '2026-07-14T11:45:55+08:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'place', local_time: '2026-07-14T11:45:55',
        description: '经收货人同意，此件放置在其他签收(菜鸟驿站)，如有疑问可优先联系小哥00000000000，可联系部门负责人00000000000', provider_code: '签收', stage: 'delivered', stage_source: 'carrier_map' },
      { time: '2026-07-14T11:27:11+08:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'place', local_time: '2026-07-14T11:27:11',
        description: '快件交给示例甲（电话:00000000000），今日将为您派送，也可联系网点（电话：0734-0000000）或网点负责人（电话:000000', provider_code: '为您派送', stage: 'out_for_delivery', stage_source: 'carrier_map' },
      { time: '2026-07-14T08:34:30+08:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'place', local_time: '2026-07-14T08:34:30',
        description: '到达衡阳雁峰区金瑞物流园经营分部，部门电话：0734-0000000，部门地址：示例路1号', provider_code: '到达', stage: 'in_transit', stage_source: 'carrier_map' },
    ]);
    expect(events.find((event) => event.provider_code === '离开')).toMatchObject({ description: '离开衡阳转运场，下一部门衡阳雁峰区金瑞物流园经营分部' });
    expect(events.find((event) => event.provider_code === '收件员揽收')).toMatchObject({ description: '您的订单已被收件员揽收,【烟台开发区泰山路经营分部】库存中，部门电话：0535-0000000' });
    // Its own rows, from the clearance down, keep their wall clocks.
    expect(events.find((event) => event.provider_code === '包裹清关完成')).toEqual({ local_time: '2026-07-10T16:03:00',
      description: '包裹清关完成，开始派送', provider_code: '包裹清关完成', stage: 'in_transit', stage_source: 'carrier_map' });
    expect(events.find((event) => event.provider_code === '包裹清关中')).toMatchObject({ stage: 'customs' });
    expect(events.find((event) => event.provider_code === '启程')).toEqual({ local_time: '2026-07-09T13:20:01', location: '日本千葉',
      description: '国际干线已从【成田机场】启程', provider_code: '启程', stage: 'in_transit', stage_source: 'carrier_map' });
    // Arrival at its own warehouse is no delivery.
    expect(events.find((event) => event.provider_code === '包裹已经送达')).toMatchObject({ location: '日本東京', stage: 'in_transit' });
    expect(events.at(-1)).toEqual({ local_time: '2026-07-06T15:35:59', location: '日本東京', description: '包裹已攬收 東京足立倉庫',
      provider_code: '包裹已攬收', stage: 'accepted', stage_source: 'carrier_map' });
    const text = JSON.stringify(result.events);
    for (const word of ['预计', '体验', '应答', '转运单号', 'DPK']) expect(text).not.toContain(word);
  });

  it('shows couriers, phones, addresses, who signed and where the parcel was left, less estimates, empty advice and courtesies', () => {
    expect(sgxpressSentence('快件交给示例甲，正在派送途中')).toBe('快件交给示例甲，正在派送途中');
    expect(sgxpressSentence('离开示例转运场，预计到达下一部门时间【2026年07月14日08:05:03】')).toBe('离开示例转运场');
    const signed = parseSgxpressReply(page([['2026-12-07 12:00:00', '快递员示例甲，电话13800000000'], ['2026-12-07 10:00:00', '已签收，签收人：示例乙']]), NUMBER, READ_AT);
    expect(signed).toMatchObject({ status: 'delivered', current_stage: 'delivered', signed_by: '示例乙' });
    expect(signed.events!.map((event) => event.description)).toEqual(['快递员示例甲，电话13800000000', '已签收，签收人：示例乙']);
  });

  it('stages a row by its words without asides, couriers, phones, addresses, estimates, advice and courtesies', () => {
    expect(sgxpressWording('快件交给示例甲（电话:00000000000），今日将为您派送，可联系快递员将包裹放置指定地点，有事呼叫快递员，随时应答')).toBe('今日将为您派送');
    expect(sgxpressWording('快件交给示例甲，正在派送途中')).toBe('正在派送途中');
    expect(sgxpressWording('已签收，签收人：示例乙')).toBe('已签收');
    expect(sgxpressWording('到达示例分部，部门电话：0734-0000000，有事呼叫我，部门地址：示例路1号')).toBe('到达示例分部');
    expect(sgxpressWording('经收货人同意，此件放置在其他签收(菜鸟驿站)，如有疑问可优先联系小哥00000000000，您的体验对于我们至关重要')).toBe('经收货人同意，此件放置在其他签收');
    expect(sgxpressCode('国际干线已到达')).toBe('国际干线已到达');
    expect(sgxpressStage(undefined, '已签收')).toMatchObject({ stage: 'delivered' });
  });

  it("dates only the rows above the clearance row on China's clock, and keeps a clock after the lookup as a wall clock", () => {
    const result = parseSgxpressReply(page([['2026-12-09 09:00:00', '到达示例转运场'], ['2026-12-07 10:00:00', '包裹清关完成，开始派送', '(转运单号：DPK000000000000)'],
      ['2026-12-06 10:00:00', '国际干线已到达']]), NUMBER, READ_AT);
    expect(result.events!.map((event) => event.time ?? null)).toEqual([null, null, null]);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-12-09T09:00:00', delivery_carrier: 'deppon' });
    const plain = parseSgxpressReply(page([['2026-12-07 10:00:00', '到达示例转运场']]), NUMBER, READ_AT);
    expect(plain.events).toEqual([{ local_time: '2026-12-07T10:00:00', description: '到达示例转运场', provider_code: '到达', stage: 'in_transit', stage_source: 'carrier_map' }]);
    expect(plain.delivery_carrier).toBeUndefined();
  });

  it('reads its not-found answer as such, another number as inconclusive, a bot check as such and other replies as schema errors', () => {
    expect(() => parseSgxpressReply(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseSgxpressReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSgxpressReply(page([]), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseSgxpressReply(page([['2026-07-14', '到达示例转运场']]), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseSgxpressReply('<title>Just a moment...</title>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseSgxpressReply('<html></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('takes 6 to 30 letters and digits without spaces or hyphens', () => {
    expect(normalizeSgxpressNumber(' 2900 3723-3430 ')).toBe(NUMBER);
    for (const bad of ['12345', 'ABCDEFG', '1'.repeat(31), '290037233430/1']) expect(() => normalizeSgxpressNumber(bad)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });
});

describe('SGXpress tracker', () => {
  const tracker = (answer: () => Response, number = NUMBER) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), init?.method]).toEqual([sgxpressLookup(number), 'GET']);
      return answer();
    });
    return { fetcher, tracker: new SgxpressTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('opens the tracking page as its query form does and reads its answers', async () => {
    expect(sgxpressLookup(NUMBER)).toBe(`https://www.sgxpress.com/query/?logic_num=${NUMBER}`);
    await expect(tracker(html(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(html(missing), UNKNOWN).tracker.fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(html(found));
    await expect(adapter(environment(fetcher)).track({ number: NUMBER })).resolves.toMatchObject({ status: 'delivered' });
  });

  it('reads refusals, limits and other statuses as such', async () => {
    await expect(tracker(html('', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(html('', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(html('', 302)).tracker.fetch(NUMBER, { budgetMs: 2_000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('asks nothing for a number the page would not search', async () => {
    const { fetcher, tracker: sgx } = tracker(html(found));
    await expect(sgx.fetch('12345')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

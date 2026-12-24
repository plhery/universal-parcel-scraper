import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, normalizeZebraNumber, parseZebraReply, zebraLookup, zebraSentence, zebraSigner, zebraStage, ZebraTracker, zebraWording } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const delivered = fixture('delivered.html');
const missing = fixture('not-found.html');
const NUMBER = 'REVEZ16193021';
const READ_AT = Date.parse('2026-12-08T00:00:00Z');
const html = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const reply = (rows: readonly (readonly [string, string])[], number = NUMBER) => `<div class="dcc-item"><p class="dcci-number fc25">${number}</p>`
  + `<div class="state-content"><ul class="sc-list">${rows.map(([time, text]) => `<li class="scl-item"><p class="create-time fll">${time}</p>`
  + `<p class="state-icon fll"></p><p class="state-txt fll">${text}</p></li>`).join('')}</ul></div></div>`;

describe('360 Zebra replies', () => {
  it("reads the public sample's rows newest first on their three clocks, with couriers and phones, without courtesies or the last leg's number", () => {
    const result = parseZebraReply(delivered, NUMBER, READ_AT);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: '包裹已送达', last_status_text: '包裹已送达',
      last_update: '2026-01-08T03:15:00Z', delivered_at: '2026-01-08T03:15:00Z', signed_by: '本人',
      destination_country: 'CN', delivery_carrier: 'sf-express', delivery_tracking_number: 'SF6310000000000' });
    expect(result.last_update_local).toBeUndefined();
    const events = result.events!;
    expect(events).toHaveLength(35);
    // Its own system's note, on UTC, then the Chinese courier's delivery, on China's clock.
    expect(events.slice(0, 3)).toEqual([
      { time: '2026-01-08T03:15:00Z', time_zone: 'UTC', time_zone_basis: 'carrier', description: '包裹已送达', provider_code: '包裹已送达',
        stage: 'delivered', stage_source: 'carrier_map' },
      { time: '2026-01-08T10:50:03+08:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'place', local_time: '2026-01-08T10:50:03', location: '肇庆市',
        description: '您的快件已派送至本人，如有疑问请电联快递员【示例甲，电话：00000000000】', provider_code: '已派送至本人', stage: 'delivered', stage_source: 'carrier_map' },
      { time: '2026-01-08T08:11:49+08:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'place', local_time: '2026-01-08T08:11:49', location: '肇庆市',
        description: '快件交给【示例甲，联系电话：00000000000】，正在派送途中', provider_code: '正在派送途中', stage: 'out_for_delivery', stage_source: 'carrier_map' },
    ]);
    expect(events.find((event) => event.description?.startsWith('快件离开【佛山'))).toMatchObject({ description: '快件离开【佛山官窑转运中心】，已在发往【肇庆四会新元大道店】的路上' });
    expect(events.find((event) => event.provider_code === '已收取快件')).toMatchObject({ description: '顺丰速运 已收取快件', stage: 'in_transit' });
    // The line haul's milestones keep their wall clocks; the warehouse's rows are UTC.
    expect(events.find((event) => event.provider_code === '清关完成')).toEqual({ local_time: '2026-01-05T13:00:00', location: 'CN',
      description: '清关完成，已交付末端派送', provider_code: '清关完成', stage: 'in_transit', stage_source: 'carrier_map' });
    expect(events.find((event) => event.provider_code === '始发港出发')).toMatchObject({ local_time: '2025-12-20T12:29:00', location: 'LAX, US' });
    expect(events.at(-1)).toEqual({ time: '2025-11-25T16:01:52Z', time_zone: 'UTC', time_zone_basis: 'carrier', location: 'City of Industry, CA',
      description: '收到包裹信息：等待交货至斑马', provider_code: '收到包裹信息', stage: 'registered', stage_source: 'carrier_map' });
    const text = JSON.stringify(result);
    for (const word of ['末段单号', '体验', '光伏', '期待', '最大的动力']) expect(text).not.toContain(word);
  });

  it('shows couriers, phones, a parcel point address, who signed and where the parcel was left, less empty advice and courtesies', () => {
    expect(zebraSentence('您的快件已派送成功（家门口），如有疑问请电联快递员【示例乙，电话：00000000000】。您的体验对于我们至关重要，我们一定用心倾听'))
      .toBe('您的快件已派送成功（家门口），如有疑问请电联快递员【示例乙，电话：00000000000】');
    expect(zebraSentence('快件到达 【示例店，地址：示例路1号一楼】')).toBe('快件到达【示例店，地址：示例路1号一楼】');
    expect(zebraSentence('快件交给示例甲（电话:00000000000），今日将为您派送')).toBe('快件交给示例甲（电话:00000000000），今日将为您派送');
    expect(zebraSentence('【示例市】日日顺小哥：【示例甲】【13800000000】正在为您派件，感谢您的耐心等待')).toBe('【示例市】日日顺小哥：【示例甲】【13800000000】正在为您派件');
    expect(zebraSentence('您的快件已由示例甲签收，如有疑问请电联快递员示例乙，电话：13800000000，感谢您使用示例快递'))
      .toBe('您的快件已由示例甲签收，如有疑问请电联快递员示例乙，电话：13800000000');
    expect(zebraSentence('已到达示例驿站，取件码1234')).toBe('已到达示例驿站');
    expect(zebraSigner('您的快件已妥收【本人签收，示例甲】')).toBe('示例甲');
    expect(zebraSigner('您的快件已由示例丰巢柜签收')).toBe('示例丰巢柜');
    expect(zebraSigner('您的快件已派送成功（家门口）')).toBeUndefined();
    const result = parseZebraReply(reply([['2026-12-07 12:00:00', '[示例市]快件交给【示例乙】，联系电话13800000000'], ['2026-12-07 10:00:00', '[示例市]您的快件已由示例甲签收']]), NUMBER, READ_AT);
    expect(result).toMatchObject({ status: 'delivered', signed_by: '示例甲', last_status_text: '快件交给【示例乙】，联系电话13800000000' });
  });

  it('reads the courier, where the parcel was left, and the point it waits at with its code', () => {
    const left = parseZebraReply(reply([['2026-12-07 12:00:00', '[示例市]您的快件已派送成功（家门口），如有疑问请电联快递员【示例乙，电话：13800000000】']]), NUMBER, READ_AT);
    expect(left).toMatchObject({ courier_name: '示例乙', courier_phone: '13800000000', delivery_note: '家门口' });
    expect(viewerText(left)).not.toMatch(/示例乙|13800000000|家门口/);
    const waiting = parseZebraReply(reply([['2026-12-07 12:00:00', '[示例市]快件已暂存至示例驿站（示例路1号），请凭取件码:12-3-4567领取']]), NUMBER, READ_AT);
    expect(waiting).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: '示例驿站\n示例路1号', pickup_code: '12-3-4567' });
    expect(viewerText(waiting)).not.toContain('12-3-4567');
  });

  it('stages a row by its words without asides, couriers, phones, a parcel point address, advice and courtesies', () => {
    expect(zebraWording('您的快件已派送成功（家门口），如有疑问请电联快递员【示例乙，电话：00000000000】。您的体验对于我们至关重要，我们一定用心倾听')).toBe('您的快件已派送成功');
    expect(zebraWording('快件到达【示例店】，快件交给【示例乙，联系电话：00000000000】，正在派送途中（如有任何问题可先联系我）')).toBe('快件到达【示例店】，正在派送途中');
    expect(zebraWording('快件到达 【示例店，地址：示例路1号一楼】')).toBe('快件到达【示例店】');
    // A courier named outside brackets, as Deppon's rows name one, goes with the clause that hands the parcel over.
    expect(zebraWording('快件交给示例甲（电话:00000000000），今日将为您派送')).toBe('今日将为您派送');
    expect(zebraWording('车辆正在长途运输中，车辆临近【荆州市】，距离下一站约【838】KM，请您放心')).toBe('车辆正在长途运输中，车辆临近【荆州市】，距离下一站约【838】KM');
    expect(zebraWording('我们正在为您的快件分配最合适的快递员，请您稍等。')).toBe('我们正在为您的快件分配最合适的快递员');
    expect(zebraWording('您的快件已妥收【本人签收，示例甲】，如有疑问请电联快递员【示例乙】')).toBe('您的快件已妥收');
    expect(zebraWording('您的快件已由示例甲签收')).toBe('您的快件已签收');
    expect(zebraWording('【示例市】日日顺小哥：【示例甲】【13800000000】正在为您派件，感谢您的耐心等待')).toBe('【示例市】日日顺小哥正在为您派件');
    expect(zebraWording('货物已到达网点,服务电话:13800000000')).toBe('货物已到达网点');
    expect(zebraWording('您的快件已由本人签收')).toBe('您的快件已由本人签收');
    expect(zebraWording('您的快件已由示例丰巢柜签收')).toBe('您的快件已由示例丰巢柜签收');
    expect(zebraWording('正在办理清关手续.具体问题请聯繫示例甲')).toBe('正在办理清关手续');
    expect(zebraStage(undefined, '快件到达【示例店】')).toMatchObject({ stage: 'in_transit' });
    expect(zebraStage('包裹已送达', '包裹已送达')).toEqual({ stage: 'delivered', source: 'carrier_map' });
  });

  it('keeps a clock that would date a row after the lookup as a wall clock, and the page order', () => {
    const result = parseZebraReply(reply([['2026-12-09 09:00:00.5', '[] 包裹已送达'], ['2026-12-07 10:00:00', '[示例市]快件到达【示例店】']]), NUMBER, READ_AT);
    expect(result.events).toEqual([
      { local_time: '2026-12-09T09:00:00', description: '包裹已送达', provider_code: '包裹已送达', stage: 'delivered', stage_source: 'carrier_map' },
      { time: '2026-12-07T10:00:00+08:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'place', local_time: '2026-12-07T10:00:00', location: '示例市',
        description: '快件到达【示例店】', stage: 'in_transit', stage_source: 'wording:language' },
    ]);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-12-09T09:00:00' });
    expect(result.delivery_carrier).toBeUndefined();
  });

  it('reads its not-found answer as such, another number as inconclusive, a bot check as such and other replies as schema errors', () => {
    expect(() => parseZebraReply(missing.replaceAll('FWREZ00000000', NUMBER), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseZebraReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseZebraReply(reply([]), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseZebraReply(reply([['2026-01-08', '[] 包裹已送达']]), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseZebraReply('<title>Just a moment...</title>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseZebraReply('<html></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('takes 6 to 30 letters and digits without spaces or hyphens', () => {
    expect(normalizeZebraNumber(' revez 1619-3021 ')).toBe(NUMBER);
    for (const bad of ['REVEZ', 'RE12', 'A'.repeat(31), 'REVEZ16193021/1']) expect(() => normalizeZebraNumber(bad)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });
});

describe('360 Zebra tracker', () => {
  const tracker = (answer: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), init?.method, init?.body]).toEqual([zebraLookup(NUMBER), 'POST', '']);
      return answer();
    });
    return { fetcher, tracker: new ZebraTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the tracking page does and reads its answers', async () => {
    expect(zebraLookup(NUMBER)).toBe(`https://www.360zebra.com/Tracking/TrackingStatus?trackingNbrs=${NUMBER}`);
    await expect(tracker(html(delivered)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(html(missing.replaceAll('FWREZ00000000', NUMBER))).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(html(delivered));
    await expect(adapter(environment(fetcher)).track({ number: NUMBER })).resolves.toMatchObject({ status: 'delivered' });
  });

  it('recognizes a number with rows and not one it does not know', async () => {
    await expect(adapter(environment(tracker(html(delivered)).fetcher)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = tracker(html(missing.replaceAll('FWREZ00000000', NUMBER))).fetcher;
    await expect(adapter(environment(unknown)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads refusals, limits and other statuses as such', async () => {
    await expect(tracker(html('', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(html('', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(html('', 302)).tracker.fetch(NUMBER, { budgetMs: 2_000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('asks nothing for a number the page would not search', async () => {
    const { fetcher, tracker: zebra } = tracker(html(delivered));
    await expect(zebra.fetch('RE12')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

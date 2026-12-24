import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, normalizeYfhexNumber, parseYfhexReply, yfhexCode, yfhexLookup, yfhexSentence, yfhexStage, YfhexTracker, yfhexWording } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const fedex = fixture('fedex.json');
const line = fixture('line.json');
const freight = fixture('freight.json');
const NUMBER = '261045569699';
const READ_AT = Date.parse('2026-12-08T00:00:00Z');
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const rows = (entries: readonly (readonly [string, string, string?])[], number = NUMBER) => JSON.stringify(entries.map(([time, step, place]) => (
  { AgentName: '', FirstBillID: number, FlowStep: step, ProcessNotes: place ?? '', ProcessTime: time, URLAddress: '' })));

describe('YFHEX replies', () => {
  it("reads a FedEx route's rows by their instants, FedEx's on the offsets they state and YFHEX's on China's clock", () => {
    const result = parseYfhexReply(fedex, NUMBER, READ_AT);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: '已送达', last_status_text: '已送达',
      last_update: '2026-04-16T15:46:00+09:00', delivered_at: '2026-04-16T15:46:00+09:00',
      delivery_carrier: 'fedex', delivery_tracking_number: '870000000000' });
    expect(result.last_update_local).toBeUndefined();
    const events = result.events!;
    expect(events).toHaveLength(23);
    expect(events[0]).toEqual({ time: '2026-04-16T15:46:00+09:00', location: 'BUSAN KR', description: '已送达', provider_code: '已送达',
      stage: 'delivered', stage_source: 'carrier_map' });
    expect(events[1]).toMatchObject({ description: '已装上 FedEx 车辆等待递送', stage: 'out_for_delivery' });
    expect(events.find((event) => event.provider_code === '完成国际快递发货')).toEqual({ time: '2026-04-15T17:30:37+08:00',
      time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier', local_time: '2026-04-15T17:30:37',
      description: '快件在【中山站】完成国际快递发货', provider_code: '完成国际快递发货', stage: 'in_transit', stage_source: 'carrier_map' });
    // FedEx's label, stated on US Central time, came the morning after the station's scans in China.
    expect(events.slice(-7).map((event) => event.description)).toEqual(['已收取', '货件信息已发送给 FedEx',
      '快件在【东莞虎门分拨中心】正发往【中山站】', '快件在【东莞虎门分拨中心】已进行【装车】扫描',
      '快件到达【东莞虎门分拨中心】上一站是【白云站】', '快件在【白云站】正发往【东莞虎门分拨中心】', '【白云站】已收件']);
    expect(events.at(-6)).toMatchObject({ time: '2026-04-14T20:00:58-05:00' });
    expect(events.at(-1)).toMatchObject({ stage: 'accepted' });
    const text = JSON.stringify(result.events);
    for (const word of ['示例', '扫描员', '中转单号', '000000', 'Timezone']) expect(text).not.toContain(word);
  });

  it("reads a line's rows on the offsets they state in hours, with the postcode as a part of its own", () => {
    const result = parseYfhexReply(line, '262265267342', READ_AT);
    expect(result).toMatchObject({ status: 'delivered', provider_code: '派送成功', last_update: '2026-08-27T13:51:20+08:00',
      delivered_at: '2026-08-27T13:51:20+08:00' });
    // Its line partner is named only as other: the number it was handed over under is given alone.
    expect(result.delivery_carrier).toBeUndefined();
    expect(result.delivery_tracking_number).toBe('870000000000');
    const events = result.events!;
    expect(events).toHaveLength(20);
    expect(events.slice(1, 3)).toEqual([
      { time: '2026-08-20T16:21:00-06:00', location: 'GUADALAJARA JA MX, 00000', description: '抵达目的地机场', provider_code: '抵达目的地机场',
        stage: 'in_transit', stage_source: 'carrier_map' },
      { time: '2026-08-20T14:26:00-05:00', location: 'MEMPHIS TN US, 00000', description: '下一站，目的地机场', provider_code: '下一站，目的地机场',
        stage: 'in_transit', stage_source: 'carrier_map' },
    ]);
    expect(events[0]!.location).toBe('SAN FRANCISCO DE LOS ROMO MX, 00000');
    expect(events.filter((event) => event.location === 'TSUEN WAN HK')).toHaveLength(3);
    expect(events.find((event) => event.location === 'SENNAN-SHI JP, 00000')).toMatchObject({ time: '2026-08-19T03:53:00+09:00' });
    expect(events.find((event) => event.provider_code === '收货扫描')).toMatchObject({ location: '深圳站点 CN', stage: 'accepted' });
    expect(events.find((event) => event.provider_code === '预报成功')).toMatchObject({ stage: 'registered' });
  });

  it("reads a domestic courier's rows with who took the parcel, the courier and the phones, without advertising", () => {
    const result = parseYfhexReply(freight, '8128239685', READ_AT);
    expect(result).toMatchObject({ status: 'delivered', provider_code: '已签收', signed_by: '示例甲', courier_name: '示例乙',
      last_status_text: '您的快件已被【示例甲】【签收】，如有疑问建议您优先联系业务员【示例乙】，可更直接的为您处理，如遇联系不上或问题未解决，可联系【000000000000】或官方热线00000',
      last_update: '2026-10-30T16:32:43+08:00', last_update_local: '2026-10-30T16:32:43' });
    expect(result.events!.map((event) => event.description)).toEqual([result.last_status_text,
      '【深圳布吉二部】的业务员【示例乙】正在派送中，如有问题可优先联系业务员，致电【000000000000】，或官方热线00000，我们尽全力为您解决',
      '【深圳布吉二部】已进行【问题】扫描，原因是【客户要求上楼,与开单不符】，物流问题致电（000000000000），或官方热线00000',
      '快件已到达【深圳布吉二部】，物流问题致电（000000000000），或官方热线00000',
      '货物在【深圳分拨中心】扫描，正发往【深圳布吉二部】', '货物在深圳分拨中心装车下一站深圳布吉二部', '快件已到达【深圳分拨中心】',
      '车辆已到达【深圳分拨中心】', '货物在【东莞分拨中心】扫描，正发往【深圳分拨中心】', '货物在东莞分拨中心装车下一站深圳分拨中心',
      '快件已到达【东莞分拨中心】', '货物在大朗毛纱服装装车下一站东莞分拨中心', '快件在【黄江站】完成转运', '【黄江站】已收件',
      '快运【大朗毛纱服装】已揽收，物流问题致电（000000000000），或官方热线00000']);
    expect(result.events![2]).toMatchObject({ provider_code: '【问题】扫描', stage: 'exception', location: '深圳布吉二部' });
    const text = JSON.stringify(result);
    for (const word of ['示例丙', '示例丁', '微信', '备注', '感谢']) expect(text).not.toContain(word);
    // The hotline and the branch's line are nobody's.
    expect(result).not.toHaveProperty('courier_phone');
    expect(viewerText(result)).not.toMatch(/示例[甲乙]/);
    const onRound = parseYfhexReply(rows([['2026-10-30 09:00:00', '【示例站】的业务员 【示例乙 13800000000】正在派送中，物流问题致电（01000000000）'],
      ['2026-10-29 09:00:00', '【示例站】的【示例甲】已收件,扫描员是【示例丙】']]), NUMBER, READ_AT);
    expect(onRound).toMatchObject({ current_stage: 'out_for_delivery', courier_name: '示例乙', courier_phone: '13800000000' });
    expect(viewerText(onRound)).not.toMatch(/示例乙|13800000000/);
  });

  it('shows the courier and a note, and leaves out scanners, collectors, the transfer number and an empty note', () => {
    expect(yfhexSentence('【示例站】的业务员 【示例乙 00000000000】正在派送中，猜您比较着急已在为您加急派送')).toBe('【示例站】的业务员【示例乙 00000000000】正在派送中');
    expect(yfhexSentence('【示例站】已进行【问题】扫描，原因是【客户不在】，备注【放门卫】')).toBe('【示例站】已进行【问题】扫描，原因是【客户不在】，备注【放门卫】');
    expect(yfhexSentence('【示例站】已进行【问题】扫描，备注【/】')).toBe('【示例站】已进行【问题】扫描');
    expect(yfhexSentence('【示例站】的【示例甲】已收件,扫描员是【示例乙】')).toBe('【示例站】已收件');
    expect(yfhexSentence('快件在【示例站】由【示例甲】已进行【装车】扫描')).toBe('快件在【示例站】已进行【装车】扫描');
    expect(yfhexSentence('快件在【示例站】完成国际快递发货,中转单号:【870000000000】')).toBe('快件在【示例站】完成国际快递发货');
  });

  it('reads the stage from the words without scanners, collectors, couriers, the signatory, the transfer number and the clauses around them', () => {
    expect(yfhexWording('您的快件已被【示例甲】【签收】，如有疑问建议您优先联系业务员【示例乙】，可更直接的为您处理')).toBe('您的快件已签收');
    expect(yfhexWording('【示例站】的业务员 【示例乙 00000000000】正在派送中，猜您比较着急已在为您加急派送')).toBe('【示例站】正在派送中');
    expect(yfhexWording('【示例站】的【示例甲】已收件,扫描员是【示例乙】')).toBe('【示例站】已收件');
    expect(yfhexWording('快件在【示例站】由【示例甲】已进行【装车】扫描')).toBe('快件在【示例站】已进行【装车】扫描');
    expect(yfhexWording('快件在【示例站】完成国际快递发货,中转单号:【870000000000】')).toBe('快件在【示例站】完成国际快递发货');
    expect(yfhexCode('快件到达【示例站】上一站是【示例中心】')).toBe('上一站是');
    expect(yfhexStage(undefined, '快件已到达【示例站】')).toMatchObject({ stage: 'in_transit' });
    expect(yfhexStage('已簽收', '已簽收')).toEqual({ stage: 'delivered', source: 'carrier_map' });
  });

  it("reads a relayed Taiwanese row without its repeated clock, and keeps a clock after the lookup as a wall clock", () => {
    expect(parseYfhexReply(rows([['2022-05-26 18:15:54', '\r2022-05-26 18:15:54 已簽收']]), NUMBER, READ_AT).events).toEqual([
      { time: '2022-05-26T18:15:54+08:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier', local_time: '2022-05-26T18:15:54',
        description: '已簽收', provider_code: '已簽收', stage: 'delivered', stage_source: 'carrier_map' }]);
    const ahead = parseYfhexReply(rows([['2026-12-09 09:00:00', '已送达(Timezone:+09:00)', 'BUSAN KR 00000']]), NUMBER, READ_AT);
    expect(ahead.events).toEqual([{ local_time: '2026-12-09T09:00:00', location: 'BUSAN KR, 00000', description: '已送达', provider_code: '已送达',
      stage: 'delivered', stage_source: 'carrier_map' }]);
    expect(ahead).toMatchObject({ last_update: null, last_update_local: '2026-12-09T09:00:00' });
    expect(ahead.delivered_at).toBeUndefined();
  });

  it('reads an empty list as inconclusive, another number as inconclusive, a bot check as such and other replies as schema errors', () => {
    expect(() => parseYfhexReply('[]', NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'express_not_found' }));
    expect(() => parseYfhexReply(rows([['2026-04-16 15:46:00', '已送达']], '261000000000'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYfhexReply(rows([['2026-04-16', '已送达']]), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYfhexReply('<title>Just a moment...</title>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['{}', '<html></html>', '[1]']) expect(() => parseYfhexReply(body, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('takes 6 to 30 letters and digits without spaces or hyphens', () => {
    expect(normalizeYfhexNumber(' 2610 4556-9699 ')).toBe(NUMBER);
    for (const bad of ['12345', 'ABCDEFG', '1'.repeat(31), '261045569699/1']) expect(() => normalizeYfhexNumber(bad)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });
});

describe('YFHEX tracker', () => {
  const tracker = (answer: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), init?.method]).toEqual([yfhexLookup(NUMBER), 'GET']);
      return answer();
    });
    return { fetcher, tracker: new YfhexTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the express lookup as the home page does and reads its answers', async () => {
    expect(yfhexLookup(NUMBER)).toBe(`https://api.yfhex.com:8443/getTracking?firstbillid=${NUMBER}`);
    await expect(tracker(json(fedex)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json('[]')).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'express_not_found' });
    const { fetcher } = tracker(json(fedex));
    await expect(adapter(environment(fetcher)).track({ number: NUMBER })).resolves.toMatchObject({ status: 'delivered' });
  });

  it('reads refusals, limits and other statuses as such', async () => {
    await expect(tracker(json('', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('', 302)).tracker.fetch(NUMBER, { budgetMs: 2_000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('asks nothing for a number the lookup would not search', async () => {
    const { fetcher, tracker: yfhex } = tracker(json(fedex));
    await expect(yfhex.fetch('12345')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

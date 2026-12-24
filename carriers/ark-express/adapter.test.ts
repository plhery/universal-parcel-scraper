import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, arkLookup, arkStage, ArkTracker, arkWording, normalizeArkNumber, parseArkPage } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const waiting = fixture('delivered-to-parcel-point.html');
const missing = fixture('not-found.html');
const NUMBER = 'AS2611101148472';
const html = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const page = (rows: readonly (readonly [string, string, string])[], number = NUMBER) => `<ul class="m-list4">
<li class="on"><a class="inner"><em>订单号：</em><span>${number}</span></a></li></ul>
<div class="m-row7 on" id="tracks0"><table class="m-table1"><tr><th class="col1"><span>时间</span></th></tr>
${rows.map(([clock, text, place]) => `<tr class=""><td><i class="yes"></i><span>${clock}</span></td><td><span>${text}</span></td><td><span>${place}</span></td></tr>`).join('\n')}
<tr><td></td><td></td><td></td></tr></table></div>`;

describe('ARK Express pages', () => {
  it("reads the public sample's rows newest first, cut to what happened, and who has the parcel from the head and the whole sentences", () => {
    const result = parseArkPage(waiting, NUMBER);
    expect(result.events!.map(({ local_time, description, provider_code, location, stage, stage_source }) =>
      [local_time, description, provider_code ?? null, location ?? null, stage ?? null, stage_source ?? null])).toEqual([
      ['2026-11-27T21:13:00', '【代收点】由于您长时间未能取件，包裹将继续由【示例快递驿站】为您代为保管，请您及时取件', '代为保管', null, 'ready_for_pickup', 'carrier_map'],
      ['2026-11-23T15:13:00', '【代收点】您的快件已暂存至示例快递驿站，请及时领取签收', '已暂存', null, 'ready_for_pickup', 'carrier_map'],
      ['2026-11-23T15:02:00', '【烟台市】山东烟台福山区公司 正在为您派送', '正在为您派送', '烟台市', 'out_for_delivery', 'carrier_map'],
      ['2026-11-23T12:36:00', '【烟台市】已到达 山东烟台福山区公司', '已到达', '烟台市', 'in_transit', 'carrier_map'],
      ['2026-11-23T03:10:00', '【潍坊市】已离开 山东潍坊分拨交付中心；发往 山东烟台福山区公司', '已离开', '潍坊市', 'in_transit', 'carrier_map'],
      ['2026-11-23T03:06:00', '【潍坊市】已到达 山东潍坊分拨交付中心', '已到达', '潍坊市', 'in_transit', 'carrier_map'],
      ['2026-11-22T21:12:00', '【济南市】已离开 山东济南分拨交付中心；发往 山东潍坊分拨交付中心。因运输距离较远，预计将在【11月23日上午】到达潍坊市，请您放心', '已离开', '济南市', 'in_transit', 'carrier_map'],
      ['2026-11-22T17:32:00', '【济南市】已到达 山东济南分拨交付中心', '已到达', '济南市', 'in_transit', 'carrier_map'],
      ['2026-11-21T21:36:00', '正在长途运输中，车辆临近【永州市】，距离下一站 【山东济南分拨交付中心】 约【1545】公里', '长途运输中', null, 'in_transit', 'carrier_map'],
      ['2026-11-20T22:17:00', '【澄迈县】已离开 海南海口分拨交付中心；发往 山东济南分拨交付中心。因运输距离较远，预计将在【11月23日上午】到达济南市，请您放心', '已离开', '澄迈县', 'in_transit', 'carrier_map'],
      ['2026-11-20T22:16:00', '【澄迈县】已到达 海南海口分拨交付中心', '已到达', '澄迈县', 'in_transit', 'carrier_map'],
      ['2026-11-20T22:11:00', '【海口市】已离开 海南海口秀英区药谷公司；发往 海南海口分拨交付中心', '已离开', '海口市', 'in_transit', 'carrier_map'],
      ['2026-11-20T15:18:00', '【海口市】海南海口秀英区药谷公司 已揽收', '已揽收', '海口市', 'in_transit', 'carrier_map'],
      ['2026-11-20T08:42:00', '清关进行中-Customs Status Updated', '清关进行中', '海关监管仓-China', 'customs', 'carrier_map'],
      ['2026-11-17T12:02:00', '航班抵达，理货完毕，进入海关监管仓开始清关-Processed for Clearance', '开始清关', '海关监管仓-China', 'customs', 'carrier_map'],
      ['2026-11-15T09:34:00', '航班起飞前往中国-Departed Facility', '航班起飞', '国际机场出口区-Australia', 'in_transit', 'carrier_map'],
      ['2026-11-13T13:03:00', '抵达机场，等候X RAY安全检查-Scanned in Airport', '抵达机场', '国际机场安检中心-Australia', 'in_transit', 'carrier_map'],
      ['2026-11-12T12:16:00', '运单信息已向海关预申报-Decalred to Customs', '已向海关预申报', '方舟速递处理中心-Australia', 'in_transit', 'carrier_map'],
      ['2026-11-12T00:10:00', '包裹进入方舟速递处理中心-Parcel in', '进入方舟速递处理中心', '澳大利亚-Australia', 'accepted', 'carrier_map'],
      ['2026-11-11T08:31:00', 'Parcel information lodged', 'Parcel information lodged', '方舟国际-ARK Express', 'registered', 'carrier_map'],
    ]);
    expect(result).toEqual({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map', provider_code: '代为保管',
      last_status_text: '【代收点】由于您长时间未能取件，包裹将继续由【示例快递驿站】为您代为保管，请您及时取件', last_update: null,
      last_update_local: '2026-11-27T21:13:00', expected_delivery: null, receiver_name: '**例', courier_name: '示例乙',
      pickup_point: '示例快递驿站\n示例路1号', delivery_carrier: 'yunda', delivery_tracking_number: '0000000000000', events: result.events });
    expect(JSON.stringify(result.events)).not.toMatch(/示例[甲乙]|示例路|\*\*例|\d{5,}|送达/u);
    expect(viewerText(result)).not.toMatch(/示例乙|\*\*例|10000000000/);
    // The letter of the name the page hides, and ARK's own state, stay out.
    expect(JSON.stringify(result)).not.toMatch(/示\*|送达/u);
  });

  it('names who signed for a delivered parcel from the head, and the courier who takes the number only when one does', () => {
    const head = (signer: string, onward: string) => `<li><div class="left"><p>签收人：</p></div><div class="right"><span>${signer}</span></div></li>
<li><div class="left"><p>国内转运单号：</p></div><div class="right"><span id='zinvoiceAll' style="display:none">${onward}</span></div></li>`;
    const answer = (rows: Parameters<typeof page>[0], signer: string, onward: string) =>
      parseArkPage(page(rows).replace('id="tracks0">', `id="tracks0">${head(signer, onward)}`), NUMBER);
    const round = ['2026-11-23 15:02', '【示例市】示例公司 快递员 示例乙(13800000000) 正在为您派送', ''] as const;
    const signed = answer([round, ['2026-11-23 18:00', '【示例市】您的快件已签收', '']], '示例甲', 'A1000000000000');
    expect(signed).toMatchObject({ current_stage: 'delivered', signed_by: '示例甲', courier_name: '示例乙', delivery_tracking_number: 'A1000000000000' });
    expect(signed).not.toHaveProperty('delivery_carrier');
    expect(viewerText(signed)).not.toMatch(/示例[甲乙]|13800000000/);
    const waiting = answer([round], '示例甲', NUMBER);
    expect(waiting).toMatchObject({ current_stage: 'out_for_delivery', courier_name: '示例乙' });
    for (const field of ['signed_by', 'delivery_tracking_number']) expect(waiting).not.toHaveProperty(field);
  });

  it('takes out asides, couriers, phones, addresses and advice, and keeps places without phones', () => {
    expect(arkWording('【示例市】示例公司-示例(13800000000) 已揽收（如遇问题拨打专属电话：0000-0000000）')).toBe('【示例市】示例公司 已揽收');
    expect(arkWording('【代收点】您的快件已暂存至示例驿站，地址：示例路1号，请及时领取签收，请电联站点：13800000000')).toBe('【代收点】您的快件已暂存至示例驿站，请及时领取签收');
    expect(arkWording('请您及时取件。有问题请联系业务员示例(13800000000)，投诉电话：0000-00000000')).toBe('请您及时取件');
    const result = parseArkPage(page([['2026-11-23 12:36', '已到达 示例公司', '示例公司[0000-0000000]'], ['2026-11-23 12:36', '示例通知', '示例公司(0000-0000000)'],
      ['2026-11-24 08:00', '电话13800000000', '']]), NUMBER);
    expect(result.events!.map(({ local_time, description, location }) => [local_time, description, location ?? null])).toEqual([
      ['2026-11-23T12:36:00', '示例通知', '示例公司'], ['2026-11-23T12:36:00', '已到达 示例公司', '示例公司'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: '示例通知' });
    expect(arkStage(undefined, '示例通知')).toBeNull();
  });

  it('reads the missing-or-busy notice as inconclusive, another order as such, a bot check as such and other pages as schema errors', () => {
    expect(() => parseArkPage(missing, 'AS0000000000000')).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    expect(() => parseArkPage(waiting, 'AS2611101148473')).toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringContaining('another order') }));
    expect(() => parseArkPage('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', page([]), page([['2026-02-30 10:00', '清关进行中', '']]), page([['2026-11-23 12:36', '电话13800000000', '']]),
      page(Array.from({ length: 301 }, () => ['2026-11-23 12:36', '清关进行中', ''] as const))]) {
      expect(() => parseArkPage(body, NUMBER), body.slice(-120)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 30 letters and digits without spaces or hyphens', () => {
    expect(normalizeArkNumber(' as2611-1011 48472 ')).toBe(NUMBER);
    for (const other of ['AS26', 'ABCDEFGH', '1'.repeat(31)]) {
      expect(() => normalizeArkNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('ARK Express tracker', () => {
  const tracker = (answer: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), init?.method]).toEqual([arkLookup(NUMBER), 'GET']);
      return answer();
    });
    return { fetcher, tracker: new ArkTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the order search for the number and reads its answers', async () => {
    expect(arkLookup(NUMBER)).toBe(`http://www.arkexpress.com.au/searchOrder?orderNo=${NUMBER}`);
    await expect(tracker(html(waiting)).tracker.fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'ready_for_pickup' });
    await expect(tracker(html(missing.replaceAll('AS0000000000000', NUMBER))).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    const { fetcher } = tracker(html(waiting));
    await expect(adapter(environment(fetcher)).track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'ready_for_pickup' });
  });

  it('recognizes an order the search shows rows for and not one it reports missing', async () => {
    await expect(adapter(environment(tracker(html(waiting)).fetcher)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const missed = tracker(html(missing.replaceAll('AS0000000000000', NUMBER))).fetcher;
    await expect(adapter(environment(missed)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads refusals, limits and other statuses as such', async () => {
    await expect(tracker(html('', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(html('', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(html('', 302)).tracker.fetch(NUMBER, { budgetMs: 2_000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('asks nothing for a number the search would not take', async () => {
    const { fetcher, tracker: ark } = tracker(html(waiting));
    await expect(ark.fetch('AS26')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

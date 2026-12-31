import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, normalizeXdNumber, parseXdPage, XD_PAGE, xdFormState, xdStage, XdTracker, xdWording } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const delivered = fixture('delivered-to-parcel-point.html');
const missing = fixture('not-found.html');
const NUMBER = 'XD91923014AU';
const FORM = `<form method="post" action="./Express.aspx" id="form1">
<input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="/wEPDwUKLTEyMzQ1Njc4OWRk+示例=" />
<input type="hidden" name="__VIEWSTATEGENERATOR" id="__VIEWSTATEGENERATOR" value="1F770116" />
<input type="hidden" name="__EVENTVALIDATION" id="__EVENTVALIDATION" value="/wEdAAOexample&#43;==" />
<input name="txtNo" type="text" id="txtNo" /><input type="submit" name="btnSearch" value="查询" id="btnSearch" /></form>`;
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const page = (rows: readonly (readonly [string, string])[], number = NUMBER) => `<div class="yes-express"><table><tr><td>
<div class="express-id" id="a1">${number}</div></td></tr></table><div class="express-list"><ul>
${rows.map(([clock, text]) => `<li><dd><i class="iconfont icon-radiobox"></i></dd><dd class="express-list-time">${clock}</dd><dd style='width: 70%;'>${text}</dd></li>`).join('\n')}
</ul></div></div>`;

describe('XD Express pages', () => {
  it("reads the public sample's rows newest first, without couriers, phones or the parcel point's address in the words", () => {
    const result = parseXdPage(delivered, NUMBER);
    expect(result.events!.map(({ local_time, description, provider_code, location, stage, stage_source }) =>
      [local_time, description, provider_code ?? null, location ?? null, stage ?? null, stage_source ?? null])).toEqual([
      ['2026-11-21T09:09:00', '【代收点】您的快件已投递，收件人凭取件码在【粮贸大厦韵达快递超市】领取', '已投递', null, 'ready_for_pickup', 'carrier_map'],
      ['2026-11-20T17:26:00', '【代收点】您的快件已暂存至粮贸大厦韵达快递超市，请及时领取签收', '已暂存', null, 'ready_for_pickup', 'carrier_map'],
      ['2026-11-20T14:50:00', '【上饶市】江西余干县公司粮贸大厦便民寄存点分部 正在为您派送', '正在为您派送', '上饶市', 'out_for_delivery', 'carrier_map'],
      ['2026-11-20T14:49:00', '【上饶市】已离开 江西余干县公司；发往 江西余干县公司粮贸大厦便民寄存点分部', '已离开', '上饶市', 'in_transit', 'carrier_map'],
      ['2026-11-20T06:22:00', '【南昌市】已离开 江西南昌分拨交付中心；发往 江西上饶余干网格仓', '已离开', '南昌市', 'in_transit', 'carrier_map'],
      ['2026-11-20T06:19:00', '【南昌市】已到达 江西南昌分拨交付中心', '已到达', '南昌市', 'in_transit', 'carrier_map'],
      ['2026-11-18T19:26:00', '【呼和浩特市】已离开 内蒙古呼和浩特分拨交付中心；发往 江西南昌分拨交付中心', '已离开', '呼和浩特市', 'in_transit', 'carrier_map'],
      ['2026-11-18T19:25:00', '【呼和浩特市】已到达 内蒙古呼和浩特分拨交付中心', '已到达', '呼和浩特市', 'in_transit', 'carrier_map'],
      ['2026-11-18T12:58:00', '【呼和浩特市】内蒙呼和浩特赛罕区韵诚公司 已揽收', '已揽收', '呼和浩特市', 'in_transit', 'carrier_map'],
      ['2026-11-18T10:16:00', '清关完毕', '清关完毕', null, 'in_transit', 'carrier_map'],
      ['2026-11-12T10:06:00', '清关中', '清关中', null, 'customs', 'carrier_map'],
      ['2026-11-11T18:02:00', '您的包裹已抵达中国', '已抵达中国', null, 'in_transit', 'carrier_map'],
      ['2026-11-09T22:38:00', '澳洲海关安检完毕，航班已飞往中国', '航班已飞往', null, 'in_transit', 'carrier_map'],
      ['2026-11-08T17:34:00', '您的包裹已进入澳洲海关进行安检，即将发往中国', '海关进行安检', null, 'in_transit', 'carrier_map'],
      ['2026-11-05T17:01:00', '您的包裹正在仓库等待分拣', '等待分拣', null, 'in_transit', 'carrier_map'],
      ['2026-11-05T10:32:00', '收件人身份证信息与订单信息匹配成功', '身份证信息', null, 'in_transit', 'carrier_map'],
      ['2026-11-05T10:14:00', '司机收件成功，进入迅达快递澳大利亚分拣中心', '司机收件成功', null, 'accepted', 'carrier_map'],
      ['2026-11-03T09:22:00', '电子运单已创建成功，迅达快递已顺利接收订单信息，等待司机揽收', '运单已创建', null, 'registered', 'carrier_map'],
    ]);
    expect(result).toEqual({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map', provider_code: '已投递',
      last_status_text: '【代收点】您的快件已投递，收件人凭取件码在【粮贸大厦韵达快递超市】领取', last_update: null, last_update_local: '2026-11-21T09:09:00',
      expected_delivery: null, delivery_tracking_number: '7790085758048', origin_country: 'AU', destination_country: 'CN', receiver_address: '上饶市',
      courier_name: '示例乙', pickup_point: '粮贸大厦韵达快递超市\n示例路1号（韵达快递）', events: result.events });
    expect(viewerText(result)).not.toMatch(/示例乙|1\d{10}|上饶市/u);
  });

  it('reads the courier with their phone, the signer, the parcel point and its code from the whole sentence', () => {
    const round = ['2026-11-20 14:50', '【示例市】示例分部 快递员 示例甲(13800000000) 正在为您派送'] as const;
    const signed = parseXdPage(page([round, ['2026-11-20 18:00', '已签收，签收人：示例丙，如有疑问请电联：13900000000']]), NUMBER);
    expect(signed).toMatchObject({ current_stage: 'delivered', courier_name: '示例甲', courier_phone: '13800000000', signed_by: '示例丙' });
    expect(viewerText(signed)).not.toMatch(/示例[甲丙]|1[38]\d{9}/u);
    const waiting = parseXdPage(page([['2026-11-20 18:00', '【代收点】您的快件已暂存至示例超市，取件码：1-2-3456，请及时领取签收']]), NUMBER);
    expect(waiting).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: '示例超市', pickup_code: '1-2-3456' });
    expect(viewerText(waiting)).not.toContain('1-2-3456');
    const bare = parseXdPage(page([['2026-11-05 10:14', '司机收件成功']]), NUMBER);
    for (const field of ['courier_name', 'courier_phone', 'signed_by', 'pickup_point', 'pickup_code', 'delivery_tracking_number', 'origin_country', 'destination_country', 'receiver_address']) {
      expect(bare).not.toHaveProperty(field);
    }
  });

  it('takes out asides, couriers, phones and advice', () => {
    expect(xdWording('【示例市】示例公司-示例(13800000000) 已揽收（如遇问题拨打专属电话：0000-0000000）')).toBe('【示例市】示例公司 已揽收');
    expect(xdWording('【示例市】示例分部 快递员 示例 正在为您派送【95126为快递员外呼专属号码】')).toBe('【示例市】示例分部 正在为您派送');
    expect(xdWording('已签收，签收人：示例，如有疑问请电联：13800000000')).toBe('已签收');
    expect(xdStage(undefined, '示例通知')).toBeNull();
    expect(xdStage(undefined, '快件已签收')).toMatchObject({ stage: 'delivered' });
  });

  it('orders rows on one clock as they came and skips rows left without wording', () => {
    const result = parseXdPage(page([['2026-11-05 10:14', '司机收件成功'], ['2026-11-05 10:14', '示例通知'], ['2026-11-06 08:00', '电话13800000000']]), NUMBER);
    expect(result.events!.map(({ local_time, description }) => [local_time, description])).toEqual([
      ['2026-11-05T10:14:00', '示例通知'], ['2026-11-05T10:14:00', '司机收件成功'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_status_text: '示例通知' });
  });

  it('reads the empty block as not found, another waybill as inconclusive, a bot check as such and other pages as schema errors', () => {
    expect(() => parseXdPage(missing, 'XD00000000AU')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseXdPage(delivered, 'XD91923015AU')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseXdPage('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of [FORM, page([]), page([['2026-02-30 10:00', '清关中']]), page([['2026-11-05 10:14', '电话13800000000']]),
      page(Array.from({ length: 301 }, () => ['2026-11-05 10:14', '清关中'] as const))]) {
      expect(() => parseXdPage(body, NUMBER), body.slice(-120)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 30 letters and digits without spaces or hyphens', () => {
    expect(normalizeXdNumber(' xd9192-3014 au ')).toBe(NUMBER);
    for (const other of ['XD91', 'ABCDEFGH', '1'.repeat(31)]) {
      expect(() => normalizeXdNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('XD Express tracker', () => {
  const tracker = (answers: readonly (() => Response)[]) => {
    let call = 0;
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe(XD_PAGE);
      if (call % 2 === 1) {
        expect(init?.method).toBe('POST');
        const body = new URLSearchParams(String(init?.body));
        expect(Object.fromEntries(body)).toEqual({ __VIEWSTATE: '/wEPDwUKLTEyMzQ1Njc4OWRk+示例=', __VIEWSTATEGENERATOR: '1F770116',
          __EVENTVALIDATION: '/wEdAAOexample+==', txtNo: NUMBER, btnSearch: '查询' });
      } else expect(init?.method).toBe('GET');
      return answers[Math.min(call++, answers.length - 1)]!();
    });
    return { fetcher, tracker: new XdTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('reads the form, posts the number back with its state and reads the answers', async () => {
    expect(xdFormState(FORM)).toEqual({ __VIEWSTATE: '/wEPDwUKLTEyMzQ1Njc4OWRk+示例=', __VIEWSTATEGENERATOR: '1F770116', __EVENTVALIDATION: '/wEdAAOexample+==' });
    await expect(tracker([() => html(FORM), () => html(delivered)]).tracker.fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'ready_for_pickup' });
    await expect(tracker([() => html(FORM), () => html(missing.replaceAll('XD00000000AU', NUMBER))]).tracker.fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker([() => html(FORM), () => html(delivered)]);
    await expect(adapter(environment(fetcher)).track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('recognizes a waybill the page shows rows for and not one it has no rows for', async () => {
    const known = tracker([() => html(FORM), () => html(delivered)]).fetcher;
    await expect(adapter(environment(known)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = tracker([() => html(FORM), () => html(missing.replaceAll('XD00000000AU', NUMBER))]).fetcher;
    await expect(adapter(environment(unknown)).recognize!(NUMBER)).resolves.toEqual({ known: false });
    const other = tracker([() => html(FORM)]).fetcher;
    await expect(adapter(environment(other)).recognize!('XD91')).resolves.toEqual({ known: false });
    expect(other).not.toHaveBeenCalled();
  });

  it('reads refusals, limits, other statuses and a page without its form as such', async () => {
    await expect(tracker([() => html('', 429)]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker([() => html(FORM), () => html('', 403)]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker([() => html('', 302)]).tracker.fetch(NUMBER, { budgetMs: 2_000 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker([() => html('<html></html>')]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    await expect(tracker([() => html('<title>Just a moment...</title>')]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('asks nothing for a number the page would not search', async () => {
    const { fetcher, tracker: xd } = tracker([() => html(FORM)]);
    await expect(xd.fetch('XD91')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

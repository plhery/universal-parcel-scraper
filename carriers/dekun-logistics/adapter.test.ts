import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { DekunTracker } from './adapter.js';
import { dekunJson, dekunLookupUrl, dekunPage, dekunWording, normalizeDekunNumber, parseDekun } from './parser.js';
import { statusMap } from './status.js';

const DELIVERED = '1242377812';
const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
type Reply = { status: number; result: Record<string, unknown>[] };
const fixture = (name: string) => JSON.parse(raw(name)) as Reply;
const edited = (edit: (reply: Reply) => void) => { const reply = fixture('delivered.json'); edit(reply); return reply; };
const response = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html;charset=utf-8' } });
const row = (reply: Reply, type: string) => reply.result.find(item => item.operationType === type)!;

describe('Dekun Logistics guest adapter', () => {
  it('posts nothing to the waybill\'s address as its page does, with no session or captcha', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered.json')));
    const result = await new DekunTracker({ fetcher, userAgent: 'SyntheticHost/1' }).fetch(' 1242 377 812 ', { budgetMs: 5000 });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(dekunLookupUrl(DELIVERED));
    expect(url).toBe('https://www.dekuncn.com/goodsnew_detail_cx-num_1242377812.html');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', body: '',
      headers: { 'X-Requested-With': 'XMLHttpRequest', Referer: dekunPage(DELIVERED), 'User-Agent': 'SyntheticHost/1' } });
    expect(new Headers(init!.headers).has('cookie')).toBe(false);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '货物已签收', last_update: '2026-11-17T15:17:02+08:00' });
  });

  it('keeps instants, branches and the truck\'s positions on the way, with the signer apart and without staff or phones', () => {
    const result = parseDekun(fixture('delivered.json'), DELIVERED);
    expect(result.events!.map(event => [event.time, event.provider_code, event.description, event.location, event.stage])).toEqual([
      ['2026-11-17T15:17:02+08:00', '签收', '货物已签收', '定西市', 'delivered'],
      ['2026-11-15T10:59:27+08:00', '终端中转', '运输中', '兰州市', 'in_transit'],
      ['2026-11-14T13:18:48+08:00', '到货确认', '货物到达【同星兰州和平配送部】', '兰州市', 'in_transit'],
      ['2026-11-14T01:23:38+08:00', '到车确认', '车辆已抵达【同星兰州和平配送部】', '兰州市', 'in_transit'],
      ['2026-11-14T00:00:03+08:00', '在途', '车辆驶入【甘肃省定西市安定区甘肃海建商砼有限公司定西分公司】', '定西市', 'in_transit'],
      ['2026-11-13T20:00:04+08:00', '在途', '车辆驶入【甘肃省平凉市崆峒区王寨村九社97号王寨小学】', '平凉市', 'in_transit'],
      ['2026-11-13T14:00:06+08:00', '在途', '车辆驶入【陕西省西安市蓝田县关耳综合商店】', '西安市', 'in_transit'],
      ['2026-11-13T10:00:11+08:00', '在途', '车辆驶入【河南省南阳市西峡县李堂】', '南阳市', 'in_transit'],
      ['2026-11-12T22:00:39+08:00', '在途', '车辆驶入【湖北省襄阳市枣阳市华阳河大桥】', '襄阳市', 'in_transit'],
      ['2026-11-12T18:00:43+08:00', '在途', '车辆驶入【湖北省荆州市监利市G0421许广高速公路入口(随州方向)】', '荆州市', 'in_transit'],
      ['2026-11-12T13:51:02+08:00', '在途', '车辆驶入,车辆当前位置:湖南省长沙市岳麓区', '长沙市', 'in_transit'],
      ['2026-11-12T06:01:22+08:00', '在途', '车辆驶入【湖南省郴州市宜章县兰钟村】', '郴州市', 'in_transit'],
      ['2026-11-12T00:28:36+08:00', '分单配载', '由【同星广州总部营业部】配载，下一站【同星兰州和平配送部,同星兰州和平配送部】，预计2026-11-13 16:36:10抵达兰州,兰州', '广州市', 'in_transit'],
      ['2026-11-10T23:01:31+08:00', '短驳到货', '货物到达【东莞大坪分拨中心】', '东莞市', 'in_transit'],
      ['2026-11-10T22:31:09+08:00', '短驳出库', '由【深圳龙华大浪百丽营业部】短驳，下一站 【东莞大坪分拨中心】', '深圳市', 'in_transit'],
      ['2026-11-10T22:03:42+08:00', '受理开单', '深圳【深圳龙华大浪百丽营业部】已开单入库', '深圳市', 'accepted'],
    ]);
    expect(result.events!.every(event => event.time && !event.local_time)).toBe(true);
    expect(result).toMatchObject({ signed_by: '测试签收人', receiver_address: '定西市' });
    expect(viewerText(result)).not.toContain('测试签收人');
    expect(JSON.stringify(result)).not.toMatch(/测试员工|13000000|电话|如有疑问|道闸|木架|\d{11}/);
  });

  it('keeps a truck position only between a departure and the next arrival, and only where the town changes', () => {
    const reply = fixture('delivered.json');
    const pings = reply.result.filter(item => item.trackingSource === 'ZHONG_JIAO');
    expect(pings).toHaveLength(17);
    const kept = parseDekun(reply, DELIVERED).events!.filter(event => event.description!.startsWith('车辆驶入'));
    // Not Guangzhou or a second Chenzhou or Xiangyang ping, nor another truck's route after the freight reached Lanzhou.
    expect(kept.map(event => event.location)).toEqual(['定西市', '平凉市', '西安市', '南阳市', '襄阳市', '荆州市', '长沙市', '郴州市']);
    // With the line haul's departure gone, no position follows the distribution centre's arrival.
    const parked = parseDekun(edited(reply => { reply.result = reply.result.filter(item => item.operationType !== '分单配载'); }), DELIVERED);
    expect(parked.events!.filter(event => event.description!.startsWith('车辆驶入'))).toEqual([]);
  });

  it('names no signer without one in the delivery\'s row, nor a destination in another shape', () => {
    const plain = parseDekun(edited(reply => {
      row(reply, '签收').operationInfo = '货物已签收';
      for (const item of reply.result) item.destinationStationName = 7;
    }), DELIVERED);
    expect(plain).toMatchObject({ status: 'delivered' });
    for (const field of ['signed_by', 'receiver_address']) expect(plain).not.toHaveProperty(field);
    // 本人 is the recipient in person.
    expect(parseDekun(edited(reply => { row(reply, '签收').operationInfo = '货物已由【本人】签收'; }), DELIVERED)).toMatchObject({ signed_by: '本人' });
    // A stock word names nobody, and a branch is not the recipient's town.
    for (const [word, station] of [['客户', '兰州安宁营业部'], ['收货人', '兰州分拨中心'], ['已签收', '市']] as const) {
      const vague = parseDekun(edited(reply => {
        row(reply, '签收').operationInfo = `货物已由【${word}】签收`;
        for (const item of reply.result) item.destinationStationName = station;
      }), DELIVERED);
      expect(vague).toMatchObject({ status: 'delivered' });
      for (const field of ['signed_by', 'receiver_address']) expect(vague, word).not.toHaveProperty(field);
    }
  });

  it('cuts the signer, closing notice and phones from any row', () => {
    expect(dekunWording('货物已由【某人】签收。如有疑问，可联系【某部】（13000000001）确认，感谢您选择德坤物流，祝您生活愉快！')).toBe('货物已签收');
    expect(dekunWording('运输中，发站电话：13000000002，到站电话：0931-8888888')).toBe('运输中');
    expect(dekunWording('货物到达【某部】，电话：')).toBe('货物到达【某部】');
    expect(dekunWording('已签收，签收人：【某人】')).toBe('已签收');
    expect(dekunWording('车辆已抵达【某部】（13000000004）')).toBe('车辆已抵达【某部】');
  });

  it('reports an unknown waybill as not found and requires the whole waybill', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found.json')));
    await expect(new DekunTracker({ fetcher }).fetch('1234567890')).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseDekun(edited(reply => { row(reply, '到货确认').wayBillCode = '1242377813'; }), DELIVERED))
      .toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    for (const reply of [edited(reply => { row(reply, '到货确认').operationTime = 'soon'; }),
      edited(reply => { row(reply, '到货确认').centem = 1794633480 + 3600; }),
      edited(reply => { delete row(reply, '到货确认').centem; }),
      edited(reply => { row(reply, '到货确认').operationInfo = 42; }),
      edited(reply => { (reply as Record<string, unknown>).result = {}; }), [], 'ok']) {
      expect(() => parseDekun(reply, DELIVERED)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    for (const number of ['12345', 'DEKUNCN', '1'.repeat(31)]) {
      expect(() => normalizeDekunNumber(number)).toThrowError(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('never reads an incomplete answer, a page or a refusal as not found', async () => {
    for (const reply of [{ status: 0, result: [], msg: '系统繁忙' }, { status: 0 }, { status: 1, result: [] }, { status: -1, result: [] }]) {
      expect(() => parseDekun(reply, DELIVERED)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(() => parseDekun(edited(reply => { for (const item of reply.result) item.operationInfo = ''; }), DELIVERED))
      .toThrowError(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
    expect(() => dekunJson('<html><title>Just a moment...</title></html>')).toThrowError(expect.objectContaining({ kind: 'challenge' }));
    expect(() => dekunJson('<html><body>Denied by http_custom</body></html>')).toThrowError(expect.objectContaining({ kind: 'challenge' }));
    expect(() => dekunJson('<html><body>maintenance</body></html>')).toThrowError(expect.objectContaining({ kind: 'transport' }));
    expect(() => dekunJson('{"status":')).toThrowError(expect.objectContaining({ kind: 'schema' }));
    for (const [status, kind] of [[403, 'challenge'], [404, 'transport'], [302, 'transport'], [429, 'rate_limited']] as const) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response('Denied by http_custom', status));
      await expect(new DekunTracker({ fetcher }).fetch(DELIVERED)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledOnce();
    }
    const refused = vi.fn<typeof fetch>().mockResolvedValue(response('Denied by http_custom', 403));
    await expect(new DekunTracker({ fetcher: refused }).fetch(DELIVERED)).rejects.toMatchObject({ reason: 'api_denied' });
  });

  it('sends a read that failed to reach the site once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(response(raw('delivered.json')));
    await expect(new DekunTracker({ fetcher }).fetch(DELIVERED, { budgetMs: 5000 })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('maps the operation types and leaves others without a stage', () => {
    expect(statusMap.stage('签收', '')).toBe('delivered');
    expect(statusMap.stage('受理开单', '')).toBe('accepted');
    expect(statusMap.stage('到车确认', '')).toBe('in_transit');
    expect(statusMap.stage('异常登记', '')).toBeUndefined();
    const result = parseDekun(edited(reply => {
      reply.result.push({ ...reply.result[0]!, operationType: '异常登记', operationInfo: '货物异常【同星兰州和平配送部】',
        operationTime: '2026-11-14 18:00:00', centem: 1794650400 });
    }), DELIVERED);
    const odd = result.events!.find(event => event.provider_code === '异常登记');
    expect(odd).toMatchObject({ time: '2026-11-14T18:00:00+08:00', description: '货物异常【同星兰州和平配送部】' });
    expect(odd!.stage).toBeUndefined();
    expect(result.current_stage).toBe('delivered');
  });

  it('claims its DK waybills, not the plain digits, and tracks on explicit selection', async () => {
    expect(detectCarrierMatch('DK0000000001')).toMatchObject({ carrier: 'dekun-logistics', confidence: 'high' });
    expect(detectCarrierMatch(DELIVERED).candidates ?? []).not.toContain('dekun-logistics');
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered.json')));
    const tracked = await createTracker({ fetcher, env: {}, providers: [] }).track({ carrier: 'dekun-logistics', number: DELIVERED });
    expect(tracked.source).toBe('dekun-logistics');
    expect(tracked.result.status).toBe('delivered');
  });
});

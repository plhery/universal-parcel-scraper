import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, AUOD_ROUTES, AUOD_TOKEN, AuodTracker, auodSignature } from './adapter.js';
import { auodText, normalizeAuodNumber, parseAuod } from './parser.js';
import { auodStage, statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };
import { viewerText } from '../../testing/viewerText.js';

const NUMBER = numbers.records[0]!.number;
const UNKNOWN = 'B9999999123';
const READ_AT = Date.parse('2026-11-29T12:00:00Z');
const TOKEN = 'synthetic-sign-token-0123456789';
type Name = 'waybill' | 'not-found';
type Row = { toStatus: string; createDate: string };
type Reply = { result: boolean; msg?: string | null; data: { wbInfo: Record<string, unknown>; hisList: Row[] } & Record<string, unknown> };
const text = (name: Name) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (name: Name) => JSON.parse(text(name)) as Reply;
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, ...init });
const tokenReply = () => response(JSON.stringify({ result: true, data: { guid: 'user-x', signToken: TOKEN, expireTime: '2026-11-29 20:30:00' } }));
const withRows = (change: (rows: Row[]) => Row[]): Reply => {
  const payload = json('waybill');
  return { ...payload, data: { ...payload.data, hisList: change(payload.data.hisList) } };
};
const withInfo = (change: Record<string, unknown>): Reply => {
  const payload = json('waybill');
  return { ...payload, data: { ...payload.data, wbInfo: { ...payload.data.wbInfo, ...change } } };
};
/** A tracker whose token route answers with a token and whose waybill route answers `body`. */
const lookup = (body: string, init?: ResponseInit, token: () => Response = tokenReply) => new AuodTracker({
  fetcher: vi.fn<typeof fetch>(async (url) => (String(url).startsWith(AUOD_TOKEN) ? token() : response(body, init))),
}).fetch(UNKNOWN, { budgetMs: 5000 });

describe('AUOD tracking lookup', () => {
  it('asks for a visitor token, then posts the whole waybill signed as the page signs it', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) => (String(url).startsWith(AUOD_TOKEN) ? tokenReply() : response(text('waybill'))));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new AuodTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(` ${NUMBER.slice(0, 4)}-${NUMBER.slice(4)} `.toLowerCase(), { budgetMs: 5000 });
    expect(result.events).toHaveLength(19);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [tokenUrl, tokenInit] = fetcher.mock.calls[0]!;
    const guid = new URL(String(tokenUrl)).searchParams.get('guid')!;
    expect(String(tokenUrl).split('?')[0]).toBe(AUOD_TOKEN);
    expect(guid).toMatch(/^user-[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/);
    expect(tokenInit).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    const [url, init] = fetcher.mock.calls[1]!;
    expect(String(url)).toBe(AUOD_ROUTES);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'Content-Type': 'application/json;charset=UTF-8', guid, Origin: 'https://www.auodexpress.com' } });
    expect(init!.body).toBe(JSON.stringify({ wayBillCode: NUMBER }));
    const { timestamp, nonce, signature } = init!.headers as Record<string, string>;
    expect(timestamp).toMatch(/^\d{13}$/);
    const sorted = [...`${timestamp}${nonce}${guid}${TOKEN}${String(init!.body)}`].sort().join('');
    expect(signature).toBe(createHash('md5').update(sorted).digest('hex').toUpperCase());
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'auod', step: 'direct', outcome: 'ok' }));
  });

  it('signs the sorted characters of the clock, nonce, visitor, token and body', () => {
    expect(auodSignature('1', 'b', 'a', 'c', '{}')).toBe(createHash('md5').update('1abc{}').digest('hex').toUpperCase());
  });

  it('reads the sample newest first: AUOD\'s rows on their wall clock, YTO\'s on China\'s clock, YTO as the courier in China', () => {
    const result = parseAuod(json('waybill'), NUMBER, READ_AT);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map',
      last_status_text: '您的快件已到达[代收点](示例驿站)示例便利店，请及时取件', last_update: '2026-10-01T09:10:06+08:00',
      last_update_local: '2026-10-01T09:10:06', expected_delivery: null, destination_country: 'CN', delivery_carrier: 'yto',
      delivery_tracking_number: 'YTG006639868126' });
    expect(result.events!.map((event) => [event.time ?? null, event.local_time, event.description, event.location ?? null, event.stage])).toEqual([
      ['2026-10-01T09:10:06+08:00', '2026-10-01T09:10:06', '您的快件已到达[代收点](示例驿站)示例便利店，请及时取件', null, 'ready_for_pickup'],
      ['2026-10-01T04:58:55+08:00', '2026-10-01T04:58:55', '【安徽省合肥市瑶海区示例网点】正在为您派件', '安徽省合肥市瑶海区示例网点', 'out_for_delivery'],
      ['2026-10-01T04:57:55+08:00', '2026-10-01T04:57:55', '您的快件已经到达【安徽省合肥市瑶海区示例网点】', '安徽省合肥市瑶海区示例网点', 'in_transit'],
      ['2026-10-01T04:52:55+08:00', '2026-10-01T04:52:55', '您的快件离开【安徽省合肥市瑶海城市服务中心】，已发往【安徽省合肥市瑶海区示例网点】', '安徽省合肥市瑶海城市服务中心', 'in_transit'],
      ['2026-10-01T04:52:52+08:00', '2026-10-01T04:52:52', '您的快件已经到达【安徽省合肥市瑶海城市服务中心】', '安徽省合肥市瑶海城市服务中心', 'in_transit'],
      ['2026-09-30T19:56:54+08:00', '2026-09-30T19:56:54', '您的快件离开【合肥转运中心】，已发往【安徽省合肥市瑶海城市服务中心】', '合肥转运中心', 'in_transit'],
      ['2026-09-30T19:30:44+08:00', '2026-09-30T19:30:44', '您的快件已经到达【合肥转运中心】', '合肥转运中心', 'in_transit'],
      ['2026-09-30T01:37:36+08:00', '2026-09-30T01:37:36', '您的快件离开【西安转运中心】，已发往【合肥转运中心】', '西安转运中心', 'in_transit'],
      ['2026-09-30T01:33:37+08:00', '2026-09-30T01:33:37', '您的快件已经到达【西安转运中心】', '西安转运中心', 'in_transit'],
      ['2026-09-29T23:55:44+08:00', '2026-09-29T23:55:44', '您的快件离开【陕西省咸阳市北塬新城】，已发往【西安转运中心】', '陕西省咸阳市北塬新城', 'in_transit'],
      ['2026-09-29T23:40:19+08:00', '2026-09-29T23:40:19', '您的快件在【陕西省咸阳市北塬新城】已揽收', '陕西省咸阳市北塬新城', 'in_transit'],
      ['2026-09-29T22:38:15+08:00', '2026-09-29T22:38:15', '您的快件在【陕西省咸阳市秦渭新城】已揽收', '陕西省咸阳市秦渭新城', 'in_transit'],
      [null, '2026-09-26T16:15:00', '清关中', null, 'customs'],
      [null, '2026-09-26T12:15:00', '航班到达', null, 'in_transit'],
      [null, '2026-09-24T08:00:00', '航班起飞', null, 'in_transit'],
      [null, '2026-09-22T08:30:09', '包裹已到达机场等待发运', null, 'in_transit'],
      [null, '2026-09-22T07:30:09', '出库扫描完毕，等待发往机场', null, 'in_transit'],
      [null, '2026-09-21T12:48:48', '订单创建成功', null, 'registered'],
      [null, '2026-09-20T07:29:49', '悉尼仓仓库已成功收件，等待理货运输', null, 'accepted'],
    ]);
    expect(result.events![0]).toEqual({ time: '2026-10-01T09:10:06+08:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'place',
      local_time: '2026-10-01T09:10:06', description: '您的快件已到达[代收点](示例驿站)示例便利店，请及时取件', stage: 'ready_for_pickup',
      stage_source: 'carrier_map' });
    expect(JSON.stringify(result.events)).not.toMatch(/张三|李四|王五|1[3-9]\d{9}|95554|揽收人|快递员/);
    expect(result).toMatchObject({ courier_name: '张三', courier_phone: '18500000000', pickup_point: '示例驿站\n示例便利店' });
    expect(viewerText(result)).not.toMatch(/张三|18500000000/);
    expect(JSON.stringify(result)).not.toMatch(/0\.05|直邮|悉尼仓"/);
  });

  it('keeps the wall clock alone for AUOD\'s rows and for a relayed row China\'s clock would put after the read', () => {
    const result = parseAuod(withRows((rows) => [{ toStatus: '您的快件已经到达【合肥转运中心】', createDate: '2026-11-29 22:00:00' }, ...rows]),
      NUMBER, READ_AT);
    expect(result.events![0]).toEqual({ local_time: '2026-11-29T22:00:00', location: '合肥转运中心', description: '您的快件已经到达【合肥转运中心】',
      stage: 'in_transit', stage_source: 'carrier_map' });
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-11-29T22:00:00' });
    const own = parseAuod(withRows((rows) => rows.slice(12)), NUMBER, READ_AT);
    expect(own.events!.every((event) => !event.time && event.local_time)).toBe(true);
    expect(own).toMatchObject({ status: 'in_transit', current_stage: 'customs', last_update: null, destination_country: 'CN' });
  });

  it('hands the parcel to the courier the waybill names only when that courier\'s rules offer its number', () => {
    expect(parseAuod(withInfo({ expressCode: '1234' }), NUMBER, READ_AT)).not.toHaveProperty('delivery_carrier');
    expect(parseAuod(withInfo({ expressCorpName: '某某快递' }), NUMBER, READ_AT)).not.toHaveProperty('delivery_carrier');
    expect(parseAuod(withInfo({ expressCorpName: '圆通/顺丰' }), NUMBER, READ_AT)).not.toHaveProperty('delivery_carrier');
    expect(parseAuod(withInfo({ expressCode: null }), NUMBER, READ_AT)).not.toHaveProperty('delivery_tracking_number');
    expect(parseAuod(withInfo({ expressCode: 'ytg006639868126' }), NUMBER, READ_AT)).toMatchObject({ delivery_carrier: 'yto' });
  });

  it('takes collectors, couriers, phones and hotlines out of a relayed row and keeps its places', () => {
    expect(auodText('【某地网点】的某人（13800000000）正在为您派件（如遇物流问题，请联系快递员）')).toBe('【某地网点】正在为您派件');
    expect(auodText('您的快件在【某地网点】已揽收，揽收人: 某人（13800000000）【物流问题请致电（专属热线:95554）更快解决】'))
      .toBe('您的快件在【某地网点】已揽收');
    expect(auodText('您的快件离开【某地，转运中心】，已发往【某地网点】')).toBe('您的快件离开【某地，转运中心】，已发往【某地网点】');
    expect(auodText('您的快件已到达[代收点](某驿站)某店，请及时取件，如有问题请联系站点：15200000000。感谢使用圆通速递，期待再次为您服务！'))
      .toBe('您的快件已到达[代收点](某驿站)某店，请及时取件');
    expect(auodText('派件员 某人 13800000000')).toBe('');
  });

  it('reads the tracker\'s unknown-waybill answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseAuod(json('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseAuod({ result: false, msg: '运单不存在', statusCode: 401, data: null }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAuod({ result: false, msg: '传递数据不正确', statusCode: 301 }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAuod({ msg: '运单不存在' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseAuod({ result: true, data: null }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseAuod({ result: true, data: { wbInfo: null, hisList: [] } }, UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseAuod(json('waybill'), 'B0002823872')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAuod(withRows((rows) => [{ ...rows[0]!, createDate: '2026-10-01 09:10' }]), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseAuod(withRows((rows) => [{ ...rows[0]!, createDate: '2026-02-30 09:10:06' }]), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    await expect(lookup(text('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(text('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(text('not-found'), { status: 500 })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://www.auodexpress.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { headers: { 'content-type': 'text/html' } })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<!DOCTYPE html><html><title>澳德物流客户端</title></html>', { headers: { 'content-type': 'text/html' } })).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(lookup(text('not-found'), {}, () => response('{"result":false,"msg":"系统繁忙"}'))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(text('not-found'), {}, () => response('{"result":true,"data":{}}'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(text('not-found'), {}, () => response('', { status: 403 }))).rejects.toMatchObject({ kind: 'transport' });
  });

  it('accepts letters and digits only, one waybill, without a request', async () => {
    expect(normalizeAuodNumber(NUMBER.toLowerCase())).toBe(NUMBER);
    for (const number of ['B0002', 'AUODWAYBILL', `B${'2'.repeat(30)}`, `${NUMBER},${UNKNOWN}`, '']) {
      expect(() => normalizeAuodNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new AuodTracker({ fetcher }).fetch('B000&x=1')).rejects.toMatchObject({ kind: 'invalid_input' });
    const controller = new AbortController();
    controller.abort();
    await expect(new AuodTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'auod', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('offers AUOD for no number shape', () => {
    for (const record of numbers.records) expect(detectCarrierMatch(record.number).candidates).not.toContain('auod');
  });

  it('maps each text in statuses.json, whatever the places, else by the shared wording rules', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    expect(statusMap.stage(null, normalizeStatusWording('您的快件离开【某地转运中心】，已发往【某地网点】'))).toBe('in_transit');
    expect(statusMap.stage(null, normalizeStatusWording('您的快件已到达[代收点](某驿站)某店，请及时取件'))).toBe('ready_for_pickup');
    expect(statusMap.stage(null, '新的状态')).toBeUndefined();
    expect(auodStage('您的快件已签收，签收人在【某地网点】领取')).toMatchObject({ stage: 'delivered' });
    expect(auodStage('新的状态')).toBeNull();
  });
});

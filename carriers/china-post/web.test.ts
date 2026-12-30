import { describe, expect, it } from 'vitest';
import type { TrawlCapturedResponse, TrawlScrapeResponse } from '../../core/transport/index.js';
import { CHINA_POST_WEB_FLAG, CHINA_POST_WEB_TRACE, parseChinaPostWebPreview } from './web.js';

const number = 'ZS00000000001';
const scan = { number, time: '2030-01-02 12:30', code: 'O_051', state: '到达境外目的地' };
const entry = (payload: unknown = { success: true, match: true, scans: [scan] }, overrides = {}): TrawlCapturedResponse => ({
  url: CHINA_POST_WEB_TRACE, status: 200, body: JSON.stringify(payload), trackingNumberSubmitted: number,
  headers: {}, error: null, truncated: false, base64Encoded: false, ...overrides,
});
const page = (...capturedResponses: TrawlCapturedResponse[]): TrawlScrapeResponse => ({
  url: '', html: '', cookies: [], userAgent: null, tier: 3, statusCode: 200, raw: {}, capturedResponses,
});

describe('China Post public web preview', () => {
  it("keeps the carrier order and limited history, on China's clock", () => {
    const result = parseChinaPostWebPreview(page(entry({ success: true, match: true,
      scans: [{ ...scan, time: '2030-01-01 23:00:00' }, scan] })), number);
    expect(result).toMatchObject({ current_stage: 'in_transit', history_truncated: true, last_update: '2030-01-02T12:30:00+08:00',
      last_update_local: '2030-01-02T12:30:00', events: [{ local_time: '2030-01-02T12:30:00', time: '2030-01-02T12:30:00+08:00' },
        { local_time: '2030-01-01T23:00:00', time: '2030-01-01T23:00:00+08:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier' }] });
  });

  it('keeps the day alone of a scan at midnight sharp', () => {
    const result = parseChinaPostWebPreview(page(entry({ success: true, match: true,
      scans: [{ ...scan, time: '2030-01-02 00:00' }, { ...scan, time: '2030-01-02 00:01' }, { ...scan, time: '2030-01-03 00:00:00', code: 'O_016', state: '已签收' }] })), number);
    expect(result).toMatchObject({ current_stage: 'delivered', last_update: null, last_update_local: '2030-01-03' });
    expect(result.events!.map(({ time, local_time }) => time ?? local_time)).toEqual(['2030-01-03', '2030-01-02T00:01:00+08:00', '2030-01-02']);
  });

  it('shows the state label in English, staged by the label', () => {
    const result = parseChinaPostWebPreview(page(entry({ success: true, match: true,
      scans: [{ ...scan, time: '2030-01-01 23:00', code: 'O_098', state: '未知状态' }, { ...scan, code: 'O_099', state: '待取件' }] })), number);
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Awaiting collection' });
    expect(result.events!.map(row => [row.description, row.stage])).toEqual([['Awaiting collection', 'ready_for_pickup'], ['未知状态', undefined]]);
    // Its label for a failed delivery.
    expect(parseChinaPostWebPreview(page(entry({ success: true, match: true, scans: [{ ...scan, code: 'O_098', state: '派送异常' }] })), number))
      .toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_status_text: 'Delivery failed' });
    // A processing centre's scan is a step on the way, unless its label says the item is going back.
    for (const [code, state, stage] of [['O_033', '未知状态', 'in_transit'], ['O_034', '未知状态', 'in_transit'], ['O_033', '退回寄件人', 'exception']]) {
      expect(parseChinaPostWebPreview(page(entry({ success: true, match: true, scans: [{ ...scan, code, state }] })), number).current_stage, `${code} ${state}`).toBe(stage);
    }
  });

  // The shapes the preview gives a line's scans abroad, on public places and postcodes.
  it.each([
    ['O_016', '已签收', 'SW1A 1AA DELIVERED', 'SW1A 1AA DELIVERED，已妥投【GB ENG SW1A 1AA DELIVERED】', 'SW1A 1AA, GB'],
    ['O_016', '已签收', '70119 DELIVERED', '70119 DELIVERED，已妥投【US Louisiana 70119 DELIVERED】', '70119, US'],
    ['O_016', '已签收', 'MCALLEN, TX 78501', 'MCALLEN, TX 78501，已妥投【US TX MCALLEN， TX 78501】', 'MCALLEN, TX 78501'],
    ['O_016', '已签收', 'Newcastle-2', 'Newcastle-2，已妥投【AU New South Wales Newcastle-2】', 'Newcastle-2, AU'],
    ['O_016', '已签收', 'IZT-Example.DS', 'IZT-Example.DS，已妥投【MX Ciudad de México IZT-Example.DS】', 'IZT-Example.DS, Ciudad de México, MX'],
    ['O_016', '已签收', 'Delivered【Swindon】', 'Delivered【Swindon】，已妥投【GB Delivered【Swindon】', 'Swindon, GB'],
    ['O_014', '派送中', 'Dispatching【Snodland Me6 5aa】', 'Dispatching【Snodland Me6 5aa】，出门投递【GB Dispatching【Snodla】', 'Snodland ME6 5AA, GB'],
    ['O_014', '派送中', 'Out For Delivery', 'Out For Delivery，出门投递【GB ENG Out For Delivery】', 'United Kingdom'],
    ['O_008', '到达境外目的地', 'North West Midlands MC', 'North West Midlands MC，邮件到达处理中心【GB Stoke-on-Trent 】', 'North West Midlands MC'],
    ['O_008', '到达境外目的地', 'SHEFFIELD MC', 'SHEFFIELD MC，邮件到达处理中心【GB England SHEFFIELD MC】', 'SHEFFIELD MC, GB'],
    ['O_046', '清关中', 'SHENZHEN', 'SHENZHEN，出口清关完成【SHENZHEN】', 'SHENZHEN'],
    ['O_046', '清关中', 'Export Customs Clearance Completed', 'Export Customs Clearance Completed，出口清关完成【Export Customs Clearance Completed】', undefined],
    ['O_035', '运送中', 'Departure from Airport', 'Departure from Airport，启运【日本】', 'Japan'],
    ['O_037', '到达境外目的地', 'AIR', 'AIR，到达目的地【AIR】', undefined],
    ['O_043', '清关中', 'customs', 'customs，进口清关中【US customs】', 'United States'],
    ['O_037', '到达境外目的地', 'FR', 'FR，到达目的地【FR FR】', 'France'],
    // A step where the place belongs: the country the text names, else the step's where the recipient's is no other.
    ['O_037', '到达境外目的地', 'Arrived 英国 Import declaration in progress', 'Arrived 英国 Import declaration in progress，抵达【GB】', 'United Kingdom'],
    ['O_043', '清关中', '英国 Customs Clearance Completed', '英国 Customs Clearance Completed，目的国清关完成【英国 Customs Clearance Completed】', 'United Kingdom'],
    ['O_043', '清关中', '澳大利亚 Customs Clearance Completed', '澳大利亚 Customs Clearance Completed，目的国清关完成【澳大利亚 Customs Clearance Completed】', undefined],
    ['O_008', '到达境外目的地', 'Shipment Received in Depot', 'Shipment Received in Depot，抵达【Shipment Received in Depot】', undefined],
    ['305', '运送中', '深圳市', '深圳市，邮件离开【示例营业部】，正在发往【示例中心】', '深圳市'],
    // Without its city, never the courier's name for a place.
    ['305', '运送中', '', '邮件离开【日本】，正在发往【示例中心】', 'Japan'],
    ['O_014', '派送中', '', '邮件正在派送中，如有疑问请电联快递员【示例某，电话:13000000000】', undefined],
  ] as const)('places scan %s, %s at %s', (code, state, city, text, location) => {
    const result = parseChinaPostWebPreview(page(entry({ success: true, match: true,
      scans: [{ ...scan, code, state, city, text, receiver: '英国 Example County' }] })), number);
    expect(result.events![0]!.location).toBe(location);
    expect(result.events![0]!.original_description).toBe(text);
    expect(result.destination_country).toBe('GB');
  });

  it('says a clearance is over by the scan’s text or the export one’s code, while its state label still reads in clearance', () => {
    const read = (code: string, text?: string) => {
      const { events, current_stage: stage } = parseChinaPostWebPreview(page(entry({ success: true, match: true, scans: [{ ...scan, code, state: '清关中', text }] })), number);
      return [events![0]!.description, events![0]!.stage, stage];
    };
    const [exported, imported, clearing] = [['Export customs clearance completed', 'in_transit', 'in_transit'],
      ['Import customs clearance completed', 'in_transit', 'in_transit'], ['In customs clearance', 'customs', 'customs']];
    expect(read('O_046', '深圳市，出口清关完成【深圳市】')).toEqual(exported);
    expect(read('O_046')).toEqual(exported);
    expect(read('O_043', 'customs，目的国清关完成【US customs】')).toEqual(imported);
    expect(read('O_043', 'customs，进口清关中【US customs】')).toEqual(clearing);
    expect(read('O_043')).toEqual(clearing);
  });

  it('tells a processing centre abroad and a transfer from the arrival in the country, under the one state label they share', () => {
    const read = (code: string, state: string, text?: string) => {
      const { events, current_stage: stage } = parseChinaPostWebPreview(page(entry({ success: true, match: true, scans: [{ ...scan, code, state, text }] })), number);
      return [events![0]!.description, events![0]!.stage, stage];
    };
    const says = (words: string) => [words, 'in_transit', 'in_transit'];
    const [arrived, left, landed, moving] = [says('Arrival at processing center'), says('Departure from processing center'), says('Arrived in the destination country'), says('In transit')];
    const abroad = '到达境外目的地';
    expect(read('O_037', abroad, 'AIR，到达目的地【AIR】')).toEqual(landed);
    expect(read('O_037', abroad)).toEqual(landed);
    expect(read('O_008', abroad, 'SHEFFIELD MC，邮件到达处理中心【GB England SHEFFIELD MC】')).toEqual(arrived);
    expect(read('O_009', abroad, 'SHEFFIELD MC，邮件离开处理中心【GB England SHEFFIELD MC】')).toEqual(left);
    expect(read('O_051', abroad, 'In Transit，目的地转运【GB In Transit】')).toEqual(moving);
    // A scan given without its text is told by its code.
    expect([read('O_008', abroad), read('O_009', abroad), read('O_051', abroad)]).toEqual([arrived, left, moving]);
    // The same pair within China, whose state label reads 运送中.
    expect([read('O_033', '运送中', '深圳市，邮件到达处理中心【深圳市】'), read('O_034', '运送中')]).toEqual([arrived, left]);
  });

  it('names who took the parcel and where it waits', () => {
    const domestic = (code: string, state: string, text: string) => parseChinaPostWebPreview(page(entry({ success: true, match: true,
      scans: [{ ...scan, code, state, city: '武汉市', text, receiver: '武汉市' }] })), number);
    const contact = '如有疑问请电联快递员【示例，电话:10000000000】';
    expect(domestic('704', '已签收', `武汉市，您的快件已代收【示例站签收】，${contact}`)).toMatchObject({ signed_by: '示例站',
      last_status_text: 'Delivered', events: [{ description: 'Delivered', location: '武汉市', original_description: expect.stringContaining(contact) }] });
    expect(domestic('704', '已签收', '武汉市，您的快件已签收【本人签收】')).toMatchObject({ signed_by: '本人' });
    expect(domestic('704', '已投至', `武汉市，您的快件已投至【家门口】，${contact}`)).toMatchObject({ current_stage: 'delivered', delivery_note: '家门口',
      events: [{ description: 'Delivered', location: '武汉市' }] });
    expect(domestic('704', '已投至', `武汉市，您的快件已投至【丰巢快递柜】，${contact}`)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: '丰巢快递柜',
      last_status_text: 'Awaiting collection' });
    expect(domestic('704', '已代收', `武汉市，您的快件已代收【示例邮站签收】，${contact}`)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: '示例邮站',
      last_status_text: "Received on the recipient's behalf" });
    expect(domestic('747', '待取件', `武汉市，您的快件已派送至【示例超市(东门)】，自提点电话:10000000000，请您凭取件码领取快件，${contact}`))
      .toMatchObject({ pickup_point: '示例超市(东门)', current_stage: 'ready_for_pickup' });
    const round = domestic('702', '派送中', `武汉市，快件正在派送中，${contact}`);
    expect(round).not.toHaveProperty('signed_by');
    expect(domestic('702', '派送中', '武汉市，快件正在派送中，如有疑问请电联快递员【张示例，电话:13800000000】'))
      .toMatchObject({ courier_name: '张示例', courier_phone: '13800000000' });
    // The courier of an item on its way back goes to its sender.
    expect(parseChinaPostWebPreview(page(entry({ success: true, match: true, scans: [{ ...scan, code: 'O_098', state: '已退回', time: '2030-01-01 12:30' },
      { ...scan, code: '702', state: '派送中', text: '武汉市，快件正在派送中，如有疑问请电联快递员【张示例，电话:13800000000】' }] })), number)).not.toHaveProperty('courier_name');
    expect(round).not.toHaveProperty('pickup_point');
    expect(round).not.toHaveProperty('destination_country');
    const left = parseChinaPostWebPreview(page(entry({ success: true, match: true, scans: [
      { ...scan, code: '747', state: '待取件', text: '武汉市，您的快件已派送至【示例超市】，请您凭取件码领取快件' },
      { ...scan, code: '305', state: '运送中', text: '武汉市，邮件离开【示例营业部】，正在发往【示例中心】', time: '2030-01-02 13:30' }] })), number);
    expect(left).toMatchObject({ current_stage: 'in_transit', events: [{}, { stage: 'ready_for_pickup' }] });
    expect(left).not.toHaveProperty('pickup_point');
  });

  it('binds the request, every scan and the final response', () => {
    for (const row of [entry(undefined, { trackingNumberSubmitted: 'ZS00000000002' }), entry({ success: true, match: false }),
      entry({ success: true, match: true, scans: [{ ...scan, number: 'ZS00000000002' }] })]) {
      expect(() => parseChinaPostWebPreview(page(row), number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseChinaPostWebPreview(page(entry(), entry(undefined, { status: 403 })), number))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it.each([[429, 'rate_limited'], [503, 'maintenance'], [404, 'transport']] as const)('preserves HTTP %i as %s', (status, kind) => {
    expect(() => parseChinaPostWebPreview(page(entry(undefined, { status, headers: { 'retry-after': '30' } })), number))
      .toThrow(expect.objectContaining({ kind, ...(status === 429 ? { retryAfterMs: 30000 } : {}) }));
  });

  it.each([['phone', 'input_required'], ['verification', 'challenge'], ['empty', 'indeterminate'], ['rate_limit', 'rate_limited']] as const)('preserves a %s refusal', (reason, kind) => {
      expect(() => parseChinaPostWebPreview(page(entry({ success: false, reason }, { url: CHINA_POST_WEB_FLAG })), number))
        .toThrow(expect.objectContaining({ kind }));
    });

  it('refuses malformed, empty, private and impossible scans', () => {
    for (const value of [{ invalid: true }, { success: true, match: true, scans: [{ ...scan, time: '2030-02-30 12:00' }] },
      { success: true, match: true, scans: [{ ...scan, state: '联系快递员' }] }]) {
      expect(() => parseChinaPostWebPreview(page(entry(value)), number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseChinaPostWebPreview(page(entry({ success: true, match: true, scans: [] })), number))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate' }));
    expect(() => parseChinaPostWebPreview(page(entry({ success: true, checked: true }, { url: CHINA_POST_WEB_FLAG })), number))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
  });
});

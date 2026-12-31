import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../app.js';
import { adapter, JdLogisticsTracker } from './adapter.js';
import { jdDomesticBrowser, jdDomesticLookup, jdPhoneDigits, jdRoute, JD_DOMESTIC_PROXY, JD_DOMESTIC_TRACK, JD_DOMESTIC_TRACK_NEW, JD_PHONE_REST_MS, parseJdDomestic } from './domestic.js';
import { UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import { TrawlClient } from '../../core/transport/index.js';
import { keepAdapterHolds, resetAdapterHolds, serviceTag, type AdapterHold } from '../../core/runner/holds.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import statuses from './statuses.json' with { type: 'json' };
import { jdDomesticNames, jdDomesticShown, jdDomesticWording } from './wording.js';

const NUMBER = 'JDJ146283975062', OTHER = 'JDJ257394086173', UNSEEN = 'JDQ146283975062';
const history = (number = NUMBER) => ({ code: 1, obj: [{ rawWaybillCode: number, exists: true, receiverName: '示例收件人',
  traceAllVoList: [{ categoryName: 'Delivered', traceVoList: [
    { operateMessage: '已签收，签收人：示例', createTime: '2026-04-03 12:30:00', trackDay: '1999-01-01', trackTime: '01:00', state: '9' },
    { operateMessage: 'In transit', trackDay: '2026-04-02', trackTime: '10:20', attachment: 'PRIVATE' },
  ] }] }] });
const empty = () => new Response(JSON.stringify({ code: 1, data: [] }));
function client(body: unknown = history(), extra = {}) {
  const trawl = new TrawlClient('https://browser.test');
  const scrape = vi.spyOn(trawl, 'scrape').mockResolvedValue({ tier: 3, statusCode: 200, capturedResponses: [{
    url: JD_DOMESTIC_TRACK, status: 200, body: JSON.stringify(body), headers: {}, truncated: false,
    base64Encoded: false, error: null, trackingNumberSubmitted: NUMBER, ...extra,
  }] } as never);
  return { trawl, scrape };
}

describe('JD domestic history', () => {
  it('binds the whole shipment, retains clocks and keeps the recipient and who signed', () => {
    const result = parseJdDomestic(history(), NUMBER);
    expect(result.events).toHaveLength(2);
    expect(result.events?.[0]).toMatchObject({ description: '已签收，签收人：示例', local_time: '2026-04-03T12:30:00', provider_code: '9' });
    expect(result).toMatchObject({ receiver_name: '示例收件人', signed_by: '示例' });
    expect(result.events?.[1]).toMatchObject({ description: 'In transit', local_time: '2026-04-02T10:20:00' });
    expect(result.last_update).toBeNull(); expect(result.last_update_local).toBe('2026-04-03T12:30:00');
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });

  it('preserves a stated offset and an epoch instead of guessing the locale as its zone', () => {
    const data = history(); data.obj[0]!.traceAllVoList[0]!.traceVoList[0]!.createTime = '2026-04-03T12:30:00+03:00';
    expect(parseJdDomestic(data, NUMBER).events?.[0]?.time).toBe('2026-04-03T12:30:00+03:00');
    data.obj[0]!.traceAllVoList[0]!.traceVoList = [
      { operateMessage: 'Older', createTime: Date.parse('2026-04-02T10:00Z') },
      { operateMessage: 'Newest', createTime: Date.parse('2026-04-03T10:00Z') },
    ] as never;
    expect(parseJdDomestic(data, NUMBER).events?.map(e => e.description)).toEqual(['Newest', 'Older']);
  });

  it('puts a centre\'s departure above its arrival of the same minute, whichever JD lists first', () => {
    const data = history();
    const arrived = { operateMessage: '您的快件已到达【样本分拣中心】', createTime: '2026-04-02 10:20:00', state: '10032' };
    const left = { operateMessage: '您的快件已离开【样本分拣中心】，正在发往下一站【示例站】的路上', createTime: '2026-04-02 10:20:00', state: '10054' };
    const elsewhere = { ...arrived, operateMessage: '您的快件已到达【示例站】' };
    const shown = (...rows: object[]) => {
      data.obj[0]!.traceAllVoList[0]!.traceVoList = rows as never;
      const result = parseJdDomestic(data, NUMBER);
      expect(result.last_status_text).toBe(result.events![0]!.description);
      return result.events!.map(event => event.provider_code + event.location!);
    };
    expect(shown(arrived, left)).toEqual(['10054样本分拣中心', '10032样本分拣中心']);
    expect(shown(left, arrived)).toEqual(['10054样本分拣中心', '10032样本分拣中心']);
    // Another centre's arrival and another minute's keep JD's order.
    expect(shown(elsewhere, left)).toEqual(['10032示例站', '10054样本分拣中心']);
    expect(shown({ ...arrived, createTime: '2026-04-02 10:21:00' }, left)).toEqual(['10032样本分拣中心', '10054样本分拣中心']);
  });

  it('does not turn an older courier-first row into the group\'s current delivered status', () => {
    const data = history();
    data.obj[0]!.traceAllVoList[0]!.traceVoList[1]!.operateMessage = '配送员示例正在为您派送，联系电话10000000000';
    const event = parseJdDomestic(data, NUMBER).events![1]!;
    expect(event.description).toBe('配送员示例正在为您派送，联系电话10000000000'); expect(event.stage).not.toBe('delivered');
  });

  it('places a scan at the site its sentence says the parcel is at, never at its next stop, a flight or the hand-over', () => {
    const data = history();
    const at = (operateMessage: string, state = '200000') => {
      data.obj[0]!.traceAllVoList[0]!.traceVoList = [{ operateMessage, createTime: '2026-04-02 10:20:00', state }] as never;
      return parseJdDomestic(data, NUMBER).events![0]!;
    };
    expect(at('您的快件已到达【样本南站】，电话：10000000000').location).toBe('样本南站');
    expect(at('您的快件已离开【样本分拣中心】，正在发往下一站【示例站】的路上', '10054').location).toBe('样本分拣中心');
    expect(at('您的快件已到达【样本分拣中心】', '200072')).toMatchObject({ location: '样本分拣中心', stage: 'in_transit', stage_source: 'carrier_map' });
    expect(at('您的快件已由【样本集配站】揽收完成').location).toBe('样本集配站');
    expect(at('您的快件已由【示例】揽收完成')).not.toHaveProperty('location');
    expect(at('正在长途运输中，当前位于【示例省样本市】，距离下一站【示例转运场】95KM').location).toBe('示例省样本市');
    expect(at('您的快件到达【样本机场】，准备发往【示例转运场】', '200074').location).toBe('样本机场');
    expect(at('[样本市]包裹清关中')).toMatchObject({ location: '样本市', stage: 'customs' });
    expect(at('[样本市]包裹已发车')).toMatchObject({ location: '样本市', stage: 'in_transit' });
    for (const elsewhere of ['开始长途运输，距离下一站【示例转运场】95KM', '您的快件在【样本市发往示例市】的航班上', '您的快件已送达至【示例】',
      '您的快件已到达【京东专线】']) expect(at(elsewhere)).not.toHaveProperty('location');
  });

  it('reads an arrival at a service point that asks for the pickup code as a parcel waiting there', () => {
    const data = history();
    data.obj[0]!.traceAllVoList[0]!.traceVoList = [
      { operateMessage: '您的快件已到达【样本园区服务站】，联系电话：10000000000，请凭取件码及时取件。如您未收到取件码，请联系快递员：示例，联系电话：10000000000',
        createTime: '2026-04-03 11:32:10', state: '200000' },
      { operateMessage: '您的快件正在派送中，请您准备签收', createTime: '2026-04-03 08:15:40', state: '11000' },
    ] as never;
    const result = parseJdDomestic(data, NUMBER);
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map' });
    expect(result.events![0]).toMatchObject({ provider_code: '200000', stage: 'ready_for_pickup', stage_source: 'carrier_map', location: '样本园区服务站' });
    // The point stays once the parcel was collected there, and not when it went out again.
    expect(result.pickup_point).toBe('样本园区服务站');
    const scans = data.obj[0]!.traceAllVoList[0]!.traceVoList as object[];
    scans.unshift({ operateMessage: '您的快件已送达，请开箱验视', createTime: '2026-04-03 18:02:33', state: '10034' });
    expect(parseJdDomestic(data, NUMBER)).toMatchObject({ current_stage: 'delivered', pickup_point: '样本园区服务站' });
    scans.splice(1, 0, { operateMessage: '您的快件正在派送中，请您准备签收', createTime: '2026-04-03 15:21:07', state: '11000' });
    expect(parseJdDomestic(data, NUMBER)).not.toHaveProperty('pickup_point');
    // A second wait whose arrival names no point is not at the first one's.
    scans.splice(0, 1, { operateMessage: '您的快件已到达，请凭取件码及时取件', createTime: '2026-04-03 17:40:12', state: '200000' });
    const again = parseJdDomestic(data, NUMBER);
    expect(again.current_stage).toBe('ready_for_pickup');
    expect(again).not.toHaveProperty('pickup_point');
  });

  it('keeps a parcel with its sender while another courier is sought to collect it', () => {
    const data = history();
    data.obj[0]!.traceAllVoList[0]!.traceVoList = [
      { operateMessage: '您的快件将由快递员示例上门取件，联系电话：10000000000', createTime: '2026-04-01 09:35:00', state: '200034' },
      { operateMessage: '正在为您寻找更合适的快递员，如有疑问请联系【样本站】，营业部电话：10000000000', createTime: '2026-04-01 09:05:00', state: '200000' },
      { operateMessage: '您已下单成功，由【样本站】为您服务，营业部电话： 10000000000', createTime: '2026-04-01 08:00:00', state: '200000' },
    ] as never;
    const result = parseJdDomestic(data, NUMBER);
    expect(result).toMatchObject({ current_stage: 'registered', current_stage_source: 'carrier_map' });
    expect(result.events!.map(event => [event.stage, event.stage_source])).toEqual(Array(3).fill(['registered', 'carrier_map']));
  });

  it("keeps an order JD's own warehouse readies with its sender until it is handed over, and orders one minute's scans by the way", () => {
    const data = history();
    const read = (...rows: [string, string, string][]) => {
      data.obj[0]!.traceAllVoList[0]!.traceVoList = rows.map(([time, state, operateMessage]) => ({ operateMessage, createTime: `2026-04-01 ${time}:00`, state })) as never;
      return parseJdDomestic(data, NUMBER);
    };
    const readied: [string, string, string][] = [['09:10', '10014', '您的货物已下发库房，等待生产'], ['09:10', '10010', '您的订单将下传示例仓库，准备出库'],
      ['09:20', '10015', '您的订单已经打印完成'], ['09:40', '10016', '拣货完成'], ['10:25', '10018', '打包完成']];
    expect(read(...readied)).toMatchObject({ status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map' });
    const left = read(...readied, ['10:25', '10019', '您的订单已从库房发货交接'], ['10:25', '10017', '扫描完成'],
      ['10:26', '10054', '您的快件已离开【样本接货仓】，正在发往下一站【样本分拣中心】的路上'], ['10:26', '200001', '您的快件已揽收完成']);
    expect(left).toMatchObject({ current_stage: 'in_transit' });
    expect(left.events!.map(event => [event.provider_code, event.stage])).toEqual([['10054', 'in_transit'], ['200001', 'accepted'], ['10019', 'in_transit'],
      ['10018', 'registered'], ['10017', 'registered'], ['10016', 'registered'], ['10015', 'registered'], ['10014', 'registered'], ['10010', 'registered']]);
    // Packed by the shop, under the code of every other move.
    const packed = read(['10:26', '200001', '您的快件已揽收完成'], ['10:26', '200000', '打包完成']);
    expect(packed.events!.map(event => [event.provider_code, event.stage])).toEqual([['200001', 'accepted'], ['200000', 'registered']]);
  });

  it('stages Chinese scans by their state, the newest one setting the status, with the courier and a station\'s phone', () => {
    const data = history();
    data.obj[0]!.traceAllVoList[0]!.traceVoList = [
      { operateMessage: '您的快件已送达，请开箱验视', trackDay: '2026-04-03', trackTime: '14:25', state: '10034' },
      { operateMessage: '您的快件正在派送中，请当面签收', trackDay: '2026-04-03', trackTime: '08:15', state: '11000' },
      { operateMessage: '您的快件已到达【示例站】，电话：10000000000', trackDay: '2026-04-03', trackTime: '06:47', state: '200000' },
      { operateMessage: '京东快件已取件', trackDay: '2026-04-01', trackTime: '10:05', state: 200001 },
      { operateMessage: '您的快件已转由快递员示例，联系电话：10000000000，营业部电话：10000000000', trackDay: '2026-04-01', trackTime: '08:20', state: '200036' },
      { operateMessage: '您的快件将由京东小哥示例揽收', trackDay: '2026-04-01', trackTime: '06:05', state: '200034' },
    ] as never;
    const result = parseJdDomestic(data, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    expect(result.events?.map(event => [event.provider_code, event.stage])).toEqual([
      ['10034', 'delivered'], ['11000', 'out_for_delivery'], ['200000', 'in_transit'], ['200001', 'accepted'], ['200036', 'registered'], ['200034', 'registered']]);
    expect(result.events?.[2]?.description).toBe('您的快件已到达【示例站】，电话：10000000000');
    expect(result.events?.[5]?.description).toBe('您的快件将由京东小哥示例揽收');
    for (const entry of statuses.entries) {
      if (/^\d+$/.test(entry.code ?? '') && entry.code!.length > 4) {
        expect(statusMapAnswer({ carrier: 'jd-logistics', providerCode: entry.code, description: ('wording' in entry && entry.wording) || '已到达' })).toEqual({ kind: 'mapped', stage: entry.stage });
      }
    }
    // The arrival at the delivery station before the round has a state of its own.
    expect(statusMapAnswer({ carrier: 'jd-logistics', providerCode: '200075', description: '您的快件已到达【示例站】' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // So does the state that keeps the parcel at the station between rounds, under its old short wording too.
    for (const description of ['已与收件人约定新的派送时间（2026-04-02 18:00），待再次派送', '已与']) {
      expect(statusMapAnswer({ carrier: 'jd-logistics', providerCode: '200003', description })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // Under the same state, the round that found the address closed for a holiday is a failed one.
    const closed = '收件人地址休假停止办公，预计下次派送时间：2026-04-07 17:00，快递员：示例，联系电话：10000000000，营业部电话：10000000000';
    data.obj[0]!.traceAllVoList[0]!.traceVoList = [
      { operateMessage: '您的快件正在派送中，请您准备签收', trackDay: '2026-04-05', trackTime: '09:10', state: '11000' },
      { operateMessage: closed, trackDay: '2026-04-05', trackTime: '10:25', state: '200003' }] as never;
    expect(parseJdDomestic(data, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', events: [{ stage: 'failed_attempt', stage_source: 'carrier_map' }, { stage: 'out_for_delivery' }] });
    expect(statusMapAnswer({ carrier: 'jd-logistics', providerCode: '200003', description: closed })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
  });

  it('shows a sentence with the courier, the place and the agreed time, without the sender\'s address and JD\'s courtesies', () => {
    const NAME = '张三', PHONE = '10000000000', ADDRESS = '示例市示例路1号';
    for (const [raw, shown] of [
      [`您的快件将由快递员${NAME}上门取件，联系电话：${PHONE}`, `您的快件将由快递员${NAME}上门取件，联系电话：${PHONE}`],
      [`您的快件将由快递员${NAME}上门取件，取件地址：${ADDRESS}`, `您的快件将由快递员${NAME}上门取件`],
      [`您的快件将由快递员${NAME}上门取件，联系电话：${PHONE}，取件地址：${ADDRESS}`, `您的快件将由快递员${NAME}上门取件，联系电话：${PHONE}`],
      [`您的快件正在派送中，请您准备签收（快递员：${NAME}，联系电话：${PHONE}，营业部电话：${PHONE}）。京东已开启“号码保护”，您的电话号码不会被泄露，请放心接听！`,
        `您的快件正在派送中，请您准备签收（快递员：${NAME}，联系电话：${PHONE}，营业部电话：${PHONE}）`],
      [`您的快件已送达至【示例柜】，快递员：${NAME}，联系电话：${PHONE}，感谢您的信任`, `您的快件已送达至【示例柜】，快递员：${NAME}，联系电话：${PHONE}`],
    ] as const) expect(jdDomesticShown(raw), raw).toBe(shown);
  });

  it('names no signer of an earlier delivery once the parcel has moved on', () => {
    const scans = (...rows: [operateMessage: string, state: string][]) => {
      const data = history();
      data.obj[0]!.traceAllVoList[0]!.traceVoList = rows.map(([operateMessage, state], index) => (
        { operateMessage, trackDay: `2026-04-0${index + 1}`, trackTime: '10:00', state })) as never;
      return parseJdDomestic(data, NUMBER);
    };
    const signed: [string, string] = ['已签收，签收人：示例', '9'];
    expect(scans(signed, ['已签收', '9'])).toMatchObject({ current_stage: 'delivered', signed_by: '示例' });
    const later = scans(signed, ['您的快件正在派送中', '11000'], ['已签收', '9']);
    expect(later).toMatchObject({ current_stage: 'delivered' });
    expect(later).not.toHaveProperty('signed_by');
  });

  it('reads who signed, the recipient and the delivery address from a sentence, and never the sender\'s address', () => {
    expect(jdDomesticNames('已签收，签收人：示例，感谢您的信任')).toEqual({ signer: '示例', receiver: '', address: '' });
    expect(jdDomesticNames('您的快件已送达，签收人：已签收').signer).toBe('');
    expect(jdDomesticNames('您的快件已由【示例前台】签收')).toMatchObject({ signer: '示例前台' });
    expect(jdDomesticNames('Recipient name: Jane Example. Signed by Reception.')).toMatchObject({ signer: 'Reception', receiver: 'Jane Example' });
    const agreed = '已与收件人约定新的派送时间（2026-04-02 18:00），待再次派送，派送地址：示例市示例路1号';
    const data = history(); data.obj[0]!.traceAllVoList[0]!.traceVoList = [
      { operateMessage: '您的快件将由快递员示例上门取件，取件地址：示例市寄件路2号', trackDay: '2026-04-01', trackTime: '06:05', state: '200034' },
      { operateMessage: agreed, trackDay: '2026-04-02', trackTime: '11:40', state: '200003' }] as never;
    const result = parseJdDomestic(data, NUMBER);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: agreed, receiver_address: '示例市示例路1号' });
    expect(result).not.toHaveProperty('signed_by');
    expect(JSON.stringify(result)).not.toContain('寄件路');
    // The one who collects the parcel from its sender is not the courier of its round.
    expect(result).not.toHaveProperty('courier_name');
    data.obj[0]!.traceAllVoList[0]!.traceVoList.push({ operateMessage: '您的快件正在派送中，请您准备签收（快递员：示例某，联系电话：13800000000，营业部电话：0755-12345678）',
      trackDay: '2026-04-02', trackTime: '14:00', state: '11000' } as never);
    const round = parseJdDomestic(data, NUMBER);
    expect(round).toMatchObject({ current_stage: 'out_for_delivery', courier_name: '示例某', courier_phone: '13800000000' });
    expect(viewerText(round)).not.toMatch(/示例某|13800000000|示例路1号/);
    data.obj[0]!.traceAllVoList[0]!.traceVoList.pop();
    data.obj[0]!.traceAllVoList[0]!.traceVoList.pop();
    expect(parseJdDomestic(data, NUMBER)).not.toHaveProperty('receiver_address');
  });

  it('reads the step of a sentence that names a courier or the recipient without any name, phone or place', () => {
    const NAME = '张三', OTHER_NAME = '李四', PHONE = '10000000000', ADDRESS = '示例市示例路1号';
    const cases: Array<[string, string]> = [
      [`您的快件将由快递员${NAME}上门取件，联系电话：${PHONE}`, '您的快件将由快递员上门取件'],
      [`您的生鲜快件将由快递员${NAME}上门取件，联系电话：${PHONE}`, '您的生鲜快件将由快递员上门取件'],
      [`您的快件将由京东小哥${NAME}揽收`, '您的快件将由京东小哥揽收'],
      [`您的快件已转由快递员${NAME}，联系电话：${PHONE}，营业部电话：${PHONE}`, '您的快件已转由快递员'],
      [`您的快件将由快递员${NAME}上门取件，取件地址：${ADDRESS}`, '您的快件将由快递员上门取件'],
      [`已与收件人约定新的派送时间（2026-04-02 18:00），待再次派送，快递员电话：+86${PHONE}，营业部电话：+86${PHONE}`,
        '已与收件人约定新的派送时间（2026-04-02 18:00），待再次派送'],
      [`已与收件人约定新的派送时间（2026-04-02 18:00），待再次派送，派送地址：${ADDRESS}`, '已与收件人约定新的派送时间（2026-04-02 18:00），待再次派送'],
      [`您的快件正在派送中，请您准备签收（快递员：${NAME}，联系电话：${PHONE}，营业部电话：${PHONE}）。京东已开启“号码保护”，您的电话号码不会被泄露，请放心接听！`,
        '您的快件正在派送中，请您准备签收'],
      [`【生鲜快件提醒】您的生鲜快件正在派送中，请当面签收，签收后第一时间开箱验视并放入冰箱储存。（快递员：${NAME}，联系电话：${PHONE}）`,
        '【生鲜快件提醒】您的生鲜快件正在派送中，请当面签收，签收后第一时间开箱验视并放入冰箱储存'],
      [`您的快件已送达至【${OTHER_NAME}】，快递员：${NAME}，联系电话：${PHONE}，营业部电话：${PHONE}，感谢您的信任`, '您的快件已送达'],
      [`您的快件已送达给【${ADDRESS}】`, '您的快件已送达'],
      [`收件人地址休假停止办公，预计下次派送时间：2026-04-07 17:00，快递员：${NAME}，联系电话：${PHONE}，营业部电话：${PHONE}`, '收件人地址休假停止办公，预计下次派送时间：2026-04-07 17:00'],
      [`收件人地址休假停止办公，${NAME}${ADDRESS}`, '收件人地址休假停止办公'],
      [`快递员未成功联系上寄件人，预计下次取件时间：2026-04-02 09:00-11:00，快递员电话：${PHONE}`, '快递员未成功联系上寄件人，预计下次取件时间：2026-04-02 09:00-11:00'],
      [`快递员未成功联系上寄件人，${NAME}${PHONE}`, '快递员未成功联系上寄件人'],
      // A shape the phrases do not know is cut at its first contact word, as before.
      [`您的快件将由快递员${NAME}（${PHONE}）上门取件`, '您的快件将由'],
      [`已与收件人${NAME}约定派送时间，地址：${ADDRESS}`, '已与'],
      [`已与收件人约定${NAME}${ADDRESS}的派送时间`, '已与'],
      [`已与收件人约定${NAME}的派送时间`, '已与'],
    ];
    for (const [raw, kept] of cases) {
      const wording = jdDomesticWording(raw);
      expect(wording).toBe(kept);
      for (const leak of [NAME, OTHER_NAME, PHONE, '示例市', '示例路']) expect(wording).not.toContain(leak);
      expect(wording).not.toMatch(/\d{7,}/);
    }
  });

  it('reads the page\'s oldest-first rows newest first, so the newest scan sets the status', () => {
    const data = history();
    data.obj[0]!.traceAllVoList[0]!.traceVoList = [
      { operateMessage: '您的快件将由快递员示例上门取件，联系电话：10000000000', trackDay: '2026-04-01', trackTime: '06:05', state: '200034' },
      { operateMessage: '京东快递已取件', trackDay: '2026-04-01', trackTime: '10:05', state: '200001' },
      { operateMessage: '已与收件人约定新的派送时间（2026-04-02 18:00），待再次派送，快递员电话：10000000000', trackDay: '2026-04-02', trackTime: '11:40', state: '200003' },
      { operateMessage: '您的快件已送达，快递员：示例', trackDay: '2026-04-02', trackTime: '18:25', state: '10034' },
    ] as never;
    const result = parseJdDomestic(data, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '您的快件已送达，快递员：示例', last_update_local: '2026-04-02T18:25:00' });
    expect(result.events?.map(event => event.provider_code)).toEqual(['10034', '200003', '200001', '200034']);
    expect(result.events?.[1]).toMatchObject({ description: '已与收件人约定新的派送时间（2026-04-02 18:00），待再次派送，快递员电话：10000000000', stage: 'in_transit' });
  });

  it('refuses wrong identities, multiple records and malformed clocks', () => {
    const wrong = history(); wrong.obj[0]!.rawWaybillCode = OTHER;
    expect(() => parseJdDomestic(wrong, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const multi = history(); multi.obj.push(multi.obj[0]!);
    expect(() => parseJdDomestic(multi, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const bad = history(); bad.obj[0]!.traceAllVoList[0]!.traceVoList[0]!.createTime = '2026-02-30 12:00:00';
    expect(() => parseJdDomestic(bad, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps a row that only names a contact, which never sets the status', () => {
    for (const [message, name] of [['收件人：示例', '示例'], ['Recipient name: Jane Example', 'Jane Example']] as const) {
      const data = history(); data.obj[0]!.receiverName = '';
      data.obj[0]!.traceAllVoList[0]!.traceVoList[0]!.operateMessage = message;
      const result = parseJdDomestic(data, NUMBER);
      expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'In transit', last_update_local: '2026-04-02T10:20:00',
        receiver_name: name, events: [{ description: message, local_time: '2026-04-03T12:30:00' }, { description: 'In transit' }] });
      expect(result.events?.[0]).not.toHaveProperty('stage');
      expect(result).not.toHaveProperty('history_truncated');
      // Alone, it says nothing of the parcel.
      data.obj[0]!.traceAllVoList[0]!.traceVoList.pop();
      expect(() => parseJdDomestic(data, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('keeps usable history partial when a row is wordless', () => {
    for (const message of ['', undefined]) {
      const data = history(); data.obj[0]!.traceAllVoList[0]!.traceVoList[0]!.operateMessage = message as never;
      const result = parseJdDomestic(data, NUMBER);
      expect(result).toMatchObject({ history_truncated: true, current_stage: 'in_transit', events: [{ description: 'In transit' }] });
      expect(result.events).toHaveLength(1);
    }
  });

  it('does not turn all-wordless history into not-found or silently discard malformed rows', () => {
    const data = history();
    for (const row of data.obj[0]!.traceAllVoList[0]!.traceVoList) row.operateMessage = '';
    expect(() => parseJdDomestic(data, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    data.obj[0]!.traceAllVoList[0]!.traceVoList[0]!.createTime = '2026-02-30 12:00:00';
    expect(() => parseJdDomestic(data, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const typed = history(); typed.obj[0]!.traceAllVoList[0]!.traceVoList[0]!.operateMessage = {} as never;
    expect(() => parseJdDomestic(typed, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const wrong = history(); wrong.obj[0]!.rawWaybillCode = OTHER;
    wrong.obj[0]!.traceAllVoList[0]!.traceVoList[0]!.operateMessage = '';
    expect(() => parseJdDomestic(wrong, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('counts omitted rows toward the history bound', () => {
    const data = history();
    data.obj[0]!.traceAllVoList = Array.from({ length: 11 }, () => ({ categoryName: '', traceVoList:
      Array.from({ length: 200 }, () => ({ operateMessage: '', createTime: '2026-04-03 12:00:00' })) })) as never;
    expect(() => parseJdDomestic(data, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps a session error or empty result inconclusive and requires a bound explicit missing verdict', () => {
    for (const data of [{ code: -200010, obj: [] }, { code: 1, obj: [] }]) {
      expect(() => parseJdDomestic(data, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(() => parseJdDomestic({ code: 1, obj: [{ rawWaybillCode: NUMBER, exists: false }] }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'not_found' }));
    const empty = history(); empty.obj[0]!.traceAllVoList = [];
    expect(() => parseJdDomestic(empty, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('marks a bounded long history partial rather than hiding the omitted scans', () => {
    const data = history(); data.obj[0]!.traceAllVoList[0]!.traceVoList = Array.from({ length: 101 }, (_, i) =>
      ({ operateMessage: `Synthetic step ${i}`, createTime: '2026-04-03 12:00:00' })) as never;
    expect(parseJdDomestic(data, NUMBER)).toMatchObject({ history_truncated: true, events: expect.any(Array) });
    expect(parseJdDomestic(data, NUMBER).events).toHaveLength(100);
  });
});

describe('JD domestic recovery boundaries', () => {
  it('keeps the partial-history flag through tracking recovery for provider completion', async () => {
    const data = history(); data.obj[0]!.traceAllVoList[0]!.traceVoList[0]!.operateMessage = '';
    const { trawl } = client(data);
    const result = await new JdLogisticsTracker({ trawl, fetcher: async () => empty() }).fetch({ number: NUMBER });
    expect(result).toMatchObject({ history_truncated: true, events: [{ description: 'In transit' }] });
    expect(result.events).toHaveLength(1);
  });

  it('routes each series: mainland to the domestic page, JDW to the international feed, unseen ones to both', () => {
    for (const number of ['JD0146283975062', 'JDJ146283975062', 'JDK146283975062', 'JDV146283975062', 'JDX146283975062',
      'JDVA14628397506', 'JDVB14628397506', 'JDVC14628397506', 'JDVE14628397506', 'JDVF14628397506', 'JDAP14628397506', 'JDAZ14628397506']) expect(jdRoute(number), number).toBe('domestic');
    for (const number of ['JDW146283975062', 'VG14628397506', 'JD14628397506']) expect(jdRoute(number), number).toBe('international');
    for (const number of ['JD1146283975062', 'JDQ146283975062', 'JDAB14628397506']) expect(jdRoute(number), number).toBe('either');
  });

  it('asks the domestic page alone for a mainland series, whose waybills the international feed never holds', async () => {
    const { trawl, scrape } = client();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => empty());
    const result = await new JdLogisticsTracker({ trawl, fetcher }).fetch({ number: NUMBER });
    expect(result.events).toHaveLength(2); expect(fetcher).not.toHaveBeenCalled(); expect(scrape).toHaveBeenCalledTimes(1);
    expect(scrape.mock.calls[0]?.[0]).toMatchObject({ captureResponses: [JD_DOMESTIC_TRACK, JD_DOMESTIC_PROXY, JD_DOMESTIC_TRACK_NEW], skipHttp: true });
  });

  it('asks the international feed for a mainland series when no browser service is configured', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => empty());
    await expect(new JdLogisticsTracker({ fetcher }).fetch({ number: NUMBER })).rejects.toMatchObject({ reason: 'portal_not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('uses the browser only after an inconclusive international answer for an unseen series', async () => {
    const { trawl, scrape } = client(history(UNSEEN), { trackingNumberSubmitted: UNSEEN });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => empty());
    const result = await new JdLogisticsTracker({ trawl, fetcher }).fetch({ number: UNSEEN });
    expect(result.events).toHaveLength(2); expect(fetcher).toHaveBeenCalledTimes(1); expect(scrape).toHaveBeenCalledTimes(1);
  });

  it('an abstention preserves a challenge for the provider fallback without another JD call', async () => {
    const { trawl, scrape } = client();
    scrape.mockResolvedValue({ tier: 3, statusCode: 200, capturedResponses: [{ url: 'https://www.jdl.com/orderSearch/', status: 200,
      body: null, headers: {}, truncated: false, base64Encoded: false, error: 'jd-domestic-unreadable' }] } as never);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => empty());
    await expect(new JdLogisticsTracker({ trawl, fetcher }).fetch({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge', reason: 'verification_unreadable' });
    expect(fetcher).not.toHaveBeenCalled(); expect(scrape).toHaveBeenCalledTimes(1);
  });

  it('opens the page again on the next lookup after a declined verification', async () => {
    const { trawl, scrape } = client();
    scrape.mockResolvedValue({ tier: 3, statusCode: 200, capturedResponses: [{ url: 'https://www.jdl.com/orderSearch/', status: 200,
      body: null, headers: {}, truncated: false, base64Encoded: false, error: 'jd-domestic-unreadable' }] } as never);
    const tracker = new JdLogisticsTracker({ trawl, fetcher: async () => empty() });
    for (const opened of [1, 2]) {
      await expect(tracker.fetch({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge', reason: 'verification_unreadable' });
      expect(scrape).toHaveBeenCalledTimes(opened);
    }
  });

  it('opens the page once more when it never loaded, with the time left, and no third time', async () => {
    const hung = { tier: 3, statusCode: 0, capturedResponses: [{ url: 'https://www.jdl.com/orderSearch/', status: 0, error: 'jd-domestic-navigation' }] } as never;
    const signal = new AbortController().signal;
    const { trawl, scrape } = client();
    scrape.mockResolvedValueOnce(hung);
    expect((await jdDomesticLookup(trawl, NUMBER, signal, 45_000)).events).toHaveLength(2);
    expect(scrape).toHaveBeenCalledTimes(2);
    scrape.mockClear().mockResolvedValue(hung);
    await expect(jdDomesticLookup(trawl, NUMBER, signal, 45_000)).rejects.toMatchObject({ kind: 'transport' });
    expect(scrape).toHaveBeenCalledTimes(2);
    // Too little time for another load, and a page that answered with an error of its own, are not tried again.
    scrape.mockClear();
    await expect(jdDomesticLookup(trawl, NUMBER, signal, 19_000)).rejects.toMatchObject({ kind: 'transport' });
    scrape.mockResolvedValue({ tier: 3, statusCode: 502, capturedResponses: [{ url: 'https://www.jdl.com/orderSearch/', status: 502, error: 'jd-domestic-navigation' }] } as never);
    await expect(jdDomesticLookup(trawl, NUMBER, signal, 45_000)).rejects.toMatchObject({ kind: 'transport' });
    expect(scrape).toHaveBeenCalledTimes(2);
  });

  it('names a second hang by the page that never came, and running out of time only once the page was there', async () => {
    const stopped = (status: number, error: string) => ({ tier: 3, statusCode: status,
      capturedResponses: [{ url: 'https://www.jdl.com/orderSearch/', status, error }] }) as never;
    const signal = new AbortController().signal;
    const { trawl, scrape } = client();
    // The second load has less time than the browser's own limit for the page, so the lookup's time ends it.
    scrape.mockResolvedValueOnce(stopped(0, 'jd-domestic-navigation')).mockResolvedValueOnce(stopped(0, 'jd-domestic-budget'));
    await expect(jdDomesticLookup(trawl, NUMBER, signal, 45_000)).rejects.toMatchObject({ kind: 'transport', message: expect.stringContaining('did not load') as string });
    expect(scrape).toHaveBeenCalledTimes(2);
    scrape.mockClear().mockResolvedValue(stopped(200, 'jd-domestic-budget'));
    await expect(jdDomesticLookup(trawl, NUMBER, signal, 45_000)).rejects.toMatchObject({ kind: 'budget' });
    expect(scrape).toHaveBeenCalledTimes(1);
  });

  it('an older browser service or failed page setup stays a transport failure, not a false site challenge', async () => {
    const { trawl, scrape } = client();
    for (const capturedResponses of [[], [{ url: 'https://www.jdl.com/orderSearch/', status: 200, error: 'jd-domestic-unprepared' }]]) {
      scrape.mockResolvedValue({ tier: 3, statusCode: 200, capturedResponses } as never);
      await expect(jdDomesticBrowser(trawl, NUMBER, new AbortController().signal, 20000)).rejects.toMatchObject({ kind: 'transport' });
    }
  });

  it('reads the new search, which lists the waybill under trackData without saying it exists', async () => {
    const listed: Record<string, unknown> = { ...history().obj[0]! };
    delete listed.exists;
    const { trawl } = client({ code: 1, msg: '成功', obj: { passedCodes: [NUMBER], trackData: [listed] } }, { url: JD_DOMESTIC_TRACK_NEW });
    const result = await jdDomesticBrowser(trawl, NUMBER, new AbortController().signal, 20000);
    expect(result.events?.map(event => event.description)).toEqual(['已签收，签收人：示例', 'In transit']);
    expect(result).toMatchObject({ receiver_name: '示例收件人', signed_by: '示例' });
    expect(() => parseJdDomestic({ code: 1, obj: { trackData: [] } }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseJdDomestic({ code: 1, obj: { trackData: [{ ...listed, exists: false }] } }, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseJdDomestic({ code: 1, obj: [listed] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('the dialog for the last digits of a phone is an inconclusive answer, never a missing parcel or an outage', async () => {
    const { trawl, scrape } = client();
    scrape.mockResolvedValue({ tier: 3, statusCode: 200, capturedResponses: [{ url: 'https://www.jdl.com/orderSearch/', status: 200,
      body: null, headers: {}, truncated: false, base64Encoded: false, error: 'jd-domestic-phone_required' }] } as never);
    await expect(jdDomesticBrowser(trawl, NUMBER, new AbortController().signal, 20000))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'phone_required' });
  });

  it('gives the phone dialog\'s answer to every waybill without digits for a day, after a restart too', async () => {
    const asked = 'JDK146283975062', another = 'JDV257394086173';
    const { trawl, scrape } = client();
    scrape.mockResolvedValue({ tier: 3, statusCode: 200, capturedResponses: [{ url: 'https://www.jdl.com/orderSearch/', status: 200,
      body: null, headers: {}, truncated: false, base64Encoded: false, error: 'jd-domestic-phone_required' }] } as never);
    const saved: AdapterHold[] = [];
    const now = vi.spyOn(Date, 'now');
    try {
      const start = Date.UTC(2026, 3, 3);
      now.mockReturnValue(start);
      const key = `jd-logistics-phone-asked/${serviceTag('every guest')}`;
      // The page's demand, kept by the host across a restart.
      now.mockReturnValue(start - 60_000);
      await keepAdapterHolds({ load: async () => [{ key, until: start }], save: async hold => { saved.push(hold); } });
      const tracker = new JdLogisticsTracker({ trawl, fetcher: async () => empty() });
      const refused = (number: string) => expect(tracker.fetch({ number })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'phone_required' });
      await refused(asked);
      expect(scrape).not.toHaveBeenCalled();
      for (const [at, reads] of [[start, 1], [start + JD_PHONE_REST_MS - 1, 1], [start + JD_PHONE_REST_MS, 2]] as const) {
        now.mockReturnValue(at);
        await refused(asked); await refused(another);
        expect(scrape).toHaveBeenCalledTimes(reads);
      }
      expect(saved).toEqual([{ key, until: start + JD_PHONE_REST_MS }, { key, until: start + 2 * JD_PHONE_REST_MS }]);
      // The digits a reader gives are tried at once.
      await expect(tracker.fetch({ number: asked, phoneDigits: '4821' })).rejects.toMatchObject({ reason: 'phone_required' });
      expect(scrape).toHaveBeenCalledTimes(3);
    } finally { now.mockRestore(); resetAdapterHolds(); }
  });

  const listed = { rawWaybillCode: 'JDX146283975062', traceAllVoList: [{ traceVoList: [
    { operateMessage: '您的快件已送达，请开箱验视', trackDay: '2026-04-03', trackTime: '14:25', state: '10034' }] }] };

  it('gives the page the phone digits in the fragment, and a phone dialog\'s rest without them does not hold them back', async () => {
    const number = listed.rawWaybillCode;
    const { trawl, scrape } = client();
    const tracker = new JdLogisticsTracker({ trawl, fetcher: async () => empty() });
    scrape.mockResolvedValueOnce({ tier: 3, statusCode: 200, capturedResponses: [{ url: 'https://www.jdl.com/orderSearch/', status: 200,
      body: null, headers: {}, truncated: false, base64Encoded: false, error: 'jd-domestic-phone_required' }] } as never);
    await expect(tracker.fetch({ number })).rejects.toMatchObject({ reason: 'phone_required' });
    scrape.mockResolvedValueOnce({ tier: 3, statusCode: 200, capturedResponses: [{ url: JD_DOMESTIC_TRACK_NEW, status: 200, headers: {},
      truncated: false, base64Encoded: false, error: null, trackingNumberSubmitted: number, phoneDigitsSubmitted: true,
      body: JSON.stringify({ code: 1, obj: { trackData: [listed], passedCodes: [number], notPassedCodes: [], allNotPassedByNoData: false } }) }] } as never);
    await expect(tracker.fetch({ number, phoneDigits: ' 4821 ' })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(scrape.mock.calls.map(([request]) => (request as { url: string }).url)).toEqual([
      `https://www.jdl.com/orderSearch/?waybillCodes=${number}`,
      `https://www.jdl.com/orderSearch/?waybillCodes=${number}#trawl-phone-digits=4821`]);
    for (const phoneDigits of ['482', '48210', '48a1', '', null]) expect(jdPhoneDigits({ phoneDigits })).toBeUndefined();
  });

  it('asks for the digits again when the page refuses them, without reading the page for the same ones for a day', async () => {
    const number = 'JDX257394086173';
    const { trawl, scrape } = client();
    const tracker = new JdLogisticsTracker({ trawl, fetcher: async () => empty() });
    const refusal = (obj: unknown, extra = {}, code = 0) => ({ tier: 3, statusCode: 200, capturedResponses: [{ url: JD_DOMESTIC_TRACK_NEW, status: 200, headers: {},
      truncated: false, base64Encoded: false, error: null, trackingNumberSubmitted: number, phoneDigitsSubmitted: true, body: JSON.stringify({ code, obj }), ...extra }] } as never);
    scrape.mockResolvedValue(refusal({ passedCodes: [], notPassedCodes: [number], allNotPassedByNoData: false }));
    for (let asked = 0; asked < 2; asked++) {
      const refused: unknown = await tracker.fetch({ number, phoneDigits: '4821' }).catch((error: unknown) => error);
      expect(refused).toMatchObject({ kind: 'input_required', field: 'phoneDigits', reason: 'phone_digits_mismatch' });
      expect(String(refused)).not.toContain('4821');
    }
    expect(scrape).toHaveBeenCalledTimes(1);
    scrape.mockResolvedValueOnce(refusal({ passedCodes: [], notPassedCodes: [number], allNotPassedByNoData: false }, {}, 1));
    await expect(tracker.fetch({ number, phoneDigits: '1111' })).rejects.toMatchObject({ kind: 'input_required' });
    expect(scrape).toHaveBeenCalledTimes(2);
    // No waybill at all, a failure's code, another waybill, or a reply to a search without digits says nothing of the digits.
    for (const answer of [refusal({ passedCodes: [], notPassedCodes: [number], allNotPassedByNoData: true }),
      refusal({ passedCodes: [], notPassedCodes: [number] }, {}, -200010), refusal({ notPassedCodes: [OTHER] }), refusal({ passedCodes: [], notPassedCodes: [number] }, { phoneDigitsSubmitted: undefined })]) {
      scrape.mockResolvedValueOnce(answer);
      await expect(tracker.fetch({ number, phoneDigits: '2222' })).rejects.toMatchObject({ kind: 'indeterminate' });
    }
  });

  it('keeps the address with the digits out of a failure of the browser service', async () => {
    const { trawl, scrape } = client();
    const diagnostics = { url: 'https://browser.test/#trawl-phone-digits=4821', durationMs: 5 } as never;
    for (const error of [new UpstreamHttpError('JD Logistics', 502, undefined, undefined, diagnostics), new UpstreamNetworkError('JD Logistics', new Error('reset'), diagnostics)]) {
      scrape.mockRejectedValueOnce(error);
      const failure = await jdDomesticBrowser(trawl, NUMBER, new AbortController().signal, 20000, '4821').catch((caught: unknown) => caught);
      expect(failure).toBeInstanceOf(error.constructor); expect((failure as { request?: unknown }).request).toBeUndefined();
    }
  });

  it('a matching international answer takes precedence without any browser request', async () => {
    const { trawl, scrape } = client();
    const data = { code: 1, data: [{ waybillNo: UNSEEN, waybillNum: 1, wayBillTrackItemDtoList: [{ waybillNo: UNSEEN,
      trackNodeList: [{ operatorTime: '2026-04-03T12:00:00+08:00', operatorDesc: 'In transit' }] }] }] };
    const result = await new JdLogisticsTracker({ trawl, fetcher: async () => new Response(JSON.stringify(data)) }).fetch({ number: UNSEEN });
    expect(result.events).toHaveLength(1); expect(scrape).not.toHaveBeenCalled();
  });

  it('never changes an international answer or runs a browser on an unrelated shape or HTTP recognition', async () => {
    const { trawl, scrape } = client();
    const factory = adapter({ trawl, fetcher: async () => empty(), recorder: NOOP_RECORDER, env: {}, browserExecutablePath: null });
    await expect(factory.recognize!(NUMBER, {})).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(scrape).not.toHaveBeenCalled();
    await expect(new JdLogisticsTracker({ trawl, fetcher: async () => empty() }).fetch({ number: 'JDW146283975062' }))
      .rejects.toMatchObject({ reason: 'portal_not_found' });
    expect(scrape).not.toHaveBeenCalled();
  });

  it('refuses an unbound capture and keeps a later refusal instead of an earlier history', async () => {
    const { trawl, scrape } = client(history(), { trackingNumberSubmitted: OTHER });
    await expect(jdDomesticBrowser(trawl, NUMBER, new AbortController().signal, 20000)).rejects.toMatchObject({ kind: 'schema' });
    scrape.mockResolvedValue({ tier: 3, statusCode: 200, capturedResponses: [
      { url: JD_DOMESTIC_TRACK, status: 200, body: JSON.stringify(history()), trackingNumberSubmitted: NUMBER },
      { url: JD_DOMESTIC_TRACK, status: 403, body: null, trackingNumberSubmitted: NUMBER },
    ] } as never);
    await expect(jdDomesticBrowser(trawl, NUMBER, new AbortController().signal, 20000)).rejects.toMatchObject({ kind: 'challenge' });
  });
});

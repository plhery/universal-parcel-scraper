import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';

// A made-up number, and the system's answer for a number it does not know.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = JSON.stringify({ data: [{ CNum: UNKNOWN, OtherName: '', OtherNum: '', list: [], ErrorCode: 'NotExistsCNum',
  ErrorMsg: '[运单号/转运单号]不存在!' }], code: 0, msg: '获取成功' });
// The reply to the public waybill of `numbers.json`, its courier's number replaced and the recipient's fields invented.
const WAYBILL = '1234359';
const ROWS = [['2025-08-08 23:38:03', '运单创建成功'], ['2025-08-10 06:11:05', '（美国 - 迈阿密）您的包裹已揽收 进入爱淘操作中心'],
  ['2025-08-10 21:18:38', '（美国-迈阿密）您的包裹核对完毕，准备发货'], ['2025-08-12 20:50:27', '（美国- 迈阿密）您的包裹已从爱淘操作中心出库，到达迈阿密机场仓库'],
  ['2025-08-13 22:47:45', '(美国 - 迈阿密）您的包裹已进入机舱等待起飞'], ['2025-08-14 08:18:06', '（美国 - 迈阿密）干线航班已从美国MIA起飞，发往中国途中'],
  ['2025-08-19 03:53:08', '您的包裹航班安全落地'], ['2025-08-20 10:24:36', '您的包裹已经安全到达清关口岸'],
  ['2025-08-20 19:57:40', '您的包裹正在办理清关手续'],
  ['2025-08-22 19:28:23', '顺丰已揽收，您的包裹正在派送中 （如未显示派送信息即为海关正常抽检，请耐心等待，敬请谅解）']];
const FOUND = JSON.stringify({ data: [{ CNum: WAYBILL, OtherName: '顺丰快递', OtherNum: 'SF0000000000000', kouan: 'none', phone4: '0000',
  list: ROWS.map(([time, context]) => ({ time, context, CNCode: '', Remark: '', KDNStatus: '' })), ErrorCode: '', ErrorMsg: '',
  OrderRecipientName: '某*', OrderRecipientAddress: '某省某市****' }], code: 0, msg: '获取成功' });
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('iTao Express', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['iTao Express', '爱淘速递']) expect(carrierIdFromName(name), name).toBe('itao-express');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('itao-express');
  });

  it('asks the firm’s FlowLink tenant as its tracking page does, and reads NotExistsCNum as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`http://flowlinkitaoexpress.changyunda.cn/APIAdmin/Account/TrackingSelectDomain?CNum=${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: '', headers: { Origin: 'https://www.itaoexpress.com', Referer: 'https://www.itaoexpress.com/' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the firm’s own rows and the hand-off to SF Express', async () => {
    const result = await adapter(environment(vi.fn<typeof fetch>().mockImplementation(async () => reply(FOUND)))).track({ number: WAYBILL });
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', destination_country: 'CN',
      delivery_carrier: 'sf-express', delivery_tracking_number: 'SF0000000000000', last_update_local: '2025-08-22T19:28:23' });
    expect(result.events!.map((event) => event.stage).reverse()).toEqual(['registered', 'accepted', 'in_transit', 'in_transit', 'in_transit',
      'in_transit', 'in_transit', 'customs', 'customs', 'in_transit']);
    expect(new Set(result.events!.map((event) => event.stage_source))).toEqual(new Set(['carrier_map']));
    expect(result).toMatchObject({ receiver_name: '某*', receiver_address: '某省某市' });
    expect(viewerText(result)).not.toMatch(/某|phone4/);
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(31)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseOuttrackReply } from '../hye/outtrack.js';
import { adapter, QIAOJIE } from './adapter.js';

// A made-up number, and the system's answer for a number the firm does not hold.
const UNKNOWN = 'TEST0000000001';
const answer = (body: unknown[]) => JSON.stringify({ body, message: '请求成功', result_code: 0, solution: '请求成功', traceId: '1796166721446UVVho0Y7' });
const reply = (body: string) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const row = (scanTime: string, scanCode: string, remark: string, scanStation = 'UNITED STATES OF AMERICA') =>
  ({ scanTime, scanCode, scanStation, ctrStation: null, scanno: null, scanStatus: '干线其他状态', remark });
const parse = (scans: unknown[]) => parseOuttrackReply(answer([{ jobno: UNKNOWN, refno: null, referenceno: null, destName: '美国', podInfoDTOList: scans }]), UNKNOWN, QIAOJIE);

describe('Qiaojie International Logistics on HYE’s 跨境V5 TMS', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Qiaojie International Logistics', '巧捷国际物流']) expect(carrierIdFromName(name), name).toBe('qiaojie-international');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('qiaojie-international');
  });

  it('asks HYE’s API under its own company code as its guest page does, and reads an empty body as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(answer([])));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0]))
      .toBe(`https://vip.hyeline.net/tms-saas-oms/oms/tms/tracequery/out/list?noList=${UNKNOWN}&queryType=1&companyId=34&companyNo=QIL`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', headers: { Referer: 'https://tms.qiaojiexp.net/' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('dates every row on China’s clock and places no row at the destination alone, nor at a ZIP+4 block', () => {
    const result = parse([
      row('2026/03/12 08:30', 'OK', 'Parcel has been delivered.(Other secured locations)', 'Sampleton,TX,75001-0199,US'),
      row('2026/03/11 20:40', 'YS', 'Parcel is out for delivery.', 'Sampleton,TX,US'),
      row('2026/03/06 11:20', 'PODD', '出发港 - 出发'),
      row('2026/03/03 10:00', 'PU', '已收货', 'EXAMPLE'),
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_update: '2026-03-12T08:30:00+08:00', last_update_local: '2026-03-12T08:30:00', destination_country: 'US' });
    expect(result.events!.map((event) => [event.time, event.time_zone, event.time_zone_basis, event.location, event.stage])).toEqual([
      ['2026-03-12T08:30:00+08:00', 'Asia/Shanghai', 'carrier', 'Sampleton,TX,75001,US', 'delivered'],
      ['2026-03-11T20:40:00+08:00', 'Asia/Shanghai', 'carrier', 'Sampleton,TX,US', 'out_for_delivery'],
      ['2026-03-06T11:20:00+08:00', 'Asia/Shanghai', 'carrier', undefined, 'in_transit'],
      ['2026-03-03T10:00:00+08:00', 'Asia/Shanghai', 'carrier', 'EXAMPLE', 'accepted'],
    ]);
  });

  it('reads the partner’s truck between facilities as transit under a code of the delivery steps', () => {
    const [truck] = parse([row('2026/03/10 18:00', 'OO', 'Loaded onto a vehicle')]).events!;
    expect(truck).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
    const stageOf = (description: string) => statusMapAnswer({ carrier: 'qiaojie-international', providerCode: null, description });
    expect(stageOf('Parcel received by ABC01.')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    for (const other of ['Parcel received by neighbour.', 'Parcel has been delivered to the wrong address.']) expect(stageOf(other), other).toEqual({ kind: 'unknown' });
  });
});

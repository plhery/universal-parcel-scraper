import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, HYE } from './adapter.js';
import { normalizeOuttrackNumber, outtrackLookupUrl, outtrackScanText, OuttrackTracker, parseOuttrackReply } from './outtrack.js';

// A made-up number, and the system's answer for a number the firm does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const answer = (body: unknown[], change: Record<string, unknown> = {}) => JSON.stringify({ body, message: '请求成功', result_code: 0,
  solution: '请求成功', traceId: '1796166721446UVVho0Y7', ...change });
const NOT_FOUND = answer([]);
const scan = (scanTime: string, change: Record<string, unknown>) => ({ scanTime, scanCode: null, scanStation: null, ctrStation: null,
  scanno: null, scanStatus: null, remark: null, ...change });
const waybill = (scans: unknown[], change: Record<string, unknown> = {}) => ({ jobno: UNKNOWN, refno: 'REF12345', referenceno: null,
  sdDate: '2026-11-16', destName: 'US', hubInCode: '', podInfoDTOList: scans, ...change });
// A synthetic found reply in the shape the guest page reads: scans newest first, each a wall clock, a code and its parts.
const FOUND = answer([waybill([
  scan('2026-11-20 08:15:00', { scanCode: 'DF', scanStation: '深圳', ctrStation: '洛杉矶', scanno: 'TN0000000001' }),
  scan('2026-11-18 09:05', { scanCode: 'PU', scanStation: '深圳' }),
  scan('2026-11-17 17:30:12', { scanCode: 'XX', remark: 'Shipment information received' }),
])]);
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('HYE International Logistics on the 跨境V5 TMS', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['HYE International Logistics', '环洋国际物流']) expect(carrierIdFromName(name), name).toBe('hye');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('hye');
  });

  it('asks the firm’s API with a GET as its guest page does, and reads an empty body as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0]))
      .toBe(`https://vip.hyeline.net/tms-saas-oms/oms/tms/tracequery/out/list?noList=${UNKNOWN}&queryType=1&companyId=34&companyNo=HYE`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Referer: 'https://tms.hyexp.net/' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the waybill’s scans newest first on their wall clocks, worded from their codes as the page words them', () => {
    const result = parseOuttrackReply(FOUND, UNKNOWN, HYE);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-11-20T08:15:00', expected_delivery: null,
      destination_country: 'US', last_status_text: '快件已离开【深圳】，下一网点是【洛杉矶】，转运单号【TN0000000001】' });
    expect(result.events!.map((event) => [event.local_time, event.location, event.description])).toEqual([
      ['2026-11-20T08:15:00', '深圳', '快件已离开【深圳】，下一网点是【洛杉矶】，转运单号【TN0000000001】'],
      ['2026-11-18T09:05:00', '深圳', '【深圳】已收到快件'],
      ['2026-11-17T17:30:12', undefined, 'Shipment information received'],
    ]);
    for (const event of result.events!) expect(event).not.toHaveProperty('time');
    expect(JSON.stringify(result)).not.toMatch(/REF12345|2026-11-16/u);
    const bound = (destName: unknown) => parseOuttrackReply(answer([waybill([scan('2026-11-18 09:05', { remark: '已收货' })], { destName })]), UNKNOWN, HYE).destination_country;
    expect(['AU-澳大利亚', '南非', '', null].map(bound)).toEqual(['AU', 'ZA', undefined, undefined]);
  });

  it('reads its own rows and the line it hands parcels for South Africa to by its map, and places no status row at the destination it carries', () => {
    const status = (scanTime: string, scanCode: string, remark: string) => scan(scanTime, { scanCode, scanStation: 'South Africa', remark,
      scanStatus: '交货其他状态' });
    const scans = [
      status('2026/11/24 16:20', 'O1', 'Outbound from BUFFALO China warehouse'),
      status('2026/11/24 08:40', 'O1', 'Scanned in at Buffalo China warehouse: [example]'),
      status('2026/11/24 08:10', 'AADTS', '到达国内航站楼'),
      status('2026/11/24 08:10', 'BDTC', '批量交付给运营商'),
      status('2026/11/24 08:10', 'PDB', '由当地港口的本地运营商接送'),
      status('2026/11/23 18:00', 'OCO', '操作中心出库'),
      status('2026/11/23 07:01', 'O1', 'Order Confirmed'),
      status('2026/11/23 07:00', 'PAOC', '操作中心处理中'),
      scan('2026/11/22 11:00', { scanCode: 'PU', scanStation: 'EXAMPLE', remark: '已收货', scanStatus: '收货' }),
    ];
    const body = answer([waybill(scans, { destName: '南非' })]);
    const result = parseOuttrackReply(body, UNKNOWN, HYE);
    expect(result.events!.map((event) => [event.description, event.location, event.stage, event.stage_source])).toEqual([
      ['Outbound from BUFFALO China warehouse', undefined, 'in_transit', 'carrier_map'],
      ['Scanned in at Buffalo China warehouse: [example]', undefined, 'in_transit', 'carrier_map'],
      ['到达国内航站楼', undefined, 'in_transit', 'carrier_map'],
      ['批量交付给运营商', undefined, 'in_transit', 'carrier_map'],
      ['由当地港口的本地运营商接送', undefined, 'in_transit', 'carrier_map'],
      ['操作中心出库', undefined, 'in_transit', 'carrier_map'],
      ['Order Confirmed', undefined, 'registered', 'carrier_map'],
      ['操作中心处理中', undefined, 'in_transit', 'carrier_map'],
      ['【EXAMPLE】已收到快件', 'EXAMPLE', 'accepted', 'carrier_map'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', destination_country: 'ZA' });
    expect(statusMapAnswer({ carrier: 'hye', providerCode: null, description: 'Order Confirmed' })).toEqual({ kind: 'mapped', stage: 'registered' });
    // Another firm on the system keeps a status row's station, and takes the shared wording rules alone.
    const other = parseOuttrackReply(body, UNKNOWN, { ...HYE, statusMap: undefined, destinationStations: undefined });
    expect(other.events!.find((event) => event.description === '操作中心出库')).toMatchObject({ location: 'South Africa' });
    expect(other.events!.find((event) => event.description === '操作中心出库')).not.toHaveProperty('stage');
  });

  it('words each code as the page does, leaving out the parts a scan leaves empty', () => {
    const words = (change: Record<string, unknown>) => outtrackScanText(scan('2026-11-20 08:15:00', change));
    expect(words({ scanCode: 'AF', scanStation: '洛杉矶', ctrStation: '深圳' })).toBe('快件到达【洛杉矶】，上一网点是【深圳】');
    expect(words({ scanCode: 'DF', scanStation: '深圳' })).toBe('快件已离开【深圳】');
    expect(words({ scanCode: 'DA', scanStation: '深圳' })).toBe('快件已由【深圳】发出');
    expect(words({ scanCode: 'PK', scanStation: '义乌' })).toBe('【义乌】已取到快件');
    expect(words({ scanCode: 'TN', scanno: 'ABC123' })).toBe('转【ABC123】');
    expect(words({ scanCode: 'BC', scanStation: '深圳', scanno: 'JJ1' })).toBe('【深圳】已做班次交接扫描，交接单号【JJ1】');
    expect(words({ scanCode: 'ST', scanStatus: '已签收', remark: 'ignored' })).toBe('已签收');
    expect(words({ scanCode: 'RRD', scanStatus: '重派', scanno: 'R1' })).toBe('重派【R1】');
    expect(words({ scanCode: 'RT', remark: '快递', scanno: 'R2' })).toBe('退返客户,退返方式为<快递>;<R2>');
    expect(words({ scanCode: 'ZZ', remark: 'Arrived at the delivery station' })).toBe('Arrived at the delivery station');
  });

  it('turns scans that come oldest first around, and drops repeated and empty scans', () => {
    const scans = [
      scan('2026-11-17 17:30:12', { remark: '已下单' }),
      scan('2026-11-17 17:30:12', { remark: '已下单' }),
      scan('2026-11-18 09:05:00', { remark: '' }),
      scan('2026-11-20 08:15:00', { remark: 'Delivered' }),
    ];
    const result = parseOuttrackReply(answer([waybill(scans)]), UNKNOWN, HYE);
    expect(result.events!.map((event) => event.description)).toEqual(['Delivered', '已下单']);
  });

  it('reads the waybill that carries the number asked, by any of its numbers, and refuses a reply for others', () => {
    const scans = [scan('2026-11-20 08:15:00', { remark: 'In transit' })];
    const other = waybill(scans, { jobno: 'HYE000000001', refno: 'X1' });
    expect(parseOuttrackReply(answer([other, waybill(scans, { jobno: 'HYE000000002', referenceno: UNKNOWN })]), UNKNOWN, HYE).events).toHaveLength(1);
    expect(() => parseOuttrackReply(answer([other]), UNKNOWN, HYE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('never reads a failed or malformed reply as not found', () => {
    const read = (body: string) => () => parseOuttrackReply(body, UNKNOWN, HYE);
    expect(read(JSON.stringify({ message: '客户不存在！', result_code: 200137, solution: '客户不存在！' }))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(JSON.stringify({ message: '请求成功', result_code: 0 }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([waybill([scan('1763600000000', { remark: 'x' })])]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([waybill([scan('2026-02-30 08:15:00', { remark: 'x' })])]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([waybill([])]))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(read(answer([waybill([], { podInfoDTOList: null })]))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new OuttrackTracker(HYE, { fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for, and refuses a tenant it cannot address', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG']) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeOuttrackNumber('hye-12 345', 'HYE')).toBe('HYE-12345');
    expect(() => outtrackLookupUrl({ ...HYE, api: 'https://vip.hyeline.net/tms-saas-oms' }, UNKNOWN)).toThrow(TypeError);
    expect(() => outtrackLookupUrl({ ...HYE, companyId: '34&x=1' }, UNKNOWN)).toThrow(TypeError);
  });
});

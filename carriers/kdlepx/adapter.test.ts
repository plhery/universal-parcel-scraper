import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, KdlepxTracker, normalizeKdlepxNumber, parseKdlepxReply } from './adapter.js';

// A made-up number, and the tracker's answer for a number it does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"found":false}';
const stage = (key: string, label: string, time: string | null, note = '') => ({ stage: key, label, reached: time !== null, time, note });
// A synthetic found reply in the shape the tracking page's script reads.
const shipment = (extra: Record<string, unknown> = {}) => JSON.stringify({
  found: true, trackingNo: UNKNOWN, currentStage: 'arrived_warehouse', delivered: false,
  timeline: [
    stage('received', '深圳仓已收货', '2026-11-18T02:10:00.000Z'),
    stage('outbound', '出仓', '2026-11-18T10:00:00.000Z'),
    stage('flight_departed', '航班起飞', '2026-11-19T01:30:00.000Z', 'NH934'),
    stage('arrived_jp_airport', '抵达日本', '2026-11-19T06:00:00.000Z'),
    stage('jp_cleared', '清关完成', '2026-11-20T03:00:00.000Z'),
    stage('arrived_warehouse', '到达海外仓', '2026-11-20T08:00:00.000Z'),
  ],
  carrier: 'sagawa', carrierName: '佐川急便', deliveryNo: '3601-2345-6789', carrierLastScrapedAt: '2026-11-21T09:00:00.000Z',
  carrierOfficialUrl: 'https://k2k.sagawa-exp.co.jp/', carrierEvents: [
    { time: '2026/11/21 09:12', status: '集荷', detail: '荷物を受け付けました', location: '東京営業所' },
    { time: '2026/11/21 15:40', status: '配達中', detail: '', location: '東京営業所' },
    { time: '11/22 10:00', status: '不明', detail: '', location: '' },
  ], ...extra });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('KDLEPX', () => {
  it('takes the firm’s name and claims no shape', () => {
    expect(carrierIdFromName('KDLEPX')).toBe('kdlepx');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('kdlepx');
  });

  it('asks the lookup the tracking page asks and reads found: false as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://track.kdlepx.com/api/track/${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual' });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the line’s reached stages and the Japanese carrier’s rows newest first, naming that carrier', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(shipment()));
    const result = await adapter(environment(fetcher)).track({ number: UNKNOWN });
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.provider_code, event.description])).toEqual([
      ['2026-11-21T15:40:00', undefined, '配達中'],
      ['2026-11-21T09:12:00', undefined, '集荷 - 荷物を受け付けました'],
      ['2026-11-20T08:00:00.000Z', 'arrived_warehouse', '到达海外仓'],
      ['2026-11-20T03:00:00.000Z', 'jp_cleared', '清关完成'],
      ['2026-11-19T06:00:00.000Z', 'arrived_jp_airport', '抵达日本'],
      ['2026-11-19T01:30:00.000Z', 'flight_departed', '航班起飞 - NH934'],
      ['2026-11-18T10:00:00.000Z', 'outbound', '出仓'],
      ['2026-11-18T02:10:00.000Z', 'received', '深圳仓已收货'],
    ]);
    expect(result.events![0]).toMatchObject({ location: '東京営業所' });
    expect(result.events!.at(-1)).toMatchObject({ stage: 'accepted', stage_source: 'carrier_map' });
    expect(result).toMatchObject({ status: 'out_for_delivery', last_update: null, last_update_local: '2026-11-21T15:40:00',
      delivery_carrier: 'sagawa', delivery_tracking_number: '360123456789' });
  });

  it('reads the page’s delivered flag as delivered, and a stage list with nothing reached as no history', () => {
    expect(parseKdlepxReply(shipment({ delivered: true }), UNKNOWN)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    const unreached = shipment({ timeline: [stage('received', '深圳仓已收货', null)], carrier: null, carrierEvents: [] });
    expect(() => parseKdlepxReply(unreached, UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    const early = parseKdlepxReply(shipment({ timeline: [stage('received', '深圳仓已收货', '2026-11-18 10:10:00')], carrier: null,
      carrierName: null, carrierEvents: [] }), UNKNOWN);
    expect(early).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_update_local: '2026-11-18T10:10:00' });
    expect(early).not.toHaveProperty('delivery_carrier');
  });

  it('never reads another number, a malformed or challenged reply as not found', () => {
    const read = (body: string) => () => parseKdlepxReply(body, UNKNOWN);
    expect(read(shipment({ trackingNo: 'TEST0000000002' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"error":"未登录或登录已过期"}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(shipment({ timeline: null }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(shipment({ timeline: [stage('received', '深圳仓已收货', 'yesterday')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(shipment({ timeline: [stage('received', '深圳仓已收货', '2026-02-30 10:00')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html><h1>502 Bad Gateway</h1></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable, and sends nothing for a bad number', async () => {
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('{"error":"未登录或登录已过期"}', { status: 401 }));
    await expect(new KdlepxTracker({ fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['T1', 'TEST/0001', 'ABCDEFG', '1'.repeat(41)]) {
      await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(unused).not.toHaveBeenCalled();
    expect(normalizeKdlepxNumber('test 0000000001')).toBe(UNKNOWN);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseHualeiTrack } from '../gzyl/hualei.js';
import { adapter, ClaTracker } from './adapter.js';
import { CLA, CLA_ORIGIN } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = 'YLE999999999970';
// The shipper's order number, which the tracker shows as the shipment's tracking number.
const ORDER = '7000000000000001';
const READ_AT = Date.parse('2026-12-22T03:00:00Z');
const row = (track_date: string, track_content: string, track_kind = '', track_location = '') => ({
  track_date, track_createdate: track_date, track_content, track_kind, track_location,
});
/** A synthetic record in the shape CLA's tracker answers, newest row first, on an air line to the United Arab Emirates. */
const record = (rows: readonly ReturnType<typeof row>[], waybill = NUMBER) => [{ ack: 'true', data: [{
  trackingNumber: ORDER, referenceNumber: ORDER, business_seqinvoicecode: waybill, consigneeCountry: 'AE',
  productKindName: '空派专线', businessStatusCode: 'TS', trackDetails: rows,
}] }];
const LINE = [
  row('2026-12-18 18:35:51', 'This shipment is waiting flight-已出货,等待航班起飞'),
  row('2026-12-16 17:03:40', '货物离开操作中心', 'SHIPMENT', 'can'),
  row('2026-12-16 17:03:31', '到达收货点', 'ARRIVAL', 'can'),
  row('2026-12-16 17:01:00', '货物电子信息已经收到'),
];
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });

describe('CLA numbers', () => {
  it('claims YLE and twelve digits, not DHLink’s YLE numbers, and reads the number out of a link to its tracker', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'cla', confidence: 'high', candidates: ['cla'] });
    for (const other of ['YLE99999999997', 'YLE9999999999700', 'YLF999999999970', 'YLEAA9999999970YQ']) {
      expect(detectCarrierMatch(other).candidates, other).not.toContain('cla');
    }
    expect(detectCarrierMatch('YLEAA9999999970YQ').candidates).toContain('dhlink');
    expect(parseTrackingInput(`http://www.claexpress.com:8082/trackIndex.htm?documentCode=${NUMBER}`)).toMatchObject({ trackingNumber: NUMBER, carrier: 'cla' });
  });
});

describe('CLA tracking adapter', () => {
  it('asks its own Hualei tracker over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(record(LINE)));
    await expect(new ClaTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER.toLowerCase())).resolves.toMatchObject({ status: 'in_transit' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method ?? 'GET'])).toEqual([[`${CLA_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`, 'GET']]);
    expect(CLA_ORIGIN).toBe('http://www.claexpress.com:8082');
    expect(adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }))
      .toMatchObject({ id: 'cla', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('shows the warehouse’s rows in English, in Guangzhou, on Beijing’s clock', () => {
    const result = parseHualeiTrack(record(LINE), NUMBER, CLA, READ_AT)!;
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', destination_country: 'AE',
      service_name: 'Air Freight Line', last_status_text: 'Shipped, waiting for the flight to depart', last_update: '2026-12-18T18:35:51+08:00',
    });
    expect(result.events!.map(({ time, description, location, stage }) => [time, description, location, stage])).toEqual([
      ['2026-12-18T18:35:51+08:00', 'Shipped, waiting for the flight to depart', undefined, 'in_transit'],
      ['2026-12-16T17:03:40+08:00', 'Goods leave the operation center', 'Guangzhou, China', 'in_transit'],
      ['2026-12-16T17:03:31+08:00', 'Arrived at the receiving point', 'Guangzhou, China', 'accepted'],
      ['2026-12-16T17:01:00+08:00', 'The electronic cargo information has been received', undefined, 'registered'],
    ]);
  });

  it('keeps the wall clock of a row a partner abroad writes', () => {
    const result = parseHualeiTrack(record([row('2026-12-20 09:10:00', 'Delivered', '', 'Dubai'), ...LINE]), NUMBER, CLA, READ_AT)!;
    expect(result).toMatchObject({ status: 'delivered', last_update: null, last_update_local: '2026-12-20T09:10:00' });
    expect(result.events![0]).toMatchObject({ local_time: '2026-12-20T09:10:00', location: 'Dubai' });
    expect(result.events![0]).not.toHaveProperty('time');
  });

  it('takes no record of another waybill', () => {
    expect(() => parseHualeiTrack(record(LINE, 'YLE999999999971'), NUMBER, CLA, READ_AT)).toThrow(/another shipment/);
  });

  it('maps every wording it lists by wording alone, and the app reads the map', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    expect(statusMapAnswer({ carrier: 'cla', providerCode: 'SHIPMENT', description: '货物离开操作中心' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'cla', providerCode: 'SHIPMENT', description: 'synthetic scan' })).toEqual({ kind: 'unknown' });
  });
});

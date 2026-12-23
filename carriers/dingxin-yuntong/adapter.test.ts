import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseHualeiTrack } from '../gzyl/hualei.js';
import { adapter, TENANT } from './adapter.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// A made-up number, which the tracker answers as unknown.
const UNKNOWN = 'TEST0000000001';
// Made-up numbers: Dingxin Yuntong's own, and one DHL's rule claims whole.
const OWN = 'FF99999999A9999';
const DHL = '00340434647999999993';
// A synthetic record of its line to Germany, in the tenant's shape, newest row first.
const ROWS: readonly (readonly [content: string, clock: string, place: string])[] = [
  ['Shipment arrived at airport(中文:货物到达港口)', '2026-03-13 16:05:00', 'BE'],
  ['Shipment departed from airport(中文:货物离开起运港)', '2026-03-12 11:40:00', 'CN'],
  ['The shipment is in transit to DHL', '2026-03-11 18:20:00', ''],
  ['Shipment departed from facility(中文:快件操作完成)', '2026-03-10 21:30:00', 'CN'],
  ['Shipment arrived at facility(中文:快件到达作业中心)', '2026-03-10 20:10:00', 'CN'],
  ['货物离开PT操作中心', '2026-03-10 17:45:00', 'PT'],
  ['到达PT收货点', '2026-03-10 17:15:00', 'PT'],
  ['The instruction data for this shipment have been provided by the sender to DHL electronically', '2026-03-10 09:05:00', ''],
  ['Shipment information received(中文:快件电子信息已经收到)', '2026-03-10 09:00:00', ''],
];
const track = () => [{ ack: 'true', data: [{
  businessId: '1000001', businessStatus: '转运中', businessStatusCode: 'TS', business_seqinvoicecode: OWN, channel_name: '', consigneeCountry: 'DE',
  customer_code: 'TESTDX', productKindName: 'DHL-欧洲双清快线', referenceNumber: 'TESTREF0000001', trackContent: ROWS[0]![0], trackDate: ROWS[0]![1],
  trackLocation: ROWS[0]![2], trackSignperson: '', trackingNumber: DHL,
  trackDetails: ROWS.map(([content, clock, place], index) => ({ business_id: '1000001', track_content: content, track_createdate: '2026-03-14 10:00:00',
    track_date: clock, track_id: String(20000001 + index), track_kind: '', track_location: place, track_signperson: '' })),
}] }];
const shared = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const unknownReplies = () => vi.fn<typeof fetch>().mockResolvedValueOnce(reply(shared('no-track.json')))
  .mockResolvedValueOnce(reply(shared('page-unknown.html').replaceAll('NOTFOUND000001', UNKNOWN)));

describe('Dingxin Yuntong', () => {
  it('takes the forwarder’s names, offers its own layout with low confidence and reads the number out of a link to its tracker', () => {
    for (const name of ['Dingxin Yuntong', '鼎信运通', '深圳市鼎信运通国际供应链有限公司', 'DXG']) expect(carrierIdFromName(name), name).toBe('dingxin-yuntong');
    expect(detectCarrierMatch(OWN)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['dingxin-yuntong'] });
    expect(recognitionAskedCarriers(OWN, { countryHint: 'DE' })).toContain('dingxin-yuntong');
    for (const other of [UNKNOWN, OWN.slice(1), `${OWN}9`, 'FF9999999999999', 'FF99999999B9999']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('dingxin-yuntong');
    }
    expect(parseTrackingInput(`http://193.112.129.164:8082/trackIndex.htm?documentCode=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'dingxin-yuntong' });
  });

  it('asks its own Hualei tracker over plain HTTP, and settles the interface’s no-row answer with the page', async () => {
    const fetcher = unknownReplies();
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['http://193.112.129.164:8082/selectTrack.htm?documentCode=TEST0000000001', 'GET'], ['http://193.112.129.164:8082/trackIndex.htm', 'POST'],
    ]);
    await expect(adapter(environment(unknownReplies())).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the line to Germany in English on its wall clocks and hands the parcel to DHL under DHL’s number', async () => {
    const result = parseHualeiTrack(track(), OWN, TENANT, Date.parse('2026-03-15T04:00:00Z'))!;
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', destination_country: 'DE',
      service_name: 'DHL-Europe Double Clearance Express Line', delivery_carrier: 'dhl', delivery_tracking_number: DHL });
    expect(deliveryHandoff('dingxin-yuntong', OWN, normalizeCarrierResult(result))).toMatchObject({ carrier: 'dhl', number: DHL });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage, event.stage_source])).toEqual([
      ['2026-03-13T16:05:00', 'Shipment arrived at airport', 'in_transit', 'carrier_map'],
      ['2026-03-12T11:40:00', 'Shipment departed from airport', 'in_transit', 'carrier_map'],
      ['2026-03-11T18:20:00', 'The shipment is in transit to DHL', 'in_transit', 'carrier_map'],
      ['2026-03-10T21:30:00', 'Shipment departed from facility', 'in_transit', 'carrier_map'],
      ['2026-03-10T20:10:00', 'Shipment arrived at facility', 'in_transit', 'carrier_map'],
      ['2026-03-10T17:45:00', 'Goods leave the PT operation center', 'in_transit', 'carrier_map'],
      ['2026-03-10T17:15:00', 'Arrived at the PT receiving point', 'accepted', 'carrier_map'],
      ['2026-03-10T09:05:00', 'The instruction data for this shipment have been provided by the sender to DHL electronically', 'registered', 'carrier_map'],
      ['2026-03-10T09:00:00', 'Shipment information received', 'registered', 'carrier_map'],
    ]);
    // The customer's code and reference are never read.
    expect(JSON.stringify(result)).not.toMatch(/TESTDX|TESTREF/);
    const known = vi.fn<typeof fetch>().mockResolvedValue(reply(JSON.stringify(track())));
    await expect(adapter(environment(known)).recognize!(OWN)).resolves.toMatchObject({ known: true });
  });

  it('maps every wording it lists, and the English the adapter shows for it', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    }
    for (const shown of ['Shipment arrived at facility', 'Goods leave the PT operation center']) {
      expect(statusMapAnswer({ carrier: 'dingxin-yuntong', description: shown }), shown).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});

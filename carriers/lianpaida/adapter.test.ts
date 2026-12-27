import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { readLateRegistrations } from '../../core/result/registration.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseHualeiTrack } from '../gzyl/hualei.js';
import { adapter, TENANT } from './adapter.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// A made-up number, which the tracker answers as unknown.
const UNKNOWN = 'TEST0000000001';
// Made-up numbers: Lianpaida's own, and one GOFO Netherlands' rule claims whole.
const OWN = 'LPD99999999999';
const GOFO = 'GFNL00000000000019';
// A synthetic record of its line to the Netherlands, in the tenant's shape, newest row first.
const ROWS: readonly (readonly [content: string, clock: string, place: string, kind: string])[] = [
  ['Estimated arrival date is March 14th', '2026-03-13 10:42:18', '', ''],
  ['Estimated departure is March 13th', '2026-03-13 10:42:07', '', ''],
  ['Cargo handed over to the airline', '2026-03-12 09:51:44', 'CN', ''],
  ['Domestic customs clearance completed', '2026-03-12 08:37:29', 'CN', ''],
  ['Package has been packed and delivered to airport', '2026-03-12 08:35:02', 'CN', ''],
  ['货物电子信息已经收到', '2026-03-10 21:18:53', '', ''],
  ['到达收货点', '2026-03-10 20:46:11', '测试市', 'ARRIVAL'],
  ['Shipment not yet received or processed', '2026-03-10 15:24:36', '', ''],
  ['货物电子信息已经收到', '2026-03-10 11:09:27', '', ''],
];
const track = () => [{ ack: 'true', data: [{
  businessId: '1000001', businessStatus: '转运中', businessStatusCode: 'TS', business_channeltransfercode: GOFO, business_seqinvoicecode: 'TESTINVOICE0001',
  channel_name: '', consigneeCountry: 'NL', customer_code: 'TESTLP', productKindName: '联派达欧英快线-F', referenceNumber: 'TESTREF0000001',
  trackContent: ROWS[0]![0], trackDate: ROWS[0]![1], trackLocation: '', trackSignperson: '', trackingNumber: OWN,
  trackDetails: ROWS.map(([content, clock, place, kind], index) => ({ business_id: '1000001', track_content: content, track_createdate: '2026-03-13 11:30:00',
    track_date: clock, track_id: String(20000001 + index), track_kind: kind, track_location: place, track_signperson: '' })),
}] }];
const shared = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const unknownReplies = () => vi.fn<typeof fetch>().mockResolvedValueOnce(reply(shared('no-track.json')))
  .mockResolvedValueOnce(reply(shared('page-unknown.html').replaceAll('NOTFOUND000001', UNKNOWN)));

describe('Lianpaida', () => {
  it('takes the forwarder’s names, offers its own layout with low confidence and reads the number out of a link to its tracker', () => {
    for (const name of ['Lianpaida', '联派达', '佛山联派达国际供应链有限公司', '佛山市联派达国际供应链有限公司', 'LPD']) expect(carrierIdFromName(name), name).toBe('lianpaida');
    expect(detectCarrierMatch(OWN)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['lianpaida'] });
    expect(recognitionAskedCarriers(OWN, { countryHint: 'NL' })).toContain('lianpaida');
    for (const other of [UNKNOWN, OWN.slice(3), OWN.slice(0, -1), `${OWN}9`, `X${OWN}`]) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('lianpaida');
    }
    expect(parseTrackingInput(`http://159.75.235.87:8082/trackIndex.htm?documentCode=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'lianpaida' });
  });

  it('asks its own Hualei tracker over plain HTTP, and settles the interface’s no-row answer with the page', async () => {
    const fetcher = unknownReplies();
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['http://159.75.235.87:8082/selectTrack.htm?documentCode=TEST0000000001', 'GET'], ['http://159.75.235.87:8082/trackIndex.htm', 'POST'],
    ]);
    await expect(adapter(environment(unknownReplies())).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the line to the Netherlands in English on its wall clocks and hands the parcel to GOFO under GOFO’s number', async () => {
    const result = parseHualeiTrack(track(), OWN, TENANT, Date.parse('2026-03-14T04:00:00Z'))!;
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', destination_country: 'NL',
      service_name: 'Lianpaida Europe and UK Express Line-F', delivery_carrier: 'gofo-nl', delivery_tracking_number: GOFO });
    expect(deliveryHandoff('lianpaida', OWN, normalizeCarrierResult(result))).toMatchObject({ carrier: 'gofo-nl', number: GOFO });
    expect(readLateRegistrations(result).events!.map((event) => [event.local_time, event.description, event.stage, event.stage_source])).toEqual([
      ['2026-03-13T10:42:18', 'Estimated arrival date is March 14th', 'in_transit', 'none'],
      ['2026-03-13T10:42:07', 'Estimated departure is March 13th', 'in_transit', 'none'],
      ['2026-03-12T09:51:44', 'Cargo handed over to the airline', 'in_transit', 'carrier_map'],
      ['2026-03-12T08:37:29', 'Domestic customs clearance completed', 'in_transit', 'carrier_map'],
      ['2026-03-12T08:35:02', 'Package has been packed and delivered to airport', 'in_transit', 'carrier_map'],
      // The order row told again once the parcel is in keeps the stage it had.
      ['2026-03-10T21:18:53', 'The electronic cargo information has been received', 'accepted', 'none'],
      ['2026-03-10T20:46:11', 'Arrived at the receiving point', 'accepted', 'carrier_map'],
      ['2026-03-10T15:24:36', 'Shipment not yet received or processed', 'registered', 'carrier_map'],
      ['2026-03-10T11:09:27', 'The electronic cargo information has been received', 'registered', 'carrier_map'],
    ]);
    // The customer's code and reference are never read.
    expect(JSON.stringify(result)).not.toMatch(/TESTLP|TESTREF|TESTINVOICE/);
    const known = vi.fn<typeof fetch>().mockResolvedValue(reply(JSON.stringify(track())));
    await expect(adapter(environment(known)).recognize!(OWN)).resolves.toMatchObject({ known: true });
  });

  it('maps every wording it lists', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage('code' in entry ? entry.code! : null, normalizeStatusWording(entry.wording)) ?? null, entry.wording).toBe(entry.stage);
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

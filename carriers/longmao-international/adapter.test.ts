import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseKingtransRecord } from '../yinghui/kingtrans.js';
import { adapter, TENANT } from './adapter.js';
import { longmaoStage } from './status.js';

// A made-up number, which the tracker answers as unknown.
const UNKNOWN = 'TEST0000000001';
const shared = (name: string) => readFileSync(new URL(`../yinghui/fixtures/${name}`, import.meta.url), 'utf8');
const SESSION = 'JSESSIONID=SYNTHETIC0123456789ABCDEF; Path=/; HttpOnly';
const page = () => new Response(shared('list.html').replaceAll('YHGJWL9999S998', UNKNOWN),
  { headers: { 'content-type': 'text/html;charset=utf-8', 'set-cookie': SESSION } });
const xml = (body: string) => new Response(body, { headers: { 'content-type': 'text/xml;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const unknownReplies = () => vi.fn<typeof fetch>().mockResolvedValueOnce(page())
  .mockResolvedValueOnce(xml(shared('not-found.xml').replaceAll('YHGJWL9999S997', UNKNOWN)));

describe('Longmao International', () => {
  it('takes the forwarder’s names, claims no shape and reads the number out of a link to its tracker', () => {
    for (const name of ['Longmao International', '龙猫国际', '深圳市龙猫国际物流有限公司']) expect(carrierIdFromName(name), name).toBe('longmao-international');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('longmao-international');
    expect(parseTrackingInput(`http://159.75.54.38:8888/WebTrack?action=list&language=en&istrack=false&bills=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'longmao-international' });
  });

  it('asks its own Kingtrans tracker in the session the list page opens, and reads a bare track as not found', async () => {
    const fetcher = unknownReplies();
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['http://159.75.54.38:8888/WebTrack?action=list', 'POST'], ['http://159.75.54.38:8888/WebTrack?action=repeat', 'POST'],
    ]);
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ headers: { Cookie: 'JSESSIONID=SYNTHETIC0123456789ABCDEF' } });
    await expect(adapter(environment(unknownReplies())).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  // A synthetic record of the line to New Zealand, newest first: the transit centre's rows, UBI's and NZ Post's.
  const ROWS: ReadonlyArray<readonly [string, string, string]> = [
    ['2026-03-06 09:26:00', 'EXAMPLE CITY', 'ARRIVED AT DESTINATION AIRPORT'],
    ['2026-03-05 18:07:00', '', 'DEPART ORIGIN AIRPORT'],
    ['2026-03-03 02:48:44', '', 'DELIVERY INSTRUCTIONS ADDED'],
    ['2026-03-02 01:10:10', '', 'TRACKING NUMBER ALLOCATED TO PARCEL'],
    ['2026-03-01 20:10:06', 'EXAMPLE TOWN', 'Arrived at origin facility'],
    ['2026-02-28 10:00:00', '深圳', '离开分拨中心'],
    ['2026-02-27 10:00:00', '深圳', '进入分拨中心'],
    ['2026-02-26 10:00:00', '深圳', '订单信息已收到'],
  ];
  const record = (rows: ReadonlyArray<readonly [string, string, string]>, country = 'NEW ZEALAND') => '<?xml version="1.0" encoding="UTF-8"?><xdoc><xout>'
    + `<track index="0" billid="${UNKNOWN}" transbillid="${UNKNOWN}" newbillid="${UNKNOWN}" countryEn="${country}">`
    + rows.map(([sdate, place, intro], index) => `<trackitem index="trackitem_0_${index}" sdate="${sdate}" place="${place}" intro="${intro}" />`).join('')
    + '</track></xout></xdoc>';

  it('stages its rows by its map and reads NZ Post’s placeless records on New Zealand’s clock', () => {
    const result = parseKingtransRecord(record(ROWS), UNKNOWN, TENANT);
    expect(result.events!.map(({ stage }) => stage)).toEqual(['in_transit', 'in_transit', undefined, 'registered', 'in_transit', 'in_transit',
      'accepted', 'registered']);
    // Read on China's clock, the number's allocation would come five hours before the facility scan it follows by seconds.
    expect(result.events![2]).toEqual({ local_time: '2026-03-03T02:48:44', time: '2026-03-03T02:48:44+13:00', description: 'DELIVERY INSTRUCTIONS ADDED',
      time_zone: 'Pacific/Auckland', time_zone_basis: 'carrier' });
    expect(result.events![3]).toMatchObject({ local_time: '2026-03-02T01:10:10', time: '2026-03-02T01:10:10+13:00', time_zone_basis: 'carrier' });
    for (const index of [0, 1, 4, 7]) expect(result.events![index], String(index)).not.toHaveProperty('time');
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map', last_update: null,
      last_update_local: '2026-03-06T09:26:00', destination_country: 'NZ' });
    // The newest row on NZ Post's clock dates the record; another line's rows keep their wall clocks.
    expect(parseKingtransRecord(record(ROWS.slice(2)), UNKNOWN, TENANT)).toMatchObject({ last_update: '2026-03-03T02:48:44+13:00' });
    expect(parseKingtransRecord(record(ROWS.slice(2)), UNKNOWN, TENANT)).not.toHaveProperty('last_update_local');
    expect(parseKingtransRecord(record(ROWS, 'AUSTRALIA'), UNKNOWN, TENANT).events!.some((event) => event.time)).toBe(false);
    // The receiving point comes after the transit centre's exit: the parcel was accepted at that centre's entry.
    expect(longmaoStage('到达收货点')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // The partner's arrival at the airport the parcel flies from, and the export declaration started before it.
    expect(longmaoStage('Arrived at the origin international airport')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(longmaoStage('The country of origin commences customs declaration.')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // The flight, and NZ Post's record of the shipment's data while the parcel waits at that airport, which moves nothing.
    expect(longmaoStage('International flight has departed')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'longmao-international', providerCode: null, description: 'International flight has arrived' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // NZ Post's parcel at a collection point.
    expect(longmaoStage('Ready to collect')).toEqual({ stage: 'ready_for_pickup', source: 'carrier_map' });
    expect(longmaoStage('Shipment data submitted')).toBeNull();
    expect(statusMapAnswer({ carrier: 'longmao-international', providerCode: null, description: 'Shipment data submitted' }))
      .toMatchObject({ kind: 'intentional_gap' });
  });
});

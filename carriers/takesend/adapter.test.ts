import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { finishAdapterAnswer } from '../../core/adapter/run.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { scanTemplate } from '../../core/status/templates.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { viewerText } from '../../testing/viewerText.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { createTracker } from '../../facade/index.js';
import { adapter, TAKESEND_LOOKUP, TakesendTracker } from './adapter.js';
import { normalizeTakesendNumber, parseTakesend } from './parser.js';
import { statusMap, takesendStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// Synthetic numbers in Take Send's layout and in YWE's.
const NUMBER = 'TS2609049999980';
const PARTNER = 'YWE99999999999904';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.xml`, import.meta.url), 'utf8');
const reply = (body: string, init: ResponseInit = {}) => new Response(body,
  { ...init, headers: { 'Content-Type': 'text/xml;charset=UTF-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Take Send HTTP adapter', () => {
  it('posts the tracking page’s lookup for the whole number in capitals, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('in-transit')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new TakesendTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' ts 2609049999980 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [[url, init]] = fetcher.mock.calls as [[string, RequestInit]];
    expect(String(url)).toBe(TAKESEND_LOOKUP);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({ index: '0', billid: NUMBER, isRepeat: 'false', language: 'en' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'takesend', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads the scans on Beijing time, stages them by their wording and names YWE’s number', () => {
    const result = parseTakesend(fixture('in-transit'), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Packaged', last_update: '2026-09-06T19:28:04+08:00', expected_delivery: null,
      destination_country: 'US', delivery_carrier: 'ywe', delivery_tracking_number: PARTNER });
    expect(result.events!.map((event) => [event.time, event.description, event.stage])).toEqual([
      ['2026-09-06T19:28:04+08:00', 'Packaged', 'in_transit'],
      ['2026-09-06T15:56:50+08:00', 'Scan receipt', 'in_transit'],
      ['2026-09-06T06:09:59+08:00', 'Leaving the distribution center', 'in_transit'],
      ['2026-09-05T20:34:17+08:00', 'Enter the distribution center', 'accepted'],
      ['2026-09-04T22:17:08+08:00', 'Shipment information received', 'registered'],
      ['2026-09-04T22:16:57+08:00', 'The Item is at the shippers warehouse', 'registered'],
    ]);
    expect(result.events![0]).toMatchObject({ local_time: '2026-09-06T19:28:04', time_zone: 'Asia/Shanghai' });
    // Take Send's own name in the place column is no place.
    expect(result.events!.some((event) => event.location)).toBe(false);
    expect(detectCarrierMatch(PARTNER)).toMatchObject({ carrier: 'ywe', confidence: 'high' });
  });

  it('reads its rows abroad on their place’s clock, and leaves a country of several clocks to its place', () => {
    const abroad = fixture('in-transit').replace(/(<trackitem index="trackitem_0_0")[^>]*\/>/, '$1 sdate="2026-09-08 17:45:00" place="US" intro="Customs Clearance Completed" statusname="" statusnameus="" />'
      + '<trackitem index="trackitem_0_a" sdate="2026-09-08 12:40:00" place="US" intro="Arrived at destination airport" statusname="" statusnameus="" />'
      + '<trackitem index="trackitem_0_b" sdate="2026-09-07 08:30:00" place="HK" intro="Next stop destination airport" statusname="" statusnameus="" />');
    const result = parseTakesend(abroad, NUMBER);
    expect(result.events!.slice(0, 4)).toEqual([
      expect.objectContaining({ local_time: '2026-09-08T17:45:00', location: 'US' }),
      expect.objectContaining({ local_time: '2026-09-08T12:40:00', location: 'US' }),
      expect.objectContaining({ time: '2026-09-07T08:30:00+08:00', time_zone: 'Asia/Hong_Kong', time_zone_basis: 'place', location: 'HK' }),
      expect.objectContaining({ time: '2026-09-06T15:56:50+08:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier' }),
    ]);
    expect(result.events![0]).not.toHaveProperty('time');
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-09-08T17:45:00' });
  });

  it('reads the delivering carrier’s rows at a town abroad on that town’s clock, not on Beijing’s', () => {
    const row = (index: string, sdate: string, place: string, intro: string) =>
      `<trackitem index="trackitem_0_${index}" sdate="${sdate}" place="${place}" intro="${intro}" statusname="" statusnameus="" />`;
    // Shapes of the places a delivering carrier names in the United States and Royal Mail's offices after the country's code.
    const abroad = fixture('in-transit').replace(/<trackitem index="trackitem_0_0"[^>]*\/>/, row('0', '2026-09-10 06:15:06', 'Newark, NJ 07100 NJ 07100', 'Arrival at Destination Facility')
      + row('a', '2026-09-09 21:33:42', 'New York NY USA', 'In transit to destination facility')
      + row('b', '2026-09-09 08:00:00', 'gb,example do', 'Processing at Designated Facility')
      + row('c', '2026-09-08 09:00:00', 'SHENZHEN', 'Leaving Scan'));
    const result = dateLocalClocks('takesend', parseTakesend(abroad, NUMBER));
    expect(result.events!.slice(0, 4).map((event) => [event.time, event.time_zone])).toEqual([
      ['2026-09-10T06:15:06-04:00', 'America/New_York'],
      ['2026-09-09T21:33:42-04:00', 'America/New_York'],
      ['2026-09-09T08:00:00+01:00', 'Europe/London'],
      ['2026-09-08T09:00:00+08:00', 'Asia/Shanghai'],
    ]);
  });

  it('looks for a town no map knows by its name alone in the destination country, once the parcel has landed', () => {
    const row = (index: string, sdate: string, place: string, intro: string) =>
      `<trackitem index="trackitem_0_${index}" sdate="${sdate}" place="${place}" intro="${intro}" statusname="" statusnameus="" />`;
    const abroad = fixture('in-transit').replace('UNITED STATES', 'ITALY').replace(/<trackitem index="trackitem_0_0"[^>]*\/>/, row('0', '2026-09-12 05:10:00', 'CASTEL SAN PIETRO TERME', 'The package is in transit')
      + row('a', '2026-09-11 09:20:00', 'Linehaul Agent', 'Leaving Scan')
      + row('b', '2026-09-10 14:00:00', 'MXP', 'The package has been transferred to the service provider')
      + row('c', '2026-09-08 09:00:00', 'CASTEL SAN PIETRO TERME', 'Leaving Scan'));
    const result = dateLocalClocks('takesend', parseTakesend(abroad, NUMBER));
    expect(result.events!.slice(0, 4).map((event) => [event.time, event.time_zone_basis, event.stage])).toEqual([
      ['2026-09-12T05:10:00+02:00', 'place', 'in_transit'], ['2026-09-11T09:20:00+08:00', 'carrier', 'in_transit'],
      ['2026-09-10T14:00:00+02:00', 'place', 'in_transit'], ['2026-09-08T09:00:00+08:00', 'carrier', 'in_transit'],
    ]);
  });

  it('reads the delivering network’s rows without a place on the clock of the scan abroad before them', () => {
    const row = (index: string, sdate: string, place: string, intro: string) =>
      `<trackitem index="trackitem_0_${index}" sdate="${sdate}" place="${place}" intro="${intro}" statusname="" statusnameus="" />`;
    const abroad = fixture('in-transit').replace('UNITED STATES', 'FRANCE').replace(/<trackitem index="trackitem_0_0"[^>]*\/>/, row('0', '2026-12-09 11:01:43', '', 'Arrived processing center')
      + row('a', '2026-12-09 03:21:20', '', '航空公司接收') + row('b', '2026-12-08 20:13:35', '', 'Arrive attransit country or district.')
      + row('c', '2026-12-08 18:43:00', 'CDG', 'The package has been transferred to the service provider') + row('d', '2026-12-07 12:55:00', 'HKG', 'Next stop, airport of destination')
      + row('e', '2026-12-05 18:35:00', '', 'Packaged'));
    const result = dateLocalClocks('takesend', parseTakesend(abroad, NUMBER));
    expect(result.events!.slice(0, 6).map((event) => [event.time, event.time_zone_basis])).toEqual([
      ['2026-12-09T11:01:43+01:00', 'neighbour'], ['2026-12-09T03:21:20+08:00', 'carrier'], ['2026-12-08T20:13:35+01:00', 'neighbour'],
      ['2026-12-08T18:43:00+01:00', 'place'], ['2026-12-07T12:55:00+08:00', 'place'], ['2026-12-05T18:35:00+08:00', 'carrier'],
    ]);
    // The partner's record of the shipment's data, placed abroad before the parcel leaves, moves no row in China.
    const advised = abroad.replace('</track>', row('f', '2026-12-04 10:00:00', 'FR', 'The item is pre-advised.') + row('g', '2026-12-05 09:00:00', '', 'Parcel outbound from transit facility') + '</track>');
    const early = dateLocalClocks('takesend', parseTakesend(advised, NUMBER)).events!.find((event) => event.description === 'Parcel outbound from transit facility');
    expect(early!.time).toBe('2026-12-05T09:00:00+08:00');
  });

  it('reads UPS’s scans, which name their place behind the words, at that place and on its clock', () => {
    const row = (index: string, sdate: string, intro: string, place = '') =>
      `<trackitem index="trackitem_0_${index}" sdate="${sdate}" place="${place}" intro="${intro}" statusname="" statusnameus="" />`;
    const relayed = fixture('in-transit').replace('UNITED STATES', 'GERMANY').replace(/<trackitem index="trackitem_0_0"[^>]*\/>/, row('0', '2026-11-19 16:05:00', 'Departed from Facility[Koeln, Germany]')
      + row('a', '2026-11-19 11:25:00', 'Arrived at Facility[Koeln, Germany]', 'null') + row('b', '2026-11-16 21:30:00', '清关放行，预计当地时间11月19号交 UPS')
      + row('c', '2026-11-10 09:12:00', 'Shipper created a label, UPS has not received the package yet.[Germany]') + row('d', '2026-11-10 08:00:00', 'Packaged[1]'));
    const result = dateLocalClocks('takesend', parseTakesend(relayed, NUMBER));
    expect(result.events!.slice(0, 5).map((event) => [event.time, event.time_zone_basis, event.location, event.description, event.stage])).toEqual([
      ['2026-11-19T16:05:00+01:00', 'place', 'Koeln, Germany', 'Departed from Facility', 'in_transit'],
      ['2026-11-19T11:25:00+01:00', 'place', 'Koeln, Germany', 'Arrived at Facility', 'in_transit'],
      ['2026-11-16T21:30:00+08:00', 'carrier', undefined, '清关放行，预计当地时间11月19号交 UPS', 'in_transit'],
      ['2026-11-10T09:12:00+01:00', 'place', 'Germany', 'Shipper created a label, UPS has not received the package yet.', 'registered'],
      ['2026-11-10T08:00:00+08:00', 'carrier', undefined, 'Packaged[1]', result.events![4]!.stage],
    ]);
  });

  it('reads the rows another line’s tracker words on UTC, and takes a placeholder in the place column for no place', () => {
    const row = (index: string, sdate: string, place: string, intro: string) =>
      `<trackitem index="trackitem_0_${index}" sdate="${sdate}" place="${place}" intro="${intro}" statusname="" statusnameus="" />`;
    const relayed = fixture('in-transit').replace('UNITED STATES', 'FRANCE').replace(/<trackitem index="trackitem_0_0"[^>]*\/>/, row('0', '2026-12-22 08:12:28', 'Compans', 'Your shipment has been accepted by delivery carrier')
      + row('a', '2026-12-20 18:01:00', '', 'Parcel arrives at Airport, Parcel Arrival')
      + row('b', '2026-12-19 05:30:00', 'Linehaul Agent', 'Parcel departure in Transit Facility, Parcel Departure')
      + row('c', '2026-12-16 11:28:52', 'Shenzhen', 'Parcel received at Shenzhen Sorting Centre.')
      + row('d', '2026-12-14 09:00:00', 'null', 'Packaged') + row('e', '2026-12-13 18:14:19', '-', 'The Item is at the shippers warehouse')
      + row('f', '2026-12-13 10:21:19', '', 'Registered parcel data, parcel not dispatched yet')
      + row('g', '2026-12-13 10:14:19', '', 'Parcel Data Received'));
    const result = dateLocalClocks('takesend', parseTakesend(relayed, NUMBER));
    expect(result.events!.slice(0, 8).map((event) => [event.time, event.time_zone, event.location])).toEqual([
      ['2026-12-22T08:12:28+00:00', 'UTC', 'Compans'], ['2026-12-20T18:01:00+00:00', 'UTC', undefined],
      ['2026-12-19T05:30:00+00:00', 'UTC', undefined], ['2026-12-16T11:28:52+00:00', 'UTC', 'Shenzhen'],
      ['2026-12-14T09:00:00+08:00', 'Asia/Shanghai', undefined], ['2026-12-13T18:14:19+08:00', 'Asia/Shanghai', undefined],
      ['2026-12-13T10:21:19+00:00', 'UTC', undefined], ['2026-12-13T10:14:19+00:00', 'UTC', undefined],
    ]);
  });

  it('reads the scans copied from GOFO France on UTC at their towns, beside GOFO’s data row alone', () => {
    const row = (index: string, sdate: string, place: string, intro: string) =>
      `<trackitem index="trackitem_0_${index}" sdate="${sdate}" place="${place}" intro="${intro}" statusname="" statusnameus="" />`;
    const DATA = row('g', '2026-02-02 09:10:11', 'FR', 'Your package is being prepared by the sender and will be handed over to us soon');
    const read = (data: string) => parseTakesend(fixture('in-transit').replace('UNITED STATES', 'FRANCE').replace(/<trackitem index="trackitem_0_0"[^>]*\/>/,
      row('0', '2026-02-11 15:20:30', 'Lyon', 'Arrived at sorting center')
      + row('a', '2026-02-11 12:00:05', 'EXEMPLE SUR RIEN', 'Delivery failed, type: Recipient absent or delivery location inaccessible. We will attempt redelivery as soon as possible.')
      + row('b', '2026-02-11 06:30:40', 'EXEMPLE SUR RIEN', 'The driver is out for delivery')
      + row('c', '2026-02-10 17:05:06', 'Lyon', 'Arrived at GOFO Regional Destination Facility')
      + row('d', '2026-02-10 03:04:05', 'Paris', 'The package left sorting center') + data), NUMBER).events!
      .map((event) => [event.time, event.time_zone_basis, event.location, event.stage]);
    expect(read(DATA).slice(0, 6)).toEqual([
      ['2026-02-11T15:20:30+00:00', 'carrier', 'Lyon', 'in_transit'], ['2026-02-11T12:00:05+00:00', 'carrier', 'EXEMPLE SUR RIEN', 'failed_attempt'],
      ['2026-02-11T06:30:40+00:00', 'carrier', 'EXEMPLE SUR RIEN', 'out_for_delivery'], ['2026-02-10T17:05:06+00:00', 'carrier', 'Lyon', 'in_transit'],
      ['2026-02-10T03:04:05+00:00', 'carrier', 'Paris', 'in_transit'], ['2026-02-02T09:10:11+00:00', 'carrier', 'FR', 'registered'],
    ]);
    // Without that row the same words are another carrier's, at its town's own clock.
    expect(read('')[0]).toEqual(['2026-02-11T15:20:30+01:00', 'place', 'Lyon', 'in_transit']);
  });

  it('reads China Post’s copies of the destination post’s scans on that post’s clock and by China Post’s map', () => {
    const row = (index: string, sdate: string, intro: string) =>
      `<trackitem index="trackitem_0_${index}" sdate="${sdate}" place="" intro="${intro}" statusname="" statusnameus="" />`;
    const rows = row('0', '2026-12-09 18:20:00', '离开【西班牙】处理中心') + row('a', '2026-12-09 12:05:00', '寄达地海关允许进口')
      + row('b', '2026-12-09 12:00:00', '境外进口海关留存待验(等待提交给边境机构/安全部门)') + row('c', '2026-12-09 11:30:00', '送交境外进口海关')
      + row('d', '2026-12-08 21:10:00', '到达寄达地') + row('e', '2026-12-07 03:21:20', '航空公司启运');
    const read = (country: string) => parseTakesend(fixture('in-transit').replace('UNITED STATES', country)
      .replace(/<trackitem index="trackitem_0_0"[^>]*\/>/, rows), NUMBER).events!.slice(0, 6)
      .map((event) => [event.time ?? event.local_time, event.time_zone_basis, event.stage]);
    expect(read('SPAIN')).toEqual([
      ['2026-12-09T18:20:00+01:00', 'place', 'in_transit'], ['2026-12-09T12:05:00+01:00', 'destination', 'in_transit'],
      ['2026-12-09T12:00:00+01:00', 'destination', 'customs'], ['2026-12-09T11:30:00+01:00', 'destination', 'customs'],
      ['2026-12-08T21:10:00+01:00', 'destination', 'in_transit'], ['2026-12-07T03:21:20+08:00', 'carrier', 'in_transit'],
    ]);
    // A country of several clocks keeps the wall clock; China Post writes the United States' on Beijing's.
    expect(read('BRAZIL')[1]).toEqual(['2026-12-09T12:05:00', undefined, 'in_transit']);
    expect(read('UNITED STATES')[1]).toEqual(['2026-12-09T12:05:00+08:00', 'carrier', 'in_transit']);
  });

  it('dates Poste Italiane’s notice of the order data, on a parcel to Italy, on Italy’s clock', () => {
    const notice = (country: string) => parseTakesend(fixture('in-transit').replace(/country="[^"]*"/, `country="${country}"`)
      .replace(/(<trackitem index="trackitem_0_0")[^>]*\/>/, '$1 sdate="2026-01-15 11:20:30" place="" intro="Order information received. We’re expecting your parcel to arrive with us." statusname="" statusnameus="" />'), NUMBER)
      .events!.find((event) => event.description!.startsWith('Order information received'));
    expect(notice('IT')).toMatchObject({ time: '2026-01-15T11:20:30+01:00', local_time: '2026-01-15T11:20:30', time_zone: 'Europe/Rome', time_zone_basis: 'carrier' });
    expect(notice('CA')).not.toHaveProperty('time_zone', 'Europe/Rome');
  });

  it('has its rows in the United States dated on the destination’s clock', () => {
    const abroad = fixture('in-transit').replace(/(<trackitem index="trackitem_0_0")[^>]*\/>/, '$1 sdate="2026-09-08 12:40:00" place="US" intro="Arrived at destination airport" statusname="" statusnameus="" />'
      + '<trackitem index="trackitem_0_b" sdate="2026-09-07 08:30:00" place="HK" intro="Next stop destination airport" statusname="" statusnameus="" />');
    const result = dateLocalClocks('takesend', parseTakesend(abroad, NUMBER));
    expect(result.events![0]).toMatchObject({ local_time: '2026-09-08T12:40:00', time: '2026-09-08T12:40:00-04:00', time_zone: 'America/New_York' });
    expect(result.last_update).toBe('2026-09-08T12:40:00-04:00');
  });

  it.each([
    ['Arrived at destination airport', 'in_transit'],
    ['Custom clearance in process - import', 'customs'],
    ['Customs clearance completed', 'in_transit'],
    ['Next stop destination airport', 'in_transit'],
    ['Shipment Received（航司收货）', 'in_transit'],
    ['Flight Departed（航班飞离）', 'in_transit'],
    ['Flight Arrived（航班抵达）', 'in_transit'],
    ['Shipment Ready for Pick-up（准备提货）', 'in_transit'],
    ['In transit to destination facility', 'in_transit'],
    ['Arrival at Destination Facility', 'in_transit'],
  ] as const)('reads %s as %s in the shipment history', (description, stage) => {
    const payload = fixture('in-transit').replace('intro="Packaged" statusname="" ', `intro="${description}" statusname="" `);
    expect(parseTakesend(payload, NUMBER).events![0]).toMatchObject({ description, stage, stage_source: 'carrier_map' });
  });

  it('dates the airline’s rows at an airport’s code on its zone, and holds back a row dated after the read', () => {
    const row = (index: string, sdate: string, place: string, intro: string) =>
      `<trackitem index="trackitem_0_${index}" sdate="${sdate}" place="${place}" intro="${intro}" statusname="" statusnameus="" />`;
    const flown = fixture('in-transit').replace(/<trackitem index="trackitem_0_0"[^>]*\/>/, row('0', '2026-09-09 19:44:00', 'AMS', 'Flight Arrived（航班抵达）')
      + row('a', '2026-09-09 01:38:00', 'AMS', 'Shipment Ready for Pick-up（准备提货）') + row('b', '2026-09-08 09:54:00', 'SIN', 'Flight Departed（航班飞离）')
      + row('c', '2026-09-07 19:57:00', 'HKG', 'Flight Departed（航班飞离）'));
    const result = parseTakesend(flown, NUMBER, Date.parse('2026-09-09T09:36:00Z'));
    expect(result.events!.slice(0, 4)).toEqual([
      expect.objectContaining({ time: '2026-09-09T01:38:00+02:00', time_zone: 'Europe/Amsterdam', time_zone_basis: 'place', location: 'AMS', stage: 'in_transit' }),
      expect.objectContaining({ time: '2026-09-08T09:54:00+08:00', time_zone: 'Asia/Singapore', time_zone_basis: 'place', location: 'SIN' }),
      expect.objectContaining({ time: '2026-09-07T19:57:00+08:00', time_zone: 'Asia/Hong_Kong', time_zone_basis: 'place', location: 'HKG' }),
      expect.objectContaining({ time: '2026-09-06T15:56:50+08:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier' }),
    ]);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Shipment Ready for Pick-up（准备提货）',
      last_update: '2026-09-09T01:38:00+02:00', written_ahead: ['2026-09-09T19:44:00+02:00'],
      planned_events: [{ time: '2026-09-09T19:44:00+02:00', description: 'Flight Arrived（航班抵达）', location: 'AMS', stage: 'in_transit' }] });
    // A record listing only rows dated after the read has no scans yet.
    expect(() => parseTakesend(flown, NUMBER, Date.parse('2026-09-01T00:00:00Z'))).toThrow(expect.objectContaining({
      reason: 'written_ahead', writtenAhead: expect.arrayContaining(['2026-09-09T19:44:00+02:00']) }));
    expect(parseTakesend(flown, NUMBER, Date.parse('2026-09-10T00:00:00Z'))).not.toHaveProperty('written_ahead');
  });

  it('says when the parcel was delivered, and where the delivering carrier left it to its owner alone', () => {
    const delivered = (place: string, intro: string) => parseTakesend(fixture('in-transit').replace(/(<trackitem index="trackitem_0_0")[^>]*\/>/,
      `$1 sdate="2026-09-15 13:26:00" place="${place}" intro="${intro}" statusname="" statusnameus="" />`), NUMBER);
    const home = delivered('gb,example do', 'Delivered, Front Door/Porch');
    expect(home).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-09-15T13:26:00+01:00', delivery_note: 'Front Door/Porch' });
    expect(viewerText({ ...home, events: [], last_status_text: null })).not.toContain('Porch');
    // A wall clock in a country of several is no instant.
    const west = delivered('US', 'Delivered');
    expect(west).toMatchObject({ current_stage: 'delivered', last_update_local: '2026-09-15T13:26:00' });
    for (const field of ['delivered_at', 'delivery_note']) expect(west).not.toHaveProperty(field);
    expect(parseTakesend(fixture('in-transit'), NUMBER)).not.toHaveProperty('delivered_at');
  });

  it('stages the USPS partner’s scans, and takes the ones it wrote ahead of the parcel for its data', () => {
    const row = (index: string, sdate: string, intro: string) =>
      `<trackitem index="trackitem_0_${index}" sdate="${sdate}" place="DALLAS, TX 75201" intro="${intro}" statusname="" statusnameus="" />`;
    const copied = (rows: string) => fixture('in-transit').replace(/<trackitem index="trackitem_0_0"[^>]*\/>/, rows);
    const written = row('c', '2026-09-07 20:10:00', 'Departed Shipping Partner Facility') + row('d', '2026-09-07 18:40:00', 'Arrived Shipping Partner Facility')
      + row('e', '2026-09-07 16:30:00', 'Picked up by Shipping Partner');
    const answer = finishAdapterAnswer('takesend', parseTakesend(copied(row('a', '2026-09-10 15:20:00', 'Arrived Shipping Partner Facility') + written), NUMBER));
    expect(answer.current_stage).toBe('in_transit');
    expect(answer.events!.slice(0, 5).map(({ stage, stage_source }) => [stage, stage_source])).toEqual([
      ['in_transit', 'carrier_map'], ['registered', 'carrier_map'], ['registered', 'carrier_map'], ['registered', 'carrier_map'], ['in_transit', 'carrier_map']]);
    for (const [description, template] of [['Picked up by Shipping Partner', 'collected_for_transport'],
      ['Arrived Shipping Partner Facility', 'arrived_facility'], ['Departed Shipping Partner Facility', 'departed_facility']] as const) {
      expect(scanTemplate('takesend', { description, stage: 'in_transit' })?.id, description).toBe(template);
    }
  });

  it('falls back to the record’s status code, and names no partner for its own number', () => {
    const coded = fixture('in-transit').replace(/intro="Packaged" statusname="" /, 'intro="Synthetic note" statusname="" ')
      .replace(/transbillid="[^"]*"/, 'transbillid=""').replace(/ billid="YWE\d+"/, ` billid="${NUMBER}"`)
      .replace('trackstatus="110"', 'trackstatus="200"');
    const result = parseTakesend(coded, NUMBER);
    expect(takesendStage('Synthetic note')).toBeNull();
    expect(result).toMatchObject({ last_status_text: 'Synthetic note', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    expect(result.events![0]).not.toHaveProperty('stage');
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(parseTakesend(coded.replace('trackstatus="200"', 'trackstatus="109"'), NUMBER))
      .toMatchObject({ status: 'unknown', last_status_text: 'Synthetic note' });
  });

  it('reads only the tracker’s echo as not found, and binds the reply to the number asked', () => {
    expect(() => parseTakesend(fixture('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found', provider: 'Take Send' }));
    expect(() => parseTakesend(fixture('in-transit').replace(/<trackitem [^>]*\/>/g, ''), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
    expect(() => parseTakesend(fixture('in-transit'), 'TS2609049999981'))
      .toThrow(expect.objectContaining({ kind: 'schema', message: 'Take Send answered for another number' }));
    expect(() => parseTakesend(fixture('in-transit').replace('2026-09-06 19:28:04" place', '06/09/2026" place'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTakesend('<xdoc><xout></xout></xdoc>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps an unknown number, a moved route, a browser check and a broken reply apart', async () => {
    const lookup = (body: string, init?: ResponseInit) => carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init))).track({ number: NUMBER });
    await expect(lookup(fixture('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(fixture('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'http://www.takesend.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><head><title>Just a moment...</title></head></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>HTTP Status 500</title></html>')).rejects.toMatchObject({ kind: 'schema' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind });
    });

  it('rejects what is no Take Send number, and pre-aborted lookups, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TS26090499', 'SAMPLETRACKING', PARTNER, `TS${'0'.repeat(40)}`]) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: NUMBER }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeTakesendNumber('ts 260904-9999980')).toBe(NUMBER);
  });

  it('sends a read that hangs once more inside the budget', async () => {
    fakeBudgetClock();
    const { fetcher, ended } = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(fetcher).track({ number: NUMBER }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(ended).toEqual([60, 120]);
  });

  it('routes a number filed or linked under Take Send to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('in-transit')));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    await expect(tracker.track({ number: NUMBER, carrier: 'takesend' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'takesend', source: 'takesend', result: { current_stage: 'in_transit' } });
    expect(parseTrackingInput(`http://k5.takesend.com:8180/WebTrack?action=list&bills=${NUMBER}`))
      .toMatchObject({ trackingNumber: NUMBER, carrier: 'takesend', source: 'link' });
  });

  it('recognizes a known number and the echo, and asks nothing for what is no Take Send number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(fixture('in-transit')))
      .mockResolvedValueOnce(reply(fixture('not-found')));
    await expect(carrier(fetcher).recognize!(NUMBER)).resolves.toMatchObject({ known: true, lastActivityAt: expect.any(String) });
    await expect(carrier(fetcher).recognize!(NUMBER)).resolves.toEqual({ known: false });
    await expect(carrier(fetcher).recognize!('TS-0')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s during recognition', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(carrier(fetcher).recognize!(NUMBER)).rejects.toMatchObject({ kind });
    });
});

describe('Take Send status vocabulary', () => {
  type Entry = { code?: string; wording: string; stage?: string };
  it('records every code and wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as Entry[]) {
      if (entry.code) {
        if (!entry.stage) {
          expect(statusMap.stage(entry.code, normalizeStatusWording(entry.wording)), entry.code).toBeUndefined();
          expect(statusMapAnswer({ carrier: 'takesend', providerCode: entry.code, description: entry.wording }), entry.code)
            .toMatchObject({ kind: 'intentional_gap' });
          continue;
        }
        expect(statusMap.stage(entry.code, normalizeStatusWording(entry.wording)), entry.code).toBe(entry.stage);
        continue;
      }
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
      if (!entry.stage) {
        expect(takesendStage(entry.wording), entry.wording).toBeNull();
        expect(statusMapAnswer({ carrier: 'takesend', providerCode: null, description: entry.wording }), entry.wording)
          .toMatchObject({ kind: 'intentional_gap' });
        continue;
      }
      expect(takesendStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'takesend', providerCode: null, description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
    // An air line's flight day is written month.day.
    expect(statusMapAnswer({ carrier: 'takesend', providerCode: null, description: '已出仓出口报关中，预计1.5航班，实际以飞机起飞时间为准' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The import declaration under way after the landing is customs; a transit country, a processing centre and a
    // transit facility on the way are transit, the first in the tracker's spelling.
    expect(statusMapAnswer({ carrier: 'takesend', providerCode: null, description: 'The package is being submitted for customs clearance' }))
      .toEqual({ kind: 'mapped', stage: 'customs' });
    // The collection from the shipper, before the distribution centre takes the parcel in, is its hand-over.
    expect(statusMapAnswer({ carrier: 'takesend', providerCode: null, description: 'Your package has been collected' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    for (const description of ['Arrive attransit country or district.', 'Arrived processing center', 'Parcel outbound from transit facility']) {
      expect(statusMapAnswer({ carrier: 'takesend', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // A sea-freight line's rows read the same on any day: the sailing is transit, a new sailing forecast a notice.
    expect(statusMapAnswer({ carrier: 'takesend', providerCode: null, description: '3/4已开船，预计4/15到港，具体以实际到港为准' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'takesend', providerCode: null, description: '大船晚靠 预计3/4开船 4/15到港' }))
      .toMatchObject({ kind: 'intentional_gap' });
    // So are the day the container is to be collected and a day in another layout.
    for (const description of ['预计美国时间1/6号提柜至海外仓', '预计美国时间1.6号提柜至海外仓', '大船晚靠 预计3.4开船 4.15到港']) {
      expect(statusMapAnswer({ carrier: 'takesend', providerCode: null, description }), description)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage|moves nothing/) });
      expect(takesendStage(description), description).toBeNull();
    }
    expect(statusMapAnswer({ carrier: 'takesend', providerCode: null, description: '3.4已开船，预计4.15到港，具体以实际到港为准' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // An air line's collection of the cargo and its release from customs, on any day and to any carrier.
    for (const [description, template] of [['已提到货，预计当地时间3月4号回传清关结果', 'collected_from_terminal'],
      ['清关放行，预计当地时间3月5号交 UPS， 由于ups假期3/1-4放假，无法卸货。此段时间不计算在延误范围时效内', 'import_customs_cleared'],
      ['清关放行，预计当地时间3月5号交 DHL', 'import_customs_cleared']] as const) {
      expect(statusMapAnswer({ carrier: 'takesend', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(scanTemplate('takesend', { description, stage: 'in_transit' })?.id, description).toBe(template);
    }
    // Without the release, the day alone says nothing of customs.
    expect(statusMapAnswer({ carrier: 'takesend', providerCode: null, description: '预计当地时间3月5号交 UPS' })).toEqual({ kind: 'unknown' });
    // An air line's way to the airport and its landing read the same whatever airport code they name.
    for (const description of ['shipment in transit to SZX airport', 'shipment arrived in JFK（航班已落地）']) {
      expect(statusMapAnswer({ carrier: 'takesend', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'takesend', providerCode: null, description: 'shipment arrived in Sample City' })).toEqual({ kind: 'unknown' });
    // A partner line's export declaration comes before the flight: the parcel is not held.
    for (const description of ['Parcel received at Shenzhen Sorting Centre.', 'Customs declaration completed', 'Parcel arrives at Airport, Parcel Arrival']) {
      expect(statusMapAnswer({ carrier: 'takesend', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // China Post's scans in Chinese read the same whatever office they name; its intake after Take Send's collection is a hand-over.
    for (const [description, stage] of [['中国邮政已收取邮件', 'in_transit'], ['邮件已在【示例市揽收部】完成分拣，准备发出', 'in_transit'],
      ['邮件离开【示例市揽收部】，正在发往【示例国际】', 'in_transit'], ['送交出口海关', 'customs'], ['【示例市国际互换局】已出口直封', 'in_transit'],
      ['邮件离开【示例市国际互换局】，正在发往下一站', 'in_transit']] as const) {
      expect(statusMapAnswer({ carrier: 'takesend', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
      expect(takesendStage(description), description).toEqual({ stage, source: 'carrier_map' });
    }
  });
});

it('follows the transfer number when Take Send lists no scans', async () => {
  const upstream = fixture('in-transit').replace(/<trackitem [^>]*\/>/g, '');
  const partner = JSON.parse(readFileSync(new URL('../ywe/fixtures/returned.json', import.meta.url), 'utf8'));
  partner[0].expressCode = PARTNER;
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(upstream)).mockResolvedValueOnce(Response.json(partner));
  const result = await createTracker({ fetcher, providers: [], env: {} }).track({ number: NUMBER, carrier: 'takesend' });
  expect(result).toMatchObject({ source: 'ywe', handoff: { number: PARTNER, confirmed: true } });
});

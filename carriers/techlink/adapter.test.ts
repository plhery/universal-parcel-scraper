import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, TECHLINK_API, TechlinkTracker } from './adapter.js';
import { normalizeTechlinkNumber, parseTechlink } from './parser.js';
import { statusMap, techlinkMappedStage, techlinkStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const IN_TRANSIT = 'ZHPHD260101000002ML';
const UNKNOWN = 'ZHPHD260101000003ML';
const LAST_MILE = 'RR000000005PL';

type Scan = Record<string, unknown>;
type Entry = { order_num: string; track_list: Scan[]; new_track: Scan | null; msg: string };
type Reply = { data: Entry[]; msg: string; code: number };

const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/in-transit.json', import.meta.url), 'utf8')) as Reply;
const changed = (change: (scans: Scan[], reply: Reply) => void) => {
  const reply = fixture();
  change(reply.data[0]!.track_list, reply);
  return reply;
};
// The tracker's entry for a number with no scans: an order it does not have, or one before its first scan.
const empty = (number: string, msg: string): Reply => ({ data: [{ order_num: number, track_list: [], new_track: null, msg }], msg: 'success', code: 200 });
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const CHECK = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';

describe('Techlink HTTP adapter', () => {
  it('posts the whole number to the tracking page’s lookup once, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture()));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new TechlinkTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' zhphd 2601 0100 0002 ml ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('http://api.techlinksz.com/api/trackinfo/');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), body: `{"order_nums":"${IN_TRANSIT}"}`,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'techlink', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('dates Techlink’s own scans on Beijing’s clock, newest first, with the last-mile number and destination', () => {
    const result = normalizeCarrierResult(parseTechlink(fixture(), IN_TRANSIT));
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Parcel has been packed and is ready for outbound shipping', last_update: '2026-01-03T13:14:20+08:00',
      expected_delivery: null, destination_country: 'PL', delivery_tracking_number: LAST_MILE });
    expect(result.delivery_carrier).toBeUndefined();
    expect(result.events!.map((event) => [event.time, event.local_time, event.location, event.provider_code, event.stage])).toEqual([
      ['2026-01-03T13:14:20+08:00', undefined, 'China', 'Warehousing_Packed', 'in_transit'],
      ['2026-01-02T17:04:08+08:00', undefined, 'China', 'Warehousing_Received', 'accepted'],
      // The order's electronic information has no place.
      ['2026-01-01T22:14:00+08:00', undefined, undefined, 'InfoReceived', 'registered'],
    ]);
    // The destination's post confirms the last-mile number.
    expect(deliveryHandoff('techlink', IN_TRANSIT, result)).toEqual({ carrier: 'poczta-polska', number: LAST_MILE, basis: 'destination' });
  });

  it.each(['In transit to destination facility', 'Processing at transit facility'])(
    'maps the transit family wording %s from the shipment history', (description) => {
      const payload = changed((scans) => {
        Object.assign(scans[0]!, { track_code: 'InTransit', track_sub_code: 'InTransit_Other', description });
      });
      const result = normalizeCarrierResult(parseTechlink(payload, IN_TRANSIT));
      expect(result.events![0]).toMatchObject({ description, stage: 'in_transit', stage_source: 'carrier_map' });
    });

  it('keeps the wall clock of a scan away from Techlink, and turns an oldest-first list round', () => {
    const abroad = changed((scans) => {
      scans.unshift({ ...scans[0], track_code: 'Delivered', track_sub_code: 'Delivered', track_name: '已签收',
        actual_time: '2026-01-09 10:30:00', create_date: '2026-01-09 10:30:00', location: 'PL', description: 'Delivered' });
      scans.reverse();
    });
    const result = normalizeCarrierResult(parseTechlink(abroad, IN_TRANSIT));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: null, last_update_local: '2026-01-09T10:30:00' });
    expect(result.events![0]).toMatchObject({ local_time: '2026-01-09T10:30:00', location: 'Poland', description: 'Delivered' });
    expect(result.events![0]!.time).toBeUndefined();
    expect(result.events!.map((event) => event.provider_code)).toEqual(['Delivered', 'Warehousing_Packed', 'Warehousing_Received', 'InfoReceived']);
  });

  it('dates Royal Mail’s scans in the United Kingdom, which it words alike and writes an hour behind UTC', () => {
    const at = (clock: string) => normalizeCarrierResult(parseTechlink(changed((scans) => {
      scans.unshift({ ...scans[0], track_code: 'InTransit', track_sub_code: 'InTransit_Other_01', track_name: '',
        actual_time: clock, create_date: clock, location: 'GB', description: 'Shipment in Transit' });
    }), IN_TRANSIT)).events![0];
    expect(at('2026-01-09 13:36:28')).toMatchObject({ time: '2026-01-09T14:36:28+00:00', time_zone: 'Europe/London', location: 'United Kingdom', stage: 'in_transit' });
    expect(at('2026-07-09 13:36:28')).toMatchObject({ time: '2026-07-09T15:36:28+01:00', local_time: '2026-07-09T15:36:28' });
  });

  it('dates a scan abroad that names its centre in brackets on Beijing’s clock', () => {
    const relayed = changed((scans) => {
      scans.unshift({ ...scans[0], track_code: 'InfoReceived', track_sub_code: 'InfoReceived_Online', track_name: '',
        actual_time: '2026-01-09 22:31:10', create_date: '2026-01-09 22:31:10', location: 'Example center', description: '【Example center】Received.' });
    });
    const result = normalizeCarrierResult(parseTechlink(relayed, IN_TRANSIT));
    expect(result).toMatchObject({ last_update: '2026-01-09T22:31:10+08:00' });
    expect(result.events![0]).toMatchObject({ time: '2026-01-09T22:31:10+08:00', location: 'Example center', description: '【Example center】Received.' });
    expect(result.events![0]!.local_time).toBeUndefined();
  });

  it('dates the flight’s landing at the destination airport on Beijing’s clock, as Techlink records it', () => {
    const landed = changed((scans) => {
      scans.unshift({ ...scans[0], track_code: 'InTransit', track_sub_code: 'InTransit_Arrival', track_name: '',
        actual_time: '2026-01-10 05:42:10', create_date: '2026-01-10 05:42:10', location: 'PL', description: 'Arrive at the destination airport' });
    });
    const result = normalizeCarrierResult(parseTechlink(landed, IN_TRANSIT));
    expect(result.events![0]).toMatchObject({ time: '2026-01-10T05:42:10+08:00', location: 'Poland', provider_code: 'InTransit_Arrival', stage: 'in_transit' });
    expect(result.events![0]!.local_time).toBeUndefined();
  });

  it('leaves a landing in Canada or the United States too soon after the departure on its wall clock, the destination’s', () => {
    const flight = (country: string, landing: string) => {
      const landed = changed((scans) => {
        const row = (code: string, clock: string, location: string, description: string) => ({ ...scans[0], track_code: 'InTransit', track_sub_code: code, track_name: '',
          actual_time: clock, create_date: clock, location, description, receive_country: country, lm_track_num: '' });
        scans.unshift(row('InTransit_Arrival', landing, country, 'Arrive at the destination airport'),
          row('InTransit_Departure', '2026-01-10 18:20:00', 'CN', 'Depart from the original airport'));
      });
      return dateLocalClocks('techlink', normalizeCarrierResult(parseTechlink(landed, IN_TRANSIT))).events![0];
    };
    // Three hours after the departure on Beijing's clock, sixteen on Toronto's.
    expect(flight('CA', '2026-01-10 21:20:00')).toMatchObject({ local_time: '2026-01-10T21:20:00', time: '2026-01-10T21:20:00-05:00', time_zone: 'America/Toronto' });
    // Eleven hours is a flight's time, and a landing elsewhere stays on Beijing's clock.
    expect(flight('CA', '2026-01-11 05:20:00')!.time).toBe('2026-01-11T05:20:00+08:00');
    expect(flight('PL', '2026-01-10 21:20:00')!.time).toBe('2026-01-10T21:20:00+08:00');
  });

  it('reads the delivering carrier’s acceptance after the flight, and Techlink’s copy of it under the transit family, as the hand-off', () => {
    const handedOff = changed((scans) => {
      const accepted = { ...scans[0], track_name: '', actual_time: '2026-01-11 20:33:41', create_date: '2026-01-11 20:33:41', location: 'Example Town',
        description: 'Your shipment has been accepted by delivery carrier' };
      scans.unshift({ ...accepted, track_code: 'InfoReceived', track_sub_code: 'InfoReceived_Online', track_name: '已上网' },
        { ...accepted, track_code: 'InTransit', track_sub_code: 'InTransit_Other', track_name: '运输途中' });
    });
    const result = parseTechlink(handedOff, IN_TRANSIT);
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events!.slice(0, 2).map((event) => [event.provider_code, event.stage, event.stage_source]))
      .toEqual([['InfoReceived_Online', 'in_transit', 'carrier_map'], ['InTransit_Other', 'in_transit', 'carrier_map']]);
  });

  it('reads the hand-over to the local delivery company and UniUni’s rows before its round as transit, not an acceptance', () => {
    const handedOver = changed((scans) => {
      const scan = (sub: string, description: string, time: string) => ({ ...scans[0], track_name: '', actual_time: time, create_date: time,
        location: 'Example Town', track_code: sub.split('_')[0], track_sub_code: sub, description });
      scans.unshift(scan('InTransit_Other', 'Your parcel has been assigned to a delivery driver', '2026-01-13 09:00:00'),
        scan('InTransit_Other', 'Parcel sent to local UniUni warehouse for delivery', '2026-01-12 06:00:00'),
        scan('InTransit_Other', 'Parcel received by UniUni', '2026-01-11 20:35:00'),
        scan('InTransit_LastMile', 'Parcel has been handed over to local delivery company', '2026-01-11 20:33:00'));
    });
    const result = parseTechlink(handedOver, IN_TRANSIT);
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events!.slice(0, 4).map((event) => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['InTransit_Other', 'in_transit', 'carrier_map'], ['InTransit_Other', 'in_transit', 'carrier_map'],
      ['InTransit_Other', 'in_transit', 'carrier_map'], ['InTransit_LastMile', 'in_transit', 'carrier_map']]);
  });

  it('dates SwiftX’s scans at its own sites in the United States on the site airport’s clock', () => {
    const swiftx = (location: string, clock: string, description: string, change: Scan = {}) => (scans: Scan[]) => scans.unshift({ ...scans[0],
      track_code: 'InTransit', track_sub_code: 'InTransit_Other', track_name: '', actual_time: clock, create_date: clock, location, description,
      receive_country: 'US', lm_track_num: 'SWX000000000000000001', ...change });
    const read = (...changes: ((scans: Scan[]) => void)[]) => parseTechlink(changed((scans) => changes.forEach((change) => change(scans))), IN_TRANSIT).events!;
    const [warehouse, hub] = read(swiftx('LAX HUB', '2026-01-09 17:43:24', 'Departed Destination Hub'),
      swiftx('LA_SFO Warehouse', '2026-01-10 06:31:04', 'Arrived At Warehouse'));
    expect(hub).toMatchObject({ local_time: '2026-01-09T17:43:24', time: '2026-01-09T17:43:24-08:00', time_zone: 'America/Los_Angeles', time_zone_basis: 'place' });
    expect(warehouse).toMatchObject({ local_time: '2026-01-10T06:31:04', time: '2026-01-10T06:31:04-08:00', time_zone: 'America/Los_Angeles' });
    expect(read(swiftx('EWR_DCA Warehouse', '2026-07-10 06:31:04', 'Arrived At Warehouse'))[0]).toMatchObject({ time: '2026-07-10T06:31:04-04:00', time_zone: 'America/New_York' });
    // A site whose code is no airport's, a town, another carrier's parcel and another country keep the wall clock alone.
    for (const other of [swiftx('LA_ZZZ Warehouse', '2026-01-10 06:31:04', 'Arrived At Warehouse'), swiftx('Example Town', '2026-01-10 11:10:40', 'Delivered'),
      swiftx('LAX HUB', '2026-01-10 06:31:04', 'Arrived At Warehouse', { lm_track_num: LAST_MILE }),
      swiftx('LAX HUB', '2026-01-10 06:31:04', 'Arrived At Warehouse', { receive_country: 'PL' })]) {
      const [event] = read(other);
      expect(event!.local_time).toMatch(/^2026-01-10T/);
      expect(event!.time).toBeUndefined();
      expect(event!.time_zone).toBeUndefined();
    }
    // Its delivery names the recipient's door in place of a town.
    expect(read(swiftx('Delivery Location', '2026-01-10 11:10:40', 'Delivered'))[0]).not.toHaveProperty('location');
    expect(read(swiftx('Example Town', '2026-01-10 11:10:40', 'Delivered'))[0]!.location).toBe('Example Town');
  });

  it('dates J&T Express Australia’s scans of a parcel bound for Australia on Sydney’s clock, its pickup there a handover', () => {
    const pickup = 'The parcel has been successfully picked up and is being prepared for transportation. Customer service:130000';
    const bound = (country: string, description: string) => changed((scans) => {
      for (const scan of scans) scan.receive_country = country;
      scans.unshift({ ...scans[0], track_code: 'InTransit', track_sub_code: 'InTransit_Other', track_name: '',
        actual_time: '2026-01-09 15:31:05', create_date: '2026-01-09 15:31:05', location: 'QLD,EXAMPLE,EXA.01', description });
    });
    const newest = (country: string, description: string) => normalizeCarrierResult(parseTechlink(bound(country, description), IN_TRANSIT)).events![0]!;
    // J&T's own instant for such a scan at a Queensland depot is its wall clock at Sydney's summer offset, not Brisbane's.
    expect(newest('AU', pickup)).toMatchObject({ time: '2026-01-09T15:31:05+11:00', local_time: '2026-01-09T15:31:05', time_zone: 'Australia/Sydney',
      time_zone_basis: 'carrier', location: 'QLD,EXAMPLE,EXA.01', stage: 'in_transit', stage_source: 'carrier_map' });
    expect(newest('AU', 'The parcel is dispatched from the transit center to the next destination')).toMatchObject({ time: '2026-01-09T15:31:05+11:00' });
    // Another partner's scan there, J&T's words in a parcel bound elsewhere, and a sentence other carriers write too
    // in a history with none of J&T's own, keep their wall clock.
    for (const event of [newest('AU', 'Synthetic partner scan'), newest('PL', pickup), newest('AU', 'Your parcel has been delivered.')]) {
      expect(event).toMatchObject({ local_time: '2026-01-09T15:31:05' });
      expect(event.time).toBeUndefined();
    }
  });

  it("reads an import Freightways Global clears in New Zealand as its page does: the clock, the courier's round and the hand-off", () => {
    const bound = (lastMile: string, country = 'NZ') => changed((scans) => {
      for (const scan of scans) Object.assign(scan, { receive_country: country, lm_track_num: lastMile });
      const row = (code: string, clock: string, description: string) => ({ ...scans.at(-1)!, track_code: code.split('_')[0], track_sub_code: code, track_name: '',
        actual_time: clock, create_date: clock, location: country, description });
      scans.unshift(row('InTransit_Other', '2026-01-09 07:46:00', 'On Board, Scanned in area Example Bay / Example Parkby Courier 1.Couriers home branch is East Example'),
        row('InfoReceived_Online', '2026-01-08 15:10:00', 'Pickup, Picked up in area Airportby Courier 1.Couriers home branch is Example'),
        row('InTransit_Arrival', '2026-01-08 13:10:00', 'Arrive at the destination airport'));
    });
    const result = normalizeCarrierResult(parseTechlink(bound('PHC999000107'), IN_TRANSIT));
    expect(result).toMatchObject({ status: 'out_for_delivery', delivery_tracking_number: 'PHC999000107', delivery_carrier: 'freightways-global' });
    // The landing is the page's customs clearance, two hours before the courier takes the parcel up.
    expect(result.events!.slice(0, 3).map(({ time, stage, time_zone_basis }) => [time, stage, time_zone_basis])).toEqual([
      ['2026-01-09T07:46:00+13:00', 'out_for_delivery', 'carrier'], ['2026-01-08T15:10:00+13:00', 'in_transit', 'carrier'], ['2026-01-08T13:10:00+13:00', 'in_transit', 'carrier']]);
    // The area is told, without the courier's number and depot that follow it unspaced.
    expect(result.events!.slice(0, 2).map(({ description }) => description)).toEqual([
      'On Board, Scanned in area Example Bay / Example Park', 'Picked up in area Airport']);
    expect(deliveryHandoff('techlink', IN_TRANSIT, result)).toMatchObject({ carrier: 'freightways-global', number: 'PHC999000107' });
    // Another courier's number in New Zealand leaves the landing on Techlink's clock, and the label elsewhere names no carrier.
    expect(normalizeCarrierResult(parseTechlink(bound('RR000000005NZ'), IN_TRANSIT)).events!.find((event) => event.provider_code === 'InTransit_Arrival')!.time)
      .toBe('2026-01-08T13:10:00+08:00');
    expect(parseTechlink(bound('PHC999000107', 'CA'), IN_TRANSIT)).not.toHaveProperty('delivery_carrier');
  });

  it('reads a parcel through its import: the clearance agent, the customs hold and release, a missed round and the delivery', () => {
    const steps: [string, string, string, string, string][] = [
      ['Delivered', 'Delivered_Other', '2026-01-17 13:20:05', 'US', 'Delivered'],
      ['DeliveryFailure', 'DlvFail_Other', '2026-01-17 08:31:40', 'US', 'Parcel is out for delivery.'],
      ['DeliveryFailure', 'DlvFail_Other', '2026-01-16 15:02:11', 'US', 'Parcel delivery failed [Wrong Address]. Parcel will be returned to the warehouse.'],
      ['Customs', 'Customs_Cleared', '2026-01-14 18:20:00', 'US', 'Import customs cleared'],
      ['Customs', 'Customs_Inspection', '2026-01-12 10:05:00', 'US', 'Parcel hold by customs, awaiting release'],
      ['Customs', 'Customs_Processing', '2026-01-11 09:00:00', 'US', 'Customs clearance process underway'],
      ['Customs', 'CustomsAgent_Pickup', '2026-01-11 07:45:00', 'US', 'The customs clearance agent has collected the parcel.'],
    ];
    const read = (from: number) => normalizeCarrierResult(parseTechlink(changed((scans) => {
      scans.unshift(...steps.slice(from).map(([track_code, track_sub_code, clock, location, description]) => ({ ...scans[0], system_code: '', track_name: '',
        track_code, track_sub_code, create_date: clock, actual_time: clock, location, description })));
      for (const scan of scans) scan.receive_country = 'US';
    }), IN_TRANSIT));
    const held = read(4);
    expect(held).toMatchObject({ status: 'in_transit', current_stage: 'customs', destination_country: 'US', last_status_text: 'Parcel hold by customs, awaiting release' });
    expect(held.events!.map((event) => [event.time ?? event.local_time, event.location, event.stage])).toEqual([
      ['2026-01-12T10:05:00', 'United States', 'customs'], ['2026-01-11T09:00:00', 'United States', 'customs'], ['2026-01-11T07:45:00', 'United States', 'customs'],
      ['2026-01-03T13:14:20+08:00', 'China', 'in_transit'], ['2026-01-02T17:04:08+08:00', 'China', 'accepted'], ['2026-01-01T22:14:00+08:00', undefined, 'registered'],
    ]);
    expect(read(3)).toMatchObject({ current_stage: 'in_transit' });
    expect(read(2)).toMatchObject({ current_stage: 'failed_attempt' });
    expect(read(1)).toMatchObject({ current_stage: 'out_for_delivery' });
    expect(read(0).events!.slice(0, 4).map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'failed_attempt', 'in_transit']);
  });

  it('falls back to the Chinese wording and leaves out a last-mile number that is missing or not one', () => {
    const result = parseTechlink(changed((scans) => {
      for (const scan of scans) Object.assign(scan, { description: '', lm_track_num: '' });
      scans[0]!.lm_track_num = IN_TRANSIT;
    }), IN_TRANSIT);
    expect(result.last_status_text).toBe('包裹装箱');
    expect(result.delivery_tracking_number).toBeUndefined();
    // Two last-mile numbers name none.
    const two = parseTechlink(changed((scans) => { scans[1]!.lm_track_num = 'RR000000019PL'; }), IN_TRANSIT);
    expect(two.delivery_tracking_number).toBeUndefined();
  });

  it('reads an order the tracker does not have as not found, and one before its first scan as no history', async () => {
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(empty(UNKNOWN, '无订单信息')))).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(empty(UNKNOWN, 'success')))).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'indeterminate', name: 'NoHistoryError' });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(empty(UNKNOWN, 'error')))).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('keeps another shipment, a refused or moved lookup, a browser check and a changed reply apart', async () => {
    const lookup = (response: Response) => carrier(vi.fn<typeof fetch>().mockResolvedValue(response)).track({ number: IN_TRANSIT });
    // An entry or a scan for another number is not this parcel's answer.
    await expect(lookup(reply(empty(UNKNOWN, '无订单信息')))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(reply(changed((scans) => { scans[1]!.order_num = UNKNOWN; })))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(reply(changed((_scans, body) => { body.data.push(body.data[0]!); })))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(reply(changed((_scans, body) => { body.code = 500; })))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(new Response(null, { status: 404 }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(new Response(null, { status: 302, headers: { Location: 'http://www.techlinksz.cn/' } }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(new Response('Forbidden', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge' });
    // A browser check, even with HTTP 200, is never a missing parcel.
    await expect(lookup(new Response(CHECK, { status: 200, headers: { 'Content-Type': 'text/html' } }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(new Response('<html><title>Techlink</title></html>', { status: 200 }))).rejects.toMatchObject({ kind: 'schema' });
    for (const change of [
      (_scans: Scan[], body: Reply) => { (body as unknown as Record<string, unknown>).data = {}; },
      (scans: Scan[]) => { scans[0]!.actual_time = '2026-02-30 10:00:00'; scans[0]!.create_date = ''; },
      (scans: Scan[]) => { scans[0]!.actual_time = '2026-01-03T13:14:20'; },
      (scans: Scan[]) => { scans[0]!.description = 7; },
      (scans: Scan[]) => { scans[0]!.description = ''; scans[0]!.track_name = ''; },
      (scans: Scan[]) => { scans[0]!.track_sub_code = 'not a code'; },
    ]) await expect(lookup(reply(changed(change)))).rejects.toMatchObject({ kind: 'schema' });
  });

  it.each([[429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)('preserves HTTP %s as %s', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
    await expect(carrier(fetcher).track({ number: IN_TRANSIT })).rejects.toMatchObject({ kind });
    // An HTTP status is never sent again.
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('tries once more after a lookup that does not reach the service', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply(fixture()));
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    await expect(new TechlinkTracker({ fetcher, recorder }).fetch(IN_TRANSIT, { budgetMs: 2000 })).resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'retry', outcome: 'ok' }));
  });

  it('refuses numbers Techlink does not issue, and pre-aborted lookups, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ZHPHD261301000002ML', 'ZHPHD26010100002ML', 'ZHPHD260101000002M', 'XHPHD260101000002ML', `Z${'0'.repeat(70)}`]) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: IN_TRANSIT }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeTechlinkNumber(' zhphd-260101-000002-ml ')).toBe(IN_TRANSIT);
  });

  it('routes a number Techlink issues to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => String(input) === TECHLINK_API
      ? reply(fixture()) : new Response('', { status: 503 }));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: IN_TRANSIT, carrier: 'techlink' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'techlink', source: 'techlink', result: { current_stage: 'in_transit' } });
  });
});

describe('Techlink status vocabulary', () => {
  it('records every scan code the map knows with the stage it gives', () => {
    const coded = (statuses.entries as { code: string; wording: string; stage: string }[]);
    expect(coded.length).toBeGreaterThan(0);
    for (const entry of coded) {
      expect(statusMap.stage(entry.code, entry.wording.toLowerCase()), entry.code).toBe(entry.stage);
      expect(techlinkStage(entry.code, entry.wording), entry.code).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'Warehousing_Packed', description: 'Parcel has been packed and is ready for outbound shipping' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'Synthetic_Code', description: 'synthetic wording' })).toEqual({ kind: 'unknown' });
    // A family's code maps the wording listed with it, or its delivering partner's reading of it; another of its rows falls to
    // the shared rules.
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'InTransit_Other', description: 'Your shipment has arrived at sorting center' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    for (const description of ['Your shipment has been processed at sorting center and ready for shipping', 'Your shipment has departed from the transit origin',
      'Your shipment has arrived at the transit destination', 'Your shipment is in process at sorting center', 'Processing at facility']) {
      expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'InTransit_Other', description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'InTransit_Other', description: 'Synthetic other scan' })).toEqual({ kind: 'unknown' });
    // A numbered code of the family is read the same way.
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'InTransit_Other_01', description: 'Shipment in Transit' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'InTransit_Other_01', description: 'Synthetic other scan' })).toEqual({ kind: 'unknown' });
    // A move abroad has a code of its own, which stages it whatever its wording.
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'InTransit_Oversea', description: 'In transit, it is currently in transit to the next facility' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(techlinkStage('InTransit_Oversea', 'Synthetic move abroad')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // The destination hub's receipt, under a code that names the online data, is a move, not the order's data.
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'InfoReceived_Online', description: 'Shipment Received at Facility' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(techlinkStage('InTransit_Other', 'Delivery attempted, recipient not at home')).not.toMatchObject({ source: 'carrier_map' });
    // iMile's rows in Mexico, after its step label: its receipt after the import clearance is a hand-over on the way.
    for (const [code, wording, stage] of [
      ['InTransit_Other', 'Received, Your order has been received at 【EX-SAMPLE.DS】.', 'in_transit'],
      ['InTransit_Other', 'In Transit, Your order has been shipped from 【Example Center】.', 'in_transit'],
      ['InTransit_Other', 'Delivery, Your order has arrived at 【EX-Sample.DS】', 'in_transit'],
      ['Delivered_Other', 'Delivered, Your order has been delivered successfully.', 'delivered'],
    ] as const) expect(techlinkMappedStage(code, wording), wording).toBe(stage);
    // iMile's rows, whatever centre they name, and YWE's, whatever reason; the sentence decides over the family.
    expect(techlinkStage('InTransit_Other', '【Example center】Parcel shipped to【EXA 01】.')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // J&T Express Australia's, with its customer service line; its pickup is Techlink's handover.
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'InTransit_Other',
      description: 'The parcel has been successfully picked up and is being prepared for transportation. Customer service:130000' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(techlinkStage('InTransit_Other', 'Your parcel has been delivered.')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(techlinkStage('DlvFail_Other', 'Parcel delivery failed [Synthetic Reason]. Parcel will be returned to the warehouse.'))
      .toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'DlvFail_Other', description: 'Parcel is out for delivery.' }))
      .toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(techlinkStage('Synthetic_Code', '【Example center】Parcel shipped to【EXA 01】.')).not.toMatchObject({ source: 'carrier_map' });
    expect(techlinkStage('Synthetic_Code', 'synthetic wording')).toBeNull();
  });

  it('reads SpeedX\'s and SwiftX\'s rows in the United States by their own maps, and the arrival at the airport of departure', () => {
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'InTransit_AirportArr', description: 'Arrived at origin airport' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    for (const description of ['Arrival at Destination Facility', 'Processing at Designated Facility', 'Arrived at Origin Hub', 'Departed Destination Hub',
      'Arrived At Warehouse']) {
      expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'InTransit_Other', description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'Delivered_Other', description: 'Delivered' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    // SpeedX's delivery, whatever place it names, and its parcelshop, which waits for the recipient.
    for (const description of ['Delivered. Position: Front Door', 'Delivered. Position: Synthetic place']) {
      expect(techlinkStage('Delivered_Other', description), description).toEqual({ stage: 'delivered', source: 'carrier_map' });
    }
    expect(techlinkStage('Delivered_Other', 'Delivered to PUDO')).toEqual({ stage: 'ready_for_pickup', source: 'carrier_map' });
    // SwiftX's own notice that it is looking for the parcel.
    expect(techlinkStage('DlvFail_Other', 'Package missing')).toEqual({ stage: 'exception', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'InTransit_Other', description: 'Departed Origin Hub' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // USPS's scans, with USPS's own sentence after an arrow: its map reads the scan before it.
    expect(techlinkStage('InTransit_Other', 'Arrived at USPS Facility -> Your item arrived at our EXAMPLE CITY DISTRIBUTION CENTER origin facility '
      + 'on November 2, 2026 at 4:47 pm. The item is currently in transit to the destination.')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(techlinkStage('Delivered_Other', 'Delivered, In/At Mailbox -> Your item was delivered in or at the mailbox at 1:05 pm on November 3, 2026 in EXAMPLE CITY.'))
      .toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(techlinkStage('InTransit_Other', 'Synthetic scan -> Your item is somewhere')).not.toMatchObject({ source: 'carrier_map' });
    // Only a family's code takes a partner's reading.
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'Synthetic_Code', description: 'Delivered. Position: Front Door' })).toEqual({ kind: 'unknown' });
  });

  it('tells where SpeedX or USPS left a delivered parcel, and nothing for one handed over in person', () => {
    const read = (description: string, code = 'Delivered_Other') => parseTechlink(changed((scans) => {
      Object.assign(scans[0]!, { track_code: code.split('_')[0], track_sub_code: code, track_name: description, description, location: 'US', receive_country: 'US' });
    }), IN_TRANSIT);
    expect(read('Delivered. Position: Front Door')).toMatchObject({ current_stage: 'delivered', delivery_note: 'Front Door' });
    expect(read('Delivered, In/At Mailbox -> Your item was delivered in or at the mailbox at 1:05 pm on November 3, 2026 in EXAMPLE CITY.'))
      .toMatchObject({ current_stage: 'delivered', delivery_note: 'In/At Mailbox' });
    expect(viewerText(read('Delivered. Position: Front Door'))).not.toMatch(/front door/i);
    for (const description of ['Delivered. Position: Meet customer', 'Delivered']) expect(read(description), description).not.toHaveProperty('delivery_note');
  });

  it('reads InPost\'s rows in the United Kingdom: a transit airport and the delivery depot on the way, and its address query after the round as a missed round', () => {
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'TransitAirport_Arr', description: 'arrived at the transit airport' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'InTransit_Other', description: 'your parcel has arrived at your delivery depot' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(techlinkStage('DlvFail_Security', 'We need some more information about your address. Please chat with us'))
      .toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    // Under the failure family's code, the sentence decides: another of its rows is not read as this one.
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'DlvFail_Security', description: 'synthetic wording' })).toEqual({ kind: 'unknown' });
  });

  it('reads InPost\'s hold for the sender\'s details, its new round and locker under the failure code, and the collection from the locker as the delivery', () => {
    const rows: [string, string, string][] = [
      ['InTransit_Other', 'Your parcel is at our national hub', 'in_transit'],
      ['DlvFail_Security', 'We have your parcel but need some additional information from your sender', 'exception'],
      ['DlvFail_Security', 'Your parcel is with one of our drivers for delivery', 'out_for_delivery'],
      ['DlvFail_Security', 'Your parcel is ready to collect', 'ready_for_pickup'],
      ['Delivered_Other', 'Your parcel has been collected', 'delivered'],
    ];
    for (const [code, wording, stage] of rows) expect(techlinkStage(code, wording), wording).toEqual({ stage, source: 'carrier_map' });
    // The collection is the delivery only under the delivered family's code.
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'InTransit_Other', description: 'your parcel has been collected' })).not.toEqual({ kind: 'mapped', stage: 'delivered' });
  });

  it('reads a no-contact failure\'s code by its sentence: the missed round, then the new round under the same code', () => {
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'DlvFail_NoContact',
      description: 'Attempted Delivery:Building Closed/Weekend/Holiday. The package is undeliverable and schedule to redelivery' }))
      .toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'DlvFail_NoContact', description: 'Out for Delivery' }))
      .toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    // Another reason in the same sentence is still a missed round, by the shared wording rules.
    expect(techlinkStage('DlvFail_NoContact', 'Attempted Delivery:Synthetic Reason. The package is undeliverable and schedule to redelivery'))
      .toMatchObject({ stage: 'failed_attempt' });
    // SwiftX's failed delivery, relayed with the driver's note and SwiftX's help line on the same line, reads by SwiftX's map.
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'DlvFail_OtherReason', description: 'Delivery failed\nNote: Business was closed '
      + 'during delivery attempt. Please provide alternative delivery instructions or schedule. For assistance, contact SwiftX at +1 000-000-0000' }))
      .toEqual({ kind: 'mapped', stage: 'failed_attempt' });
  });

  it("reads a delivering partner's hub scans as transit and its delivery to the customer as delivered", () => {
    for (const [code, description, stage] of [['InTransit_Other', 'Scan In - Hub', 'in_transit'], ['InTransit_Other', 'Scan Out - Hub', 'in_transit'],
      ['Delivered_Other', 'Parcel Delivered to Customer', 'delivered']] as const) {
      expect(statusMapAnswer({ carrier: 'techlink', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage });
    }
  });
});

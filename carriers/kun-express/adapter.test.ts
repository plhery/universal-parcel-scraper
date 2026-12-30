import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { withReturnStates } from '../../core/status/returnState.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { withReturnTrip } from '../../providers/shared/returnTrip.js';
import { adapter, KunExpressTracker } from './adapter.js';
import { KUN_EXPRESS_ORIGIN, kunExpressClock, parseKunExpressPage, parseKunExpressTrack, repeatsKunExpressRow, splitKunExpressRow } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import carrier from './carrier.json' with { type: 'json' };

const NUMBER = 'KUN9900000001';
const REFERENCE = '890000000000001';
const UNKNOWN = 'KUN9900000009';
// Noon in Beijing on 11 March, after the fixture's rows.
const READ_AT = Date.parse('2026-03-11T04:00:00Z');
type Reply = ReturnType<typeof JSON.parse>;
const fixture = (name: string): Reply => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const row = (clock: string, content = 'Row', location = '') => ({ clock, content, location, code: '' });

describe('Kun Express numbers', () => {
  it('claims KUN and ten digits, and nothing shorter, longer or under another prefix', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'kun-express', confidence: 'high', candidates: ['kun-express'] });
    for (const other of ['KUN990000001', 'KUN99000000001', 'KUNX9900000001', 'XKUN9900000001', 'KUN9900000001X', 'KUM9900000001']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('kun-express');
    }
  });
});

describe('Kun Express tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('track')));
    await expect(new KunExpressTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER.toLowerCase())).resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${KUN_EXPRESS_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
    expect(KUN_EXPRESS_ORIGIN).toBe('http://1.117.249.36:8082');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'kun-express', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads its own rows on Beijing time and the USPS rows it copies as wall clocks, each once, without the sender', () => {
    const result = parseKunExpressTrack(fixture('track'), NUMBER, READ_AT)!;
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered, In/At Mailbox',
      last_update: null, last_update_local: '2026-03-10T11:55:00', service_name: 'KUN US Line', destination_country: 'US',
    });
    expect(result.events!.map(({ time, local_time, description, location, provider_code, stage, stage_source }) =>
      [time ?? local_time, description, location, provider_code, stage, stage_source])).toEqual([
      ['2026-03-10T11:55:00', 'Delivered, In/At Mailbox', 'SAMPLETOWN, NY, 00001', undefined, 'delivered', 'carrier_map'],
      ['2026-03-10T08:30:00', 'Out for Delivery', 'SAMPLETOWN, NY, 00001', undefined, 'out_for_delivery', 'carrier_map'],
      ['2026-03-09', 'In Transit to Next Facility', undefined, undefined, 'in_transit', 'carrier_map'],
      ['2026-03-08T21:07:00', 'Arrived at USPS Regional Facility', 'EXAMPLE NY DISTRIBUTION CENTER', undefined, 'in_transit', 'wording:language'],
      ['2026-03-07T09:04:00', 'Accepted at USPS Origin Facility', 'SAMPLE CITY, CA, 00002', undefined, 'in_transit', 'carrier_map'],
      ['2026-03-07T02:24:00', 'custom clearance completed', 'US', undefined, 'in_transit', 'carrier_map'],
      ['2026-03-06T05:06:55+08:00', 'arrived at airport of destination', 'LAX', undefined, 'in_transit', 'carrier_map'],
      ['2026-03-05T15:16:01+08:00', 'departed from airport of origin', 'PVG', undefined, 'in_transit', 'carrier_map'],
      ['2026-03-04T20:07:59+08:00', 'Arrive at the sorting center for operation and transfer', 'HANGZHOU', undefined, 'in_transit', 'carrier_map'],
      ['2026-03-03T09:09:05+08:00', 'KUN Warehouse', undefined, 'SHIPMENT', 'in_transit', 'carrier_map'],
      ['2026-03-03T08:59:32+08:00', 'Arrived at the receiving point', 'KUN Warehouse', 'ARRIVAL', 'accepted', 'carrier_map'],
      ['2026-03-02T20:12:17+08:00', 'Shipment information received', undefined, undefined, 'registered', 'carrier_map'],
    ]);
    // Only the forwarder's own rows carry an offset.
    expect(result.events!.filter((event) => event.time).every((event) => event.stage_source === 'carrier_map')).toBe(true);
    expect(result.canonical_tracking_number ?? result.delivery_tracking_number ?? result.delivery_carrier).toBeUndefined();
    const text = JSON.stringify(result);
    for (const value of ['Synthetic Shop', '->', 'Your item', 'OK.', 'On the Way']) {
      expect(text, value).not.toContain(value);
    }
  });

  it('tells where USPS left the parcel to its owner alone, and the hours USPS promises on the day of the round', () => {
    const delivered = parseKunExpressTrack(fixture('track'), NUMBER, READ_AT)!;
    expect(delivered).toMatchObject({ delivery_note: 'In/At Mailbox', expected_delivery: null });
    expect(viewerText(delivered)).not.toContain('Mailbox');
    const round = (wording: string) => {
      const reply = fixture('track');
      const [record] = reply[0].data;
      record.trackDetails = record.trackDetails.filter((scan: { track_content: string }) => !scan.track_content.includes('Delivered'));
      const out = record.trackDetails.find((scan: { track_content: string }) => scan.track_content.includes('Out for Delivery'));
      out.track_content = out.track_content.replace('Out for Delivery', wording);
      return parseKunExpressTrack(reply, NUMBER, READ_AT)!;
    };
    expect(round('Out for Delivery, Expected Delivery Between 1:15pm and 4:15pm')).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-03-10 13:15–16:15' });
    expect(round('Out for Delivery, Expected Delivery by 5:15pm')).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-03-10' });
    expect(round('Out for Delivery').expected_delivery).toBeNull();
  });

  it('drops a warehouse departure dated a day or more after the delivery', () => {
    const reply = fixture('track');
    const details = reply[0].data[0].trackDetails;
    const departure = details.find((detail: { track_kind: string }) => detail.track_kind === 'SHIPMENT');
    details.unshift({ ...departure, track_id: '2000099', track_date: '2026-03-12 16:09:05', track_createdate: '2026-03-12 16:09:05' });
    const result = parseKunExpressTrack(reply, NUMBER, Date.parse('2026-03-13T00:00:00Z'))!;
    expect(result).toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered, In/At Mailbox' });
    expect(result.events!.filter((event) => event.provider_code === 'SHIPMENT')).toHaveLength(1);
  });

  it('finds the parcel by the shipper’s reference and names its own number', () => {
    expect(parseKunExpressTrack(fixture('track'), REFERENCE, READ_AT)?.canonical_tracking_number).toBe(NUMBER);
  });

  it('reads a row to the second on Beijing time, one to the minute as a wall clock and midnight as a day', () => {
    expect(kunExpressClock(row('2026-03-03 08:59:32'))).toBe('platform');
    expect(kunExpressClock(row('2026-03-03 08:59:00'))).toBe('wall');
    expect(kunExpressClock(row('2026-03-03 00:00:00'))).toBe('day');
    // A row to the second at midnight is still the forwarder's.
    expect(kunExpressClock(row('2026-03-03 00:00:07'))).toBe('platform');
  });

  it("reads GOFO's rows to the second on their station's clock, live too", async () => {
    const scans = [['2026-03-08 19:44:33', 'Delivered, Door/Yard.', 'SAMPLETOWN,NJ'], ['2026-03-08 06:56:50', 'Out for Delivery', 'Example City,NJ'],
      ['2026-03-07 19:00:12', 'In Transit to Next Facility', ''], ['2026-03-06 18:09:06', 'Departed GOFO Regional Hub', 'Carteret,NJ']] as const;
    for (const [clock, content, place] of scans) expect(kunExpressClock({ ...row(clock, content, place), written: '2026-03-10 14:00:00' }), content).toBe('wall');
    // Written less than twelve hours after its digits, a row can't be on a US clock.
    expect(kunExpressClock({ ...row('2026-03-08 06:56:50', 'Out for Delivery', 'Example City,NJ'), written: '2026-03-08 08:00:00' })).toBe('platform');
    const reply = fixture('track');
    const details = reply[0].data[0].trackDetails;
    reply[0].data[0].trackDetails = [...scans.map(([track_date, track_content, track_location], at) =>
      ({ ...details[0], track_id: `20001${at}`, track_date, track_content, track_location, track_kind: '', track_createdate: '2026-03-10 14:00:00' })), ...details.slice(-4)];
    const tracker = new KunExpressTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(json(reply)), recorder: NOOP_RECORDER });
    const { events } = dateLocalClocks('kun-express', await tracker.fetch(NUMBER));
    expect(events!.slice(0, 5).map(({ time, time_zone_basis }) => [time, time_zone_basis])).toEqual([
      ['2026-03-08T19:44:33-04:00', 'place'], ['2026-03-08T06:56:50-04:00', 'place'], ['2026-03-07T19:00:12-05:00', 'neighbour'],
      ['2026-03-06T18:09:06-05:00', 'place'], ['2026-03-03T09:09:05+08:00', undefined],
    ]);
  });

  it("reads SwiftX's hubs on the hub's clock, each step on the way", () => {
    const payload = fixture('track');
    const [first] = payload[0].data[0].trackDetails;
    const scan = (track_date: string, track_content: string, track_location: string, track_kind = '') => ({ ...first, track_date, track_content, track_location, track_kind });
    payload[0].data[0].trackDetails = [scan('2026-01-09 20:15:07', 'Arrived at Destination Hub', 'US, NORCROSS, ATL HUB'),
      scan('2026-01-06 04:30:22', 'Departed Origin Hub', 'US, LINDEN, EWR HUB'), scan('2026-01-05 22:10:41', 'Arrived at Origin Hub', 'US, LINDEN, EWR HUB'),
      scan('2026-01-05 08:20:31', 'Shipment completed the customs clearance process at destination', 'US')];
    const result = dateLocalClocks('kun-express', parseKunExpressTrack(payload, NUMBER, READ_AT)!);
    expect(result.events!.map(({ time, stage, stage_source }) => [time, stage, stage_source])).toEqual([
      ['2026-01-09T20:15:07-05:00', 'in_transit', 'carrier_map'], ['2026-01-06T04:30:22-05:00', 'in_transit', 'carrier_map'],
      ['2026-01-05T22:10:41-05:00', 'in_transit', 'carrier_map'], ['2026-01-05T08:20:31+08:00', 'in_transit', 'carrier_map']]);
  });

  it('cuts the place a copied row leads with and USPS’s explanation', () => {
    expect(splitKunExpressRow('SAMPLETOWN, NY 00001, Out for Delivery', 'SAMPLETOWN,NY 00001'))
      .toEqual({ content: 'Out for Delivery', location: 'SAMPLETOWN, NY 00001' });
    expect(splitKunExpressRow('SAMPLETOWN,NY 00001-0001, Delivered -> Your item was delivered in SAMPLETOWN, NY 00001-0001.', 'SAMPLETOWN, NY 00001-0001'))
      .toEqual({ content: 'Delivered', location: 'SAMPLETOWN, NY 00001-0001' });
    // A wording that does not lead with the row's place stays whole.
    expect(splitKunExpressRow('In Transit to Next Facility, Arriving On Time ->', 'US'))
      .toEqual({ content: 'In Transit to Next Facility, Arriving On Time', location: 'US' });
    expect(splitKunExpressRow('U.S. Postal Service, The goods are in transit', 'JFK'))
      .toEqual({ content: 'The goods are in transit', location: 'JFK' });
    expect(splitKunExpressRow('', 'KUN Warehouse')).toEqual({ content: '', location: 'KUN Warehouse' });
    // A row copied without USPS's status reads as its explanation, with its place or without.
    const explanation = 'Your item could not be delivered or returned to sender. As of 9:00 am on March 9, 2026, it is being forwarded to the USPS Mail Recovery Center where it will be processed. Please initiate a missing mail search on your item.';
    expect(splitKunExpressRow(`, -> ${explanation}`, 'US')).toEqual({ content: explanation, location: 'US' });
    expect(splitKunExpressRow(`SAMPLETOWN, NY 00001, -> ${explanation}`, 'SAMPLETOWN, NY 00001')).toEqual({ content: explanation, location: 'SAMPLETOWN, NY 00001' });
  });

  it('reads USPS’s explanation of a row copied without its status, the item sent to the Mail Recovery Center, as an exception', () => {
    const payload = fixture('track');
    const record = payload[0].data[0];
    const explanation = 'Your item could not be delivered or returned to sender. As of 9:00 am on March 9, 2026, it is being forwarded to the USPS Mail Recovery Center where it will be processed. Please initiate a missing mail search on your item.';
    record.trackDetails.unshift({ ...record.trackDetails[5], track_id: '2000098', track_date: '2026-03-09 09:00:00', track_createdate: '2026-03-09 09:00:00',
      track_location: 'US', track_content: `, -> ${explanation}` });
    const event = parseKunExpressTrack(payload, NUMBER, READ_AT)!.events!.find((scan) => scan.local_time === '2026-03-09T09:00:00');
    expect(event).toMatchObject({ description: explanation, location: 'US', stage: 'exception', stage_source: 'carrier_map' });
  });

  describe('after USPS starts a return', () => {
    const read = (scans: [clock: string, place: string, wording: string][]) => {
      const payload = fixture('track');
      const record = payload[0].data[0];
      record.trackDetails = scans.map(([track_date, track_location, track_content], index) => (
        { ...record.trackDetails[0], track_id: String(2000200 + index), track_kind: '', track_date, track_createdate: '2026-03-20 09:00:00', track_location, track_content }));
      return withReturnStates(parseKunExpressTrack(payload, NUMBER, Date.parse('2026-04-01T00:00:00Z'))!);
    };
    const stages = (result: ReturnType<typeof read>) => result.events!.map(({ description, stage, return_state }) => [description, stage, return_state]);
    const start: [string, string, string][] = [
      ['2026-03-06 10:15:00', 'EXAMPLE CA DISTRIBUTION CENTER', 'Departed USPS Facility'],
      ['2026-03-05 15:40:00', 'SAMPLETOWN, CA, 00003', 'Return to Sender Processed'],
      ['2026-03-05 09:20:00', 'SAMPLETOWN, CA, 00003', 'Returned to Sender'],
      ['2026-03-05 09:05:00', 'SAMPLETOWN, CA, 00003', 'Arrived at Post Office'],
    ];

    it('reads the scans as the way back and the delivery as the sender’s', () => {
      const back = read(start);
      expect(back).toMatchObject({ current_stage: 'exception', current_stage_source: 'carrier_map' });
      expect(stages(back)).toEqual([['Departed USPS Facility', 'exception', 'under_way'], ['Return to Sender Processed', 'exception', 'under_way'],
        ['Returned to Sender', 'exception', 'under_way'], ['Arrived at Post Office', 'in_transit', undefined]]);
      expect(read([['2026-03-10 11:30:00', 'EXAMPLE CITY, NY, 00004', 'Delivered, In/At Mailbox'], ...start])).toMatchObject({ current_stage: 'returned' });
    });

    it('ends the way back at a new label: the sender sends the parcel again, and the delivery is the recipient’s', () => {
      const again = read([
        ['2026-03-14 11:30:00', 'SAMPLETOWN, CA, 00003', 'Delivered, In/At Mailbox'],
        ['2026-03-11 18:10:00', 'EXAMPLE CITY, NY, 00004', 'Shipment Received, Package Acceptance Pending'],
        ['2026-03-10 11:30:00', 'EXAMPLE CITY, NY, 00004', 'Shipping Label Created'],
        ['2026-03-08 06:25:00', 'US', 'On the Way'], ...start]);
      expect(again).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
      expect(stages(again).slice(0, 5)).toEqual([['Delivered, In/At Mailbox', 'delivered', undefined],
        ['Shipment Received, Package Acceptance Pending', 'in_transit', undefined], ['Shipping Label Created', 'registered', undefined],
        ['On the Way', 'exception', 'under_way'], ['Departed USPS Facility', 'exception', 'under_way']]);
    });

    it('reads a provider’s copy the same way', () => {
      const scan = (description: string, stage: string) => ({ description, stage, stage_source: 'wording' });
      const copy = [scan('Delivered', 'delivered'), scan('Departed USPS Facility', 'in_transit'), scan('Returned to Sender', 'exception')];
      const provided = (events: typeof copy) => withReturnTrip({ carrier_name: 'Provider', status: 'delivered', events }, 'kun-express').events!.map(({ stage }) => stage);
      expect(provided(copy)).toEqual(['returned', 'exception', 'exception']);
      expect(provided([copy[0]!, scan('Shipping Label Created', 'registered'), ...copy.slice(1)])).toEqual(['delivered', 'registered', 'in_transit', 'exception']);
    });
  });

  it('takes a wording that ends with another after a comma as that scan again, at one clock and place only', () => {
    expect(repeatsKunExpressRow('On the Way, Arrived at USPS Facility', 'Arrived at USPS Facility')).toBe(true);
    expect(repeatsKunExpressRow('Arrived at USPS Facility', 'On the Way, Arrived at USPS Facility')).toBe(false);
    expect(repeatsKunExpressRow('Arrived at USPS Facility', 'Arrived at USPS Facility')).toBe(false);
    expect(repeatsKunExpressRow('Shipping Label Created, USPS Awaiting Item', 'Item')).toBe(false);
    const payload = fixture('track');
    const record = payload[0].data[0];
    const copy = (track_date: string, track_location: string, track_content: string) => ({ ...record.trackDetails[5], track_date, track_location, track_content });
    record.trackDetails = [
      copy('2026-03-08 21:07:00', 'EXAMPLE NY DISTRIBUTION CENTER', 'On the Way, Departed USPS Facility'),
      copy('2026-03-08 21:07:00', 'OTHER NY DISTRIBUTION CENTER', 'Departed USPS Facility'),
      copy('2026-03-08 20:07:00', 'EXAMPLE NY DISTRIBUTION CENTER', 'Departed USPS Facility'),
    ];
    // Another place or another clock is another scan, so a lone category stays.
    expect(parseKunExpressTrack(payload, NUMBER, READ_AT)!.events!.map((event) => event.description))
      .toEqual(['On the Way, Departed USPS Facility', 'Departed USPS Facility', 'Departed USPS Facility']);
  });

  it('reads a USPS step copied twice at one clock and place once', () => {
    const payload = fixture('track');
    const record = payload[0].data[0];
    const copies = (rows: [clock: string, place: string, wording: string][]) => {
      record.trackDetails = rows.map(([track_date, track_location, track_content], index) => (
        { ...record.trackDetails[0], track_id: String(2000100 + index), track_kind: '', track_date, track_location, track_content }));
      return parseKunExpressTrack(payload, NUMBER, READ_AT)!.events!.map(({ description, stage }) => [description, stage]);
    };
    const hub = 'EXAMPLE NY DISTRIBUTION CENTER';
    expect(copies([
      ['2026-03-09 20:31:00', hub, 'Arrived at USPS Regional Destination Facility'], ['2026-03-09 20:31:00', hub, 'Arrived at USPS Facility'],
      // The forecast goes once a later scan came.
      ['2026-03-09 11:06:00', 'US', 'On the Way, In Transit, Arriving On Time -> Your package is on track.'], ['2026-03-09 11:06:00', 'US', 'In Transit to Next Facility'],
      ['2026-03-08 21:07:00', hub, 'On the Way, Departed USPS Facility'], ['2026-03-08 21:07:00', hub, 'Departed USPS Regional Facility'],
      ['2026-03-07 09:04:00', 'SAMPLE CITY, CA 00002', 'Accepted at USPS Facility'], ['2026-03-07 09:04:00', 'SAMPLE CITY, CA 00002', 'Accepted at USPS Origin Facility'],
    ])).toEqual([
      ['Arrived at USPS Regional Destination Facility', 'in_transit'], ['In Transit to Next Facility', 'in_transit'],
      ['Departed USPS Regional Facility', 'in_transit'], ['Accepted at USPS Origin Facility', 'in_transit'],
    ]);
    // Another step, place or clock is another scan, and a lone forecast stays.
    expect(copies([
      ['2026-03-09 11:06:00', 'US', 'On the Way, In Transit, Arriving On Time'], ['2026-03-08 21:07:00', hub, 'Departed USPS Regional Facility'],
      ['2026-03-08 21:07:00', hub, 'Arrived at USPS Facility'], ['2026-03-08 21:07:00', 'OTHER NY DISTRIBUTION CENTER', 'Departed USPS Facility'],
      ['2026-03-08 19:42:00', hub, 'Departed USPS Facility'],
    ])).toHaveLength(5);
  });

  it('reads the page’s unknown-number answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${KUN_EXPRESS_ORIGIN}/trackIndex.htm`);
    expect(() => parseKunExpressPage(page('page-unknown'), UNKNOWN, READ_AT)).toThrow('could not locate');
  });

  it('maps every wording it lists by wording alone, and the app reads the map', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage ?? undefined);
    // The country's code alone, a copied row whose status and explanation earlier releases cut, keeps the stage it had.
    expect(statusMapAnswer({ carrier: 'kun-express', providerCode: null, description: 'US' })).toMatchObject({ kind: 'intentional_gap' });
    expect(statusMapAnswer({ carrier: 'kun-express', providerCode: 'ARRIVAL', description: 'Arrived at the receiving point' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    // The warehouse's departure, followed by its place.
    expect(statusMapAnswer({ carrier: 'kun-express', providerCode: 'SHIPMENT', description: '货物离开仓库' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // USPS's wordings the map lists read in transit, its acceptance after the flight included; others are left to the shared rules.
    expect(statusMapAnswer({ carrier: 'kun-express', providerCode: null, description: 'Arrived at USPS Regional Facility' })).toEqual({ kind: 'unknown' });
    for (const description of ['Accepted at USPS Facility', 'Arrived at USPS Facility', 'On the Way, Departed USPS Facility']) {
      expect(statusMapAnswer({ carrier: 'kun-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // SwiftX's rows: the warehouse its round leaves from, and its delivery.
    expect(statusMapAnswer({ carrier: 'kun-express', providerCode: null, description: 'Arrived At Warehouse' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'kun-express', providerCode: null, description: 'Delivered' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    // USPS's round that could not deliver to the address is a missed delivery, as on USPS's own row.
    expect(statusMapAnswer({ carrier: 'kun-express', providerCode: null, description: 'Insufficient Address' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    // The import clearance under way is customs; once completed, the parcel goes on.
    expect(statusMapAnswer({ carrier: 'kun-express', providerCode: null, description: 'Shipment started the customs clearance process at destination' }))
      .toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMapAnswer({ carrier: 'kun-express', providerCode: null, description: 'Shipment completed the customs clearance process at destination' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(carrier.portal.url).toBe('http://1.117.249.36:8082/trackIndex.htm?documentCode={trackingNumber}');
    expect(carrier.portal).not.toHaveProperty('canaryUrl');
    expect(carrier.links).toEqual([{ domains: ['1.117.249.36'], pathPattern: '^/trackIndex\\.htm$', params: ['documentCode'] }]);
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, YuanpengTracker } from './adapter.js';
import { parseYuanpengPage, parseYuanpengTrack, YUANPENG_ORIGIN } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import carrier from './carrier.json' with { type: 'json' };

const NUMBER = 'YP0168865416KD';
const REFERENCE = 'XMUN36K52124';
const USPS = '9214490416421002545694';
const UNKNOWN = 'YP0000000000KD';
// The lookup's moment, after the delivery.
const READ_AT = Date.parse('2026-11-20T16:00:00Z');
type Reply = ReturnType<typeof JSON.parse>;
const fixture = (name: string): Reply => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Yuanpeng tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('track')));
    await expect(new YuanpengTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER.toLowerCase())).resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${YUANPENG_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
    expect(YUANPENG_ORIGIN).toBe('http://www.yuanpeng56.com:8082');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'yuanpeng', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads its own rows on Beijing time and the USPS rows it copies as wall clocks, and names the USPS number', () => {
    const result = parseYuanpengTrack(fixture('track'), NUMBER, READ_AT)!;
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language', last_status_text: 'Delivered, In/At Mailbox',
      last_update: null, last_update_local: '2026-11-19T15:17:00', service_name: '远朋美国食品小包专线', destination_country: 'US',
      delivery_carrier: 'usps', delivery_tracking_number: USPS,
    });
    expect(result.events!.map(({ time, local_time, description, location, provider_code, stage, stage_source }) =>
      [time ?? local_time, description, location, provider_code, stage, stage_source])).toEqual([
      ['2026-11-19T15:17:00', 'Delivered, In/At Mailbox', 'MASSENA, NY, 13662', undefined, 'delivered', 'wording:language'],
      ['2026-11-19T07:30:00', 'Out for Delivery', 'MASSENA, NY, 13662', undefined, 'out_for_delivery', 'wording:language'],
      ['2026-11-19T07:30:00', 'Out for Delivery, Expected Delivery by 7:20pm', 'MASSENA, NY, 13662', undefined, 'out_for_delivery', 'wording:language'],
      ['2026-11-19T07:19:00', 'Arrived at Post Office', 'MASSENA, NY, 13662', undefined, 'in_transit', 'wording:language'],
      ['2026-11-19T02:26:00', 'Arrived at USPS Facility', 'WATERTOWN, NY, 13601', undefined, 'in_transit', 'wording:language'],
      ['2026-11-19T00:55:00', 'Departed USPS Facility', 'SYRACUSE NY DISTRIBUTION CENTER', undefined, 'in_transit', 'wording:language'],
      ['2026-11-18T12:55:00', 'Arrived at USPS Facility', 'SYRACUSE NY DISTRIBUTION CENTER', undefined, 'in_transit', 'wording:language'],
      ['2026-11-18T12:00:00', 'In Transit to Next Facility', undefined, undefined, 'in_transit', 'wording:language'],
      ['2026-11-18T08:00:00', 'On the Way, In Transit, Arriving On Time', undefined, undefined, 'in_transit', 'wording:language'],
      ['2026-11-18T08:00:00', 'In Transit to Next Facility', undefined, undefined, 'in_transit', 'wording:language'],
      ['2026-11-18T05:30:00', 'Departed USPS Facility', 'QUEENS NY DISTRIBUTION CENTER', undefined, 'in_transit', 'wording:language'],
      ['2026-11-17T12:47:00', 'Arrived at USPS Facility', 'QUEENS NY DISTRIBUTION CENTER', undefined, 'in_transit', 'wording:language'],
      ['2026-11-17T11:32:00', 'Accepted at USPS Facility', 'QUEENS NY DISTRIBUTION CENTER', undefined, 'in_transit', 'wording:language'],
      ['2026-11-11T02:06:00', 'Shipping Label Created', 'SPRINGFIELD GARDENS, NY, 11413', undefined, 'registered', 'wording:language'],
      ['2026-11-11', 'Pre-Shipment Info Sent to USPS', undefined, undefined, 'registered', 'carrier_map'],
      ['2026-11-09T20:54:58+08:00', `Last Mile Tracking Number ${USPS}`, undefined, undefined, 'in_transit', 'none'],
      ['2026-11-09T20:54:58+08:00', 'Goods leaving the processing center', 'shenzhen', 'SHIPMENT', 'in_transit', 'carrier_map'],
      ['2026-11-09T15:57:44+08:00', 'Arriving at the receiving point', 'shenzhen', 'ARRIVAL', 'accepted', 'carrier_map'],
    ]);
    // The platform's scripted rows from the airport to customs are named, not kept as scans.
    expect(result.written_ahead).toHaveLength(8);
    expect(result.planned_events!.map((event) => event.description)).toContain('In clearance processing');
    const text = JSON.stringify(result);
    for (const value of ['->', 'Your item', 'SAMPLE', REFERENCE]) expect(text, value).not.toContain(value);
  });

  it('reads the rows it copies from Royal Mail, NZ Post and SpeedX on their own clocks', () => {
    const read = (country: string, rows: [date: string, place: string, content: string, written?: string][]) => {
      const reply = fixture('track');
      const record = reply[0].data[0];
      const model = record.trackDetails.at(-1);
      record.consigneeCountry = country;
      record.trackDetails = rows.map(([date, place, content, written = date]) => ({ ...model, track_kind: '', track_date: date, track_createdate: written,
        track_location: place, track_content: place ? `${place}, ${content}` : content }));
      return parseYuanpengTrack(reply, NUMBER, READ_AT)!.events!.map(({ time, time_zone, location, description, stage }) =>
        [time, time_zone, location, description, stage]);
    };
    expect(read('GB', [
      ['2026-11-19 08:50:18', 'Sampleton EX40 DO', 'Due for delivery today'],
      ['2026-11-18 14:53:56', 'Sampleton MC', 'Accepted at'],
      ['2026-11-18 06:22:08', '', 'Shipment Data Processed'],
      ['2026-11-18 06:22:06', 'National Parcel Hub', 'Accepted at'],
      ['2026-11-12 20:45:31', '', 'Last Mile Tracking Number QP000000005GB'],
    ])).toEqual([
      ['2026-11-19T08:50:18+00:00', 'Europe/London', 'Sampleton EX40 DO', 'Due for delivery today', 'out_for_delivery'],
      ['2026-11-18T14:53:56+00:00', 'Europe/London', 'Sampleton MC', 'Accepted at', 'in_transit'],
      ['2026-11-18T06:22:08+00:00', 'Europe/London', undefined, 'Shipment Data Processed', 'in_transit'],
      ['2026-11-18T06:22:06+00:00', 'Europe/London', 'National Parcel Hub', 'Accepted at', 'in_transit'],
      ['2026-11-12T20:45:31+08:00', undefined, undefined, 'Last Mile Tracking Number QP000000005GB', undefined],
    ]);
    expect(read('NZ', [
      ['2026-11-20 15:20:29', 'Sampleton 2104', 'Delivered, Your parcel has been delivered by your local courier driver based at Sampleton Depot.'],
      ['2026-11-20 10:24:45', 'Sampleton 2104', 'With courier for delivery, Your item is with our courier for delivery. It should be with you today'],
      ['2026-11-20 02:27:12', 'Sampleton 2104', 'Processed at depot, Your parcel has been processed'],
      ['2026-11-19 21:50:03', 'Auckland', 'Cleared for import, Your item has been cleared for import into its destination country'],
      ['2026-11-19 11:39:52', '', 'Shipment data submitted, The shipment is undergoing pre-arrival clearance processing'],
      ['2026-11-19 04:45:10', '', 'Tracking number allocated to parcel, The sender has allocated a tracking number to your parcel.'],
    ]).map(([time, zone, , , stage]) => [time, zone, stage])).toEqual([
      ['2026-11-20T15:20:29+13:00', 'Pacific/Auckland', 'delivered'],
      ['2026-11-20T10:24:45+13:00', 'Pacific/Auckland', 'out_for_delivery'],
      ['2026-11-20T02:27:12+13:00', 'Pacific/Auckland', 'in_transit'],
      ['2026-11-19T21:50:03+13:00', 'Pacific/Auckland', 'in_transit'],
      ['2026-11-19T11:39:52+13:00', 'Pacific/Auckland', 'registered'],
      ['2026-11-19T04:45:10+13:00', 'Pacific/Auckland', 'registered'],
    ]);
    // SpeedX's scans are on the clock of their town, unless the platform wrote one down too soon after its digits for that.
    const speedx = (written: string) => {
      const reply = fixture('track');
      const record = reply[0].data[0];
      record.trackDetails = [{ ...record.trackDetails.at(-1), track_kind: '', track_date: '2026-11-18 09:10:11', track_createdate: written,
        track_location: 'Example Town, IL, 00000', track_content: 'Example Town, IL, 00000, Out for delivery' }];
      const [event] = parseYuanpengTrack(reply, NUMBER, READ_AT)!.events!;
      return [event!.time ?? null, event!.local_time ?? null, event!.location, event!.stage];
    };
    expect(speedx('2026-11-19 00:30:00')).toEqual([null, '2026-11-18T09:10:11', 'Example Town, IL, 00000', 'out_for_delivery']);
    expect(speedx('2026-11-18 09:30:00')).toEqual(['2026-11-18T09:10:11+08:00', null, 'Example Town, IL, 00000', 'out_for_delivery']);
  });

  it('reads the rows it copies from Canada Post on their town’s clock and names Canada Post', () => {
    const reply = fixture('track');
    const record = reply[0].data[0];
    const model = record.trackDetails.at(-1);
    record.consigneeCountry = 'CA';
    record.business_seqinvoicecode = '';
    const row = (date: string, place: string, content: string) => ({ ...model, track_kind: '', track_date: date, track_createdate: '2026-11-19 22:51:02', track_location: place, track_content: content });
    record.trackDetails = [
      row('2026-11-19 07:19:47', 'SAMPLETON,ON', 'SAMPLETON,Item departed'),
      row('2026-11-18 14:22:00', 'SAMPLETON,ON', 'SAMPLETON,Item was released by Customs and is now with Canada Post for processing'),
      row('2026-11-16 09:42:50', '', 'International flight has departed'),
      row('2026-11-15 20:00:35', 'SAMPLETON,ON', 'SAMPLETON,Shipment picked up by Canada Post'),
      row('2026-11-15 09:49:32', '', 'Electronic information submitted by shipper'),
      row('2026-11-13 20:42:50', '', 'Last Mile Tracking Number 1234567890123452'),
    ];
    const result = parseYuanpengTrack(reply, NUMBER, READ_AT)!;
    expect(result.events!.map(({ time, time_zone, location, description, stage }) => [time, time_zone, location, description, stage])).toEqual([
      ['2026-11-19T07:19:47-05:00', 'America/Toronto', 'SAMPLETON, ON', 'Item departed', 'in_transit'],
      ['2026-11-18T14:22:00-05:00', 'America/Toronto', 'SAMPLETON, ON', 'Item was released by Customs and is now with Canada Post for processing', 'in_transit'],
      ['2026-11-16T09:42:50+08:00', undefined, undefined, 'International flight has departed', 'in_transit'],
      ['2026-11-15T20:00:35Z', undefined, 'SAMPLETON, ON', 'Shipment picked up by Canada Post', 'in_transit'],
      ['2026-11-15T09:49:32-05:00', 'America/Toronto', undefined, 'Electronic information submitted by shipper', 'registered'],
      ['2026-11-13T20:42:50+08:00', undefined, undefined, 'Last Mile Tracking Number 1234567890123452', undefined],
    ]);
    expect(result).toMatchObject({ delivery_carrier: 'canada-post', delivery_tracking_number: '1234567890123452' });
  });

  it('finds the parcel by the shipper’s reference and names its own number', () => {
    expect(parseYuanpengTrack(fixture('track'), REFERENCE, READ_AT)?.canonical_tracking_number).toBe(NUMBER);
  });

  it('reads the page’s unknown-number answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${YUANPENG_ORIGIN}/trackIndex.htm`);
    expect(() => parseYuanpengPage(page('page-unknown'), UNKNOWN, READ_AT)).toThrow('could not locate');
  });

  it('maps every wording it lists, and the app reads the map', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    expect(statusMapAnswer({ carrier: 'yuanpeng', providerCode: 'ARRIVAL', description: 'Arriving at the receiving point' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    // USPS's own wordings are left to the shared rules.
    expect(statusMapAnswer({ carrier: 'yuanpeng', providerCode: null, description: 'Arrived at USPS Facility' })).toEqual({ kind: 'unknown' });
    expect(carrier.portal.url).toBe('http://www.yuanpeng56.com:8082/trackIndex.htm?documentCode={trackingNumber}');
    expect(carrier.portal).not.toHaveProperty('canaryUrl');
    expect(carrier.links).toEqual([{ domains: ['www.yuanpeng56.com'], pathPattern: '^/trackIndex\\.htm$', params: ['documentCode'] }]);
  });
});

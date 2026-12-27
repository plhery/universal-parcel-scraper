import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, BenbenTracker } from './adapter.js';
import { BENBEN_ORIGIN, parseBenbenPage, parseBenbenTrack } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import carrier from './carrier.json' with { type: 'json' };

const NUMBER = 'BEN25250914BEN';
const REFERENCE = '892631274260291';
const UNKNOWN = 'BEN00000000BEN';
// The lookup's moment, after the record's newest row.
const READ_AT = Date.parse('2026-11-20T16:00:00Z');
type Reply = ReturnType<typeof JSON.parse>;
const fixture = (name: string): Reply => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Benben tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('track')));
    await expect(new BenbenTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER.toLowerCase())).resolves.toMatchObject({ current_stage: 'in_transit' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${BENBEN_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
    expect(BENBEN_ORIGIN).toBe('http://119.29.253.160:8082');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'benben', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads the line’s rows on the platform’s clock, without the shipper’s details', () => {
    const result = parseBenbenTrack(fixture('track'), NUMBER, READ_AT)!;
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', last_status_text: 'Item in transit', last_update: '2026-11-18T16:10:21+08:00', service_name: '犇犇美国经济专线 - 普货', destination_country: 'US',
    });
    expect(result.events!.map(({ time, description, location, provider_code, stage, stage_source }) =>
      [time, description, location, provider_code, stage, stage_source])).toEqual([
      ['2026-11-18T16:10:21+08:00', 'Item in transit', 'US', undefined, 'in_transit', 'carrier_map'],
      ['2026-11-16T11:07:46+08:00', 'Custom clearance completed', 'US', undefined, 'in_transit', 'carrier_map'],
      ['2026-11-15T15:27:38+08:00', 'The package is being submitted for customs clearance', 'US', undefined, 'customs', 'carrier_map'],
      ['2026-11-13T19:20:46+08:00', 'Export customs declaration completed', undefined, undefined, 'in_transit', 'carrier_map'],
      ['2026-11-13T14:46:52+08:00', 'Arrived at export airport', undefined, undefined, 'in_transit', 'carrier_map'],
      ['2026-11-12T13:26:18+08:00', 'Cargo leaving the operation center', 'Warehouse', 'SHIPMENT', 'in_transit', 'carrier_map'],
      ['2026-11-12T02:41:15+08:00', 'Arrive at the delivery point', 'Warehouse', 'ARRIVAL', 'accepted', 'carrier_map'],
      ['2026-11-09T21:44:16+08:00', 'Parcel Data Received,Label Created', undefined, undefined, 'registered', 'carrier_map'],
    ]);
    // Rows the tracker wrote ahead of their clocks are named, not kept as scans.
    expect(result.written_ahead).toHaveLength(2);
    expect(result.delivery_carrier ?? result.delivery_tracking_number ?? result.canonical_tracking_number).toBeUndefined();
    const text = JSON.stringify(result);
    for (const value of ['SAMPLE', REFERENCE]) expect(text, value).not.toContain(value);
  });

  it('keeps SwiftX’s scans on its site’s clock, and reads its label on -07:00, seconds after the receipt', () => {
    const reply = fixture('track');
    const record = reply[0].data[0];
    const scan = (track_date: string, track_content: string, track_location: string, track_createdate: string) =>
      ({ ...record.trackDetails[0], track_date, track_content, track_location, track_createdate });
    record.trackDetails = [scan('2026-11-19 08:31:53', 'Out for Delivery', 'US, SAMPLETOWN, DFW_DC WAREHOUSE', '2026-11-20 01:20:00'),
      ...record.trackDetails, scan('2026-11-11 11:41:18', 'Shipping Label Created', '', '2026-11-12 13:26:20')];
    const { events } = parseBenbenTrack(reply, NUMBER, READ_AT)!;
    expect(events!.map(({ time, local_time, description }) => [time ?? local_time, description]).filter(([, text]) => /^(?:Out|Shipping|Arrive at the)/.test(text!))).toEqual([
      ['2026-11-19T08:31:53', 'Out for Delivery'], ['2026-11-11T11:41:18-07:00', 'Shipping Label Created'], ['2026-11-12T02:41:15+08:00', 'Arrive at the delivery point'],
    ]);
  });

  it('hands a US line parcel to SwiftX under the last-mile number a row names, and suggests BENBEN for SUY numbers', () => {
    // A synthetic SUY record: the sample's rows and a row naming an invented SwiftX number.
    const suy = 'SUY10000000001', swiftx = 'SWX999999999999999990';
    const reply = fixture('track');
    const record = reply[0].data[0];
    record.trackingNumber = suy;
    record.trackDetails = [{ ...record.trackDetails[0], track_content: `Last Mile Tracking Number: ${swiftx}`, track_location: '' }, ...record.trackDetails];
    expect(parseBenbenTrack(reply, suy, READ_AT)).toMatchObject({ delivery_carrier: 'swiftx', delivery_tracking_number: swiftx });
    expect(parseBenbenTrack(fixture('track'), NUMBER, READ_AT)?.delivery_tracking_number).toBeUndefined();
    expect(detectCarrierMatch(suy)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['benben'] });
    expect(recognitionAskedCarriers(suy)).toEqual(['benben']);
    for (const other of ['SUY1000000000', 'SUY100000000001', 'SUX10000000001']) expect(detectCarrierMatch(other).candidates, other).not.toContain('benben');
  });

  it('hands a parcel to GOFO under its number, with GOFO’s scans on their town’s clock and its label on Pacific time', () => {
    const suy = 'SUY10000000001', gofo = 'GFUS01000000000000';
    const reply = fixture('track');
    const record = reply[0].data[0];
    record.trackingNumber = suy;
    const scan = (track_date: string, track_content: string, track_location: string, track_createdate: string) =>
      ({ ...record.trackDetails[0], track_date, track_content, track_location, track_createdate });
    record.trackDetails = [scan('2026-11-19 08:31:53', 'Arrived at GOFO Regional Hub', 'Exampleton,IL', '2026-11-20 01:20:00'), ...record.trackDetails,
      scan('2026-11-12 15:20:00', `Last Mile Tracking Number: ${gofo}`, '', '2026-11-12 15:20:00'),
      scan('2026-11-11 11:41:18', 'Shipping Label Created', '', '2026-11-12 13:26:20')];
    const result = parseBenbenTrack(reply, suy, READ_AT)!;
    expect(result).toMatchObject({ delivery_carrier: 'gofo', delivery_tracking_number: gofo });
    const clock = (words: string) => result.events!.filter((event) => event.description === words).map(({ time, local_time }) => time ?? local_time);
    expect(clock('Arrived at GOFO Regional Hub')).toEqual(['2026-11-19T08:31:53']);
    expect(clock('Shipping Label Created')).toEqual(['2026-11-11T11:41:18-08:00']);
  });

  it('reads USPS’s scans once each, on the facility’s clock, wherever they place them', () => {
    const reply = fixture('track');
    const record = reply[0].data[0];
    const scan = (track_date: string, track_content: string, track_location: string, track_createdate: string) =>
      ({ ...record.trackDetails[0], track_date, track_content, track_location, track_createdate });
    const moving = 'Your package is moving within the USPS network and is on track to be delivered to its final destination.';
    const facility = (step: string, when: string) => `On the Way, ${step} USPS Facility -> Your item ${step.toLowerCase()} our USPS facility in EXAMPLETON NJ DISTRIBUTION CENTER on ${when}.`;
    record.trackDetails = [
      scan('2026-11-19 09:41:00', 'Out for Delivery, Expected Delivery by 5:45pm -> Your item is out for delivery on November 19, 2026 at 9:41 am in SAMPLETOWN, NJ 00000.', 'SAMPLETOWN, NJ 00000', '2026-11-19 23:14:08'),
      scan('2026-11-19 09:41:00', 'Out for Delivery', 'SAMPLETOWN, NJ 00000', '2026-11-20 07:28:07'),
      scan('2026-11-18 17:05:00', facility('Arrived at', 'November 18, 2026 at 5:05 pm'), 'EXAMPLETON NJ DISTRIBUTION CENTER', '2026-11-19 07:14:07'),
      scan('2026-11-18 17:05:00', 'Arrived at USPS Facility', 'EXAMPLETON NJ DISTRIBUTION CENTER', '2026-11-19 19:14:10'),
      scan('2026-11-17 13:28:00', `On the Way In Transit to Next Facility -> ${moving} As of November 17, 2026 at 1:28 pm, it is currently in transit to the next facility.`, 'US', '2026-11-18 19:14:07'),
      scan('2026-11-17 13:28:00', 'In Transit to Next Facility', 'US', '2026-11-19 07:14:07'),
      scan('2026-11-16 20:10:00', `On the Way In Transit, Arriving On Time -> ${moving} As of November 16, 2026 at 8:10 pm, it is currently in transit to the next facility.`, 'US', '2026-11-18 03:14:17'),
      scan('2026-11-16 20:10:00', 'In Transit to Next Facility', 'US', '2026-11-18 19:14:07'),
      scan('2026-11-16 01:15:00', facility('Departed', 'November 16, 2026 at 1:15 am'), 'EXAMPLETON NJ DISTRIBUTION CENTER', '2026-11-16 19:28:13'),
      record.trackDetails.at(-1),
    ];
    expect(parseBenbenTrack(reply, NUMBER, READ_AT)!.events!.map(({ time, local_time, description, location, stage }) => [time ?? local_time, description, location, stage])).toEqual([
      ['2026-11-19T09:41:00', 'Out for Delivery', 'SAMPLETOWN, NJ, 00000', 'out_for_delivery'],
      ['2026-11-18T17:05:00', 'Arrived at USPS Facility', 'EXAMPLETON NJ DISTRIBUTION CENTER', 'in_transit'],
      ['2026-11-17T13:28:00', 'In Transit to Next Facility', 'US', 'in_transit'],
      ['2026-11-16T20:10:00', 'In Transit to Next Facility', 'US', 'in_transit'],
      // A scan copied once keeps USPS's category.
      ['2026-11-16T01:15:00', 'On the Way, Departed USPS Facility', 'EXAMPLETON NJ DISTRIBUTION CENTER', 'in_transit'],
      ['2026-11-09T21:44:16+08:00', 'Parcel Data Received,Label Created', undefined, 'registered'],
    ]);
  });

  it('finds the parcel by the shipper’s reference and names its own number', () => {
    expect(parseBenbenTrack(fixture('track'), REFERENCE, READ_AT)?.canonical_tracking_number).toBe(NUMBER);
  });

  it('reads the page’s unknown-number answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${BENBEN_ORIGIN}/trackIndex.htm`);
    expect(() => parseBenbenPage(page('page-unknown'), UNKNOWN, READ_AT)).toThrow('could not locate');
  });

  it('maps every wording it lists, and the app reads the map', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)) ?? null, entry.wording).toBe(entry.stage);
    expect(statusMapAnswer({ carrier: 'benben', description: 'Last Mile Tracking Number: SWX999999999999999990' })).toMatchObject({ kind: 'intentional_gap' });
    expect(statusMapAnswer({ carrier: 'benben', description: 'Arrived at airport of Destination' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'benben', providerCode: 'ARRIVAL', description: 'Arrive at the delivery point' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    // SwiftX's rows the line copies, from its destination hub to the delivery.
    for (const [description, stage] of [['Arrived at Destination Hub', 'in_transit'], ['Departed Destination Hub', 'in_transit'],
      ['Arrived At Warehouse', 'in_transit'], ['Out for Delivery', 'out_for_delivery'], ['Delivered', 'delivered']] as const) {
      expect(statusMapAnswer({ carrier: 'benben', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
    // Its failed delivery, whatever the driver noted.
    expect(statusMapAnswer({ carrier: 'benben', providerCode: null,
      description: 'Delivery failed Note: Gate was locked. For assistance, please contact SwiftX at +1 555-010-0000.' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(carrier.portal.url).toBe('http://119.29.253.160:8082/trackIndex.htm?documentCode={trackingNumber}');
    expect(carrier.portal).not.toHaveProperty('canaryUrl');
    expect(carrier.links).toEqual([{ domains: ['119.29.253.160'], pathPattern: '^/trackIndex\\.htm$', params: ['documentCode'] }]);
  });
});

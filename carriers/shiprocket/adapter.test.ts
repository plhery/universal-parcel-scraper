import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter, SHIPROCKET_API, ShiprocketTracker, shiprocketTrackingUrl } from './adapter.js';
import { normalizeShiprocketNumber, parseShiprocket, parseShiprocketEstimate } from './parser.js';
import { shiprocketStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = '8320000000001';
const UNKNOWN = '8329999999999';
const READ_AT = Date.parse('2026-01-05T00:00:00Z');
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const transit = fixture('in-transit.html');
const abroad = fixture('delivered-abroad.html');
const archived = fixture('archived.html');
const absent = fixture('not-found.html');
const estimate = fixture('estimate.json');
const embedded = fixture('embedded.html');
const edit = (body: string, change: ($: ReturnType<typeof load>) => void) => { const $ = load(body); change($); return $.html(); };
interface Embedded {
  awb?: unknown;
  order: Record<string, unknown>;
  tracking_data: { shipment_track: Record<string, unknown>[]; shipment_track_activities: Record<string, unknown>[] };
}
/** The embedded page with its data changed. */
const reshape = (change: (data: Embedded) => void) => embedded.replace(/(var apidata = )(\{.*\});/, (_line, head: string, body: string) => {
  const data = JSON.parse(body) as Embedded;
  change(data);
  return `${head}${JSON.stringify(data)};`;
});
const page = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8', ...headers } });
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
/** The tracker's page for the in-transit fixture, and its estimate. */
const site = (body = transit, answer: () => Response | Promise<Response> = () => json(estimate)) => vi.fn<typeof fetch>(async (input) =>
  String(input).startsWith(SHIPROCKET_API) ? answer() : page(body));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Shiprocket numbers', () => {
  it('takes any AWB of letters and digits, and reads one out of a link to its tracker', () => {
    expect(normalizeShiprocketNumber(' 8320-0000 0000 1 ')).toBe(NUMBER);
    expect(normalizeShiprocketNumber('srx00000001')).toBe('SRX00000001');
    for (const link of [`https://shiprocket.co/tracking/${NUMBER}`, `https://example-store.shiprocket.co/tracking/${NUMBER}/`]) {
      expect(parseTrackingInput(link)).toMatchObject({ trackingNumber: NUMBER, carrier: 'shiprocket', source: 'link' });
    }
    expect(shiprocketTrackingUrl(NUMBER)).toBe(`https://shiprocket.co/tracking/${NUMBER}`);
  });

  it('names the carrier for the names providers report', () => {
    for (const name of ['Shiprocket', 'ShipRocket', 'ShiprocketX', 'Shiprocket X']) expect(carrierIdFromName(name), name).toBe('shiprocket');
  });

  it('puts ShiprocketX’s 832 AWBs first among the 13-digit carriers, and asks its tracker', () => {
    for (const number of [NUMBER, UNKNOWN, '8325550000000']) {
      expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'unknown', confidence: 'low', preferred: ['shiprocket'] });
      expect(detectCarrierMatch(number).candidates).toEqual(expect.arrayContaining(['shiprocket', 'correos-chile']));
      expect(recognitionCandidates(number)[0]).toMatchObject({ carrier: 'shiprocket', preferred: true });
    }
  });

  it('claims none of the neighbouring Indian shapes', () => {
    for (const number of [
      // Delhivery's 13- and 14-digit waybills, Xpressbees' AWBs, Blue Dart's 11 digits.
      '8600000000001', '8609900000001', '86099000000001', '1319000000001', '14110000000001', '90000000001',
      // Other prefixes and lengths around 832.
      '8310000000001', '8330000000001', '7320000000001', '832000000001', '83200000000001', 'SRX0000000001',
    ]) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('shiprocket');
    }
  });
});

describe('Shiprocket tracking page', () => {
  it('reads the history on India’s clock, the order’s day setting the year', () => {
    const { result, orderId } = parseShiprocket(transit, NUMBER, READ_AT);
    expect(orderId).toBe('1000000001');
    expect(normalizeCarrierResult(result)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Order Departed from Facility', last_update: '2026-01-02T10:16:00+05:30', expected_delivery: null,
      service_name: 'SRX Economy' });
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.description, event.location ?? null, event.stage])).toEqual([
      ['2026-01-02T10:16:00+05:30', 'Order Departed from Facility', null, 'in_transit'],
      ['2026-01-01T12:22:00+05:30', 'Order Arrived at Facility', 'Exampur_Central_D (Delhi)', 'in_transit'],
      ['2026-01-01T12:10:00+05:30', 'Order Arrived at Facility', 'DELHI', 'in_transit'],
      ['2026-01-01T08:46:00+05:30', 'Dispatched - Delivering At Shiprocket Warehouse', 'Exampur_Central_D (Delhi)', 'in_transit'],
      ['2026-01-01T08:16:00+05:30', 'Pending - Shipment Received at Facility', 'Exampur_Central_D (Delhi)', 'in_transit'],
      ['2026-01-01T05:59:00+05:30', 'In Transit - Bag Received at Facility', 'Exampur_Central_D (Delhi)', 'in_transit'],
      ['2026-01-01T05:49:00+05:30', 'In Transit - Trip Arrived', 'Exampur_Central_D (Delhi)', 'in_transit'],
      ['2026-01-01T03:53:00+05:30', 'In Transit - Bag Added To Trip', 'Exampur_Industrial_I (Delhi)', 'in_transit'],
      ['2026-01-01T00:43:00+05:30', 'In Transit - Bag Received at Facility', 'Exampur_Industrial_I (Delhi)', 'in_transit'],
      ['2026-01-01T00:19:00+05:30', 'In Transit - Trip Arrived', 'Exampur_Industrial_I (Delhi)', 'in_transit'],
      ['2025-12-31T18:32:00+05:30', 'In Transit - Bag Added To Trip', 'Sampleganj_Hub_H (Haryana)', 'in_transit'],
      ['2025-12-31T11:46:00+05:30', 'In Transit - Shipment Received at Facility', 'Sampleganj_Hub_H (Haryana)', 'in_transit'],
      ['2025-12-31T07:35:00+05:30', 'In Transit - Bag Received at Facility', 'Sampleganj_Hub_H (Haryana)', 'in_transit'],
      ['2025-12-31T07:17:00+05:30', 'In Transit - Trip Arrived', 'Sampleganj_Hub_H (Haryana)', 'in_transit'],
      ['2025-12-30T21:51:00+05:30', 'In Transit - Bag Added To Trip', 'Demonagar_Depot_I (Uttar Pradesh)', 'in_transit'],
      ['2025-12-30T18:35:00+05:30', 'In Transit - Added to Bag', 'Demonagar_Depot_I (Uttar Pradesh)', 'in_transit'],
      ['2025-12-30T18:03:00+05:30', 'In Transit - Shipment Recieved at Origin Center', 'Demonagar_Depot_I (Uttar Pradesh)', 'in_transit'],
      ['2025-12-30T14:26:00+05:30', 'In Transit - Shipment picked up', 'Demonagar_Depot_I (Uttar Pradesh)', 'accepted'],
      // The pickup is planned, not done: the shared rules would read a trip out.
      ['2025-12-30T09:34:00+05:30', 'Manifested - Out for Pickup', 'Demonagar_Depot_I (Uttar Pradesh)', 'registered'],
      // The order's row is written at midnight of the order's day.
      ['2025-12-28', 'Order Received', null, 'registered'],
    ]);
    // The merchant, the order's reference, the buyer's place and the page's tokens are never read.
    expect(JSON.stringify(result)).not.toMatch(/Example Store|\*{3}|Exampleland|00000,|1000001|0{64}/);
  });

  it('reads the older page template some merchants keep, with its ordinal order day', () => {
    const older = edit(transit, ($) => {
      $('.delievery_list_wrap li > span > b').each((_index, node) => { $(node).replaceWith($(node).text()); });
      $('.date_info_wrap').attr('class', 'date_for_activities');
      $('.information_block .pull-left b').each((_index, node) => { $(node).replaceWith($(node).text()); });
      $('.information_block .right_info').filter((_index, node) => $(node).text() === '28 Dec 2025').text('28th Dec 2025');
      $('.courier_info .pull-left').last().replaceWith('<div class="pull-left courier-name"><span>SRX Economy</span></div>');
    });
    expect(older).not.toMatch(/date_info_wrap|<b>(?:SRX Economy|Activity :|Order Placed On)|>28 Dec 2025/);
    // Read long after, the order's day still sets the year.
    const late = Date.parse('2027-06-01T00:00:00Z');
    expect(parseShiprocket(older, NUMBER, late).result).toEqual(parseShiprocket(transit, NUMBER, READ_AT).result);
  });

  it('keeps India’s clock for every row of a courier within India', () => {
    const domestic = edit(abroad, ($) => { $('.courier_info .pull-left span b').text('Xpressbees Surface 2kg'); });
    const { result } = parseShiprocket(domestic, '8320000000002', Date.parse('2026-10-01T00:00:00Z'));
    expect(result).toMatchObject({ last_update: '2026-09-16T11:06:00+05:30', delivered_at: '2026-09-16T11:06:00+05:30', service_name: 'Xpressbees Surface 2kg' });
    expect(result.events!.filter((event) => !event.time).map((event) => event.local_time)).toEqual(['2026-09-11']);
  });

  it('dates rows without the order’s day by the read, and holds back rows written ahead of it', () => {
    const undated = edit(transit, ($) => { $('.information_block .clearfix').eq(1).remove(); });
    const { result } = parseShiprocket(undated, NUMBER, READ_AT);
    expect(result.events!.at(-1)).toMatchObject({ local_time: '2025-12-28' });
    expect(result.events![0]).toMatchObject({ time: '2026-01-02T10:16:00+05:30' });
    // Read on the first of January in India, the second's rows are not scans yet.
    const early = parseShiprocket(transit, NUMBER, Date.parse('2026-01-01T07:00:00Z')).result;
    expect(early).toMatchObject({ last_update: '2026-01-01T12:22:00+05:30' });
    expect(early.events).toHaveLength(19);
  });

  it('counts the page only for the AWB asked', () => {
    expect(() => parseShiprocket(transit, UNKNOWN, READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseShiprocket(edit(transit, ($) => { $('.tracking_id').text(UNKNOWN); }), NUMBER, READ_AT))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseShiprocket(edit(transit, ($) => { $('input#awb').attr('value', UNKNOWN); }), NUMBER, READ_AT))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('rejects a changed page', () => {
    for (const change of [
      ($: ReturnType<typeof load>) => { $('.delievery_list_wrap').remove(); },
      ($: ReturnType<typeof load>) => { $('.delievery_list_wrap li .time').first().text('10:16'); },
      ($: ReturnType<typeof load>) => { $('.delievery_list_wrap li .time').first().text('13:16 PM'); },
      ($: ReturnType<typeof load>) => { $('.delievery_list_wrap li .date').first().text('2 January'); },
      ($: ReturnType<typeof load>) => { $('.delievery_list_wrap li .date').first().text('30 Feb'); },
      ($: ReturnType<typeof load>) => { $('.delievery_list_wrap li activity').first().text(''); },
      ($: ReturnType<typeof load>) => { $('input#awb').remove(); },
    ]) {
      expect(() => parseShiprocket(edit(transit, change), NUMBER, READ_AT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseShiprocket(edit(transit, ($) => { $('.delievery_list_wrap li').remove(); }), NUMBER, READ_AT))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
  });

  it('keeps India’s clock for rows in India and Shiprocket’s own, and wall clocks abroad', () => {
    const { result } = parseShiprocket(abroad, '8320000000002', Date.parse('2026-10-01T00:00:00Z'));
    expect(normalizeCarrierResult(result)).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update: null, last_update_local: '2026-09-16T11:06:00', service_name: 'SRX Premium', receiver_address: 'Sampleville' });
    // A delivery abroad has no instant to give.
    expect(result.delivered_at).toBeUndefined();
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.description, event.location ?? null, event.stage ?? null])).toEqual([
      ['2026-09-16T11:06:00', 'Delivered', 'FL, US', 'delivered'],
      ['2026-09-16T07:09:00', 'Out for Delivery', 'FL, US', 'out_for_delivery'],
      ['2026-09-15T07:15:00', 'Arrived at USPS Regional Facility', 'SAMPLEVILLE FL DISTRIBUTION CENTER', 'in_transit'],
      ['2026-09-11T11:25:00', 'Arrived at origin facility', 'EXAMPLETOWN, NEWYORK, US', 'in_transit'],
      ['2026-09-11', 'CUSTOM CLEARED OVERSEAS', null, 'customs'],
      // Unplaced, and not Shiprocket's: its zone is unknown.
      ['2026-09-10T02:20:00', 'AWB Handed over to Flight', null, 'in_transit'],
      ['2026-09-09T23:58:00+05:30', 'Connection Aligned', 'DELHI', 'in_transit'],
      ['2026-09-09T22:30:00+05:30', 'Order Departed from Facility', null, 'in_transit'],
      ['2026-09-08T16:31:00+05:30', 'Received At DC', 'DELHI', 'in_transit'],
      ['2026-09-08T10:12:00+05:30', 'Dispatched - Delivering At Shiprocket Warehouse', 'Exampur_Central_D (Delhi)', 'in_transit'],
      ['2026-09-04T15:39:00+05:30', 'In Transit - Shipment picked up', 'Demonagar_Depot_I (Uttar Pradesh)', 'accepted'],
      ['2026-09-03T22:49:00', 'Shipping Label Created, USPS Awaiting Item', null, 'registered'],
      // The order's place is the buyer's town: it is the delivery address, not the row's place.
      ['2026-09-03T11:40:00+05:30', 'Order Received', null, 'registered'],
    ]);
    // A wall clock abroad may be ahead of India's: read just after it in India's time, it still counts.
    const early = parseShiprocket(abroad, '8320000000002', Date.parse('2026-09-16T04:00:00Z')).result;
    expect(early.events![0]).toMatchObject({ description: 'Delivered' });
  });

  it('reads the archived view of an older shipment as its last status, without rows', () => {
    const number = '8320000000003';
    const { result, orderId } = parseShiprocket(archived, number, READ_AT);
    expect(orderId).toBeNull();
    expect(normalizeCarrierResult(result)).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'DELIVERED',
      last_update: null, last_update_local: '2026-10-02', service_name: 'SRX Economy Pro', summary_only: true, events: [] });
    expect(JSON.stringify(result)).not.toMatch(/Example Store|\*{3}/);
    const returned = parseShiprocket(edit(archived, ($) => { $('.status-value').attr('class', 'status-value rto').text('RTO DELIVERED'); }), number, READ_AT);
    expect(returned.result).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'RTO DELIVERED' });
    expect(parseShiprocket(edit(archived, ($) => { $('.status-value').text('FULFILLED'); }), number, READ_AT).result)
      .toMatchObject({ current_stage: 'delivered' });
    expect(parseShiprocket(edit(archived, ($) => { $('.status-value').text('Synthetic state'); }), number, READ_AT).result)
      .toMatchObject({ status: 'unknown', last_status_text: 'Synthetic state', summary_only: true });
    // The AWB it holds and the part it shows must be the one asked.
    expect(() => parseShiprocket(archived, '8320000000004', READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseShiprocket(edit(archived, ($) => { $('.tracking-id-value').text('83210000*****'); }), number, READ_AT))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const change of [
      ($: ReturnType<typeof load>) => { $('.tracking-id-value').text('8320*********'); },
      ($: ReturnType<typeof load>) => { $('#verifyContext').remove(); },
      ($: ReturnType<typeof load>) => { $('.status-value').remove(); },
    ]) {
      expect(() => parseShiprocket(edit(archived, change), number, READ_AT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads the shipment the page declares for its script to render, with its estimate', () => {
    const number = '8320000000005';
    const { result, orderId } = parseShiprocket(embedded, number, Date.parse('2026-02-14T00:00:00Z'));
    // The estimate comes with the data: no request for it.
    expect(orderId).toBeNull();
    expect(normalizeCarrierResult(result)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Received by carrier', last_update: null, last_update_local: '2026-02-12T06:40:00', expected_delivery: '2026-02-16',
      service_name: 'SRX Premium', receiver_name: 'Synthetic Consignee', receiver_address: '1 Example Road, BUYERVILLE, 00000, Exampleland',
      sender_name: 'Example Store', weight_kg: 0.5 });
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.description, event.location ?? null, event.stage])).toEqual([
      ['2026-02-12T06:40:00', 'Received by carrier', 'EXAMPLETOWN, NEWYORK, US', 'in_transit'],
      ['2026-02-10T03:15:27', 'AWB Handed over to Flight', null, 'in_transit'],
      ['2026-02-09T21:50:12+05:30', 'Connection Aligned', 'DELHI', 'in_transit'],
      ['2026-02-09T10:46:30+05:30', 'Order Arrived at Facility', 'DELHI', 'in_transit'],
      ['2026-02-06T15:24:05', 'Picked Up', null, 'accepted'],
      ['2026-02-02', 'Order Received', null, 'registered'],
    ]);
    // The order, the origin and the page's tokens are never read.
    expect(JSON.stringify(result)).not.toMatch(/EX-1001|Merchantpur|OTP|1000000005|XXXX|0{32}/);
    // The buyer's country is the destination, when it is one.
    expect(result).not.toHaveProperty('destination_country');
    expect(parseShiprocket(reshape((data) => { Object.assign(data.order, { customer_country: 'United States' }); }), number, Date.parse('2026-02-14T00:00:00Z')).result)
      .toMatchObject({ destination_country: 'US' });
    // The buyer stands in for a consignee the page does not name, and a weight of nothing is none.
    const unnamed = reshape((data) => { Object.assign(data.tracking_data.shipment_track[0]!, { consignee_name: 'NA', destination: '' }); });
    expect(parseShiprocket(unnamed, number, Date.parse('2026-02-14T00:00:00Z')).result)
      .toMatchObject({ receiver_name: 'Synthetic Buyer', receiver_address: '1 Example Road, 00000, Exampleland' });
    // Rows written after the read are not scans yet.
    expect(parseShiprocket(embedded, number, Date.parse('2026-02-09T10:00:00Z')).result)
      .toMatchObject({ last_status_text: 'Order Arrived at Facility', events: { length: 3 } });
  });

  it('keeps India’s clock for every row of a courier within India in the page’s data, and gives a delivery no estimate', () => {
    const delivered = reshape((data) => {
      data.tracking_data.shipment_track[0]!.courier_name = 'Delhivery Surface';
      data.tracking_data.shipment_track_activities.unshift({ date: '2026-02-13 11:06:00', activity: 'Delivered', location: 'Sampleganj_Hub_H (Haryana)' });
    });
    const { result } = parseShiprocket(delivered, '8320000000005', Date.parse('2026-02-14T00:00:00Z'));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-02-13T11:06:00+05:30',
      delivered_at: '2026-02-13T11:06:00+05:30', expected_delivery: null, service_name: 'Delhivery Surface' });
    expect(result.events!.filter((event) => !event.time).map((event) => event.local_time)).toEqual(['2026-02-02']);
  });

  it('reads the rows after the first one of a return as the way back to the merchant', () => {
    const rows = [['14 10:00', 'MU - ORDER RTO DELIVERED MIS'], ['14 09:00', 'MU - ORDER DISPOSED OFF'], ['13 18:00', 'Pending - Incomplete address & contact details'],
      ['13 11:35', 'Dispatched - Dispatched for RTO'], ['13 11:00', 'IN TRANSIT'], ['13 10:00', 'RTO IN TRANSIT'], ['12 18:00', 'CUSTOMER_REJECT'], ['12 11:00', 'OFD']];
    const read = (from: number) => parseShiprocket(reshape((data) => {
      data.tracking_data.shipment_track[0]!.courier_name = 'Ekart Logistics Surface';
      data.tracking_data.shipment_track_activities.unshift(...rows.slice(from).map(([time, activity]) => ({ date: `2026-02-${time}:00`, activity, location: 'Sampleganj_DEL' })));
    }), '8320000000005', Date.parse('2026-02-15T00:00:00Z')).result;
    const result = read(0);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.events!.slice(0, 8).map((event) => [event.stage, event.provider_leg])).toEqual([
      ['returned', 'return'], ['exception', 'return'], ['exception', 'return'], ['exception', 'return'], ['exception', 'return'], ['exception', 'return'],
      ['exception', undefined], ['out_for_delivery', undefined],
    ]);
    expect(read(4)).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'IN TRANSIT' });
  });

  it('reads the rows after Amazon’s “Undeliverable” as the way back, and its return label as no movement', () => {
    const rows = [['14 10:00', 'Delivered'], ['14 08:00', 'OutForDelivery'], ['13 09:00', 'Departed'], ['13 09:00', 'ReturnInitiated'], ['12 18:00', 'Undeliverable'],
      ['12 08:00', 'ArrivedAtCarrierFacility'], ['11 07:00', 'ReturnInitiated'], ['10 09:00', 'PickupDone'], ['09 20:00', 'ReadyForReceive']];
    const read = (from: number, to?: number) => parseShiprocket(reshape((data) => {
      data.tracking_data.shipment_track[0]!.courier_name = 'Amazon Shipping Surface';
      data.tracking_data.shipment_track_activities = rows.slice(from, to).map(([time, activity]) => ({ date: `2026-02-${time}:00`, activity, location: '' }));
    }), '8320000000005', Date.parse('2026-02-15T00:00:00Z')).result;
    const result = read(0);
    // The page still gives the estimate of the delivery that failed.
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', expected_delivery: null });
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.events!.map((event) => [event.description, event.stage, event.provider_leg])).toEqual([
      ['Delivered', 'returned', 'return'], ['OutForDelivery', 'exception', 'return'], ['Departed', 'exception', 'return'], ['ReturnInitiated', undefined, 'return'],
      ['Undeliverable', 'exception', 'return'], ['ArrivedAtCarrierFacility', 'in_transit', undefined], ['ReturnInitiated', undefined, undefined],
      ['PickupDone', 'accepted', undefined], ['ReadyForReceive', 'registered', undefined],
    ]);
    expect(read(4)).toMatchObject({ current_stage: 'exception', expected_delivery: null });
    // A return label alone leaves the parcel on its way to the buyer.
    expect(read(6)).toMatchObject({ current_stage: 'accepted', expected_delivery: '2026-02-16' });
    expect(statusMapAnswer({ carrier: 'shiprocket', providerCode: '', description: 'ReturnInitiated' })).toMatchObject({ kind: 'intentional_gap' });
  });

  it('gives UniUni as the delivery carrier once a row names it', () => {
    const abroadRow = reshape((data) => {
      data.tracking_data.shipment_track_activities.unshift({ date: '2026-02-13 08:00:00', activity: 'parcel received at uniuni sorting hub.', location: '' });
    });
    const read = (body: string) => normalizeCarrierResult(parseShiprocket(body, '8320000000005', Date.parse('2026-02-14T00:00:00Z')).result);
    expect(read(abroadRow)).toMatchObject({ delivery_carrier: 'uniuni', current_stage: 'in_transit' });
    expect(read(embedded)).not.toHaveProperty('delivery_carrier');
  });

  it('counts the page’s data only for its one shipment, the AWB asked', () => {
    const number = '8320000000005';
    const other = '8320000000006';
    expect(() => parseShiprocket(embedded, other, READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringMatching(/another shipment/) }));
    for (const change of [
      (data: Embedded) => { data.tracking_data.shipment_track[0]!.awb_code = other; },
      (data: Embedded) => { data.tracking_data.shipment_track.push({ ...data.tracking_data.shipment_track[0]!, awb_code: other }); },
      (data: Embedded) => { data.tracking_data.shipment_track.push({ ...data.tracking_data.shipment_track[0]! }); },
      (data: Embedded) => { data.tracking_data.shipment_track = []; },
      (data: Embedded) => { data.awb = other; },
    ]) {
      expect(() => parseShiprocket(reshape(change), number, READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('rejects malformed or changed data in the page', () => {
    const number = '8320000000005';
    for (const body of [
      embedded.replace('var apidata = {', 'var apidata = {"show_pii":,'),
      embedded.replace(/var apidata = \{.*\};/, 'var apidata = {"tracking_data": {"shipment_track": ['),
      embedded.replace('var isWhatsAppIntent = false', 'var apidata = {};'),
      reshape((data) => { Object.assign(data, { tracking_data: undefined }); }),
      reshape((data) => { Object.assign(data.tracking_data, { shipment_track_activities: 'none' }); }),
      reshape((data) => { data.tracking_data.shipment_track_activities[0]!.date = '2026-02-30 06:40:00'; }),
      reshape((data) => { data.tracking_data.shipment_track_activities[0]!.date = '2026-02-12 24:40:00'; }),
      reshape((data) => { data.tracking_data.shipment_track_activities[0]!.date = '12 Feb 2026'; }),
      reshape((data) => { data.tracking_data.shipment_track_activities[0]!.activity = ''; }),
    ]) {
      expect(() => parseShiprocket(body, number, READ_AT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseShiprocket(reshape((data) => { data.tracking_data.shipment_track_activities = []; }), number, READ_AT))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
  });

  it('reads the estimate’s day', () => {
    expect(parseShiprocketEstimate(JSON.parse(estimate))).toBe('2026-01-09');
    for (const payload of [{}, { current_etd_1: null }, { current_etd_1: { date: '' } }, { current_etd_1: { date: '2026-02-30 00:00:00' } }, []]) {
      expect(parseShiprocketEstimate(payload)).toBeNull();
    }
  });
});

describe('Shiprocket HTTP adapter', () => {
  it('reads the tracking page once, then its estimate, through the supplied transport', async () => {
    const fetcher = site();
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new ShiprocketTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 8320-0000-0000-1 ', { budgetMs: 10_000 }))
      .resolves.toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-01-09' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [[url, init], [estimateUrl, estimateInit]] = fetcher.mock.calls as [[string, RequestInit], [string, RequestInit]];
    expect(url).toBe(`https://shiprocket.co/tracking/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: { Accept: 'text/html', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(estimateUrl).toBe(`${SHIPROCKET_API}/pocx/tracking-order-edd/1000000001`);
    expect(estimateInit).toMatchObject({ signal: expect.any(AbortSignal), headers: { Origin: 'https://shiprocket.co', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'shiprocket', step: 'direct', outcome: 'ok' }));
  });

  it('keeps the history when the estimate fails or says nothing', async () => {
    for (const answer of [
      () => json('', 500), () => json('{}'), () => json('<html></html>'), () => Promise.reject(new TypeError('fetch failed')),
    ]) {
      const fetcher = site(transit, answer);
      await expect(carrier(fetcher).track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'in_transit', expected_delivery: null });
      expect(fetcher).toHaveBeenCalledTimes(2);
    }
  });

  it('reads a page that declares its shipment in one request, and an unknown AWB still as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(page(embedded));
    await expect(carrier(fetcher).track({ number: '8320000000005' }))
      .resolves.toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-02-16', service_name: 'SRX Premium' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(page(embedded))).recognize!('8320000000005')).resolves.toMatchObject({ known: true });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(page(absent, 400))).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('asks for no estimate for a parcel on its way back to the merchant', async () => {
    const fetcher = site(edit(transit, ($) => { $('.delievery_list_wrap li activity').first().text('RTO IN TRANSIT'); }));
    await expect(carrier(fetcher).track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'exception', expected_delivery: null });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('asks for no estimate without the order’s id', async () => {
    const fetcher = site(edit(transit, ($) => { $('input#order_id').attr('value', ''); }));
    await expect(carrier(fetcher).track({ number: NUMBER })).resolves.toMatchObject({ expected_delivery: null });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('reads the not-found page as not found only with its HTTP 400', async () => {
    const lookup = (response: Response) => carrier(vi.fn<typeof fetch>().mockResolvedValue(response)).track({ number: UNKNOWN });
    await expect(lookup(page(absent, 400))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(page(absent))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(page('<html><title>400 Bad Request</title></html>', 400))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(page('<html><head><title>ERROR: The request could not be satisfied</title></head></html>', 400)))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(page('<html><head><title>Just a moment...</title></head></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(page('<html><title>Shiprocket</title></html>'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(page('', 302, { Location: 'https://shiprocket.co/' }))).rejects.toMatchObject({ kind: 'transport' });
    // The route answers every AWB: without it, the tracker moved.
    await expect(lookup(page('', 404))).rejects.toMatchObject({ kind: 'transport' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => page('', status));
      await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

  it('rejects inputs that are no AWB and pre-aborted lookups without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['1234567', 'ABCDEFGHIJ', '1'.repeat(31), '8320000000001/../1']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: NUMBER }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('sends a read that failed to reach the site once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockImplementation(async (input) => (String(input).startsWith(SHIPROCKET_API) ? json(estimate) : page(transit)));
    await expect(carrier(fetcher).track({ number: NUMBER }, { budgetMs: 10_000 })).resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher.mock.calls.filter(([url]) => !String(url).startsWith(SHIPROCKET_API))).toHaveLength(2);
  });

  it('ends a hanging read inside the caller’s budget', async () => {
    const fetcher = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await expect(carrier(fetcher).track({ number: NUMBER }, { budgetMs: 20.5 })).rejects.toThrow();
    // A busy runner can spend the budget before the request starts; a request that did start was aborted.
    expect(fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
  });

  it('recognizes an AWB from the page alone, and an unknown one from its HTTP 400', async () => {
    const fetcher = site();
    await expect(carrier(fetcher).recognize!(NUMBER)).resolves.toMatchObject({ known: true, lastActivityAt: '2026-01-02T04:46:00.000Z' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(page(archived))).recognize!('8320000000003')).resolves.toMatchObject({ known: true });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(page(absent, 400))).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(page('', 429))).recognize!(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('routes an AWB filed under Shiprocket to the adapter', async () => {
    const fetcher = site();
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: NUMBER, carrier: 'shiprocket' }, { budgetMs: 5000 });
    expect(answer).toMatchObject({ carrier: 'shiprocket', source: 'shiprocket', result: { current_stage: 'in_transit' } });
  });
});

describe('Shiprocket status vocabulary', () => {
  it('records every row the map knows with the stage it gives', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording))).toBe(entry.stage);
      expect(statusMapAnswer({ carrier: 'shiprocket', providerCode: '', description: entry.wording })).toEqual({ kind: 'mapped', stage: entry.stage });
    }
    expect(statusMapAnswer({ carrier: 'shiprocket', providerCode: '', description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
    // A courier's rows that name its delivery executives and hubs.
    for (const [wording, stage] of [['OFD with DE Asha Example (0000000000)', 'out_for_delivery'], ['Assigned to DE Asha Example (0000000000)', 'in_transit'],
      ['RCH_RDC_RNH by user : Asha Example', 'in_transit'], ['Rescheduled for tomorrow due to Operational Constraint', 'failed_attempt']]) {
      expect(statusMap.stage(null, normalizeStatusWording(wording!)), wording).toBe(stage);
    }
    // RTO, return to origin, is the way back to the merchant.
    expect(statusMap.stage(null, normalizeStatusWording('RTO Shipment Inscan'))).toBe('exception');
    expect(statusMap.stage(null, normalizeStatusWording('Order RTO delivered'))).toBe('returned');
  });

  it("reads the shipment statuses of Shiprocket's own list", () => {
    // Neither a cancelled order nor a part of one is a delivery, and the merchant acknowledges a return it has.
    for (const [wording, stage] of [['Canceled before Dispatched', 'exception'], ['Partial Delivered', 'in_transit'], ['Pickup Error', 'registered'],
      ['RTO_NDR', 'exception'], ['RTO Acknowledged', 'returned']]) {
      expect(shiprocketStage(wording!), wording).toEqual({ stage, source: 'carrier_map' });
    }
  });
});

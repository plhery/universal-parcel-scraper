import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { finishAdapterAnswer } from '../../core/adapter/run.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { settleRecognition } from '../../core/recognition/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { scanTemplate } from '../../core/status/templates.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { cttExpressRelayZone } from '../ctt-express/clock.js';
import { adapter, JS_EXPRESS_PAGE, JS_EXPRESS_TRACKER, JsExpressTracker } from './adapter.js';
import { jsExpressReceiver, jsExpressReply, jsExpressRowZones, jsExpressScan, normalizeJsExpressNumber, normalizeJsExpressRecognizable, parseJsExpress } from './parser.js';
import { jsExpressMappedStage, jsExpressShownEnglish, jsExpressStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = 'JSEZZ0000000001YQ';
const IN_TRANSIT = 'JSEZZ0000000002YQ';
const UNKNOWN = 'JSEZZ0000000003YQ';
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const parsed = (name: string) => JSON.parse(page(name)) as unknown;
// The lookup answers JSON as HTML.
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
interface Row { date?: unknown; address?: unknown; status?: unknown; timeZone?: string }
// One history row, as the lookup writes it.
const row = (date: string, address: string, status: string): Row => ({ date, status, address, timeZone: '+08:00' });
// A reply for the delivered fixture's number, with these rows and waybill fields.
const waybill = (tracking: unknown, fields: Record<string, unknown> = {}) => ({ code: 0, message: 'Success',
  data: [{ jsWaybillNo: DELIVERED, orderNo: 'SN000000000009', trackNo: '', country: 'Canada', pod: [], tracking, ...fields }] });
const withList = (rows: Row[]) => waybill(rows);
const CLOUDFLARE = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={};</script></body></html>';

describe('JS Express tracking adapter', () => {
  it('posts the whole number to the lookup once, as the English tracking page does, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(page('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new JsExpressTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' jsezz 0000000001 yq ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(JS_EXPRESS_TRACKER);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), body: `card_num=${DELIVERED}`,
      headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded',
        Referer: JS_EXPRESS_PAGE, 'X-Requested-With': 'XMLHttpRequest', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'js-express', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads a parcel delivered abroad in the reply\'s order, with the courier\'s place as the location', () => {
    const result = parseJsExpress(parsed('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2026-03-12T20:41:05Z', delivered_at: '2026-03-12T20:41:05Z', expected_delivery: null,
      destination_country: 'CA', delivery_carrier: 'straightship', delivery_tracking_number: 'STRCA0000000000018' });
    expect(result).not.toHaveProperty('last_update_local');
    expect(result.events!.map(event => [event.time ?? event.local_time, event.location, event.description, event.stage])).toEqual([
      // Straightship's rows, on the UTC clock of its own page.
      ['2026-03-12T20:41:05Z', 'Sample Town, ON', 'Delivered', 'delivered'],
      // Straightship's round: the delivery follows the same day.
      ['2026-03-12T11:20:44Z', 'Sample Town, ON', 'Package will be delivered before 9:00pm', 'out_for_delivery'],
      ['2026-03-12T08:02:13Z', 'Sample City, ON', 'Package is received at a Straightship station', 'in_transit'],
      ['2026-03-11T17:45:30Z', 'Sample Hub, ON', 'Package is received at a Straightship station', 'in_transit'],
      ['2026-03-11T17:45:30Z', 'Sample Hub, ON', 'Package Received with Origin Scan warehouse', 'in_transit'],
      // Airports' codes keep their wall clocks.
      ['2026-03-09T18:10:09', 'YYZ', 'Delivery to local courier', 'in_transit'],
      ['2026-03-09T12:31:52', 'YYZ', 'Released From Import Customs', 'in_transit'],
      ['2026-03-09T05:02:40', 'YYZ', 'The goods have been picked up abroad', 'in_transit'],
      ['2026-03-08T03:40:11', 'YYZ', 'NOA-Notification of arrival from GHA', 'in_transit'],
      ['2026-03-07T19:55:26', 'YYZ', 'Item Flight landing', 'in_transit'],
      ['2026-03-07T12:14:37', 'YVR', 'Connecting flights flight takeoff', 'in_transit'],
      // Clocks of different countries: the page's order stands. A flight keeps its wall clock, even filed in China.
      ['2026-03-07T10:20:15', 'China', 'Item Flight departure', 'in_transit'],
      ['2026-03-07T05:31:48', 'YVR', 'Initial landing', 'in_transit'],
      // Rows at places in China, on Beijing time.
      ['2026-03-05T21:10:00+08:00', 'China', 'Released From Export Customs', 'in_transit'],
      ['2026-03-05T19:10:00+08:00', 'China', 'Arrive at international airport to abroad', 'in_transit'],
      ['2026-03-05T09:12:30+08:00', 'South China Transit Center', 'Item departed from origin.', 'in_transit'],
      // The row the page lists twice is kept once.
      ['2026-03-04T15:01:22+08:00', 'Dongguan General Warehouse-Operation Center', 'Item outbound in sorting center.', 'in_transit'],
      ['2026-03-04T03:22:05+08:00', 'Dongguan General Warehouse-Operation Center', 'Item inbound in sorting center.', 'in_transit'],
      ['2026-03-04T03:10:47+08:00', 'Dongguan General Warehouse-Operation Center', 'Item has been collected', 'accepted'],
      // Straightship's record of the data moves nothing. An empty 【】 names no place, and the row is on Straightship's
      // UTC: listed under the collection by its wall clock, it follows the sorting centre's scan, whose stage it keeps.
      ['2026-03-03T19:40:02Z', undefined, 'Package information is created in the system', 'in_transit'],
      ['2026-03-03T08:15:33+08:00', 'Dongguan General Warehouse-Operation Center', 'Electronic notification of order creation received.', 'registered'],
    ]);
    expect(result.events!.every(event => Boolean(event.time) !== Boolean(event.local_time))).toBe(true);
    // The record of the data keeps that stage with no source of its own.
    expect(result.events!.filter(event => event.stage && event.stage_source !== 'carrier_map').map(event => [event.description, event.stage_source]))
      .toEqual([['Package information is created in the system', 'none']]);
  });

  it('reads the waybill\'s estimate as a day, and Straightship\'s round as its own day, until the end', () => {
    const estimate = (estimateArriveTime: unknown) => parseJsExpress(JSON.parse(page('in-transit').replace('"estimateArriveTime": ""',
      `"estimateArriveTime": ${JSON.stringify(estimateArriveTime)}`)), IN_TRANSIT).expected_delivery;
    expect(estimate('2026-04-22')).toBe('2026-04-22');
    // A clock without a zone keeps its day alone.
    expect(estimate('2026-04-22 23:59:59')).toBe('2026-04-22');
    for (const none of ['', '0000-00-00', '2026-02-30', 'Apr 22', null]) expect(estimate(none)).toBeNull();
    // On Straightship's round, the day in the town's province; a delivery leaves none.
    const onRound = JSON.parse(page('delivered').replace('"estimateArriveTime": ""', '"estimateArriveTime": "2026-03-14"')) as
      { data: { tracking: unknown[] }[] };
    expect(parseJsExpress(onRound, DELIVERED).expected_delivery).toBeNull();
    onRound.data[0]!.tracking.shift();
    expect(parseJsExpress(onRound, DELIVERED)).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-03-12' });
    onRound.data[0]!.tracking.shift();
    expect(parseJsExpress(onRound, DELIVERED)).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-03-14' });
  });

  it('reads a parcel announced at the destination airport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(page('in-transit')));
    const result = await carrier(fetcher).track({ number: IN_TRANSIT });
    // The airport's row keeps its wall clock, so the last update has no instant.
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'NOA-Notification of arrival from GHA', last_update: null, last_update_local: '2026-04-16T06:12:00' });
    expect(result.events).toHaveLength(16);
    expect(result.events!.slice(0, 3)).toEqual([
      { local_time: '2026-04-16T06:12:00', location: 'AMS', description: 'NOA-Notification of arrival from GHA', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2026-04-15T22:30:00', location: 'AMS', description: 'Item Flight landing', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2026-04-15T22:30:00', location: 'AMSTERDAM', description: 'ARRIVED AT DESTINATION AIRPORT', stage: 'in_transit', stage_source: 'carrier_map' },
    ]);
    expect(result.events!.find(event => event.description === 'SHIPPING INFORMATION RECEIVED')).toEqual(
      { local_time: '2026-04-15T10:44:18', description: 'SHIPPING INFORMATION RECEIVED' });
    expect(result.events!.at(-1)).toEqual({ time: '2026-04-11T23:10:58+08:00', location: 'China, Transit Center',
      description: 'Electronic notification of order creation received.', stage: 'registered', stage_source: 'carrier_map' });
    // Rows at places in China are on Beijing time; the flights and the rows at Hong Kong, Amsterdam or no place keep their wall clocks.
    expect(result.events!.filter(event => event.time).map(event => [event.time, event.location])).toEqual([
      ['2026-04-14T21:58:00+08:00', 'China'],
      ['2026-04-14T19:58:00+08:00', 'China'],
      ['2026-04-14T09:01:36+08:00', 'South China Transit Center'],
      ['2026-04-14T01:06:50+08:00', 'China, Transit Center'],
      ['2026-04-13T22:35:12+08:00', 'China, Transit Center'],
      ['2026-04-13T17:44:09+08:00', 'China, Transit Center'],
      ['2026-04-11T23:10:58+08:00', 'China, Transit Center'],
    ]);
    expect(fetcher.mock.calls[0]![1]!.body).toBe(`card_num=${IN_TRANSIT}`);
  });

  it('dates rows at places in China on Beijing time, and keeps flights, airports\' codes and other places on their wall clocks', () => {
    const clocks = (...rows: Row[]) => parseJsExpress(withList(rows), DELIVERED).events!.map(event => event.time ?? event.local_time);
    expect(clocks(
      // The country, a region, a province and cities, each opening the label.
      row('2026-05-01 09:00:00', 'China', 'Released From Export Customs'),
      row('2026-05-01 08:00:00', 'China,  Transit Center', 'Item outbound in sorting center.'),
      row('2026-05-01 07:00:00', 'East China Transit Center', 'Item departed from origin.'),
      row('2026-05-01 06:00:00', 'Zhejiang', 'Domestic allocation has begun'),
      row('2026-05-01 05:00:00', 'Yiwu Sorting Center', 'Item inbound in sorting center.'),
      row('2026-05-01 04:00:00', "Xi'an Operation Center", 'Item has been collected'),
      // A warehouse written in Chinese.
      row('2026-05-01 03:00:00', '示例总仓库-操作中心', 'Item has been collected'),
    )).toEqual(['2026-05-01T09:00:00+08:00', '2026-05-01T08:00:00+08:00', '2026-05-01T07:00:00+08:00', '2026-05-01T06:00:00+08:00',
      '2026-05-01T05:00:00+08:00', '2026-05-01T04:00:00+08:00', '2026-05-01T03:00:00+08:00']);
    expect(clocks(
      // A flight filed in China, an airport's code in China, Hong Kong and no place.
      row('2026-05-02 09:00:00', 'China', 'Item Flight departure'),
      row('2026-05-02 08:00:00', 'Sample Town', 'Connecting flights flight takeoff'),
      row('2026-05-02 07:00:00', 'TNA', 'Arrive at international airport to abroad'),
      row('2026-05-02 06:00:00', 'HONG KONG', 'UPLIFTED FROM TRANSSHIPMENT HUB'),
      row('2026-05-02 05:00:00', '', 'Item is in transit'),
      // Towns abroad that start like China's names, a town named China in a US state, and a center no name places.
      row('2026-05-02 04:00:00', 'China Grove', 'Out for delivery'),
      row('2026-05-02 03:30:00', 'Chinatown', 'Out for delivery'),
      row('2026-05-02 03:00:00', 'China', 'Delivered (China, ME)'),
      row('2026-05-02 02:00:00', 'Sample General Warehouse-Operation Center', 'Item has been collected'),
      // Hong Kong, written in its script.
      row('2026-05-02 01:30:00', '香港转运中心', 'Arrive at transit center'),
    )).toEqual(['2026-05-02T09:00:00', '2026-05-02T08:00:00', '2026-05-02T07:00:00', '2026-05-02T06:00:00', '2026-05-02T05:00:00',
      '2026-05-02T04:00:00', '2026-05-02T03:30:00', '2026-05-02T03:00:00', '2026-05-02T02:00:00', '2026-05-02T01:30:00']);
    // GOFO's regional agency at its site code, on a parcel to France, is on France's clock, not an airport's of that code.
    const gofo = (country: string) => parseJsExpress(waybill([row('2026-11-23 15:17:10', 'MSL', 'Arrived at GOFO Regional Destination Facility')],
      { country }), DELIVERED).events!.map((event) => event.time ?? event.local_time);
    expect([gofo('France'), gofo('United States')]).toEqual([['2026-11-23T15:17:10+01:00'], ['2026-11-23T15:17:10']]);
    // Places written in Japanese, in kana or with a courier branch's kanji, are on Japan's clock, whatever offset JS Express gives them.
    expect(clocks(
      row('2026-05-03 02:00:00', '見本営業所', 'The package delivery failed'),
      row('2026-05-03 01:00:00', '東京センター', 'Arrive at transit center'),
    )).toEqual(['2026-05-03T02:00:00+09:00', '2026-05-03T01:00:00+09:00']);
  });

  it('dates Straightship\'s rows on UTC only in a history that names it, and keeps other couriers\' wall clocks', () => {
    const clocks = (...rows: Row[]) => parseJsExpress(withList(rows), DELIVERED).events!.map(event => [event.time ?? event.local_time, event.location]);
    const attempt = 'An attempt was made to deliver your package-consignee closed (please e-mail SS@straightship.com to make arrangement)';
    expect(clocks(
      row('2026-05-03 21:10:00', 'Sample Town', 'Delivered (Sample Town, BC)'),
      // An attempt without a place names Straightship.
      row('2026-05-02 20:00:00', '', attempt),
      row('2026-05-02 08:00:00', 'Sample City', 'Package is received at a Straightship station (Sample City, BC)'),
      // A town of a US state and an airport's code keep their wall clocks.
      row('2026-05-01 12:00:00', 'Sample Port', 'Delivered (Sample Port, WA)'),
      row('2026-05-01 10:00:00', 'YVR', 'Delivery to local courier'),
      // Straightship's record of the data, as its own page dates it.
      row('2026-04-28 19:00:00', '', 'Package information is created in the system'),
    )).toEqual([
      ['2026-05-03T21:10:00Z', 'Sample Town, BC'],
      ['2026-05-02T20:00:00Z', undefined],
      ['2026-05-02T08:00:00Z', 'Sample City, BC'],
      ['2026-05-01T12:00:00', 'Sample Port, WA'],
      ['2026-05-01T10:00:00', 'YVR'],
      ['2026-04-28T19:00:00Z', undefined],
    ]);
    // Without a row naming Straightship, a courier's town and province and a record of the data are no clock.
    expect(clocks(row('2026-05-03 21:10:00', 'Sample Town', 'Delivered (Sample Town, BC)'),
      row('2026-05-02 08:00:00', 'Sample City', 'Package arrived at transit station (Sample City, BC)'),
      row('2026-04-28 19:00:00', '', 'Package information is created in the system')))
      .toEqual([['2026-05-03T21:10:00', 'Sample Town, BC'], ['2026-05-02T08:00:00', 'Sample City, BC'], ['2026-04-28T19:00:00', undefined]]);
  });

  it('dates Straightship\'s first rows on UTC as soon as the waybill gives its number, before a station names it', () => {
    const rows = [row('2026-05-02 02:10:00', 'Dongguan General Warehouse-Operation Center', 'Item outbound in sorting center.'),
      row('2026-05-01 12:30:00', '', 'Handed over to the last-mile carrier'),
      row('2026-05-01 17:20:05', 'Dongguan General Warehouse-Operation Center', 'Item inbound in sorting center.'),
      row('2026-05-01 09:21:30', '', 'Package information is created in the system'),
      row('2026-05-01 08:05:00', 'Dongguan General Warehouse-Operation Center', 'Electronic notification of order creation received.')];
    const clocks = (trackNo: string) => parseJsExpress(waybill(rows, { trackNo, country: 'Canada' }), DELIVERED).events!
      .filter(event => !event.location).map(event => [event.time ?? event.local_time, event.description, event.stage]);
    // The record of the data comes within two minutes of the Chinese warehouse taking the parcel in, 17:20:05 in Beijing.
    expect(clocks('STRCA0000000000018')).toEqual([
      ['2026-05-01T12:30:00Z', 'Handed over to the last-mile carrier', 'in_transit'],
      ['2026-05-01T09:21:30Z', 'Package information is created in the system', 'in_transit']]);
    // Another courier's number says nothing of those rows' clock.
    expect(clocks('6A12345678905').map(([at]) => at)).toEqual(['2026-05-01T12:30:00', '2026-05-01T09:21:30']);
  });

  it('follows the newest row\'s instant with the last update, and a dated delivery\'s with the delivery time', () => {
    const read = (...rows: Row[]) => {
      const { current_stage, last_update, last_update_local, delivered_at } = parseJsExpress(withList(rows), DELIVERED);
      return { current_stage, last_update, last_update_local, delivered_at };
    };
    const china = [row('2026-05-01 18:00:00', 'Sample Hub', 'Package information is created in the system'),
      row('2026-05-01 09:00:00', 'Shenzhen Sorting Center', 'Item has been collected')];
    // In China: the collection's instant, though an older-looking record of the data has none.
    expect(read(china[1]!)).toEqual({ current_stage: 'accepted', last_update: '2026-05-01T09:00:00+08:00', last_update_local: undefined, delivered_at: undefined });
    // A newer row without an instant leaves the last update a wall clock.
    expect(read(...china)).toEqual({ current_stage: 'accepted', last_update: null, last_update_local: '2026-05-01T18:00:00', delivered_at: undefined });
    expect(read(row('2026-05-03 10:00:00', 'China', 'Item Flight departure'), china[1]!))
      .toMatchObject({ last_update: null, last_update_local: '2026-05-03T10:00:00' });
    // Straightship's delivery dates the parcel's delivery.
    const straightship = [row('2026-05-09 08:00:00', 'Sample City', 'Package is received at a Straightship station (Sample City, ON)'),
      row('2026-05-08 19:00:00', 'YYZ', 'Delivery to local courier'), china[1]!];
    expect(read(...straightship)).toEqual({ current_stage: 'in_transit', last_update: '2026-05-09T08:00:00Z', last_update_local: undefined, delivered_at: undefined });
    expect(read(row('2026-05-10 17:30:00', 'Sample Town', 'Delivered (Sample Town, ON)'), ...straightship))
      .toEqual({ current_stage: 'delivered', last_update: '2026-05-10T17:30:00Z', last_update_local: undefined, delivered_at: '2026-05-10T17:30:00Z' });
    // Another courier's delivery keeps its wall clock, and gives no delivery time.
    const imile = [row('2026-05-10 15:40:00', 'Sample01', '【Sample01】Delivered, Receiver Type:【Self】.'), row('2026-05-08 19:00:00', 'LGG', 'Delivery to local courier'), china[1]!];
    expect(read(...imile))
      .toEqual({ current_stage: 'delivered', last_update: null, last_update_local: '2026-05-10T15:40:00', delivered_at: undefined });
    // It keeps iMile's receiver type in its wording and gives it as who took the parcel.
    const kept = parseJsExpress(withList(imile), DELIVERED);
    expect(kept).toMatchObject({ signed_by: 'Self', last_status_text: '【Sample01】Delivered, Receiver Type:【Self】.' });
    expect(kept.events![0]).toMatchObject({ description: '【Sample01】Delivered, Receiver Type:【Self】.', stage: 'delivered' });
  });

  it('tells where USPS or GOFO left a delivered parcel, from the scan that says it', () => {
    const read = (wording: string) => parseJsExpress(withList([row('2026-05-10 17:30:00', 'Sample Town, TX', wording),
      row('2026-05-08 19:00:00', 'LAX', 'Delivery to local courier')]), DELIVERED);
    expect(read('Delivered, In/At Mailbox -> Your item was delivered in or at the mailbox at 5:30 pm on May 10, 2026 in SAMPLE TOWN, TX 00000.'))
      .toMatchObject({ current_stage: 'delivered', delivery_note: 'In/At Mailbox' });
    expect(read('Delivered by Mailbox, PIN: No, Door NO: -. If you have any questions, please contact GOFO FR（www.gofo.com/fr）')).toMatchObject({ delivery_note: 'Mailbox' });
    expect(read('Delivered by post man')).not.toHaveProperty('delivery_note');
    expect(viewerText(read('Delivered, In/At Mailbox'))).not.toContain('Mailbox');
  });

  it('moves a courier\'s place into the location, stages a delivery without who took it or a phone, and shows both', () => {
    expect(jsExpressScan('Delivered (Sample Town, ON)', 'Sample Town')).toEqual({ description: 'Delivered', location: 'Sample Town, ON' });
    // A place the label does not name stays in the wording.
    expect(jsExpressScan('Held at depot (weekend)', 'Sample Town')).toEqual({ description: 'Held at depot (weekend)', location: 'Sample Town' });
    expect(jsExpressScan('Delivered (Sample Town, ON)', '')).toEqual({ description: 'Delivered (Sample Town, ON)', location: '' });
    expect(jsExpressScan('Delivered, signed by A SAMPLE PERSON', 'Sample Town').description).toBe('Delivered');
    expect(jsExpressScan('Delivered - received by A SAMPLE PERSON (Sample Town, ON)', 'Sample Town').description).toBe('Delivered');
    expect(jsExpressScan('Delivered Signature: SAMPLE', 'Sample Town').description).toBe('Delivered');
    // The wording shown keeps who took the parcel, and the name is read from it.
    const kept = jsExpressScan('Delivered - received by A SAMPLE PERSON (Sample Town, ON)', 'Sample Town', { whole: true });
    expect(kept).toEqual({ description: 'Delivered - received by A SAMPLE PERSON', location: 'Sample Town, ON' });
    expect(jsExpressReceiver(kept.description)).toBe('A SAMPLE PERSON');
    expect(jsExpressReceiver('Delivered Signature: SAMPLE')).toBe('SAMPLE');
    expect(jsExpressReceiver('Delivered, signed')).toBe('');
    expect(jsExpressReceiver('Delivered. Left at front door. Signature Service not requested.')).toBe('');
    expect(jsExpressReceiver('【Sample DS】Delivered, Receiver Type:【Mailbox】.')).toBe('');
    expect(jsExpressReceiver('Package received by Sample Station')).toBe('');
    const signed = parseJsExpress(withList([row('2026-05-10 17:30:00', 'Sample Town', 'Delivered, signed by A SAMPLE PERSON'),
      row('2026-05-08 19:00:00', 'YYZ', 'Delivery to local courier')]), DELIVERED);
    expect(signed).toMatchObject({ current_stage: 'delivered', signed_by: 'A SAMPLE PERSON',
      events: [{ description: 'Delivered, signed by A SAMPLE PERSON', stage: 'delivered' }, {}] });
    expect(jsExpressScan('Delivery attempted, call +1 555 000 0000', 'Sample Town').description).toBe('Delivery attempted, call');
    // The wording shown keeps the phone to call, as JS Express's own notice gives it.
    expect(jsExpressScan('Delivery attempted, call +1 555 000 0000', 'Sample Town', { whole: true }).description).toBe('Delivery attempted, call +1 555 000 0000');
    const held = '收件人地址不详或有误，派送失败，逾期退回或销毁的具体费用以账单为准，麻烦让收件人联系下当地，当地电话：555 0000 0000';
    const waiting = parseJsExpress(withList([{ ...row('2026-05-03 10:20:00', 'US', held), code: 'DZW' } as Row, row('2026-05-02 09:00:00', 'Sample Town, NY', 'Departed USPS Facility')]), DELIVERED);
    expect(waiting).toMatchObject({ current_stage: 'exception', events: [{ description: expect.stringMatching(/^The recipient's address is unclear .+ local office \(555 0000 0000\)$/), original_description: held, stage: 'exception' }, {}] });
    // The same notice after a refusal or a failed round, whatever contacts end it.
    const notices = ['收件人拒收，投递失败', '交货异常，投递失败'].flatMap((opening) =>
      ['，当地电话：0000000/000000，邮箱：courier@example.com', '，当地电话：555 0000 0000', '，当地电话：/', '，当地电话：邮箱：courier@example.com', '']
        .map((contacts) => `${opening}，逾期退回或销毁的具体费用以账单为准，麻烦让收件人联系当地${contacts}`));
    const read = notices.map((notice) => parseJsExpress(withList([row('2026-05-03 10:20:00', 'US', notice)]), DELIVERED).events![0]!);
    for (const event of read) expect(event).toMatchObject({ stage: 'exception', stage_source: 'carrier_map' });
    const [refused, failed] = ['Refused by the recipient', 'Delivery exception'].map((opening) =>
      `${opening}, delivery failed: please have the recipient contact the local courier`);
    expect(read.map((event) => event.description)).toEqual([refused, failed].flatMap((english) =>
      [`${english} (0000000/000000)`, `${english} (555 0000 0000)`, english, english, english]));
    // Staged without it, the notice loses the label of the local office's number too.
    expect(jsExpressScan('收件人地址不详或有误，派送失败，麻烦让收件人联系下当地，当地电话：555 0000 0000', 'US').description)
      .toBe('收件人地址不详或有误，派送失败，麻烦让收件人联系下当地');
    // Its English, the number gone and a slash left after the label.
    const notice = 'The delivery address is incorrect. Please ask the recipient to contact their local area? Local phone number:/';
    expect(jsExpressScan(notice, 'US').description).toBe('The delivery address is incorrect. Please ask the recipient to contact their local area?');
    expect(jsExpressScan(notice.replace(':/', ':/555 0000 0000'), 'US').description)
      .toBe('The delivery address is incorrect. Please ask the recipient to contact their local area?');
    expect(jsExpressScan('Delivery failed. Phone: +1 555 000 0000', 'Sample Town').description).toBe('Delivery failed.');
    // A label without a letter names no place, and the row reads as it would without one.
    expect(jsExpressScan(notice, '1')).toEqual({ description: 'The delivery address is incorrect. Please ask the recipient to contact their local area?', location: '' });
    // Nor does the tracker's "Array" for a partner's place it holds as a list.
    expect(jsExpressScan('Arrival from abroad', 'Array')).toEqual({ description: 'Arrival from abroad', location: '' });
    expect(jsExpressScan('Arrival from abroad', 'Arrayville')).toEqual({ description: 'Arrival from abroad', location: 'Arrayville' });
    const history = (label: string) => parseJsExpress(withList([
      row('2026-05-03 10:20:00', label, notice),
      row('2026-05-02 09:00:00', 'Sample Town, NY', 'Departed USPS Facility'),
    ]), DELIVERED).events?.[0];
    expect(history('1')).toEqual(history(''));
    // The notice waits for the recipient's answer about the address: an exception, not a missed round.
    expect(history('')).toMatchObject({ stage: 'exception', stage_source: 'carrier_map' });
    expect(jsExpressMappedStage('收件人地址不详或有误，派送失败，逾期退回或销毁的具体费用以账单为准，麻烦让收件人联系下当地')).toBe('exception');
    expect(history('1')).not.toHaveProperty('location');
    // The row stored with it is taken over by the row without it, and only such a row.
    const policy = sameInstantIdentityPolicy('js-express', { supportsScanMatching: true });
    const scan = { stage: 'exception', description: history('')!.description!, location: '', providerCode: '' };
    expect(policy?.matches?.(scan, { ...scan, location: '1' })).toBe(true);
    expect(policy?.matches?.(scan, { ...scan, location: 'Sample Town, NY' })).toBe(false);
    // So is a row stored at the tracker's "Array", whatever stage it had, and an iMile delivery stored with its receiver type.
    const collection = { stage: 'ready_for_pickup', description: 'Item arrival at collection point for pick-up', location: '', providerCode: '' };
    expect(policy?.matches?.(collection, { ...collection, location: 'Array', stage: 'in_transit' })).toBe(true);
    expect(policy?.matches?.(collection, { ...collection, location: 'Array', description: 'Arrival from abroad' })).toBe(false);
    expect(policy?.matches?.({ ...collection, location: 'Sample Town' }, { ...collection, location: 'Array' })).toBe(false);
    const delivered = { stage: 'delivered', description: '【Sample DS】Delivered.', location: 'Sample DS', providerCode: '' };
    expect(policy?.matches?.(delivered, { ...delivered, description: '【Sample DS】Delivered, Receiver Type:【Self or family】.' })).toBe(true);
    expect(policy?.matches?.(delivered, { ...delivered, description: '【Other DS】Delivered, Receiver Type:【Self or family】.' })).toBe(false);
    expect(policy?.matches?.(delivered, { ...delivered, description: '【Sample DS】Delivered.', location: 'Other DS' })).toBe(false);
    // A row the tracker first listed under a code of its own is the same row under the line's.
    const flight = { stage: 'in_transit', description: 'Item Flight departure', location: 'Sample Town', providerCode: 'OIT' };
    expect(policy?.matches?.(flight, { ...flight, providerCode: 'InTransit_Departure' })).toBe(true);
    for (const other of [{ location: 'Other Town' }, { description: 'Item departed from origin.' }, { stage: 'customs' }]) {
      expect(policy?.matches?.(flight, { ...flight, providerCode: 'InTransit_Departure', ...other })).toBe(false);
    }
    // A delivery stored without the clause is taken over by the row that now keeps it.
    expect(policy?.matches?.({ ...delivered, description: '【Sample DS】Delivered, Receiver Type:【Self or family】.' }, delivered)).toBe(true);
    const courier = { stage: 'delivered', description: 'Delivered, signed by A SAMPLE PERSON', location: 'Sample Town, ON', providerCode: '' };
    expect(policy?.matches?.(courier, { ...courier, description: 'Delivered' })).toBe(true);
    expect(policy?.matches?.(courier, { ...courier, description: 'Delivered to neighbour' })).toBe(false);
    // China Post's scan from the feed that keeps seconds and the office's code takes over, less than a minute away,
    // the row from the feed that keeps minutes and the town, in the same words or China Post's two for one arrival,
    // and the other way round.
    expect(policy).toMatchObject({ matchWithinMinute: true });
    const post = { stage: 'in_transit', description: '邮件离开【示例中心】，正在发往下一站', location: '示例市 00000001', providerCode: 'OIT' };
    expect(policy?.matches?.(post, { ...post, location: '示例市' })).toBe(true);
    expect(policy?.matches?.({ ...post, location: '示例市' }, post)).toBe(true);
    const arrival = { ...post, description: '邮件到达【示例中心】' };
    expect(policy?.matches?.(arrival, { ...arrival, description: '快件到达【示例中心】，示例口号！', location: '示例市' })).toBe(true);
    for (const stored of [{ ...post, location: '示例市' }, { ...arrival, location: '别的市' }, { ...arrival, location: '示例市 00000002' }, arrival,
      { ...arrival, description: '快件到达【别的中心】', location: '示例市' }, { ...arrival, location: '示例市', providerCode: 'OPU' }]) {
      expect(policy?.matches?.(arrival, stored), JSON.stringify(stored)).toBe(false);
    }
    // Only a delivery's wording loses a "by" clause.
    expect(jsExpressScan('Picked up by the airline', 'HKG').description).toBe('Picked up by the airline');
  });

  it('stages new wording through the shared rules and keeps the rest without a stage', () => {
    const one = (wording: string) => parseJsExpress(withList([row('2026-05-01 09:00:00', 'Sample Town', wording)]), DELIVERED);
    expect(one('Out for delivery')).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    const unknown = one('Sample counter scan');
    expect(unknown).toMatchObject({ status: 'unknown', last_status_text: 'Sample counter scan', last_update_local: '2026-05-01T09:00:00' });
    expect(unknown.current_stage).toBeUndefined();
    expect(unknown.events).toEqual([{ local_time: '2026-05-01T09:00:00', location: 'Sample Town', description: 'Sample counter scan' }]);
    // A partner's record of the data is the newest row: the older scan sets the stage.
    const recorded = parseJsExpress(withList([row('2026-05-01 10:00:00', '', 'SHIPMENT CREATED'),
      row('2026-05-01 09:00:00', 'Sample Center', 'Item has been collected')]), DELIVERED);
    expect(recorded).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_status_text: 'SHIPMENT CREATED' });
  });

  it('keeps the stage of the scan before an e-mail to the recipient', () => {
    const notified = parseJsExpress(withList([{ ...row('2026-05-02 11:00:00', '', 'E-MAIL NOTIFICATION HAS BEEN SENT TO THE RECIPIENT.'), code: 'OIT' } as Row,
      row('2026-05-02 09:00:00', 'Sample Town', 'Out for delivery')]), DELIVERED);
    expect(notified).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    expect(notified.events?.[0]?.stage).toBeUndefined();
    expect(statusMap.stage('OIT', normalizeStatusWording('E-MAIL NOTIFICATION HAS BEEN SENT TO THE RECIPIENT.'))).toBeUndefined();
  });

  it("stages a customs warehouse's inbound, and a courier's announcement of the parcel moves nothing", () => {
    const announced = parseJsExpress(withList([
      row('2026-05-02 10:00:00', 'Sample Town', 'Your package is being prepared by the sender and will be handed over to us soon'),
      row('2026-05-02 09:00:00', 'AMS', 'Inbound to customs temporary warehouse')]), DELIVERED);
    expect(announced).toMatchObject({ status: 'in_transit', current_stage: 'customs', current_stage_source: 'carrier_map' });
    expect(announced.events?.map((event) => [event.stage, event.stage_source])).toEqual([[undefined, undefined], ['customs', 'carrier_map']]);
  });

  it.each([
    'Your package is being prepared by the sender and will be handed over to us soon',
    'Your parcel will soon be handed over to us! It is being prepared by the sender.',
    'PRE-ADVICE',
    'Pendiente de recepción en CTT Express',
  ])("leaves a partner's pre-advice %s, coded like the scans, without a stage", (wording) => {
    const advised = parseJsExpress(withList([{ ...row('2026-05-03 10:00:00', '', wording), code: 'OIT' } as Row,
      row('2026-05-02 09:00:00', 'Sample Center', 'Item has been collected')]), DELIVERED);
    expect(advised).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
    expect(advised.events?.[0]?.stage).toBeUndefined();
    expect(statusMap.stage('OIT', normalizeStatusWording(wording))).toBeUndefined();
  });

  it('reads the rows after Colissimo sends the parcel back as the way back, and its delivery as the return', () => {
    const back = parseJsExpress(withList([
      row('2026-05-09 08:45:00', 'FR', "Votre colis est livré à son expéditeur à la suite d'un retour."),
      row('2026-05-08 23:27:00', 'FR', 'Votre colis est en transit sur nos plateformes logistiques.'),
      row('2026-05-06 06:14:00', 'FR', '到达待取'),
      row('2026-05-02 12:29:00', 'FR', "Votre Colissimo n'a pas pu vous être livré en raison d'un problème d'adresse. Il va être retourné à l'expéditeur."),
      row('2026-05-01 07:25:00', 'FR', 'Votre Colissimo est en cours de traitement sur le site de tri local.'),
    ]), DELIVERED);
    expect(back.events!.map((event) => [event.stage, event.provider_leg])).toEqual([
      ['returned', 'return'], ['exception', 'return'], ['exception', 'return'], ['exception', undefined], ['in_transit', undefined]]);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'returned' });
    const waiting = parseJsExpress(withList([row('2026-05-06 06:14:00', 'FR', '到达待取'),
      row('2026-05-02 12:29:00', 'FR', "Votre Colissimo n'a pas pu vous être livré en raison d'un problème d'adresse. Il va être retourné à l'expéditeur.")]), DELIVERED);
    expect(waiting).toMatchObject({ current_stage: 'exception', current_stage_source: 'carrier_map' });
  });

  it("reads the rows after Canada Post's and iMile's return as the way back, and its delivery as the sender's", () => {
    for (const sent of ['Item has been returned and is enroute to the Sender', 'Item being returned rescheduled for delivery next business day.',
      '【CADIZ 3】Shipment returned to【Return Center】.']) {
      const rows = [
        row('2026-03-20 14:05:00', 'Sampleton', 'Delivered'),
        row('2026-03-16 09:12:00', 'Sampleton', 'Item processed'),
        { ...row('2026-03-12 11:40:00', 'Sampleton', sent), code: 'DRS' } as Row,
        row('2026-03-10 08:30:00', 'Sampleton', 'Out for delivery'),
      ];
      const back = parseJsExpress(withList(rows), DELIVERED);
      expect(back.events!.map((event) => event.stage), sent).toEqual(['returned', 'exception', 'exception', 'out_for_delivery']);
      expect(back, sent).toMatchObject({ status: 'exception', current_stage: 'returned' });
      expect(parseJsExpress(withList(rows.slice(1)), DELIVERED).current_stage, sent).toBe('exception');
    }
  });

  it("reads a refused parcel's rows after its failed delivery as the way back to the sender's warehouse", () => {
    const back = parseJsExpress(withList([
      { ...row('2026-05-09 08:45:00', 'DE', 'RETURNED TO SENDER DE WAREHOUSE.'), code: 'DRS' } as Row,
      { ...row('2026-05-08 23:27:00', 'DE', 'SHIPMENT IN RETURN TRANSIT'), code: 'DRS' } as Row,
      row('2026-05-08 23:27:00', 'DE', 'PROCESSED AT HUB'),
      { ...row('2026-05-07 16:05:00', 'FR', 'UNDELIVERABLE: BACK TO SENDER (CONSIGNEE REFUSED SHIPMENT)'), code: 'DDF' } as Row,
      row('2026-05-07 10:14:00', 'FR', 'OUT FOR DELIVERY'),
    ]), DELIVERED);
    expect(back.events!.map((event) => [event.stage, event.provider_leg])).toEqual([
      ['returned', 'return'], ['exception', 'return'], ['exception', 'return'], ['failed_attempt', undefined], ['out_for_delivery', undefined]]);
    expect(back).toMatchObject({ current_stage: 'returned', current_stage_source: 'carrier_map' });
    expect(statusMap.stage('DRS', normalizeStatusWording('SHIPMENT IN RETURN TRANSIT'))).toBe('exception');
  });

  it("reads China Post's delivery back to the sender's office, under the delivery code, as returned", () => {
    const wording = '您的邮件已代签收【原收寄局收】，成功退回至寄件人，如有疑问请电联快递员【电话:】，投诉电话【电话:】。';
    const back = parseJsExpress(withList([{ ...row('2026-05-09 08:45:00', '太原市', wording), code: 'DSD' } as Row,
      { ...row('2026-05-09 07:36:00', '太原市', '邮件到达【太原市示例揽投部】'), code: 'OIT' } as Row]), DELIVERED);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map' });
    expect(back.delivered_at).toBeUndefined();
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'DSD', description: wording })).toEqual({ kind: 'mapped', stage: 'returned' });
    expect(jsExpressStage('您的邮件已代签收【前台】', 'DSD')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    // The delivery code says nothing of where: each delivery keeps the text of its words.
    const told = (description: string) => scanTemplate('js-express', { providerCode: 'DSD', description })?.id;
    expect([wording, '【Example 01】Delivered, Receiver Type:【Mail box】.', '【Example 01】Delivered, Receiver Type:【】.', 'Delivered. Position: Front door', 'Delivered in the lobby'].map(told))
      .toEqual(['returned_to_sender', 'delivered_mailbox', 'delivered', 'delivered_door', undefined]);
  });

  it("reads the rows after a courier's own words of a return as the way back, and a round after JS Express's note alone as a new one", () => {
    const scan = (date: string, address: string, status: string, code: string) => ({ ...row(date, address, status), code }) as Row;
    const stages = (...rows: Row[]) => parseJsExpress(withList(rows), DELIVERED).events!.map((event) => [event.stage, event.provider_leg]);
    for (const [wording, code] of [['【AT01】Order delivery failed, returning to sender.', 'DDF'], ['En devolución', 'DRS'], ['Returning', 'DRS'],
      ['Die Rücksendung wurde bei 【Teltow-Fläming】【Berlin HUB】 erfasst.', 'DRS'], ['【Return Center】Arrived.', 'DRS'],
      ['【CADIZ 3】Parcel shipped to【Return Center】.', 'DRS'], ['Su paquete ha llegado a Return Center', 'OIT'],
      ['The item being returned to the sender went out for delivery.', 'DIG'],
      ['Alert, Moved, Left no Address -> Your item was returned to the sender on May 7, 2026 at 1:06 pm in SAMPLE TOWN, NJ 00000 because the addressee moved.', 'DDF']] as const) {
      expect(stages(scan('2026-05-08 23:27:00', 'SAMPLE HUB', 'Departed from facility', 'OIT'), scan('2026-05-07 16:05:00', '', wording, code)), wording)
        .toEqual([['exception', 'return'], ['exception', undefined]]);
    }
    // A return its sender gave up is not back with the sender.
    expect(stages(scan('2026-05-08 23:27:00', '', '【Sample Town】Return parcel already been abandoned .', 'DRS'))[0]?.[0]).toBe('exception');
    // The courier goes out again where it had been: JS Express's note between two rounds started no return.
    const [first, note] = [scan('2026-05-04 09:10:00', 'Sample Town', 'Out for Delivery', 'DIG'), scan('2026-05-05 02:27:00', '', 'Return to Sender', 'DRS')];
    expect(stages(scan('2026-05-08 10:30:00', 'Sample Town', 'Out for Delivery', 'DIG'), note, first))
      .toEqual([['out_for_delivery', undefined], ['exception', undefined], ['out_for_delivery', undefined]]);
    // From another place, or after the courier's own words, it stays the way back.
    expect(stages(scan('2026-05-08 10:30:00', 'Other Town', 'Out for Delivery', 'DIG'), note, first)[0]).toEqual(['exception', 'return']);
    expect(stages(scan('2026-05-08 10:30:00', 'Sample Town', 'Out for Delivery', 'DIG'), note, scan('2026-05-04 18:06:00', 'Sample Town', 'Return to Sender Processed', 'DRS'), first)[0])
      .toEqual(['exception', 'return']);
  });

  it("reads the driver's pickup from the parcelshop the parcel waited in as in transit", () => {
    const scan = (date: string, status: string, code: string) => ({ ...row(date, '', status), code });
    const result = parseJsExpress(withList([scan('2026-05-08 10:52:00', 'Picked up by the driver', 'OIT'),
      scan('2026-05-05 10:11:00', 'Placed in Parcelshop/Parcel locker', 'DOD')]), DELIVERED);
    expect(result).toMatchObject({ current_stage: 'in_transit', events: [{ stage: 'in_transit' }, { stage: 'ready_for_pickup' }] });
    // The map reads the driver's pickup as in transit wherever it comes, as JS Express's code for a parcel on its way does.
    expect(parseJsExpress(withList([scan('2026-05-05 10:11:00', 'Picked up by the driver', 'OIT')]), DELIVERED).current_stage).toBe('in_transit');
    expect(statusMap.stage('OIT', normalizeStatusWording('Picked up by the driver'))).toBe('in_transit');
  });

  it('shows its own status in Chinese in English, staged as the Chinese, and the map stages the English too', () => {
    const waiting = parseJsExpress(withList([row('2026-05-03 09:00:00', 'FR', '到达待取')]), DELIVERED);
    expect(waiting).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', last_status_text: 'Arrived, awaiting collection' });
    expect(waiting.events).toMatchObject([{ description: 'Arrived, awaiting collection', stage: 'ready_for_pickup', stage_source: 'carrier_map' }]);
    expect(statusMap.stage(null, normalizeStatusWording('Arrived, awaiting collection'))).toBe('ready_for_pickup');
    expect(statusMap.stage('OIT', normalizeStatusWording('Start on-site transportation and shipment'))).toBe('in_transit');
  });

  it.each(['Item delivery operation', '飞机进港，飞机进港（到达目的地）'])('reads the JS Express transit scan %s', (wording) => {
    const scan = { ...row('2026-05-03 09:00:00', '', wording), code: 'OIT' };
    const result = parseJsExpress(withList([scan]), DELIVERED);
    expect(result.events![0]).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
  });

  it('records the bracketed iMile self-pickup agreement as an intentional gap', () => {
    const wording = 'The delivery method has been confirmed with the recipient as 【self-pickup】.';
    const scan = { ...row('2026-05-03 09:00:00', '', wording), code: 'OIT' };
    const result = parseJsExpress(withList([scan]), DELIVERED);
    expect(result.events![0]).not.toHaveProperty('stage');
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: wording })).toMatchObject({ kind: 'intentional_gap' });
  });

  it("reads iMile's lines relayed without their centre: the airport receipt with its flight, and a booked re-delivery day", () => {
    const flight = 'Origin port warehouse receive，Flight Schedule ETD【HKG】2030-01-02 04:05:13, ETA【AMS】2030-01-03 06:08:36.';
    expect(jsExpressStage(flight, 'OIT')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: flight })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    const booked = 'NDR re-delivery audit confirmed,appointment date [2030-01-07]';
    const scan = { ...row('2030-01-03 09:40:00', '', booked), code: 'OIT' };
    const result = parseJsExpress(withList([scan]), DELIVERED);
    expect(result.events![0]).not.toHaveProperty('stage');
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: booked })).toMatchObject({ kind: 'intentional_gap' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: 'NDR re-delivery audit confirmed' })).toEqual({ kind: 'unknown' });
    // The day booked is the expected delivery, whatever earlier day the waybill still gives.
    const waybillDay = withList([scan]);
    (waybillDay as { data: { estimateArriveTime?: string }[] }).data[0]!.estimateArriveTime = '2030-01-01 12:00:00';
    expect(finishAdapterAnswer('js-express', parseJsExpress(waybillDay, DELIVERED))).toMatchObject({ expected_delivery: '2030-01-07' });
  });

  it("reads USPS's forwarding alert, which names its time, day and town, as the parcel going on", () => {
    const alert = 'Alert, Forwarded -> Your item was forwarded to a different address at 7:00 am on January 2, 2030 in SAMPLE TOWN, MA. '
      + 'This was because of forwarding instructions or because the address or ZIP Code on the label was incorrect.';
    expect(jsExpressMappedStage(alert)).toBe('in_transit');
    expect(statusMapAnswer({ carrier: 'js-express', description: alert })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(jsExpressMappedStage('Alert, Forwarded')).toBeUndefined();
  });

  it('reads its notice that the destination courier holds a parcel it could not deliver, whatever contacts follow, as an exception', () => {
    const notice = '交货异常，投递失败，逾期退回或销毁的具体费用以账单为准，麻烦让收件人联系当地，当地电话：邮箱：support@example.com';
    expect(jsExpressStage(notice, 'FFW')).toEqual({ stage: 'exception', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'FFW', description: notice })).toEqual({ kind: 'mapped', stage: 'exception' });
    const said = 'Delivery exception, failed. Fees per invoice. Recipient to contact local office, phone:+00 000/000';
    expect(jsExpressStage(said, 'FFW')).toEqual({ stage: 'exception', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'FFW', description: said })).toEqual({ kind: 'mapped', stage: 'exception' });
    // The same notice for a wrong or unknown address, under a code that settles nothing alone.
    const address = '收件人地址不详或有误，派送失败，逾期退回或销毁的具体费用以账单为准，麻烦让收件人联系下当地，当地电话：000';
    expect(jsExpressStage(address, 'DZW')).toEqual({ stage: 'exception', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'DZW', description: address })).toEqual({ kind: 'mapped', stage: 'exception' });
    const english = 'Address incomplete/incorrect, delivery failed. Fees per invoice. Recipient to contact local office, Phone:000/000';
    expect(jsExpressStage(english, 'DZW')).toEqual({ stage: 'exception', source: 'carrier_map' });
    const insufficient = 'The address is insufficient. Could you please ask the recipient to contact their local phone number:000';
    expect(jsExpressStage(insufficient, 'DDE')).toEqual({ stage: 'exception', source: 'carrier_map' });
  });

  it("reads USPS's status before its sentence about the item or the package by the status's own entry, and USPS's row between facilities", () => {
    const arrived = 'On the Way, Arrived at USPS Facility -> Your item arrived at our USPS facility in SAMPLE TOWN DISTRIBUTION CENTER '
      + 'on January 2, 2030 at 12:05 am. The item is currently in transit to the destination.';
    expect(jsExpressStage(arrived, 'OIT')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: arrived })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(jsExpressMappedStage('On the Way, Sample Status -> Your item is somewhere')).toBeUndefined();
    expect(jsExpressStage('In Transit to Next Facility', 'OIT')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    const onTime = 'On the Way, In Transit, Arriving On Time -> Your package is moving within the USPS network and is on track to be '
      + 'delivered by the expected delivery date. As of 12:05 am on January 2, 2030, it is currently in transit to the next facility.';
    expect(jsExpressStage(onTime, 'OIT')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: onTime })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // USPS's pickup for the last mile and its departure from the acceptance office, on the way.
    const departed = 'On the Way, Departed Post Office -> Your item has left our acceptance facility and is in transit to a sorting '
      + 'facility on January 2, 2030 at 5:07 pm in SAMPLE TOWN, ST 00000.';
    for (const description of ['USPS picked up item', departed]) {
      expect(jsExpressStage(description, 'OIT'), description).toEqual({ stage: 'in_transit', source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });

  it("reads the posts' IPS scans after their country, China Post's posting as on its way, and China Post's destination labels", () => {
    const rows: readonly (readonly [string, string, string])[] = [
      ['OIT', 'CHINA Posting of item', 'in_transit'],
      ['OIT', 'CHINA Receive item at origin country gateway', 'in_transit'],
      ['OCP', 'CHINA Send item to customs', 'customs'],
      ['OIT', 'CHINA Dispatch item to destination country', 'in_transit'],
      ['OIT', 'PHILIPPINES Receive at country of destination', 'in_transit'],
      ['OCP', 'PHILIPPINES Send item to customs', 'customs'],
      ['OCE', 'PHILIPPINES Returned from Customs (CUSTOMS STATUS: Import authorized, no taxes or duties to be paid, Amount: PhP0.00 )', 'in_transit'],
      ['OIT', 'PHILIPPINES Enroute to delivery office', 'in_transit'],
      ['DCF', '寄达地海关允许进口（无需缴税）', 'in_transit'],
    ];
    for (const [code, wording, stage] of rows) {
      expect(jsExpressStage(wording, code), wording).toEqual({ stage, source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'js-express', providerCode: code, description: wording }), wording).toEqual({ kind: 'mapped', stage });
    }
    // A name that is no country, or a country's code, does not stand for the office's country.
    expect(jsExpressMappedStage('SAMPLELAND Receive at country of destination')).toBeUndefined();
    expect(jsExpressMappedStage('CN Send item to customs')).toBeUndefined();
  });

  it('reads a delay notice under DIG, the code of the courier\'s round, as the parcel still on its way', () => {
    expect(jsExpressStage('DELIVERY MAY BE DELAYED DUE', 'DIG')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'DIG', description: 'DELIVERY MAY BE DELAYED DUE' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(jsExpressStage('OUT FOR DELIVERY', 'DIG')).toEqual({ stage: 'out_for_delivery', source: 'carrier_map' });
  });

  it("reads SpeedX's day-end delay, relayed under DDE, as the parcel still on its way", () => {
    expect(jsExpressStage('Delay in transit', 'DDE')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'DDE', description: 'Delay in transit' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it("reads iMile's run that never reached the parcel, relayed under DDE, and the parcel back at its station after it as still on its way", () => {
    const rows = [{ ...row('2026-05-03 18:05:00', 'Sample DS', '【Sample DS】 Back To DS.'), code: 'DDF' } as Row,
      { ...row('2026-05-03 18:00:00', 'Sample DS', 'Route not completed'), code: 'DDE' } as Row,
      { ...row('2026-05-03 09:36:00', 'Sample DS', 'Shipment out for delivery'), code: 'DIG' } as Row];
    const back = parseJsExpress(withList(rows), DELIVERED);
    expect(back).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(back.events?.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'out_for_delivery']);
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'DDE', description: 'Route not completed' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The station's return after a round that ended without that run is still the miss.
    const missed = parseJsExpress(withList([rows[0]!, rows[2]!]), DELIVERED);
    expect(missed.events?.map((event) => event.stage)).toEqual(['failed_attempt', 'out_for_delivery']);
  });

  it("reads a courier's round ending on a wrong address as a miss, and its hub storing the parcel then moves nothing", () => {
    const missed = parseJsExpress(withList([{ ...row('2026-05-03 11:40:00', 'Sample Hub', 'HUB Storage'), code: 'OIT' } as Row,
      { ...row('2026-05-03 11:40:00', 'Sample Hub', 'Wrong address'), code: 'DDE' } as Row,
      { ...row('2026-05-03 09:36:00', 'Sample Town', 'Out for Delivery'), code: 'DIG' } as Row]), DELIVERED);
    expect(missed).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', current_stage_source: 'carrier_map', last_status_text: 'HUB Storage' });
    expect(missed.events?.map((event) => event.stage)).toEqual([undefined, 'failed_attempt', 'out_for_delivery']);
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'DDE', description: 'Wrong address' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: 'HUB Storage' })).toMatchObject({ kind: 'intentional_gap' });
    // A record that the delivery instructions or the address changed moves nothing either.
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'DDE', description: 'Delivery instruction added or address updated' })).toMatchObject({ kind: 'intentional_gap' });
    expect(jsExpressStage('Delivery instruction added or address updated', 'DDE')).toBeNull();
  });

  it("reads USPS's address problem after its round as a missed delivery, and the return it starts as not yet back", () => {
    expect(jsExpressStage('Insufficient Address', 'DDE')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'DDE', description: 'Insufficient Address' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(jsExpressStage('Return to Sender', 'DRS')).toEqual({ stage: 'exception', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'DRS', description: 'Return to Sender' })).toEqual({ kind: 'mapped', stage: 'exception' });
    // iMile's centre receiving the returning parcel, as JS Express relays its return handling.
    expect(jsExpressStage('【AUT RDC】Shipment received.', 'DOP')).toEqual({ stage: 'exception', source: 'carrier_map' });
  });

  it("reads the recipient's refusal as a problem, in JS Express's notice whatever courier phone it gives and in the courier's round", () => {
    for (const [description, code] of [
      ['收件人拒收，投递失败，逾期退回或销毁的具体费用以账单为准，麻烦让收件人联系当地，当地电话：/', 'SJS'],
      ['收件人拒收，投递失败，逾期退回或销毁的具体费用以账单为准，麻烦让收件人联系当地，当地电话：0000000/000000，邮箱：courier@example.com', 'SJS'],
      ['refuse to accept', 'DDF'],
      ['Parcel Disposal', 'DDF'],
    ] as const) {
      expect(jsExpressStage(description, code), description).toEqual({ stage: 'exception', source: 'carrier_map' });
    }
  });

  it("reads USPS's unknown house number and its next-day redelivery as missed rounds, and the rows after its processed return as the way back", () => {
    for (const [code, description] of [['DDE', 'No Such Number'], ['OIT', 'Redelivery Scheduled for Next Business Day']] as const) {
      expect(jsExpressStage(description, code), description).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'js-express', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    }
    const missed = parseJsExpress(withList([{ ...row('2026-05-03 10:31:00', 'SAMPLE TOWN CA', 'Redelivery Scheduled for Next Business Day'), code: 'OIT' } as Row,
      { ...row('2026-05-03 10:02:00', 'SAMPLE TOWN CA', 'Out for Delivery'), code: 'DIG' } as Row]), DELIVERED);
    expect(missed).toMatchObject({ current_stage: 'failed_attempt', current_stage_source: 'carrier_map' });
    // USPS processes the return in the minute of the miss; its rounds after it take the parcel to the sender's address.
    const back = parseJsExpress(withList([
      { ...row('2026-05-05 10:31:00', 'SAMPLE TOWN CA', 'Redelivery Scheduled for Next Business Day'), code: 'OIT' } as Row,
      { ...row('2026-05-05 10:02:00', 'SAMPLE TOWN CA', 'Out for Delivery'), code: 'DIG' } as Row,
      { ...row('2026-05-04 06:26:00', 'SAMPLE CITY CA DISTRIBUTION CENTER', 'Arrived at USPS Facility'), code: 'OIT' } as Row,
      { ...row('2026-05-03 18:06:45', 'SAMPLE TOWN CA', 'No Such Number'), code: 'DDE' } as Row,
      { ...row('2026-05-03 18:06:00', 'SAMPLE TOWN CA', 'Return to Sender Processed'), code: 'DRS' } as Row,
      { ...row('2026-05-03 14:26:00', 'SAMPLE TOWN CA', 'Out for Delivery'), code: 'DIG' } as Row]), DELIVERED);
    expect(back.events!.map((event) => [event.stage, event.provider_leg])).toEqual([['exception', 'return'], ['exception', 'return'],
      ['exception', 'return'], ['exception', 'return'], ['exception', undefined], ['out_for_delivery', undefined]]);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception' });
  });

  it("reads Canada Post's scans with the town in front as Canada Post words them, at that town", () => {
    const parsed = parseJsExpress(withList([
      { ...row('2026-12-19 11:37:52', 'EXAMPLE FALLS,ON', 'EXAMPLE FALLS,Item arrived'), code: 'OIT' } as Row,
      { ...row('2026-12-19 07:27:05', 'SAMPLE TOWN,ON', 'SAMPLE TOWN,Item departed'), code: 'OIT' } as Row,
      { ...row('2026-12-19 07:23:00', '', '离开境外经转局'), code: 'OIT' } as Row,
      { ...row('2026-12-18 22:07:40', 'SAMPLE TOWN,ON', 'SAMPLE TOWN,Item in transit'), code: 'OIT' } as Row,
      { ...row('2026-12-18 07:55:50', 'SAMPLE TOWN,ON', 'SAMPLE TOWN,Item was released by Customs and is now with Canada Post for processing'), code: 'DCF' } as Row,
      { ...row('2026-12-17 20:01:10', 'SAMPLE TOWN,ON', 'SAMPLE TOWN,Item has arrived in Canada and will be presented for review'), code: 'OIT' } as Row,
    ]), DELIVERED);
    expect(parsed.events!.map((event) => [event.stage, event.stage_source, event.description, event.location])).toEqual([
      ['in_transit', 'carrier_map', 'Item arrived', 'EXAMPLE FALLS, ON'],
      ['in_transit', 'carrier_map', 'Item departed', 'SAMPLE TOWN, ON'],
      ['in_transit', 'carrier_map', 'Departed from a transit office abroad', undefined],
      ['in_transit', 'carrier_map', 'Item in transit', 'SAMPLE TOWN, ON'],
      ['in_transit', 'carrier_map', 'Item was released by Customs and is now with Canada Post for processing', 'SAMPLE TOWN, ON'],
      ['customs', 'carrier_map', 'Item has arrived in Canada and will be presented for review', 'SAMPLE TOWN, ON']]);
    // Another place's name in front, or no Canadian province, leaves the wording whole.
    for (const [address, wording] of [['SAMPLE TOWN,ON', 'Other Town,Item arrived'], ['SAMPLE TOWN,TX', 'SAMPLE TOWN,Item arrived']] as const) {
      expect(jsExpressScan(wording, address)).toEqual({ description: wording, location: address });
    }
  });

  it("reads SpeedX's new label as transit and a pickup the recipient missed as a missed round, whichever centre to contact", () => {
    for (const [description, stage] of [['Parcel Re-label', 'in_transit'],
      ["Your parcel's self-pickup failed. The driver has retrieved the parcel. If you have any questions, please contact 【】.", 'failed_attempt'],
      ["Your parcel's self-pickup failed. The driver has retrieved the parcel. If you have any questions, please contact 【Sample 1】.", 'failed_attempt']] as const) {
      expect(jsExpressStage(description, 'DDE'), description).toEqual({ stage, source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'DDE', description }), description).toEqual({ kind: 'mapped', stage });
    }
  });

  it("reads the clearance agent's receipt as transit once customs has released the parcel, and as customs before", () => {
    const received = { ...row('2026-05-03 10:20:00', 'JFK', 'Customs clearance agent received the shipment in destnation country.'), code: 'OCP' } as Row;
    const released = { ...row('2026-05-02 09:00:00', 'JFK', 'Released from customs: customs cleared.'), code: 'DCF' } as Row;
    expect(parseJsExpress(withList([received, released]), DELIVERED)).toMatchObject({ current_stage: 'in_transit', events: [{ stage: 'in_transit' }, { stage: 'in_transit' }] });
    expect(parseJsExpress(withList([received]), DELIVERED).current_stage).toBe('customs');
  });

  it("reads the clearance agent's wait at the cargo terminal as transit and its pickup as customs, and a call to the recipient as moving nothing", () => {
    for (const [code, description, stage] of [
      ['OIT', 'Arrived at export center', 'in_transit'], ['OIT', 'Exports Center Sorting and Packing', 'in_transit'], ['OIT', 'Arrived at Origin Port', 'in_transit'],
      ['OIT', 'The customs clearance agent is queuing up to pick up the goods', 'in_transit'],
      ['OIT', 'The customs clearance agent has picked up the goods', 'customs'],
      ['DCF', 'Released from customs: customs cleared.', 'in_transit'], ['OIT', 'Depart from the destination distribution center.', 'in_transit'],
      ['OIT', 'Accepted at USPS Facility', 'in_transit'], ['DOP', 'Enviado', 'in_transit'], ['OIT', 'Nuevo reparto', 'in_transit'], ['OIT', 'Almacenado temporalmente', 'exception'], ['OIT', 'Label creation', 'registered'],
      ['DDE', 'Incidencia en el reparto', 'exception'], ['DDE', 'Incidencia en el reparto.Dirección incorrecta', 'exception'], ['DDE', 'Incidencia en el reparto.No pudimos contactar contigo', 'failed_attempt'], ['DDE', 'Entrega dia siguiente por fecha de compromiso expirada', 'in_transit'], ['DDE', 'Disruptions', 'exception'], ['DRS', 'En devolución', 'exception'], ['OIT', 'Consignee Contacted', 'pending'],
      ['DZT', 'The recipient has selected a Packstation as the new delivery address.', 'pending'],
      ['OIT', 'There is a preferred location/neighbour for this item.', 'pending'],
      ['OIT', 'PREFERRED APM APPLIED', 'pending'], ['DZT', 'REDIRECT TO LOCKER', 'pending'], ['OIT', 'SCANNED AS PART OF SECURE PROCESS', 'in_transit'],
    ] as const) {
      expect(jsExpressStage(description, code), description).toEqual({ stage, source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'js-express', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage });
    }
  });

  it("reads Canada Post's records abroad, relayed after JS Express's own acceptance, and a transfer station as transit", () => {
    for (const description of [
      'International item mailed in originating country', 'International item processed in originating country',
      'International item has left originating country and is en route to Canada', '中转站转运中',
    ]) {
      expect(jsExpressStage(description, 'OIT'), description).toEqual({ stage: 'in_transit', source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });

  it("reads La Poste's transit scans to the second on UTC, and its office's scans and transport rows on Paris's clock", () => {
    const paris = (date: string, address: string, status: string) => ({ ...row(date, address, status), timeZone: '+01:00' });
    const rows = [paris('2026-01-15 12:35:51', 'EXEMPLE PDC1', 'Delivered'), paris('2026-01-15 03:27:00', 'EXEMPLE MF PPDC', 'Transport to delivery centre'),
      paris('2026-01-14 14:03:14', 'PITP EXEMPLE', 'Handled by local carrier'), paris('2026-01-13 07:40:30', 'ROISSY HUB BSCC PIC', 'Arrived at destination'),
      paris('2026-01-12 07:40:30', 'AMS', 'Arrived at destination')];
    expect(parseJsExpress(waybill(rows, { country: 'France' }), DELIVERED).events!.map((event) => event.time ?? event.local_time)).toEqual([
      '2026-01-15T12:35:51', '2026-01-15T03:27:00', '2026-01-14T14:03:14Z', '2026-01-13T07:40:30Z', '2026-01-12T07:40:30']);
    // The same rows as 17TRACK relays them.
    expect(jsExpressRowZones(rows.map(({ date, address, status }) => ({ local: String(date).replace(' ', 'T'), status: String(status), address: String(address) }))))
      .toEqual([null, null, 'UTC', 'UTC', null]);
  });

  it('reads the customs row at Kennedy, on the line to Canada, on UTC, seconds after the one at Mississauga', () => {
    const toronto = (date: string, address: string, status: string) => ({ ...row(date, address, status), timeZone: '-05:00' });
    const rows = [toronto('2026-01-15 19:26:05', 'KENNEDY', 'CLEARED CUSTOMS'), toronto('2026-01-15 14:26:00', 'MISSISSAUGA', 'ITEM WAS RELEASED BY CUSTOMS')];
    expect(parseJsExpress(waybill(rows, { country: 'Canada' }), DELIVERED).events!.map((event) => event.time ?? event.local_time))
      .toEqual(['2026-01-15T19:26:05Z', '2026-01-15T14:26:00']);
    expect(jsExpressRowZones(rows.map(({ date, address, status }) => ({ local: String(date).replace(' ', 'T'), status: String(status), address: String(address) }))))
      .toEqual(['UTC', null]);
  });

  it("reads the destination courier's sorting before its own scans, and GOFO France's departure relayed, as transit", () => {
    for (const description of [
      'Being processed at local sorting center', 'Sorting completed, awaiting transshipment', 'The package left sorting center',
    ]) {
      expect(jsExpressStage(description, 'OIT'), description).toEqual({ stage: 'in_transit', source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });

  it("reads a line partner's sorting centre in China whatever town it names, the export declaration, the flight, Yodel's depot and DHL's delivery base as transit", () => {
    for (const description of ['Parcel received at Sample Sorting Centre.', 'Parcel processed at Sample Town Sorting Centre.',
      'Parcel departure in Sample Sorting Centre.', 'Customs declaration completed', 'Parcel departure in Transit Facility, Parcel Departure',
      'Parcel is leaving Airport, Parcel Leaving Port', 'Parcel arrives at Airport, Parcel Arrival', 'DEPARTED DEPOT',
      'The shipment has been processed in the delivery base.']) {
      expect(jsExpressStage(description, 'OIT'), description).toEqual({ stage: 'in_transit', source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(jsExpressMappedStage('Parcel received at the Sample Sorting Centre today')).toBeUndefined();
  });

  it('reads the last mile of its lines, an exchange office and customs releases as transit, whichever receipt they word', () => {
    for (const [code, description] of [
      ['OIT', 'Parcel received by JFK01.'], ['OIT', 'Parcel departed from Facility.'], ['OIT', 'In transit - departure'],
      ['OIT', 'Taken over by the delivery agent'], ['DOP', 'Received by the delivery company - (A-SCAN)'], ['OIT', 'Pick-up Point delivery requested'],
      ['OIT', 'Handled by local carrier'], ['OIT', 'Transport to delivery centre'], ['OIT', 'At delivery centre'],
      ['OIT', 'Office of exchange pre-alert/posting'], ['OIT', 'Received at office of exchange'], ['OIT', 'Departed from office of exchange'],
      ['OIT', 'Parcel received'], ['OIT', 'The shipment was prepared for onward transport.'], ['DCF', 'CLEARED CUSTOMS'],
      ['OIT', 'Picked up'], ['OIT', 'Arrived at FedEx hub'], ['OIT', 'At FedEx origin facility'],
      ['OIT', 'Departed FedEx hub'], ['OIT', 'At local FedEx facility'], ['DCF', 'International shipment release - Export'],
      ['DCF', 'International shipment release - Import'],
    ] as const) {
      expect(jsExpressStage(description, code), description).toEqual({ stage: 'in_transit', source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'js-express', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // FedEx's round comes under the code of a parcel waiting for collection.
    expect(jsExpressStage('On FedEx vehicle for delivery', 'DOD')).toEqual({ stage: 'out_for_delivery', source: 'carrier_map' });
    // Under a code that settles the stage, the code reads a bare pickup or receipt.
    expect(jsExpressStage('Picked up', 'OPU')).toEqual({ stage: 'accepted', source: 'carrier_map' });
    expect(jsExpressStage('Parcel received', 'DSD')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(jsExpressMappedStage('Parcel received by the recipient')).toBeUndefined();
  });

  it("reads its line to Thailand and China Post's notices between two centres as transit, in English", () => {
    for (const [description, english] of [
      ['[中通国际广州快递仓]进行处理：订单已操作入库', 'Received at the Guangzhou warehouse'],
      ['[中国]进行集包操作', 'Consolidated with other parcels in China'],
      ['已完成装柜发往泰国，预计6-8天到曼谷分拨仓卸柜分拣', 'Loaded into a container for Thailand, expected at the Bangkok sorting warehouse in 6 to 8 days'],
      ['国际运输环节中', 'In international transport'],
      ['您的邮件正途经【示例市】', 'Passing through'],
      ['预计【1月14日】到达【示例市】，两地距离100km，将在【1月14日上午】更新邮件状态，请您放心。', 'Expected to arrive at the next stop on January 14'],
    ] as const) {
      expect(jsExpressStage(description, 'OIT'), description).toEqual({ stage: 'in_transit', source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(jsExpressShownEnglish(description), description).toBe(english);
    }
  });

  it("reads FedEx's status between its facilities on the line it delivers", () => {
    expect(jsExpressStage('On the way', 'OIT')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: 'On the way' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it("reads China Post's express item arriving at a centre, slogan and all, as its mail arriving", () => {
    const arrived = '快件到达【示例集散中心】，该处理中心已实现光伏绿色能源供电，绿色邮政，绿动未来！';
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: arrived })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: '快件离开【示例集散中心】' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it("shows China Post's English for its domestic scans the tracker relays, and takes over the rows stored in Chinese", () => {
    const { events } = parseJsExpress(withList([
      row('2026-01-03 09:00:00', '', '航空公司启运'),
      row('2026-01-02 20:00:05', '示例市 00000001', '邮件到达【示例集散中心】'),
      row('2026-01-02 20:00:00', '示例市', '快件到达【示例集散中心】，该处理中心已实现光伏绿色能源供电，绿色邮政，绿动未来！'),
      row('2026-01-02 10:00:00', '示例市', '邮件离开【示例中心】，正在发往下一站'),
      row('2026-01-02 09:00:00', '示例市', '送交出口海关'),
      row('2026-01-01 09:00:00', '', '货物电子信息已经收到'),
    ]), DELIVERED);
    expect(events!.map((event) => [event.description, event.location, event.stage])).toEqual([
      ['Airline departure', undefined, 'in_transit'],
      ['Arrival', '示例市 00000001', 'in_transit'],
      ['Arrival', '示例市', 'in_transit'],
      ['Departed for the next stop', '示例市', 'in_transit'],
      ['Presented to export customs', '示例市', 'customs'],
      ['货物电子信息已经收到', undefined, undefined],
    ]);
    // The Chinese, which names the office, stays beside the English.
    expect(events!.map((event) => event.original_description)).toEqual([undefined, '邮件到达【示例集散中心】',
      '快件到达【示例集散中心】，该处理中心已实现光伏绿色能源供电，绿色邮政，绿动未来！', '邮件离开【示例中心】，正在发往下一站', undefined, undefined]);
    const policy = sameInstantIdentityPolicy('js-express', { supportsScanMatching: true });
    const departure = { stage: 'in_transit', description: 'Departed for the next stop', location: '示例市', providerCode: 'OIT' };
    expect(policy?.matches?.(departure, { ...departure, description: '邮件离开【示例中心】，正在发往下一站' })).toBe(true);
    expect(policy?.matches?.(departure, { ...departure, description: '邮件离开【示例中心】，正在发往下一站', location: '别的市' })).toBe(false);
    expect(policy?.matches?.(departure, { ...departure, description: '邮件到达【示例中心】' })).toBe(false);
    // Across the two feeds, a row stored in Chinese from one is taken over by the other's English, and the English
    // rows take over each other.
    const arrival = { ...departure, description: 'Arrival', location: '示例市 00000001' };
    for (const description of ['快件到达【示例集散中心】，示例口号！', '邮件到达【示例集散中心】', 'Arrival']) {
      expect(policy?.matches?.(arrival, { ...arrival, description, location: '示例市' }), description).toBe(true);
      expect(policy?.matches?.({ ...arrival, location: '示例市' }, { ...arrival, description }), description).toBe(true);
    }
    expect(policy?.matches?.(arrival, { ...arrival, description: '邮件离开【示例集散中心】', location: '示例市' })).toBe(false);
  });

  it("reads China Post's flight landing between the airline's departures as the journey", () => {
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: '飞机进港' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(jsExpressStage('飞机进港', 'OIT')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
  });

  it("reads iMile's scans as its destination courier by iMile's sentences, whichever centres they name", () => {
    for (const [wording, stage] of [
      ['【iMile Sample DC Center】Received.', 'in_transit'],
      ['【iMile Sample DC Center】Parcel shipped to【Sample01】.', 'in_transit'],
      ['【Other Hub】Parcel shipped to【Other02】.', 'in_transit'],
      ['【Other Hub】Shipment dispatched.', 'in_transit'],
      ['【Sample DS】Shipment out for delivery.', 'out_for_delivery'],
      ['【Sample DS】Delivered.', 'delivered'],
    ] as const) {
      expect(jsExpressMappedStage(wording), wording).toBe(stage);
      expect(statusMapAnswer({ carrier: 'js-express', description: wording }), wording).toEqual({ kind: 'mapped', stage });
    }
    // iMile's delivery is staged without who took the parcel.
    expect(jsExpressScan('【Sample DS】Delivered, Receiver Type:【Self or family】.', 'Sample DS').description).toBe('【Sample DS】Delivered.');
    // Only a wording that opens with a centre's name in 【】 is iMile's; a scan that moves nothing has no stage.
    expect(jsExpressMappedStage('Parcel shipped to【Sample01】.')).toBeUndefined();
    expect(jsExpressMappedStage('【Sample Hub】Inventory count scan.')).toBeUndefined();
  });

  it("reads J&T UK's scans by their entries, whichever district, sites, courier and phone they name", () => {
    for (const wording of [
      '【Greater Exampletown】【EXA999】Your J&T Courier Sam Example Picked up。If there is any excption or complaint, please contact the network: 0000 000 0000',
      '【Exampleshire】【EXA001】Your J&T Courier Picked up。If there is any exception or complaint, please contact the network：00000000000',
      '【Greater Exampletown】Departed【EXA999】Shipped for【Exampletown Depot】',
      '【Greater Exampletown】Departed【Exampletown Depot】Shipped for【Sampleton HUB】',
      '【Greater Exampletown】Arrival【Exampletown Depot】',
    ]) {
      expect(jsExpressStage(wording, 'OIT'), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: wording }), wording).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // The pickup's entry stands for its courier and phone, not for another step the courier takes.
    expect(jsExpressMappedStage('【Greater Exampletown】【EXA999】Your J&T Courier Sam Example Delivering。If there is any excption or complaint, please contact the network: 0000'))
      .toBeUndefined();
  });

  it("reads J&T Express Germany's German scans by their entries, whichever district and sites they name", () => {
    for (const wording of [
      '【Sample District】【Sample000】Ihr Sendung wurde abgeholt.',
      '【Sample District】Die Sendung hat【Sample000】verlassen. Weiterversand nach【Sample HUB】',
      '【Other District】Die Sendung hat【Sample HUB】verlassen. Weiterversand nach【SMP001】',
      '【Other District】Die Sendung ist bei【Sample HUB】 angekommen.',
      '【Sample, Stadt】Die Sendung ist bei【SMP001】 angekommen.',
    ]) {
      expect(jsExpressMappedStage(wording), wording).toBe('in_transit');
      expect(jsExpressStage(wording, 'OIT'), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: wording }), wording).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // The places are dropped only from a wording that opens with one; the sentence itself must match.
    expect(jsExpressMappedStage('Die Sendung ist bei【Sample HUB】 angekommen.')).toBeUndefined();
    expect(jsExpressMappedStage('【Sample District】Die Sendung wurde umgeleitet.')).toBeUndefined();
    // Its return to a hub, named in square brackets, under the return code: the parcel goes back.
    expect(jsExpressStage('Ihre Sendung ist zu [Sample HUB] zurückgekehrt.', 'DRS')).toEqual({ stage: 'exception', source: 'carrier_map' });
    expect(parseJsExpress(withList([{ ...row('2026-05-07 16:05:00', '', 'Ihre Sendung ist zu [Sample HUB] zurückgekehrt.'), code: 'DRS' } as Row]), DELIVERED).events![0]!.return_state).toBe('under_way');
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'DRS', description: 'Ihre Sendung ist zu [Other HUB] zurückgekehrt.' }))
      .toEqual({ kind: 'mapped', stage: 'exception' });
    expect(jsExpressMappedStage('Ihre Sendung ist zu Sample HUB zurückgekehrt.')).toBeUndefined();
    // The same words at a delivering depot, named by its code, are the parcel there, about to go out.
    for (const site of ['C.BAW000', 'NRW000']) {
      const wording = `Ihre Sendung ist zu [${site}] zurückgekehrt.`;
      expect(jsExpressStage(wording, 'DRS'), site).toEqual({ stage: 'in_transit', source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'DRS', description: wording }), site).toMatchObject({ kind: 'intentional_gap' });
    }
    expect(scanTemplate('js-express', { providerCode: 'DRS', description: 'Ihre Sendung ist zu [C.BAW000] zurückgekehrt.', stage: 'failed_attempt' })?.id).toBe('returned_to_depot');
    expect(scanTemplate('js-express', { providerCode: 'DDF', description: '【Sample District】[C.BAW000] [address not found]', stage: 'failed_attempt' })?.id).toBe('wrong_address');
    // Its record of the return at a site, whose names in 【】 follow the opening words.
    expect(jsExpressStage('Die Rücksendung wurde bei 【Sample District】【Sample HUB】 erfasst.', 'DRS')).toEqual({ stage: 'exception', source: 'carrier_map' });
  });

  it("reads J&T Express Germany's parcel at its delivering depot by the scan before it", () => {
    const scan = (date: string, address: string, status: string, code = 'OIT') => ({ ...row(date, address, status), code });
    const round = 'Die Sendung von 【Sample GmbH】 in 【Sample District】 ist unterwegs zur Zustellung.';
    const depot = 'Ihre Sendung ist zu [C.BAW000] zurückgekehrt.';
    const history = [
      scan('2026-11-09 13:30:00', 'Sample HUB', 'Ihre Sendung ist zu [Sample HUB] zurückgekehrt.', 'DRS'),
      scan('2026-11-07 14:10:00', 'C.BAW000', depot, 'DRS'),
      scan('2026-11-07 13:40:00', 'C.BAW000', depot, 'DRS'),
      scan('2026-11-07 07:58:24', 'C.BAW000', round, 'DIG'),
      scan('2026-11-06 05:10:00', 'C.BAW000', depot, 'DRS'),
      scan('2026-11-05 07:53:00', 'Sample HUB', '【Sample District】Die Sendung ist bei【Sample HUB】 angekommen.'),
    ];
    const stages = (rows: Row[]) => parseJsExpress(withList(rows), DELIVERED).events!.map((event) => [event.stage, event.stage_source]);
    expect(stages(history)).toEqual([
      ['exception', 'carrier_map'], ['failed_attempt', 'none'], ['failed_attempt', 'carrier_map'], ['out_for_delivery', 'carrier_map'],
      ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'],
    ]);
    expect(parseJsExpress(withList(history.slice(1)), DELIVERED).current_stage).toBe('failed_attempt');
    expect(parseJsExpress(withList(history.slice(4)), DELIVERED).current_stage).toBe('in_transit');
  });

  it("dates J&T Express Germany's rows by the offset they state, on Berlin's clock, and other rows as before", () => {
    const stated = (date: string, address: string, status: string, timeZone: string, code = 'OIT') => ({ ...row(date, address, status), timeZone, code });
    const result = parseJsExpress(waybill([
      stated('2026-11-04 12:17:18', 'SMP001', 'Ihr Paket wurde erfolgreich zugestellt. Die Zustellart ist 【Sample】 .', '-01:00', 'DSD'),
      stated('2026-11-04 05:58:24', 'SMP001', 'Die Sendung von 【Sample GmbH】 in 【Sample District】 ist unterwegs zur Zustellung.', '-01:00', 'DIG'),
      stated('2026-11-04 05:53:00', 'Sample HUB', '【Sample District】Die Sendung ist bei【Sample HUB】 angekommen.', '-01:00'),
      stated('2026-11-03 09:46:00', 'Sample Town', 'Delivery to local courier', '+01:00'),
      stated('2026-11-02 14:30:00', 'AMS', 'Item Flight landing', '+01:00'),
      stated('2026-10-30 17:52:27', '', 'Die Auftragsdaten für diese Sendung wurden elektronisch an J&T Express übermittelt', '-01:00'),
      stated('2026-10-30 16:59:57', 'Sample Center', 'Item has been collected', '+08:00', 'OPU'),
    ], { country: 'Germany' }), DELIVERED);
    expect(result.events?.map((event) => event.time ?? event.local_time)).toEqual([
      '2026-11-04T14:17:18+01:00', '2026-11-04T07:58:24+01:00', '2026-11-04T07:53:00+01:00',
      '2026-11-03T09:46:00', '2026-11-02T14:30:00', '2026-10-30T19:52:27+01:00', '2026-10-30T16:59:57',
    ]);
    // The instant the stated offset gives, which J&T Express Germany's own tracker gives too.
    expect(Date.parse(result.events![0]!.time!)).toBe(Date.parse('2026-11-04T12:17:18-01:00'));
    expect(result).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-11-04T14:17:18+01:00', last_update: '2026-11-04T14:17:18+01:00' });
    // A missed round, the parcel back at a depot or hub and the record of its return state that offset too.
    const back = parseJsExpress(waybill([
      stated('2026-11-05 09:31:01', 'Sample HUB', 'Die Rücksendung wurde bei 【Sample District】【Sample HUB】 erfasst.', '-01:00', 'DRS'),
      stated('2026-11-05 02:16:04', 'Sample HUB', 'Ihre Sendung ist zu [Sample HUB] zurückgekehrt.', '-01:00', 'DRS'),
      stated('2026-11-04 13:16:16', 'C.SMP001', 'Ihre Sendung ist zu [C.SMP001] zurückgekehrt.', '-01:00', 'DRS'),
      stated('2026-11-04 10:09:01', 'C.SMP001', '【Sample District】[C.SMP001] [address not found]', '-01:00', 'DDF'),
    ], { country: 'Germany' }), DELIVERED);
    expect(back.events?.map((event) => event.time)).toEqual(['2026-11-05T11:31:01+01:00', '2026-11-05T04:16:04+01:00', '2026-11-04T15:16:16+01:00', '2026-11-04T12:09:01+01:00']);
    // iMile's rows open with a centre in 【】 too, in English: they keep their wall clock whatever offset they state.
    const imile = parseJsExpress(waybill([stated('2026-11-04 12:00:00', 'Sample DS', '【Sample DS】Arrived.', '-01:00')], { country: 'Germany' }), DELIVERED);
    expect(imile.events?.[0]).toMatchObject({ local_time: '2026-11-04T12:00:00' });
    // A J&T sentence without an offset keeps its wall clock.
    const unstated = parseJsExpress(waybill([stated('2026-11-04 12:00:00', 'SMP001', '【Sample District】Die Sendung ist bei【Sample HUB】 angekommen.', '')], { country: 'Germany' }), DELIVERED);
    expect(unstated.events?.[0]).toMatchObject({ local_time: '2026-11-04T12:00:00' });
  });

  it("dates DHL Paket's rows without a place on Germany's clock, its notice before the flight included, whatever offset they carry", () => {
    const stated = (date: string, address: string, status: string, timeZone: string, code = 'OIT') => ({ ...row(date, address, status), timeZone, code });
    const result = parseJsExpress(waybill([
      stated('2026-11-06 05:10:00', 'AMS', 'Item Flight landing', '+01:00'),
      stated('2026-11-04 03:20:00', '', 'The shipment is in transit to DHL', '+08:00'),
      stated('2026-11-04 02:41:16', 'Sample Center', 'Item outbound in sorting center.', '+08:00'),
      stated('2026-11-03 20:35:00', '', 'A preferred location was designated as a reception option for this shipment.', '+08:00'),
      stated('2026-11-03 20:05:00', '', 'The instruction data for this shipment have been provided by the sender to DHL electronically', '+08:00'),
    ], { country: 'Germany' }), DELIVERED);
    const time = (wording: string) => result.events?.find((event) => event.description?.startsWith(wording))?.time;
    expect(time('The instruction data')).toBe('2026-11-03T20:05:00+01:00');
    expect(time('A preferred location')).toBe('2026-11-03T20:35:00+01:00');
    expect(time('The shipment is in transit to DHL')).toBe('2026-11-04T03:20:00+01:00');
  });

  it("names the neighbour J&T Express Germany's delivery left the parcel with, and stages it without them", () => {
    const wording = 'Ihr Paket wurde erfolgreich zugestellt. Die Zustellart ist 【Nachbar】 . Der Name des Nachbarn ist 【SAMPLE】.';
    const result = parseJsExpress(withList([{ ...row('2026-11-04 12:17:18', 'SMP001', wording), code: 'DSD' } as Row,
      row('2026-11-03 09:46:00', 'Sample Town', 'Delivery to local courier')]), DELIVERED);
    expect(result).toMatchObject({ current_stage: 'delivered', signed_by: 'SAMPLE', events: [{ description: wording, stage: 'delivered' }, {}] });
    expect(jsExpressScan(wording, 'SMP001').description).toBe('Ihr Paket wurde erfolgreich zugestellt. Die Zustellart ist 【Nachbar】 .');
  });

  it("dates Micro Express's copied rows on UTC, whatever their place, and maps them", () => {
    const stated = (date: string, address: string, status: string, timeZone: string, code = 'OIT') => ({ ...row(date, address, status), timeZone, code });
    const result = parseJsExpress(waybill([
      stated('2026-11-23 03:33:55', 'Sample Suburb(VIC)', 'Item processed by local courier at sorting facility', '+08:00'),
      stated('2026-11-23 03:32:55', 'Sample Suburb(VIC)', 'Item has been received by local delivery depot', '+08:00'),
      stated('2026-11-18 10:05:28', 'MEL', 'Delivery to local courier', '+10:00'),
      stated('2026-11-12 13:38:20', '', 'Order Creation, order submitted, pending to receive.', '+08:00'),
    ], { country: 'Australia' }), DELIVERED);
    // Micro Express's own tracker gives the same scans at 14:33:55 and 14:32:55 in Melbourne.
    expect(result.events?.map((event) => event.time ?? event.local_time)).toEqual([
      '2026-11-23T03:33:55Z', '2026-11-23T03:32:55Z', '2026-11-18T10:05:28', '2026-11-12T13:38:20Z',
    ]);
    expect(result.events?.map((event) => [event.stage, event.stage_source])).toEqual([
      ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'], ['registered', 'carrier_map'],
    ]);
  });

  it("dates Emile's scans on Toronto's clock, whatever depot they name, in a history holding Emile's own steps", () => {
    // Emile's feed states Toronto's offset for each scan: on Vancouver's clock, a round in Victoria came after the lookup.
    const rows = [
      row('2026-12-08 13:08:39', 'Victoria', 'OUT FOR DELIVERY'),
      row('2026-12-08 13:08:14', 'Victoria', 'OUTBOUND SCANNED'),
      row('2026-12-06 23:23:25', 'Calgary', 'ORDER SORTED'),
      row('2026-12-06 22:32:57', '', 'TASK ASSIGNED'),
      row('2026-12-06 17:41:18', 'Vancouver', 'ARRIVE TRANSITHUB'),
      // JS Express's own rows keep their handling.
      { ...row('2026-12-06 19:24:39', 'YVR', 'Delivery to local courier'), timeZone: '-08:00' },
      row('2026-12-01 10:00:00', 'Shenzhen General Warehouse-Operation Center', 'Item has been collected'),
    ];
    const result = parseJsExpress(waybill(rows), DELIVERED);
    expect(result.events?.map((event) => event.time ?? event.local_time)).toEqual([
      '2026-12-08T13:08:39-05:00', '2026-12-08T13:08:14-05:00', '2026-12-06T23:23:25-05:00', '2026-12-06T22:32:57-05:00',
      '2026-12-06T17:41:18-05:00', '2026-12-06T19:24:39', '2026-12-01T10:00:00+08:00',
    ]);
    expect(jsExpressRowZones(rows.map(({ date, address, status }) => ({ local: String(date), address: String(address), status: String(status) }))))
      .toEqual(['America/Toronto', 'America/Toronto', 'America/Toronto', 'America/Toronto', 'America/Toronto', null, 'Asia/Shanghai']);
    // Toronto's summer offset.
    const summer = parseJsExpress(waybill([row('2026-07-08 13:08:39', 'Victoria', 'OUT FOR DELIVERY'),
      row('2026-07-08 09:00:00', 'Victoria', 'OUTBOUND SCANNED')]), DELIVERED);
    expect(summer.events?.map((event) => event.time)).toEqual(['2026-07-08T13:08:39-04:00', '2026-07-08T09:00:00-04:00']);
    // Without Emile's own steps, the same capitals keep the wall clock of their town.
    const other = parseJsExpress(waybill([row('2026-12-08 13:08:39', 'Victoria', 'OUT FOR DELIVERY')]), DELIVERED);
    expect(other.events?.[0]).toMatchObject({ local_time: '2026-12-08T13:08:39' });
    expect(other.events?.[0]).not.toHaveProperty('time');
  });

  it("reads a destination post's rows as JS Express relays them, its collection point as waiting for pickup", () => {
    const waiting = parseJsExpress(withList([
      row('2026-05-06 08:00:00', 'Array', 'Item arrival at collection point for pick-up'),
      row('2026-05-05 13:00:00', 'Sample Town', 'Not Delivered - Addressee not present- Message left'),
      row('2026-05-05 12:00:00', 'Array', 'Arrival distribution office'),
      row('2026-05-03 11:00:00', 'Array', 'Arrival from abroad'),
      row('2026-05-01 22:00:00', 'Array', 'Departure to country of destination'),
      row('2026-05-01 20:00:00', 'Sample Hub', 'Package scanned at carrier facility'),
    ]), DELIVERED);
    expect(waiting).toMatchObject({ current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map' });
    expect(waiting.events?.map((event) => [event.stage, event.stage_source, event.location])).toEqual([
      ['ready_for_pickup', 'carrier_map', undefined], ['failed_attempt', 'carrier_map', 'Sample Town'], ['in_transit', 'carrier_map', undefined],
      ['in_transit', 'carrier_map', undefined], ['in_transit', 'carrier_map', undefined], ['in_transit', 'carrier_map', 'Sample Hub']]);
    // A partner's record of the data, filed with JS Express's order notice, moves nothing.
    const recorded = parseJsExpress(withList([row('2026-05-01 16:38:20', 'Sample Hub', 'Processed'),
      row('2026-05-01 16:38:19', 'Sample Hub', 'Shipment Data Uploaded'), row('2026-05-01 09:00:00', 'Sample Center', 'Item has been collected')]), DELIVERED);
    expect(recorded).toMatchObject({ current_stage: 'accepted', last_status_text: 'Processed' });
    // Filed between the order's notice and the collection, the record keeps the order's stage: no move before the
    // collection.
    const filed = parseJsExpress(withList([row('2026-05-02 01:58:29', 'Sample Center', 'Item has been collected'),
      row('2026-05-01 19:09:22', 'Sample Hub', 'Processed'), row('2026-05-01 19:09:21', 'Sample Hub', 'Shipment Data Uploaded'),
      { ...row('2026-05-01 02:30:18', 'Sample Center', 'Electronic notification of order creation received.'), code: 'OIR' } as Row]), DELIVERED);
    expect(filed.events?.map((event) => [event.stage, event.stage_source])).toEqual([
      ['accepted', 'carrier_map'], ['registered', 'none'], ['registered', 'none'], ['registered', 'carrier_map']]);
  });

  it("keeps the stage the parcel had by its instant on a row filed for the destination courier, listed under the collection it follows", () => {
    const stated = (date: string, address: string, status: string, timeZone: string, code = 'OIT') => ({ ...row(date, address, status), timeZone, code });
    // The tracker orders by wall clock: 18:24 +01:00 comes a minute after 01:23 +08:00 the next day, and sits under it.
    const result = parseJsExpress(waybill([
      stated('2026-05-03 03:55:12', 'Dongguan General Warehouse-Operation Center', 'Item outbound in sorting center.', '+08:00'),
      stated('2026-05-03 01:23:28', 'Dongguan General Warehouse-Operation Center', 'Item inbound in sorting center.', '+08:00'),
      stated('2026-05-03 01:13:28', 'Dongguan General Warehouse-Operation Center', 'Item has been collected', '+08:00', 'OPU'),
      { ...stated('2026-05-02 18:24:37', '', 'Shipment not yet received or processed', '+01:00'), is_add: 1 },
      stated('2026-05-01 18:17:43', 'Dongguan General Warehouse-Operation Center', 'Electronic notification of order creation received.', '+08:00', 'OIR'),
    ], { country: 'Netherlands' }), DELIVERED);
    expect(result.events?.map((event) => [event.stage, event.stage_source])).toEqual([
      ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'], ['accepted', 'carrier_map'], ['in_transit', 'none'], ['registered', 'carrier_map']]);
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    // Filed before any scan, it keeps the order's stage.
    const early = parseJsExpress(waybill([
      stated('2026-05-03 01:13:28', 'Dongguan General Warehouse-Operation Center', 'Item has been collected', '+08:00', 'OPU'),
      { ...stated('2026-05-02 08:24:37', '', 'Shipment not yet received or processed', '+01:00'), is_add: 1 },
      stated('2026-05-01 18:17:43', 'Dongguan General Warehouse-Operation Center', 'Electronic notification of order creation received.', '+08:00', 'OIR'),
    ], { country: 'Netherlands' }), DELIVERED);
    expect(early.events?.map((event) => [event.stage, event.stage_source])).toEqual([['accepted', 'carrier_map'], ['registered', 'none'], ['registered', 'carrier_map']]);
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: 'Shipment not yet received or processed' })).toMatchObject({ kind: 'intentional_gap' });
  });

  it("dates Landmark Global's record of the data at Liège Airport on Belgium's clock, a minute after the sorting centre's scan it follows", () => {
    // The tracker orders by wall clock: 18:24 in Belgium comes a minute after 01:23 in China the next day, and sits under it.
    const result = parseJsExpress(withList([
      row('2026-11-03 03:55:12', 'Dongguan General Warehouse-Operation Center', 'Item outbound in sorting center.'),
      row('2026-11-03 01:23:28', 'Dongguan General Warehouse-Operation Center', 'Item inbound in sorting center.'),
      row('2026-11-03 01:13:28', 'Dongguan General Warehouse-Operation Center', 'Item has been collected'),
      row('2026-11-02 18:24:38', 'Grace-Hollogne', 'Processed'), row('2026-11-02 18:24:37', 'Grace-Hollogne', 'Shipment Data Uploaded'),
      { ...row('2026-11-01 02:30:18', 'Sample Center', 'Electronic notification of order creation received.'), code: 'OIR' } as Row,
    ]), DELIVERED);
    // The record moves nothing: it keeps the stage the parcel had by its instant.
    expect(result.events?.slice(0, 5).map((event) => [event.time, event.stage, event.stage_source])).toEqual([
      ['2026-11-03T03:55:12+08:00', 'in_transit', 'carrier_map'], ['2026-11-03T01:23:28+08:00', 'in_transit', 'carrier_map'],
      ['2026-11-03T01:13:28+08:00', 'accepted', 'carrier_map'],
      ['2026-11-02T18:24:38+01:00', 'in_transit', 'none'], ['2026-11-02T18:24:37+01:00', 'in_transit', 'none']]);
    // Another partner's record at another hub, and Landmark's other scans, keep their wall clock.
    for (const [place, wording] of [['Sample Hub', 'Shipment Data Uploaded'], ['Grace-Hollogne', 'Package scanned at carrier facility']] as const) {
      const [event] = parseJsExpress(withList([row('2026-11-02 18:24:37', place, wording)]), DELIVERED).events!;
      expect(event).toMatchObject({ local_time: '2026-11-02T18:24:37' });
      expect(event).not.toHaveProperty('time');
    }
  });

  it("keeps the stage of the scan before it on the depot's receipt, a missed delivery's included, without a source of its own", () => {
    const coded = (date: string, status: string, code: string) => ({ ...row(date, 'Sample Depot', status), timeZone: '+01:00', code }) as Row;
    const rows = [
      coded('2026-11-06 18:21:54', 'RECEIVED AT LOCAL DEPOT', 'OIT'),
      coded('2026-11-06 13:25:48', 'DELIVERY ATTEMPTED: 3RD DELIVERY ATTEMPT', 'DDE'),
      coded('2026-11-06 08:30:04', 'OUT FOR DELIVERY', 'DIG'),
      coded('2026-11-06 08:26:27', 'RECEIVED AT LOCAL DEPOT', 'OIT'),
      coded('2026-11-05 19:44:55', 'RECEIVED AT LOCAL DEPOT', 'OIT'),
      coded('2026-11-05 12:25:08', 'DELIVERY ATTEMPTED: 2ND DELIVERY ATTEMPT', 'DDF'),
      coded('2026-11-05 08:05:17', 'OUT FOR DELIVERY', 'DIG'),
      coded('2026-11-05 08:00:44', 'RECEIVED AT LOCAL DEPOT', 'OIT'),
      coded('2026-11-04 21:10:00', 'DEPARTED FROM DEPOT', 'OIT'),
    ];
    const result = parseJsExpress(waybill(rows, { country: 'Germany' }), DELIVERED);
    expect(result.events?.map((event) => [event.stage, event.stage_source])).toEqual([
      ['failed_attempt', 'none'], ['failed_attempt', 'carrier_map'], ['out_for_delivery', 'carrier_map'], ['failed_attempt', 'none'],
      ['failed_attempt', 'none'], ['failed_attempt', 'carrier_map'], ['out_for_delivery', 'carrier_map'], ['in_transit', 'none'],
      ['in_transit', 'carrier_map'],
    ]);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', current_stage_source: 'carrier_map', last_status_text: 'RECEIVED AT LOCAL DEPOT' });
    // The map declares the receipt a notice, so a replay restages a stored row on the scan before it.
    const answer = statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: 'RECEIVED AT LOCAL DEPOT' });
    expect(answer.kind).toBe('intentional_gap');
    expect(answer.kind === 'intentional_gap' && answer.note).toContain('keeps the stage of the scan before it');
    // The recipient's redirect after the third miss moves the parcel on, and a receipt after it is the depot's again.
    const redirected = parseJsExpress(waybill([coded('2026-11-07 09:30:00', 'RECEIVED AT LOCAL DEPOT', 'OIT'),
      coded('2026-11-07 08:08:48', "SHIPMENT REDIRECTED: ON CONSIGNEE'S REQUEST", 'OIT'), coded('2026-11-07 08:08:04', 'RECEIVED AT LOCAL DEPOT', 'OIT'),
      ...rows], { country: 'Germany' }), DELIVERED);
    expect(redirected.events?.slice(0, 3).map((event) => [event.stage, event.stage_source])).toEqual([
      ['in_transit', 'none'], ['in_transit', 'carrier_map'], ['failed_attempt', 'none']]);
    expect(redirected).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    // USPS's reminder to book a redelivery is a notice too: it keeps the missed delivery's stage.
    const reminded = parseJsExpress(waybill([coded('2026-11-07 10:00:00', 'Reminder to Schedule Redelivery of your item', 'OIT'), ...rows],
      { country: 'Germany' }), DELIVERED);
    expect(reminded.events?.slice(0, 2).map((event) => [event.stage, event.stage_source])).toEqual([['failed_attempt', 'none'], ['failed_attempt', 'none']]);
    expect(reminded).toMatchObject({ current_stage: 'failed_attempt', current_stage_source: 'carrier_map' });
    // The call to the recipient at the second of the missed delivery moves nothing: the miss leads, and the receipt keeps it.
    const called = parseJsExpress(waybill([rows[0]!, coded('2026-11-06 13:25:48', 'Consignee Contacted', 'OIT'), ...rows.slice(1)],
      { country: 'Germany' }), DELIVERED);
    expect(called.events?.slice(0, 3).map((event) => [event.stage, event.stage_source])).toEqual([
      ['failed_attempt', 'none'], ['pending', 'carrier_map'], ['failed_attempt', 'carrier_map']]);
    expect(called).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', current_stage_source: 'carrier_map' });
  });

  it("reads USPS's scans relayed to the second on UTC, and those to the minute on their town's clock", () => {
    const result = parseJsExpress(waybill([
      { ...row('2026-11-07 14:39:42', 'EXAMPLE IL DISTRIBUTION CENTER', 'Arrived at USPS Facility'), timeZone: '-06:00', code: 'OIT' },
      { ...row('2026-11-06 12:16:00', 'EXAMPLE, WA', 'Arrived at USPS Facility'), timeZone: '-08:00', code: 'OIT' },
    ], { country: 'United States' }), DELIVERED);
    expect(result.events?.map((event) => [event.time, event.local_time])).toEqual([
      ['2026-11-07T14:39:42Z', undefined], [undefined, '2026-11-06T12:16:00']]);
  });

  it("reads USPS's other rows on UTC in a history whose USPS scans come to the second, when to the second or at a town without a state", () => {
    const scan = (date: string, address: string, status: string, code: string, timeZone = '-05:00'): Row & { code: string } =>
      ({ ...row(date, address, status), timeZone, code });
    const rows = [
      scan('2026-11-16 08:00:00', '', 'Reminder to Schedule Redelivery of your item', 'OIT'),
      // JS Express's own note, at the offset of its own clock, keeps its wall clock.
      scan('2026-11-15 10:20:00', '9', 'There is no available secure delivery location', 'DDF', '+08:00'),
      scan('2026-11-12 16:06:54', 'SAMPLE TOWN', 'Delivered, In/At Mailbox', 'DSD'),
      // The round on a whole minute, at the minute USPS's own tracker gives it on UTC.
      scan('2026-11-12 11:10:00', 'SAMPLE TOWN', 'Out for Delivery', 'DIG'),
      scan('2026-11-11 14:32:47', 'SAMPLE TOWN', 'Arrived at Post Office', 'OIT'),
      scan('2026-11-11 13:13:37', 'SAMPLE TOWN', 'Arrived at USPS Facility', 'OIT'),
      // The same step with USPS's forecast, on a whole minute: under the offset it states it would be hours ahead.
      scan('2026-11-10 18:05:00', '', 'In Transit, Arriving On Time', 'OIT'),
      scan('2026-11-10 11:41:54', '', 'In Transit to Next Facility', 'OIT'),
      // A row to the minute at a town and its state keeps its town's clock.
      scan('2026-11-10 03:31:00', 'EXAMPLE, WA 99999', 'Arrived at Post Office', 'OIT', '-08:00'),
      scan('2026-11-03 17:56:00', 'Sample Hub', 'Delivery to local courier', 'OIT'),
    ];
    const result = parseJsExpress(waybill(rows, { country: 'United States' }), DELIVERED);
    expect(result.events?.map((event) => event.time ?? event.local_time)).toEqual([
      '2026-11-16T08:00:00Z', '2026-11-15T10:20:00', '2026-11-12T16:06:54Z', '2026-11-12T11:10:00Z', '2026-11-11T14:32:47Z',
      '2026-11-11T13:13:37Z', '2026-11-10T18:05:00Z', '2026-11-10T11:41:54Z', '2026-11-10T03:31:00', '2026-11-03T17:56:00']);
    // Without USPS's scans to the second, the same round keeps its town's clock.
    const minute = parseJsExpress(waybill([rows[3]!, rows[9]!], { country: 'United States' }), DELIVERED);
    expect(minute.events?.map((event) => event.time ?? event.local_time)).toEqual(['2026-11-12T11:10:00', '2026-11-03T17:56:00']);
  });

  it("dates the destination courier's record of the data, Asendia's label and GOFO's a minute after the sorting centre's scan", () => {
    const scan = (date: string, address: string, status: string, timeZone: string) => ({ ...row(date, address, status), timeZone, code: 'OIT' });
    const times = (rows: Row[], country: string, fields: Record<string, unknown> = {}) =>
      parseJsExpress(waybill(rows, { country, ...fields }), DELIVERED).events?.map((event) => event.time ?? event.local_time);
    const inbound = scan('2026-12-10 02:41:10', 'Example General Warehouse', 'Item inbound in sorting center.', '+08:00');
    // The record states the destination's offset, and is on UTC.
    expect(times([inbound, scan('2026-12-09 18:42:10', '', 'Data Received', '+01:00')], 'Poland')?.[1]).toBe('2026-12-09T18:42:10Z');
    expect(times([inbound, scan('2026-12-09 18:42:10', '', 'Data Received', '+02:00')], 'Greece')?.[1]).toBe('2026-12-09T18:42:10Z');
    // Listed again on the destination's clock, it is dated at the offset that copy states.
    expect(times([inbound, scan('2026-12-09 20:42:08', '', 'Data Received', '+02:00'), scan('2026-12-09 18:42:10', '', 'Data Received', '+02:00')], 'Romania')?.slice(1))
      .toEqual(['2026-12-09T20:42:08+02:00', '2026-12-09T18:42:10Z']);
    // The same rows as 17TRACK relays them.
    const zones = (...rows: [string, string, string][]) => jsExpressRowZones(rows.map(([local, address, status]) => ({ local, address, status })));
    expect(zones(['2026-12-10T02:41:10', 'Example General Warehouse', 'Item inbound in sorting center.'], ['2026-12-09T18:42:10', '', 'Data Received'])[1]).toBe('UTC');
    expect(zones(['2026-12-09T20:42:08', '', 'Data Received'], ['2026-12-09T18:42:10', '', 'Data Received'])).toEqual([null, 'UTC']);
    expect(times([inbound, scan('2026-12-09 18:42:10', 'Asendia Hong Kong', 'Label creation', '+08:00')], 'France')?.[1]).toBe('2026-12-09T18:42:10Z');
    // GOFO's label, before the parcel has its number and after.
    const label = scan('2026-12-09 10:42:10', '', 'Shipping Label Created', '-08:00');
    expect(times([inbound, label], 'United States')?.[1]).toBe('2026-12-09T10:42:10-08:00');
    expect(times([inbound, { ...label, timeZone: '+08:00' }], 'United States')?.[1]).toBe('2026-12-09T10:42:10');
  });

  it('keeps the day alone of a row whose clock is midnight to the second', () => {
    const rows = [row('2026-12-08 00:00:00', 'BIRMINGHAM', 'ARRIVED AT DESTINATION AIRPORT'), row('2026-12-07 00:00:01', 'EXAMPLETOWN', 'ARRIVED AT DESTINATION AIRPORT')];
    const result = parseJsExpress(waybill(rows, { country: 'United Kingdom' }), DELIVERED);
    expect(result.events?.map((event) => event.time ?? event.local_time)).toEqual(['2026-12-08', '2026-12-07T00:00:01']);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-12-08' });
  });

  it("reads USPS's return to the sender, relayed to the second, on UTC and its rows after it as the way back", () => {
    const scan = (date: string, address: string, status: string, code: string): Row & { code: string } =>
      ({ ...row(date, address, status), timeZone: '-08:00', code });
    const result = parseJsExpress(waybill([
      scan('2026-12-12 20:55:57', 'SAMPLE TOWN', 'Redelivery Scheduled for Next Business Day', 'OIT'),
      scan('2026-12-12 18:06:57', 'SAMPLE TOWN', 'Out for Delivery', 'DIG'),
      scan('2026-12-12 06:02:16', 'SAMPLE CITY CA DISTRIBUTION CENTER', 'Arrived at USPS Facility', 'OIT'),
      // USPS's own tracker gives both at 10:06 on Pacific time.
      scan('2026-12-11 18:06:45', 'SAMPLE CITY', 'No Such Number', 'DDE'),
      scan('2026-12-11 18:06:00', 'SAMPLE CITY', 'Return to Sender Processed', 'DRS'),
      scan('2026-12-11 16:04:31', 'SAMPLE CITY', 'Arrived at Post Office', 'OIT'),
      scan('2026-12-11 14:02:51', 'SAMPLE CITY', 'Out for Delivery', 'DIG'),
    ], { country: 'United States' }), DELIVERED);
    expect(result.events?.map((event) => [event.time, event.stage, event.provider_leg])).toEqual([
      ['2026-12-12T20:55:57Z', 'exception', 'return'], ['2026-12-12T18:06:57Z', 'exception', 'return'],
      ['2026-12-12T06:02:16Z', 'exception', 'return'], ['2026-12-11T18:06:45Z', 'exception', 'return'],
      ['2026-12-11T18:06:00Z', 'exception', undefined], ['2026-12-11T16:04:31Z', 'in_transit', undefined],
      ['2026-12-11T14:02:51Z', 'out_for_delivery', undefined]]);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', expected_delivery: null });
    // Without a return, the same rows are a round that ended without a delivery.
    for (const [wording, code] of [['No Such Number', 'DDE'], ['Redelivery Scheduled for Next Business Day', 'OIT']] as const) {
      expect(jsExpressStage(wording, code)).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    }
  });

  it("reads USPS's feed to the second that writes its towns \"Town,ST\" on its places' clocks, its labels too", () => {
    const scan = (date: string, address: string, status: string, code = 'OIT'): Row & { code: string } =>
      ({ ...row(date, address, status), timeZone: '-06:00', code });
    const result = parseJsExpress(waybill([
      scan('2026-11-14 10:58:30', 'Example Town,TX', 'Delivered, In/At Mailbox', 'DSD'),
      scan('2026-11-14 07:35:26', 'Example Town,TX', 'Out for Delivery', 'DIG'),
      scan('2026-11-14 04:47:42', '', 'In Transit to Next Facility'),
      scan('2026-11-13 11:38:13', 'EXAMPLE TX DISTRIBUTION CENTER', 'Arrived at USPS Regional Facility'),
      // USPS's own tracker gives the acceptance at 10:27 on Central time.
      scan('2026-11-13 10:03:50', 'Example Town,TX', 'Accepted at USPS Origin Facility'),
      // USPS's own tracker gives the label at 08:20 on Central time.
      scan('2026-11-07 08:24:11', 'Example Town,TX', 'Shipping Label Created, USPS Awaiting Item'),
      scan('2026-11-07 08:24:11', 'Example Town,TX', 'Shipping Label Created'),
    ], { country: 'United States' }), DELIVERED);
    expect(result.events?.map((event) => event.time ?? event.local_time)).toEqual([
      '2026-11-14T10:58:30-06:00', '2026-11-14T07:35:26-06:00', '2026-11-14T04:47:42', '2026-11-13T11:38:13-06:00',
      '2026-11-13T10:03:50-06:00', '2026-11-07T08:24:11-06:00', '2026-11-07T08:24:11-06:00']);
  });

  it("reads USPS's feed to the second on its places' clocks when any of its rows names the state or the country, one that does not name USPS included", () => {
    const scan = (date: string, address: string, status: string, code = 'OIT'): Row & { code: string } =>
      ({ ...row(date, address, status), timeZone: '-08:00', code });
    const times = (rows: Row[], country = 'United States') => parseJsExpress(waybill(rows, { country }), DELIVERED).events
      ?.map((event) => event.time ?? event.local_time);
    // The town's state is only on the post office's arrival; USPS's named rows are at a facility.
    expect(times([
      scan('2026-11-18 09:14:21', 'Example Town,TX', 'Arrived at Post Office'),
      scan('2026-11-18 03:33:08', 'EXAMPLE TX DISTRIBUTION CENTER', 'Departed USPS Facility'),
    ])).toEqual(['2026-11-18T09:14:21-06:00', '2026-11-18T03:33:08-06:00']);
    // Written with dashes, with the country or without, and at a logistics centre.
    expect(times([
      scan('2026-11-19 11:02:45', 'SAMPLE - WA', 'Out for Delivery', 'DIG'),
      scan('2026-11-18 21:40:12', 'EXAMPLE CA LOGISTICS CENTER - US', 'Departed USPS Facility'),
      scan('2026-11-18 16:21:39', 'EXAMPLE - CA - US', 'Accepted at USPS Facility'),
    ])).toEqual(['2026-11-19T11:02:45-08:00', '2026-11-18T21:40:12-08:00', '2026-11-18T16:21:39-08:00']);
    // Without a state on any row, the feed is the one on UTC.
    expect(times([
      scan('2026-11-18 15:14:21', 'EXAMPLE TOWN', 'Arrived at Post Office'),
      scan('2026-11-18 09:33:08', 'EXAMPLE TX DISTRIBUTION CENTER', 'Departed USPS Facility'),
    ])).toEqual(['2026-11-18T15:14:21Z', '2026-11-18T09:33:08Z']);
    // Another courier's round at a town and its country's code is not USPS's: no row names it.
    expect(times([scan('2026-11-19 10:05:17', 'BEISPIELSTADT - DE', 'Out for Delivery', 'DIG')], 'Germany')).toEqual(['2026-11-19T10:05:17']);
  });

  it('reads an export step listed at "China" and at "中国" once, at China', () => {
    const step = (address: string): Row & { code: string } => ({ ...row('2026-11-04 08:15:27', address, 'Released From Export Customs'), timeZone: '+08:00', code: 'DCF' });
    for (const rows of [[step('中国'), step('China')], [step('China'), step('中国')], [step('中国')]]) {
      expect(parseJsExpress(waybill(rows, { country: 'Germany' }), DELIVERED).events?.map((event) => [event.location, event.time]))
        .toEqual([['China', '2026-11-04T08:15:27+08:00']]);
    }
  });

  it("reads CTT Express's statuses two hours after their instant, whatever Madrid's offset or the row's", () => {
    const result = parseJsExpress(waybill([
      { ...row('2026-03-12 16:20:31', '', 'Entregado'), timeZone: '+01:00' },
      row('2026-03-12 09:41:07', '', 'En reparto'),
      // The reason of an incident, behind its label, changes no clock.
      row('2026-03-11 14:36:52', '', 'Incidencia en el reparto.Dirección incorrecta'),
      row('2026-03-02 15:12:44', '', 'Pendiente de recepción en CTT Express'),
    ], { country: 'Spain' }), DELIVERED);
    expect(result.events?.map((event) => event.time ?? event.local_time)).toEqual([
      '2026-03-12T16:20:31+02:00', '2026-03-12T09:41:07+02:00', '2026-03-11T14:36:52+02:00', '2026-03-02T15:12:44+02:00']);
    // Correos Express opens its delivery with the same word: its sentence is not on CTT Express's clock.
    expect(cttExpressRelayZone('ENTREGADO. Su envío está entregado.', false)).toBeNull();
  });

  it("dates a row without a place on the destination's one clock when the offset it states is that clock's, and keeps its code", () => {
    const stated = (date: string, address: string, status: string, timeZone: string, code?: string): Row & { code?: string } =>
      ({ ...row(date, address, status), timeZone, ...(code ? { code } : {}) });
    const rows = [
      stated('2026-10-30 08:18:00', 'Array', 'Item arrival at collection point for pick-up', '+02:00', 'DOD'),
      stated('2026-10-29 13:02:00', 'Array', 'Your shipment has arrived at the postal operator of the country of destination', '+02:00', 'OIT'),
      stated('2026-10-29 13:02:00', 'Array', 'Arrival distribution office', '+02:00', 'OIT'),
      // Before the clock change the destination's offset was +03:00.
      stated('2026-10-24 01:24:00', 'Array', 'Departure to country of destination', '+03:00', 'OIT'),
      // A row at a place takes that place's clock later, whatever offset it states.
      stated('2026-10-23 22:07:43', 'Sample Hub', 'Package scanned at carrier facility', '+03:00', 'OIT'),
      // An offset that is not the destination's, or not one at all, leaves the wall clock.
      stated('2026-10-23 13:15:00', '', 'Sample courier note', '+08:00', 'OIT'),
      stated('2026-10-23 12:15:00', '', 'Sample courier note', 'GMT+2', 'oit'),
      stated('2026-10-18 21:04:04', 'Shenzhen General Warehouse', 'Item has been collected', '+08:00', 'OPU'),
    ];
    for (const offset of ['+02:00', '+03:00']) {
      const overlap = stated('2026-10-25 03:15:00', '', 'Item arrival at collection point for pick-up', offset);
      expect(parseJsExpress(waybill([overlap], { country: 'Cyprus' }), DELIVERED).events?.[0]?.time)
        .toBe('2026-10-25T03:15:00' + offset);
    }
    const cyprus = parseJsExpress(waybill(rows, { country: 'Cyprus' }), DELIVERED);
    expect(cyprus.events?.map((event) => [event.time ?? event.local_time, event.provider_code, event.stage])).toEqual([
      ['2026-10-30T08:18:00+02:00', 'DOD', 'ready_for_pickup'],
      ['2026-10-29T13:02:00+02:00', 'OIT', 'in_transit'],
      ['2026-10-29T13:02:00+02:00', 'OIT', 'in_transit'],
      ['2026-10-24T01:24:00+03:00', 'OIT', 'in_transit'],
      ['2026-10-23T22:07:43', 'OIT', 'in_transit'],
      ['2026-10-23T13:15:00', 'OIT', undefined],
      ['2026-10-23T12:15:00', undefined, undefined],
      ['2026-10-18T21:04:04+08:00', 'OPU', 'accepted'],
    ]);
    expect(cyprus).toMatchObject({ last_update: '2026-10-30T08:18:00+02:00', current_stage: 'ready_for_pickup' });
    // A destination with several clocks, or none named, leaves every such row on its wall clock.
    for (const fields of [{ country: 'United States' }, { country: '' }]) {
      const result = parseJsExpress(waybill(rows.map((scan) => ({ ...scan, timeZone: '-05:00' })), fields), DELIVERED);
      expect(result.events?.slice(0, 4).map((event) => event.time ?? event.local_time)).toEqual([
        '2026-10-30T08:18:00', '2026-10-29T13:02:00', '2026-10-29T13:02:00', '2026-10-24T01:24:00']);
    }
    // The destination courier's record of the merchant's data at +00:00 is on UTC where the destination's clock never is:
    // a minute after the warehouse's inbound scan, as the destination courier's own tracker gives it.
    const data = stated('2026-11-12 12:53:21', '', 'Package information received.', '+00:00', 'OIT');
    const inbound = stated('2026-11-12 20:52:18', 'Shenzhen General Warehouse', 'Item inbound in Shenzhen General Warehouse', '+08:00', 'OIT');
    expect(parseJsExpress(waybill([inbound, data], { country: 'Netherlands' }), DELIVERED).events?.map((event) => event.time ?? event.local_time))
      .toEqual(['2026-11-12T20:52:18+08:00', '2026-11-12T12:53:21Z']);
    // So it is in a destination of several clocks none of which is ever +00:00, and at the destination's country code alone,
    // where another offset still leaves the wall clock.
    const label = stated('2026-11-12 12:53:21', 'CA', 'Label Generated for', '+00:00', 'OIT');
    expect(parseJsExpress(waybill([inbound, label, { ...label, date: '2026-11-12 07:53:21', timeZone: '-05:00' }], { country: 'Canada' }), DELIVERED)
      .events?.map((event) => event.time ?? event.local_time)).toEqual(['2026-11-12T20:52:18+08:00', '2026-11-12T12:53:21Z', '2026-11-12T07:53:21']);
    expect(parseJsExpress(waybill([inbound, { ...label, address: 'Sample Town' }], { country: 'Canada' }), DELIVERED).events?.[1]?.local_time)
      .toBe('2026-11-12T12:53:21');
    // The code alone is the parcel's destination, not the row's place.
    expect(parseJsExpress(waybill([inbound, label], { country: 'Canada' }), DELIVERED).events?.[1]).not.toHaveProperty('location');
    // London keeps +00:00 in winter, so in summer that offset leaves the wall clock.
    for (const [date, expected] of [['2026-07-12 12:53:21', '2026-07-12T12:53:21'], ['2026-11-12 12:53:21', '2026-11-12T12:53:21Z']]) {
      const event = parseJsExpress(waybill([{ ...data, date }], { country: 'United Kingdom' }), DELIVERED).events?.[0];
      expect(event?.time ?? event?.local_time).toBe(expected);
    }
    // A code that settles a stage gives it to a wording the map lacks.
    const unknown = parseJsExpress(withList([{ ...row('2026-10-23 13:15:00', '', 'Sample courier note'), code: 'DSD' } as Row]), DELIVERED);
    expect(unknown.events?.[0]).toMatchObject({ provider_code: 'DSD', stage: 'delivered', stage_source: 'carrier_map' });
  });

  it("dates its steps of the last mile in the US on New York's clock, though they state its summer offset in winter too", () => {
    const step = (date: string, status: string, timeZone = '-04:00', address = 'US') => ({ ...row(date, address, status), timeZone });
    const read = (country: string, ...rows: object[]) => parseJsExpress(waybill(rows, { country }), DELIVERED).events
      ?.map((event) => [event.time ?? `local ${event.local_time}`, event.location]);
    expect(read('United States', step('2026-12-12 05:21:40', 'Package en route to regional processing center.'),
      step('2026-12-08 02:41:51', 'Package received by carrier. Origin scan'),
      // At another offset or without a place, the row keeps its wall clock.
      step('2026-12-07 04:12:33', 'Sample step', '+01:00'), step('2026-12-06 02:53:14', 'Sample step', '-04:00', ''),
      step('2026-07-06 02:53:14', 'Label created.US Shipping information received'))).toEqual([
      ['2026-12-12T05:21:40-05:00', undefined], ['2026-12-08T02:41:51-05:00', undefined],
      ['local 2026-12-07T04:12:33', undefined], ['local 2026-12-06T02:53:14', undefined], ['2026-07-06T02:53:14-04:00', undefined]]);
    expect(read('Canada', step('2026-12-08 02:41:51', 'Package received by carrier. Origin scan'))).toEqual([['local 2026-12-08T02:41:51', 'US']]);
  });

  it("reads its sea line's notes on Beijing's clock, wherever they are placed and whatever offset they state", () => {
    // Synthetic notes shaped like the line's: at +01:00 or on the port's or terminal's clock, most would come the day
    // after the local day they name.
    const note = (date: string, address: string, status: string, added = false) => ({ ...row(date, address, status), timeZone: '+01:00',
      ...(added ? { is_add: 1 } : {}) });
    const result = parseJsExpress(waybill([
      note('2026-12-14 14:36:59', '', '当地时间2026/12/13号铁路运输已到站。', true),
      note('2026-12-09 10:39:24', 'CHI,US', '当地时间2026/12/08号铁路运输已发车。'),
      note('2026-12-03 10:04:37', 'LAX,US', '已于当地2026/12/02到港。'),
      note('2026-11-25 09:07:29', '', '官网最新更新预计美国时间2026/12/02到港。'),
    ], { country: 'United States' }), DELIVERED);
    expect(result.events?.map((event) => [event.time ?? `local ${event.local_time}`, event.stage])).toEqual([
      ['2026-12-14T14:36:59+08:00', 'in_transit'],
      ['2026-12-09T10:39:24+08:00', 'in_transit'],
      ['2026-12-03T10:04:37+08:00', 'in_transit'],
      ['2026-11-25T09:07:29+08:00', undefined],
    ]);
  });

  it("reads the line's delivery to the booked warehouse, with its proof of delivery, as the delivery on Beijing's clock", () => {
    // Read on the place's clock, the note came hours after the lookup that found it.
    const delivered = parseJsExpress(waybill([
      { ...row('2026-11-27 09:14:30', 'LAX,US', '已送仓，POD已上传，请及时下载~'), timeZone: '+01:00' },
      { ...row('2026-11-25 16:02:10', '', '计划当地11/26送仓~'), timeZone: '+01:00' },
    ], { country: 'United States' }), DELIVERED);
    expect(delivered.events?.map((event) => [event.time ?? `local ${event.local_time}`, event.stage])).toEqual([
      ['2026-11-27T09:14:30+08:00', 'delivered'],
      ['2026-11-25T16:02:10+08:00', undefined],
    ]);
    expect(delivered.current_stage).toBe('delivered');
  });

  it("leaves out the steps JS Express adds for the destination courier every 72 hours, and dates its other rows at the offset they state", () => {
    // Synthetic history shaped like JS Express's: the hand-over at the airport on Budapest's clock, then the steps JS
    // Express adds for the destination courier (`is_add`), placeless at China's offset, each 72 hours after the last.
    const at = (date: string, address: string, status: string, timeZone: string) => ({ ...row(date, address, status), timeZone, code: 'OIT' });
    const added = (date: string, status: string) => ({ ...at(date, '', status, '+08:00'), is_add: 1, standardEventId: 436 });
    const steps = [
      added('2026-12-05 23:45:00', 'Local courier in transshipment'),
      added('2026-12-02 23:45:00', 'Sorting completed, awaiting transshipment'),
      added('2026-11-29 23:45:00', 'Being processed at local sorting center'),
      added('2026-11-26 23:45:00', 'Local courier has received the parcel'),
    ];
    const handedOver = at('2026-11-23 16:45:00', 'BUD', 'Delivery to local courier', '+01:00');
    const result = parseJsExpress(waybill([...steps, handedOver], { country: 'Poland' }), DELIVERED);
    expect(result.events?.map((event) => event.description)).toEqual(['Delivery to local courier']);
    expect(result).toMatchObject({ last_status_text: 'Delivery to local courier', current_stage: 'in_transit' });
    // Nothing else is known of the parcel: they stay, each 72 hours after the last.
    expect(parseJsExpress(waybill(steps, { country: 'Poland' }), DELIVERED).events?.map((event) => event.time)).toEqual([
      '2026-12-05T23:45:00+08:00', '2026-12-02T23:45:00+08:00', '2026-11-29T23:45:00+08:00', '2026-11-26T23:45:00+08:00']);
    // The customs agent's queue it adds 48 hours after a notice of arrival at Chicago's airport, on a parcel to a country
    // of several clocks, is not on Chicago's clock.
    const chicago = parseJsExpress(waybill([
      added('2026-11-20 06:10:00', 'The customs clearance agent is queuing up to pick up the goods'),
      at('2026-11-17 16:10:00', 'ORD', 'NOA-Notification of arrival from GHA', '-06:00'),
    ], { country: 'United States' }), DELIVERED);
    expect(chicago.events?.map((event) => event.time ?? event.local_time)).toEqual(['2026-11-20T06:10:00+08:00', '2026-11-17T16:10:00']);
    // The same wording not added by JS Express keeps its wall clock at China's offset, and is on the destination's
    // clock at its offset.
    const scanned = parseJsExpress(waybill([at('2026-12-05 23:45:00', '', 'Local courier in transshipment', '+08:00')], { country: 'Poland' }), DELIVERED);
    expect(scanned.events?.[0]).toMatchObject({ local_time: '2026-12-05T23:45:00' });
    const local = parseJsExpress(waybill([at('2026-12-05 16:45:00', '', 'Local courier in transshipment', '+01:00')], { country: 'Poland' }), DELIVERED);
    expect(local.events?.[0]?.time).toBe('2026-12-05T16:45:00+01:00');
  });

  it('leaves out the steps JS Express writes without a place when the scans contradict them', () => {
    // Synthetic history shaped like JS Express's: a departure two days before the warehouse's outbound scan, the transit
    // centre 48 hours after it, the way to the airport after the flight, and the count of the cargo 72 hours after its release.
    const at = (date: string, address: string, status: string, timeZone = '+08:00') => ({ ...row(date, address, status), timeZone, code: 'OIT' });
    const added = (date: string, status: string) => ({ ...at(date, '', status), is_add: 1 });
    const warehouse = [
      at('2026-11-05 10:20:00', 'Example Warehouse', 'Item inbound in sorting center.'),
      at('2026-11-05 10:10:00', 'Example Warehouse', 'Item has been collected'),
    ];
    const early = [added('2026-11-07 12:40:00', 'Arrive at transit center'), added('2026-11-05 12:40:00', 'Item departed from origin.')];
    const words = (rows: Row[]) => parseJsExpress(waybill(rows, { country: 'Netherlands' }), DELIVERED).events?.map((event) => event.description);
    expect(words([...early, ...warehouse])).toEqual(['Item inbound in sorting center.', 'Item has been collected']);
    const sent = at('2026-11-06 05:30:00', 'Example Warehouse', 'Item outbound in sorting center.');
    const flown = [
      added('2026-11-17 19:20:00', 'The cargo tally in the supervised warehouse is in progress.'),
      at('2026-11-14 12:20:00', 'AMS', 'Released From Import Customs', '+01:00'),
      added('2026-11-12 09:00:00', 'The customs clearance agent is queuing up to pick up the goods'),
      added('2026-11-09 12:40:00', 'Start on-site transportation and shipment'),
      at('2026-11-08 14:40:00', 'China', 'Item Flight departure'),
    ];
    expect(words([...flown, early[0]!, sent, early[1]!, ...warehouse])).toEqual(['Released From Import Customs',
      'The customs clearance agent is queuing up to pick up the goods', 'Item Flight departure', 'Arrive at transit center',
      'Item outbound in sorting center.', 'Item inbound in sorting center.', 'Item has been collected']);
  });

  it("dates a row without a place on its own country's one clock when the offset it states is that clock's", () => {
    const at = (date: string, status: string, timeZone: string, country: string, address = '') => ({ ...row(date, address, status), timeZone, country, code: 'OIT' });
    const result = parseJsExpress(waybill([
      at('2026-12-10 10:09:00', 'Item Flight landing', '+01:00', 'NL', 'AMS'),
      // A flight filed in China keeps its wall clock, as it does at a place there.
      at('2026-12-06 23:10:00', 'Item Flight departure', '+08:00', 'CN'),
      at('2026-12-06 03:14:00', 'Item departed from origin.', '+08:00', 'CN'),
      // Another country's offset settles nothing.
      at('2026-12-06 02:14:00', 'Item outbound in sorting center.', '-05:00', 'CN'),
      { ...at('2026-12-05 21:02:44', 'Item inbound in sorting center.', '+08:00', 'CN'), province: 'Zhejiang', city: 'Sample City' },
    ], { country: 'Netherlands' }), DELIVERED);
    expect(result.events?.map((event) => [event.time ?? event.local_time, event.location])).toEqual([
      ['2026-12-10T10:09:00', 'AMS'], ['2026-12-06T23:10:00', 'China'], ['2026-12-06T03:14:00+08:00', 'China'],
      ['2026-12-06T02:14:00', 'China'], ['2026-12-05T21:02:44+08:00', 'Sample City, CN']]);
  });

  it('places a row without an address in the town the reply gives beside it, outside the destination', () => {
    const at = (address: string, fields: Record<string, string>) => parseJsExpress(waybill([
      { ...row('2026-12-06 03:14:00', address, 'Item departed from origin.'), timeZone: '+08:00', code: 'OIT', ...fields } as Row,
    ], { country: 'Netherlands' }), DELIVERED).events?.[0]?.location;
    expect(at('', { country: 'CN', province: 'Guangzhou', city: 'Dongguan' })).toBe('Dongguan, CN');
    expect(at('', { country: 'CN', province: '四川', city: 'chengdu' })).toBe('Chengdu, CN');
    expect(at('', { country: 'CN', province: 'GuangDong', city: 'GuangZhou' })).toBe('Guangzhou, CN');
    expect(at('', { country: 'CN', province: '香港', city: 'xianggang' })).toBe('Hong Kong');
    expect(at('', { country: 'BE', city: 'Liege' })).toBe('Liege, BE');
    expect(at('', { country: 'CN' })).toBe('China');
    // The address stays the row's place, another country alone names none, and in the destination's the town can be the recipient's.
    expect(at('BRU', { country: 'BE', city: 'Brussels' })).toBe('BRU');
    expect(at('', { country: 'BE' })).toBeUndefined();
    expect(at('', { country: 'NL', city: 'Sample Town' })).toBeUndefined();
    expect(at('', {})).toBeUndefined();
    // The sorting at origin states no country and is China's; to a parcel for China it is the destination's.
    const sorting = (status: string, country: string, fields: Record<string, string> = {}) => parseJsExpress(waybill([
      { ...row('2026-12-06 03:14:00', '', status), timeZone: '+08:00', code: 'OIT', ...fields } as Row], { country }), DELIVERED).events?.[0]?.location;
    expect(['Domestic sorting has begun', 'Domestic sorting is in progress', 'Domestic sorting is complete.'].map((status) => sorting(status, 'Netherlands')))
      .toEqual(['China', 'China', 'China']);
    expect(sorting('Domestic sorting has begun', 'China')).toBeUndefined();
    expect(sorting('Domestic sorting has begun', 'Netherlands', { country: 'NL' })).toBeUndefined();
    expect(sorting('Arrive at transit center', 'Netherlands')).toBeUndefined();
    // SwiftX's delivery names the recipient's door in place of a town.
    expect(at('Delivery Location', { country: 'US' })).toBeUndefined();
  });

  it("places J&T Express Germany's depots in the town its scans name with them, not at their codes", () => {
    const at = (time: string, address: string, status: string) => ({ ...row(`2026-12-21 ${time}`, address, status), timeZone: '-01:00' });
    const places = (...rows: Row[]) => parseJsExpress(waybill(rows, { country: 'Germany' }), DELIVERED).events?.map((event) => event.location);
    expect(places(
      at('15:10:00', 'C.ABC000', 'Ihr Paket wurde erfolgreich zugestellt. Die Zustellart ist Briefkasten.'),
      at('08:42:00', 'C.ABC000', 'Die Sendung von 【C.ABC000】 in 【Musterstadt, Stadt】 ist unterwegs zur Zustellung.'),
      at('03:10:00', 'Dusseldorf HUB', '【Mettmann】Die Sendung hat【Dusseldorf HUB】verlassen. Weiterversand nach【C.ABC000】'),
    )).toEqual(['Musterstadt, DE', 'Musterstadt, DE', 'Dusseldorf HUB']);
    expect(places(at('05:26:00', 'C.ABC001', '【Beispielkreis】Die Sendung ist bei【C.ABC001】 angekommen.'))).toEqual(['Beispielkreis, DE']);
    expect(places(at('05:26:00', 'C.ABC002', '【Musterstadt, Stadt】[C.ABC002] [address not found]'))).toEqual(['Musterstadt, DE']);
    // A district before another site is that site's.
    expect(places(
      at('15:10:00', 'C.ABC000', 'Ihre Sendung ist zu [C.ABC000] zurückgekehrt.'),
      at('03:10:00', 'Dusseldorf HUB', '【Mettmann】Die Sendung hat【Dusseldorf HUB】verlassen. Weiterversand nach【C.ABC000】'),
    )).toEqual([undefined, 'Dusseldorf HUB']);
  });

  it("dates a private US courier's rows at the offset they state, and not USPS's or an airport's", () => {
    const at = (date: string, address: string, status: string, timeZone: string, fields: Record<string, unknown> = {}) =>
      ({ ...row(date, address, status), timeZone, code: 'OIT', ...fields });
    const rows = [
      at('2026-12-12 14:20:31', 'Delivery Location', 'Arrived at the delivery station', '-08:00', { country: 'US', province: 'CA' }),
      at('2026-12-12 05:12:09', 'Sample Town', 'Parcel received by the station', '-06:00'),
      at('2026-12-11 22:40:18', '', 'Parcel departed from Facility.', '-05:00'),
      // No state's clock in the contiguous US shows this offset.
      at('2026-12-11 20:40:18', '', 'Parcel departed from Facility.', '+08:00'),
      // JS Express's own rows at an airport name the state in full and state another city's offset.
      at('2026-12-10 16:10:00', 'ORD', 'NOA-Notification of arrival from GHA', '-05:00', { country: 'US', province: 'Illinois' }),
      at('2026-12-10 11:10:00', 'JFK', 'Item Flight landing', '-05:00'),
    ];
    const clocks = (tracking: unknown, trackNo: string) => parseJsExpress(waybill(tracking, { country: 'United States', trackNo }), DELIVERED)
      .events?.map((event) => event.time ?? event.local_time);
    expect(clocks(rows, 'SAMPLEUS000000000018')).toEqual(['2026-12-12T14:20:31-08:00', '2026-12-12T05:12:09-06:00', '2026-12-11T22:40:18-05:00',
      '2026-12-11T20:40:18', '2026-12-10T16:10:00', '2026-12-10T11:10:00']);
    // Without a courier's number, or in a history that names USPS, the rows keep their wall clocks.
    const wall = ['2026-12-12T14:20:31', '2026-12-12T05:12:09', '2026-12-11T22:40:18', '2026-12-11T20:40:18', '2026-12-10T16:10:00', '2026-12-10T11:10:00'];
    expect(clocks(rows, '')).toEqual(wall);
    expect(clocks([...rows, at('2026-12-09 11:10:00', 'Sample Town, WA', 'Arrived at USPS Facility', '-08:00')], 'SAMPLEUS000000000018')?.slice(0, 6)).toEqual(wall);
  });

  it("puts its rows in the order of their instants when each has one, whatever clock the reply lists them by", () => {
    const at = (date: string, address: string, status: string, timeZone: string) => ({ ...row(date, address, status), timeZone, code: 'OIT' });
    // JS Express's own step at 09:00 in China is 17:00 the day before in California.
    const rows = [
      { ...at('2026-12-12 09:00:00', 'China', 'Import customs clearance in progress', '+08:00'), code: 'DCS' },
      at('2026-12-11 22:20:31', 'Delivery Location', 'Arrived at the delivery station', '-08:00'),
    ];
    const read = (tracking: unknown) => parseJsExpress(waybill(tracking, { country: 'United States', trackNo: 'SAMPLEUS000000000018' }), DELIVERED);
    const result = read(rows);
    expect(result.events?.map((event) => event.time)).toEqual(['2026-12-11T22:20:31-08:00', '2026-12-12T09:00:00+08:00']);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_update: '2026-12-11T22:20:31-08:00' });
    // With a row without an instant, the reply's order stands.
    const mixed = read([...rows, at('2026-12-10 11:10:00', 'JFK', 'Item Flight landing', '-05:00')]);
    expect(mixed.events?.[0]?.time).toBe('2026-12-12T09:00:00+08:00');
  });

  it("lists a flight once when the reply repeats it at the airport and at the country's name", () => {
    const result = parseJsExpress(waybill([
      row('2026-12-06 23:10:00', 'HKG', 'Item Flight departure'),
      row('2026-12-06 23:10:00', 'China', 'Item Flight departure'),
      row('2026-12-05 21:02:44', 'China', 'Item inbound in sorting center.'),
    ]), DELIVERED);
    expect(result.events?.map((event) => [event.location, event.description])).toEqual([
      ['HKG', 'Item Flight departure'], ['China', 'Item inbound in sorting center.']]);
  });

  it('leaves out a row that holds a bare number, and keeps one with a number and words', () => {
    const rows = [row('2026-05-04 09:10:00', '', '38'), row('2026-05-03 14:00:00', 'Sample Center', 'Hub 38'), row('2026-05-02 08:20:00', 'Sample Center', 'Delivered')];
    const result = parseJsExpress(waybill(rows), DELIVERED);
    expect(result.events?.map((event) => event.description)).toEqual(['Hub 38', 'Delivered']);
    expect(() => parseJsExpress(waybill(rows.slice(0, 1)), DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
  });

  it("leaves out the origin hub's second print of the label, unless it is the only row", () => {
    const rows = [row('2026-05-02 08:20:00', 'Sample Center', 'REPRINT LABEL'), row('2026-05-02 08:20:00', 'Sample Center', 'Hub 38')];
    expect(parseJsExpress(waybill(rows), DELIVERED).events?.map((event) => event.description)).toEqual(['Hub 38']);
    expect(parseJsExpress(waybill(rows.slice(0, 1)), DELIVERED).events?.map((event) => event.description)).toEqual(['REPRINT LABEL']);
  });

  it("keeps a Colissimo leg's announced return open until the parcel is back with its sender", () => {
    const announced = parseJsExpress(withList([
      row('2026-05-03 14:00:00', 'Sample Center', "Votre Colissimo n'a pas pu vous être livré en raison d'un problème d'adresse. Il va être retourné à l'expéditeur.")]), DELIVERED);
    expect(announced).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map' });
    const back = parseJsExpress(withList([
      row('2026-05-05 10:00:00', 'Sample Center', "Votre colis est livré à son expéditeur à la suite d'un retour."),
      row('2026-05-03 14:00:00', 'Sample Center', "Votre Colissimo n'a pas pu vous être livré en raison d'un problème d'adresse. Il va être retourné à l'expéditeur.")]), DELIVERED);
    expect(back).toMatchObject({ current_stage: 'returned', current_stage_source: 'carrier_map' });
  });

  it('reads the lookup\'s "no data" answer as not found, a waybill without scans as no history, and an empty reply as inconclusive', async () => {
    expect(() => parseJsExpress(parsed('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseJsExpress(withList([]), DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
    // The Chinese page's lookup answers a wrong captcha so; a refusal alone is a block too.
    expect(() => parseJsExpress({ code: -1, message: '验证码错误，请重新输入' }, DELIVERED)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseJsExpress({ code: 1, message: '非法请求' }, DELIVERED)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseJsExpress({ code: 1, data: null, message: 'Sample service notice' }, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, number = UNKNOWN) => carrier(vi.fn<typeof fetch>(async () => reply(body))).track({ number });
    await expect(lookup(page('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup('  ')).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(CLOUDFLARE)).rejects.toMatchObject({ kind: 'challenge' });
    // A web page under HTTP 200 where the JSON belongs is the tracker failing, not a changed reply.
    await expect(lookup('<html><body>Sample maintenance page</body></html>')).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body></body>\r\n</html>')).rejects.toMatchObject({ kind: 'transport' });
    // The next lookup gets past that page; a reply that changed is not asked again.
    const pageThenAnswer = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('<html>\r\n<head><title>Sample</title></head></html>'))
      .mockResolvedValueOnce(reply(page('delivered')));
    await expect(carrier(pageThenAnswer).track({ number: DELIVERED })).resolves.toMatchObject({ status: 'delivered' });
    expect(pageThenAnswer).toHaveBeenCalledTimes(2);
    const plain = vi.fn<typeof fetch>(async () => reply('Sample plain notice'));
    await expect(carrier(plain).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'schema' });
    expect(plain).toHaveBeenCalledTimes(1);
    await expect(lookup('Sample plain notice')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('{"code":1,"message":"非法请求"}')).rejects.toMatchObject({ kind: 'challenge' });
    // Without the page as its referrer, the lookup prints its refusal and then answers.
    await expect(lookup(`{"code":1,"message":"非法请求"}${page('delivered')}`, DELIVERED)).resolves.toMatchObject({ status: 'delivered' });
    expect(() => jsExpressReply('{"code":1,"message":"非法请求"}{"code":0')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('binds the reply to the whole requested number and rejects a changed reply', () => {
    expect(() => parseJsExpress(parsed('delivered'), 'JSEZZ0000000009YQ'))
      .toThrow(expect.objectContaining({ kind: 'schema', message: 'JS Express answered for another waybill' }));
    expect(parseJsExpress(JSON.parse(page('delivered').replace(`"${DELIVERED}"`, `"${DELIVERED.toLowerCase()}"`)), DELIVERED).events).toHaveLength(21);
    const delivered = page('delivered');
    const scans = (parsed('delivered') as { data: { tracking: Row[] }[] }).data[0]!.tracking;
    const first = (change: Partial<Row>) => waybill([{ ...scans[0]!, ...change }, ...scans.slice(1)]);
    for (const changed of [
      [],
      {},
      { code: '0', data: [] },
      { code: 0, data: {} },
      { code: 0, data: [{ waybill: DELIVERED, tracking: scans }] },
      waybill(scans, { jsWaybillNo: 'JSEZZ0000000009YQ' }),
      { code: 0, data: [...waybill(scans).data, ...waybill(scans).data] },
      waybill({}),
      waybill(scans, { country: 1 }),
      first({ date: '12/03/2026 20:41' }),
      first({ date: '2026-02-30 20:41:05' }),
      first({ date: '2026-03-12 24:00:00' }),
      first({ date: undefined }),
      first({ status: ' ' }),
      first({ status: 1 }),
      first({ address: ['Sample Town'] }),
      JSON.parse(delivered.replace('"tracking": [', '"tracking": [1, ')),
    ]) {
      expect(() => parseJsExpress(changed, DELIVERED), JSON.stringify(changed).slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const long = Array.from({ length: 501 }, () => row('2026-05-01 09:00:00', 'Sample Town', 'Item Flight landing'));
    expect(() => parseJsExpress(withList(long), DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('names the destination courier\'s number, and the courier when the catalog settles the number for one at home where the parcel goes', () => {
    const scans = [row('2026-05-03 10:00:00', 'YYZ', 'Delivery to local courier')];
    const read = (fields: Record<string, unknown>) => {
      const { destination_country, destination_country_name, delivery_carrier, delivery_tracking_number } = parseJsExpress(waybill(scans, fields), DELIVERED);
      return { destination_country, destination_country_name, delivery_carrier, delivery_tracking_number };
    };
    expect(read({ trackNo: 'STRCA0000000000018', country: 'Canada' }))
      .toEqual({ destination_country: 'CA', delivery_carrier: 'straightship', delivery_tracking_number: 'STRCA0000000000018' });
    expect(read({ trackNo: 'H1000000000000000001', country: 'Germany' }))
      .toEqual({ destination_country: 'DE', delivery_carrier: 'hermes-de', delivery_tracking_number: 'H1000000000000000001' });
    expect(read({ trackNo: '6A12345678905', country: 'France' }))
      .toEqual({ destination_country: 'FR', delivery_carrier: 'la-poste', delivery_tracking_number: '6A12345678905' });
    // A USPS routing barcode gives its package identifier.
    expect(read({ trackNo: '420000009400100000000000000006', country: 'United States' }))
      .toEqual({ destination_country: 'US', delivery_carrier: 'usps', delivery_tracking_number: '9400100000000000000006' });
    // A courier that does not work where the parcel goes, a number the catalog does not settle, or no country names no courier.
    expect(read({ trackNo: 'H1000000000000000001', country: 'France' }))
      .toEqual({ destination_country: 'FR', delivery_tracking_number: 'H1000000000000000001' });
    expect(read({ trackNo: '19999999999980', country: 'Germany' })).toEqual({ destination_country: 'DE', delivery_tracking_number: '19999999999980' });
    expect(read({ trackNo: 'STRCA0000000000018', country: 'Sample Land' }))
      .toEqual({ destination_country_name: 'Sample Land', delivery_tracking_number: 'STRCA0000000000018' });
    // No number yet, the waybill's own, or one that is no tracking number.
    for (const trackNo of ['', null, DELIVERED, 'SAMPLE NUMBER?']) expect(read({ trackNo, country: 'Canada' }), String(trackNo)).toEqual({ destination_country: 'CA' });
    // A shape DHL Paket shares with other couriers names DHL in Germany when the history holds DHL Paket's own rows.
    const dhl = [row('2026-05-04 09:00:00', '', 'The shipment has been processed in the parcel center of origin'), ...scans];
    const viaDhl = (fields: Record<string, unknown>, rows = dhl) => {
      const { delivery_carrier, delivery_tracking_number } = parseJsExpress(waybill(rows, fields), DELIVERED);
      return { delivery_carrier, delivery_tracking_number };
    };
    for (const trackNo of ['000000000016', 'JJD0000000000000001']) {
      expect(detectCarrierMatch(trackNo), trackNo).toMatchObject({ confidence: 'low', candidates: expect.arrayContaining(['dhl']) });
      expect(viaDhl({ trackNo, country: 'Germany' }), trackNo).toEqual({ delivery_carrier: 'dhl', delivery_tracking_number: trackNo });
      expect(viaDhl({ trackNo, country: 'Germany' }, scans), trackNo).toEqual({ delivery_tracking_number: trackNo });
      expect(viaDhl({ trackNo, country: 'Austria' }), trackNo).toEqual({ delivery_tracking_number: trackNo });
    }
    expect(viaDhl({ trackNo: '000000000016', country: 'Germany' }, [row('2026-05-04 09:00:00', '', 'The shipment is in transit to DHL.'), ...scans]))
      .toEqual({ delivery_carrier: 'dhl', delivery_tracking_number: '000000000016' });
    // GLS Austria's parcel number without its check digit.
    expect(viaDhl({ trackNo: '31200000000', country: 'Austria' }, scans)).toEqual({ delivery_carrier: 'gls-at', delivery_tracking_number: '31200000000' });
    expect(viaDhl({ trackNo: '31200000000', country: 'Hungary' }, scans)).toEqual({ delivery_tracking_number: '31200000000' });
    // A shape DHL does not issue names no courier, whatever the rows.
    expect(viaDhl({ trackNo: '19999999999980', country: 'Germany' })).toEqual({ delivery_tracking_number: '19999999999980' });
    expect(deliveryHandoff('js-express', DELIVERED, parseJsExpress(waybill(dhl, { trackNo: 'JJD0000000000000001', country: 'Germany' }), DELIVERED)))
      .toEqual({ carrier: 'dhl', number: 'JJD0000000000000001', basis: 'partner' });
    // The tracker hands the parcel to the courier's adapter.
    expect(deliveryHandoff('js-express', DELIVERED, parseJsExpress(parsed('delivered'), DELIVERED)))
      .toEqual({ carrier: 'straightship', number: 'STRCA0000000000018', basis: 'partner' });
    expect(deliveryHandoff('js-express', IN_TRANSIT, parseJsExpress(parsed('in-transit'), IN_TRANSIT)))
      .toEqual({ carrier: 'hermes-de', number: 'H1000000000000000001', basis: 'partner' });
  });

  it('keeps the newest hundred rows of a long history and says it cut the rest', () => {
    const rows = Array.from({ length: 120 }, (_, index) =>
      row(`2026-05-01 ${String(Math.floor((119 - index) / 60)).padStart(2, '0')}:${String((119 - index) % 60).padStart(2, '0')}:00`, 'Sample Hub', 'Item Flight landing'));
    const result = parseJsExpress(withList(rows), DELIVERED);
    expect(result.events).toHaveLength(100);
    expect(result).toMatchObject({ history_truncated: true, last_update_local: '2026-05-01T01:59:00' });
  });

  it("reads a shop's order number by the waybill the lookup answers it with, which becomes the canonical number", async () => {
    const ORDER = 'SN000000000009';
    const answer = waybill([row('2026-05-01 10:00:00', 'Sample Hub', 'Item Flight landing')]);
    expect(parseJsExpress(answer, ORDER)).toMatchObject({ status: 'in_transit', canonical_tracking_number: DELIVERED });
    expect(parseJsExpress(answer, DELIVERED)).not.toHaveProperty('canonical_tracking_number');
    // Another order's waybill is not this one's, and a waybill is matched by its own number only.
    expect(() => parseJsExpress(answer, 'SN000000000008')).toThrow('another waybill');
    expect(() => parseJsExpress(waybill([], { orderNo: IN_TRANSIT }), IN_TRANSIT)).toThrow('another waybill');
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(JSON.stringify(answer)));
    await expect(carrier(fetcher).track({ number: ' sn 000000000009 ' })).resolves.toMatchObject({ canonical_tracking_number: DELIVERED });
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ body: `card_num=${ORDER}` });
    // Recognition asks about waybills and JCH's references: another order number names no carrier.
    await expect(carrier(fetcher).recognize!(ORDER)).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('asks about a waybill given without its J with the J, beside iMile, whose tracker knows it without', async () => {
    const short = DELIVERED.slice(1);
    expect(detectCarrierMatch(short)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['imile', 'js-express'], preferred: [] });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(page('delivered')));
    await expect(carrier(fetcher).track({ number: short })).resolves.toMatchObject({ status: 'delivered', canonical_tracking_number: DELIVERED });
    await expect(carrier(fetcher).recognize!(short)).resolves.toMatchObject({ known: true });
    expect(fetcher.mock.calls.map(([, init]) => init?.body)).toEqual(Array(2).fill(`card_num=${DELIVERED}`));
    // Another waybill's answer is not this one's.
    await expect(carrier(fetcher).track({ number: IN_TRANSIT.slice(1) })).rejects.toThrow('another waybill');
  });

  it("recognizes a JCH reference the lookup answers with the waybill JCH booked it on", async () => {
    const JCH = 'JCHSG9900000000001';
    const answer = waybill([row('2026-05-01 10:00:00', 'China, Transit Center', 'Item outbound in sorting center.')], { orderNo: JCH });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(JSON.stringify(answer)))
      .mockResolvedValueOnce(reply(page('not-found')));
    await expect(carrier(fetcher).recognize!(JCH)).resolves.toMatchObject({ known: true });
    await expect(carrier(fetcher).recognize!('JCHSG9900000000002')).resolves.toEqual({ known: false });
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ body: `card_num=${JCH}` });
    // A JCH reference is thirteen digits after JCHSG.
    await expect(carrier(fetcher).recognize!('JCHSG990000000001')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(detectCarrierMatch(JCH)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['js-express', 'jch'], preferred: ['js-express'] });
  });

  it('is the carrier recognition takes when JCH lists the same reference, and leaves JCH the ones only it knows', () => {
    const now = new Date('2026-11-29T21:00:00Z');
    const outcomes = (known: Record<string, boolean>) => recognitionCandidates('JCHSG9900000000001').map((candidate) => ({
      ...candidate, status: known[candidate.carrier] ? 'known' as const : 'unknown' as const,
      lastActivityAt: known[candidate.carrier] ? '2026-11-27T11:15:00Z' : null,
    }));
    expect(settleRecognition(outcomes({ jch: true, 'js-express': true }), now)).toEqual({ carrier: 'js-express', choices: [] });
    expect(settleRecognition(outcomes({ jch: true }), now)).toEqual({ carrier: 'jch', choices: [] });
  });

  it("takes JS Express waybills and shops' order numbers, and nothing else, without a request", async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['JSEZZ000000001YQ', 'JSEZZ00000000001YQ', 'JSEZ0000000001YQ', 'JSEZZ0000000001ZR', 'FEISH0000000001YQ', 'WNBZZ0000000001YQ',
      'JSE0000000000001YQ', '12345678901', `JSEZZ${'0'.repeat(70)}YQ`]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
      await expect(carrier(fetcher).recognize!(number)).resolves.toEqual({ known: false });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeJsExpressNumber(' jsezz-0000 0000 01 yq ')).toBe(DELIVERED);
    // A letter O among the digits is a zero typed as a letter, and the tracker is asked with the zero.
    expect(normalizeJsExpressNumber('JSEZZOOOOOOOOO1YQ')).toBe(DELIVERED);
    // A zero typed for the second letter is the letter O, and the tracker is asked with the letter.
    expect(normalizeJsExpressNumber('JSEZ00000000001YQ')).toBe('JSEZO0000000001YQ');
    // FBA comes before the two letters on the line to Amazon's warehouses; other letters there do not.
    expect(normalizeJsExpressNumber('JSEFBAZZ9999999901YQ')).toBe('JSEFBAZZ9999999901YQ');
    expect(normalizeJsExpressRecognizable('JSEFBAZZ9999999901YQ')).toBe('JSEFBAZZ9999999901YQ');
    expect(() => normalizeJsExpressRecognizable('JSEABCZZ9999999901YQ')).toThrow(/recognizes/);
  });

  it('recognizes a known parcel and an unknown number from plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(page('delivered'))).mockResolvedValueOnce(reply(page('in-transit')))
      .mockResolvedValueOnce(reply(page('not-found')));
    // The newest dated row dates the parcel's last activity: the delivery, or the export release before the flight's wall clocks.
    await expect(carrier(fetcher).recognize!(DELIVERED)).resolves.toEqual({ known: true, lastActivityAt: '2026-03-12T20:41:05.000Z', finished: true });
    await expect(carrier(fetcher).recognize!(IN_TRANSIT)).resolves.toEqual({ known: true, lastActivityAt: '2026-04-14T13:58:00.000Z' });
    await expect(carrier(fetcher).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  describe("the gateway's 429 page", () => {
    const TOO_MANY = '<html>\r\n<head><title>429 Too Many Requests</title></head>\r\n<body>\r\n<center><h1>429 Too Many Requests</h1></center>\r\n<hr><center>nginx</center>\r\n</body>\r\n</html>\r\n';
    // A lookup, with the pauses after its refusals run at once.
    const settled = async <T>(lookup: Promise<T>) => {
      const outcome = lookup.then((value) => ({ value }), (error: unknown) => ({ error }));
      await vi.advanceTimersByTimeAsync(6_000);
      const done = await outcome;
      if ('error' in done) throw done.error;
      return done.value;
    };

    it('gets up to two more lookups after pauses, which often answer, and is a rate limit when refused a third time', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      try {
        vi.setSystemTime(new Date('2026-05-02T04:00:00Z'));
        const passing = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(TOO_MANY)).mockResolvedValueOnce(reply(page('delivered')));
        await expect(settled(carrier(passing).track({ number: DELIVERED }))).resolves.toMatchObject({ status: 'delivered' });
        expect(passing).toHaveBeenCalledTimes(2);
        // The refusal it got past starts no rest.
        passing.mockResolvedValueOnce(reply(page('delivered')));
        await expect(carrier(passing).track({ number: DELIVERED })).resolves.toMatchObject({ status: 'delivered' });
        const twice = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(TOO_MANY)).mockResolvedValueOnce(reply(TOO_MANY))
          .mockResolvedValueOnce(reply(page('delivered')));
        await expect(settled(carrier(twice).track({ number: DELIVERED }))).resolves.toMatchObject({ status: 'delivered' });
        expect(twice).toHaveBeenCalledTimes(3);
        const limited = vi.fn<typeof fetch>(async () => reply(TOO_MANY));
        await expect(settled(carrier(limited).track({ number: DELIVERED }))).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
        expect(limited).toHaveBeenCalledTimes(3);
        // A budget without room for the pause and an answer after it keeps the refusal.
        const short = vi.fn<typeof fetch>(async () => reply(TOO_MANY));
        await expect(carrier(short).track({ number: DELIVERED }, { budgetMs: 6_000 })).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
        expect(short).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('rests after a third refusal, longer while the refusals go on up to two minutes, until a reply ends the spell', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      try {
        vi.setSystemTime(new Date('2026-05-02T04:00:00Z'));
        const fetcher = vi.fn<typeof fetch>(async () => reply(TOO_MANY));
        await expect(settled(carrier(fetcher).track({ number: DELIVERED }))).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
        // Meanwhile the lookups through the same transport, recognition's included, send nothing and say how long they wait:
        // the rest began with the third refusal, after the pauses.
        vi.setSystemTime(new Date('2026-05-02T04:00:30Z'));
        await expect(carrier(fetcher).track({ number: IN_TRANSIT })).rejects.toMatchObject({ kind: 'rate_limited', reason: 'self_paced', retryAfterMs: 6_000 });
        await expect(carrier(fetcher).recognize!(IN_TRANSIT)).rejects.toMatchObject({ kind: 'rate_limited', reason: 'self_paced' });
        expect(fetcher).toHaveBeenCalledTimes(3);
        // Another transport is another address: it asks.
        const other = vi.fn<typeof fetch>(async () => reply(page('delivered')));
        await expect(carrier(other).track({ number: DELIVERED })).resolves.toMatchObject({ status: 'delivered' });
        // Refused again after the rest, the next one is twice as long, and never longer than two minutes.
        vi.setSystemTime(new Date('2026-05-02T04:00:40Z'));
        await expect(settled(carrier(fetcher).track({ number: DELIVERED }))).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 60_000 });
        expect(fetcher).toHaveBeenCalledTimes(6);
        vi.setSystemTime(new Date('2026-05-02T04:01:50Z'));
        await expect(settled(carrier(fetcher).track({ number: DELIVERED }))).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 120_000 });
        vi.setSystemTime(new Date('2026-05-02T04:04:00Z'));
        await expect(settled(carrier(fetcher).track({ number: DELIVERED }))).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 120_000 });
        expect(fetcher).toHaveBeenCalledTimes(12);
        // A reply after it ends the spell: the next refusal starts over.
        vi.setSystemTime(new Date('2026-05-02T04:06:30Z'));
        fetcher.mockResolvedValueOnce(reply(page('delivered')));
        await expect(carrier(fetcher).track({ number: DELIVERED })).resolves.toMatchObject({ status: 'delivered' });
        await expect(settled(carrier(fetcher).track({ number: DELIVERED }))).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
        expect(fetcher).toHaveBeenCalledTimes(16);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('sends the lookups through one transport one at a time, recognition included, and another transport alongside', async () => {
    let answer!: (response: Response) => void;
    const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(() => new Promise<Response>((resolve) => { answer = resolve; }))
      .mockImplementation(async () => reply(page('delivered')));
    const first = carrier(fetcher).track({ number: DELIVERED });
    const second = carrier(fetcher).recognize!(DELIVERED);
    const other = vi.fn<typeof fetch>(async () => reply(page('delivered')));
    await expect(carrier(other).track({ number: DELIVERED })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    answer(reply(page('delivered')));
    await expect(first).resolves.toMatchObject({ status: 'delivered' });
    await expect(second).resolves.toMatchObject({ known: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
    // Waiting for the turn spends the caller's budget.
    let hold!: (response: Response) => void;
    const slow = vi.fn<typeof fetch>().mockImplementationOnce(() => new Promise<Response>((resolve) => { hold = resolve; }))
      .mockImplementation(async () => reply(page('delivered')));
    const ahead = carrier(slow).track({ number: DELIVERED });
    await expect(carrier(slow).track({ number: IN_TRANSIT }, { budgetMs: 20 })).rejects.toMatchObject({ kind: 'budget' });
    hold(reply(page('delivered')));
    await expect(ahead).resolves.toMatchObject({ status: 'delivered' });
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [302, 'indeterminate'], [404, 'transport'], [410, 'transport'],
    [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'keeps HTTP %s as %s during retrieval and recognition, without a retry', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(page('not-found'), status));
      await expect(carrier(fetcher).track({ number: DELIVERED })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(DELIVERED)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

  it('tries once more after a failed connection, inside the caller\'s budget', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply(page('delivered')));
    await expect(carrier(flaky).track({ number: DELIVERED })).resolves.toMatchObject({ status: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const immediate = vi.fn<typeof fetch>().mockResolvedValue(reply(page('delivered')));
    await expect(carrier(immediate).track({ number: DELIVERED }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    await expect(carrier(immediate).track({ number: DELIVERED }, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(immediate).not.toHaveBeenCalled();
    const slow = vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    await expect(carrier(slow).track({ number: DELIVERED }, { budgetMs: 20.5 }))
      .rejects.toMatchObject({ kind: expect.stringMatching(/^(?:transport|budget)$/) });
    expect(slow.mock.calls.length).toBeLessThanOrEqual(2);
    expect(slow.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
    const large = vi.fn<typeof fetch>().mockResolvedValue(new Response(new Uint8Array(256 * 1024 + 1)));
    await expect(carrier(large).track({ number: DELIVERED })).rejects.toThrow('unexpectedly large');
  });

  it('routes a JS Express waybill, which detection settles, to the adapter, which names the destination courier', async () => {
    expect(detectCarrierMatch(DELIVERED)).toMatchObject({ carrier: 'js-express', confidence: 'high' });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(page('delivered')));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'js-express', source: 'js-express',
      result: { current_stage: 'delivered', delivery_carrier: 'straightship', delivery_tracking_number: 'STRCA0000000000018' } });
    expect(String(fetcher.mock.calls[0]![0])).toBe(JS_EXPRESS_TRACKER);
    expect(fetcher.mock.calls.filter(([url]) => String(url) === JS_EXPRESS_TRACKER)).toHaveLength(1);
  });

  it('answers a destination courier\'s waybill made after the parcel moved as transit, as the tracker reads every result', async () => {
    const rows = [row('2026-05-03 10:00:00', '', 'Waybill Generated for ZZ0000000000000'),
      row('2026-05-02 18:00:00', 'YYZ', 'Delivery to local courier')];
    // The parser keeps the row's own reading; the tracker's answer reads a registration after a movement as transit.
    expect(parseJsExpress(withList(rows), DELIVERED)).toMatchObject({ current_stage: 'registered' });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(JSON.stringify(withList(rows))));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'js-express', result: { current_stage: 'in_transit', events: [{ stage: 'in_transit' }, {}] } });
  });
});

describe('JS Express status vocabulary', () => {
  it('maps every wording it recorded to the stage recorded for it, and leaves records of data and forecasts out', () => {
    for (const entry of statuses.entries) {
      const description = entry.wording.replace('[C.…]', '[C.BAW000]'), wording = normalizeStatusWording(description);
      if (!('stage' in entry)) {
        expect(statusMap.stage(null, wording), entry.wording).toBeUndefined();
        expect(statusMapAnswer({ carrier: 'js-express', description }), entry.wording).toMatchObject({ kind: 'intentional_gap' });
        expect(jsExpressStage(description), entry.wording).toBeNull();
        continue;
      }
      expect(jsExpressMappedStage(description), entry.wording).toBe(entry.stage);
      expect(jsExpressStage(description), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
      // A parcel back at its depot reads by the scan before it, which the map alone does not see.
      if (/ zu \[C\.BAW000\] zurück/.test(description)) continue;
      expect(statusMap.stage(null, wording), entry.wording).toBe(entry.stage);
      expect(statusMapAnswer({ carrier: 'js-express', description }), entry.wording).toEqual({ kind: 'mapped', stage: entry.stage });
    }
    expect(statusMap.gaps.every(gap => gap.wording && gap.note)).toBe(true);
    for (const wording of ['constructor', 'toString', 'Sample delivered note']) expect(jsExpressMappedStage(wording), wording).toBeUndefined();
    expect(jsExpressStage('')).toBeNull();
    // The destination courier's waybill with its reference after the wording.
    const waybill = 'Waybill Generated for ZZ0000000000000';
    expect(jsExpressStage(waybill, 'OIT')).toEqual({ stage: 'registered', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: waybill })).toEqual({ kind: 'mapped', stage: 'registered' });
    expect(jsExpressMappedStage('Waybill Generated for the sample shop')).toBeUndefined();
  });

  it('reads a wording the map lacks by its code where the code settles the stage alone, and a gap whatever its code', () => {
    const unknown = 'Sample courier note';
    for (const [code, stage] of [['OIR', 'registered'], ['OPU', 'accepted'], ['DIG', 'out_for_delivery'], ['DOD', 'ready_for_pickup'],
      ['DDF', 'failed_attempt'], ['DSD', 'delivered']] as const) {
      expect(statusMap.stage(code, normalizeStatusWording(unknown)), code).toBe(stage);
      expect(jsExpressStage(unknown, code), code).toEqual({ stage, source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'js-express', providerCode: code, description: unknown }), code).toEqual({ kind: 'mapped', stage });
    }
    // Most rows are OIT whatever happened, and the courier's exceptions DDE, a forward among them: those take the wording.
    for (const code of ['OIT', 'DDE', 'OCP', 'DCF', '7']) expect(statusMap.stage(code, normalizeStatusWording(unknown)), code).toBeUndefined();
    expect(jsExpressStage('Alert, Forwarded -> Your item was forwarded to a different address', 'DDE')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // iMile's German centres name who took the parcel; iMile's reading delivers it under any code.
    expect(jsExpressStage('【Sample01】Delivered, receiver type:【Neighbour】.', 'OIT')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    // The wording's map comes first, and a record of data stays a gap under any code.
    expect(statusMap.stage('DSD', normalizeStatusWording('Item has been collected'))).toBe('accepted');
    const gap = statuses.entries.find((entry) => !('stage' in entry))!.wording;
    expect(statusMap.stage('OIR', normalizeStatusWording(gap))).toBeUndefined();
    expect(jsExpressStage(gap, 'OIR')).toBeNull();
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: gap })).toMatchObject({ kind: 'intentional_gap' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: 'Data received from customer' })).toMatchObject({ kind: 'intentional_gap' });
    expect(jsExpressStage('Data received from customer', 'OIT')).toBeNull();
    // A bare collection or receipt is the journey going on under OIT; a code that settles the stage reads it, and
    // without a code it has no stage.
    for (const wording of ['Collected', 'Received']) {
      expect(jsExpressStage(wording, 'OIT'), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: wording }), wording).toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(jsExpressStage(wording, 'DSD'), wording).toEqual({ stage: 'delivered', source: 'carrier_map' });
      expect(jsExpressStage(wording), wording).toBeNull();
    }
    // USPS's acceptance under OIT is the last mile taking over a parcel on its way; without a code the shared rules read it.
    const usps = 'Sample IL DISTRIBUTION CENTER, Accepted at USPS Facility';
    expect(jsExpressStage(usps, 'OIT')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: usps })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(jsExpressStage(usps)?.stage).toBe('accepted');
  });

  it('reads the hand-over to DPD after the destination\'s clearance as the parcel on its way', () => {
    expect(jsExpressStage('Parcel handed to DPD', 'OIT')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: 'Parcel handed to DPD' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it('reads the return delivered to the returns service that takes parcels back for the sender as returned', () => {
    expect(jsExpressStage('Returned to Pactic', 'DRS')).toEqual({ stage: 'returned', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'DRS', description: 'Returned to Pactic' })).toEqual({ kind: 'mapped', stage: 'returned' });
  });
});

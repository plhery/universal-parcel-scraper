import { readFileSync } from 'node:fs';
import { DateTime } from 'luxon';
import { describe, expect, it, vi } from 'vitest';
import { sameInstantIdentityPolicy } from '../../app.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import type { CarrierEvent } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { isoTime } from '../../core/time/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter, BytTracker } from './adapter.js';
import { BYT_ORIGIN, parseBytPage, parseBytTrack, splitBytRow } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = 'BYT73915820461937';
const REFERENCE = 'FC9031857264013';
const UNKNOWN = 'BYT73915820461945';
// The shape of a client number BYT's tracker answered with its own warehouse scans.
const SHORT = 'YY739158204';
const GOFO = 'GFUS62804719350286';
const SPEEDX = 'SPXAAA000000000000000001';
// Noon in Beijing on 10 March, after the fixture's rows.
const READ_AT = Date.parse('2026-03-10T04:00:00Z');
type Reply = [{ data: [Record<string, unknown> & { trackDetails: ({ track_content: string } & Record<string, string>)[] }] }];
const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const track = (edit: (record: Reply[0]['data'][0]) => void = () => {}) => {
  const reply = structuredClone(fixture('track')) as Reply;
  edit(reply[0].data[0]);
  return reply;
};
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

it.each(['Clearance agency picked', 'Package picked up by last-mile carrier'])('reads the BYT handover %s as transit', (wording) => {
  const payload = track((record) => { record.trackDetails[0]!.track_content = wording; });
  expect(parseBytTrack(payload, NUMBER, READ_AT)?.events?.[0]).toMatchObject({
    description: wording, stage: 'in_transit', stage_source: 'carrier_map',
  });
});

describe('BYT numbers', () => {
  it('claims BYT and fourteen digits, and nothing shorter, longer or under another prefix', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'byt', confidence: 'high', candidates: ['byt'] });
    for (const other of ['BYT7391582046193', 'BYT739158204619370', 'BYS73915820461937', 'XBYT73915820461937', 'BYT7391582046193A']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('byt');
    }
    // Its last five digits are no postcode: Colis Privé's numbers open with two letters at most.
    expect(detectCarrierMatch('BYT73915820A61937').candidates ?? []).not.toContain('colis-prive');
  });

  it('suggests YY and nine digits, which its own tracker answered, for recognition to ask', () => {
    expect(detectCarrierMatch(SHORT)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(detectCarrierMatch(SHORT).candidates).toContain('byt');
    expect(recognitionAskedCarriers(SHORT)).toContain('byt');
    // China Post's S10 under YY keeps its country, and other lengths and prefixes are not BYT's.
    for (const other of [`${SHORT}CN`, 'YY73915820', 'YY7391582046', 'XY739158204', 'YYY739158204']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('byt');
    }
  });
});

describe('BYT tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number over HTTPS', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('track')));
    await expect(new BytTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER.toLowerCase())).resolves.toMatchObject({ current_stage: 'customs' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${BYT_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
    // The number never travels in the clear: the tracker's HTTPS host answers as its plain-HTTP port does.
    expect(BYT_ORIGIN).toBe('https://tms.byt56.com.cn');
    expect(String(url)).toMatch(/^https:\/\//);
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'byt', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads its rows on Beijing time without their Chinese copies, the placeholder place or the shipper, and names the recipient', () => {
    const result = parseBytTrack(track(), NUMBER, READ_AT)!;
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'customs', current_stage_source: 'carrier_map',
      last_status_text: 'Destination country customs clearance begins', last_update: '2026-03-08T23:49:00+08:00',
      service_name: 'Synthetic Line', destination_country: 'US',
    });
    expect(result.events!.map((event) => [event.time, event.description, event.location, event.provider_code, event.stage])).toEqual([
      ['2026-03-08T23:49:00+08:00', 'Destination country customs clearance begins', undefined, undefined, 'customs'],
      ['2026-03-08T19:21:00+08:00', 'The flight has landed', undefined, undefined, 'in_transit'],
      ['2026-03-06T10:16:49+08:00', 'Package handed over to airline', undefined, undefined, 'in_transit'],
      ['2026-03-06T10:03:25+08:00', 'Customs export clearance completed', undefined, undefined, 'in_transit'],
      ['2026-03-05T13:27:42+08:00', `The warehouse changed the last-mile vendor due to the weight difference, the new tracking number is ${GOFO}`,
        undefined, undefined, 'in_transit'],
      ['2026-03-04T13:21:21+08:00', 'Package departed from the warehouse', undefined, 'SHIPMENT', 'in_transit'],
      ['2026-03-04T09:34:52+08:00', 'Parcel Data Received', undefined, undefined, 'registered'],
      ['2026-03-04T09:06:34+08:00', 'Package received & scanned at warehouse', undefined, 'ARRIVAL', 'accepted'],
    ]);
    expect(result.canonical_tracking_number).toBeUndefined();
    expect(result).toMatchObject({ receiver_name: 'Synthetic Recipient' });
    const text = JSON.stringify(result);
    for (const value of ['中文', 'The carrier', 'Synthetic Shop', REFERENCE]) expect(text, value).not.toContain(value);
    expect(parseBytTrack(track(), REFERENCE, READ_AT)).toMatchObject({ canonical_tracking_number: NUMBER });
  });

  it('keeps a copy that is the only wording, and other places', () => {
    expect(splitBytRow('(中文:包裹已签收)', 'The carrier')).toEqual({ content: '包裹已签收', location: '' });
    expect(splitBytRow('Arrived at hub (Los Angeles)（中文：到达）', 'Los Angeles')).toEqual({ content: 'Arrived at hub (Los Angeles)', location: 'Los Angeles' });
    expect(splitBytRow('Package handed over to airline', '')).toEqual({ content: 'Package handed over to airline', location: '' });
    expect(splitBytRow('Arrived at airport,waitting for departure(Arrived at airport,waitting for departure)', ''))
      .toEqual({ content: 'Arrived at airport,waitting for departure', location: '' });
    expect(splitBytRow('Arrived at hub (Los Angeles)', '')).toEqual({ content: 'Arrived at hub (Los Angeles)', location: '' });
  });

  it("reads China Post's step labels in the place field as no place, keeping the town in 【】 and the airport's code", () => {
    for (const [content, location, place] of [
      ['目的地转运【目的地转运】', '目的地转运', ''], ['Destination transfer', '目的地转运', ''],
      ['邮件到达处理中心【达到处理中心】', '达到处理中心', ''], ['邮件离开处理中心【离开处理中心】', '离开处理中心', ''],
      ['邮件到达始发地海关【等待出口清关】，等待清关', '等待出口清关', ''], ['出口清关完成【出口清关完成】', '出口清关完成', ''],
      ['目的国清关完成【目的国清关完成】', '目的国清关完成', ''], ['抵达', '到达目的地机场', ''],
      ['离开收寄点【离开收寄机构【示例】】', '离开收寄机构【示例】', '示例'], ['启运', '航班起飞,启运,PVG', 'PVG'],
      // A town, or a country, stays a place.
      ['中国邮政已收取邮件', '上海市', '上海市'], ['邮件到达处理中心【UNITED STATES NY 美国】', '美国', '美国'],
      ['邮件到达处理中心', '上海国际邮件处理中心', '上海国际邮件处理中心'],
    ] as const) expect(splitBytRow(content, location).location, location).toBe(place);
    // The rows stored with the label as their place are the same scans.
    const policy = sameInstantIdentityPolicy('byt', { supportsScanMatching: true })!;
    const scan = { stage: 'in_transit', description: '目的地转运【目的地转运】', providerCode: '', location: '' };
    expect(policy.matches!(scan, { ...scan, location: '目的地转运' })).toBe(true);
    expect(policy.matches!({ ...scan, description: '启运', location: 'PVG' }, { ...scan, description: '启运', location: '航班起飞,启运,PVG' })).toBe(true);
  });

  it('reads GOFO’s scans and label on GOFO’s clocks, and its own rows beside them on Beijing’s', () => {
    // Live shape: GOFO's own reply gives the hub scan and the label at the same digits, 14 and 16 hours after them on Beijing's clock.
    const result = parseBytTrack(track((record) => {
      const base = record.trackDetails[0]!;
      const row = (date: string, content: string, place: string) => ({ ...base, track_date: date, track_content: content, track_location: place,
        track_createdate: '2026-03-09 21:00:00' });
      record.trackDetails.unshift(row('2026-03-09 04:12:40', 'Loaded on Vehicle', 'Example Town,GA'),
        row('2026-03-09 02:02:14', 'Arrived at GOFO Regional Hub', 'Melrose Park'), row('2026-03-05 00:56:11', 'Shipping Label Created', ''));
    }), NUMBER, READ_AT)!;
    const event = (description: string) => result.events!.find((row) => row.description === description);
    expect(event('Loaded on Vehicle')).toMatchObject({ time: '2026-03-09T04:12:40-04:00', time_zone: 'America/New_York' });
    expect(event('Arrived at GOFO Regional Hub')).toMatchObject({ time: '2026-03-09T02:02:14-05:00', time_zone: 'America/Chicago' });
    expect(event('Shipping Label Created')).toMatchObject({ time: '2026-03-05T00:56:11-08:00', time_zone: 'America/Los_Angeles' });
    expect(event('The flight has landed')).toMatchObject({ time: '2026-03-08T19:21:00+08:00' });
    // Each takes over the row stored from it on Beijing's clock, which shows its wall clock there.
    const { relabelledFrom } = sameInstantIdentityPolicy('byt', { supportsScanMatching: true })!;
    for (const [stored, description] of [['2026-03-08T20:12:40Z', 'Loaded on Vehicle'], ['2026-03-04T16:56:11Z', 'Shipping Label Created']] as const) {
      expect(DateTime.fromISO(stored, { zone: relabelledFrom! }).toFormat("yyyy-MM-dd'T'HH:mm:ss")).toBe(event(description)!.time!.slice(0, 19));
    }
  });

  it('keeps GOFO’s hub scan without its town on the hub’s wall clock, unless BYT wrote it before a US clock reached it', () => {
    const hub = (written: string) => parseBytTrack(track((record) => {
      record.trackDetails.unshift({ ...record.trackDetails[0]!, track_date: '2026-03-09 02:02:14', track_content: 'Arrived at GOFO Regional Hub', track_location: '',
        track_createdate: written });
    }), NUMBER, READ_AT)!;
    const copied = hub('2026-03-09 21:00:00');
    expect(copied.events![0]).toMatchObject({ description: 'Arrived at GOFO Regional Hub', local_time: '2026-03-09T02:02:14' });
    expect(copied.events![0]).not.toHaveProperty('time');
    // The destination dates it, after the landing on Beijing's clock.
    expect(dateLocalClocks('byt', copied, READ_AT).events![0]).toMatchObject({ time: '2026-03-09T02:02:14-04:00', time_zone: 'America/New_York' });
    expect(hub('2026-03-09 04:00:00').events!.find((row) => row.description === 'Arrived at GOFO Regional Hub')).toMatchObject({ time: '2026-03-09T02:02:14+08:00' });
  });

  it('hands the parcel to GOFO under the number the warehouse gives, and only to a carrier claiming it whole', () => {
    expect(parseBytTrack(track(), NUMBER, READ_AT)).toMatchObject({ delivery_carrier: 'gofo', delivery_tracking_number: GOFO });
    // A number no partner claims is still the delivery carrier's number, its carrier unnamed.
    const unclaimed = parseBytTrack(track((record) => {
      for (const row of record.trackDetails) row.track_content = row.track_content.replaceAll(GOFO, 'ZZ0000000001');
    }), NUMBER, READ_AT)!;
    expect(unclaimed).toMatchObject({ delivery_tracking_number: 'ZZ0000000001' });
    expect(unclaimed).not.toHaveProperty('delivery_carrier');
    // Sunyou's departure names the last mile's number: Speedaf's, in Nigeria.
    const sunyou = parseBytTrack(track((record) => {
      record.consigneeCountry = 'NG';
      record.trackDetails[3]!.track_content = 'Departed Sunyou Facility, Carrier Tracking Number: NG120000000001';
    }), NUMBER, READ_AT)!;
    expect(deliveryHandoff('byt', NUMBER, sunyou)).toEqual({ carrier: 'speedaf', number: 'NG120000000001', basis: 'reference' });
    // A record with its own transfer number holds the delivery carrier's: no row's number replaces it.
    const transferred = parseBytTrack(track((record) => { record.business_channeltransfercode = 'ZZ0000000002'; }), NUMBER, READ_AT)!;
    expect(transferred.delivery_carrier ?? transferred.delivery_tracking_number).toBeUndefined();
    const none = parseBytTrack(track((record) => { record.trackDetails = record.trackDetails.filter((row) => !row.track_content.includes(GOFO)); }), NUMBER, READ_AT)!;
    expect(none.delivery_carrier ?? none.delivery_tracking_number).toBeUndefined();
  });

  it('hands the parcel to the carrier whose waybill is a row of its own, which it leaves out, and to nobody under another number', () => {
    const bare = (waybill: string) => parseBytTrack(track((record) => {
      for (const row of record.trackDetails) if (row.track_content.includes(GOFO)) row.track_content = waybill;
    }), NUMBER, READ_AT)!;
    const handed = bare(GOFO);
    expect(handed).toMatchObject({ delivery_carrier: 'gofo', delivery_tracking_number: GOFO });
    expect(handed.events!.some((event) => event.description === GOFO)).toBe(false);
    // As the newest row it leaves the scan under it to speak, at that scan's time.
    const last = parseBytTrack(track((record) => { record.trackDetails.unshift({ ...record.trackDetails[0]!, track_content: GOFO }); }), NUMBER, READ_AT)!;
    expect(last).toMatchObject({ last_status_text: last.events![0]!.description, last_update: last.events![0]!.time ?? null });
    expect(last.last_status_text).not.toBe(GOFO);
    for (const [carrier, waybill] of [['speedx', SPEEDX], ['usps', '420000009210090000000012345679']] as const) {
      expect(deliveryHandoff('byt', NUMBER, bare(waybill))).toMatchObject({ carrier, number: waybill });
    }
    const unclaimed = bare('ZZ00000000010');
    expect(unclaimed.delivery_carrier ?? unclaimed.delivery_tracking_number).toBeUndefined();
    // The result says that number nowhere else, so its row stays.
    expect(unclaimed.events!.find((event) => event.description === 'ZZ00000000010')).not.toHaveProperty('stage');
    expect(statusMapAnswer({ carrier: 'byt', providerCode: null, description: GOFO }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
    for (const description of ['ABCDEF000000000000000001', '000000000000000000000000000001']) {
      expect(statusMapAnswer({ carrier: 'byt', providerCode: null, description }))
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
    }
  });

  it('reads SpeedX’s scans on the town’s clock after a row that is its waybill', () => {
    const read = (waybill: string) => parseBytTrack(track((record) => {
      const row = (content: string, place: string, clock: string) =>
        ({ ...record.trackDetails[0]!, track_content: content, track_location: place, track_date: clock, track_createdate: '2026-03-10 11:00:00' });
      record.trackDetails.unshift(row('Delivered. Position: Front door(中文:Delivered. Position: Front door)', 'Example Town, IL 00000', '2026-03-09 13:21:01'),
        row(waybill, '', '2026-03-08 12:18:10'));
    }), NUMBER, READ_AT)!.events!.find((event) => event.stage === 'delivered');
    expect(read(SPEEDX)).toMatchObject({ time: '2026-03-09T13:21:01-05:00', time_zone: 'America/Chicago' });
    expect(read('ZZ00000000010')).toMatchObject({ time: '2026-03-09T13:21:01+08:00' });
  });

  it.each([
    ['中国邮政已收取邮件', 'in_transit'], ['离开收寄点【离开收寄机构【示例】】', 'in_transit'], ['邮件到达处理中心【达到处理中心】', 'in_transit'],
    ['邮件离开处理中心【离开处理中心】', 'in_transit'], ['邮件到达始发地海关【等待出口清关】，等待清关', 'in_transit'], ['抵达', 'in_transit'],
    ['目的地转运【目的地转运】', 'in_transit'], ['出口清关完成【出口清关完成】', 'in_transit'], ['目的国清关完成【目的国清关完成】', 'in_transit'],
    ['arrived at airport,waitting for departure(arrived at airport,waitting for departure)', 'in_transit'],
    ['Votre colis est pris en charge par Colis Privé. Il va être expédié vers notre agence régionale de distribution.', 'in_transit'],
    ['Votre colis est arrivé sur notre agence régionale de distribution.', 'in_transit'], ['Delivered, Left with Individual', 'delivered'],
  ])('reads the relayed scan %s', (description, stage) => {
    expect(statusMapAnswer({ carrier: 'byt', providerCode: null, description })).toEqual({ kind: 'mapped', stage });
  });

  it.each([
    ['Acceptance -> Your item was accepted at 11:20 am on March 4, 2026 in CHINA.', 'in_transit'],
    ['Processed Through USPS Facility -> Your item has been processed through our facility in EXAMPLETOWN at 4:35 pm on March 6, 2026.', 'in_transit'],
    ['Arrived at USPS Facility -> Your item arrived at our USPS facility in EXAMPLETOWN ZZ DISTRIBUTION CENTER on March 7, 2026 at 6:12 am. '
      + 'The item is currently in transit to the destination.', 'in_transit'],
    ['Arrived at USPS Facility -> Your item arrived at our SAMPLE CITY ZZ DISTRIBUTION CENTER destination facility on March 8, 2026 at 3:41 pm. '
      + 'The item is currently in transit to the destination.', 'in_transit'],
    ['Departed USPS Facility -> Your item departed our USPS facility in EXAMPLETOWN ZZ PACKAGE SORTING CENTER on March 8, 2026 at 8:05 am. '
      + 'The item is currently in transit to the destination.', 'in_transit'],
    ['Available for Pickup -> Your item arrived at the EXAMPLETOWN, ZZ post office at 9:14 am on March 9, 2026 and is ready for pickup. '
      + 'Your item may be picked up at EXAMPLETOWN, 1 EXAMPLE ST, EXAMPLETOWN, ZZ 00000, M-F 0900-1700; SAT 0900-1200.', 'ready_for_pickup'],
  ])('reads USPS\'s status relayed with its sentence after an arrow by the status: %s', (description, stage) => {
    expect(statusMapAnswer({ carrier: 'byt', providerCode: null, description })).toEqual({ kind: 'mapped', stage });
  });

  it('stages a relayed USPS row with its sentence by the carrier\'s map, and leaves a status it does not know to the shared rules', () => {
    const description = 'Departed USPS Facility -> Your item departed our USPS facility in EXAMPLETOWN ZZ DISTRIBUTION CENTER on March 9, 2026 '
      + 'at 5:50 am. The item is currently in transit to the destination.';
    const payload = track((record) => { record.trackDetails[0]!.track_content = description; });
    expect(parseBytTrack(payload, NUMBER, READ_AT)?.events?.[0]).toMatchObject({ description, stage: 'in_transit', stage_source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'byt', providerCode: null, description: 'Synthetic Status -> Your item did something.' })).toEqual({ kind: 'unknown' });
  });

  it.each([
    ['The email has been sorted at the [Example Cross-Border Department] and is ready to be sent out', 'in_transit'],
    ['The email has left the [Example Cross-Border Department] and is currently being sent to [Exampletown]', 'in_transit'],
    ['The email has left the International Exchange Bureau and is currently en route to the next destination', 'in_transit'],
    ['The email has left the [International Exchange Bureau]', 'in_transit'],
  ])('reads China Post\'s scan relayed in English, its places in square brackets: %s', (description, stage) => {
    expect(statusMapAnswer({ carrier: 'byt', providerCode: null, description })).toEqual({ kind: 'mapped', stage });
    const payload = track((record) => { record.trackDetails[0]!.track_content = description; });
    expect(parseBytTrack(payload, NUMBER, READ_AT)?.events?.[0]).toMatchObject({ description, stage, stage_source: 'carrier_map' });
  });

  it('reads its own rows beside USPS\'s round and pickup as those steps, so the newest at a minute does not step the parcel back', () => {
    const rows = [
      ['Arriving at overseas self pickup point', '2026-03-09 21:15:00'],
      ['Available for Pickup -> Your item arrived at the EXAMPLETOWN, ZZ post office at 9:15 am on March 9, 2026 and is ready for pickup. '
        + 'Your item may be picked up at EXAMPLETOWN, 1 EXAMPLE ST, EXAMPLETOWN, ZZ 00000, M-F 0900-1700.', '2026-03-09 21:15:00'],
      ['Arrange delivery in the United States', '2026-03-09 19:40:00'],
      ['Out for Delivery', '2026-03-09 19:40:00'],
      ['Arrived at the delivery office in the United States', '2026-03-09 19:25:00'],
      ['Arrived at Post Office', '2026-03-09 19:25:00'],
    ] as const;
    // The reply lists rows newest first, BYT's own above USPS's at the same minute.
    const read = (newest: number) => parseBytTrack(track((record) => {
      const template = record.trackDetails[0]!;
      record.trackDetails = rows.slice(newest).map(([content, date]) => ({ ...template, track_content: content, track_date: date,
        track_createdate: '2026-03-10 08:00:00' }));
    }), NUMBER, READ_AT)!;
    const pickup = read(0);
    expect(pickup).toMatchObject({ current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map' });
    expect(pickup.events!.map((event) => [event.description?.slice(0, 24), event.stage, event.stage_source])).toEqual([
      ['Arriving at overseas sel', 'ready_for_pickup', 'carrier_map'], ['Available for Pickup -> ', 'ready_for_pickup', 'carrier_map'],
      ['Arrange delivery in the ', 'out_for_delivery', 'carrier_map'], ['Out for Delivery', 'out_for_delivery', 'carrier_map'],
      ['Arrived at the delivery ', 'in_transit', 'carrier_map'], ['Arrived at Post Office', 'in_transit', 'carrier_map'],
    ]);
    expect(read(2)).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Arrange delivery in the United States' });
  });

  it('names the post office a parcel waits at, which USPS\'s row gives as its place, until the parcel is delivered', async () => {
    const office = 'EXAMPLETOWN 1 EXAMPLE ST EXAMPLETOWN IL 60000-9998 Mon-Fri 9:00 AM-4:00 PMSat 9:00 AM-10:00 AM-05:00';
    const answer = (rows: readonly (readonly [string, string, string])[]) => new BytTracker({ recorder: NOOP_RECORDER,
      fetcher: vi.fn<typeof fetch>().mockImplementation(async () => json(track((record) => {
        const template = record.trackDetails[0]!;
        record.trackDetails = rows.map(([content, date, location]) => ({ ...template, track_content: content, track_date: date,
          track_location: location, track_createdate: '2026-03-10 08:00:00' }));
      }))) }).fetch(NUMBER);
    const waiting = [['Available for Pickup', '2026-03-09 09:15:00', office], ['Arrived at Post Office', '2026-03-09 07:25:00', 'EXAMPLETOWN;IL;00000;-05:00']] as const;
    const result = await answer(waiting);
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'EXAMPLETOWN Post Office\n1 EXAMPLE ST\nEXAMPLETOWN, IL 60000' });
    expect(result.events!.map((event) => [event.location, event.time])).toEqual([
      ['EXAMPLETOWN, IL 60000', '2026-03-09T09:15:00-05:00'], ['EXAMPLETOWN, IL, US', '2026-03-09T07:25:00-05:00']]);
    const delivered = await answer([['Delivered, Front Door/Porch', '2026-03-09 12:58:00', 'EXAMPLETOWN;IL;00000;-05:00'], ...waiting]);
    expect(delivered).toMatchObject({ current_stage: 'delivered', events: [{}, { location: 'EXAMPLETOWN, IL 60000' }, {}] });
    expect(delivered).not.toHaveProperty('pickup_point');
  });

  // BYT dates USPS's rows on Beijing's clock at the facility's wall clock, the offset written after USPS's place.
  // The United States went on summer time on 8 March.
  const USPS_ROWS = [
    ['Arriving at overseas self pickup point', '2026-03-09 09:15:00', ''],
    ['Available for Pickup -> Your item arrived at the EXAMPLETOWN, IL post office at 9:15 am on March 9, 2026 and is ready for pickup.',
      '2026-03-09 09:15:00', 'ZZ;;-05:00'],
    ['Out for Delivery', '2026-03-09 07:40:00', 'EXAMPLETOWN;IL;00000;-05:00'],
    ['Arriving at the destination', '2026-03-08 22:05:00', 'US+08:00'],
    ['Arrived at USPS Facility', '2026-03-08 22:05:00', ';IL;;-05:00'],
    ['Departed USPS Facility', '2026-03-08 06:30:00', 'OH;;-05:00'],
    ['Package arrived at destination country', '2026-03-07 15:42:00', ''],
    ['Acceptance -> Your item was accepted at 11:20 am on March 4, 2026 in CHINA.', '2026-03-04 11:20:00', 'NA;;-05:00'],
  ] as const;
  const parseRows = (rows: readonly (readonly [string, string, string])[]) => parseBytTrack(track((record) => {
    const template = record.trackDetails[0]!;
    record.trackDetails = rows.map(([content, date, location]) => ({ ...template, track_content: content, track_date: date,
      track_location: location, track_createdate: '2026-03-10 08:00:00' }));
  }), NUMBER, READ_AT)!;
  const uspsLeg = () => parseRows(USPS_ROWS);
  const clocks = (events: readonly CarrierEvent[]) => events.map((event) => [event.description?.slice(0, 24), event.time, event.location,
    event.local_time, event.time_zone, event.time_zone_basis]);
  const newestFirst = (events: readonly CarrierEvent[]) => events.every((event, index) => index === 0
    || Date.parse(events[index - 1]!.time!) >= Date.parse(event.time!));

  it('reads a USPS row at the offset its place states when a state of the row keeps it, and BYT\'s own row beside it on that clock', () => {
    expect(clocks(uspsLeg().events!)).toEqual([
      // BYT's own row at USPS's wall clock, to the second, is read under its offset, the zone named as the neighbour's.
      ['Arriving at overseas sel', '2026-03-09T09:15:00-05:00', undefined, '2026-03-09T09:15:00', 'America/Chicago', 'neighbour'],
      // "ZZ" is no state and shows no place; the state USPS's sentence names keeps the offset.
      ['Available for Pickup -> ', '2026-03-09T09:15:00-05:00', undefined, undefined, undefined, undefined],
      ['Out for Delivery', '2026-03-09T07:40:00-05:00', 'EXAMPLETOWN, IL, US', undefined, undefined, undefined],
      // So is BYT's own row under the platform's "+08:00" at a USPS row's second.
      ['Arriving at the destinat', '2026-03-08T22:05:00-05:00', 'US', '2026-03-08T22:05:00', 'America/Chicago', 'neighbour'],
      ['Arrived at USPS Facility', '2026-03-08T22:05:00-05:00', 'IL, US', undefined, undefined, undefined],
      // Before the first row a state confirms, rows keep the platform's reading: an offset the state did not keep then,
      // and a row with no offset.
      ['Departed USPS Facility', '2026-03-08T06:30:00+08:00', 'OH, US', undefined, undefined, undefined],
      ['Package arrived at desti', '2026-03-07T15:42:00+08:00', undefined, undefined, undefined, undefined],
      // USPS's acceptance in China comes at China's wall clock under "NA".
      ['Acceptance -> Your item ', '2026-03-04T11:20:00+08:00', undefined, undefined, undefined, undefined],
    ]);
  });

  // A parcel on its way through the United States: USPS's rows under "US-05:00" or a facility's name with its offset, and
  // China's under "-05:00" before the US leg.
  const MIXED_ROWS = [
    ['In Transit to Next Facility', '2026-03-09 05:50:00', 'US-05:00'],
    ['Departed USPS Facility', '2026-03-09 02:10:00', 'EXAMPLE ZZ DISTRIBUTION CENTER-05:00'],
    ['Arriving at the destination', '2026-03-08 22:05:00', 'US+08:00'],
    ['Arrived at USPS Facility', '2026-03-08 22:05:00', ';IL;;-05:00'],
    ['Package arrived at destination country', '2026-03-07 15:42:00', 'US+08:00'],
    ['Origin Post is Preparing Shipment', '2026-03-05 10:00:00', 'US-05:00'],
    ['Processed Through Facility', '2026-03-05 08:30:00', 'SAMPLE HUB, CHINA-05:00'],
  ] as const;

  it('reads every row of the US leg under a US offset, so that its newest USPS row stays newest, and China\'s "-05:00" on Beijing time', () => {
    const { events } = parseRows(MIXED_ROWS);
    expect(clocks(events!)).toEqual([
      ['In Transit to Next Facil', '2026-03-09T05:50:00-05:00', 'US', undefined, undefined, undefined],
      ['Departed USPS Facility', '2026-03-09T02:10:00-05:00', 'EXAMPLE ZZ DISTRIBUTION CENTER', undefined, undefined, undefined],
      ['Arriving at the destinat', '2026-03-08T22:05:00-05:00', 'US', '2026-03-08T22:05:00', 'America/Chicago', 'neighbour'],
      ['Arrived at USPS Facility', '2026-03-08T22:05:00-05:00', 'IL, US', undefined, undefined, undefined],
      ['Package arrived at desti', '2026-03-07T15:42:00+08:00', 'US', undefined, undefined, undefined],
      ['Origin Post is Preparing', '2026-03-05T10:00:00+08:00', 'US', undefined, undefined, undefined],
      ['Processed Through Facili', '2026-03-05T08:30:00+08:00', 'SAMPLE HUB, CHINA', undefined, undefined, undefined],
    ]);
    expect(newestFirst(events!)).toBe(true);
  });

  it('reads BYT\'s own row beside a delivery or a post office whose place USPS\'s row writes out, on the last state\'s zone', () => {
    const { events } = parseRows([['[United States] has been delivered', '2026-03-09 14:42:00', 'US+08:00'],
      ['Delivered, Front Door/Porch', '2026-03-09 14:42:00', 'EXAMPLETOWN, IL -05:00'],
      ['Arriving at overseas self pickup point', '2026-03-09 11:28:00', ''],
      ['Available for Pickup', '2026-03-09 11:28:00', 'EXAMPLETOWN 1 EXAMPLE ST EXAMPLETOWN IL 60000-9998 Mon-Fri 9:00 AM-4:00 PM-05:00'],
      ...MIXED_ROWS]);
    expect(events!.slice(0, 4).map((event) => [event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-03-09T14:42:00-05:00', 'America/Chicago', 'neighbour'], ['2026-03-09T14:42:00-05:00', undefined, undefined],
      ['2026-03-09T11:28:00-05:00', 'America/Chicago', 'neighbour'], ['2026-03-09T11:28:00-05:00', undefined, undefined]]);
    expect(events![4]).toMatchObject({ description: 'In Transit to Next Facility', time: '2026-03-09T05:50:00-05:00' });
  });

  it('leaves the whole record on Beijing time when a row of the US leg cannot be placed', () => {
    // BYT's own row on the leg with no offset and no USPS row at its second.
    const { events } = parseRows([...MIXED_ROWS.slice(0, 2), ['Package arrived at destination country', '2026-03-09 01:00:00', ''],
      ...MIXED_ROWS.slice(2)]);
    expect(events!.every((event) => event.time?.endsWith('+08:00') && !event.time_zone)).toBe(true);
    expect(events![0]).toMatchObject({ description: 'In Transit to Next Facility', time: '2026-03-09T05:50:00+08:00' });
    expect(newestFirst(events!)).toBe(true);
  });

  it('lets a USPS row and BYT\'s own beside it take over the rows an earlier release stored on Beijing\'s clock and at USPS\'s place as written', () => {
    const policy = sameInstantIdentityPolicy('byt', { supportsScanMatching: true })!;
    expect(policy).toMatchObject({ storedSources: ['byt'], requireProviderCode: false, matchEachScan: true, relabelledFrom: 'Asia/Shanghai' });
    // The instant stored before, read on Beijing's clock, shows the wall clock the scan now carries under its offset.
    const wall = (time: string, zone?: string) => DateTime.fromISO(time, zone ? { zone } : { setZone: true }).toFormat("yyyy-MM-dd'T'HH:mm:ss");
    for (const event of uspsLeg().events!.filter((shown) => shown.time?.endsWith('-05:00'))) {
      expect(wall(isoTime(event.time!.slice(0, 19), 'Asia/Shanghai')!.iso, policy.relabelledFrom)).toBe(wall(event.time!));
    }
    const scan = { stage: 'in_transit', description: 'Arrived at USPS Facility', providerCode: '', location: 'IL, US' };
    expect(policy.matches!(scan, { ...scan, location: 'IL;;-05:00' })).toBe(true);
    expect(policy.matches!({ ...scan, location: 'EXAMPLETOWN, IL, US' }, { ...scan, location: 'EXAMPLETOWN;IL;;-05:00' })).toBe(true);
    expect(policy.matches!({ ...scan, location: '' }, { ...scan, location: 'NA;;-05:00' })).toBe(true);
    // So does a row whose place kept the offset after it.
    expect(policy.matches!({ ...scan, location: 'US' }, { ...scan, location: 'US-05:00' })).toBe(true);
    for (const other of [{ ...scan, location: 'OH;;-05:00' }, { ...scan, location: 'EXAMPLETOWN;IL;;-05:00' },
      { ...scan, location: 'IL;;-05:00', description: 'Departed USPS Facility' }, { ...scan, location: 'IL;;-05:00', stage: 'out_for_delivery' }]) {
      expect(policy.matches!(scan, other)).toBe(false);
    }
  });

  it('reads the page’s unknown-number answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${BYT_ORIGIN}/trackIndex.htm`);
    expect(() => parseBytPage(page('page-unknown'), UNKNOWN, READ_AT)).toThrow('could not locate');
  });

  it('recognizes a waybill the tracker holds and the page’s unknown answer', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('track')))
      .mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('maps every wording it lists by wording alone, and the app reads the map', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage ?? undefined);
      // A row listed without a stage is a notice that keeps the stage of the scan before it.
      if (!entry.stage) {
        expect(statusMapAnswer({ carrier: 'byt', providerCode: null, description: entry.wording }), entry.wording)
          .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
      }
    }
    expect(statusMapAnswer({ carrier: 'byt', providerCode: 'ARRIVAL', description: 'Package received & scanned at warehouse' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'byt', providerCode: null, description: 'Shipment is in transit to next facility' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'byt', providerCode: null, description: 'Origin Post is Preparing Shipment -> '
      + 'We have received notice that the originating post is preparing to dispatch this mail piece.' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
    expect(statusMapAnswer({ carrier: 'byt', providerCode: null,
      description: `The warehouse changed the last-mile vendor due to the weight difference, the new tracking number is ${GOFO}` }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    for (const description of ['Flight ETD Jan 5.', 'Flight ETA Jan 12.']) {
      expect(statusMapAnswer({ carrier: 'byt', providerCode: null, description }), description)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/forecast, so the parcel keeps the stage/) });
    }
    expect(statusMapAnswer({ carrier: 'byt', providerCode: null, description: '合成的记录' })).toEqual({ kind: 'unknown' });
  });

  it('reads a partner sorting centre’s scans, the import clearance’s submission, the failed attempt and the pickup point', () => {
    const readings = [
      ['Barcode scanning', 'in_transit'],
      ['Packaged', 'in_transit'],
      ['Leaving Scan', 'in_transit'],
      ['The package is being submitted for customs clearance', 'customs'],
      ['Case Fail,The recipient was not present during delivery', 'failed_attempt'],
      ['ARRIVED AT PICKUP POINT', 'ready_for_pickup'],
      // The line's warehouse near the airport, whatever town it stands in.
      ['Your item arrived at US IL FRANKLIN PARK Chicago warehouse', 'in_transit'],
      ['Your item arrived at US EX SAMPLE TOWN Sampleton warehouse', 'in_transit'],
      // The origin's clearance is the export's: only the destination's customs hold a parcel.
      ['Item outbound scanning', 'in_transit'],
      ['Start customs clearance off from the origin', 'in_transit'],
      ['Custom clearance completed', 'in_transit'],
    ] as const;
    for (const [description, stage] of readings) {
      expect(statusMapAnswer({ carrier: 'byt', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
  });
});

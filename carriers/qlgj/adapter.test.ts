import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseHualeiTrack } from '../gzyl/hualei.js';
import { adapter, QlgjTracker } from './adapter.js';
import carrier from './carrier.json' with { type: 'json' };
import { QLGJ, QLGJ_ORIGIN } from './parser.js';
import { qlgjEnglish, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The synthetic sample in numbers.json, which `track.json` answers.
const NUMBER = 'QL0000000271828YQ';
const UNKNOWN = 'QL0000000000000YQ';
const READ_AT = Date.parse('2026-05-25T00:00:00Z');
const own = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const shared = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Qilin International numbers', () => {
  it('takes the universal providers’ names for the forwarder', () => {
    for (const name of ['QLGJ', 'Qi Lin Guo ji', '琪林国际', '广州市琪林国际物流有限公司', 'QL post']) expect(carrierIdFromName(name), name).toBe('qlgj');
  });

  it('claims its QL…YQ numbers whole, and nothing shorter or longer', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'qlgj', confidence: 'high' });
    for (const number of [NUMBER.slice(0, -3) + 'YQ', `${NUMBER.slice(0, -2)}0YQ`, `QA${NUMBER.slice(2)}`, `${NUMBER.slice(0, -2)}YX`]) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('qlgj');
      expect(detectCarrierMatch(number).carrier, number).not.toBe('qlgj');
    }
  });
});

describe('Qilin International tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number and names DHL’s number for the last leg', async () => {
    vi.useFakeTimers({ now: READ_AT, toFake: ['Date'] });
    try {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(own('track.json')));
      const result = await new QlgjTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER.toLowerCase());
      expect(String(fetcher.mock.calls[0]![0])).toBe(`${QLGJ_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
      expect(result).toMatchObject({
        current_stage: 'in_transit', current_stage_source: 'carrier_map', destination_country: 'FR',
        delivery_carrier: 'dhl', delivery_tracking_number: 'CP123456785DE', service_name: 'Europe DHL-F Economy',
      });
      // The custom-track row the line writes ahead is held back as a step, as on every tenant.
      expect(result.events).toHaveLength(5);
      expect(result.planned_events).toEqual([{ time: '2026-05-15T09:46:57+08:00', description: 'exit customs clearance complete', stage: 'in_transit' }]);
      expect(result.events?.every((event) => event.stage)).toBe(true);
      const row = (description: string) => result.events?.find((event) => event.description === description);
      // The line's rows are on the platform's Beijing clock, placed in China in Latin letters, nowhere, or abroad.
      expect(row('Inbound in sorting center')).toMatchObject({ stage: 'accepted', time: '2026-05-14T13:41:27+08:00' });
      expect(row('Wait for a flight')).toMatchObject({ time: '2026-05-19T18:07:35+08:00' });
      expect(row('Handed to the airline, flight departed')).toMatchObject({ time: '2026-05-20T11:09:21+08:00' });
      expect(row('Flight arrived')).toMatchObject({ time: '2026-05-21T14:44:10+08:00', location: 'AMS' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('dates the rows it copies from DHL, placed or not, on DHL’s clock in Germany', async () => {
    vi.useFakeTimers({ now: READ_AT, toFake: ['Date'] });
    try {
      const payload = JSON.parse(own('track.json'));
      const record = payload[0].data[0];
      const copy = (id: string, date: string, written: string, content: string, location = '') => ({
        ...record.trackDetails[0], track_id: id, track_date: date, track_createdate: written, track_content: content, track_location: location,
      });
      record.trackDetails.unshift(
        copy('20000014', '2026-05-24 11:25:20', '2026-05-24 18:06:00', 'Loaded to movement / tour vehicle'),
        copy('20000013', '2026-05-24 11:24:13', '2026-05-24 18:05:00', 'The shipment has been processed in the destination parcel center'),
        copy('20000011', '2026-05-24 10:19:01', '2026-05-24 18:03:00', 'Pick-up was successful.'),
        copy('20000010', '2026-05-24 10:19:00', '2026-05-24 18:02:00', 'The international shipment has been processed in the parcel center of origin'),
        copy('20000009', '2026-05-23 22:02:00', '2026-05-24 06:10:00', '抵达德国，已交服务商', 'FRA'),
      );
      record.trackDetails.push(copy('20000001', '2026-05-14 12:15:00', '2026-05-14 19:40:00',
        'The instruction data for this shipment have been provided by the sender to DHL electronically'));
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(JSON.stringify(payload)));
      const result = await new QlgjTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER);
      const row = (description: string) => result.events?.find((event) => event.description === description);
      // Read on Beijing's clock, these would come seven hours before DHL's own rows for the same scans.
      expect(row('The international shipment has been processed in the parcel center of origin')).toMatchObject({
        stage: 'in_transit', stage_source: 'carrier_map', time: '2026-05-24T10:19:00+02:00', time_zone: 'Europe/Berlin', time_zone_basis: 'carrier',
      });
      expect(row('The instruction data for this shipment have been provided by the sender to DHL electronically')).toMatchObject({
        stage: 'registered', stage_source: 'carrier_map', time: '2026-05-14T12:15:00+02:00',
      });
      // The line's own hand-over to DHL, in Chinese at the airport it names, is on Beijing's, and shows in English.
      expect(row('Arrived in Germany, handed to the delivering carrier')).toMatchObject({ stage: 'in_transit', time: '2026-05-23T22:02:00+08:00' });
      // Its event texts too: its collection from the line, its export centre and the run out of it, all in Germany.
      const german = { stage: 'in_transit', stage_source: 'carrier_map', time_zone: 'Europe/Berlin' };
      expect(row('Pick-up was successful.')).toMatchObject({ ...german, time: '2026-05-24T10:19:01+02:00' });
      expect(row('The shipment has been processed in the destination parcel center')).toMatchObject({ ...german, time: '2026-05-24T11:24:13+02:00' });
      expect(row('Loaded to movement / tour vehicle')).toMatchObject({ ...german, time: '2026-05-24T11:25:20+02:00' });
      expect(result.last_update).toBe('2026-05-24T11:25:20+02:00');
    } finally {
      vi.useRealTimers();
    }
  });

  it('dates a row abroad written before its place’s clock would date it on Beijing’s, and reads SH as Shanghai', async () => {
    vi.useFakeTimers({ now: READ_AT, toFake: ['Date'] });
    try {
      const payload = JSON.parse(own('track.json'));
      const record = payload[0].data[0];
      const copy = (id: string, date: string, written: string, content: string, location: string) => ({
        ...record.trackDetails[0], track_id: id, track_date: date, track_createdate: written, track_content: content, track_location: location,
      });
      record.trackDetails.unshift(
        copy('20000012', '2026-05-24 10:08:57', '2026-05-24 11:10:36', 'Arrived at USPS Facility(中文:Arrived at USPS Facility)', 'US'),
        copy('20000011', '2026-05-24 01:00:00', '2026-05-24 20:00:00', 'Accepted at USPS Facility(中文:Accepted at USPS Facility)', 'US'),
        copy('20000010', '2026-05-23 18:16:07', '2026-05-23 20:50:44', '包裹已经起飞', 'SH'),
      );
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(JSON.stringify(payload)));
      const result = await new QlgjTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER);
      const at = (written: string) => result.events?.find((event) => event.written_at?.startsWith(written));
      // Written an hour after its wall clock on Beijing's: on any US clock it would come after its writing.
      expect(at('2026-05-24T11:10:36')).toMatchObject({ time: '2026-05-24T10:08:57+08:00', location: 'US' });
      // Written after every US clock's reading: it keeps its wall clock.
      expect(at('2026-05-24T20:00:00')).toMatchObject({ local_time: '2026-05-24T01:00:00', location: 'US' });
      expect(at('2026-05-24T20:00:00')).not.toHaveProperty('time');
      expect(at('2026-05-23T20:50:44')).toMatchObject({ time: '2026-05-23T18:16:07+08:00', location: 'Shanghai' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the deliverers’ clocks, and reads the line’s steps abroad and every row in Chinese on Beijing’s', () => {
    const payload = JSON.parse(own('track.json'));
    const record = payload[0].data[0];
    // [clock, wording, place, the time read, or null for a wall clock kept]
    const rows: Array<[string, string, string, string | null]> = [
      ['2026-05-29 13:27:00', 'DELIVERED', 'GB', '2026-05-29T13:27:00+01:00'],
      ['2026-05-29 08:50:00', 'OUT FOR DELIVERY', 'GB SAMPLE DO', '2026-05-29T08:50:00+01:00'],
      ['2026-05-28 16:20:00', 'your parcel has been delivered in your letter box.', 'sample,fr', '2026-05-28T16:20:00+02:00'],
      ['2026-05-28 11:40:00', 'Delivered', '', null],
      ['2026-05-28 07:10:00', 'Out for Delivery(中文:Out for Delivery)', '', null],
      // The airport's row in English, and China Post's copy of it in Chinese on Beijing's clock, five hours later on its digits.
      ['2026-05-27 17:15:00', '抵达【ATH】', 'ATH', '2026-05-27T17:15:00+08:00'],
      ['2026-05-27 12:15:00', 'Arrived at destination airport', 'ATH', null],
      ['2026-05-26 19:39:00', 'Arrived at Destinated Airport', 'LHR', '2026-05-26T19:39:00+08:00'],
      ['2026-05-26 18:20:00', 'Arrived at Destination Airport', 'LHR', '2026-05-26T18:20:00+08:00'],
      ['2026-05-26 03:03:00', 'Customs clearance completed', 'LHR', '2026-05-26T03:03:00+08:00'],
      ['2026-05-25 09:00:00', '包裹已交付邮局', 'US', '2026-05-25T09:00:00+08:00'],
      // The air agent's rows abroad, on the platform's clock however late it writes them.
      ['2026-05-24 12:00:05', 'In transit，Cargo is loaded and shipped to the carrier.', 'NL', '2026-05-24T12:00:05+08:00'],
      ['2026-05-24 08:00:05', 'Released from customs: customs cleared.', 'NL', '2026-05-24T08:00:05+08:00'],
      ['2026-05-24 06:50:58', 'shipment information received', '', '2026-05-24T06:50:58Z'],
      ['2026-05-23 20:00:05', 'AMS, Customs clearance agent received the shipment in destination country.', 'NL', '2026-05-23T20:00:05+08:00'],
      ['2026-05-23 17:10:00', 'Arrival to the destination airport.', 'NL', '2026-05-23T17:10:00+08:00'],
      ['2026-05-23 09:12:00', 'Flight ETA May 23.', 'NL', '2026-05-23T09:12:00+08:00'],
      ['2026-05-14 13:41:27', 'Inbound in sorting center', '', '2026-05-14T13:41:27+08:00'],
    ];
    record.trackDetails = rows.map(([date, content, location], index) => ({ ...record.trackDetails[0], track_id: String(index + 1),
      track_date: date, track_createdate: '2026-05-30 12:00:00', track_content: content, track_location: location }));
    const events = parseHualeiTrack(payload, NUMBER, QLGJ, Date.parse('2026-05-31T00:00:00Z'))!.events!;
    for (const [date, content, location, time] of rows) {
      const read = events.find((event) => (event.local_time ?? event.time?.slice(0, 19)) === date.replace(' ', 'T'));
      expect(read && (read.time ?? null), `${content} ${location}`).toBe(time);
    }
  });

  it('reads the end of the clearance on the airport’s clock beside the airport’s own rows, and on Beijing’s beside the line’s', () => {
    const payload = JSON.parse(own('track.json'));
    const record = payload[0].data[0];
    const read = (rows: Array<[string, string, string]>, content = 'Customs clearance completed') => {
      record.trackDetails = rows.map(([date, words, location], index) => ({ ...record.trackDetails[0], track_id: String(index + 1),
        track_date: date, track_createdate: '2026-05-30 12:00:00', track_content: words, track_location: location }));
      return parseHualeiTrack(payload, NUMBER, QLGJ, Date.parse('2026-05-31T00:00:00Z'))!.events!.find((event) => event.description === content);
    };
    // Amsterdam: the clearance starts at 10:20 and ends at 15:30, both on its clock.
    expect(read([['2026-05-26 15:30:00', 'Customs clearance completed', 'AMS'], ['2026-05-26 10:20:00', 'The package is currently undergoing customs clearance', 'AMS'],
      ['2026-05-26 07:20:00', 'The flight has landed and its cargo waits to be unloaded', 'AMS']])).toMatchObject({ local_time: '2026-05-26T15:30:00' });
    expect(read([['2026-05-26 15:30:00', 'Customs clearance completed', 'AMS'], ['2026-05-25 10:20:00', 'Arrived at Destinated Airport', 'AMS']]))
      .toMatchObject({ time: '2026-05-26T15:30:00+08:00' });
  });

  it('reads the label on UTC\'s clock where that puts it beside the deliverer\'s row, and on Beijing\'s elsewhere', () => {
    const label = (location: string, date: string) => {
      const payload = JSON.parse(own('track.json'));
      const record = payload[0].data[0];
      const row = (id: string, track_date: string, track_content: string, track_location: string) => ({ ...record.trackDetails[0], track_id: id,
        track_date, track_createdate: '2026-05-30 12:00:00', track_content, track_location });
      record.trackDetails = [row('2', date, 'Prepared by the Sender The Sender informed us that they had prepared the parcel for shipment The journey of the parcel has not yet begun', location),
        row('1', '2026-05-24 06:54:10', 'Shipment information received', '')];
      return parseHualeiTrack(payload, NUMBER, QLGJ, Date.parse('2026-05-31T00:00:00Z'))!.events!.find((event) => event.description === 'Shipment information received')!.time;
    };
    expect(label('PL', '2026-05-24 08:54:07')).toBe('2026-05-24T06:54:10Z');
    expect(label('PL', '2026-05-24 09:54:07')).toBe('2026-05-24T06:54:10+08:00');
    expect(label('CN', '2026-05-24 14:54:07')).toBe('2026-05-24T06:54:10+08:00');
  });

  it('reads the moves, round and delivery after the partner sends the parcel back as the way back to the sender', async () => {
    vi.useFakeTimers({ now: READ_AT, toFake: ['Date'] });
    try {
      const payload = JSON.parse(own('track.json'));
      const record = payload[0].data[0];
      const copy = (id: string, date: string, content: string) => ({
        ...record.trackDetails[0], track_id: id, track_date: date, track_createdate: date, track_content: content, track_location: '',
      });
      record.trackDetails.unshift(
        copy('20000016', '2026-05-24 05:30:00', 'delivered'),
        copy('20000015', '2026-05-24 05:30:00', 'Delivered to Sender'),
        copy('20000014', '2026-05-23 21:45:00', 'Out for Delivery'),
        copy('20000013', '2026-05-23 10:13:00', 'Shipment Misrouted'),
        copy('20000012', '2026-05-22 16:35:00', 'Undeliverable - Return to Sender'),
        copy('20000011', '2026-05-22 08:28:00', 'Shipment Received in Depot'),
      );
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(JSON.stringify(payload)));
      const result = await new QlgjTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER);
      const row = (description: string) => result.events?.find((event) => event.description === description);
      expect(result).toMatchObject({ current_stage: 'returned' });
      expect(row('Shipment Received in Depot')).toMatchObject({ stage: 'in_transit' });
      for (const description of ['Undeliverable - Return to Sender', 'Shipment Misrouted', 'Out for Delivery']) {
        expect(row(description), description).toMatchObject({ stage: 'exception' });
      }
      expect(row('Out for Delivery')).toMatchObject({ return_state: 'under_way' });
      for (const description of ['Delivered to Sender', 'delivered']) expect(row(description), description).toMatchObject({ stage: 'returned' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves the hand-off open for a number no partner claims', () => {
    const payload = JSON.parse(own('track.json'));
    payload[0].data[0].trackingNumber = 'EM000000000CA';
    expect(parseHualeiTrack(payload, NUMBER, QLGJ, READ_AT)!.delivery_carrier).toBeUndefined();
  });

  it('settles the interface’s no-row answer with the page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(own('unknown.json')))
      .mockResolvedValueOnce(reply(shared('page-unknown.html').replaceAll('NOTFOUND000001', UNKNOWN)));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${QLGJ_ORIGIN}/trackIndex.htm`);
  });

  it('recognizes by the same lookup', async () => {
    const unknown = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(own('unknown.json')))
      .mockResolvedValueOnce(reply(shared('page-unknown.html').replaceAll('NOTFOUND000001', UNKNOWN)));
    await expect(adapter(environment(unknown)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const known = vi.fn<typeof fetch>().mockResolvedValue(reply(own('track.json')));
    await expect(adapter(environment(known)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
  });

  it('maps every row it has written, and the app reads the map', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage ?? undefined);
    expect(statusMapAnswer({ carrier: 'qlgj', providerCode: null, description: 'Inbound in sorting center' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'qlgj', providerCode: null, description: 'Synthetic wording' })).toEqual({ kind: 'unknown' });
    // The booked flight's day and the airport it lands at are read as an ellipsis. The booked flight is a forecast: it
    // keeps the stage of the scan before it.
    expect(statusMapAnswer({ carrier: 'qlgj', providerCode: null, description: 'Arrived at Sample Town Airport' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // China Post's labels on its leg name the place or office in 【】, read as an ellipsis.
    for (const [description, stage] of [['邮件到达处理中心【示例市】', 'in_transit'], ['启运【HK】', 'in_transit'],
      ['邮件离开【示例营业部】，正在发往【样例中心】', 'in_transit'], ['目的国清关完成【ATH】', 'in_transit'],
      // A row the tracker echoes after it, "(中文:…)", by the row before the echo.
      ['包裹已经起飞(中文:包裹已经起飞)', 'in_transit'],
      // The destination's import clearance under way, then completed, each with its English after it in brackets.
      ['目的国进口清关中（ Currently undergoing customs clearance in the destination country ）', 'customs'],
      ['目的国清关完成 (Customs clearance in the destination country has been completed ）', 'in_transit'],
      ['已配载航班预计5号起飞', 'in_transit'],
      ['Customs export clearance completed', 'in_transit'],
      // The air agent's rows: its pickup is no acceptance, and the export clearance in China holds nothing.
      ['The package has been picked up', 'in_transit'], ['Domestic customs clearance in progress.', 'in_transit'],
      ['The flight has departed May 23.', 'in_transit'], ['The flight has departed Dec? 3.', 'in_transit'],
      ['AMS, Customs clearance agent received the shipment in destination country.', 'customs'],
      // An operations centre in China, between the line's site and the flight.
      ['快件到达作业中心', 'in_transit'], ['快件离开作业中心', 'in_transit'],
      ['Package received and scanned at warehouse', 'in_transit'], ['Package departed from the warehouse', 'in_transit'],
      ['Package in transit to destination country', 'in_transit'],
      // DHL's parcel centre near the recipient, copied without DHL's full stop.
      ['The shipment arrived in the region of recipient and will be transported to the delivery base in the next step', 'in_transit'],
      ['The shipment has been loaded onto the delivery vehicle', 'out_for_delivery'],
      ['The shipment has been successfully delivered', 'delivered'],
      // USPS's rows on the American last mile, echoed, one with USPS's sentence naming the facility, day and time.
      ['Accepted at USPS Facility(中文:Accepted at USPS Facility)', 'in_transit'],
      ['Arrived at USPS Facility(中文:Arrived at USPS Facility)', 'in_transit'],
      ['Departed USPS Facility -> Your item departed our USPS facility in SAMPLE DISTRIBUTION CENTER on March 5, 2031 at 4:35 am. The item is currently in transit to the destination.(中文:Departed USPS Facility -> Your item departed our USPS facility in SAMPLE DISTRIBUTION CENTER on March 5, 2031 at 4:35 am. The item is currently in transit to the destination.)', 'in_transit']] as const) {
      expect(statusMapAnswer({ carrier: 'qlgj', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
    for (const description of ['Estimated departure is March 5th', 'Estimated arrival date is March 22nd', 'Expected flight on Mar. 5th',
      'Expected flight date is 3-05.', 'CN', '预计3.05日起飞(中文:预计3.05日起飞)',
      // InPost's data notice in Poland, after the line's own receipt.
      'Prepared by the Sender The Sender informed us that they had prepared the parcel for shipment The journey of the parcel has not yet begun']) {
      expect(statusMapAnswer({ carrier: 'qlgj', providerCode: null, description }), description)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
    }
    // The staff type the day in another layout from one week to the next: each row reads alike in all of them.
    for (const day of ['12.23', '12/23', '12-23', '12月23', '2026-12-23']) {
      expect(statusMapAnswer({ carrier: 'qlgj', providerCode: null, description: `预计${day}日起飞(中文:预计${day}日起飞)` }), day).toMatchObject({ kind: 'intentional_gap' });
      for (const description of [`已配载航班预计${day}号起飞`, `快件抵达机场，预计${day}号航班飞（The parcel has arrived at the airport and is currently being loaded onto a flight; it is scheduled to depart on 23 ）`]) {
        expect(statusMapAnswer({ carrier: 'qlgj', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
      }
    }
    expect(statusMapAnswer({ carrier: 'qlgj', providerCode: null, description: 'Expected flight date is 3-05.' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/by month and day in figures/) });
    // GOFO's delivery names where it left the parcel, and its support number, which the line cuts short.
    expect(statusMapAnswer({ carrier: 'qlgj', providerCode: null,
      description: 'Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact GOFO at 000-000(中文:Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact GOFO at 000-000)' }))
      .toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'qlgj', providerCode: null, description: 'Package has been packed and shipped.' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(qlgjEnglish(null, normalizeStatusWording('航班已抵达'))).toBe('Flight arrived');
    expect(qlgjEnglish(null, normalizeStatusWording('包裹已经起飞(中文:包裹已经起飞)'))).toBe('The parcel has taken off');
  });

  it('links its plain-HTTP tracker', () => {
    expect(carrier.portal.url).toBe('http://www.qlgj168.com:8082/trackIndex.htm?documentCode={trackingNumber}');
    expect(carrier.portal).not.toHaveProperty('canaryUrl');
    expect(carrier.links).toEqual([{ domains: ['www.qlgj168.com'], pathPattern: '^/trackIndex\\.htm$', params: ['documentCode'] }]);
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { CARRIERS } from '../../core/catalog/index.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { scanTemplate } from '../../core/status/templates.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { wordedReturnState } from '../../core/status/returnState.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseHualeiTrack } from '../gzyl/hualei.js';
import { adapter, FsqhTracker } from './adapter.js';
import carrier from './carrier.json' with { type: 'json' };
import { FSQH, FSQH_ORIGIN } from './parser.js';
import { fsqhEnglish, fsqhStage, isFsqhNotice, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The synthetic sample in numbers.json, which `track.json` answers; `gb-line.json` answers another made-up number.
const NUMBER = 'QH000000271828FS';
const GB_NUMBER = 'QH000000314159FS';
const UNKNOWN = 'QH000000000000FS';
// A made-up USPS number its own rule claims whole.
const USPS = '9200190000000000000009';
const READ_AT = Date.parse('2026-05-25T00:00:00Z');
const own = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const shared = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Foshan Qianhe numbers', () => {
  it('takes the universal providers’ names for the forwarder', () => {
    for (const name of ['FSQH', 'Foshan Qianhe', '佛山乾和', '佛山乾和国际供应链有限公司']) expect(carrierIdFromName(name), name).toBe('fsqh');
  });

  it('offers its QH…FS numbers whole, before DHLink, which carries some of them, and nothing shorter or longer', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['fsqh', 'dhlink'], preferred: ['fsqh'] });
    for (const number of [NUMBER.slice(0, -1), `${NUMBER}0`, `QH0${NUMBER.slice(2)}`, `QA${NUMBER.slice(2)}`, `${NUMBER.slice(0, -2)}FX`]) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('fsqh');
    }
  });
});

describe('Foshan Qianhe tracking adapter', () => {
  it('finds a waybill given without its FS, names it whole and links it', async () => {
    const typed = NUMBER.slice(0, -2);
    expect(detectCarrierMatch(typed)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['fsqh'], preferred: ['fsqh'] });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(own('track.json')));
    const tracker = new FsqhTracker({ fetcher, recorder: NOOP_RECORDER });
    const result = await tracker.fetch(` ${typed.toLowerCase()}`);
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${FSQH_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
    expect(result).toMatchObject({ canonical_tracking_number: NUMBER, current_stage: 'in_transit', delivery_carrier: 'gofo' });
    expect(await tracker.fetch(NUMBER)).not.toHaveProperty('canonical_tracking_number');
    expect(await tracker.recognize(typed)).toMatchObject({ known: true });
    expect(CARRIERS.fsqh.trackingUrl?.(typed)).toBe(`${FSQH_ORIGIN}/trackIndex.htm?documentCode=${NUMBER}`);
  });

  it('asks its own Hualei tracker for the whole number and names GOFO’s number for the last leg', async () => {
    vi.useFakeTimers({ now: READ_AT, toFake: ['Date'] });
    try {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(own('track.json')));
      const result = await new FsqhTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER.toLowerCase());
      expect(String(fetcher.mock.calls[0]![0])).toBe(`${FSQH_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
      expect(result).toMatchObject({
        current_stage: 'in_transit', current_stage_source: 'carrier_map', destination_country: 'US',
        delivery_carrier: 'gofo', delivery_tracking_number: 'GFUS01234567890102', service_name: 'US Line Small Parcel(Shoe Boxes)',
      });
      expect(result.events).toHaveLength(15);
      expect(result.events?.every((event) => event.stage)).toBe(true);
      const row = (description: string) => result.events?.find((event) => event.description === description);
      // Rows in China on the platform's Beijing clock; rows the line copies from Chicago keep their wall clock.
      expect(row('Package received and scanned at warehouse')).toMatchObject({ stage: 'accepted', time: '2026-05-13T19:07:22+08:00' });
      expect(row('Your item has left the East China warehouse')).toMatchObject({ time: '2026-05-17T10:08:36+08:00', location: '上海' });
      expect(row('Arrived at US IL Chicago O\'Hare International Airport')).toMatchObject({ local_time: '2026-05-19T03:10:00', location: 'Chicago' });
      expect(row('Arrived at US IL Chicago O\'Hare International Airport')).not.toHaveProperty('time');
      // GOFO's label on Pacific time, as other lines into the United States copy it.
      expect(row('Shipping Label Created')).toMatchObject({ stage: 'registered', time: '2026-05-13T03:22:48-07:00' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads the warehouse rows the platform stamped as it wrote them on its Beijing clock, whatever place they name', () => {
    // A made-up warehouse code in English, in place of the city in Chinese.
    const payload = JSON.parse(own('track.json').replaceAll('"track_location": "广州"', '"track_location": "NY"'));
    const result = parseHualeiTrack(payload, NUMBER, FSQH, READ_AT)!;
    const row = (description: string) => result.events?.find((event) => event.description === description);
    expect(row('Package received and scanned at warehouse')).toMatchObject({ time: '2026-05-13T19:07:22+08:00', location: 'NY' });
    expect(row('Package departed from the warehouse')).toMatchObject({ time: '2026-05-13T21:25:25+08:00', location: 'NY' });
    // A row copied from abroad, written later than its clock, keeps its wall clock.
    expect(row('Arrived at US IL Chicago O\'Hare International Airport')).not.toHaveProperty('time');
  });

  it('reads USPS’s rows on the line from the US warehouse on the platform’s clock, each scan once, and names USPS', async () => {
    const payload = JSON.parse(own('track.json'));
    const record = payload[0].data[0];
    const label = 'Shipping Label Created -> A shipping label has been prepared for your item. A delivery date will be provided when USPS receives the package; contact the shipper';
    // Newest first: track_date, track_createdate, place, kind code, wording. USPS's explanation gives its arrival at 12:40 pm
    // Eastern time; the platform writes it at 00:40 the next day on its Beijing clock, and its label to the second and to the minute.
    const rows: Array<[string, string, string, string, string]> = [
      ['2026-05-22 00:40:44', '2026-05-22 00:41:14', 'EXAMPLE GA DISTRIBUTION CENTER, US', '',
        'Arrived at USPS Facility -> Your item arrived at our USPS facility in EXAMPLE GA DISTRIBUTION CENTER 30000 on May 21, 2026 at 12:40 pm. The item is currently in transit to the destination.'],
      ['2026-05-21 23:40:44', '2026-05-22 00:41:16', 'EXAMPLE GA DISTRIBUTION CENTER, US', '', 'Accepted at USPS Facility'],
      ['2026-05-21 17:40:43', '2026-05-21 17:40:43', '', 'CO_C_CR', 'Package picked up by last-mile carrier'],
      ['2026-05-21 10:40:43', '2026-05-21 10:40:43', 'NY', 'SHIPMENT', 'Package departed from the warehouse'],
      ['2026-05-20 17:12:19', '2026-05-20 17:12:19', 'NY', 'ARRIVAL', 'Package received and scanned at warehouse'],
      ['2026-05-20 15:12:05', '2026-05-21 12:08:08', 'EXAMPLE TOWN, GA, US', '', label],
      ['2026-05-20 15:12:05', '2026-05-22 00:41:14', 'EXAMPLE TOWN, GA, US', '', 'Shipping Label Created'],
      ['2026-05-20 15:12:00', '2026-05-21 12:05:50', 'EXAMPLE TOWN, GA 30000', '', label],
    ];
    const template = record.trackDetails[0];
    record.trackDetails = rows.map(([date, written, location, kind, content], index) => ({ ...template, track_id: String(index + 1),
      track_date: date, track_createdate: written, track_location: location, track_kind: kind, track_content: content }));
    Object.assign(record, { trackContent: rows[0]![4], trackDate: rows[0]![0], trackLocation: rows[0]![2],
      business_channeltransfercode: USPS, channel_name: '' });
    vi.useFakeTimers({ now: READ_AT, toFake: ['Date'] });
    try {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(JSON.stringify(payload)));
      const result = await new FsqhTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER);
      expect(result).toMatchObject({ current_stage: 'in_transit', delivery_carrier: 'usps', delivery_tracking_number: USPS,
        last_update: '2026-05-22T00:40:44+08:00' });
      expect(result.events?.map((event) => [event.time, event.description, event.location ?? '', event.stage])).toEqual([
        ['2026-05-22T00:40:44+08:00', 'Arrived at USPS Facility', 'EXAMPLE GA DISTRIBUTION CENTER', 'in_transit'],
        ['2026-05-21T23:40:44+08:00', 'Accepted at USPS Facility', 'EXAMPLE GA DISTRIBUTION CENTER', 'in_transit'],
        ['2026-05-21T10:40:43+08:00', 'Package departed from the warehouse', 'NY', 'in_transit'],
        ['2026-05-20T17:12:19+08:00', 'Package received and scanned at warehouse', 'NY', 'accepted'],
        ['2026-05-20T15:12:00+08:00', 'Shipping Label Created', 'EXAMPLE TOWN, GA, 30000', 'registered'],
      ]);
      expect(result.events?.some((event) => event.local_time || event.time_zone)).toBe(false);
      // The custom track product's row stays a planned step, as on every line.
      expect(result.planned_events?.map((event) => event.description)).toEqual(['Package picked up by last-mile carrier']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads USPS’s rows on the line from China on their facility’s clock, unless the platform wrote one too soon for it', () => {
    const payload = JSON.parse(own('track.json'));
    const record = payload[0].data[0];
    const template = record.trackDetails[0];
    record.trackDetails = [
      ['2026-05-22 21:05:00', 'EXAMPLE CITY TX LOGISTICS CENTER', '', 'Arrived at USPS Facility'],
      ['2026-05-22 04:20:00', '', '', 'In Transit to Next Facility'],
      ['2026-05-21 12:40:00', 'EXAMPLE GA DISTRIBUTION CENTER', '', 'Accepted at USPS Facility'],
      ['2026-05-20 09:15:00', 'EXAMPLE TOWN, TX, 77000', '', 'Shipping Label Created'],
      ['2026-05-19 18:38:23', '广州', 'ARRIVAL', 'Package received and scanned at warehouse'],
    ].map(([date, location, kind, content], index) => ({ ...template, track_id: String(index + 1), track_date: date,
      track_createdate: '2026-05-24 09:07:38', track_location: location, track_kind: kind, track_content: content }));
    Object.assign(record, { trackContent: 'Arrived at USPS Facility', trackDate: '2026-05-22 21:05:00', trackLocation: 'EXAMPLE CITY TX LOGISTICS CENTER' });
    const times = () => parseHualeiTrack(payload, NUMBER, FSQH, Date.parse('2026-05-25T00:00:00Z'))!.events!.map(({ time }) => time);
    expect(times()).toEqual(['2026-05-22T21:05:00-05:00', '2026-05-22T04:20:00-04:00', '2026-05-21T12:40:00-04:00', '2026-05-20T09:15:00-05:00',
      '2026-05-19T18:38:23+08:00']);
    // USPS's number names the service that dates its labels four hours behind UTC wherever they are made.
    record.business_channeltransfercode = '9200090416420000000005';
    expect(times()[3]).toBe('2026-05-20T09:15:00-04:00');
    record.trackDetails[0].track_createdate = '2026-05-23 01:07:38';
    expect(times()).toEqual(['2026-05-22T21:05:00+08:00', '2026-05-22T04:20:00+08:00', '2026-05-21T12:40:00+08:00', '2026-05-20T09:15:00+08:00',
      '2026-05-19T18:38:23+08:00']);
  });

  it('reads GOFO’s rows under a town alone on its station’s clock, and a round on that of the station that sent it out', () => {
    const payload = JSON.parse(own('track.json'));
    const record = payload[0].data[0];
    const template = record.trackDetails[0];
    // "Peru" is a town in Indiana here, not the country.
    const rows = [
      ['2026-05-23 13:05:10', 'Peru', 'Delivered, Door/Yard.'], ['2026-05-23 08:32:24', 'Peru', 'Out for Delivery'],
      ['2026-05-23 06:20:41', 'Livonia', 'Arrived at GOFO Delivery Station'], ['2026-05-22 14:49:27', 'Lewisville', 'Departed GOFO Regional Hub'],
    ];
    record.trackDetails.unshift(...rows.map(([date, place, content], index) => ({ ...template, track_id: `9${index}`, track_date: date,
      track_createdate: '2026-05-24 14:21:07', track_location: place, track_kind: '', track_content: content })));
    const events = parseHualeiTrack(payload, NUMBER, FSQH, Date.parse('2026-05-25T00:00:00Z'))!.events!;
    expect(rows.map(([, place, content]) => events.find((event) => event.description === content && event.location === place)?.time)).toEqual([
      '2026-05-23T13:05:10-04:00', '2026-05-23T08:32:24-04:00', '2026-05-23T06:20:41-04:00', '2026-05-22T14:49:27-05:00',
    ]);
    expect(events[0]).toMatchObject({ stage: 'delivered', time_zone: 'America/New_York', time_zone_basis: 'carrier' });
  });

  it('reads every row of the line from the US warehouse on the platform’s clock, GOFO’s and its label’s included', () => {
    const payload = JSON.parse(own('track.json'));
    const record = payload[0].data[0];
    // Newest first: track_date, track_createdate, place, kind code, wording. GOFO's departure at 4:32 pm Pacific time comes at
    // 08:32 the next day, written hours later; the row USPS places in the country alone is on the same clock.
    const rows: Array<[string, string, string, string, string]> = [
      ['2026-05-22 08:32:24', '2026-05-22 14:21:07', 'EXAMPLE TOWN, CA', '', 'Departed GOFO Regional Hub'],
      ['2026-05-22 08:26:38', '2026-05-22 14:21:07', 'EXAMPLE TOWN, CA', '', 'Loaded on Vehicle'],
      ['2026-05-21 22:02:38', '2026-05-22 00:06:51', 'US', '', 'In Transit to Next Facility'],
      ['2026-05-21 14:49:27', '2026-05-21 20:07:53', 'EXAMPLE CITY, GA', '', 'Arrived at GOFO Regional Hub'],
      ['2026-05-21 02:04:58', '2026-05-21 02:04:58', '', 'CO_C_CR', 'Package picked up by last-mile carrier'],
      ['2026-05-20 19:04:58', '2026-05-20 19:04:58', 'NY', 'SHIPMENT', 'Package departed from the warehouse'],
      ['2026-05-20 18:38:23', '2026-05-20 18:38:23', 'NY', 'ARRIVAL', 'Package received and scanned at warehouse'],
      ['2026-05-20 01:46:35', '2026-05-22 19:20:47', '', '', 'Shipping Label Created'],
    ];
    const template = record.trackDetails[0];
    record.trackDetails = rows.map(([date, written, location, kind, content], index) => ({ ...template, track_id: String(index + 1),
      track_date: date, track_createdate: written, track_location: location, track_kind: kind, track_content: content }));
    Object.assign(record, { trackContent: rows[0]![4], trackDate: rows[0]![0], trackLocation: rows[0]![2], channel_name: '' });
    const result = parseHualeiTrack(payload, NUMBER, FSQH, READ_AT)!;
    expect(result).toMatchObject({ delivery_carrier: 'gofo', last_update: '2026-05-22T08:32:24+08:00' });
    expect(result.events?.map((event) => [event.time, event.description, event.location ?? ''])).toEqual([
      ['2026-05-22T08:32:24+08:00', 'Departed GOFO Regional Hub', 'EXAMPLE TOWN, CA'],
      ['2026-05-22T08:26:38+08:00', 'Loaded on Vehicle', 'EXAMPLE TOWN, CA'],
      ['2026-05-21T22:02:38+08:00', 'In Transit to Next Facility', 'US'],
      ['2026-05-21T14:49:27+08:00', 'Arrived at GOFO Regional Hub', 'EXAMPLE CITY, GA'],
      ['2026-05-20T19:04:58+08:00', 'Package departed from the warehouse', 'NY'],
      ['2026-05-20T18:38:23+08:00', 'Package received and scanned at warehouse', 'NY'],
      ['2026-05-20T01:46:35+08:00', 'Shipping Label Created', ''],
    ]);
    expect(result.events?.some((event) => event.local_time || event.time_zone)).toBe(false);
    // A record with a row in China is on a line from China, where GOFO’s rows keep their wall clock when the platform wrote
    // them a day after it.
    record.trackDetails.push({ ...template, track_id: '9', track_date: '2026-05-19 10:00:00', track_createdate: '2026-05-19 10:00:00',
      track_location: '广州', track_kind: '', track_content: '货物已到达仓库' });
    const copies = record.trackDetails.filter(({ track_content: content }: { track_content: string }) => /GOFO|Vehicle|Label/.test(content));
    for (const copy of copies) copy.track_createdate = '2026-05-23 14:21:07';
    const china = () => Object.fromEntries(parseHualeiTrack(payload, NUMBER, FSQH, READ_AT)!.events!.map((event) => [event.description, event]));
    for (const wording of ['Departed GOFO Regional Hub', 'Shipping Label Created']) expect(china()[wording], wording).toMatchObject({ local_time: expect.any(String) });
    // Written hours after its clock, a copy is on the platform's: read on the place's, the scan would come after its writing.
    // The record's other copies, the label written days after its clock included, are on the same one.
    record.trackDetails[0].track_createdate = '2026-05-22 16:32:30';
    const written = china();
    expect(written['Departed GOFO Regional Hub']).toMatchObject({ time: '2026-05-22T08:32:24+08:00' });
    expect(written['Shipping Label Created']).toMatchObject({ time: '2026-05-20T01:46:35+08:00' });
    for (const wording of ['Departed GOFO Regional Hub', 'Shipping Label Created']) expect(written[wording]).not.toHaveProperty('local_time');
  });

  it('reads a US partner’s order at the town it writes in brackets, on that town’s clock', () => {
    const payload = JSON.parse(own('track.json'));
    const record = payload[0].data[0];
    const template = record.trackDetails[0];
    record.trackDetails = [
      ['2026-05-20 18:38:23', '广州', 'ARRIVAL', 'Package received and scanned at warehouse'],
      ['2026-05-20 18:35:40', '', '', 'Shipment information received'],
      ['2026-05-20 06:35:40', '', '', 'Shipping Order Created.'],
      ['2026-05-20 06:35:40', '', '', '[Example Town,FL,,US] Shipping Order Created.'],
    ].map(([date, location, kind, content], index) => ({ ...template, track_id: String(index + 1), track_date: date,
      track_createdate: '2026-05-22 15:12:27', track_location: location, track_kind: kind, track_content: content }));
    Object.assign(record, { trackContent: 'Package received and scanned at warehouse', trackDate: '2026-05-20 18:38:23', trackLocation: '广州' });
    const read = () => parseHualeiTrack(payload, NUMBER, FSQH, READ_AT)!.events!;
    expect(read().at(-1)).toMatchObject({ time: '2026-05-20T06:35:40-04:00', time_zone: 'America/New_York', description: 'Shipping Order Created.',
      location: 'Example Town, FL', stage: 'registered', stage_source: 'carrier_map' });
    // The line's own row of the same order is on Beijing's clock, and the copy without the place on the town's.
    const at = read().filter(({ stage }) => stage === 'registered').map(({ time }) => Date.parse(time!));
    expect(at).toEqual([at[0], at[0], at[0]]);
    // A lone copy names no clock.
    record.trackDetails.pop();
    expect(read().find(({ description }) => description === 'Shipping Order Created.')).toMatchObject({ time: '2026-05-20T06:35:40+08:00' });
  });

  it('reads YWE’s scans on the clock of the hub that took the parcel in, and names YWE as the carrier that delivers', () => {
    const payload = JSON.parse(own('track.json'));
    const record = payload[0].data[0];
    const template = record.trackDetails[0];
    // A public sample of YWE's (carriers/ywe/numbers.json): its rule asks for the check digit.
    const YWE = 'YWE00001563351639';
    record.business_channeltransfercode = YWE;
    const read = (...rows: [string, string, string?][]) => {
      record.trackDetails = [...rows, ['2026-05-20 18:38:23', '货物已到达仓库'] as const].map(([date, content, written = '2026-05-28 11:52:58'], index) => ({
        ...template, track_id: String(index + 1), track_date: date, track_createdate: written, track_location: '', track_kind: '', track_content: content }));
      Object.assign(record, { trackContent: record.trackDetails[0].track_content, trackDate: record.trackDetails[0].track_date, trackLocation: '' });
      return parseHualeiTrack(payload, NUMBER, FSQH, READ_AT)!;
    };
    const received: [string, string] = ['2026-05-22 13:05:40', 'Parcel received by ORD01.'];
    const departed: [string, string] = ['2026-05-22 15:50:20', 'Parcel departed from Facility.'];
    const result = read(departed, received);
    expect(result).toMatchObject({ delivery_carrier: 'ywe', delivery_tracking_number: YWE, current_stage: 'in_transit' });
    expect(result.events!.slice(0, 2)).toMatchObject([
      { time: '2026-05-22T15:50:20-05:00', time_zone: 'America/Chicago', stage: 'in_transit', stage_source: 'carrier_map' },
      { time: '2026-05-22T13:05:40-05:00', time_zone: 'America/Chicago', stage: 'in_transit', stage_source: 'carrier_map' }]);
    // A facility without a name, as the station that delivers, a hub whose code is no airport's and a scan before any receipt
    // leave the digits alone.
    const [station] = read(['2026-05-22 19:30:05', 'Parcel received by local  Facility.'], departed, received).events!;
    expect(station).toMatchObject({ local_time: '2026-05-22T19:30:05', stage: 'in_transit' });
    expect(read(['2026-05-22 13:05:40', 'Parcel received by NJC01.']).events![0]).toMatchObject({ local_time: '2026-05-22T13:05:40' });
    expect(read(departed).events![0]).toMatchObject({ local_time: '2026-05-22T15:50:20' });
    // Written too soon after its digits for a US clock, one of them puts them all on the platform's.
    expect(read([departed[0], departed[1], '2026-05-22 17:00:00'], received).events!.slice(0, 2).map(({ time }) => time))
      .toEqual(['2026-05-22T15:50:20+08:00', '2026-05-22T13:05:40+08:00']);
    // YWE's pickup of a parcel its line's warehouse already had is a hand-over; under another number the rows stay on the platform's.
    expect(read(['2026-05-22 10:00:00', 'Parcel picked up by YWE.']).events![0]).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
    record.business_channeltransfercode = '';
    expect(read(received).events![0]).toMatchObject({ time: '2026-05-22T13:05:40+08:00' });
  });

  it('reads the flight’s landing in Europe on the clock of the country it names, and its booked day as the agent writes it', () => {
    const payload = JSON.parse(own('gb-line.json'));
    const record = payload[0].data[0];
    const template = record.trackDetails[0];
    record.trackDetails = [
      ['2026-05-21 15:19:00', 'NL', '航班落地，清关中'],
      ['2026-05-21 10:36:00', 'NL', 'Flight ETA May 21.'],
      ['2026-05-21 10:30:00', 'CN', '航班起飞，预计航班落地时间(05.21)'],
    ].map(([date, location, content], index) => ({ ...template, track_id: String(index + 1), track_date: date,
      track_createdate: '2026-05-23 09:00:00', track_location: location, track_content: content }));
    const [landing, eta, departure] = parseHualeiTrack(payload, GB_NUMBER, FSQH, READ_AT)!.events!;
    // On Beijing's clock the flight would last five hours.
    expect(landing).toMatchObject({ local_time: '2026-05-21T15:19:00', location: 'NL', stage: 'customs' });
    expect(landing).not.toHaveProperty('time');
    expect(eta).toMatchObject({ time: '2026-05-21T10:36:00+08:00', location: 'NL', stage_source: 'none' });
    expect(departure).toMatchObject({ time: '2026-05-21T10:30:00+08:00' });
  });

  it('reads the rows at an American airport on the platform’s clock once one was written too soon after its own for a US one', () => {
    const payload = JSON.parse(own('track.json'));
    const record = payload[0].data[0];
    const template = record.trackDetails[0];
    record.trackDetails = [
      ['2026-05-21 07:00:00', '2026-05-21 17:31:00', 'ORD', 'Delivery to local courier'],
      ['2026-05-19 20:41:00', '2026-05-20 11:08:00', 'ORD', 'Item Flight landing'],
      ['2026-05-19 06:12:00', '2026-05-20 11:08:00', 'CN', 'Item Flight departure'],
    ].map(([date, written, location, content], index) => ({ ...template, track_id: String(index + 1), track_date: date,
      track_createdate: written, track_location: location, track_kind: '', track_content: content }));
    const landing = () => parseHualeiTrack(payload, NUMBER, FSQH, READ_AT)!.events!.find(({ description }) => description === 'Item Flight landing')!;
    expect(landing()).toMatchObject({ time: '2026-05-19T20:41:00+08:00', location: 'ORD' });
    record.trackDetails.shift();
    expect(landing()).toMatchObject({ local_time: '2026-05-19T20:41:00' });
    expect(landing()).not.toHaveProperty('time');
  });

  it('names Royal Mail on the line to Britain and shows the line’s Chinese rows in English', () => {
    const result = parseHualeiTrack(JSON.parse(own('gb-line.json')), GB_NUMBER, FSQH, READ_AT)!;
    expect(result).toMatchObject({
      current_stage: 'in_transit', destination_country: 'GB', delivery_carrier: 'royal-mail', delivery_tracking_number: 'QP123456785GB',
      last_status_text: 'Flight departed, expected to land on 05.24', last_update: '2026-05-23T05:00:23+08:00',
    });
    expect(result.events?.map((event) => event.description)).toContain('Export customs clearance completed');
    expect(result.events?.every((event) => event.stage && event.time?.endsWith('+08:00'))).toBe(true);
  });

  it('reads the air agent’s English rows on the line to Britain, its flight days as forecasts', () => {
    const payload = JSON.parse(own('gb-line.json'));
    const record = payload[0].data[0];
    const rows: Array<[string, string]> = [
      ['2026-05-22 20:10:00', 'Flight ETD May 23.'],
      ['2026-05-22 11:00:00', 'Awaiting flight assignment.'],
      ['2026-05-22 09:00:00', 'Handed over to airline.'],
      ['2026-05-22 06:00:00', 'Domestic customs clearance completed.'],
      ['2026-05-22 03:00:00', 'Domestic customs clearance in progress.'],
      ['2026-05-21 21:00:00', 'In transit to airport.'],
      ['2026-05-21 16:00:00', 'The package has arrived at the collection station'],
      ['2026-05-21 13:00:00', 'The package has been picked up'],
      ['2026-05-20 12:30:00', 'Package departed from the warehouse'],
      ['2026-05-20 12:00:00', 'Package received and scanned at warehouse'],
    ];
    const template = record.trackDetails[0];
    record.trackDetails = rows.map(([date, content], index) => ({ ...template, track_id: String(index + 1),
      track_date: date, track_createdate: date, track_content: content, track_location: '' }));
    Object.assign(record, { trackContent: rows[0]![1], trackDate: rows[0]![0], trackLocation: '' });
    const result = parseHualeiTrack(payload, GB_NUMBER, FSQH, READ_AT)!;
    const stages = Object.fromEntries(result.events!.map((event) => [event.description, [event.stage, event.stage_source]]));
    // The agent's pickup follows the warehouse's receipt, and China's export clearance holds nothing.
    expect(stages['The package has been picked up']).toEqual(['in_transit', 'carrier_map']);
    expect(stages['Domestic customs clearance in progress.']).toEqual(['in_transit', 'carrier_map']);
    expect(stages['Package received and scanned at warehouse']).toEqual(['accepted', 'carrier_map']);
    // The booked flight's day decides nothing.
    expect(stages['Flight ETD May 23.']).toEqual(['in_transit', 'none']);
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    // The tracker can write the day with a question mark after the month.
    record.trackDetails[0].track_content = 'Flight ETD Dec? 3.';
    expect(parseHualeiTrack(payload, GB_NUMBER, FSQH, READ_AT)!.events![0]).toMatchObject({ stage: 'in_transit', stage_source: 'none' });
  });

  it('reads the air agent’s rows at the destination’s code on Beijing’s clock', () => {
    const payload = JSON.parse(own('gb-line.json'));
    const record = payload[0].data[0];
    const rows: Array<[string, string, string]> = [
      ['2026-05-21 16:00:14', 'In transit，Cargo is loaded and shipped to the carrier.', 'NL'],
      ['2026-05-21 08:00:14', 'Released from customs: customs cleared.', 'NL'],
      ['2026-05-20 20:00:26', 'AMS, Customs clearance agent received the shipment in destnation country.', 'NL'],
      ['2026-05-20 17:33:34', 'Arrival to the destination airport.', 'NL'],
      ['2026-05-19 08:30:00', 'Flight ETA May 20.', 'NL'],
      ['2026-05-19 08:26:24', 'The flight has departed May 19.', 'CN'],
    ];
    record.trackDetails = rows.map(([date, content, location], index) => ({ ...record.trackDetails[0], track_id: String(index + 1),
      track_date: date, track_createdate: '2026-05-22 12:00:00', track_content: content, track_location: location }));
    const events = parseHualeiTrack(payload, GB_NUMBER, FSQH, READ_AT)!.events!;
    expect(events.map((event) => event.time)).toEqual(rows.map(([date]) => `${date.replace(' ', 'T')}+08:00`));
  });

  it('reads the bilingual rows of the line through Hong Kong whatever days they name', () => {
    const payload = JSON.parse(own('gb-line.json'));
    const record = payload[0].data[0];
    const rows: Array<[string, string]> = [
      ['2026-05-24 19:27:00', '航班已落地；The flight has Arrived'],
      ['2026-05-24 02:38:00', '航班起飞，预计落地时间：5-24 Flight departure, estimated landing time:5-24'],
      ['2026-05-23 11:16:00', '已到港，安排航司提货中，预计配载航班：5-24；Arrived HK，flight schedule:5-24'],
      ['2026-05-22 18:16:00', '通关放行，预计到港时间：5-23；Customs clearance, estimated arrival time：5-23'],
      ['2026-05-22 09:51:00', '2026-05-22 已安排下港（计划：5-24）；2026-05-22 Already arranged to HK（Plan: 5-24）'],
      ['2026-05-20 12:30:00', 'Package departed from the warehouse'],
    ];
    const template = record.trackDetails[0];
    record.trackDetails = rows.map(([date, content], index) => ({ ...template, track_id: String(index + 1),
      track_date: date, track_createdate: date, track_content: content, track_location: '' }));
    Object.assign(record, { trackContent: rows[0]![1], trackDate: rows[0]![0], trackLocation: '' });
    const result = parseHualeiTrack(payload, GB_NUMBER, FSQH, READ_AT)!;
    expect(result.events?.map((event) => [event.stage, event.stage_source])).toEqual(rows.map(() => ['in_transit', 'carrier_map']));
    // Each is shown in its English, which the map answers as the whole row.
    expect(result.events?.slice(0, 5).map((event) => event.description)).toEqual(['The flight has Arrived', 'Flight departure, estimated landing time:5-24',
      'Arrived HK, flight schedule:5-24', 'Customs clearance, estimated arrival time: 5-23', 'Already arranged to HK (Plan: 5-24)']);
    for (const event of result.events!) expect(fsqhStage(null, normalizeStatusWording(event.description!)), event.description).toBe('in_transit');
    // Each takes over its row stored in both languages.
    const policy = sameInstantIdentityPolicy('fsqh', { supportsScanMatching: true });
    for (const [index, event] of result.events!.slice(0, 5).entries()) {
      const incoming = { stage: 'in_transit', description: event.description!, location: '', providerCode: '' };
      expect(policy?.matches?.(incoming, { ...incoming, description: rows[index]![1] }), event.description).toBe(true);
      expect(policy?.matches?.(incoming, { ...incoming, description: rows[(index + 1) % 5]![1] })).toBe(false);
    }
    // An English half that says something else than the Chinese is worded again.
    expect(fsqhEnglish(null, normalizeStatusWording('货物已交仓，留意扫描； Pay attention to scanning'))).toBe('Handed to the warehouse, awaiting its scan');
    // The line collecting the parcel from the warehouse, after the warehouse's own receipt.
    expect(fsqhStage(null, 'item has been collected')).toBe('in_transit');
    expect(fsqhStage(null, '通关放行，预计到港时间：11-30；customs clearance, estimated arrival time：11-30')).toBe('in_transit');
    expect(fsqhStage(null, '通关放行，预计到港时间：soon；customs clearance, estimated arrival time：soon')).toBeUndefined();
  });

  it('reads the Chinese rows of the line through FedEx, whatever day its booked flight names', () => {
    const read = (wording: string) => [fsqhStage(null, normalizeStatusWording(wording)), fsqhEnglish(null, normalizeStatusWording(wording))];
    expect(read('货件信息已发送给 FedEx')).toEqual(['registered', 'Shipment information sent to FedEx']);
    expect(read('Shipment information sent to FedEx')[0]).toBe('registered');
    expect(read('货物电子信息已经收到')).toEqual(['registered', 'The electronic cargo information has been received']);
    expect(read('到达收货点')[0]).toBe('in_transit');
    expect(read('已出货,安排发往机场准备航班')[0]).toBe('in_transit');
    expect(read('正在出口报关中')[0]).toBe('in_transit');
    for (const day of ['4', '12']) {
      expect(read(`完成报关,预订${day}号航班飞往迪拜`)).toEqual(['in_transit', 'Export declaration completed, booked on a flight to Dubai']);
    }
    // Another destination is not read as Dubai.
    expect(read('完成报关,预订4号航班飞往伦敦')[0]).toBeUndefined();
  });

  it('reads the Chinese rows of the line to Britain in English, the booked flight with its day', () => {
    const read = (wording: string) => [fsqhStage(null, normalizeStatusWording(wording)), fsqhEnglish(null, normalizeStatusWording(wording))];
    expect(read('Shipment Announced')[0]).toBe('registered');
    // The booked flight is a forecast, in whatever layout its day is typed: it keeps the stage of the scan before it.
    for (const day of ['2026-12-11', '2027-1-3', '1.3', '1/3']) {
      for (const row of [`预计安排${day} 航班`, `预计安排${day}航班`, `预计配载${day}航班`]) {
        expect(read(row), row).toEqual([undefined, `Booked on the flight of ${day}`]);
        expect(isFsqhNotice(normalizeStatusWording(row)), row).toBe(true);
      }
    }
    expect(read('预计配载2月28日航班')).toEqual([undefined, 'Booked on the flight of 2-28']);
    // Beside a step, the day stands in any layout too.
    for (const day of ['1-3', '1/3', '1.3', '1月3日']) {
      expect(read(`航班起飞，预计航班落地时间(${day})`), day).toEqual(['in_transit', `Flight departed, expected to land on ${day}`]);
      expect(read(`通关放行，预计到港时间：${day}；Customs clearance, estimated arrival time：${day}`)[0], day).toBe('in_transit');
      expect(read(`已到港，安排航司提货中，预计配载航班：${day}；Arrived HK，flight schedule:${day}`)[0], day).toBe('in_transit');
    }
    for (const row of ['航班起飞，预计航班落地时间（1 03）', '航班起飞，预计航班落地时间(1 03)']) {
      expect(read(row), row).toEqual(['in_transit', 'Flight departed, expected to land on 1-03']);
    }
    expect(read('航班启运')).toEqual(['in_transit', 'Flight departed']);
    expect(read('航班抵达，清关中')).toEqual(['customs', 'Flight arrived, customs clearance in progress']);
    expect(read('清关完成，待交仓')).toEqual(['in_transit', 'Customs clearance completed, awaiting handover to the warehouse']);
  });

  it('reads a parcel sent back within China as on its way to the sender', () => {
    const wording = normalizeStatusWording('国内退件');
    expect(fsqhStage(null, wording)).toBe('exception');
    expect(fsqhEnglish(null, wording)).toBe('On its way back to the sender within China');
    expect(wordedReturnState(fsqhEnglish(null, wording))).toBe('under_way');
  });

  it('reads the postal line’s rows in transit, its sort centre whatever city it names', () => {
    const read = (wording: string) => fsqhStage(null, normalizeStatusWording(wording));
    for (const city of ['SAMPLE CITY', 'EXAMPLE']) {
      expect(read(`Arrived at Sort Facility ${city}`)).toBe('in_transit');
      expect(read(`Departed Facility in ${city}`)).toBe('in_transit');
    }
    expect(read('Departed Facility in')).toBeUndefined();
    for (const wording of ['SHIPMENT INFORMATION SUBMITTED', 'Office of exchange pre-alert/posting', 'Scheduled flights',
      'Receive item from customer (Otb)', 'Insert item into bag (Otb)', 'Arrived to destination country']) {
      expect(read(wording), wording).toBe('in_transit');
    }
  });

  it('names La Poste and DHL on the lines into Europe', () => {
    const payload = JSON.parse(own('track.json'));
    const named = (number: string) => {
      payload[0].data[0].business_channeltransfercode = number;
      const { delivery_carrier: carrierId, delivery_tracking_number: tracking } = parseHualeiTrack(payload, NUMBER, FSQH, READ_AT)!;
      return [carrierId, tracking];
    };
    // Made-up numbers each carrier's own rule claims whole.
    for (const number of ['6A99999999990', 'LA000000005FR']) expect(named(number), number).toEqual(['la-poste', number]);
    for (const number of ['CN000000005DE', 'JJD000000000000000000']) expect(named(number), number).toEqual(['dhl', number]);
    expect(named('00340999999999999999')[0]).toBeUndefined();
  });

  it('dates La Poste’s French scans in Paris, and its label and the line’s own rows on Beijing’s clock', () => {
    const payload = JSON.parse(own('track.json'));
    const record = payload[0].data[0];
    const template = record.trackDetails[0];
    const rows: Array<[string, string]> = [
      ['2026-05-23 11:21:31', 'Votre colis est livré dans votre boite aux lettres.'],
      ['2026-05-23 07:40:12', 'Votre colis est sur son site de distribution. Nous le préparons pour le mettre en livraison.'],
      ['2026-05-22 14:05:44', 'Votre colis est en transit sur nos plateformes logistiques.'],
      ['2026-05-18 16:30:09', 'Votre Colissimo va bient?t nous être confié ! Il est en cours de préparation chez votre expéditeur.'],
      ['2026-05-18 15:10:26', 'The electronic information of the goods has been received.'],
    ];
    record.trackDetails = rows.map(([date, content], index) => ({ ...template, track_id: String(index + 1), track_date: date,
      track_createdate: '2026-05-24 09:00:00', track_location: '', track_kind: '', track_content: content }));
    Object.assign(record, { trackContent: rows[0]![1], trackDate: rows[0]![0], trackLocation: '', consigneeCountry: 'FR' });
    const { events } = parseHualeiTrack(payload, NUMBER, FSQH, READ_AT)!;
    expect(events!.map((event) => [event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-05-23T11:21:31+02:00', 'Europe/Paris', 'carrier'], ['2026-05-23T07:40:12+02:00', 'Europe/Paris', 'carrier'],
      ['2026-05-22T14:05:44+02:00', 'Europe/Paris', 'carrier'], ['2026-05-18T16:30:09+08:00', undefined, undefined],
      ['2026-05-18T15:10:26+08:00', undefined, undefined]]);
    // The app keeps the row it stored under the same digits on Beijing's clock.
    expect(sameInstantIdentityPolicy('fsqh', { supportsScanMatching: true })).toMatchObject({ matchWallClock: true });
  });

  it('dates DHL’s English scans in Germany, and in the destination once the parcel is there', () => {
    const rows: Array<[string, string]> = [
      ['2026-05-24 13:05:00', 'The shipment has arrived in the destination country/destination area.'],
      ['2026-05-23 01:20:00', 'The international shipment has been processed in the export parcel center'],
      ['2026-05-22 09:41:17', 'The shipment has been processed in the parcel center of origin'],
      ['2026-05-20 20:10:09', 'The instruction data for this shipment have been provided by the sender to DHL electronically'],
      ['2026-05-20 18:10:26', 'The electronic information of the goods has been received.'],
    ];
    const dated = (country: string) => {
      const payload = JSON.parse(own('track.json'));
      const record = payload[0].data[0];
      const template = record.trackDetails[0];
      record.trackDetails = rows.map(([date, content], index) => ({ ...template, track_id: String(index + 1), track_date: date,
        track_createdate: '2026-05-25 09:00:00', track_location: '', track_kind: '', track_content: content }));
      Object.assign(record, { trackContent: rows[0]![1], trackDate: rows[0]![0], trackLocation: '', consigneeCountry: country });
      return parseHualeiTrack(payload, NUMBER, FSQH, READ_AT)!.events!.map((event) => [event.time, event.time_zone, event.time_zone_basis, event.stage]);
    };
    const before = [['2026-05-23T01:20:00+02:00', 'Europe/Berlin', 'carrier', 'in_transit'], ['2026-05-22T09:41:17+02:00', 'Europe/Berlin', 'carrier', 'in_transit'],
      ['2026-05-20T20:10:09+08:00', undefined, undefined, 'registered'], ['2026-05-20T18:10:26+08:00', undefined, undefined, 'registered']];
    expect(dated('GB')).toEqual([['2026-05-24T13:05:00+01:00', 'Europe/London', 'destination', 'in_transit'], ...before]);
    // A record without its destination: DHL's own country.
    expect(dated('')).toEqual([['2026-05-24T13:05:00+02:00', 'Europe/Berlin', 'carrier', 'in_transit'], ...before]);
  });

  it('leaves the hand-off open for a number no partner claims', () => {
    const payload = JSON.parse(own('track.json'));
    payload[0].data[0].business_channeltransfercode = 'EM000000000CA';
    expect(parseHualeiTrack(payload, NUMBER, FSQH, READ_AT)!.delivery_carrier).toBeUndefined();
  });

  it('settles the interface’s no-row answer with the page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(own('unknown.json')))
      .mockResolvedValueOnce(reply(shared('page-unknown.html').replaceAll('NOTFOUND000001', UNKNOWN)));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${FSQH_ORIGIN}/trackIndex.htm`);
  });

  it('recognizes by the same lookup, since DHLink also answers some of its numbers', async () => {
    const unknown = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(own('unknown.json')))
      .mockResolvedValueOnce(reply(shared('page-unknown.html').replaceAll('NOTFOUND000001', UNKNOWN)));
    await expect(adapter(environment(unknown)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const known = vi.fn<typeof fetch>().mockResolvedValue(reply(own('track.json')));
    await expect(adapter(environment(known)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
  });

  it('maps every row it has written, and the app reads the map', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage ?? undefined);
    expect(statusMapAnswer({ carrier: 'fsqh', providerCode: null, description: 'Flight ETA May 24.' })).toMatchObject({ kind: 'intentional_gap' });
    // Royal Mail's record of the parcel's data, which it writes again after the round.
    expect(statusMapAnswer({ carrier: 'fsqh', providerCode: null, description: 'Shipment Data Processed' })).toMatchObject({ kind: 'intentional_gap' });
    expect(statusMapAnswer({ carrier: 'fsqh', providerCode: null, description: 'The flight has departed May 23.' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'fsqh', providerCode: null, description: 'Arrived at US CA Los Angeles International Airport' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'fsqh', providerCode: null, description: 'ZRH, Customs clearance agent received the shipment in destnation country.' }))
      .toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMapAnswer({ carrier: 'fsqh', providerCode: null, description: 'Package received and scanned at warehouse' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'fsqh', providerCode: null, description: 'Votre colis est en transit sur nos plateformes logistiques.' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The clearance waits for customs to reopen after a holiday, on whatever day the line types.
    for (const day of ['1-02', '01/02', '2031-01-02']) {
      expect(statusMapAnswer({ carrier: 'fsqh', providerCode: null, description: `Due to Christmas holiday, customs clearance time: ${day}` }), day)
        .toEqual({ kind: 'mapped', stage: 'customs' });
    }
    // GOFO's driver out with the parcel after its regional destination facility.
    expect(statusMapAnswer({ carrier: 'fsqh', providerCode: null, description: 'The driver is out for delivery' }))
      .toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    // A European last mile's regional hub and sorting centre, which the line copies.
    for (const [description, template] of [['Arrived at the regional hub', 'arrived_facility'], ['Arrived at the sorting center', 'arrived_sorting_center'],
      ['Departed from the sorting center', 'departed_sorting_center']] as const) {
      expect(statusMapAnswer({ carrier: 'fsqh', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(scanTemplate('fsqh', { description, stage: 'in_transit' })?.id, description).toBe(template);
    }
    // GOFO's scans in the Netherlands from its regional hub on, in English.
    for (const [description, stage, template] of [['Departed from the regional hub', 'in_transit', 'departed_facility'],
      ['Arrived in your region', 'in_transit', 'arrived_delivery_region'], ['Preparing for delivery', 'in_transit', 'delivery_in_preparation'],
      ['Out for delivery with the courier', 'out_for_delivery', 'out_for_delivery'], ['Delivered at the delivery address.', 'delivered', 'delivered']] as const) {
      expect(statusMapAnswer({ carrier: 'fsqh', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
      expect(scanTemplate('fsqh', { description, stage })?.id, description).toBe(template);
    }
    // Its delivery station in the United States, then the round minutes later.
    expect(statusMapAnswer({ carrier: 'fsqh', providerCode: null, description: 'Arrived at GOFO Delivery Station' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'fsqh', providerCode: null, description: 'Delivered, Door/Yard.' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'fsqh', providerCode: null, description: 'Out for Delivery' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    // SwiftX's hubs, its delivery warehouse and its delivery, which the line copies.
    for (const description of ['Arrived at Origin Hub', 'Departed Origin Hub', 'Arrived at Destination Hub', 'Departed Destination Hub', 'Arrived At Warehouse']) {
      expect(statusMapAnswer({ carrier: 'fsqh', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'fsqh', providerCode: null, description: 'Delivered' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    // GOFO's delivery to the letterbox, whatever its note of the PIN and door number used and its contact line say.
    for (const description of ['Delivered by Mailbox, PIN: No, Door NO: -. If you have any questions, please contact GOFO FR（www.gofo.com/fr）',
      'Delivered by Mailbox, PIN: 0000, Door NO: 00. If you have any questions, please contact Example.', 'Delivered by Mailbox.']) {
      expect(statusMapAnswer({ carrier: 'fsqh', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'delivered' });
    }
    expect(statusMapAnswer({ carrier: 'fsqh', providerCode: null, description: 'Synthetic wording' })).toEqual({ kind: 'unknown' });
    expect(fsqhEnglish(null, normalizeStatusWording('航班起飞，预计航班落地时间(12.03)'))).toBe('Flight departed, expected to land on 12.03');
    expect(fsqhEnglish(null, normalizeStatusWording('安排航班中'))).toBe('Arranging a flight');
    expect(statusMap.stage(null, normalizeStatusWording('航班落地，清关中'))).toBe('customs');
    expect(fsqhEnglish(null, normalizeStatusWording('已交仓'))).toBe('Handed to the warehouse');
  });

  it('links its plain-HTTP tracker', () => {
    expect(carrier.portal.url).toBe('http://www.fsqh.hailei2018.com:8082/trackIndex.htm?documentCode={trackingNumber}');
    expect(carrier.portal).not.toHaveProperty('canaryUrl');
    expect(carrier.links).toEqual([{ domains: ['www.fsqh.hailei2018.com'], pathPattern: '^/trackIndex\\.htm$', params: ['documentCode'] }]);
  });
});

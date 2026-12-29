import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NoHistoryError } from '../../core/errors/index.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { withReturnStates } from '../../core/status/returnState.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter, LingdongTracker } from './adapter.js';
import { LINGDONG_ORIGIN, parseLingdongPage, parseLingdongTrack } from './parser.js';
import { sameInstantIdentityPolicy } from './identity.js';
import { lingdongEnglish, lingdongShown, repeatsLingdongRow, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import carrier from './carrier.json' with { type: 'json' };

const NUMBER = 'SZLD9999999980';
const UNKNOWN = 'SZLD9900000009';
// The delivery carrier's number, which takes the order's tracking number on the tracker once the forwarder hands it on.
const PARTNER = '9900000000000000000001';
// Made-up Australia Post numbers on the line to Australia: an article id and a consignment.
const ARTICLE = '39BRK999999999000000002';
const CONSIGNMENT = '39EQE9999998';
// Noon in Beijing on 5 March, after the fixture's rows.
const READ_AT = Date.parse('2026-03-05T04:00:00Z');
// USPS's sentence for its move to the next facility, after its status for the parcel's schedule.
const NEXT_FACILITY = 'Your package is moving within the USPS network and is on track to be delivered by the expected delivery date. '
  + 'As of March 7, 2026 at 9:48 am, it is currently in transit to the next facility.';
const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Lingdong International numbers', () => {
  it('claims SZLD and ten digits, and nothing shorter, longer or under another prefix', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'lingdong', confidence: 'high', candidates: ['lingdong'] });
    for (const other of ['SZLD990000001', 'SZLD99000000001', 'SZLX9900000001', 'XSZLD9900000001', 'SZLD9900000001X']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('lingdong');
    }
  });

  it('offers LD, six digits and JP alone at low confidence, and no other length or country', () => {
    expect(detectCarrierMatch('LD999980JP')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['lingdong'] });
    for (const other of ['LD99998JP', 'LD9999980JP', 'LD999980CN', 'LX999980JP', 'LD999980JPX']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('lingdong');
    }
  });

  it('is an origin beside Australia Post for the article ids of the parcels it flies to Australia, and a suggestion after it for a consignment', () => {
    for (const number of [ARTICLE, '39B36999999999000000008']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'australia-post', confidence: 'high', candidates: ['australia-post'], origins: ['lingdong'] });
    }
    expect(detectCarrierMatch(CONSIGNMENT)).toMatchObject({ carrier: 'unknown', candidates: ['australia-post', 'lingdong'], preferred: ['australia-post'] });
    // Another sender's article, one whose check digit fails, and a consignment without its first two digits.
    for (const other of ['39XYZ9999998', '39BRK999999999000000003', 'EQE9999998', 'BRK999999999000000002']) {
      const { candidates, origins } = detectCarrierMatch(other);
      expect(candidates, other).not.toContain('lingdong');
      expect(origins, other).toBeUndefined();
    }
  });

  it('reads the number out of a link to its tracker', () => {
    expect(parseTrackingInput(`http://tms.lingdong56.com:8082/trackIndex.htm?documentCode=${NUMBER}`))
      .toMatchObject({ trackingNumber: NUMBER, carrier: 'lingdong' });
  });
});

describe('Lingdong International tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('track')));
    await expect(new LingdongTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER.toLowerCase())).resolves.toMatchObject({ current_stage: 'in_transit' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LINGDONG_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
    expect(LINGDONG_ORIGIN).toBe('http://tms.lingdong56.com:8082');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'lingdong', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads its warehouse rows on Beijing time, and the recipient without the sender', () => {
    const result = parseLingdongTrack(fixture('track'), NUMBER, READ_AT)!;
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', last_status_text: 'Shipment departed from facility',
      last_update: '2026-03-04T21:58:03+08:00', service_name: 'Synthetic Line', destination_country: 'DE',
    });
    expect(result.events).toEqual([
      { time: '2026-03-04T21:58:03+08:00', description: 'Shipment departed from facility', location: 'SHENZHEN', provider_code: 'SHIPMENT',
        stage: 'in_transit', stage_source: 'carrier_map', written_at: '2026-03-04T21:58:03+08:00' },
      { time: '2026-03-03T07:58:04+08:00', description: 'Shipment arrived at facility', location: 'SHENZHEN', provider_code: 'ARRIVAL',
        stage: 'accepted', stage_source: 'carrier_map', written_at: '2026-03-03T07:58:04+08:00' },
    ]);
    expect(result.canonical_tracking_number ?? result.delivery_tracking_number).toBeUndefined();
    expect(result.receiver_name).toBe('Synthetic Recipient');
    const text = JSON.stringify(result);
    for (const value of ['Synthetic Shop', 'LD-TEST-001', 'LDTEST0000000000001']) expect(text, value).not.toContain(value);
  });

  it('keeps the fuller of the two rows it lists for one partner scan, headline alone and with its sentence', () => {
    const payload = structuredClone(fixture('track')) as Array<{ data: Array<{ trackDetails: Array<Record<string, string>> }> }>;
    const details = payload[0]!.data[0]!.trackDetails;
    const row = (content: string, date: string) => ({ ...details[0]!, track_content: content, track_kind: '', track_location: 'SYNTHETIC HUB',
      track_date: date, track_createdate: date });
    // Newest first, as the tracker lists them: the fuller row above the headline alone, then an earlier scan.
    details.unshift(row('In transito, la spedizione è in transito', '2026-03-05 10:00:00'), row('In transito', '2026-03-05 10:00:00'),
      row('In transito', '2026-03-05 09:00:00'));
    const events = parseLingdongTrack(payload, NUMBER, Date.parse('2026-03-05T06:00:00Z'))!.events ?? [];
    expect(events.slice(0, 2).map(({ time, description, stage }) => [time, description, stage])).toEqual([
      ['2026-03-05T10:00:00+08:00', 'In transito, la spedizione è in transito', 'in_transit'],
      ['2026-03-05T09:00:00+08:00', 'In transito', 'in_transit'],
    ]);
    expect(events).toHaveLength(4);
    expect(repeatsLingdongRow('In transito', 'In transito, la spedizione è in transito')).toBe(true);
    expect(repeatsLingdongRow('In transito, la spedizione è in transito', 'In transito')).toBe(false);
    // A headline whose fuller row gives another stage, or a headline the map does not know, stays its own row.
    expect(repeatsLingdongRow('In consegna', 'In consegna, la spedizione è stata consegnata')).toBe(false);
    expect(repeatsLingdongRow('Synthetic', 'Synthetic, the same')).toBe(false);
    // USPS's status alone repeats it with USPS's sentence after the arrow, and its move to the next facility the status for
    // the parcel's schedule whose sentence names that move. Two statuses alone are two rows, as on Huahai's tracker.
    expect(repeatsLingdongRow('Departed USPS Facility', 'Departed USPS Facility -> Your item departed our USPS facility in EXAMPLE '
      + 'DISTRIBUTION CENTER on March 7, 2026 at 5:58 am. The item is currently in transit to the destination.')).toBe(true);
    expect(repeatsLingdongRow('Shipping Label Created', 'Shipping Label Created -> A shipping label has been prepared for your item. '
      + 'A delivery date will be provided when USPS receives the package.')).toBe(true);
    expect(repeatsLingdongRow('In Transit to Next Facility', `In Transit, Arriving On Time -> ${NEXT_FACILITY}`)).toBe(true);
    expect(repeatsLingdongRow(`In Transit, Arriving On Time -> ${NEXT_FACILITY}`, 'In Transit to Next Facility')).toBe(false);
    expect(repeatsLingdongRow('In Transit to Next Facility', 'In Transit, Arriving On Time')).toBe(false);
    expect(repeatsLingdongRow('Arrived at USPS Facility', 'Departed USPS Facility -> Your item departed our USPS facility.')).toBe(false);
  });

  it('lets the fuller row take over the scan stored as its headline alone', () => {
    const scan = (description: string, location = '') => ({ stage: 'in_transit', description, location, providerCode: '' });
    const { matches } = sameInstantIdentityPolicy;
    expect(matches!(scan(`In Transit, Arriving On Time -> ${NEXT_FACILITY}`), scan('In Transit to Next Facility'))).toBe(true);
    expect(matches!(scan('Departed USPS Facility -> Your item departed our USPS facility.', 'EXAMPLE DISTRIBUTION CENTER'),
      scan('Departed USPS Facility', 'EXAMPLE DISTRIBUTION CENTER'))).toBe(true);
    expect(matches!(scan('In Transit to Next Facility'), scan(`In Transit, Arriving On Time -> ${NEXT_FACILITY}`))).toBe(false);
    expect(matches!(scan('Departed USPS Facility -> Your item departed our USPS facility.', 'EXAMPLE DISTRIBUTION CENTER'),
      scan('Departed USPS Facility', 'SAMPLE DISTRIBUTION CENTER'))).toBe(false);
  });

  it('keeps one row of a scan it lists in both languages and again in Chinese alone, and shows a Chinese one alone in English', () => {
    const payload = structuredClone(fixture('track')) as Array<{ data: Array<{ trackDetails: Array<Record<string, string>> }> }>;
    const details = payload[0]!.data[0]!.trackDetails;
    const row = (content: string, date: string) => ({ ...details[0]!, track_content: content, track_kind: '', track_location: 'SYNTHETIC HUB',
      track_date: date, track_createdate: date });
    details.unshift(row('快件离开作业中心', '2026-03-05 11:00:00'),
      row('快件离开作业中心', '2026-03-05 10:00:00'), row('Shipment departed from facility(中文:快件离开作业中心)', '2026-03-05 10:00:00'),
      row('Shipment arrived at facility(中文:快件到达作业中心)', '2026-03-05 09:00:00'), row('快件到达作业中心', '2026-03-05 09:00:00'));
    const events = parseLingdongTrack(payload, NUMBER, Date.parse('2026-03-05T06:00:00Z'))!.events ?? [];
    expect(events.map(({ time, description, stage }) => [time, description, stage]).slice(0, -2)).toEqual([
      ['2026-03-05T11:00:00+08:00', 'Shipment departed from facility', 'in_transit'],
      // The brackets go once the result is cleaned.
      ['2026-03-05T10:00:00+08:00', 'Shipment departed from facility(中文:快件离开作业中心)', 'in_transit'],
      ['2026-03-05T09:00:00+08:00', 'Shipment arrived at facility(中文:快件到达作业中心)', 'in_transit'],
    ]);
    // A row stored in Chinese is the scan now shown in English.
    const scan = (description: string) => ({ stage: 'in_transit', description, location: 'SYNTHETIC HUB', providerCode: '' });
    expect(sameInstantIdentityPolicy.matches!(scan('Shipment arrived at facility'), scan('快件到达作业中心'))).toBe(true);
    expect(sameInstantIdentityPolicy.matches!(scan('Shipment departed from facility'), scan('快件到达作业中心'))).toBe(false);
  });

  it('shows the English half of a row worded in Chinese and then in English, staged by the whole row', () => {
    const payload = structuredClone(fixture('track')) as Array<{ data: Array<{ trackDetails: Array<Record<string, string>> }> }>;
    const details = payload[0]!.data[0]!.trackDetails;
    const row = (content: string, date: string) => ({ ...details[0]!, track_content: content, track_kind: '', track_location: '',
      track_date: date, track_createdate: date });
    details.unshift(row('航班抵达【Flight arrival】', '2026-03-05 10:00:00'),
      row('There is a delay in the flight schedule. It is expected to arrive at the local time on the 5th', '2026-03-05 09:30:00'),
      row('预计11.9航班/Scheduled flight on November 9st', '2026-03-05 09:00:00'));
    const events = parseLingdongTrack(payload, NUMBER, Date.parse('2026-03-05T06:00:00Z'))!.events ?? [];
    expect(events.slice(0, 3).map(({ description, stage, stage_source }) => [description, stage, stage_source])).toEqual([
      ['Flight arrival', 'in_transit', 'carrier_map'],
      // The flight booked before it flies, and its expected landing, are forecasts: notices on the stage of the scan before them.
      ['There is a delay in the flight schedule. It is expected to arrive at the local time on the 5th', 'in_transit', 'none'],
      ['Scheduled flight on November 9st', 'in_transit', 'none'],
    ]);
    expect(events.slice(3).find((event) => event.stage)?.stage).toBe('in_transit');
    // The app reads the English half shown alone by the same map, the flight booked as a notice.
    // GOFO's loading at its hub and its transfer to the next one are transit too.
    for (const description of ['Flight arrival', 'Received by local delivery company', 'Loaded on Vehicle', 'In Transit to Next Facility']) {
      expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // The delivery partner holding the order's data, the record's first row.
    expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description: 'Pre-Advised In Last Mile Carrier' })).toEqual({ kind: 'mapped', stage: 'registered' });
    for (const description of ['Scheduled flight on November 9st', 'Flight scheduled for October 28th', 'Expect flight 30th.',
      'It is expected to arrive at the local time on the 17th', 'There is a delay in the flight schedule. It is expected to arrive at the local time on the 21st']) {
      expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description }), description)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
    }
    // A row in one language, or whose halves are not Chinese and then English, is shown whole.
    for (const wording of ['货物电子信息已经收到', 'Shipment arrived at facility', 'Example/Sample', '示例/示例', 'Example 示例/Sample', '示例【示例】']) {
      expect(lingdongEnglish(wording), wording).toBeUndefined();
    }
  });

  it('reads the landing on the destination’s clock when the flight would last five hours on Beijing’s', () => {
    const read = (landing: string, unloading: string, country = 'ES') => {
      const payload = structuredClone(fixture('track')) as Array<{ data: Array<Record<string, unknown> & { trackDetails: Array<Record<string, string>> }> }>;
      const record = payload[0]!.data[0]!;
      const template = record.trackDetails[0]!;
      record.consigneeCountry = country;
      record.trackDetails = [
        ['2026-02-04 19:04:00', '清关中【Customs clearance in progress】'], [unloading, '拆板作业中，等待取货通知【Under destuffing, waiting for pickup instructions.】'],
        [landing, '航班抵达【Flight arrival】'], ['2026-02-04 03:29:00', '航班已起飞【The flight has taken off.】'],
      ].map(([date, content], index) => ({ ...template, track_id: String(index + 1), track_date: date!, track_createdate: '2026-02-05 15:50:00',
        track_kind: '', track_location: '', track_content: content! }));
      return Object.fromEntries((parseLingdongTrack(payload, NUMBER, Date.parse('2026-02-06T06:00:00Z'))!.events ?? [])
        .map(({ description, time, time_zone_basis }) => [description!.split(' ')[0], [time, time_zone_basis]]));
    };
    expect(read('2026-02-04 08:41:00', '2026-02-04 10:31:00')).toEqual({
      The: ['2026-02-04T03:29:00+08:00', undefined], Flight: ['2026-02-04T08:41:00+01:00', 'destination'],
      Under: ['2026-02-04T10:31:00+01:00', 'destination'], Customs: ['2026-02-04T19:04:00+08:00', undefined],
    });
    // A flight of thirteen hours fits Beijing's clock, and a country of several zones names none.
    expect(read('2026-02-04 16:41:00', '2026-02-04 18:31:00').Flight).toEqual(['2026-02-04T16:41:00+08:00', undefined]);
    expect(read('2026-02-04 08:41:00', '2026-02-04 10:31:00', 'US').Flight).toEqual(['2026-02-04T08:41:00+08:00', undefined]);
  });

  it('reads an air agent\'s flight rows whose day comes with a question mark after the month', () => {
    const payload = structuredClone(fixture('track')) as Array<{ data: Array<{ trackDetails: Array<Record<string, string>> }> }>;
    const details = payload[0]!.data[0]!.trackDetails;
    const row = (content: string, date: string) => ({ ...details[0]!, track_content: content, track_kind: '', track_location: '',
      track_date: date, track_createdate: date });
    details.unshift(row('Flight ETA Mar? 6.', '2026-03-05 10:00:00'), row('The flight has departed Mar? 5.', '2026-03-05 09:30:00'),
      row('Flight ETD Mar? 5.', '2026-03-05 09:00:00'));
    const events = parseLingdongTrack(payload, NUMBER, Date.parse('2026-03-05T06:00:00Z'))!.events ?? [];
    expect(events.slice(0, 3).map(({ stage, stage_source }) => [stage, stage_source])).toEqual([
      ['in_transit', 'none'], ['in_transit', 'carrier_map'], ['in_transit', 'none'],
    ]);
  });

  it('leaves out a row of punctuation alone, which names nothing', () => {
    const payload = structuredClone(fixture('track')) as Array<{ data: Array<{ trackDetails: Array<Record<string, string>> }> }>;
    const details = payload[0]!.data[0]!.trackDetails;
    details.unshift({ ...details[0]!, track_content: '.', track_kind: '', track_location: '', track_date: '2026-03-05 10:00:00',
      track_createdate: '2026-03-05 10:00:00' });
    const result = parseLingdongTrack(payload, NUMBER, Date.parse('2026-03-05T06:00:00Z'))!;
    expect(result.events?.map((row) => row.description)).not.toContain('.');
    expect(result.last_status_text).not.toBe('.');
  });

  it('reads Poste Italiane’s relayed scans on Beijing time, the clock the platform writes them on', () => {
    const payload = structuredClone(fixture('track')) as Array<{ data: Array<{ trackDetails: Array<Record<string, string>> }> }>;
    const details = payload[0]!.data[0]!.trackDetails;
    // Written at 16:53 in Beijing, 09:53 in Rome: read on Rome's clock, the scan would come after its own writing.
    details.unshift({ ...details[0]!, track_content: 'In transito, la spedizione è in transito', track_kind: '', track_location: 'SYNTHETIC HUB',
      track_date: '2026-03-05 13:34:09', track_createdate: '2026-03-05 16:53:11' });
    const [scan] = parseLingdongTrack(payload, NUMBER, Date.parse('2026-03-05T09:00:00Z'))!.events ?? [];
    expect(scan).toMatchObject({ time: '2026-03-05T13:34:09+08:00', written_at: '2026-03-05T16:53:11+08:00', stage: 'in_transit' });
  });

  it('reads GOFO’s delivery in France by its map, with the note and the contact line results leave out', () => {
    const contact = 'If you have any questions, please contact GOFO FR（www.gofo.com/fr）';
    for (const wording of ['Delivered by Mailbox.', `Delivered by Mailbox. ${contact}`, `Delivered by Mailbox, PIN: No, Door NO: -. ${contact}`]) {
      const payload = structuredClone(fixture('track')) as Array<{ data: Array<{ trackDetails: Array<Record<string, string>> }> }>;
      const details = payload[0]!.data[0]!.trackDetails;
      details.unshift({ ...details[0]!, track_content: wording, track_kind: '', track_location: 'Example Town',
        track_date: '2026-03-06 15:10:20', track_createdate: '2026-03-06 23:40:00' });
      const result = parseLingdongTrack(payload, NUMBER, Date.parse('2026-03-07T00:00:00Z'))!;
      expect(result.current_stage, wording).toBe('delivered');
      expect(result.events![0], wording).toMatchObject({ stage: 'delivered', stage_source: 'carrier_map' });
    }
    // GOFO's delivery in the United States names the spot.
    expect(statusMap.stage(null, 'delivered, door/yard.')).toBe('delivered');
    // A delivery the map does not list keeps to the shared rules.
    expect(statusMap.stage(null, `Delivered by Sample Robot, PIN: No, Door NO: -. ${contact}`)).toBeUndefined();
  });

  it('reads USPS’s round with the hour or the window it promises by its map', () => {
    for (const promise of ['by 9:00pm', 'Between 9:00am and 1:00pm']) {
      expect(statusMap.stage(null, normalizeStatusWording(`Out for Delivery, Expected Delivery ${promise}`)), promise).toBe('out_for_delivery');
    }
    expect(statusMap.stage(null, normalizeStatusWording('Out for Delivery, Expected Delivery soon'))).toBeUndefined();
  });

  it('reads GOFO’s scans on the line into the United States on GOFO’s clocks, as JRT’s tracker does', () => {
    const payload = structuredClone(fixture('track')) as Array<{ data: Array<{ trackDetails: Array<Record<string, string>> }> }>;
    const details = payload[0]!.data[0]!.trackDetails;
    // GOFO's hub dates its scans on Chicago's clock and its label on Pacific time; read on Beijing time the hub scan comes 14 hours early.
    details.unshift({ ...details[0]!, track_content: 'Arrived at GOFO Regional Hub', track_kind: '', track_location: 'Melrose Park,IL',
      track_date: '2026-03-06 05:12:40', track_createdate: '2026-03-06 19:13:02' },
    { ...details[0]!, track_content: 'Shipping Label Created', track_kind: '', track_location: '',
      track_date: '2026-03-05 02:10:00', track_createdate: '2026-03-05 18:11:00' });
    const result = parseLingdongTrack(payload, NUMBER, Date.parse('2026-03-07T00:00:00Z'))!;
    const event = (description: string) => result.events?.find((row) => row.description === description);
    expect(event('Arrived at GOFO Regional Hub')).toMatchObject({ time: '2026-03-06T05:12:40-06:00', time_zone: 'America/Chicago', time_zone_basis: 'place' });
    expect(event('Shipping Label Created')).toMatchObject({ time: '2026-03-05T02:10:00-08:00', time_zone: 'America/Los_Angeles', time_zone_basis: 'carrier' });
    expect(event('Shipment departed from facility')).toMatchObject({ time: '2026-03-04T21:58:03+08:00' });
    expect(result.last_update).toBe('2026-03-06T05:12:40-06:00');
  });

  it('reads GOFO’s scans at a station without its state, or without a place, on the station’s clock', () => {
    const payload = structuredClone(fixture('track')) as Array<{ data: Array<{ trackDetails: Array<Record<string, string>> }> }>;
    const details = payload[0]!.data[0]!.trackDetails;
    const row = (content: string, place: string, clock: string, written: string) =>
      ({ ...details[0]!, track_content: content, track_kind: '', track_location: place, track_date: clock, track_createdate: written });
    const plain = details[0]!;
    const read = (...rows: Array<Record<string, string>>) => {
      details.splice(0, details.length, ...rows, plain);
      return parseLingdongTrack(payload, NUMBER, Date.parse('2026-03-09T00:00:00Z'))!.events!.slice(0, rows.length).map(({ time, time_zone }) => [time, time_zone]);
    };
    expect(read(
      row('In Transit to Next Facility', 'Vernon', '2026-03-07 08:03:56', '2026-03-08 21:57:14'),
      row('Departed GOFO Regional Hub', 'Melrose Park', '2026-03-06 10:23:47', '2026-03-08 21:57:14'),
      row('Loaded on Vehicle', '', '2026-03-06 10:18:46', '2026-03-08 21:57:14'))).toEqual([
      ['2026-03-07T08:03:56-08:00', 'America/Los_Angeles'], ['2026-03-06T10:23:47-06:00', 'America/Chicago'], ['2026-03-06T10:18:46-06:00', 'America/Chicago']]);
    // USPS writes some of the same words, on Beijing time: a record that never names GOFO stays on it.
    expect(read(row('In Transit to Next Facility', 'Vernon', '2026-03-07 08:03:56', '2026-03-08 21:57:14'))).toEqual([['2026-03-07T08:03:56+08:00', undefined]]);
    // Written with no other scan of GOFO's, a row without a place says nothing of its clock.
    expect(read(
      row('Loaded on Vehicle', '', '2026-03-07 10:18:46', '2026-03-08 22:57:14'),
      row('Departed GOFO Regional Hub', 'Melrose Park', '2026-03-06 10:23:47', '2026-03-08 21:57:14'))[0]).toEqual(['2026-03-07T10:18:46+08:00', undefined]);
  });

  it('reads GOFO France’s, DPD’s, Royal Mail’s and La Poste’s rows on their clocks', () => {
    const read = (country: string, ...rows: [string, string, string][]) => {
      const payload = structuredClone(fixture('track')) as Array<{ data: Array<Record<string, unknown> & { trackDetails: Array<Record<string, string>> }> }>;
      const record = payload[0]!.data[0]!;
      record.consigneeCountry = country;
      record.trackDetails.unshift(...rows.map(([content, location, date]) => ({ ...record.trackDetails[0]!, track_content: content, track_kind: '',
        track_location: location, track_date: date, track_createdate: '2026-03-07 09:30:00' })));
      return parseLingdongTrack(payload, NUMBER, Date.parse('2026-03-08T00:00:00Z'))!.events!.slice(0, rows.length)
        .map(({ time, time_zone, time_zone_basis }) => [time, time_zone, time_zone_basis]);
    };
    expect(read('FR', ['Arrived at sorting center', 'Paris', '2026-03-06 10:25:56'],
      ['Your package is being prepared by the sender and will be handed over to us soon', '', '2026-03-05 08:30:13'])).toEqual([
      ['2026-03-06T10:25:56+01:00', 'Europe/Paris', 'carrier'], ['2026-03-05T08:30:13+01:00', 'Europe/Paris', 'carrier'],
    ]);
    // The line's own sorting centre in China stays on Beijing's clock.
    expect(read('FR', ['Arrived at sorting center', 'SHENZHEN', '2026-03-05 10:25:56'])).toEqual([['2026-03-05T10:25:56+08:00', undefined, undefined]]);
    expect(read('GB', ['Delivered', 'GB', '2026-03-06 13:03:12'], ['ARRIVED AT DESTINATION AIRPORT', 'GB', '2026-03-05 10:00:00'])).toEqual([
      ['2026-03-06T13:03:12+00:00', 'Europe/London', 'carrier'], ['2026-03-05T10:00:00+08:00', undefined, undefined]]);
    expect(read('GB', ['DELIVERED TO SAFE PLACE', 'GB', '2026-03-06 11:19:21'])).toEqual([['2026-03-06T11:19:21+00:00', 'Europe/London', 'carrier']]);
    expect(read('FR', ['your parcel is transiting through our logistics platforms.', 'fr', '2026-03-05 22:48:00'])).toEqual([
      ['2026-03-05T22:48:00+01:00', 'Europe/Paris', 'carrier']]);
    expect(read('CH', ['Parcel handed to DPD', '', '2026-03-06 11:54:28'])).toEqual([['2026-03-06T11:54:28+01:00', 'Europe/Zurich', 'destination']]);
    // The last mile's rows in capitals under Spain's code are on Spanish time, where CTT Express's own sentence for the
    // same scan is on Beijing's, both at one instant.
    expect(read('ES', ['OUT FOR DELIVERY', 'ES', '2026-03-06 07:54:59'], ['En reparto, Tu envío se entregará hoy', '', '2026-03-06 14:54:59'],
      ['THE PARCEL HAS ARRIVED AT TRANSIT FACILITY', 'ES', '2026-03-05 09:42:06'])).toEqual([
      ['2026-03-06T07:54:59+01:00', 'Europe/Madrid', 'destination'], ['2026-03-06T14:54:59+08:00', undefined, undefined],
      ['2026-03-05T09:42:06+01:00', 'Europe/Madrid', 'destination'],
    ]);
    // The same feed's airport steps are the forwarder's, and so are rows in small letters.
    expect(read('GB', ['COLLECTED FROM AIRPORT TERMINAL', 'GB', '2026-03-06 21:49:00'], ['Released by the line', 'GB', '2026-03-06 08:00:00'])).toEqual([
      ['2026-03-06T21:49:00+08:00', undefined, undefined], ['2026-03-06T08:00:00+08:00', undefined, undefined],
    ]);
    // A row on Beijing's clock whose digits read later than the last mile's scan, but which came before it.
    expect(read('GB', ['OUT FOR DELIVERY', 'GB', '2026-03-06 07:22:33'], ['Delivery to last mile operator', '', '2026-03-06 14:20:00']).map(([time]) => time))
      .toEqual(['2026-03-06T07:22:33+00:00', '2026-03-06T14:20:00+08:00']);
  });

  it('keeps each UPS scan once, in UPS’s English, and a scan copied in Chinese alone on UPS’s wall clock at its town', () => {
    const payload = structuredClone(fixture('track')) as Array<{ data: Array<{ trackDetails: Array<Record<string, string>> }> }>;
    const details = payload[0]!.data[0]!.trackDetails;
    // Written down in one batch, after the scans.
    const row = (content: string, location: string, date: string) => ({ ...details[0]!, track_content: content, track_kind: '',
      track_location: location, track_date: date, track_createdate: '2026-03-06 22:05:00' });
    // The tracker copies UPS's scans in Chinese on UPS's wall clock, and in UPS's English on Beijing time, after UPS's category
    // or not: read on Beijing time, the Chinese copies came 13 hours early.
    details.unshift(
      row('On the Way, Loaded on Delivery Vehicle', 'Harrisburg, PA, United States', '2026-03-06 20:28:25'),
      row('UPS 设施处理', 'HARRISBURG,PA,US', '2026-03-06 07:04:09'),
      row('已装上递送车辆', 'HARRISBURG,PA,US', '2026-03-06 07:28:25'),
      row('Arrived at Facility', 'Harrisburg, PA, United States', '2026-03-06 15:01:00'),
      row('On the Way, Arrived at Facility', 'Harrisburg, PA, United States', '2026-03-06 15:01:00'),
      row('抵达设施', 'HARRISBURG,PA,US', '2026-03-06 02:01:00'),
      row('Label Created, Shipper created a label, UPS has not received the package yet.', 'United States', '2026-03-05 03:25:40'),
      row('发件人已创建标签，但是 UPS 尚未收到包裹。', 'US', '2026-03-04 14:25:40'));
    const result = dateLocalClocks('lingdong', parseLingdongTrack(payload, NUMBER, Date.parse('2026-03-07T00:00:00Z'))!);
    expect(result.events!.slice(0, 5).map(({ time, time_zone_basis, description, stage }) => [time, time_zone_basis, description, stage])).toEqual([
      ['2026-03-06T20:28:25+08:00', undefined, 'On the Way, Loaded on Delivery Vehicle', 'out_for_delivery'],
      ['2026-03-06T15:01:00+08:00', undefined, 'On the Way, Arrived at Facility', 'in_transit'],
      // UPS's scan the tracker copies in Chinese alone shows UPS's English, dated at its town.
      ['2026-03-06T07:04:09-05:00', 'place', 'Processing at UPS Facility', 'in_transit'],
      ['2026-03-05T03:25:40+08:00', undefined, 'Label Created, Shipper created a label, UPS has not received the package yet.', 'registered'],
      ['2026-03-04T21:58:03+08:00', undefined, 'Shipment departed from facility', 'in_transit'],
    ]);
    expect(result.events).toHaveLength(6);
  });

  it('reads UPS’s delivery in English on Beijing time, under a town, state and US as its Chinese copies are', () => {
    const payload = structuredClone(fixture('track')) as Array<{ data: Array<{ trackDetails: Array<Record<string, string>> }> }>;
    const details = payload[0]!.data[0]!.trackDetails;
    const row = (content: string, location: string, date: string) => ({ ...details[0]!, track_content: content, track_kind: '',
      track_location: location, track_date: date, track_createdate: '2026-03-07 08:05:00' });
    // Read on the town's clock, the delivery came 13 hours late, the morning after the round.
    details.unshift(
      row('Delivered, DELIVERED', 'HARRISBURG, PA, US', '2026-03-07 04:51:08'),
      row('Out for Delivery, Out For Delivery Today', 'Harrisburg, PA, United States', '2026-03-06 22:20:10'));
    const result = dateLocalClocks('lingdong', parseLingdongTrack(payload, NUMBER, Date.parse('2026-03-08T00:00:00Z'))!);
    expect(result.events!.slice(0, 3).map(({ time, time_zone, description, stage }) => [time, time_zone, description, stage])).toEqual([
      ['2026-03-07T04:51:08+08:00', undefined, 'Delivered, DELIVERED', 'delivered'],
      ['2026-03-06T22:20:10+08:00', undefined, 'Out for Delivery, Out For Delivery Today', 'out_for_delivery'],
      ['2026-03-04T21:58:03+08:00', undefined, 'Shipment departed from facility', 'in_transit'],
    ]);
  });

  it('reads USPS’s rows, with its sentence or not, and the way back to the sender after a return as the return', () => {
    const payload = structuredClone(fixture('track')) as Array<{ data: Array<{ trackDetails: Array<Record<string, string>> }> }>;
    const details = payload[0]!.data[0]!.trackDetails;
    const row = (content: string, location: string, date: string) => ({ ...details[0]!, track_content: content, track_kind: '',
      track_location: location, track_date: date, track_createdate: date });
    // Newest first: USPS takes the parcel, sends it on, the return starts and the parcel goes back to the sender.
    details.unshift(
      row('Delivered, To Original Sender -> Your item has been delivered to the original sender at 1:00 pm on March 9, 2026 in EXAMPLE TOWN, IL .',
        'EXAMPLE TOWN, IL', '2026-03-10 03:00:00'),
      row('Arrived at Military Post Office', 'EXAMPLE TOWN, IL', '2026-03-09 22:00:00'),
      row('Departed USPS Facility', 'EXAMPLE DISTRIBUTION CENTER', '2026-03-09 12:00:00'),
      row('Return to Sender Processed', 'EXAMPLE CITY, IL', '2026-03-08 23:00:00'),
      row('Customs Clearance', 'EXAMPLE CITY', '2026-03-08 22:00:00'),
      row('Returned to Sender', '', '2026-03-08 12:00:00'),
      row('Dispatched from USPS International Service Center', 'EXAMPLE INTERNATIONAL DISTRIBUTION CENTER', '2026-03-08 01:00:00'),
      row('Arrived at USPS Facility -> Your item arrived at our USPS facility in EXAMPLE DISTRIBUTION CENTER on March 7, 2026 at 10:00 am. The item is currently in transit to the destination.',
        'EXAMPLE DISTRIBUTION CENTER', '2026-03-08 00:00:00'),
      row('Accepted at USPS Facility', 'EXAMPLE TOWN IL DISTRIBUTION CENTER', '2026-03-07 22:00:00'));
    const result = parseLingdongTrack(payload, NUMBER, Date.parse('2026-03-11T00:00:00Z'))!;
    expect(result.events!.slice(0, 9).map(({ stage }) => stage)).toEqual(['returned', 'exception', 'exception', 'exception', 'exception',
      'exception', 'in_transit', 'in_transit', 'in_transit']);
    expect(withReturnStates(result).events!.slice(0, 7).map(({ return_state: state }) => state))
      .toEqual([undefined, 'under_way', 'under_way', 'under_way', 'under_way', 'under_way', undefined]);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map' });
    // USPS's sentence can speak of the package rather than the item: the status before the arrow still decides.
    expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description: 'In Transit, Arriving On Time -> Your package is moving within '
      + 'the USPS network and is on track to be delivered by the expected delivery date. As of March 7, 2026 at 10:00 am, it is currently in '
      + 'transit to the next facility.' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it('keeps each USPS scan once, on the facility’s clock, whichever of the platform’s writes listed it', () => {
    const payload = structuredClone(fixture('track')) as Array<{ data: Array<{ trackDetails: Array<Record<string, string>> }> }>;
    const details = payload[0]!.data[0]!.trackDetails;
    const row = (content: string, location: string, date: string, written: string) => ({ ...details[0]!, track_content: content,
      track_kind: '', track_location: location, track_date: date, track_createdate: written });
    const label = 'Shipping Label Created -> A shipping label has been prepared for your item. A delivery date will be provided when USPS '
      + 'receives the package; contact the shipper or shipping partner with any inquiries.';
    const departed = 'Departed USPS Facility -> Your item departed our USPS facility in SAMPLE CITY NY DISTRIBUTION CENTER on March 7, 2026 '
      + 'at 5:58 am. The item is currently in transit to the destination.';
    // Newest first. The platform writes USPS's wall clocks on Beijing time from the facility's zone, a scan as its status
    // alone and with its sentence; some writes take Eastern time for every facility, an hour early at a Chicago facility,
    // and the rows it echoes after their English keep the facility's wall clock.
    details.unshift(
      row('In Transit to Next Facility', '', '2026-03-07 22:48:00', '2026-03-08 09:40:11'),
      row(`In Transit, Arriving On Time -> ${NEXT_FACILITY}`, '', '2026-03-07 22:48:00', '2026-03-07 23:35:18'),
      row(departed, 'SAMPLE CITY NY DISTRIBUTION CENTER', '2026-03-07 18:58:00', '2026-03-08 04:04:10'),
      row('Departed USPS Facility', 'SAMPLE CITY NY DISTRIBUTION CENTER', '2026-03-07 18:58:00', '2026-03-07 23:35:18'),
      row('Arrived at USPS Facility', 'SAMPLE CITY NY DISTRIBUTION CENTER', '2026-03-07 15:51:00', '2026-03-07 23:35:18'),
      row('Arrived at USPS Facility(中文:Arrived at USPS Facility)', 'SAMPLE CITY NY DISTRIBUTION CENTER', '2026-03-07 02:51:00', '2026-03-07 09:22:32'),
      // Two arrivals an hour apart that one write lists are two scans.
      row('Arrived at USPS Facility', 'EXAMPLE TOWN IL DISTRIBUTION CENTER', '2026-03-07 03:58:00', '2026-03-07 14:11:40'),
      row('Arrived at USPS Facility', 'EXAMPLE TOWN IL DISTRIBUTION CENTER', '2026-03-07 02:58:00', '2026-03-07 14:11:40'),
      row('Accepted at USPS Facility', 'EXAMPLE TOWN IL DISTRIBUTION CENTER', '2026-03-07 01:43:00', '2026-03-07 14:11:40'),
      row('Accepted at USPS Facility', 'EXAMPLE TOWN IL DISTRIBUTION CENTER', '2026-03-07 00:43:00', '2026-03-07 04:08:47'),
      // USPS's label, under the town, its state and ZIP code, is on Beijing time too: GOFO's comes without a place.
      row(label, 'EXAMPLE TOWN, IL 00000', '2026-03-05 18:36:00', '2026-03-06 17:16:41'),
      row('Shipping Label Created', 'EXAMPLE TOWN, IL 00000', '2026-03-05 18:36:00', '2026-03-09 23:35:18'),
      row('Shipping Label Created', 'EXAMPLE TOWN, IL 00000', '2026-03-05 17:36:00', '2026-03-10 14:15:26'),
      row(label, 'EXAMPLE TOWN, IL 00000', '2026-03-05 17:36:00', '2026-03-08 22:52:41'));
    const result = dateLocalClocks('lingdong', parseLingdongTrack(payload, NUMBER, Date.parse('2026-03-11T00:00:00Z'))!);
    expect(result.events!.map(({ time, location, description, stage, stage_source }) => [time, location, description, stage, stage_source])).toEqual([
      ['2026-03-07T22:48:00+08:00', undefined, `In Transit, Arriving On Time -> ${NEXT_FACILITY}`, 'in_transit', 'carrier_map'],
      ['2026-03-07T18:58:00+08:00', 'SAMPLE CITY NY DISTRIBUTION CENTER', departed, 'in_transit', 'carrier_map'],
      ['2026-03-07T15:51:00+08:00', 'SAMPLE CITY NY DISTRIBUTION CENTER', 'Arrived at USPS Facility', 'in_transit', 'carrier_map'],
      ['2026-03-07T03:58:00+08:00', 'EXAMPLE TOWN IL DISTRIBUTION CENTER', 'Arrived at USPS Facility', 'in_transit', 'carrier_map'],
      ['2026-03-07T02:58:00+08:00', 'EXAMPLE TOWN IL DISTRIBUTION CENTER', 'Arrived at USPS Facility', 'in_transit', 'carrier_map'],
      ['2026-03-07T01:43:00+08:00', 'EXAMPLE TOWN IL DISTRIBUTION CENTER', 'Accepted at USPS Facility', 'in_transit', 'carrier_map'],
      ['2026-03-05T18:36:00+08:00', 'EXAMPLE TOWN, IL, 00000', label, 'registered', 'carrier_map'],
      ['2026-03-04T21:58:03+08:00', 'SHENZHEN', 'Shipment departed from facility', 'in_transit', 'carrier_map'],
      ['2026-03-03T07:58:04+08:00', 'SHENZHEN', 'Shipment arrived at facility', 'accepted', 'carrier_map'],
    ]);
    // USPS's label alone stays on Beijing time.
    details.splice(0, details.length - 2, row('Shipping Label Created', 'EXAMPLE TOWN, IL 00000', '2026-03-05 18:36:00', '2026-03-09 23:35:18'));
    const [alone] = dateLocalClocks('lingdong', parseLingdongTrack(payload, NUMBER, Date.parse('2026-03-11T00:00:00Z'))!).events!.slice(-3);
    expect(alone).toMatchObject({ time: '2026-03-05T18:36:00+08:00', description: 'Shipping Label Created', stage: 'registered' });
    expect(alone!.time_zone).toBeUndefined();
  });

  describe('USPS’s scans the tracker echoes, whose clock the platform wrote unread', () => {
    // Newest first, as the tracker lists them.
    const read = (...rows: readonly (readonly [content: string, place: string, clock: string, written: string])[]) => {
      const payload = structuredClone(fixture('track')) as Array<{ data: Array<{ trackDetails: Array<Record<string, string>> }> }>;
      const details = payload[0]!.data[0]!.trackDetails;
      details.unshift(...rows.map(([content, place, clock, written]) => ({ ...details[0]!, track_content: content, track_kind: '',
        track_location: place, track_date: clock, track_createdate: written })));
      const result = dateLocalClocks('lingdong', parseLingdongTrack(payload, NUMBER, Date.parse('2026-03-20T00:00:00Z'))!);
      return { ...result, scans: result.events!.slice(0, -2).map(({ time, time_zone, location, description }) => [time, time_zone, location, description]) };
    };
    const echoed = (wording: string) => `${wording}(中文:${wording})`;
    const NEXT = 'In Transit to Next Facility';
    const CITY = 'SAMPLE CITY NY DISTRIBUTION CENTER';
    const FLORIDA = 'EXAMPLE TOWN FL DISTRIBUTION CENTER';
    const ILLINOIS = 'EXAMPLE TOWN IL DISTRIBUTION CENTER';
    const left = (place: string, clock: string) => `Departed USPS Facility -> Your item departed our USPS facility in ${place} on March 7, 2026 at ${clock}. `
      + 'The item is currently in transit to the destination.';

    it('keeps the platform’s row of a scan it also lists echoed, with the country after the place and to the second', () => {
      const result = read(
        [echoed('Arrived at USPS Facility'), `${CITY}, US`, '2026-03-07 19:35:49', '2026-03-08 14:03:49'],
        ['Arrived at USPS Facility', CITY, '2026-03-08 08:35:00', '2026-03-08 09:57:07'],
        [`In Transit, Arriving On Time -> ${NEXT_FACILITY}`, '', '2026-03-07 22:48:00', '2026-03-07 23:35:18'],
        [echoed(NEXT), 'US', '2026-03-07 09:48:00', '2026-03-08 14:03:49'],
        [left(CITY, '5:58 am'), CITY, '2026-03-07 18:58:00', '2026-03-07 23:35:18'],
        [echoed(left(CITY, '5:58 am')), `${CITY}, US`, '2026-03-07 05:58:50', '2026-03-08 14:03:49']);
      expect(result.scans).toEqual([
        ['2026-03-08T08:35:00+08:00', undefined, CITY, 'Arrived at USPS Facility'],
        ['2026-03-07T22:48:00+08:00', undefined, undefined, `In Transit, Arriving On Time -> ${NEXT_FACILITY}`],
        ['2026-03-07T18:58:00+08:00', undefined, CITY, left(CITY, '5:58 am')],
      ]);
      expect(result.last_update).toBe('2026-03-08T08:35:00+08:00');
    });

    it('dates one it lists only echoed on the facility’s zone, and a move between two on that of the facility before it', () => {
      const written = '2026-03-08 14:03:49';
      expect(read(
        [echoed('Out for Delivery'), 'EXAMPLE TOWN, IL 00000, US', '2026-03-07 08:10:00', written],
        [echoed(NEXT), 'US', '2026-03-07 04:20:00', written],
        [echoed('Departed USPS Facility'), `${ILLINOIS}, US`, '2026-03-07 03:15:20', written],
        [echoed(NEXT), 'US', '2026-03-06 21:05:00', written],
        [echoed('Arrived at USPS Facility'), CITY, '2026-03-06 20:51:00', written],
        [echoed(NEXT), 'US', '2026-03-06 19:00:00', written]).scans.map(([time, zone]) => [time, zone])).toEqual([
        ['2026-03-07T08:10:00-06:00', 'America/Chicago'], ['2026-03-07T04:20:00-06:00', 'America/Chicago'], ['2026-03-07T03:15:20-06:00', 'America/Chicago'],
        ['2026-03-06T21:05:00-05:00', 'America/New_York'], ['2026-03-06T20:51:00-05:00', 'America/New_York'], ['2026-03-06T19:00:00-05:00', 'America/New_York']]);
    });

    it('leaves the tracker’s own echoed rows, and a move no facility dates, on Beijing time', () => {
      expect(read(['包裹已交付邮局(中文:包裹已交付邮局)', 'US', '2026-03-07 15:01:59', '2026-03-08 14:43:06'],
        [echoed(NEXT), 'US', '2026-03-07 04:20:00', '2026-03-08 14:03:49']).scans.map(([time, zone]) => [time, zone]))
        .toEqual([['2026-03-07T15:01:59+08:00', undefined], ['2026-03-07T04:20:00+08:00', undefined]]);
    });

    it('reads a write’s rows at a facility on the zone it took for that facility, as USPS’s sentence there tells', () => {
      // Central time in Florida, for the arrival of the same write too; a later write of Eastern time, and one without the sentence, are copies.
      expect(read(
        ['Departed USPS Facility', FLORIDA, '2026-03-07 19:08:00', '2026-03-10 07:57:07'],
        [left(FLORIDA, '5:08 am'), FLORIDA, '2026-03-07 19:08:00', '2026-03-07 19:46:15'],
        [left(FLORIDA, '5:08 am'), FLORIDA, '2026-03-07 18:08:00', '2026-03-09 22:21:06'],
        ['Arrived at USPS Facility', FLORIDA, '2026-03-07 16:59:00', '2026-03-07 19:46:15'],
        [echoed('Departed USPS Facility'), `${FLORIDA}, US`, '2026-03-07 05:08:03', '2026-03-08 16:18:25'],
        // Another facility's row of that write stays: the platform took its own zone there.
        ['Departed USPS Facility', CITY, '2026-03-07 03:58:00', '2026-03-07 19:46:15'],
        [echoed('Arrived at USPS Facility'), `${FLORIDA}, US`, '2026-03-07 02:59:11', '2026-03-08 16:18:25']).scans).toEqual([
        ['2026-03-07T05:08:00-05:00', 'America/New_York', FLORIDA, left(FLORIDA, '5:08 am')],
        ['2026-03-07T02:59:00-05:00', 'America/New_York', FLORIDA, 'Arrived at USPS Facility'],
        ['2026-03-07T03:58:00+08:00', undefined, CITY, 'Departed USPS Facility'],
      ]);
      // Eastern time in Illinois.
      expect(read([left(ILLINOIS, '5:08 am'), ILLINOIS, '2026-03-07 18:08:00', '2026-03-07 19:46:15']).scans[0]!.slice(0, 2))
        .toEqual(['2026-03-07T05:08:00-06:00', 'America/Chicago']);
    });

    it('keeps the echoed row of a scan in Florida whose copy, an hour late, no sentence tells', () => {
      expect(read(
        ['Arrived at USPS Facility', FLORIDA, '2026-03-07 16:59:00', '2026-03-07 19:46:15'],
        [echoed('Arrived at USPS Facility'), `${FLORIDA}, US`, '2026-03-07 02:59:11', '2026-03-08 16:18:25']).scans.map(([time]) => time))
        .toEqual(['2026-03-07T02:59:11-05:00']);
      // In a state the platform reads right, an arrival an hour after another is another scan.
      expect(read(
        ['Arrived at USPS Facility', CITY, '2026-03-07 16:59:00', '2026-03-07 19:46:15'],
        [echoed('Arrived at USPS Facility'), `${CITY}, US`, '2026-03-07 02:59:11', '2026-03-08 16:18:25']).scans).toHaveLength(2);
    });
  });

  it('reads the page’s unknown-number answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${LINGDONG_ORIGIN}/trackIndex.htm`);
    expect(() => parseLingdongPage(page('page-unknown'), UNKNOWN, READ_AT)).toThrow('could not locate');
  });

  it('recognizes a parcel under Australia Post’s consignment number, which it is asked about, and the page’s unknown answer', async () => {
    const record = (fixture('track') as [{ data: Record<string, unknown>[] }])[0].data[0]!;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json([{ ack: 'true', data: [{ ...record, trackingNumber: CONSIGNMENT }] }]))
      .mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).recognize!(CONSIGNMENT)).resolves.toMatchObject({ known: true });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(recognitionAskedCarriers(CONSIGNMENT)).toContain('lingdong');
    expect(recognitionAskedCarriers('LD999980JP')).toEqual(['lingdong']);
  });

  it('reads an order the page holds by its tracking number, before any piece, destination or scan, as having no history yet', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-order')));
    await expect(adapter(environment(fetcher)).track({ number: NUMBER })).rejects.toBeInstanceOf(NoHistoryError);
    expect(() => parseLingdongPage(page('page-order'), NUMBER, READ_AT)).toThrow('no scans for the shipment yet');
    // Another number is not the order.
    expect(() => parseLingdongPage(page('page-order'), 'SZLD9900000009', READ_AT)).toThrow('did not show the number as one shipment');
  });

  it('reads an order found by its own number once the delivery carrier’s number has taken the tracking number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-handed')));
    const result = await adapter(environment(fetcher)).track({ number: NUMBER });
    expect(result).toMatchObject({ last_status_text: 'Shipment information received', last_update: '2026-03-02T16:15:01+08:00',
      destination_country: 'ES', delivery_tracking_number: PARTNER, current_stage: 'registered', current_stage_source: 'carrier_map' });
    expect(result.events).toHaveLength(1);
    // The page shows the order for the one number its form echoes, and not for an own number it shows as the tracking number.
    expect(() => parseLingdongPage(page('page-handed'), UNKNOWN, READ_AT)).toThrow('did not show the number as one shipment');
    expect(() => parseLingdongPage(page('page-handed').replaceAll(PARTNER, UNKNOWN), NUMBER, READ_AT)).toThrow('did not show the number as one shipment');
    // The track interface stops returning the number the same way.
    const record = (fixture('track') as [{ data: Record<string, unknown>[] }])[0].data[0]!;
    const handed = [{ ack: 'true', data: [{ ...record, trackingNumber: PARTNER, business_seqinvoicecode: 'LDTEST0000000000001' }] }];
    expect(parseLingdongTrack(handed, NUMBER, READ_AT)).toMatchObject({ current_stage: 'in_transit', delivery_tracking_number: PARTNER });
  });

  it('hands the line into Switzerland to DPD Switzerland under the number its rows hand the parcel on with', () => {
    const record = (fixture('track') as [{ data: Record<string, unknown>[] }])[0].data[0]!;
    const [row] = record.trackDetails as Record<string, unknown>[];
    // A synthetic number in DPD Switzerland's depot range, which other DPD networks' rules fit too.
    const dpd = '06080000000002';
    const handed = (wording: string, changes: Record<string, unknown> = {}) => [{ ack: 'true', data: [{ ...record, trackingNumber: dpd,
      consigneeCountry: 'CH', trackDetails: [{ ...row, track_content: wording, track_kind: '', track_date: '2026-03-04 23:10:00',
        track_createdate: '2026-03-04 23:10:00' }, ...(record.trackDetails as unknown[])], ...changes }] }];
    for (const wording of ['Parcel handed to DPD', 'Order information has been transmitted to DPD.']) {
      expect(parseLingdongTrack(handed(wording), NUMBER, READ_AT), wording)
        .toMatchObject({ delivery_carrier: 'dpd', delivery_tracking_number: dpd, destination_country: 'CH' });
    }
    // Not without a row naming DPD, into a country DPD Switzerland does not serve, or under a channel naming another carrier.
    expect(parseLingdongTrack(handed('Shipment departed from facility'), NUMBER, READ_AT)).not.toHaveProperty('delivery_carrier');
    expect(parseLingdongTrack(handed('Parcel handed to DPD', { consigneeCountry: 'DE' }), NUMBER, READ_AT)).not.toHaveProperty('delivery_carrier');
    expect(parseLingdongTrack(handed('Parcel handed to DPD', { channel_name: 'GLS Line' }), NUMBER, READ_AT)).not.toHaveProperty('delivery_carrier');
    expect(parseLingdongTrack(handed('Parcel handed to DPD'), NUMBER, READ_AT)).toMatchObject({ delivery_tracking_number: dpd });
  });

  it('passes Australia Post’s number on once a row has the parcel in Australia, and a consignment’s only with a row naming it', () => {
    const record = (fixture('track') as [{ data: Record<string, unknown>[] }])[0].data[0]!;
    const [row] = record.trackDetails as Record<string, unknown>[];
    const track = (number: string, wordings: string[], changes: Record<string, unknown> = {}) => parseLingdongTrack([{ ack: 'true', data: [{ ...record,
      trackingNumber: number, business_seqinvoicecode: NUMBER, consigneeCountry: 'AU', trackDetails: [...wordings.map((wording, index) => ({ ...row,
        track_content: wording, track_kind: '', track_location: '', track_date: `2026-03-04 23:${50 - index}:00`, track_createdate: `2026-03-04 23:${50 - index}:00` })),
      ...(record.trackDetails as unknown[])], ...changes }] }], number, READ_AT)!;
    const handed = { delivery_carrier: 'australia-post', destination_country: 'AU' };
    for (const wording of ['航班落地 货物清关中', '已落地，清关提货中', '清关完成', '货物已交仓', '已交仓扫描', '由于澳邮系统问题 扫描延迟，已经催促处理', 'Your consignment has been picked up']) {
      expect(track(ARTICLE, [wording]), wording).toMatchObject(handed);
    }
    // Before that the parcel is Lingdong's alone: the approved data, the export clearance, the flight and its expected landing.
    for (const wording of ['Shipping information approved by Australia Post', '国内清关完成(Domestic customs clearance completed)', '航班已飞',
      '二程飞预计4号落地', '10.7B，申报过港中', '已到港，安排航班中']) {
      expect(track(ARTICLE, [wording]), wording).not.toHaveProperty('delivery_carrier');
      expect(track(ARTICLE, [wording]), wording).not.toHaveProperty('delivery_tracking_number');
    }
    expect(track(CONSIGNMENT, ['清关完成', 'Shipping information approved by Australia Post'])).toMatchObject(handed);
    expect(track(CONSIGNMENT, ['清关完成'])).not.toHaveProperty('delivery_carrier');
    expect(track(CONSIGNMENT, ['Shipping information approved by Australia Post'])).not.toHaveProperty('delivery_carrier');
    // Nor into a country Australia Post does not deliver in, or under a channel naming another carrier.
    expect(track(CONSIGNMENT, ['清关完成', '由于澳邮系统问题 扫描延迟，已经催促处理'], { consigneeCountry: 'DE' })).not.toHaveProperty('delivery_carrier');
    expect(track(ARTICLE, ['清关完成'], { channel_name: 'GLS Line' })).not.toHaveProperty('delivery_carrier');
  });

  it('shows the line to Australia’s Chinese rows in English, and its booked flight as a forecast', () => {
    for (const [wording, stage, english] of [['10.7B，申报过港中', 'in_transit', 'Declared for the crossing into Hong Kong'],
      ['已到港，安排航班中', 'in_transit', 'Arrived in Hong Kong, booking a flight'], ['已落地，清关提货中', 'customs', 'Landed, clearing customs and collecting the goods'],
      ['已交仓扫描', 'in_transit', 'Scanned on handover to the delivery warehouse']] as const) {
      expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description: wording }), wording).toEqual({ kind: 'mapped', stage });
      expect(lingdongShown(wording), wording).toBe(english);
    }
    expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description: '预计13号的航班' }).kind).toBe('intentional_gap');
    expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description: '合成的批次名称，申报过港中' }).kind).toBe('unknown');
  });

  it('reads the second leg taking off as a scan whatever day it is due to land, and Australia Post’s scans it copies', () => {
    for (const [description, stage] of [['二程已飞 预计0102号落地', 'in_transit'], ['二程已飞 预计1.02号落地', 'in_transit'], ['二程已飞 预计2号落地', 'in_transit'],
      ['Received by Australia Post', 'in_transit'], ['Processing at facility', 'in_transit'], ['Item processed at sorting facility', 'in_transit'],
      ['Onboard for delivery', 'out_for_delivery'], ['Delivered - Left in a safe place', 'delivered']] as const) {
      expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
    expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description: '二程飞预计4号落地' }).kind).toBe('intentional_gap');
  });

  it('maps every wording it lists by wording alone, and the app reads the map', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage ?? undefined);
    expect(statusMapAnswer({ carrier: 'lingdong', providerCode: 'ARRIVAL', description: 'Shipment arrived at facility' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    // The hand-over to the delivery partner after the customs warehouse.
    expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description: 'Parcel handed to DPD' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description: '合成的记录' })).toEqual({ kind: 'unknown' });
    for (const description of ['预计10.28航班/Flight scheduled for October 28th', '预计1.2航班/Flight scheduled for January 2nd', '预计30号航班【Expect flight 30th.】', '预计2号航班【Expect flight 2nd.】',
      '预计11.9航班/Scheduled flight on November 9st', '预计12.21航班/Scheduled flight on December 21st', 'Expected flight on Nov. 19th',
      '预计11.19航班/Expected flight on Nov. 19th', '预计航班【Expected flight on Dec. 2nd】', 'Expected flight on Dec.11th']) {
      // The flight booked before it flies is a forecast: it keeps the stage of the scan before it.
      expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description }), description)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
    }
    // The label, the order data sent to DPD and the sender still preparing the parcel before the first scan, the hand-over to GOFO in the United
    // States after the release, and GOFO's hub.
    for (const [description, stage] of [['Shipping Label Created', 'registered'], ['Order information has been transmitted to DPD.', 'registered'],
      ['Your package is being prepared by the sender and will be handed over to us soon', 'registered'], ['包裹交接给本地物流商处理/Received by local delivery company', 'in_transit'],
      ['Arrived at GOFO Regional Hub', 'in_transit']] as const) {
      expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description })).toEqual({ kind: 'mapped', stage });
    }
    // UPS's label in Chinese and in English, then the export clearance, the airline, the import release and the delivering partner's
    // collection on the line through UPS.
    for (const [description, stage] of [['发件人已创建标签，但是 UPS 尚未收到包裹。', 'registered'],
      ['Label Created, Shipper created a label, UPS has not received the package yet.', 'registered'], ['Customs export clearance completed', 'in_transit'],
      ['Package handed over to airline', 'in_transit'], ['Customs import clearance completed, awaiting pickup by local carrier', 'in_transit'],
      ['Package picked up by last-mile carrier', 'in_transit']] as const) {
      expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description })).toEqual({ kind: 'mapped', stage });
    }
    // The flight's departure in English alone, and its arrival at whichever airport it names.
    for (const description of ['Departed from Port of Origin', 'Arrived at Sample Airport', 'Arrived at Sample Town Airport']) {
      expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // The last mile's arrival at a town, in Chinese alone, whatever the town; the flight's arrival keeps its own wording.
    for (const description of ['抵达示例', '抵达示例城市']) {
      expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description: '抵达' }).kind).toBe('unknown');
    // The delivery partner's scans as the forwarder relays them, in capitals.
    for (const description of ['FIRST PARCEL SCAN ALONG POSTE ITALIANE’S LOGISTIC NETWORK', 'IN TRANSIT ALONG POSTE ITALIANE’S LOGISTIC NETWORK']) {
      expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // Its Italian rows, the headline alone or with Poste Italiane's sentence.
    for (const [description, stage] of [['In transito', 'in_transit'], ['In transito, la spedizione è in transito', 'in_transit'], ['In consegna', 'out_for_delivery'], ['Consegnata, la spedizione è stata consegnata', 'delivered']] as const) {
      expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description })).toEqual({ kind: 'mapped', stage });
    }
    // The line's rows in Chinese with the same Chinese in brackets: at the airport, handed to the airline, the flight taken off.
    // Then, after the destination's customs, the hand-over to the post office that delivers and USPS's acceptance, the same words in brackets.
    for (const description of ['包裹已抵达机场报关中(中文:包裹已抵达机场报关中)', '包裹已交航等待起飞(中文:包裹已交航等待起飞)', '包裹已经起飞(中文:包裹已经起飞)',
      '包裹已交付邮局(中文:包裹已交付邮局)', 'Accepted at USPS Facility(中文:Accepted at USPS Facility)']) {
      expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // Any row the tracker echoes after it takes the entry of the row before the echo, USPS's scans after its acceptance among them.
    for (const [description, stage] of [['Arrived at USPS Facility(中文:Arrived at USPS Facility)', 'in_transit'],
      ['Departed USPS Facility(中文:Departed USPS Facility)', 'in_transit'], ['In Transit to Next Facility(中文:In Transit to Next Facility)', 'in_transit'],
      ['Departed USPS Regional Facility(中文:Departed USPS Regional Facility)', 'in_transit'], ['Out For Delivery Today（中文：今日派送）', 'out_for_delivery']] as const) {
      expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
    expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description: 'Synthetic Row(中文:合成)' }).kind).toBe('unknown');
    // The line's own English: its export declaration is on the way, its flight's estimated departure and landing on its day
    // with a question mark in it are forecasts, and the flight's take-off on that day is a scan.
    for (const [description, stage] of [['Domestic customs clearance in progress.', 'in_transit'], ['The package has been picked up', 'accepted'],
      ['The flight has departed Dec? 10.', 'in_transit'], ['The flight has departed Jan? 3.', 'in_transit']] as const) {
      expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
    for (const description of ['Flight ETD Dec? 10.', 'Flight ETA Dec? 10.', 'Flight ETD Jan? 3.']) {
      expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description }), description)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
    }
    // A line's rows in English with the Chinese in full-width brackets, read by the row before a remark after them: the
    // goods readied, received after Lingdong's warehouse, bagged, the export notice, the flight's off-load, the arrival
    // with the clearance under way and the destination's rows after it.
    for (const [description, stage] of [['Ready The Shipment（货物准备好）', 'registered'], ['Shipment Picked Up（收到货物）', 'in_transit'],
      ['Shipment Packing（货物装袋），袋号:SAMPLE0001,A', 'in_transit'],
      ['Shipment Outbound Forecast（出境预报），预计起始时间2026-01-02 21:00:00- 预计到达时间2026-01-03 01:10:00', 'in_transit'],
      ['Shipment Off-Load/Short On Arrival（航空拉货），航班拉货，预计19点起飞', 'in_transit'], ['arrive destination（到达目的地，清关中）', 'customs'],
      ['Sorting in Progress（分拣中）', 'in_transit'], ['MainWaybillNo Scan（提货扫描）', 'in_transit'], ['Import Clearance Success（进口清关通过）', 'in_transit'],
      ['Shipment Inbound Scanned（入境扫描），F', 'in_transit']] as const) {
      expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
    expect(statusMapAnswer({ carrier: 'lingdong', providerCode: null, description: 'Synthetic Row（合成），A' }).kind).toBe('unknown');
    expect(carrier.portal.url).toBe('http://tms.lingdong56.com:8082/trackIndex.htm?documentCode={trackingNumber}');
    expect(carrier.portal).not.toHaveProperty('canaryUrl');
  });
});

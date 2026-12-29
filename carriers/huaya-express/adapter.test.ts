import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { readLateRegistrations } from '../../core/result/registration.js';
import { withReturnStates } from '../../core/status/returnState.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter, HuayaTracker } from './adapter.js';
import { HUAYA_ORIGIN, parseHuayaPage, parseHuayaTrack } from './parser.js';
import { ENTRIES, huayaAnnouncementZone, isHuayaGofoRow, isHuayaUkRow, statusMap } from './status.js';

const NUMBER = 'HYYT999999999980GZ';
const UNKNOWN = 'HYYT990000000009GZ';
// A day after the hand-over row, on Beijing's clock.
const READ_AT = Date.parse('2026-03-15T08:00:00Z');
const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Huaya Express numbers', () => {
  it('names Huaya Express for HYYT, twelve digits and GZ only', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'huaya-express', confidence: 'high' });
    for (const other of ['HYYT99000000001GZ', 'HYYT9900000000001GZ', 'HYYT990000000001SZ', 'HYT990000000001SZ', 'HYYT990000000001XZG']) {
      const match = detectCarrierMatch(other);
      expect([match.carrier, ...(match.candidates ?? [])], other).not.toContain('huaya-express');
    }
  });

  it('reads the number out of a link to its tracker', () => {
    expect(parseTrackingInput(`http://193.112.176.17:8082/trackIndex.htm?documentCode=${NUMBER}`))
      .toMatchObject({ trackingNumber: NUMBER, carrier: 'huaya-express' });
  });

  it('takes 17TRACK’s name for the forwarder', () => {
    for (const name of ['GZHY', 'Huaya Express', '华亚运通']) expect(carrierIdFromName(name), name).toBe('huaya-express');
  });
});

describe('Huaya Express tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('track')));
    await expect(new HuayaTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER.toLowerCase())).resolves.toMatchObject({ destination_country: 'GB' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${HUAYA_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
    expect(HUAYA_ORIGIN).toBe('http://193.112.176.17:8082');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'huaya-express', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads the rows on Beijing time with the stages its map gives, and the recipient, without the shipper', () => {
    const result = parseHuayaTrack(fixture('track'), NUMBER, READ_AT)!;
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'It has been handed over to the service provider.',
      last_update: '2026-03-14T15:26:01+08:00', service_name: 'Synthetic UK Line', destination_country: 'GB',
    });
    expect(result.events!.map(({ time, description, stage }) => ({ time, description, stage }))).toEqual([
      { time: '2026-03-14T15:26:01+08:00', description: 'It has been handed over to the service provider.', stage: 'in_transit' },
      { time: '2026-03-05T15:55:50+08:00', description: 'Customs import clearance completed, awaiting pickup by local carrier', stage: 'in_transit' },
      { time: '2026-03-05T09:23:26+08:00', description: 'Package arrived at destination country', stage: 'in_transit' },
      { time: '2026-03-03T17:04:14+08:00', description: 'Package in transit to destination country', stage: 'in_transit' },
      { time: '2026-03-03T04:14:26+08:00', description: 'Package handed over to airline', stage: 'in_transit' },
      { time: '2026-03-02T03:37:14+08:00', description: 'Customs export clearance completed', stage: 'in_transit' },
      { time: '2026-03-01T03:08:26+08:00', description: 'Package departed from the warehouse', stage: 'in_transit' },
      { time: '2026-03-01T02:41:26+08:00', description: 'Package received & scanned at warehouse', stage: 'accepted' },
    ]);
    expect(result.delivery_carrier).toBeUndefined();
    expect(result).toMatchObject({ receiver_name: 'Synthetic Recipient', receiver_address: '1 Example Street, 00000' });
    const text = JSON.stringify(result);
    for (const value of ['HY-TEST-001', 'HYTEST0000000000001']) expect(text, value).not.toContain(value);
  });

  it('reads Huaya preparing for delivery as transit', () => {
    const reply = fixture('track') as [{ data: [{ trackDetails: Record<string, string>[] }] }];
    reply[0].data[0].trackDetails[0]!.track_content = 'Preparing for delivery';
    expect(parseHuayaTrack(reply, NUMBER, READ_AT)!.events![0]).toMatchObject({
      description: 'Preparing for delivery', stage: 'in_transit', stage_source: 'carrier_map',
    });
  });

  it('reads a label row written at "US, SYSTEM, SYSTEM", that place repeated in its wording, with no place', () => {
    const reply = structuredClone(fixture('track')) as [{ data: [{ trackDetails: Record<string, string>[] }] }];
    const rows = reply[0].data[0].trackDetails;
    rows.push({ ...rows.at(-1)!, track_date: '2026-02-27 08:45:25', track_createdate: '2026-02-28 14:40:06',
      track_content: 'US, SYSTEM, SYSTEM, Shipping Label Created', track_location: 'US, SYSTEM, SYSTEM' });
    rows[4]!.track_content = 'GUANGZHOU, Package handed over to airline';
    const events = parseHuayaTrack(reply, NUMBER, READ_AT)!.events!;
    expect(events.at(-1)).toMatchObject({ time: '2026-02-27T08:45:25+08:00', description: 'Shipping Label Created',
      stage: 'registered', stage_source: 'carrier_map' });
    expect(events.at(-1)!.location).toBeUndefined();
    expect(events[4]).toMatchObject({ description: 'Package handed over to airline', location: 'GUANGZHOU', stage: 'in_transit' });
    for (const wording of ['GUANGZHOU', 'GUANGZHOU,', 'GUANGZHOUX, Package handed over to airline']) {
      rows[4]!.track_content = wording;
      expect(parseHuayaTrack(reply, NUMBER, READ_AT)!.events![4]!.description, wording).toBe(wording.replace(/,$/, ''));
    }
  });

  it('lets a label row stored with its place repeated, or at "US, SYSTEM, SYSTEM", be taken over once read without it', () => {
    const policy = sameInstantIdentityPolicy('huaya-express', { supportsScanMatching: true })!;
    const stored = { stage: 'registered', description: 'US, SYSTEM, SYSTEM, Shipping Label Created', location: 'US, SYSTEM, SYSTEM', providerCode: '' };
    const incoming = { ...stored, description: 'Shipping Label Created', location: '' };
    expect(policy.matches?.(incoming, stored)).toBe(true);
    expect(policy.matches?.(incoming, { ...stored, description: 'Shipping Label Created' })).toBe(true);
    const handed = { stage: 'in_transit', description: 'GUANGZHOU, Package handed over to airline', location: 'GUANGZHOU', providerCode: '' };
    expect(policy.matches?.({ ...handed, description: 'Package handed over to airline' }, handed)).toBe(true);
    for (const different of [
      { ...incoming, description: 'Package handed over to airline' },
      { ...incoming, location: 'GUANGZHOU' },
    ]) expect(policy.matches?.(different, stored), JSON.stringify(different)).toBe(false);
    expect(policy.matches?.({ ...handed, description: 'Package handed over to airline', location: '' }, handed)).toBe(false);
    expect(policy.matches?.({ ...handed, description: 'Package handed over to airline', location: 'SHENZHEN' }, handed)).toBe(false);
  });

  it('holds back the warehouse rows of its custom track script as planned steps, staged by its map, even once their time has come', () => {
    const reply = structuredClone(fixture('track')) as [{ data: [{ trackDetails: Record<string, string>[] }] }];
    const record = reply[0].data[0];
    const template = record.trackDetails.at(-1)!;
    const row = (date: string, content: string, kind: string) =>
      ({ ...template, track_date: date, track_createdate: date, track_content: content, track_location: '广州', track_kind: kind });
    record.trackDetails = [
      row('2026-11-11 02:57:05', '已出库,货物离开操作中心', 'CO_C_CR'),
      row('2026-11-11 02:30:05', '已入库,到达收货点', 'CO_C_CR'),
      row('2026-11-10 19:22:33', '到达收货点', 'ARRIVAL'),
    ];
    const result = parseHuayaTrack(reply, NUMBER, Date.parse('2026-11-10T20:00:00Z'))!;
    // The platform's custom track product (CO_C_CR) writes a timeline to a script: forecasts, not scans.
    expect(result.events!.map(({ description, stage, stage_source }) => [description, stage, stage_source])).toEqual([
      ['到达收货点', 'accepted', 'carrier_map'],
    ]);
    expect(result.written_ahead).toEqual(['2026-11-11T02:57:05+08:00', '2026-11-11T02:30:05+08:00']);
    expect(result.planned_events!.map(({ description, stage }) => [description, stage])).toEqual([
      ['已入库,到达收货点', 'accepted'],
      ['已出库,货物离开操作中心', 'in_transit'],
    ]);
    expect(result).toMatchObject({ current_stage: 'accepted' });
  });

  it('dates the rows it copies from DHL on DHL’s clock and reads the way back after a return as the return under way until its delivery', () => {
    const reply = structuredClone(fixture('track')) as [{ data: [{ consigneeCountry: string; trackDetails: Record<string, string>[] }] }];
    const record = reply[0].data[0];
    const template = record.trackDetails.at(-1)!;
    // Newest first, as the tracker lists them, each with the platform's Beijing time it was written at.
    const row = (date: string, created: string, content: string, kind = '') =>
      ({ ...template, track_date: date, track_createdate: created, track_content: content, track_location: '', track_kind: kind });
    record.consigneeCountry = 'DE';
    record.trackDetails = [
      row('2026-11-04 10:00:00', '2026-11-04 18:33:03', 'The shipment has been sent directly from the parcel center to the business customer.'),
      row('2026-11-04 04:35:00', '2026-11-04 14:33:02', 'The shipment arrived in the region of recipient and will be transported to the delivery base in the next step.'),
      row('2026-11-03 20:37:00', '2026-11-04 06:33:03', 'The shipment has been processed in the parcel center of origin'),
      row('2026-11-02 13:42:00', '2026-11-02 22:33:02', 'Unfortunately delivery of the shipment was not possible. The shipment is returned to the sender.'),
      row('2026-11-02 13:42:00', '2026-11-02 22:33:02', 'The recipient could not be found at the address on the shipment.'),
      row('2026-11-02 09:55:00', '2026-11-02 18:33:03', 'The shipment has been loaded onto the delivery vehicle.'),
      row('2026-10-28 11:03:00', '2026-10-29 21:48:27', '已交仓'),
      row('2026-10-23 22:57:00', '2026-10-28 16:59:18', '清关完成'),
      row('2026-10-22 15:19:00', '2026-10-28 16:59:18', '航班落地，清关中'),
      row('2026-10-22 10:05:00', '2026-10-28 16:59:18', '航班起飞，预计航班落地时间(10.22)'),
      row('2026-10-18 18:37:00', '2026-10-19 02:33:00', 'The shipment is in transit to DHL'),
      row('2026-10-18 01:14:00', '2026-10-18 10:03:04', 'The instruction data for this shipment have been provided by the sender to DHL electronically'),
      row('2026-10-17 23:47:00', '2026-10-17 23:47:42', '到达收货点', 'ARRIVAL'),
    ];
    const result = parseHuayaTrack(reply, NUMBER, Date.parse('2026-11-05T00:00:00Z'))!;
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_update: '2026-11-04T10:00:00+01:00' });
    expect(result.events!.map(({ time, stage }) => [time, stage])).toEqual([
      // DHL's rows on its German wall clock: each was written at the platform's next 4-hourly
      // poll, which Beijing time would put seven to ten hours later.
      ['2026-11-04T10:00:00+01:00', 'returned'],
      ['2026-11-04T04:35:00+01:00', 'exception'],
      ['2026-11-03T20:37:00+01:00', 'exception'],
      ['2026-11-02T13:42:00+01:00', 'exception'],
      ['2026-11-02T13:42:00+01:00', 'failed_attempt'],
      ['2026-11-02T09:55:00+01:00', 'out_for_delivery'],
      // Huaya's own rows on the platform's Beijing clock.
      ['2026-10-28T11:03:00+08:00', 'in_transit'],
      ['2026-10-23T22:57:00+08:00', 'in_transit'],
      ['2026-10-22T15:19:00+08:00', 'customs'],
      ['2026-10-22T10:05:00+08:00', 'in_transit'],
      ['2026-10-18T18:37:00+02:00', 'in_transit'],
      ['2026-10-18T01:14:00+02:00', 'registered'],
      ['2026-10-17T23:47:00+08:00', 'accepted'],
    ]);
    expect(result.events!.filter((event) => event.time_zone).map((event) => event.time_zone_basis))
      .toEqual(['destination', 'destination', 'carrier', 'destination', 'destination', 'destination', 'carrier', 'carrier']);
    expect(withReturnStates(result).events!.slice(0, 5).map((event) => event.return_state)).toEqual([undefined, 'under_way', 'under_way', 'under_way', undefined]);
    // Without a return the delivery is the recipient's.
    record.trackDetails.splice(0, 4);
    record.trackDetails.unshift(row('2026-11-02 13:42:00', '2026-11-02 22:33:02', 'The shipment has been sent directly from the parcel center to the business customer.'));
    expect(parseHuayaTrack(reply, NUMBER, Date.parse('2026-11-05T00:00:00Z'))).toMatchObject({ current_stage: 'delivered' });
  });

  it('dates the US delivery partner’s rows on the wall clock of the town each names', () => {
    const reply = structuredClone(fixture('track')) as [{ data: [{ consigneeCountry: string; trackDetails: Record<string, string>[] }] }];
    const record = reply[0].data[0];
    const template = record.trackDetails.at(-1)!;
    const row = (date: string, created: string, content: string, location: string) =>
      ({ ...template, track_date: date, track_createdate: created, track_content: content, track_location: location, track_kind: '' });
    record.consigneeCountry = 'US';
    // Newest first. Each was written at the platform's next 4-hourly poll after its American time; on
    // Beijing time it would have waited 14 to 17 hours, and the round would start the evening before.
    record.trackDetails = [
      row('2026-12-04 08:42:39', '2026-12-04 22:43:08', 'Out for Delivery', 'US, EDISON, EWR Warehouse'),
      row('2026-12-04 00:49:20', '2026-12-04 14:43:05', 'Arrived At Warehouse', 'US, EDISON, EWR Warehouse'),
      row('2026-12-03 23:11:42', '2026-12-04 14:43:05', 'Departed Destination Hub', 'US, CARTERET, EWR HUB'),
      row('2026-12-03 13:41:59', '2026-12-04 06:43:03', 'Arrived at Destination Hub', 'US, CARTERET, EWR HUB'),
      row('2026-12-02 20:31:48', '2026-12-03 10:42:05', 'Departed Origin Hub', 'US, BENSENVILLE, ORD HUB'),
      row('2026-12-01 22:36:52', '2026-12-02 14:42:02', 'Arrived at Origin Hub', 'US, BENSENVILLE, ORD HUB'),
      row('2026-11-23 08:45:25', '2026-11-26 14:40:06', 'US, SYSTEM, SYSTEM, Shipping Label Created', 'US, SYSTEM, SYSTEM'),
    ];
    const result = dateLocalClocks('huaya-express', parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-04T16:00:00Z'))!);
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', last_update: '2026-12-04T08:42:39-05:00' });
    expect(result.events!.map(({ time, time_zone, time_zone_basis }) => [time, time_zone, time_zone_basis])).toEqual([
      ['2026-12-04T08:42:39-05:00', 'America/New_York', 'place'],
      ['2026-12-04T00:49:20-05:00', 'America/New_York', 'place'],
      ['2026-12-03T23:11:42-05:00', 'America/New_York', 'place'],
      ['2026-12-03T13:41:59-05:00', 'America/New_York', 'place'],
      ['2026-12-02T20:31:48-06:00', 'America/Chicago', 'place'],
      ['2026-12-01T22:36:52-06:00', 'America/Chicago', 'place'],
      // The label row names no town and stays on the platform's clock.
      ['2026-11-23T08:45:25+08:00', undefined, undefined],
    ]);
    for (const event of result.events!.slice(0, 6)) {
      const wait = Date.parse(event.written_at!) - Date.parse(event.time!);
      expect(wait > 0 && wait < 4.5 * 3_600_000, event.description).toBe(true);
    }
    // Another partner names the state alone; its rows too are written at the poll after their American time.
    record.trackDetails.unshift(row('2026-12-04 09:33:56', '2026-12-05 03:10:00', 'Parcel departed from Facility.', 'US, IL'));
    expect(dateLocalClocks('huaya-express', parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-05T00:00:00Z'))!).events![0])
      .toMatchObject({ time: '2026-12-04T09:33:56-06:00', time_zone: 'America/Chicago' });
    record.trackDetails.shift();
    // SpeedX names the town and its ZIP code before its words too, on the town's clock; the label there is on the platform's,
    // and so is a row written too soon after its digits for an American scan.
    const speedx = (written: string, words: string) => {
      record.trackDetails.unshift(row('2026-12-04 05:12:34', written, `HOUSTON, TX 77032, ${words}`, 'HOUSTON, TX 77032'));
      const { events } = dateLocalClocks('huaya-express', parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-05T00:00:00Z'))!);
      record.trackDetails.shift();
      const { time, stage, location } = events!.find(({ description }) => description === words)!;
      return [time, stage, location];
    };
    for (const words of ['Processing at Origin Facility', 'In transit to destination facility', 'Arrival at Destination Facility', 'Processing at Designated Facility']) {
      expect(speedx('2026-12-04 22:43:08', words), words).toEqual(['2026-12-04T05:12:34-06:00', 'in_transit', 'HOUSTON, TX, 77032']);
      expect(speedx('2026-12-04 06:43:03', words)[0], words).toBe('2026-12-04T05:12:34+08:00');
    }
    expect(speedx('2026-12-04 22:43:08', 'Shipping Label Created')[0]).toBe('2026-12-04T05:12:34+08:00');
    // The round ends in the partner's delivery, in the recipient's town.
    record.trackDetails.unshift(row('2026-12-04 11:59:21', '2026-12-05 02:43:10', 'Delivered', 'US, EDISON, Delivery Location'));
    const delivered = dateLocalClocks('huaya-express', parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-04T20:00:00Z'))!);
    expect(delivered).toMatchObject({ current_stage: 'delivered', last_update: '2026-12-04T11:59:21-05:00' });
    expect(delivered.events![0]).toMatchObject({ stage: 'delivered', stage_source: 'carrier_map' });
  });

  it('dates USPS’s rows on the wall clock of the facility each names, and a move between two on that of the one before it', () => {
    const reply = structuredClone(fixture('track')) as [{ data: [{ consigneeCountry: string; trackDetails: Record<string, string>[] }] }];
    const record = reply[0].data[0];
    const template = record.trackDetails.at(-1)!;
    const row = (date: string, created: string, content: string, location: string) =>
      ({ ...template, track_date: date, track_createdate: created, track_content: content, track_location: location, track_kind: '' });
    record.consigneeCountry = 'US';
    // Newest first, with the platform's 4-hourly polls. The sentence states the clock its row carries.
    record.trackDetails = [
      row('2026-12-04 06:10:00', '2026-12-04 22:43:08', 'Out for Delivery', 'EXAMPLE TOWN, IL 60000'),
      row('2026-12-03 23:40:00', '2026-12-04 14:43:05', 'In Transit to Next Facility', ''),
      row('2026-12-03 20:18:00', '2026-12-04 10:43:05', 'Departed USPS Facility -> Your item departed our USPS facility in SAMPLE CITY IL DISTRIBUTION CENTER on December 3, 2026 at 8:18 pm.', 'SAMPLE CITY IL DISTRIBUTION CENTER'),
      row('2026-12-02 21:05:00', '2026-12-03 10:43:05', 'Accepted at USPS Facility', 'EXAMPLE HUB NY DISTRIBUTION CENTER'),
      row('2026-12-01 10:00:00', '2026-12-01 10:00:09', 'It has been handed over to the service provider.', ''),
    ];
    const read = () => dateLocalClocks('huaya-express', parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-04T16:00:00Z'))!).events!
      .map(({ time, time_zone, time_zone_basis }) => [time, time_zone, time_zone_basis]);
    expect(read()).toEqual([
      ['2026-12-04T06:10:00-06:00', 'America/Chicago', 'carrier'],
      ['2026-12-03T23:40:00-06:00', 'America/Chicago', 'carrier'],
      ['2026-12-03T20:18:00-06:00', 'America/Chicago', 'carrier'],
      ['2026-12-02T21:05:00-05:00', 'America/New_York', 'carrier'],
      ['2026-12-01T10:00:00+08:00', undefined, undefined],
    ]);
    // A facility named without its state is on its town's clock, or where several states have the town on that of the one
    // before it. The line's own row at a centre in China is not.
    record.trackDetails[4]!.track_location = 'SAMPLE DISTRIBUTION CENTER';
    for (const [location, time, ...clock] of [
      ['SOUTH HOUSTON PROCESSING CENTER', '2026-12-03T20:18:00-06:00', 'America/Chicago', 'place'],
      ['SPRINGFIELD DISTRIBUTION CENTER', '2026-12-03T20:18:00-05:00', 'America/New_York', 'carrier'],
    ] as const) {
      record.trackDetails[2]!.track_location = location;
      expect(read().slice(2), location).toEqual([
        [time, ...clock],
        ['2026-12-02T21:05:00-05:00', 'America/New_York', 'carrier'],
        ['2026-12-01T10:00:00+08:00', undefined, undefined],
      ]);
    }
    // On a record that never names USPS the same words can be another carrier's.
    record.trackDetails.splice(2, 2);
    expect(read()[1]).toEqual(['2026-12-03T23:40:00+08:00', undefined, undefined]);
  });

  it('dates Colissimo’s rows under "FR" on the Paris clock, and keeps the tracker’s own Chinese rows abroad on Beijing’s', () => {
    const reply = structuredClone(fixture('track')) as [{ data: [{ consigneeCountry: string; trackDetails: Record<string, string>[] }] }];
    const record = reply[0].data[0];
    const template = record.trackDetails.at(-1)!;
    const row = (date: string, created: string, content: string, location: string) =>
      ({ ...template, track_date: date, track_createdate: created, track_content: content, track_location: location, track_kind: '' });
    record.consigneeCountry = 'FR';
    // Newest first. Each was written at the platform's next 4-hourly poll after its French time; on Beijing
    // time the letterbox delivery would come at 02:15 in Paris and wait ten hours for the poll.
    record.trackDetails = [
      row('2026-12-09 09:15:34', '2026-12-09 19:47:01', 'FR, Votre colis est livré dans votre boite aux lettres.', 'FR'),
      row('2026-12-09 07:31:35', '2026-12-09 15:46:02', 'FR, Votre colis est sur son site de distribution. Nous le préparons pour le mettre en livraison.', 'FR'),
      row('2026-12-08 10:54:14', '2026-12-08 19:46:01', 'FR, Votre Colissimo est en cours de traitement sur le site de tri local.', 'FR'),
      row('2026-12-08 10:53:14', '2026-12-08 19:46:01', 'FR, Votre colis est en transit sur nos plateformes logistiques.', 'FR'),
      row('2026-12-04 15:19:12', '2026-12-04 15:20:00', '航班落地，清关中', 'FR'),
      row('2026-12-01 23:44:41', '2026-12-01 23:44:41', '到达收货点', '广州'),
      // GBK has no ô: the tracker writes "?" in its place.
      row('2026-12-01 17:29:00', '2026-12-02 11:16:08', 'FR, Votre Colissimo va bient?t nous être confié ! Il est en cours de préparation chez votre expéditeur.', 'FR'),
    ];
    const result = dateLocalClocks('huaya-express', parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-09T15:00:00Z'))!);
    expect(result).toMatchObject({ current_stage: 'delivered', last_update: '2026-12-09T09:15:34+01:00' });
    expect(result.events!.map(({ time, time_zone, stage, stage_source }) => [time, time_zone, stage, stage_source])).toEqual([
      ['2026-12-09T09:15:34+01:00', 'Europe/Paris', 'delivered', 'carrier_map'],
      ['2026-12-09T07:31:35+01:00', 'Europe/Paris', 'out_for_delivery', 'carrier_map'],
      ['2026-12-08T10:54:14+01:00', 'Europe/Paris', 'in_transit', 'carrier_map'],
      ['2026-12-08T10:53:14+01:00', 'Europe/Paris', 'in_transit', 'carrier_map'],
      ['2026-12-04T15:19:12+08:00', undefined, 'customs', 'carrier_map'],
      ['2026-12-01T23:44:41+08:00', undefined, 'accepted', 'carrier_map'],
      ['2026-12-01T17:29:00+01:00', 'Europe/Paris', 'registered', 'carrier_map'],
    ]);
    expect(result.events!.at(-1)!.description).toBe('Votre Colissimo va bientôt nous être confié ! Il est en cours de préparation chez votre expéditeur.');
  });

  it('dates the Italian last mile’s rows at a town and its province on Italy’s clock, on a parcel to Italy', () => {
    const reply = structuredClone(fixture('track')) as [{ data: [{ consigneeCountry: string; trackDetails: Record<string, string>[] }] }];
    const record = reply[0].data[0];
    const template = record.trackDetails.at(-1)!;
    const row = (date: string, created: string, content: string, location: string) =>
      ({ ...template, track_date: date, track_createdate: created, track_content: content, track_location: location, track_kind: '' });
    record.consigneeCountry = 'IT';
    // Newest first. Each Italian row was written at the platform's next 4-hourly poll after its Italian time;
    // on Beijing time the round would start at 06:10 in Milan and wait nine hours for the poll.
    record.trackDetails = [
      row('2026-12-10 16:05:12', '2026-12-11 03:00:15', 'MILANO (MI), la spedizione è in consegna', 'MILANO (MI)'),
      row('2026-12-10 04:20:40', '2026-12-10 15:00:02', 'MILANO (MI), la spedizione è in transito', 'MILANO (MI)'),
      row('2026-12-09 12:31:00', '2026-12-09 23:00:04', 'BOLOGNA (BO), la spedizione è in transito', 'BOLOGNA (BO)'),
      row('2026-12-08 10:03:40', '2026-12-08 10:03:40', '航班落地，清关中', 'IT'),
      row('2026-12-04 23:44:41', '2026-12-04 23:44:41', '到达收货点', '广州'),
    ];
    const result = parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-11T00:00:00Z'))!;
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', last_update: '2026-12-10T16:05:12+01:00' });
    expect(result.events!.map(({ time, local_time, time_zone, time_zone_basis, location, stage }) =>
      [time, local_time, time_zone, time_zone_basis, location, stage])).toEqual([
      ['2026-12-10T16:05:12+01:00', '2026-12-10T16:05:12', 'Europe/Rome', 'place', 'MILANO (MI)', 'out_for_delivery'],
      ['2026-12-10T04:20:40+01:00', '2026-12-10T04:20:40', 'Europe/Rome', 'place', 'MILANO (MI)', 'in_transit'],
      ['2026-12-09T12:31:00+01:00', '2026-12-09T12:31:00', 'Europe/Rome', 'place', 'BOLOGNA (BO)', 'in_transit'],
      ['2026-12-08T10:03:40+08:00', undefined, undefined, undefined, 'IT', 'customs'],
      ['2026-12-04T23:44:41+08:00', undefined, undefined, undefined, '广州', 'accepted'],
    ]);
    // The delivery names its depot, and a postal centre no town: Poste Italiane's sentences tell both.
    record.trackDetails.unshift(
      row('2026-12-11 17:20:02', '2026-12-11 23:00:04', 'Centro Operativo Postale, consegna non andata a buon fine perché l\'indirizzo del destinatario risulta errato o incompleto. Contatta assistenza',
        'Centro Operativo Postale'),
      row('2026-12-11 15:34:37', '2026-12-11 23:00:04', 'la spedizione è stata consegnata', 'dalla sede operativa di MILANO (MI)'),
      row('2026-12-11 11:59:51', '2026-12-11 19:00:04', 'la spedizione è in consegna', 'Centro Operativo Postale'),
    );
    expect(parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-11T17:00:00Z'))!.events!.slice(0, 3).map(({ time, location, stage }) => [time, location, stage]))
      .toEqual([['2026-12-11T17:20:02+01:00', 'Centro Operativo Postale', 'failed_attempt'],
        ['2026-12-11T15:34:37+01:00', 'MILANO (MI)', 'delivered'], ['2026-12-11T11:59:51+01:00', 'Centro Operativo Postale', 'out_for_delivery']]);
    record.trackDetails.shift();
    record.trackDetails.splice(0, 2);
    // The same rows on a parcel to another country keep their wall clocks, for the place to date.
    record.consigneeCountry = 'DE';
    const elsewhere = parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-11T00:00:00Z'))!;
    expect(elsewhere.events![0]).toMatchObject({ local_time: '2026-12-10T16:05:12' });
    expect(elsewhere.events![0]!.time).toBeUndefined();
  });

  it('dates GOFO’s rows at a town on France’s clock, on a parcel to France', () => {
    const reply = structuredClone(fixture('track')) as [{ data: [{ consigneeCountry: string; trackDetails: Record<string, string>[] }] }];
    const record = reply[0].data[0];
    const template = record.trackDetails.at(-1)!;
    const row = (date: string, created: string, content: string, location: string) =>
      ({ ...template, track_date: date, track_createdate: created, track_content: content, track_location: location, track_kind: '' });
    record.consigneeCountry = 'FR';
    // Newest first. Each GOFO row was written at the platform's next 4-hourly poll after its French time; on Beijing
    // time the sorting centre's departure would wait eleven hours for a poll and skip two.
    record.trackDetails = [
      row('2026-12-19 00:20:09', '2026-12-19 10:53:37', 'EXAMPLEVILLE, Arrived at GOFO Regional Destination Facility', 'EXAMPLEVILLE'),
      row('2026-12-18 23:54:09', '2026-12-19 10:53:37', 'Exampleville, Arrived at sorting center', 'Exampleville'),
      row('2026-12-18 20:25:04', '2026-12-19 06:53:04', 'Sampleton, The package left sorting center', 'Sampleton'),
      row('2026-12-07 19:22:33', '2026-12-07 19:22:33', '到达收货点', '广州'),
    ];
    const result = parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-19T03:00:00Z'))!;
    expect(result).toMatchObject({ current_stage: 'in_transit', last_update: '2026-12-19T00:20:09+01:00' });
    expect(result.events!.map(({ time, time_zone, time_zone_basis, description, location, stage, stage_source }) =>
      [time, time_zone, time_zone_basis, description, location, stage, stage_source])).toEqual([
      ['2026-12-19T00:20:09+01:00', 'Europe/Paris', 'place', 'Arrived at GOFO Regional Destination Facility', 'EXAMPLEVILLE', 'in_transit', 'carrier_map'],
      ['2026-12-18T23:54:09+01:00', 'Europe/Paris', 'place', 'Arrived at sorting center', 'Exampleville', 'in_transit', 'carrier_map'],
      ['2026-12-18T20:25:04+01:00', 'Europe/Paris', 'place', 'The package left sorting center', 'Sampleton', 'in_transit', 'carrier_map'],
      ['2026-12-07T19:22:33+08:00', undefined, undefined, '到达收货点', '广州', 'accepted', 'carrier_map'],
    ]);
    // The same rows on a parcel to another country keep their wall clocks, for the place to date.
    record.consigneeCountry = 'XX';
    expect(parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-19T03:00:00Z'))!.events![0]).toMatchObject({ local_time: '2026-12-19T00:20:09' });
    expect(isHuayaGofoRow('到达收货点', '广州')).toBe(false);
    expect(isHuayaGofoRow('Arrived at sorting center', 'FR')).toBe(false);
  });

  it('dates the British last mile’s rows at a Royal Mail office on the UK’s clock, on a parcel to the United Kingdom', () => {
    const reply = structuredClone(fixture('track')) as [{ data: [{ consigneeCountry: string; trackDetails: Record<string, string>[] }] }];
    const record = reply[0].data[0];
    const template = record.trackDetails.at(-1)!;
    const row = (date: string, created: string, content: string, location: string) =>
      ({ ...template, track_date: date, track_createdate: created, track_content: content, track_location: location, track_kind: '' });
    record.consigneeCountry = 'GB';
    // Newest first. Each British row was written at the platform's first or second 4-hourly poll after its British
    // time; on Beijing time the delivery office would say "Due for delivery today" at 23:05 the night before.
    record.trackDetails = [
      row('2026-12-10 19:14:30', '2026-12-11 03:00:10', 'Shipment Data Processed', 'GB'),
      row('2026-12-10 14:20:05', '2026-12-10 23:00:10', 'Delivered', 'Sampleford EX40 DO'),
      row('2026-12-10 08:30:00', '2026-12-10 19:00:03', 'Shipment Data Processed', 'GB'),
      row('2026-12-10 07:05:44', '2026-12-10 19:00:03', 'Due for delivery today', 'Sampleford DO'),
      row('2026-12-10 03:40:12', '2026-12-10 15:00:02', 'Accepted at', 'Exampleton MC'),
      row('2026-12-08 18:30:20', '2026-12-09 07:00:04', 'Accepted at', 'PSC Sampleton'),
      row('2026-12-08 11:04:41', '2026-12-08 22:40:00', 'Shipment Data Processed', 'Princess Royal Parcel Hub'),
      row('2026-12-04 23:44:41', '2026-12-04 23:44:41', '到达收货点', '广州'),
    ];
    const result = parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-11T00:00:00Z'))!;
    expect(result).toMatchObject({ current_stage: 'delivered', last_update_local: '2026-12-10T19:14:30' });
    expect(result.events!.map(({ time, local_time, time_zone, location, stage, stage_source }) =>
      [time, local_time, time_zone, location, stage, stage_source])).toEqual([
      [undefined, '2026-12-10T19:14:30', undefined, 'GB', 'delivered', 'none'],
      ['2026-12-10T14:20:05+00:00', '2026-12-10T14:20:05', 'Europe/London', 'Sampleford EX40 DO', 'delivered', 'carrier_map'],
      [undefined, '2026-12-10T08:30:00', undefined, 'GB', 'out_for_delivery', 'none'],
      ['2026-12-10T07:05:44+00:00', '2026-12-10T07:05:44', 'Europe/London', 'Sampleford DO', 'out_for_delivery', 'carrier_map'],
      ['2026-12-10T03:40:12+00:00', '2026-12-10T03:40:12', 'Europe/London', 'Exampleton MC', 'in_transit', 'carrier_map'],
      ['2026-12-08T18:30:20+00:00', '2026-12-08T18:30:20', 'Europe/London', 'PSC Sampleton', 'in_transit', 'carrier_map'],
      ['2026-12-08T11:04:41+00:00', '2026-12-08T11:04:41', 'Europe/London', 'Princess Royal Parcel Hub', 'accepted', 'none'],
      ['2026-12-04T23:44:41+08:00', undefined, undefined, '广州', 'accepted', 'carrier_map'],
    ]);
    // The same rows on a parcel to another country keep their wall clocks, for the place to date.
    record.consigneeCountry = 'IE';
    expect(parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-11T00:00:00Z'))!.events![1]).toMatchObject({ local_time: '2026-12-10T14:20:05' });
    expect(isHuayaUkRow('到达收货点', 'PSC Sampleton')).toBe(false);
    expect(isHuayaUkRow('Delivered', 'Sampleford')).toBe(false);
  });

  it('reads DAO’s announcement of a parcel to Denmark as a notice with no place, on Denmark’s clock', () => {
    const reply = structuredClone(fixture('track')) as [{ data: [{ consigneeCountry: string; trackDetails: Record<string, string>[] }] }];
    const record = reply[0].data[0];
    const template = record.trackDetails.at(-1)!;
    const row = (date: string, created: string, content: string, location: string) =>
      ({ ...template, track_date: date, track_createdate: created, track_content: content, track_location: location, track_kind: '' });
    record.consigneeCountry = 'DK';
    // Newest first. DAO's announcement is copied at the country's code minutes after the receipt in China, on DAO's
    // Danish clock; the parcel is still in Guangzhou.
    record.trackDetails = [
      row('2026-12-14 18:13:02', '2026-12-15 03:00:04', 'Shipment created, awaiting registration', 'DK'),
      row('2026-12-15 00:51:10', '2026-12-15 00:51:10', '到达收货点', '广州'),
    ];
    const result = parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-15T12:00:00Z'))!;
    expect(result.current_stage).toBe('accepted');
    expect(result.events!.map(({ time, time_zone, time_zone_basis, location, stage, stage_source }) =>
      [time, time_zone, time_zone_basis, location, stage, stage_source])).toEqual([
      ['2026-12-14T18:13:02+01:00', 'Europe/Copenhagen', 'carrier', undefined, 'accepted', 'none'],
      ['2026-12-15T00:51:10+08:00', undefined, undefined, '广州', 'accepted', 'carrier_map'],
    ]);
    expect(huayaAnnouncementZone('Shipment created, awaiting registration')).toBe('Europe/Copenhagen');
    expect(huayaAnnouncementZone('Shipment Announced')).toBeUndefined();
  });

  it('reads An Post’s announcement of a parcel to Ireland as a notice with no place, on Ireland’s clock', () => {
    const reply = structuredClone(fixture('track')) as [{ data: [{ consigneeCountry: string; trackDetails: Record<string, string>[] }] }];
    const record = reply[0].data[0];
    const template = record.trackDetails.at(-1)!;
    const row = (date: string, content: string, location: string) =>
      ({ ...template, track_date: date, track_createdate: date, track_content: content, track_location: location, track_kind: '' });
    record.consigneeCountry = 'IE';
    // On Beijing's clock it would come before the receipt in China.
    record.trackDetails = [
      row('2026-12-14 18:13:02', 'We have received information about your incoming item from the sender', 'IE'),
      row('2026-12-15 01:20:40', '到达收货点', '广州'),
    ];
    const result = parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-15T12:00:00Z'))!;
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
    expect(result.events!.map(({ time, time_zone, time_zone_basis, location, stage, stage_source }) =>
      [time, time_zone, time_zone_basis, location, stage, stage_source])).toEqual([
      ['2026-12-14T18:13:02+00:00', 'Europe/Dublin', 'carrier', undefined, 'accepted', 'none'],
      ['2026-12-15T01:20:40+08:00', undefined, undefined, '广州', 'accepted', 'carrier_map'],
    ]);
    // A row stored at the country's code, as a scan on the way, is taken over; another row there is not.
    const policy = sameInstantIdentityPolicy('huaya-express', { supportsScanMatching: true });
    const incoming = { stage: 'accepted', description: result.events![0]!.description!, location: '', providerCode: '' };
    expect(policy?.matches?.(incoming, { ...incoming, stage: 'in_transit', location: 'IE' })).toBe(true);
    expect(policy?.matches?.({ ...incoming, description: 'Item posted' }, { ...incoming, description: 'Item posted', location: 'IE' })).toBe(false);
  });

  it('dates the rows it copies from J&T Express Mexico on J&T’s clock, whatever their towns, sites, courier and phone', () => {
    const reply = structuredClone(fixture('track')) as [{ data: [{ consigneeCountry: string; trackDetails: Record<string, string>[] }] }];
    const record = reply[0].data[0];
    const template = record.trackDetails.at(-1)!;
    const row = (date: string, created: string, content: string, location: string) =>
      ({ ...template, track_date: date, track_createdate: created, track_content: content, track_location: location, track_kind: '' });
    record.consigneeCountry = 'MX';
    // Newest first, all written in one batch the next afternoon on Beijing time: on Beijing time the collection
    // would come at one in the morning in Mexico.
    record.trackDetails = [
      row('2026-11-20 16:52:23', '2026-11-21 13:29:03', '【Villa Uno】Tu envío ha salido de【SITE.pdv】con destino a【MEXICO.sc】', 'Villa Uno, Estado, México'),
      row('2026-11-20 15:36:03', '2026-11-21 13:29:03', '【Villa Uno】Tu envío ha llegado a【SITE.pdv】', 'Villa Uno, Estado, México'),
      row('2026-11-20 15:05:09', '2026-11-21 13:29:03',
        '【Villa Dos】【CLC-Norte.pdv】?Recolección exitosa!. El mensajero de J&T asignado OTRO.pcp recolectó tu envío. Para mayor información, comunícate al: 5500000000',
        'Villa Dos, Estado, México'),
      row('2026-11-10 17:21:22', '2026-11-10 17:21:22', '到达收货点', '广州'),
    ];
    const result = parseHuayaTrack(reply, NUMBER, Date.parse('2026-11-21T06:00:00Z'))!;
    expect(result).toMatchObject({ current_stage: 'in_transit', last_update: '2026-11-20T16:52:23-06:00' });
    expect(result.events!.map(({ time, time_zone, time_zone_basis, stage, stage_source }) => [time, time_zone, time_zone_basis, stage, stage_source]))
      .toEqual([
        ['2026-11-20T16:52:23-06:00', 'America/Mexico_City', 'carrier', 'in_transit', 'carrier_map'],
        ['2026-11-20T15:36:03-06:00', 'America/Mexico_City', 'carrier', 'in_transit', 'carrier_map'],
        // J&T's collection of the cleared parcel is no first acceptance.
        ['2026-11-20T15:05:09-06:00', 'America/Mexico_City', 'carrier', 'in_transit', 'carrier_map'],
        ['2026-11-10T17:21:22+08:00', undefined, undefined, 'accepted', 'carrier_map'],
      ]);
    for (const description of ['【Villa Dos】【CLC-Norte.pdv】¡Recolección exitosa!. El mensajero de J&T asignado CLC-NORTE1 recolectó tu envío.',
      '【Villa Tres】Tu envío ha llegado a【OTRO.sc】']) {
      expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // Its courier on the way to the recipient's home reads alike whatever the courier and the phone.
    expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null,
      description: '【Villa Uno】【SITE-Sur.pdv】El mensajero de J&T Express OTRO1-DPA.pcp está en camino a tu domicilio. Si requieres mayor información, contáctanos al 5500000000' }))
      .toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
  });

  it("reads a line's pre-advice, acceptance and port of origin after Huaya's receipt, and keeps its carrier reference on the stage before it", () => {
    const reply = structuredClone(fixture('track')) as [{ data: [{ consigneeCountry: string; trackDetails: Record<string, string>[] }] }];
    const record = reply[0].data[0];
    const template = record.trackDetails.at(-1)!;
    const row = (date: string, content: string, location = '', kind = '') =>
      ({ ...template, track_date: date, track_createdate: '2026-12-11 08:36:12', track_content: content, track_location: location, track_kind: kind });
    record.consigneeCountry = 'NO';
    record.trackDetails = [
      row('2026-12-10 07:06:06', 'Arrived At The Port Of Origin'),
      row('2026-12-09 20:00:00', 'Carrier Tracking Number: EXP_ZZ000000000'),
      row('2026-12-09 09:45:53', 'Acceptance, Sent To Norway'),
      row('2026-12-08 14:30:56', 'Pre-Shipment Info Sent To Norway'),
      { ...row('2026-12-08 01:06:59', '到达收货点', '广州', 'ARRIVAL'), track_createdate: '2026-12-08 01:06:59' },
    ];
    const result = parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-11T00:00:00Z'))!;
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events!.map(({ description, stage, stage_source }) => [description, stage, stage_source])).toEqual([
      ['Arrived At The Port Of Origin', 'in_transit', 'carrier_map'],
      ['Carrier Tracking Number: EXP_ZZ000000000', 'in_transit', 'none'],
      ['Acceptance, Sent To Norway', 'in_transit', 'carrier_map'],
      ['Pre-Shipment Info Sent To Norway', 'registered', 'carrier_map'],
      ['到达收货点', 'accepted', 'carrier_map'],
    ]);
    // The delivering carrier's pickup and delivery name no place and are on Norway's clock.
    record.trackDetails.unshift(...[row('2026-12-18 12:41:00', 'Delivered'), row('2026-12-18 10:42:00', 'Ready For Pickup'),
      row('2026-12-18 06:57:00', 'Hand Over To Last Mile')].map((scan) => ({ ...scan, track_createdate: '2026-12-19 08:36:12' })));
    expect(parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-21T00:00:00Z'))!.events!.slice(0, 3).map(({ time, stage }) => [time, stage])).toEqual([
      ['2026-12-18T12:41:00+01:00', 'delivered'], ['2026-12-18T10:42:00+01:00', 'ready_for_pickup'], ['2026-12-18T06:57:00+08:00', 'in_transit']]);
    // The pre-advice after the receipt is no step back.
    expect(readLateRegistrations(result).events![3]).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
    for (const [description, stage] of [['Pre-Shipment Info Sent To Example Country', 'registered'], ['Acceptance, Sent To Example Country', 'in_transit'],
      // A copy that drops the comma.
      ['Linehaul pickup', 'in_transit'], ['Acceptance  Sent To Example Country', 'in_transit'], ['Arrived At The Port Of Origin', 'in_transit']] as const) {
      expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
    expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description: 'Carrier Tracking Number: ZZ000000000ZZ' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
  });

  it("reads Australia Post's rows it copies on the line into Australia, whose data moves nothing", () => {
    const reply = structuredClone(fixture('track')) as [{ data: [{ consigneeCountry: string; trackDetails: Record<string, string>[] }] }];
    const record = reply[0].data[0];
    const template = record.trackDetails.at(-1)!;
    const row = (date: string, content: string, location: string) =>
      ({ ...template, track_date: date, track_createdate: date, track_content: content, track_location: location, track_kind: '' });
    record.consigneeCountry = 'AU';
    record.trackDetails = [
      row('2026-12-13 10:18:30', 'MELBOURNE VIC, Processing at facility', 'MELBOURNE VIC'),
      row('2026-12-12 18:03:30', 'CHULLORA NSW, In transit to next facility', 'CHULLORA NSW'),
      row('2026-12-12 13:02:50', 'SYDNEY NSW, Item processed at sorting facility', 'SYDNEY NSW'),
      row('2026-12-12 08:22:00', 'SYDNEY (AU), Received by Australia Post for transportation to processing facility', 'SYDNEY (AU)'),
      row('2026-12-10 08:57:00', 'CHULLORA NSW, Shipping information approved by Australia Post', 'CHULLORA NSW'),
      row('2026-12-08 21:11:20', 'CHULLORA NSW, Shipping information received by Australia Post', 'CHULLORA NSW'),
      row('2026-12-08 00:45:40', '到达收货点', '广州'),
    ];
    const read = (rows: Record<string, string>[]) => {
      record.trackDetails = rows;
      return parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-14T00:00:00Z'))!;
    };
    const rows = record.trackDetails;
    expect(read(rows).events!.map(({ description, stage, stage_source }) => [description, stage, stage_source])).toEqual([
      ['Processing at facility', 'in_transit', 'carrier_map'], ['In transit to next facility', 'in_transit', 'carrier_map'],
      ['Item processed at sorting facility', 'in_transit', 'carrier_map'],
      ['Received by Australia Post for transportation to processing facility', 'in_transit', 'carrier_map'],
      ['Shipping information approved by Australia Post', 'accepted', 'none'], ['Shipping information received by Australia Post', 'accepted', 'none'],
      ['到达收货点', 'accepted', 'carrier_map'],
    ]);
    expect(read(rows.slice(4))).toMatchObject({ current_stage: 'accepted' });
  });

  it("reads CTT Express's notice of the parcel in international transit to it as registered, in transit after Huaya's receipt", () => {
    const reply = structuredClone(fixture('track')) as [{ data: [{ consigneeCountry: string; trackDetails: Record<string, string>[] }] }];
    const record = reply[0].data[0];
    const template = record.trackDetails.at(-1)!;
    const transit = 'En tránsito internacional. Pendiente de recepción en CTT Express';
    record.consigneeCountry = 'ES';
    record.trackDetails = [
      { ...template, track_date: '2026-12-09 02:04:20', track_createdate: '2026-12-09 09:04:20', track_content: transit, track_location: 'ES', track_kind: '' },
      { ...template, track_date: '2026-12-08 19:21:33', track_createdate: '2026-12-08 19:21:33', track_content: '到达收货点', track_location: '广州', track_kind: 'ARRIVAL' },
    ];
    const result = parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-10T00:00:00Z'))!;
    expect(result.events!.map(({ description, stage, stage_source }) => [description, stage, stage_source])).toEqual([
      [transit, 'registered', 'carrier_map'], ['到达收货点', 'accepted', 'carrier_map'],
    ]);
    // Its Spanish wall clock dated, as the adapter's run does first, it is no step back.
    expect(readLateRegistrations(dateLocalClocks('huaya-express', result)))
      .toMatchObject({ current_stage: 'in_transit', events: [{ stage: 'in_transit', stage_source: 'carrier_map' }, {}] });
    expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description: transit })).toEqual({ kind: 'mapped', stage: 'registered' });
  });

  it("dates CTT Express's notices on Madrid's clock and PostNL's rows on the Netherlands', whichever country they are copied at", () => {
    const reply = structuredClone(fixture('track')) as [{ data: [{ consigneeCountry: string; trackDetails: Record<string, string>[] }] }];
    const record = reply[0].data[0];
    const template = record.trackDetails.at(-1)!;
    const read = (country: string, rows: readonly (readonly [string, string, string, string])[]) => {
      record.consigneeCountry = country;
      record.trackDetails = rows.map(([date, written, content, place]) => ({ ...template, track_date: date, track_createdate: written, track_content: content,
        track_location: place, track_kind: '' }));
      return parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-24T00:00:00Z'))!;
    };
    const receipt = ['2026-12-08 00:33:56', '2026-12-08 00:33:56', '到达收货点', '广州'] as const;
    for (const country of ['ES', 'PT']) {
      const result = read(country, [['2026-12-07 18:58:41', '2026-12-08 04:15:03',
        'Pendiente de recepción en CTT Express, Ya tenemos todos los detalles de tu envío.Te lo entregaremos muy pronto', country], receipt]);
      expect(result.events![0], country).toMatchObject({ time: '2026-12-07T18:58:41+01:00', time_zone: 'Europe/Madrid', time_zone_basis: 'carrier', stage: 'registered' });
      // After the receipt it is no step back.
      expect(readLateRegistrations(result), country).toMatchObject({ current_stage: 'in_transit' });
    }
    // The platform's own copy names no place and comes at the second of its order data, on its own clock.
    expect(read('ES', [['2026-12-08 01:02:03', '2026-12-24 10:00:00', 'Pendiente de recepción en CTT Express', ''],
      ['2026-12-08 01:02:03', '2026-12-24 10:00:00', '货物电子信息已经收到', ''], receipt]).events!.map(({ time, stage, stage_source }) => [time, stage, stage_source])).toEqual([
      ['2026-12-08T01:02:03+08:00', 'registered', 'carrier_map'], ['2026-12-08T01:02:03+08:00', 'registered', 'carrier_map'], ['2026-12-08T00:33:56+08:00', 'accepted', 'carrier_map'],
    ]);
    // PostNL's own records name no country in its feed: the destination's code is no place, and the processing record is on UTC,
    // so it follows the acceptance centre's scan.
    const postnl = read('AR', [['2026-12-19 11:20:00', '2026-12-20 00:15:03', 'The item is being processed', 'AR'],
      ['2026-12-19 12:03:00', '2026-12-20 00:15:03', 'THE NETHERLANDS, Consignment received at the PostNL Acceptance Centre', 'THE NETHERLANDS'],
      ['2026-12-11 10:15:00', '2026-12-11 20:15:03', 'The item is ready for shipment', 'AR'],
      ['2026-12-11 09:30:00', '2026-12-11 20:15:03', 'The item is pre-advised to PostNL', 'AR'],
      ['2026-12-09 08:20:00', '2026-12-09 20:15:03', 'The Item is at the shippers warehouse', 'AR'], receipt]).events!;
    expect(postnl.map(({ time, time_zone, location }) => [Date.parse(time!), time_zone, location ?? ''])).toEqual([
      [Date.parse('2026-12-19T11:20:00Z'), 'UTC', ''], [Date.parse('2026-12-19T11:03:00Z'), 'Europe/Amsterdam', 'THE NETHERLANDS'],
      [Date.parse('2026-12-11T09:15:00Z'), 'Europe/Amsterdam', ''], [Date.parse('2026-12-11T08:30:00Z'), 'Europe/Amsterdam', ''],
      [Date.parse('2026-12-09T07:20:00Z'), 'Europe/Amsterdam', ''], [Date.parse('2026-12-07T16:33:56Z'), undefined, '广州'],
    ]);
    // The same words at a town are another carrier's scan there.
    expect(huayaAnnouncementZone('The item is being processed', 'Example Town')).toBeUndefined();
    // A row stored at the destination's code is taken over without it.
    const incoming = { stage: 'in_transit', description: 'The item is pre-advised to PostNL', location: '', providerCode: '' };
    expect(sameInstantIdentityPolicy('huaya-express', { supportsScanMatching: true })?.matches?.(incoming, { ...incoming, location: 'AR' })).toBe(true);
  });

  it("reads a line's flights in either English, whatever day they name, and a delay in the air as a notice", () => {
    const reply = structuredClone(fixture('track')) as [{ data: [{ trackDetails: Record<string, string>[] }] }];
    const record = reply[0].data[0];
    const template = record.trackDetails.at(-1)!;
    record.trackDetails = ([
      ['2026-12-12 11:45:00', 'AMS', '已拆板完成，正在提货清关中The dismantled panels have been completed and are currently being picked up for customs clearance.'],
      ['2026-12-11 20:33:00', 'AMS', '航班落地，拆板中The plane has landed and the boarding process is underway.'],
      ['2026-12-10 14:08:00', 'CN', '二程延误，预计11号落地The flight will be delayed and is expected to land on the 11st.'],
      ['2026-12-09 10:06:00', 'CN', '航班起飞，预计10号落地The flight has departed, expected to land at 10'],
      ['2026-12-08 19:00:00', 'CN', '货物已安排航班，预计9号航班The goods have been arranged on a flight, expected to be Flight 9'],
    ] as const).map(([date, place, content]) => ({ ...template, track_date: date, track_createdate: date, track_content: content, track_location: place, track_kind: '' }));
    expect(parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-24T00:00:00Z'))!.events!.map(({ stage, stage_source }) => [stage, stage_source])).toEqual([
      ['customs', 'carrier_map'], ['in_transit', 'carrier_map'], ['in_transit', 'none'], ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'],
    ]);
    // The staff type the day in another layout from one week to the next: each row reads alike in all of them.
    for (const day of ['9号', '12/9号', '12.9号', '12月9日', '12-9']) {
      expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description: `航班起飞，预计${day}落地The flight has departed, expected to land at 9` }), day)
        .toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description: `货物已安排航班，预计${day}航班The goods have been arranged on a flight, expected to be Flight 9` }), day)
        .toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description: '航班起飞，预计航班落地时间(12-9)' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // Another English of the same Chinese reads the same, and the map answers the English half results show.
    const answer = (description: string) => statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description });
    for (const description of ['航班起飞，预计18号落地The plane is on its way and lands on the 18th', 'The flight has departed and is expected to land on the 21st.',
      'The flight has departed, expected to land on the 11th', 'The goods are booked on a flight expected on the 21st']) expect(answer(description), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('The flight will be delayed and is expected to land on the 20th.')).toMatchObject({ kind: 'intentional_gap' });
    expect(answer('二程延误，预计20号落地The second flight is late')).toMatchObject({ kind: 'intentional_gap' });
  });

  it("leaves out the platform's own copy of DHL's notice, on its own clock beside DHL's row of the same minute", () => {
    const reply = structuredClone(fixture('track')) as [{ data: [{ consigneeCountry: string; trackDetails: Record<string, string>[] }] }];
    const record = reply[0].data[0];
    const template = record.trackDetails.at(-1)!;
    const notice = 'The instruction data for this shipment have been provided by the sender to DHL electronically';
    const read = (rows: readonly (readonly [string, string, string])[]) => {
      record.consigneeCountry = 'DE';
      record.trackDetails = rows.map(([date, content, place]) => ({ ...template, track_date: date, track_createdate: '2026-12-10 10:00:00', track_content: content, track_location: place, track_kind: '' }));
      return parseHuayaTrack(reply, NUMBER, Date.parse('2026-12-24T00:00:00Z'))!.events!.map(({ time, location, description }) => [time, location, description === notice]);
    };
    const receipt = ['2026-12-08 00:33:56', '到达收货点', '广州'] as const;
    const received = ['2026-12-08T00:33:56+08:00', '广州', false];
    const dhl = ['2026-12-08T05:06:47+01:00', 'DE', true];
    expect(read([['2026-12-08 12:06:00', notice, ''], ['2026-12-08 05:06:47', notice, 'DE'], receipt])).toEqual([dhl, received]);
    // Alone, or at another minute, a notice without a place is DHL's on its German clock.
    expect(read([['2026-12-08 12:09:00', notice, ''], ['2026-12-08 05:06:47', notice, 'DE'], receipt])).toEqual([['2026-12-08T12:09:00+01:00', undefined, true], dhl, received]);
  });

  it('holds back a row dated after the lookup', () => {
    const result = parseHuayaTrack(fixture('track'), NUMBER, Date.parse('2026-03-10T00:00:00Z'))!;
    expect(result).toMatchObject({ last_status_text: 'Customs import clearance completed, awaiting pickup by local carrier' });
    expect(result.events).toHaveLength(7);
  });

  it('reads the page’s unknown-number answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${HUAYA_ORIGIN}/trackIndex.htm`);
    expect(() => parseHuayaPage(page('page-unknown'), UNKNOWN, READ_AT)).toThrow('could not locate');
  });

  it('maps every wording it lists by wording alone, and the app reads the map', () => {
    for (const entry of ENTRIES) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description: 'Package received & scanned at warehouse' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: 'ARRIVAL', description: '到达收货点' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description: 'Shipment not yet received or processed' }))
      .toEqual({ kind: 'mapped', stage: 'registered' });
    expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null,
      description: 'Your package is being prepared by the sender and will be handed over to us soon' })).toEqual({ kind: 'mapped', stage: 'registered' });
    expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description: 'Shipping Order Created.' }))
      .toEqual({ kind: 'mapped', stage: 'registered' });
    // A US partner's facility, whatever code names it.
    for (const description of ['Parcel received by ORD01.', 'Parcel received by LAX2.']) {
      expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description: 'Parcel received by ORD.' })).toEqual({ kind: 'unknown' });
    // USPS's round, whatever hour or window it promises.
    for (const description of ['Out for Delivery, Expected Delivery by 9:00pm', 'Out for Delivery, Expected Delivery Between 10:15am and 2:15pm']) {
      expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    }
    // InPost's row on the line into Poland, its label then its sentence, between its hubs.
    expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null,
      description: 'On the road., Your parcel is on its way to the next intermediate hub.' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // Its round and its delivery, each label then its sentence.
    for (const [description, stage] of [
      ['In delivery., The parcel is already on the last stage of its journey - it has been handed over to a courier for delivery to the indicated address.',
        'out_for_delivery'],
      ['Delivered., The journey of the parcel from the Sender to the Recipient has ended, but it does not have to mean the end of our acquaintance:) '
        + 'If you like InPost, visit our fanpage on Facebook. Thank you!', 'delivered'],
    ] as const) {
      expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
    expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description: '合成的记录' })).toEqual({ kind: 'unknown' });
  });

  it("reads the Greek courier's voucher at its station as the last mile's label, whether or not the page lost its accent", () => {
    for (const description of ['ABC DEF STATION Δημιουργ α ΣΥ.ΔΕ.ΤΑ.', 'ABC DEF STATION Δημιουργία ΣΥ.ΔΕ.ΤΑ.', 'XYZ STATION Δημιουργία ΣΥ.ΔΕ.ΤΑ.']) {
      expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description }), description)
        .toEqual({ kind: 'mapped', stage: 'registered' });
    }
    expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description: 'ABC DEF STATION Synthetic row' })).toEqual({ kind: 'unknown' });
  });

  it('finds a row whether the page writes an accented letter or the "?" it can put in its place', () => {
    for (const description of ['Din leverans ?r bokad med Early Bird.', 'Din leverans är bokad med Early Bird.']) {
      expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description }), description)
        .toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'huaya-express', providerCode: null, description: 'Din leverans xr bokad med Early Bird.' })).toEqual({ kind: 'unknown' });
  });
});

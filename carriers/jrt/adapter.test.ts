import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { withReturnStates } from '../../core/status/returnState.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter } from './adapter.js';
import { sameInstantIdentityPolicy } from './identity.js';
import { dateJrtRows, dateJrtUspsSentences, JRT_ORIGIN, jrtCanadaZone, parseJrtPage, parseJrtTrack } from './parser.js';
import { isJrtDhlGermanRow, isJrtDhlRow, isJrtFlightNotice, isJrtJtMexicoRow, isJrtUpsRow, jrtEnglish, statusMap } from './status.js';
import carrier from './carrier.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const REFERENCE = 'REFTEST000003';
const UP_REFERENCE = 'UP0000000000000002';
const READ_AT = Date.parse('2026-03-06T04:00:00Z');
const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('JRT tracking adapter', () => {
  it('finds an order without scans by the shipper’s reference on the page, after the interface has no row', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-registered')));
    const result = await adapter(environment(fetcher)).track({ number: REFERENCE });
    expect(result).toMatchObject({
      status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map',
      last_status_text: 'The electronic cargo information has been received',
      last_update: '2026-03-02T14:34:18+08:00', destination_country: 'CH', canonical_tracking_number: 'JRT0000000000ZZ',
    });
    expect(result.events).toEqual([
      { time: '2026-03-02T14:34:18+08:00', description: 'The electronic cargo information has been received', stage: 'registered', stage_source: 'carrier_map' },
    ]);
    expect(result.receiver_name).toBe('Synthetic Recipient');
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      [`${JRT_ORIGIN}/selectTrack.htm?documentCode=${REFERENCE}`, 'GET'],
      [`${JRT_ORIGIN}/trackIndex.htm`, 'POST'],
    ]);
    expect(JRT_ORIGIN).toBe('http://106.53.64.22:8082');
    expect(String(fetcher.mock.calls[1]![1]!.body)).toBe(`documentCode=${REFERENCE}%0D%0A`);
  });

  it('hands an order its page shows under DHL’s number to DHL, as the interface does', () => {
    const handed = page('page-registered').replaceAll('JRT0000000000ZZ', 'CJ000000005DE');
    const result = parseJrtPage(handed, REFERENCE, READ_AT);
    expect(result).toMatchObject({ delivery_carrier: 'dhl', delivery_tracking_number: 'CJ000000005DE' });
    expect(result).not.toHaveProperty('canonical_tracking_number');
    // A number no rule claims for DHL is shown, and handed to no one.
    const other = parseJrtPage(page('page-registered').replaceAll('JRT0000000000ZZ', '000000000012'), REFERENCE, READ_AT);
    expect(other).toMatchObject({ delivery_tracking_number: '000000000012' });
    expect(other).not.toHaveProperty('delivery_carrier');
    expect(other).not.toHaveProperty('canonical_tracking_number');
  });

  it('reads JRT’s own number on the same page, and an unknown number as not found', async () => {
    expect(parseJrtPage(page('page-registered'), 'JRT0000000000ZZ', READ_AT).canonical_tracking_number).toBeUndefined();
    expect(parseJrtTrack(fixture('no-track'), 'JRT0000000000ZZ', READ_AT)).toBeNull();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).track({ number: 'NOTFOUND000003' })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('reads a parcel asked by its UP reference through the flights, the clearance and DHL’s copied rows', () => {
    const result = parseJrtTrack(fixture('track-dhl'), UP_REFERENCE, Date.parse('2026-03-15T00:00:00Z'))!;
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      // DHL's row beside the destination's code is on the destination's clock.
      last_status_text: 'loaded to movement / tour vehicle', last_update: '2026-03-14T16:11:00+01:00',
      destination_country: 'SE', service_name: '欧洲合成专线-A', canonical_tracking_number: 'JRT0000000002ZZ',
    });
    // Before the hand-off the record names neither a channel nor DHL's number, so nothing is handed over.
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(result).not.toHaveProperty('delivery_tracking_number');
    expect(result.events?.map(({ description, stage, stage_source }) => [description, stage, stage_source])).toEqual([
      ['loaded to movement / tour vehicle', 'in_transit', 'carrier_map'],
      ['unloaded from movement / tour vehicle', 'in_transit', 'carrier_map'],
      ['the shipment has been processed in the parcel center of origin', 'in_transit', 'carrier_map'],
      // A row JRT writes in Chinese then English shows its English half, staged as the whole row.
      ['Delivered to service provider', 'in_transit', 'carrier_map'],
      ['Customs clearance completed; truck dispatched.', 'in_transit', 'carrier_map'],
      ['The goods have been picked up and are currently undergoing customs clearance', 'customs', 'carrier_map'],
      ['Waiting for cargo pickup and customs clearance at the airport.', 'customs', 'carrier_map'],
      ['Flight landing, dismantling board in progress', 'in_transit', 'carrier_map'],
      ['Flight departure subject to actual arrival time', 'in_transit', 'carrier_map'],
      // The flight the airport row books is still to come.
      ['Goods delivered to airport', 'in_transit', 'carrier_map'],
      ['Cargo delivered to airport, pending flight arrangement', 'in_transit', 'carrier_map'],
      ['the instruction data for this shipment have been provided by the sender to dhl electronically', 'registered', 'carrier_map'],
      // The rows JRT words only in Chinese show the English of the platform's other tenants.
      ['Goods leave the operation center', 'in_transit', 'carrier_map'],
      ['Arrived at the receiving point', 'accepted', 'carrier_map'],
      ['The electronic cargo information has been received', 'registered', 'carrier_map'],
    ]);
    expect(result).toMatchObject({ receiver_name: 'Synthetic Recipient', receiver_address: 'Syntetisk gatan 1' });
  });

  it('reads an order handed over by JRT’s own number, which the record no longer holds, and hands it to DHL or FedEx', () => {
    const readAt = Date.parse('2026-03-15T00:00:00Z');
    const handed = (trackingNumber: string, extra: Record<string, unknown>[] = [], fields: Record<string, unknown> = {}) => {
      const payload = fixture('track-dhl') as { data: Record<string, unknown>[] }[];
      Object.assign(payload[0]!.data[0]!, { trackingNumber, ...fields });
      payload[0]!.data.push(...extra);
      return payload;
    };
    const dhl = parseJrtTrack(handed('CJ000000005DE'), 'JRT0000000002ZZ', readAt)!;
    expect(dhl).toMatchObject({ status: 'in_transit', delivery_carrier: 'dhl', delivery_tracking_number: 'CJ000000005DE' });
    expect(dhl.events).toHaveLength(15);
    expect(dhl).not.toHaveProperty('canonical_tracking_number');
    // Asked by the shipper's reference, the delivery carrier's number is no JRT number either.
    expect(parseJrtTrack(handed('CJ000000005DE'), UP_REFERENCE, readAt)).not.toHaveProperty('canonical_tracking_number');
    // A number no rule claims for DHL is shown, and handed to no one.
    const other = parseJrtTrack(handed('000000000012'), 'JRT0000000002ZZ', readAt)!;
    expect(other).toMatchObject({ delivery_tracking_number: '000000000012' });
    expect(other).not.toHaveProperty('delivery_carrier');
    // The line into Spain ends with CTT Express, which takes a reference its own high-confidence rule claims whole.
    expect(parseJrtTrack(handed('0082800082801234567890', [], { consigneeCountry: 'ES' }), 'JRT0000000002ZZ', readAt))
      .toMatchObject({ delivery_carrier: 'ctt-express', delivery_tracking_number: '0082800082801234567890' });
    expect(parseJrtTrack(handed('0082800000001234567890', [], { consigneeCountry: 'ES' }), 'JRT0000000002ZZ', readAt)).not.toHaveProperty('delivery_carrier');
    // The line to Ireland names FedEx in its product: FedEx takes a number its detection offers it.
    const ireland = { productKindName: '爱尔兰合成FEDEX-A', consigneeCountry: 'IE' };
    expect(parseJrtTrack(handed('000000000011', [], ireland), 'JRT0000000002ZZ', readAt))
      .toMatchObject({ delivery_carrier: 'fedex', delivery_tracking_number: '000000000011', destination_country: 'IE' });
    expect(parseJrtTrack(handed('000000000012', [], ireland), 'JRT0000000002ZZ', readAt)).not.toHaveProperty('delivery_carrier');
    // The line into Switzerland ends with DPD, which a row names: DPD Switzerland takes a number in its depot range,
    // which other DPD networks' rules fit too, and a number DPD Switzerland does not take is handed to no one.
    const swiss = (trackingNumber: string) => {
      const payload = handed(trackingNumber, [], { consigneeCountry: 'CH' });
      const details = payload[0]!.data[0]!.trackDetails as Record<string, unknown>[];
      details.unshift({ ...details[0], track_content: 'Order information has been transmitted to DPD.' });
      return payload;
    };
    expect(parseJrtTrack(swiss('06080000000002'), 'JRT0000000002ZZ', readAt))
      .toMatchObject({ delivery_carrier: 'dpd', delivery_tracking_number: '06080000000002', destination_country: 'CH' });
    expect(parseJrtTrack(swiss('84260000000000'), 'JRT0000000002ZZ', readAt)).not.toHaveProperty('delivery_carrier');
    // The line into France names DPD in its product: DPD France takes a number of a DPD parcel's shape, and none to another country.
    const france = { productKindName: 'Example DPD-A', consigneeCountry: 'FR' };
    expect(parseJrtTrack(handed('09999999999980', [], france), 'JRT0000000002ZZ', readAt))
      .toMatchObject({ delivery_carrier: 'dpd-fr', delivery_tracking_number: '09999999999980', destination_country: 'FR' });
    for (const [trackingNumber, fields] of [['99999999999980', france], ['09999999999980', { ...france, consigneeCountry: 'AT' }],
      ['09999999999980', { ...france, productKindName: 'Example-A' }]] as const) {
      expect(parseJrtTrack(handed(trackingNumber, [], fields), 'JRT0000000002ZZ', readAt)).not.toHaveProperty('delivery_carrier');
    }
    // Another JRT number, a second record or a reference the record does not hold is still another shipment.
    expect(() => parseJrtTrack(handed('JRT0000000009ZZ'), 'JRT0000000002ZZ', readAt)).toThrow('another shipment');
    expect(() => parseJrtTrack(handed('CJ000000005DE', [{ trackingNumber: 'CJ000000004DE' }]), 'JRT0000000002ZZ', readAt)).toThrow('another shipment');
    expect(() => parseJrtTrack(handed('CJ000000005DE'), 'UP0000000000000009', readAt)).toThrow('another shipment');
  });

  it('names the delivery carrier and its number when the record set its own rows aside for them', () => {
    const readAt = Date.parse('2026-03-15T00:00:00Z');
    const cleared = (trackingNumber: string) => {
      const payload = fixture('track-dhl') as { data: Record<string, unknown>[] }[];
      Object.assign(payload[0]!.data[0]!, { trackingNumber, trackDetails: [] });
      return payload;
    };
    const failure = (trackingNumber: string): unknown => {
      try {
        parseJrtTrack(cleared(trackingNumber), 'JRT0000000002ZZ', readAt);
      } catch (error) {
        return error;
      }
      throw new Error('the record has no rows');
    };
    expect(failure('CJ000000005DE')).toMatchObject({ name: 'NoHistoryError', reason: 'listed', deliveryCarrier: 'dhl', deliveryTrackingNumber: 'CJ000000005DE' });
    expect(failure('000000000012')).toMatchObject({ name: 'NoHistoryError', reason: 'listed', deliveryCarrier: undefined, deliveryTrackingNumber: '000000000012' });
    // An order still under its own number hands nothing over.
    expect(failure('JRT0000000002ZZ')).toMatchObject({ name: 'NoHistoryError', reason: 'listed', deliveryCarrier: undefined, deliveryTrackingNumber: undefined });
  });

  it('reads JRT collecting the parcel from the airline as transit', () => {
    const payload = fixture('track-dhl') as { data: { trackDetails: Record<string, string>[] }[] }[];
    const scan = payload[0]!.data[0]!.trackDetails[0]!;
    scan.track_content = 'Your parcel had been recovery from airline';
    const result = parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-03-15T00:00:00Z'))!;
    expect(result.events!.find(({ description }) => description === scan.track_content)).toMatchObject({
      stage: 'in_transit', stage_source: 'carrier_map',
    });
  });

  it('reads the landing, the clearance and the hand-over in Germany after DHL’s label data as transit', () => {
    const payload = fixture('track-dhl') as { data: { trackDetails: Record<string, string>[] }[] }[];
    const record = payload[0]!.data[0]!;
    const row = (track_date: string, track_content: string) => ({ ...record.trackDetails.at(-1)!, track_date, track_createdate: track_date, track_content, track_location: 'AMS' });
    // The rows JRT writes once the flight lands, newest first, above DHL's label data.
    record.trackDetails = [
      row('2026-03-07 10:00:00', '抵达德国，已交服务商'),
      row('2026-03-06 18:00:00', '清关完成，中转德国中'),
      row('2026-03-06 09:00:00', '航班已抵达'),
      ...record.trackDetails.slice(record.trackDetails.findIndex(({ track_content }) => track_content?.startsWith('the instruction data'))),
    ];
    const result = parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-03-08T00:00:00Z'))!;
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Arrived in Germany, handed to the delivering carrier' });
    expect(result.events?.slice(0, 3).map(({ description, stage }) => [description, stage])).toEqual([
      ['Arrived in Germany, handed to the delivering carrier', 'in_transit'],
      ['Customs cleared, in transit to Germany', 'in_transit'],
      ['Flight has arrived', 'in_transit'],
    ]);
  });

  it('keeps the parcel in transit under DHL’s preferred-location note, which moves nothing', () => {
    const payload = fixture('track-dhl') as { data: { trackDetails: Record<string, string>[] }[] }[];
    const record = payload[0]!.data[0]!;
    record.trackDetails.unshift({ ...record.trackDetails[0]!, track_date: '2026-03-14 18:00:00', track_createdate: '2026-03-14 18:00:00',
      track_content: 'A preferred location was designated as a reception option for this shipment.' });
    const result = parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-03-15T00:00:00Z'))!;
    expect(result.events?.[0]).toMatchObject({ stage: 'pending' });
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it('reads CTT Express’s pre-advice, copied between JRT’s rows on the line into Spain, as the international transit it names', () => {
    const payload = fixture('track-dhl') as { data: { trackDetails: Record<string, string>[] }[] }[];
    const record = payload[0]!.data[0]!;
    const row = (track_date: string, track_content: string) => ({ ...record.trackDetails.at(-1)!, track_date, track_createdate: track_date, track_content, track_location: '' });
    record.trackDetails = [row('2026-03-03 10:00:00', 'During transportation to Spain'),
      row('2026-03-02 16:05:45', 'En tránsito internacional. Pendiente de recepción en CTT Express'), row('2026-03-01 15:21:17', '货物离开操作中心')];
    const result = parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-03-04T00:00:00Z'))!;
    expect(result.events?.map(({ stage }) => stage)).toEqual(['in_transit', 'in_transit', 'in_transit']);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it('reads the air leg’s uplift at the transshipment hub and its departure from the origin airport, in capitals, as transit', () => {
    const payload = fixture('track-dhl') as { data: { trackDetails: Record<string, string>[] }[] }[];
    const record = payload[0]!.data[0]!;
    const row = (track_date: string, track_content: string) => ({ ...record.trackDetails.at(-1)!, track_date, track_createdate: track_date, track_content, track_location: '' });
    record.trackDetails = [row('2026-03-03 05:09:00', 'DEPART ORIGIN AIRPORT'), row('2026-03-02 03:00:00', 'UPLIFTED FROM TRANSSHIPMENT HUB'),
      row('2026-03-01 15:21:17', '货物离开操作中心')];
    const result = parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-03-04T00:00:00Z'))!;
    expect(result.events?.slice(0, 2).map(({ description, stage, stage_source }) => [description, stage, stage_source])).toEqual([
      ['DEPART ORIGIN AIRPORT', 'in_transit', 'carrier_map'],
      ['UPLIFTED FROM TRANSSHIPMENT HUB', 'in_transit', 'carrier_map'],
    ]);
  });

  it('reads the Shenzhen hub’s receipt after the operation center as transit, in English', () => {
    const payload = fixture('track-dhl') as { data: { trackDetails: Record<string, string>[] }[] }[];
    const record = payload[0]!.data[0]!;
    const row = (track_date: string, track_content: string) => ({ ...record.trackDetails.at(-1)!, track_date, track_createdate: track_date, track_content, track_location: '' });
    record.trackDetails = [row('2026-03-02 16:05:45', '深圳集散中心 已收货'), row('2026-03-01 15:21:17', '货物离开操作中心')];
    const result = parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-03-03T00:00:00Z'))!;
    expect(result.events?.map(({ description, stage }) => [description, stage])).toEqual([
      ['Received at the Shenzhen distribution center', 'in_transit'],
      ['Goods leave the operation center', 'in_transit'],
    ]);
  });

  it('reads UPS’s rows on the line into the United States on UPS’s wall clock, in UPS’s English', () => {
    const result = dateLocalClocks('jrt', parseJrtTrack(fixture('track-ups'), 'UP0000000000000003', Date.parse('2026-03-22T00:00:00Z'))!);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2026-03-20T16:02:46-04:00', canonical_tracking_number: 'JRT0000000003ZZ',
    });
    expect(result.events?.map(({ time, time_zone_basis, description, stage }) => [time, time_zone_basis, description, stage])).toEqual([
      ['2026-03-20T16:02:46-04:00', 'place', 'Delivered', 'delivered'],
      ['2026-03-20T09:31:18-04:00', 'place', 'Out For Delivery Today', 'out_for_delivery'],
      ['2026-03-20T06:29:43-04:00', 'place', 'Loaded on Delivery Vehicle', 'out_for_delivery'],
      ['2026-03-20T06:24:07-04:00', 'place', 'Processing at UPS Facility', 'in_transit'],
      ['2026-03-20T05:27:00-04:00', 'place', 'Arrived at Facility', 'in_transit'],
      ['2026-03-19T15:40:00-04:00', 'place', 'Departed from Facility', 'in_transit'],
      ['2026-03-19T05:38:00-04:00', 'place', 'Arrived at Facility', 'in_transit'],
      // UPS's row without a place takes the clock of the facility before it.
      ['2026-03-18T10:27:31-05:00', 'neighbour', 'Picked Up', 'in_transit'],
      ['2026-03-18T07:08:00-05:00', 'place', 'Departed from Facility', 'in_transit'],
      ['2026-03-17T17:42:11-05:00', 'place', 'Arrived at Facility', 'in_transit'],
      // JRT's own rows stay on the platform's clock.
      ['2026-03-17T08:20:04+08:00', undefined, 'Handed over to the warehouse', 'in_transit'],
      ['2026-03-16T07:30:50+08:00', undefined, 'Customs clearance completed, goods picked up, awaiting hand-over to the warehouse', 'in_transit'],
      ['2026-03-15T06:25:35+08:00', undefined, 'Picking up the goods', 'in_transit'],
      ['2026-03-14T05:20:26+08:00', undefined, 'Flight has arrived', 'in_transit'],
      ['2026-03-13T22:44:52+08:00', undefined, 'Flight has flown', 'in_transit'],
      // The flight booked is a notice on the stage of the row before it.
      ['2026-03-12T19:23:51+08:00', undefined, 'Booked on a flight', 'registered'],
      ['2026-03-10T01:03:15-04:00', 'place', 'Shipper created a label, UPS has not received the package yet.', 'registered'],
      ['2026-03-07T17:57:36+08:00', undefined, 'The electronic cargo information has been received', 'registered'],
    ]);
  });

  it('reads a flight booked before it flies as a notice on the scan before it, which leads the status', () => {
    // The UPS line's record before the flight: the platform's data, UPS's label and the flight JRT booked for the parcel.
    const payload = fixture('track-ups') as { data: Record<string, unknown>[] }[];
    const record = payload[0]!.data[0]!;
    record.trackDetails = (record.trackDetails as Record<string, unknown>[]).slice(-3);
    // A record without the status that the order moves, which would lead it.
    Object.assign(record, { trackContent: '3/13号航班', trackDate: '2026-03-12 19:23:51', trackLocation: '', businessStatus: '', businessStatusCode: '' });
    const result = parseJrtTrack(payload, 'UP0000000000000003', Date.parse('2026-03-13T00:00:00Z'))!;
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map' });
    expect(result.events?.map(({ description, stage, stage_source }) => [description, stage, stage_source])).toEqual([
      ['Booked on a flight', 'registered', 'none'],
      ['Shipper created a label, UPS has not received the package yet.', 'registered', 'carrier_map'],
      ['The electronic cargo information has been received', 'registered', 'carrier_map'],
    ]);
  });

  it('reads a record JRT marks as moving as in transit once a rewrite has left only the registration and a flight booked', () => {
    // Live shape: after the parcel left, the tracker dropped JRT's receipt and departure, keeping the platform's row
    // written again and the flight booked, while the record still read 转运中 (TS), or the row and its note that the
    // data went to FedEx, under 出货 (CO).
    const rewritten = (code: string, flightWritten = '2026-02-07 16:06:04', content = '预计2.6航班/Scheduled flight on February 6st') => {
      const payload = fixture('track-gofo') as { data: Record<string, unknown>[] }[];
      const record = payload[0]!.data[0]!;
      const registration = (record.trackDetails as Record<string, unknown>[]).at(-2)!;
      record.trackDetails = [{ ...registration, track_content: content, track_date: '2026-02-05 12:03:00',
        track_createdate: flightWritten, track_location: '' }, registration];
      Object.assign(record, { trackContent: '预计2.6航班/Scheduled flight on February 6st', trackDate: '2026-02-05 12:03:00', trackLocation: '',
        businessStatusCode: code });
      return parseJrtTrack(payload, 'UP0000000000000004', Date.parse('2026-02-08T00:00:00Z'))!;
    };
    const moving = rewritten('TS');
    expect(moving).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Scheduled flight on February 6st' });
    expect(moving.events?.map(({ description, stage, stage_source }) => [description, stage, stage_source])).toEqual([
      ['Scheduled flight on February 6st', 'registered', 'none'],
      ['The electronic cargo information has been received', 'registered', 'carrier_map'],
    ]);
    expect(rewritten('CO', undefined, 'Shipment information sent to FedEx')).toMatchObject({ status: 'in_transit', current_stage: 'in_transit',
      current_stage_source: 'carrier_map' });
    // Another status, or a row held back as written ahead of its clock, leaves the rows to decide.
    expect(rewritten('')).toMatchObject({ status: 'pending', current_stage: 'registered' });
    expect(rewritten('SF', undefined, 'Shipment information sent to FedEx')).toMatchObject({ status: 'pending', current_stage: 'registered' });
    expect(rewritten('SF')).toMatchObject({ status: 'pending', current_stage: 'registered' });
    expect(rewritten('TS', '2026-02-03 16:06:04')).toMatchObject({ status: 'pending', current_stage: 'registered' });
  });

  it('reads GOFO’s scans at a station without its state, or without a place, on the station’s clock', () => {
    const payload = fixture('track-gofo') as { data: { trackDetails: Record<string, unknown>[] }[] }[];
    const record = payload[0]!.data[0]!;
    const [hub, ...rest] = record.trackDetails;
    const read = (...rows: [content: string, place: string, clock: string, written: string][]) => {
      record.trackDetails = [...rows.map(([content, place, clock, written]) => ({ ...hub!, track_content: content, track_location: place,
        track_date: clock, track_createdate: written })), hub!, ...rest];
      return parseJrtTrack(payload, 'UP0000000000000004', Date.parse('2026-02-18T00:00:00Z'))!.events!.slice(0, rows.length)
        .map(({ time, time_zone }) => [time, time_zone]);
    };
    expect(read(['Departed GOFO Regional Hub', 'Melrose Park', '2026-02-14 09:27:31', '2026-02-16 03:12:08'],
      ['Loaded on Vehicle', '', '2026-02-14 09:21:05', '2026-02-16 03:12:08'])).toEqual([
      ['2026-02-14T09:27:31-06:00', 'America/Chicago'], ['2026-02-14T09:21:05-06:00', 'America/Chicago']]);
    // USPS's scan there, and a row without a place written with no other of GOFO's, stay on the platform's clock.
    expect(read(['Arrived at USPS Regional Facility', 'Melrose Park', '2026-02-16 09:27:31', '2026-02-16 13:12:08'],
      ['Loaded on Vehicle', '', '2026-02-16 09:21:05', '2026-02-16 14:12:08'])).toEqual([
      ['2026-02-16T09:27:31+08:00', undefined], ['2026-02-16T09:21:05+08:00', undefined]]);
    // GOFO's round at a town it does not list is on the clock of the station before it; once USPS is on the record, words
    // both write are USPS's, on the platform's clock.
    expect(read(['Delivered, Door/Yard.', 'Peru', '2026-02-16 02:38:24', '2026-02-16 21:20:09'])).toEqual([['2026-02-16T02:38:24-06:00', 'America/Chicago']]);
    expect(read(['Delivered, In/At Mailbox', 'EXAMPLE TOWN, IN, 46200', '2026-02-17 02:38:24', '2026-02-17 15:20:09'],
      ['Out for Delivery', 'EXAMPLE TOWN, IN, 46200', '2026-02-16 21:10:00', '2026-02-17 15:20:09'],
      ['Arrived at USPS Regional Facility', 'SAMPLE CITY IL LOGISTICS CENTER', '2026-02-15 19:57:24', '2026-02-16 21:20:09'],
      ['In Transit to Next Facility', '', '2026-02-15 08:04:00', '2026-02-15 18:20:11'])).toEqual([
      ['2026-02-17T02:38:24+08:00', undefined], ['2026-02-16T21:10:00+08:00', undefined], ['2026-02-15T19:57:24+08:00', undefined],
      ['2026-02-15T08:04:00+08:00', undefined]]);
  });

  it('reads GOFO’s rows on the line into the United States on GOFO’s clocks', () => {
    // Live shape: the tracker copies GOFO's hub scan under the town and state's code and GOFO's label without a
    // place, each at the digits GOFO's own reply gives on the station's zone and on Pacific time; read on Beijing
    // time, the hub scan came 14 hours before GOFO's own and the label 15.
    const parsed = parseJrtTrack(fixture('track-gofo'), 'UP0000000000000004', Date.parse('2026-02-16T00:00:00Z'))!;
    const expected = [
      ['2026-02-14T05:12:40-06:00', 'America/Chicago', 'place', 'Arrived at GOFO Regional Hub', 'in_transit'],
      // JRT's own rows stay on the platform's clock.
      ['2026-02-14T02:30:00+08:00', undefined, undefined, 'Received by local delivery company', 'in_transit'],
      ['2026-02-13T01:40:00+08:00', undefined, undefined, 'Import customs clearance complete', 'in_transit'],
      ['2026-02-07T09:10:00+08:00', undefined, undefined, 'Package arrived at destination country', 'in_transit'],
      ['2026-02-06T23:20:00+08:00', undefined, undefined, 'Package in transit to destination country', 'in_transit'],
      ['2026-02-03T15:05:11+08:00', undefined, undefined, 'The electronic cargo information has been received', 'registered'],
      ['2026-02-03T00:44:09-08:00', 'America/Los_Angeles', 'carrier', 'Shipping Label Created', 'registered'],
    ];
    for (const result of [parsed, dateLocalClocks('jrt', parsed)]) {
      expect(result.events?.map(({ time, time_zone, time_zone_basis, description, stage }) => [time, time_zone, time_zone_basis, description, stage]))
        .toEqual(expected);
      expect(result.last_update).toBe('2026-02-14T05:12:40-06:00');
    }
    // A US partner's row at a town GOFO does not list keeps its wall clock, which its state dates.
    const payload = fixture('track-gofo') as { data: { trackDetails: Record<string, string>[] }[] }[];
    payload[0]!.data[0]!.trackDetails[0]!.track_location = 'Example Town,GA';
    const elsewhere = parseJrtTrack(payload, 'UP0000000000000004', Date.parse('2026-02-16T00:00:00Z'))!;
    expect(elsewhere.events?.[0]).toMatchObject({ local_time: '2026-02-14T05:12:40', location: 'Example Town,GA' });
    expect(elsewhere.events?.[0]?.time).toBeUndefined();
    expect(dateLocalClocks('jrt', elsewhere).events?.[0]).toMatchObject({ time: '2026-02-14T05:12:40-05:00', time_zone_basis: 'place' });
  });

  it('reads the rows of the couriers that end its lines into Europe on their clocks', () => {
    // Live shapes: each of these rows comes at the digits the courier's own reply gives the same scan.
    const read = (country: string, ...added: [string, string, string][]) => {
      const payload = fixture('track-gofo') as { data: Record<string, unknown>[] }[];
      const record = payload[0]!.data[0]!;
      const base = (record.trackDetails as Record<string, unknown>[])[0]!;
      record.consigneeCountry = country;
      record.trackDetails = added.map(([date, content, location]) => ({ ...base, track_content: content, track_date: date, track_location: location,
        track_createdate: '2026-02-15 20:00:00' }));
      const parsed = parseJrtTrack(payload, 'UP0000000000000004', Date.parse('2026-02-16T00:00:00Z'))!;
      return dateLocalClocks('jrt', parsed).events!.map(({ time, time_zone, time_zone_basis, description, location, stage }) =>
        [time, time_zone, time_zone_basis, description, location, stage]);
    };
    // DHL's event texts in lower case, beside a town or a country's code in lower case, and DHL's label, on UTC's clock.
    expect(read('IT', ['2026-02-14 07:20:00', 'in facility', 'it'], ['2026-02-13 18:43:32', 'repacked', 'münchen'],
      ['2026-02-13 19:54:00', 'not delivered', 'it'], ['2026-02-09 08:54:29', 'shipment information received', ''],
      ['2026-02-09 11:19:00', 'Shipment information received', ''], ['2026-02-09 21:00:00', 'Customs clearance completed', 'NL'])).toEqual([
      ['2026-02-14T07:20:00+01:00', 'Europe/Rome', 'place', 'in facility', 'IT', 'in_transit'],
      ['2026-02-13T19:54:00+01:00', 'Europe/Rome', 'place', 'not delivered', 'IT', 'failed_attempt'],
      ['2026-02-13T18:43:32+01:00', 'Europe/Berlin', 'place', 'repacked', 'münchen', 'in_transit'],
      ['2026-02-09T21:00:00+08:00', undefined, undefined, 'Customs clearance completed', 'NL', 'in_transit'],
      ['2026-02-09T08:54:29Z', undefined, undefined, 'shipment information received', undefined, 'registered'],
      ['2026-02-09T11:19:00+08:00', undefined, undefined, 'Shipment information received', undefined, 'registered'],
    ]);
    // DPD's rows from its hand-over on, on the destination's clock, after the line's own.
    expect(read('CH', ['2026-02-14 10:04:29', 'Delivered', ''], ['2026-02-14 04:01:00', 'At delivery centre', ''],
      ['2026-02-13 15:36:25', 'Parcel handed to DPD', ''], ['2026-02-12 15:33:00', 'Customs clearance completed', '']).map((row) => row.slice(0, 4))).toEqual([
      ['2026-02-14T10:04:29+01:00', 'Europe/Zurich', 'destination', 'Delivered'],
      ['2026-02-14T04:01:00+01:00', 'Europe/Zurich', 'destination', 'At delivery centre'],
      ['2026-02-13T15:36:25+01:00', 'Europe/Zurich', 'destination', 'Parcel handed to DPD'],
      ['2026-02-12T15:33:00+08:00', undefined, undefined, 'Customs clearance completed'],
    ]);
    // GOFO France's data row on Paris time, and Royal Mail's pre-advice on British time.
    expect(read('FR', ['2026-02-13 12:27:09', 'Your package is being prepared by the sender and will be handed over to us soon', '']).map((row) => row.slice(0, 3)))
      .toEqual([['2026-02-13T12:27:09+01:00', 'Europe/Paris', 'carrier']]);
    expect(read('GB', ['2026-02-13 10:23:26', 'Shipment Announced', '']).map((row) => row.slice(0, 3)))
      .toEqual([['2026-02-13T10:23:26+00:00', 'Europe/London', 'carrier']]);
    // FedEx's scans in its own place form, on the clock there, each listed in Chinese too: on Beijing's clock the plane
    // would reach Alaska before it left Guangzhou. With a province and commas they are on Beijing's.
    expect(read('US', ['2026-02-14 09:12:05', '已装上 FedEx 车辆等待递送', 'MASPETH US'], ['2026-02-14 09:12:05', 'On FedEx vehicle for delivery', 'MASPETH US'],
      ['2026-02-13 22:26:00', 'Arrived at FedEx hub', 'ANCHORAGE US'], ['2026-02-13 22:26:00', '到达FedEx集散中心', 'ANCHORAGE US'],
      ['2026-02-14 06:05:00', 'Departed FedEx hub', 'GUANGZHOU CN'], ['2026-02-13 03:46:39', '货件信息已发送给 FedEx', '']).map((row) => row.slice(0, 5))).toEqual([
      ['2026-02-14T09:12:05-05:00', 'America/New_York', 'place', 'On FedEx vehicle for delivery', 'MASPETH US'],
      ['2026-02-14T06:05:00+08:00', 'Asia/Shanghai', 'place', 'Departed FedEx hub', 'GUANGZHOU CN'],
      ['2026-02-13T22:26:00-09:00', 'America/Anchorage', 'place', 'Arrived at FedEx hub', 'ANCHORAGE US'],
      ['2026-02-13T03:46:39+08:00', undefined, undefined, '货件信息已发送给 FedEx', undefined],
    ]);
    expect(read('ES', ['2026-02-14 02:30:00', 'Left FedEx origin facility', 'DUIVEN, GL, NL']).map((row) => row[0])).toEqual(['2026-02-14T02:30:00+08:00']);
  });

  it('dates USPS’s sentence at the clock and state it names, beside the partner’s row at that minute', () => {
    // Live shape: the tracker gives the partner's departure on the platform's clock at the right instant, and the
    // sentence naming 3:14 am in Illinois an hour before it, as if on Eastern time.
    const sentence = 'Departed Shipping Partner Facility -> Your item departed a shipping partner facility at 3:14 am on November 9, 2026 in EXAMPLE TOWN, IL . A delivery date will be available when USPS receives the package.';
    const result = dateJrtUspsSentences({ status: 'in_transit', last_status_text: 'Departed Shipping Partner Facility, USPS Awaiting Item',
      last_update: '2026-11-09T17:14:00+08:00', expected_delivery: null, events: [
        { time: '2026-11-09T17:14:00+08:00', description: 'Departed Shipping Partner Facility, USPS Awaiting Item', location: 'EXAMPLE TOWN, IL' },
        { time: '2026-11-09T16:46:00+08:00', description: 'Arrived Shipping Partner Facility, USPS Awaiting Item', location: 'EXAMPLE TOWN, IL' },
        { time: '2026-11-09T16:14:00+08:00', description: sentence, location: 'EXAMPLE TOWN, IL' },
        { time: '2026-11-09T13:30:00+08:00', description: 'Picked Up By Shipping Partner, USPS Awaiting Item', location: 'EXAMPLE TOWN, IL' },
      ] });
    expect(result.events?.map(({ time, time_zone, time_zone_basis }) => [time, time_zone, time_zone_basis])).toEqual([
      ['2026-11-09T17:14:00+08:00', undefined, undefined],
      ['2026-11-09T03:14:00-06:00', 'America/Chicago', 'place'],
      ['2026-11-09T16:46:00+08:00', undefined, undefined],
      ['2026-11-09T13:30:00+08:00', undefined, undefined],
    ]);
    expect(result.events?.[1]?.description).toBe(sentence);
    expect(result.last_update).toBe('2026-11-09T17:14:00+08:00');
    // A sentence naming no state it can date keeps the tracker's clock.
    const unplaced = { status: 'in_transit' as const, last_status_text: sentence, last_update: '2026-11-09T16:14:00+08:00', expected_delivery: null,
      events: [{ time: '2026-11-09T16:14:00+08:00', description: sentence.replace(', IL .', ', ZZ .') }] };
    expect(dateJrtUspsSentences(unplaced)).toBe(unplaced);
  });

  it('keeps each USPS scan the tracker copies once, on its clock, and moves the delivering office’s other rows on the hour', () => {
    // Live shape: each scan comes under the place and the country's code seconds after it, under the place alone at
    // it, and under the place alone an hour early; at the delivering office every copy under the place alone is early.
    const office = 'EXAMPLE TOWN, KY, 00000';
    const hub = 'EXAMPLE HUB IN DISTRIBUTION CENTER';
    const delivered = 'Delivered, In/At Mailbox -> Your item was delivered in or at the mailbox at 4:09 pm on November 5, 2026 in EXAMPLE TOWN, KY .';
    const round = 'Out for Delivery, Expected Delivery by 5:50pm';
    const result = dateJrtRows({ status: 'delivered', last_status_text: delivered, last_update: '2026-11-06T05:09:00+08:00', expected_delivery: null, events: [
      { time: '2026-11-06T05:09:00+08:00', description: delivered, location: office },
      { time: '2026-11-05T20:10:00+08:00', description: round, location: `${office}, US` },
      { time: '2026-11-05T19:10:00+08:00', description: 'Out for Delivery', location: office },
      { time: '2026-11-05T19:10:00+08:00', description: `${round} -> Your item is out for delivery on November 5, 2026 at 6:10 am in EXAMPLE TOWN, KY .`, location: office },
      { time: '2026-11-05T18:56:00+08:00', description: 'Arrived at Post Office', location: `${office}, US` },
      { time: '2026-11-05T17:56:00+08:00', description: 'Arrived at Post Office', location: office },
      { time: '2026-11-05T10:11:40+08:00', description: 'Departed USPS Facility', location: `${hub} US` },
      { time: '2026-11-05T10:11:00+08:00', description: 'Departed USPS Facility', location: hub },
      { time: '2026-11-05T09:11:00+08:00', description: `Departed USPS Facility -> Your item departed our USPS facility in ${hub} on November 4, 2026 at 8:11 pm.`, location: hub },
      { time: '2026-11-05T06:11:00+08:00', description: 'Arrived at USPS Regional Facility', location: `${hub} US` },
    ] });
    expect(result.events?.map(({ time, description, location, time_zone }) => [time, description, location, time_zone])).toEqual([
      // The delivery is moved on the hour with its office's copies, not dated on its state's main zone.
      ['2026-11-06T06:09:00+08:00', delivered, office, undefined],
      ['2026-11-05T20:10:00+08:00', round, `${office}, US`, undefined],
      ['2026-11-05T20:10:00+08:00', 'Out for Delivery', office, undefined],
      ['2026-11-05T18:56:00+08:00', 'Arrived at Post Office', `${office}, US`, undefined],
      ['2026-11-05T10:11:00+08:00', 'Departed USPS Facility', hub, undefined],
      ['2026-11-05T06:11:00+08:00', 'Arrived at USPS Regional Facility', `${hub} US`, undefined],
    ]);
    expect(result.last_update).toBe('2026-11-06T06:09:00+08:00');
    // A record without copies under the place and the country's code keeps every row.
    const alone = { status: 'in_transit' as const, last_status_text: 'Arrived at Post Office', last_update: '2026-11-05T18:56:00+08:00', expected_delivery: null,
      events: [{ time: '2026-11-05T18:56:00+08:00', description: 'Arrived at Post Office', location: office },
        { time: '2026-11-05T17:56:00+08:00', description: 'Arrived at Post Office', location: office }] };
    expect(dateJrtRows(alone).events).toEqual(alone.events);
  });

  it('reads USPS’s rows of a write that took Central time for Indiana on the facility’s clock its sentence states, and a scan to the minute over its copy to the second', () => {
    // Live shape: the write of 12:20 puts Indiana's rows an hour late, its row to the second excepted.
    const [hub, office, plant] = ['EXAMPLE HUB IN DISTRIBUTION CENTER', 'EXAMPLE TOWN, IN, 46200', 'SAMPLE CITY IL LOGISTICS CENTER'];
    const departed = `Departed USPS Facility -> Your item departed our USPS facility in ${hub} on March 6, 2026 at 3:14 am. The item is currently in transit to the destination.`;
    const payload = fixture('track-gofo') as { data: { trackDetails: Record<string, string>[] }[] }[];
    const details = payload[0]!.data[0]!.trackDetails;
    const row = (content: string, location: string, date: string, created: string) =>
      ({ ...details[0]!, track_content: content, track_location: location, track_date: date, track_createdate: created });
    details.splice(0, 1,
      row('Out for Delivery, Expected Delivery by 5:50pm', office, '2026-03-06 20:38:24', '2026-03-07 12:20:09'),
      row('Arrived at Post Office', office, '2026-03-06 19:45:00', '2026-03-07 12:20:09'),
      row(departed, hub, '2026-03-06 17:14:00', '2026-03-07 12:20:09'),
      row('Departed USPS Facility', plant, '2026-03-05 19:57:24', '2026-03-07 12:20:09'),
      row('Departed USPS Facility', plant, '2026-03-05 19:57:00', '2026-03-05 22:20:09'),
      // USPS's scan at a town and its state's code is on the platform's clock, unlike GOFO's there.
      row('Accepted at USPS Facility', 'EXAMPLE TOWN, IL', '2026-03-05 14:14:00', '2026-03-05 22:20:09'));
    const result = parseJrtTrack(payload, 'UP0000000000000004', Date.parse('2026-03-08T00:00:00Z'))!;
    expect(dateLocalClocks('jrt-express', result).events!.slice(0, 5).map(({ time, time_zone, time_zone_basis, location }) => [time, time_zone, time_zone_basis, location])).toEqual([
      ['2026-03-06T20:38:24+08:00', undefined, undefined, office],
      ['2026-03-06T05:45:00-05:00', 'America/New_York', 'carrier', office],
      ['2026-03-06T03:14:00-05:00', 'America/New_York', 'carrier', hub],
      ['2026-03-05T19:57:00+08:00', undefined, undefined, plant],
      ['2026-03-05T14:14:00+08:00', undefined, undefined, 'EXAMPLE TOWN, IL'],
    ]);
  });

  it('keeps a USPS scan once that one write lists twice, an hour apart, and USPS’s request to look for the parcel once, as a notice', () => {
    // Live shape: the first write gives each scan at a facility on Central time from the facility's zone and from Eastern
    // time, whichever of the two has USPS's sentence.
    const [hub, office] = ['EXAMPLE HUB IL LOGISTICS CENTER', 'EXAMPLE TOWN, IL, 00000'];
    const [first, second] = ['2026-03-07 12:20:09', '2026-03-10 09:41:27'];
    const departed = `Departed USPS Facility -> Your item departed our USPS facility in ${hub} on March 5, 2026 at 9:20 pm. The item is currently in transit to the destination.`;
    const arrived = `Arrived at USPS Facility -> Your item arrived at our ${hub} origin facility on March 5, 2026 at 2:35 pm. The item is currently in transit to the destination.`;
    const request = 'Missing Mail Search Request Initiated, Missing Mail Search Request ID MRC 00 0000 0000';
    const searched = `${request} -> A search has been initiated on your item as of 7:14 pm on March 9, 2026.`;
    const read = (...rows: readonly (readonly [content: string, place: string, clock: string, written: string])[]) => {
      const payload = fixture('track-gofo') as { data: { trackDetails: Record<string, string>[] }[] }[];
      const details = payload[0]!.data[0]!.trackDetails;
      details.splice(0, 1, ...rows.map(([content, place, clock, written]) =>
        ({ ...details[0]!, track_content: content, track_location: place, track_date: clock, track_createdate: written })));
      return dateLocalClocks('jrt', parseJrtTrack(payload, 'UP0000000000000004', Date.parse('2026-03-12T00:00:00Z'))!).events!
        .filter(({ time }) => time! > '2026-03-05T12').map(({ time, description, stage, stage_source }) => [new Date(time!).toISOString().slice(5, 19), description, stage, stage_source]);
    };
    const accepted = [
      ['Accepted at USPS Facility', office, '2026-03-06 03:05:19', first],
      ['Accepted at USPS Facility', office, '2026-03-06 03:05:00', first],
      ['Accepted at USPS Facility', office, '2026-03-06 02:05:00', first],
    ] as const;
    expect(read(
      [request, '', '2026-03-10 08:14:19', second],
      [searched, '', '2026-03-10 08:14:00', second],
      ['Departed USPS Facility', hub, '2026-03-06 11:20:41', second],
      ['Departed USPS Facility', hub, '2026-03-06 11:20:00', first],
      [departed, hub, '2026-03-06 10:20:00', first],
      ['Departed USPS Facility', hub, '2026-03-06 10:20:00', second],
      ['Arrived at USPS Facility', hub, '2026-03-06 04:35:12', first],
      ['Arrived at USPS Facility', hub, '2026-03-06 04:35:00', first],
      [arrived, hub, '2026-03-06 04:35:00', first],
      ['Arrived at USPS Facility', hub, '2026-03-06 03:35:00', first],
      ...accepted)).toEqual([
      ['03-10T00:14:00', searched, 'in_transit', 'none'],
      ['03-06T03:20:00', departed, 'in_transit', 'carrier_map'],
      ['03-05T20:35:00', arrived, 'in_transit', 'carrier_map'],
      ['03-05T19:05:00', 'Accepted at USPS Facility', 'in_transit', 'carrier_map'],
    ]);
    // Where no sentence tells that the write took another zone, an acceptance an hour after another stays.
    expect(read(...accepted).map(([time]) => time)).toEqual(['03-05T19:05:00', '03-05T18:05:00']);
    for (const wording of [request, searched]) {
      expect(statusMapAnswer({ carrier: 'jrt', providerCode: null, description: wording })).toMatchObject({ kind: 'intentional_gap', note: expect.stringContaining('request to look for the item') as string });
    }
  });

  it('reads UPS’s access point note on UPS’s wall clock, as its other rows', () => {
    const payload = fixture('track-ups') as { data: { consigneeCountry: string; trackDetails: Record<string, string>[] }[] }[];
    const record = payload[0]!.data[0]!;
    const label = record.trackDetails.find(({ track_content }) => track_content!.startsWith('发件人已创建标签'))!;
    // On the line into Belgium UPS's label names the country, and its note follows by minutes without a place:
    // on Beijing's clock the note would fall seven hours before the label.
    record.consigneeCountry = 'BE';
    Object.assign(label, { track_location: 'BE', track_date: '2026-03-10 15:35:15' });
    record.trackDetails.splice(record.trackDetails.indexOf(label), 0,
      { ...label, track_date: '2026-03-10 15:41:18', track_location: '', track_content: '等待递送至 UPS Access Point? 地点。' });
    const result = dateLocalClocks('jrt', parseJrtTrack(payload, 'UP0000000000000003', Date.parse('2026-03-22T00:00:00Z'))!);
    expect(result.events?.slice(-3).map(({ time, time_zone, time_zone_basis, description, stage }) => [time, time_zone, time_zone_basis, description, stage])).toEqual([
      ['2026-03-10T15:41:18+01:00', 'Europe/Brussels', 'neighbour', 'Awaiting delivery to a UPS Access Point location.', 'pending'],
      ['2026-03-10T15:35:15+01:00', 'Europe/Brussels', 'place', 'Shipper created a label, UPS has not received the package yet.', 'registered'],
      ['2026-03-07T17:57:36+08:00', undefined, undefined, 'The electronic cargo information has been received', 'registered'],
    ]);
  });

  it('reads every row the map says UPS wrote on UPS’s wall clock, without a place', () => {
    const ups = statuses.entries.filter(({ note }) => /^(?:Copied from UPS\b|UPS's label row\b)/.test(note ?? ''));
    expect(ups.length).toBeGreaterThan(8);
    expect(ups.filter(({ wording }) => !isJrtUpsRow(wording, '')).map(({ wording }) => wording)).toEqual([]);
  });

  it('reads the rows at a Canadian town on the line into Canada on its province’s clock', () => {
    // Live shape: the courier's receipt, the customs release and the hand-over under "Town ON", at the minute and
    // second of the courier's own scan on Toronto's clock; read on Beijing time they came 13 hours early.
    const payload = fixture('track-dhl') as { data: Record<string, unknown>[] }[];
    const record = payload[0]!.data[0]! as { trackDetails: Record<string, string>[] } & Record<string, unknown>;
    const template = record.trackDetails.at(-1)!;
    const row = (track_date: string, track_location: string, track_content: string) => ({ ...template, track_date, track_createdate: '2026-11-19 21:14:33',
      track_location, track_content });
    Object.assign(record, { trackingNumber: 'JRT0000000001MM', consigneeCountry: 'CA' });
    record.trackDetails = [
      row('2026-11-18 14:53:32', 'Example Town ON', 'Parcel received by UniUni'),
      row('2026-11-18 14:51:32', 'Example Town ON', 'Your package has been handed over to the courier supplier'),
      row('2026-11-18 14:48:32', 'Example Town, NS', 'Your parcel has been released by customs'),
      row('2026-11-17 11:42:42', 'Canada', 'Your parcel had been collected from Airline'),
      row('2026-11-17 09:05:56', '', 'Landed, customs clearance in progress'),
    ];
    const result = parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-11-19T20:00:00Z'))!;
    expect(result.last_update).toBe('2026-11-18T14:53:32-05:00');
    expect(result.events?.map(({ time, time_zone, time_zone_basis, location }) => [time, time_zone, time_zone_basis, location])).toEqual([
      ['2026-11-18T14:53:32-05:00', 'America/Toronto', 'place', 'Example Town ON'],
      ['2026-11-18T14:51:32-05:00', 'America/Toronto', 'place', 'Example Town ON'],
      ['2026-11-18T14:48:32-04:00', 'America/Halifax', 'place', 'Example Town, NS'],
      // A country names no town, and JRT's own rows stay on the platform's clock.
      ['2026-11-17T11:42:42+08:00', undefined, undefined, 'Canada'],
      ['2026-11-17T09:05:56+08:00', undefined, undefined, undefined],
    ]);
    expect(['Example Town', 'ON', 'Shenzhen GD', 'EXAMPLE TOWN,IL', 'Example Town on'].map(jrtCanadaZone)).toEqual([null, null, null, null, null]);
  });

  it('reads the line’s rows at a Canadian town on that town’s clock, and Canada Post’s copied scans on the platform’s', () => {
    const payload = fixture('track-dhl') as { data: Record<string, unknown>[] }[];
    const record = payload[0]!.data[0]! as { trackDetails: Record<string, string>[] } & Record<string, unknown>;
    const template = record.trackDetails.at(-1)!;
    const row = (track_date: string, track_location: string, track_content: string) => ({ ...template, track_date, track_createdate: '2026-11-22 09:14:33',
      track_location, track_content });
    Object.assign(record, { trackingNumber: 'JRT0000000001MM', consigneeCountry: 'CA' });
    const rows = [
      row('2026-11-20 21:34:00', 'TERREBONNE, CA', 'Item out for delivery'),
      row('2026-11-19 10:10:11', 'CA MONTR AL', 'ITEM ARRIVED'),
      row('2026-11-19 00:44:05', 'CA TORONTO', 'ITEM PROCESSED'),
      row('2026-11-19 13:44:05', 'TORONTO, CA', 'Item processed'),
      row('2026-11-17 15:20:00', 'CA VANCOUVER', 'HAND OVER TO LAST MILE.'),
      row('2026-11-16 05:09:00', 'CN HONG KONG', 'DEPART ORIGIN AIRPORT'),
      row('2026-11-15 02:30:00', 'MISSISSAUGA, CA', 'Shipment picked up by Canada Post'),
    ];
    const read = () => parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-11-22T20:00:00Z'))!.events!
      .map(({ time, time_zone, description, location }) => [time, time_zone, description, location]);
    record.trackDetails = rows;
    // A scan the record holds twice, at the same second on the two clocks, stays as Canada Post writes it.
    expect(read()).toEqual([
      ['2026-11-20T21:34:00+08:00', undefined, 'Item out for delivery', 'TERREBONNE, CA'],
      ['2026-11-19T10:10:11-05:00', 'America/Toronto', 'ITEM ARRIVED', 'CA MONTR AL'],
      ['2026-11-19T13:44:05+08:00', undefined, 'Item processed', 'TORONTO, CA'],
      ['2026-11-17T15:20:00-07:00', 'America/Vancouver', 'HAND OVER TO LAST MILE.', 'CA VANCOUVER'],
      ['2026-11-16T05:09:00+08:00', undefined, 'DEPART ORIGIN AIRPORT', 'CN HONG KONG'],
      ['2026-11-15T02:30:00+08:00', undefined, 'Shipment picked up by Canada Post', 'MISSISSAUGA, CA'],
    ]);
    const scan = (location: string, description: string) => ({ providerCode: '', stage: 'in_transit', description, location });
    expect(sameInstantIdentityPolicy.matches!(scan('TORONTO, CA', 'Item processed'), scan('CA TORONTO', 'ITEM PROCESSED'))).toBe(true);
    expect(sameInstantIdentityPolicy.matches!(scan('MONTREAL, CA', 'Item processed'), scan('CA TORONTO', 'ITEM PROCESSED'))).toBe(false);
    // Without Canada Post in the record, or on a parcel to another country, CA stays California's code.
    record.trackDetails = [row('2026-11-19 10:44:05', 'EXAMPLE TOWN, CA', 'Item processed')];
    expect(parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-11-22T20:00:00Z'))!.events![0]).not.toHaveProperty('time');
    record.consigneeCountry = 'US';
    record.trackDetails = [...record.trackDetails, row('2026-11-15 02:30:00', '', 'Shipment picked up by Canada Post')];
    expect(parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-11-22T20:00:00Z'))!.events![0]).not.toHaveProperty('time');
  });

  it('reads J&T Express Mexico’s rows on the line into Mexico on J&T’s clock in Mexico City', () => {
    const payload = fixture('track-dhl') as { data: Record<string, unknown>[] }[];
    const record = payload[0]!.data[0]! as { trackDetails: Record<string, string>[] } & Record<string, unknown>;
    const template = record.trackDetails.at(-1)!;
    const row = (track_date: string, track_location: string, track_content: string) => ({ ...template, track_date, track_createdate: '2026-11-09 15:21:56',
      track_location, track_content: track_location ? `${track_location}, ${track_content}` : track_content });
    Object.assign(record, { trackingNumber: 'JMX000000000001', consigneeCountry: 'MX' });
    record.trackDetails = [
      row('2026-11-08 00:17:58', 'Centro, Villa Uno, México', '【Villa Uno】Tu envío ha salido de【MEXICO.sc】con destino a【SUR-CENTRO.cedis】'),
      row('2026-11-07 23:57:24', 'Centro, Villa Uno, México', '【Villa Uno】Tu envío ha llegado a【MEXICO.sc】'),
      row('2026-11-07 20:55:34', 'Norte, Villa Dos, México', '【Villa Dos】【CLC-Norte.pdv】?Recolección exitosa!. El mensajero de J&T asignado CLC-NORTE1 recolectó tu envío. Si requieres mayor información, contáctanos al: 5500000000'),
      row('2026-11-07 00:00:00', '', 'Customs clearance in destination country completed'),
      row('2026-11-05 00:00:00', '', 'and the package has been handed over to customs for clearance'),
    ];
    const result = parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-11-09T08:00:00Z'))!;
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: '2026-11-08T00:17:58-06:00' });
    expect(result).not.toHaveProperty('last_update_local');
    expect(result.events?.map(({ time, time_zone, time_zone_basis, location, stage }) => [time, time_zone, time_zone_basis, location, stage])).toEqual([
      // The night's sorting at J&T's centre, on its clock: read on Beijing's, it would fall fourteen hours early.
      ['2026-11-08T00:17:58-06:00', 'America/Mexico_City', 'carrier', 'Centro, Villa Uno, México', 'in_transit'],
      ['2026-11-07T23:57:24-06:00', 'America/Mexico_City', 'carrier', 'Centro, Villa Uno, México', 'in_transit'],
      // J&T's collection of the cleared parcel is no first acceptance.
      ['2026-11-07T20:55:34-06:00', 'America/Mexico_City', 'carrier', 'Norte, Villa Dos, México', 'in_transit'],
      // JRT's own rows stay on the platform's clock, the completed clearance in transit.
      ['2026-11-07T00:00:00+08:00', undefined, undefined, undefined, 'in_transit'],
      ['2026-11-05T00:00:00+08:00', undefined, undefined, undefined, 'customs'],
    ]);
    expect(result.events?.[2]?.description).toBe('【Villa Dos】【CLC-Norte.pdv】?Recolección exitosa!. El mensajero de J&T asignado CLC-NORTE1 recolectó tu envío. Si requieres mayor información, contáctanos al: 5500000000');
  });

  it('places a J&T Express Mexico row in the town its words open with when the site and the colony run into the town', () => {
    const payload = fixture('track-dhl') as { data: Record<string, unknown>[] }[];
    const record = payload[0]!.data[0]! as { trackDetails: Record<string, string>[] } & Record<string, unknown>;
    const template = record.trackDetails.at(-1)!;
    const row = (track_date: string, track_location: string, track_content: string) => ({ ...template, track_date, track_createdate: '2026-11-09 14:33:07',
      track_location, track_content: `${track_location}, ${track_content}` });
    Object.assign(record, { trackingNumber: 'JMX000000000001', consigneeCountry: 'MX' });
    record.trackDetails = [
      row('2026-11-08 00:18:46', 'SITE-Sur.cedisNorteVilla DosNorte', '【Villa Dos】Tu envío ha llegado a【SITE-Sur.cedis】'),
      row('2026-11-07 23:41:09', 'Centro, Villa Uno, México', '【Villa Uno】Tu envío ha llegado a【MEXICO.sc】'),
    ];
    const result = parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-11-09T08:00:00Z'))!;
    expect(result.events?.map(({ time, location, description }) => [time, location, description])).toEqual([
      ['2026-11-08T00:18:46-06:00', 'Villa Dos', '【Villa Dos】Tu envío ha llegado a【SITE-Sur.cedis】'],
      ['2026-11-07T23:41:09-06:00', 'Centro, Villa Uno, México', '【Villa Uno】Tu envío ha llegado a【MEXICO.sc】'],
    ]);
  });

  it('reads J&T Express Mexico’s departures whatever space the raw row carries, and its delivery, on J&T’s clock', () => {
    const payload = fixture('track-dhl') as { data: Record<string, unknown>[] }[];
    const record = payload[0]!.data[0]! as { trackDetails: Record<string, string>[] } & Record<string, unknown>;
    const template = record.trackDetails.at(-1)!;
    const row = (track_date: string, track_location: string, track_content: string) => ({ ...template, track_date, track_createdate: '2026-11-10 06:00:00',
      track_location, track_content: track_location ? `${track_location}, ${track_content}` : track_content });
    Object.assign(record, { trackingNumber: 'JMX000000000001', consigneeCountry: 'MX' });
    record.trackDetails = [
      row('2026-11-09 16:55:41', 'Centro, Villa Tres, México', '【Villa Tres】?Envío entregado! La persona que recibió el envío【】.?Si requieres mayor información, contáctanos al: 5500000000'),
      row('2026-11-09 08:30:30', 'Centro, Villa Tres, México', '【Villa Tres】【SITE-Centro.pdv】El mensajero de J&T Express OTRO1-MLR.pcp está en camino a tu domicilio.'),
      // A space the platform's GBK lost, and a space of another kind.
      row('2026-11-08 18:26:32', 'Centro, Villa Uno, México', '【Villa Uno】Tu?envío ha salido de【MEXICO.sc】con destino a【SITE-Centro.pdv】'),
      row('2026-11-08 13:36:06', 'Norte, Villa Dos, México', '【Villa Dos】Tu envío ha salido de【SITE.pdv】con destino a【MEXICO.sc】'),
      row('2026-11-08 09:33:23', 'Norte, Villa Dos, México', '【Villa Dos】【SITE.pdv】?Recolección exitosa!. El mensajero de J&T asignado OTRO.pcp recolectó tu envío.'),
      row('2026-11-07 00:00:00', '', 'Customs clearance in destination country completed'),
    ];
    const result = parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-11-10T08:00:00Z'))!;
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-11-09T16:55:41-06:00' });
    expect(result.events?.map(({ time, time_zone, stage }) => [time, time_zone, stage])).toEqual([
      ['2026-11-09T16:55:41-06:00', 'America/Mexico_City', 'delivered'],
      ['2026-11-09T08:30:30-06:00', 'America/Mexico_City', 'out_for_delivery'],
      ['2026-11-08T18:26:32-06:00', 'America/Mexico_City', 'in_transit'],
      ['2026-11-08T13:36:06-06:00', 'America/Mexico_City', 'in_transit'],
      ['2026-11-08T09:33:23-06:00', 'America/Mexico_City', 'in_transit'],
      ['2026-11-07T00:00:00+08:00', undefined, 'in_transit'],
    ]);
    expect(result.events?.[2]?.description).toBe('【Villa Uno】Tu envío ha salido de【MEXICO.sc】con destino a【SITE-Centro.pdv】');
    expect(result.events?.[3]?.description).toBe('【Villa Dos】Tu envío ha salido de【SITE.pdv】con destino a【MEXICO.sc】');
    expect(isJrtJtMexicoRow('Centro, Villa Uno, México, 【Villa Uno】Tu?envío ha salido de【MEXICO.sc】con destino a【SITE.pdv】')).toBe(true);
    expect(isJrtJtMexicoRow('?Envío entregado!')).toBe(false);
  });

  it('reads DHL’s rows copied without a place on DHL’s wall clock, in Germany and then at the destination', async () => {
    const readAt = Date.parse('2026-03-15T00:00:00Z');
    const result = dateLocalClocks('jrt', parseJrtTrack(fixture('track-dhl-placeless'), 'UP0000000000000004', readAt)!);
    expect(result).toMatchObject({
      status: 'exception', current_stage: 'failed_attempt', current_stage_source: 'carrier_map',
      last_status_text: 'The shipment could not be delivered. Please find more information here.',
      last_update: '2026-03-12T16:35:00+01:00', destination_country: 'IT', delivery_carrier: 'dhl', delivery_tracking_number: 'CJ000000005DE',
    });
    expect(result).not.toHaveProperty('last_update_local');
    expect(result.events?.map(({ time, local_time, time_zone, time_zone_basis, location, description, stage }) => [
      time, local_time, time_zone, time_zone_basis, location, description, stage,
    ])).toEqual([
      // DHL's rows at the destination, on its clock: DHL's own reply gives the same wall clocks there.
      ['2026-03-12T16:35:00+01:00', '2026-03-12T16:35:00', 'Europe/Rome', 'destination', undefined,
        'The shipment could not be delivered. Please find more information here.', 'failed_attempt'],
      ['2026-03-12T08:21:00+01:00', '2026-03-12T08:21:00', 'Europe/Rome', 'destination', undefined,
        'The shipment is being prepared for delivery in the delivery depot', 'in_transit'],
      ['2026-03-11T20:11:00+01:00', '2026-03-11T20:11:00', 'Europe/Rome', 'destination', undefined,
        'The shipment has been processed in the parcel center', 'in_transit'],
      ['2026-03-11T20:10:00+01:00', '2026-03-11T20:10:00', 'Europe/Rome', 'destination', undefined,
        'The shipment has arrived at the parcel center.', 'in_transit'],
      // DHL's rows in Germany, on its German clock.
      ['2026-03-10T09:14:00+01:00', '2026-03-10T09:14:00', 'Europe/Berlin', 'carrier', undefined,
        'The shipment will be transported to the destination country/destination area and, from there, handed over to the delivery organization.', 'in_transit'],
      ['2026-03-10T09:09:00+01:00', '2026-03-10T09:09:00', 'Europe/Berlin', 'carrier', undefined,
        'The international shipment has been processed in the export parcel center', 'in_transit'],
      ['2026-03-09T02:16:00+01:00', '2026-03-09T02:16:00', 'Europe/Berlin', 'carrier', undefined,
        'The international shipment has been processed in the parcel center of origin', 'in_transit'],
      // JRT's own rows stay on the platform's clock.
      ['2026-03-08T14:12:52+08:00', undefined, undefined, undefined, undefined, 'Delivery to final service provider', 'in_transit'],
      ['2026-03-08T12:12:43+08:00', undefined, undefined, undefined, undefined, 'In transit to final service provider', 'in_transit'],
      ['2026-03-08T09:12:00+08:00', undefined, undefined, undefined, undefined, 'Customs clearance completed', 'in_transit'],
      ['2026-03-07T08:11:01+08:00', undefined, undefined, undefined, undefined, 'Arrived at customs clearance warehouse', 'customs'],
      ['2026-03-06T23:28:48+08:00', undefined, undefined, undefined, undefined, 'Arrived at Destinated Airport', 'in_transit'],
      ['2026-03-05T23:12:32+08:00', undefined, undefined, undefined, undefined, 'The flight has taken off', 'in_transit'],
      ['2026-03-04T18:30:57+08:00', undefined, undefined, undefined, undefined, 'Estimated arrival date is March 6th', 'in_transit'],
      ['2026-03-04T18:30:47+08:00', undefined, undefined, undefined, undefined, 'Estimated departure is March 5th', 'in_transit'],
      ['2026-03-03T04:54:17+08:00', undefined, undefined, undefined, 'CN', 'Cargo handed over to the airline', 'in_transit'],
      ['2026-03-03T03:54:53+08:00', undefined, undefined, undefined, 'CN', 'Domestic customs clearance completed', 'in_transit'],
      ['2026-03-03T03:54:17+08:00', undefined, undefined, undefined, 'CN', 'Package has been packed and delivered to airport', 'in_transit'],
      ['2026-03-02T12:15:00+01:00', '2026-03-02T12:15:00', 'Europe/Berlin', 'carrier', undefined,
        'The instruction data for this shipment have been provided by the sender to DHL electronically', 'registered'],
      ['2026-03-01T18:37:40+08:00', undefined, undefined, undefined, undefined, 'The electronic cargo information has been received', 'registered'],
    ]);
    // DHL's absent-recipient sentence in the same place is read on the destination's clock too, not Beijing's.
    const absentPayload = fixture('track-dhl-placeless') as { data: Record<string, unknown>[] }[];
    const absentRound = 'The recipient was not present. Please find more information&lt;a href=https://www.example.com/help/status.html#not-delivered&gt; here.&lt;/a&gt;';
    const record = absentPayload[0]!.data[0]!;
    record.trackContent = absentRound;
    (record.trackDetails as Record<string, unknown>[])[0]!.track_content = absentRound;
    expect(dateLocalClocks('jrt', parseJrtTrack(absentPayload, 'UP0000000000000004', readAt)!).events?.[0]).toMatchObject({
      time: '2026-03-12T16:35:00+01:00', time_zone: 'Europe/Rome', time_zone_basis: 'destination',
      description: 'The recipient was not present. Please find more information here.', stage: 'failed_attempt' });
    // A destination on another clock than DHL's German one dates it there.
    record.consigneeCountry = 'GR';
    expect(parseJrtTrack(absentPayload, 'UP0000000000000004', readAt)!.events?.[0]).toMatchObject({
      time: '2026-03-12T16:35:00+02:00', time_zone: 'Europe/Athens', time_zone_basis: 'destination', stage: 'failed_attempt' });
    // The adapter dates them the same way, and a destination on another clock takes its own.
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('track-dhl-placeless')));
    await expect(adapter(environment(fetcher)).track({ number: 'UP0000000000000004' })).resolves
      .toMatchObject({ last_update: '2026-03-12T16:35:00+01:00', events: expect.arrayContaining([result.events![0]]) });
    const payload = fixture('track-dhl-placeless') as { data: Record<string, unknown>[] }[];
    payload[0]!.data[0]!.consigneeCountry = 'GR';
    const greek = parseJrtTrack(payload, 'UP0000000000000004', readAt)!;
    expect(greek.events?.slice(0, 5).map(({ time, time_zone }) => [time, time_zone])).toEqual([
      ['2026-03-12T16:35:00+02:00', 'Europe/Athens'], ['2026-03-12T08:21:00+02:00', 'Europe/Athens'],
      ['2026-03-11T20:11:00+02:00', 'Europe/Athens'], ['2026-03-11T20:10:00+02:00', 'Europe/Athens'],
      ['2026-03-10T09:14:00+01:00', 'Europe/Berlin'],
    ]);
  });

  it('reads DHL’s rows with a town on that town’s clock, and those beside a country’s code as without a place', () => {
    const payload = fixture('track-dhl') as { data: { consigneeCountry: string, trackDetails: Record<string, string>[] }[] }[];
    const record = payload[0]!.data[0]!;
    const rows = record.trackDetails;
    const at = (content: string) => rows.find(({ track_content }) => track_content === content)!;
    record.consigneeCountry = 'PL';
    at('the shipment has been processed in the parcel center of origin').track_location = 'hagen';
    at('loaded to movement / tour vehicle').track_location = 'poznan';
    at('unloaded from movement / tour vehicle').track_location = 'pl';
    const handover = at('the instruction data for this shipment have been provided by the sender to dhl electronically');
    rows.splice(rows.indexOf(handover), 0, { ...handover, track_content: 'shipment in transit to dhl', track_date: '2026-03-05 07:11:55', track_createdate: '2026-03-05 07:11:55', track_location: 'de' });
    const result = parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-03-15T00:00:00Z'))!;
    const dated = (content: string) => result.events?.filter(({ description }) => description === content)
      .map(({ time, time_zone, time_zone_basis }) => [time, time_zone, time_zone_basis]);
    // A parcel centre's scan in Germany, on Germany's clock, not on the platform's.
    expect(dated('the shipment has been processed in the parcel center of origin')).toEqual([['2026-03-12T16:05:27+01:00', 'Europe/Berlin', 'place']]);
    expect(dated('loaded to movement / tour vehicle')).toEqual([['2026-03-14T16:11:00+01:00', 'Europe/Warsaw', 'place']]);
    expect(dated('unloaded from movement / tour vehicle')).toEqual([['2026-03-14T16:10:00+01:00', 'Europe/Warsaw', 'destination']]);
    // The country's code is the destination's on every row, so it is no place.
    expect(result.events?.find(({ description }) => description === 'unloaded from movement / tour vehicle')).not.toHaveProperty('location');
    expect(result.events?.find(({ description }) => description === 'loaded to movement / tour vehicle')?.location).toBe('poznan');
    // The label's data, beside the destination's code, comes from Germany.
    expect(dated('the instruction data for this shipment have been provided by the sender to dhl electronically'))
      .toEqual([['2026-03-04T10:01:11+01:00', 'Europe/Berlin', 'carrier']]);
    // So does DHL's transport to DHL, its sentence shortened, which DHL Germany dates on its clock.
    expect(dated('shipment in transit to dhl')).toEqual([['2026-03-05T07:11:55+01:00', 'Europe/Berlin', 'carrier']]);
    expect(result.events?.find(({ description }) => description === 'shipment in transit to dhl')).not.toHaveProperty('location');
    // A row stored beside the code, in either case, is taken over by the same row without it.
    const scan = (location: string, description = 'unloaded from movement / tour vehicle') => ({ providerCode: '', stage: 'in_transit', description, location });
    for (const stored of ['PL', 'pl']) expect(sameInstantIdentityPolicy.matches!(scan(''), scan(stored)), stored).toBe(true);
    expect(sameInstantIdentityPolicy.matches!(scan(''), scan('poznan'))).toBe(false);
    expect(sameInstantIdentityPolicy.matches!(scan('', 'Goods leave the operation center'), scan('PL', 'Goods leave the operation center'))).toBe(false);
    // JRT's own rows at a town stay on the platform's clock.
    expect(dated('Goods leave the operation center')).toEqual([['2026-03-04T09:40:08+08:00', undefined, undefined]]);
  });

  it('reads DHL’s pickup, sort and loading in Germany on Germany’s clock on the line to Ireland', () => {
    const payload = fixture('track-dhl') as { data: { consigneeCountry: string, trackDetails: Record<string, string>[] }[] }[];
    const record = payload[0]!.data[0]!;
    const rows = record.trackDetails;
    record.consigneeCountry = 'IE';
    const row = (date: string, content: string, location = 'ie') => ({ ...rows[0]!, track_content: content, track_createdate: date, track_date: date, track_location: location });
    const origin = rows.findIndex(({ track_content }) => track_content === 'the shipment has been processed in the parcel center of origin');
    rows.splice(origin + 1, 0, row('2026-03-12 16:05:26', 'pick-up was successful.'));
    rows.splice(origin, 0, row('2026-03-12 23:43:02', 'loaded to movement / tour vehicle'), row('2026-03-12 22:51:21', 'sorted'),
      row('2026-03-12 22:51:20', 'the shipment has been processed in the destination parcel center'));
    const result = parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-03-15T00:00:00Z'))!;
    // DHL's own rows of the same scans are an hour before Ireland's reading of these wall clocks.
    expect(result.events?.slice(0, 7).map(({ time, description }) => [time, description])).toEqual([
      ['2026-03-14T16:11:00+00:00', 'loaded to movement / tour vehicle'],
      ['2026-03-14T16:10:00+00:00', 'unloaded from movement / tour vehicle'],
      ['2026-03-12T23:43:02+01:00', 'loaded to movement / tour vehicle'],
      ['2026-03-12T22:51:21+01:00', 'sorted'],
      ['2026-03-12T22:51:20+01:00', 'the shipment has been processed in the destination parcel center'],
      ['2026-03-12T16:05:27+01:00', 'the shipment has been processed in the parcel center of origin'],
      ['2026-03-12T16:05:26+01:00', 'pick-up was successful.'],
    ]);
  });

  it('reads DHL’s return as under way until the delivery back to the sender', () => {
    const payload = fixture('track-dhl') as { data: { trackDetails: Record<string, string>[] }[] }[];
    const rows = payload[0]!.data[0]!.trackDetails;
    const row = (date: string, content: string) => ({ ...rows[0]!, track_content: content, track_createdate: date, track_date: date });
    rows.unshift(
      row('2026-03-14 18:00:00', 'returned shipment has been received by processing center'),
      row('2026-03-14 17:30:00', 'the shipment has been successfully delivered'),
      row('2026-03-14 17:00:00', 'loaded to movement / tour vehicle(return to sender)'),
      row('2026-03-14 16:50:00', 'the shipment has been processed in the destination parcel center'),
      row('2026-03-14 16:40:00', 'shipment will be returned to origin-not ordered'),
      row('2026-03-14 16:30:00', 'held for consignee collection'),
      row('2026-03-14 16:20:00', 'not delivered-consignee could not be reached'),
    );
    const result = parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-03-15T00:00:00Z'))!;
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map' });
    expect(result.events?.slice(0, 8).map(({ stage }) => stage)).toEqual(['returned', 'returned', 'exception', 'exception',
      'exception', 'ready_for_pickup', 'failed_attempt', 'in_transit']);
    expect(withReturnStates(result).events!.slice(1, 6).map((event) => event.return_state)).toEqual([undefined, 'under_way', 'under_way', 'under_way', undefined]);
    // Delivered hours after the return is announced, with no move between, the parcel went to its recipient after all.
    rows.splice(0, 7, row('2026-03-14 19:20:00', 'the shipment has been successfully delivered'),
      row('2026-03-14 16:40:00', 'shipment will be returned to origin-not ordered'), row('2026-03-14 16:20:00', 'not delivered-consignee could not be reached'));
    const taken = parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-03-15T00:00:00Z'))!;
    expect(taken).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(taken.events?.slice(0, 3).map(({ stage }) => stage)).toEqual(['delivered', 'exception', 'failed_attempt']);
    // Days later, it is the sender's.
    rows.splice(0, 3, row('2026-03-14 19:20:00', 'the shipment has been successfully delivered'),
      row('2026-03-12 16:40:00', 'shipment will be returned to origin-not ordered'), row('2026-03-12 16:20:00', 'not delivered-consignee could not be reached'));
    expect(parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-03-15T00:00:00Z'))!.current_stage).toBe('returned');
    // A return the shared wording rules read alone starts no return leg.
    rows.splice(0, 3, row('2026-03-14 17:30:00', 'the shipment has been successfully delivered'),
      row('2026-03-14 16:40:00', 'shipment returned to sender'));
    const worded = parseJrtTrack(payload, UP_REFERENCE, Date.parse('2026-03-15T00:00:00Z'))!;
    expect(worded.events?.slice(0, 2).map(({ stage, stage_source }) => [stage, stage_source]))
      .toEqual([['delivered', 'carrier_map'], ['returned', 'wording:language']]);
  });

  it('offers a UP reference to recognition, which asks the tracker', async () => {
    expect(detectCarrierMatch(UP_REFERENCE)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['jrt'] });
    expect(recognitionCandidates(UP_REFERENCE).map(({ carrier }) => carrier)).toEqual(['jrt']);
    expect(detectCarrierMatch('UP000000000000002').candidates).not.toContain('jrt');
    // A shipper's reference can end in P and one digit; the tracker holds it whole.
    expect(detectCarrierMatch(`${UP_REFERENCE}P1`)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['jrt'] });
    for (const other of [`${UP_REFERENCE}P`, `${UP_REFERENCE}P12`, `${UP_REFERENCE}Q1`]) expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('jrt');
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('track-dhl')))
      .mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).recognize!(UP_REFERENCE)).resolves.toMatchObject({ known: true });
    await expect(adapter(environment(fetcher)).recognize!('NOTFOUND000003')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('asks about its own number copied without its letters with them in front', async () => {
    const own = page('page-registered').replaceAll('JRT0000000000ZZ', 'JRT0000000002MM');
    const service = () => vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(own));
    const fetcher = service();
    await expect(adapter(environment(fetcher)).track({ number: '0000000002mm' })).resolves
      .toMatchObject({ current_stage: 'registered', canonical_tracking_number: 'JRT0000000002MM' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${JRT_ORIGIN}/selectTrack.htm?documentCode=JRT0000000002MM`);
    await expect(adapter(environment(service())).recognize!('0000000002MM')).resolves.toMatchObject({ known: true });
  });

  it('maps every wording it lists as a whole phrase, whatever day the airport row books', () => {
    for (const entry of statuses.entries) {
      for (const wording of 'english' in entry && entry.english ? [entry.wording, entry.english] : [entry.wording]) {
        expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(entry.stage ?? undefined);
      }
    }
    const answer = (description: string) => statusMapAnswer({ carrier: 'jrt', providerCode: null, description });
    // A flight booked, expected or delayed, before it flies, is a notice that keeps the stage of the scan before it.
    const notice = { kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) };
    for (const entry of statuses.entries.filter((listed) => listed.stage === null)) {
      for (const wording of 'english' in entry && entry.english ? [entry.wording, entry.english] : [entry.wording]) {
        expect(answer(wording), wording).toEqual(notice);
        expect(isJrtFlightNotice(normalizeStatusWording(wording)), wording).toBe(true);
      }
    }
    expect(answer('货物已交机场,预计18号的航班 Goods delivered to airport, scheduled on flight of the 18th')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('航司官网更新预计1.5航班')).toEqual(notice);
    expect(answer('Flight is expected to take off on September 11')).toEqual(notice);
    expect(answer('Flight is expected to take off on November?3')).toEqual(notice);
    expect(answer('Flight is expected to depart on May 3')).toEqual(notice);
    expect(answer('The flight is expected to depart on 10.27 and land on 10.28')).toEqual(notice);
    expect(answer('The flight is expected to depart on 11.17')).toEqual(notice);
    expect(answer('The flight has departed and is expected to 1.3 land')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // A delayed connecting flight names its landing day the same way, a forecast too.
    expect(answer('Sorry, the second flight has been delayed and is expected to 11.12 land')).toEqual(notice);
    expect(answer('报关已放行等待3号航班起飞 Customs released,Awaiting departure on flight of the 3rd')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('10/22号航班')).toEqual(notice);
    // The staff type the day in another layout from one week to the next: each row reads alike in all of them.
    for (const day of ['12.23', '1.3', '12/23', '12-23', '12月23', '2026/12/23', '2026-12-23']) {
      for (const row of [`预计${day}号航班飞`, `${day}号航班`, `航司官网更新预计${day}航班`, `预计${day}航班/Scheduled flight on December 23rd`,
        `The flight is expected to depart on ${day} and land on ${day}`, `Sorry, the second flight has been delayed and is expected to ${day} land`,
        `航班延误，预计${day}号飞出 Flight delayed, estimated departure on Dec 23.`]) expect(answer(row), row).toEqual(notice);
      for (const row of [`货物到达口岸，预计${day}号航班起飞`, `已清关放行，预计${day}号交仓`, `The flight has departed and is expected to ${day} land`,
        `货物已交机场,预计${day}号的航班 Goods delivered to airport, scheduled on flight of the 23rd`,
        `报关已放行等待${day}号航班起飞 Customs released,Awaiting departure on flight of the 23rd`]) expect(answer(row), row).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // UPS's access point note moves nothing.
    expect(answer('等待递送至 UPS Access Point? 地点。')).toEqual({ kind: 'mapped', stage: 'pending' });
    // iMile's sentence on the line into Italy, relayed after its step label, reads as iMile's own map reads it.
    expect(answer('Received, 【Sample center】Your order has been received.')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // A delayed flight names its new day in both halves.
    expect(answer('航班延误，预计12/3号飞出 Flight delayed, estimated departure on Dec 3.')).toEqual(notice);
    expect(answer('航班延误，预计11/21号飞出 Flight delayed, estimated departure on November 21st')).toEqual(notice);
    expect(answer('航班延误，预计10/24号飞出 Flight delayed, estimated departure on Oct.24.')).toEqual(notice);
    // So does a cancelled cargo flight, naming the day of the flight the goods are moved to.
    expect(answer('货机故障临时取消，航班延误至1/5补运，给您带来不便，敬请谅解！The cargo flight was temporarily cancelled due to aircraft malfunction. Shipment will be rescheduled for transport on 1/5. We apologize for any inconvenience caused!')).toEqual(notice);
    expect(answer('货机故障临时取消，航班延误至1/5补运，给您带来不便，敬请谅解！The cargo flight was temporarily cancelled due to aircraft malfunction. Shipment will be rescheduled for transport on 1/5.')).toEqual({ kind: 'unknown' });
    // The airport row that waits for the booked flight names its day in both halves.
    expect(answer('货物已交机场,等待23号的航班起飞 Goods have been delivered to the airport, pending departure on the flight on the 23rd.'))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('货物已交机场,等待3号航班起飞 Goods have been delivered to the airport, pending departure on the flight on the 3rd.'))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // DHL's sorting scan, as JRT copies it, is one of DHL's rows, on DHL's clock.
    expect(answer('sorted')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(isJrtDhlRow('sorted')).toBe(true);
    expect(isJrtDhlRow('sorted at the airport')).toBe(false);
    // Another of its texts is one in lower case beside a place in lower case; JRT's own rows are not.
    expect(isJrtDhlRow('repacked', 'münchen')).toBe(true);
    expect(isJrtDhlRow('in facility', 'it')).toBe(true);
    expect(isJrtDhlRow('repacked')).toBe(false);
    expect(isJrtDhlRow('Arrived at the airline, flight departed', 'shanghai')).toBe(false);
    // DHL's row on the way to it, in DHL's own case, is DHL's too.
    expect(answer('The shipment is in transit to DHL')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(isJrtDhlRow('The shipment is in transit to DHL')).toBe(true);
    // DHL's round that found no such address, and the return it starts, on DHL's clock.
    expect(answer('not delivered-bad address')).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(answer('shipment will be returned to origin-bad address')).toEqual({ kind: 'mapped', stage: 'exception' });
    expect(isJrtDhlRow('not delivered-bad address')).toBe(true);
    // The recipient's preferred location is DHL's note at the destination, on its clock there: it moves nothing.
    const preferred = 'A preferred location was designated as a reception option for this shipment.';
    expect(answer(preferred)).toEqual({ kind: 'mapped', stage: 'pending' });
    expect(isJrtDhlRow(preferred)).toBe(true);
    expect(isJrtDhlGermanRow(preferred)).toBe(false);
    // DHL's round that found no one, copied to the minute without a place, is DHL's too: the same sentence comes with
    // the destination's country on its clock there, beside DHL's other rows.
    const absent = 'The recipient was not present. Please find more information here.';
    expect(answer(absent)).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(isJrtDhlRow(absent)).toBe(true);
    expect(isJrtDhlRow('The recipient could not be found at the address on the shipment.')).toBe(true);
    // The recipient's choice of another address names it; DHL's note at the destination, on its clock there, that moves nothing.
    const address = 'The recipient has selected a new one-time delivery address: Example Street 1, 99999 Sample';
    expect(answer(address)).toEqual({ kind: 'mapped', stage: 'pending' });
    expect(isJrtDhlRow(address)).toBe(true);
    expect(isJrtDhlGermanRow(address)).toBe(false);
    expect(isJrtDhlGermanRow(absent)).toBe(false);
    // A hand-over to the delivering carrier, not a delivery.
    expect(answer('已交服务商 Delivered to service provider')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // DHL's row for the parcel on its way to it, as JRT copies it in lower case.
    expect(answer('shipment in transit to dhl')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The bilingual row of a booked flight reads alike whatever its day.
    expect(answer('预计10.29航班/Flight scheduled for October 29th')).toEqual(notice);
    expect(answer('预计11.3航班/Flight scheduled for November 3rd')).toEqual(notice);
    expect(answer('预计11.21航班/Scheduled flight on November 21st')).toEqual(notice);
    // The US partner's scans while USPS waits for the item: the pickup accepts it, the rest carry it on.
    expect(answer('Picked Up By Shipping Partner, USPS Awaiting Item')).toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(answer('Arrived Shipping Partner Facility, USPS Awaiting Item')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('Departed Shipping Partner Facility, USPS Awaiting Item')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // USPS's status with its sentence, whatever time, day and town it names.
    expect(answer('Departed Shipping Partner Facility -> Your item departed a shipping partner facility at 3:14 am on November 9, 2026 in EXAMPLE, IL. A delivery date will be available when USPS receives the package.'))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // USPS's own scans once it has the parcel, alone or with the sentence, and its round with a delivery window.
    expect(answer('Accepted at USPS Facility')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('Arrived at USPS Facility -> Your item arrived at our USPS facility in EXAMPLE IL DISTRIBUTION CENTER on November 4, 2026 at 6:18 pm.'))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('Arrived at Post Office')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('Out for Delivery, Expected Delivery by 9:00pm')).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(answer('Out for Delivery, Expected Delivery Between 10:00am and 2:00pm -> Your item is out for delivery on November 7, 2026 at 10:10 am in EXAMPLE, NH.'))
      .toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(answer('Delivered, In/At Mailbox -> Your item was delivered in or at the mailbox at 12:09 pm on November 7, 2026 in EXAMPLE, NH.'))
      .toEqual({ kind: 'mapped', stage: 'delivered' });
    // On the line into Europe: the order data sent to DPD, the landing with the clearance under way, the cargo
    // collected at the airport, worded as a delivery, the completed clearance and the hand-over to the delivering carrier.
    expect(answer('Order information has been transmitted to DPD.')).toEqual({ kind: 'mapped', stage: 'registered' });
    expect(answer('航班已到达,清关拆板中 The flight has arrived, customs clearance and unpacking are underway'))
      .toEqual({ kind: 'mapped', stage: 'customs' });
    expect(answer('目的港已提货 Delivery has been made at the destination port')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('货物已清关完成，Import customs clearance complete')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('包裹交接给本地物流商处理，Received by local delivery company')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('包裹交接给本地物流商处理/Received by local delivery company')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The label's data passed to FedEx, in Chinese beside its English row.
    expect(answer('货件信息已发送给 FedEx')).toEqual({ kind: 'mapped', stage: 'registered' });
    expect(answer('Parcel handed to DPD')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The delivering company's depot, then its round, worded "out of delivery".
    expect(answer('At delivery centre')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('Out of delivery')).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    // The sender still preparing the parcel, and the port of departure after the export clearance.
    expect(answer('Your package is being prepared by the sender and will be handed over to us soon')).toEqual({ kind: 'mapped', stage: 'registered' });
    expect(answer('Arrived At The Port Of Origin')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The road line's row that names only the region of Russia the parcel reached, shown in English.
    expect(answer('俄罗斯下诺夫哥德洲')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(jrtEnglish(null, normalizeStatusWording('俄罗斯下诺夫哥德洲'))).toBe('Nizhny Novgorod region, Russia');
    // The landing on the line into Canada, with the import clearance under way, shown in English.
    expect(answer('落地清关中')).toEqual({ kind: 'mapped', stage: 'customs' });
    expect(jrtEnglish(null, normalizeStatusWording('落地清关中'))).toBe('Landed, customs clearance in progress');
    // The road into Hong Kong after the operation centre, shown in English.
    expect(answer('过港中')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(jrtEnglish(null, normalizeStatusWording('过港中'))).toBe('Crossing to Hong Kong');
    // Cleared at the destination, waiting for the delivering carrier.
    expect(answer('Ready for transit to last mile operator')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('预计配载航班11月11日,Expected flight on November 11th')).toEqual(notice);
    expect(answer('预计配载航班12月2日，Expected flight on December 2nd')).toEqual(notice);
    expect(answer('Expected flight on Nov. 20th')).toEqual(notice);
    expect(answer('Expected flight on December 2nd')).toEqual(notice);
    // Its wording with the day as month-day and by the month's name, the outer bracket left open or closed.
    expect(answer('预计配载11-26航班（Estimated flight departure time (ETD:November 26)')).toEqual(notice);
    expect(answer('预计配载1-3航班（Estimated flight departure time (ETD:January 3)）')).toEqual(notice);
    // Its English half alone, a space before the bracket closes.
    expect(answer('Estimated flight departure time (ETD:December 5 )')).toEqual(notice);
    expect(answer('Estimated flight departure time (ETD:November 12 )')).toEqual(notice);
    // GOFO's rows on the line into the United States, with their kind code or without, and its delivery with its support line.
    for (const [code, description, stage] of [['200', 'Loaded on Vehicle', 'in_transit'], ['202', 'Arrived at GOFO Regional Hub', 'in_transit'], ['201', 'Departed GOFO Regional Hub', 'in_transit'],
      ['201', 'Arrived at GOFO Delivery Station', 'in_transit'], ['205', 'Delivered, Door/Yard.', 'delivered'],
      ['205', 'Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact GOFO at 1-800-555-0100', 'delivered'],
      ['205', 'Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact GOFO at 1-80', 'delivered']] as const) {
      for (const providerCode of [code, null]) expect(statusMapAnswer({ carrier: 'jrt', providerCode, description }), description).toEqual({ kind: 'mapped', stage });
    }
    expect(answer('Delivered, Door/Yard. For Delivery Issues')).toEqual({ kind: 'unknown' });
    // The way to the airport of departure and the arrival there, shown in English.
    expect(answer('货物发往机场')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('货物到达机场')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(jrtEnglish(null, normalizeStatusWording('货物到达机场'))).toBe('Goods arrived at the airport');
    expect(jrtEnglish(null, normalizeStatusWording('货物发往机场'))).toBe('Goods sent to the airport');
    // The goods sent on to another place it names: a movement, so a flight forecast after it keeps the parcel in transit.
    for (const description of ['货物发往示例港', '货物发往样例']) {
      expect(answer(description), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(answer('货物发往')).not.toEqual({ kind: 'mapped', stage: 'in_transit' });
    // On the road line to Europe, the entry into the European Union, whatever country and town it names; shown as written.
    for (const description of ['已入欧盟，示例国样例', '已入欧盟,示例']) {
      expect(answer(description), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(jrtEnglish(null, normalizeStatusWording(description)), description).toBeUndefined();
    }
    // Before that, the queue at the Latvian border, whatever the truck's number in it and the days it expects to wait, in English.
    for (const [description, english] of [
      ['拉脱维亚边境，排队待进入欧盟，目前排12号，因国外圣诞节假期，预计需排队2--3天',
        ', number 12 in the queue, a wait of 2 to 3 days expected with the Christmas holidays abroad'],
      ['拉脱维亚边境，排队待进入欧盟，目前排3号，预计需排队1天', ', number 3 in the queue, a wait of 1 day expected'],
      ['拉脱维亚边境,排队待进入欧盟', ''],
    ] as const) {
      expect(answer(description), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(jrtEnglish(null, normalizeStatusWording(description)), description).toBe(`At the Latvian border, queuing to enter the European Union${english}`);
    }
    // Before that, a row naming only the town in Kazakhstan the parcel reached, whatever town; shown as written.
    for (const description of ['哈萨克斯坦示例', '哈萨克斯坦样例市']) {
      expect(answer(description), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(jrtEnglish(null, normalizeStatusWording(description)), description).toBeUndefined();
    }
    expect(answer('哈萨克斯坦')).not.toEqual({ kind: 'mapped', stage: 'in_transit' });
    // So does a row naming only the region of Russia or Belarus, whatever region; one the map lists keeps its English name.
    for (const [description, english] of [['俄罗斯样例州', undefined], ['俄罗斯样例共和国', undefined], ['白俄罗斯样例州', undefined],
      ['俄罗斯莫斯科州', 'Moscow region, Russia'], ['白俄罗斯维捷布斯克州', 'Vitebsk region, Belarus']] as const) {
      expect(answer(description), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(jrtEnglish(null, normalizeStatusWording(description)), description).toBe(english);
    }
    for (const description of ['俄罗斯', '俄罗斯海关清关州', '俄罗斯样例州已签收']) {
      expect(answer(description), description).not.toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // The destination's customs release reads alike whatever day it expects the hand-over to the warehouse.
    // InPost's steps on the line into Poland, each its label then its sentence.
    for (const [description, stage] of [
      ['Parcel in the warehouse., Your parcel has been received at one of our logistics centres, from where it soon will continue its journey.', 'in_transit'],
      ['On the road., Your parcel is on its way to the next intermediate hub.', 'in_transit'],
      ['In delivery., The parcel is already on the last stage of its journey - it has been handed over to a courier for delivery to the indicated address.', 'out_for_delivery'],
    ] as const) expect(answer(description), description).toEqual({ kind: 'mapped', stage });
    for (const description of ['已清关放行，预计11/27号交仓', '已清关放行,预计12/3号交仓']) {
      expect(answer(description), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(jrtEnglish(null, normalizeStatusWording(description)), description).toBe('Customs released, hand-over to the warehouse expected');
    }
    // CTT Express's round on the line into Spain, in CTT's words.
    expect(answer('En reparto, Tu envío se entregará hoy')).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(answer('Departed from Port of Origin')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // On the line into Canada the hand-over to the delivering courier, which it names, is no delivery round.
    expect(answer('Your parcel has been released by customs')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('Your package has been handed over to the courier Example')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('Your package has been handed over to the courier Sample Express')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('Parcel received by UniUni')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // On the line into Latin America the booked flight and the flight name the destination and the day.
    expect(answer('Se espera que el vuelo salga hacia Perú el 12 de diciembre')).toEqual(notice);
    expect(answer('The flight is en route to the airport in Colombia')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('During transportation to Spain')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('During transportation to Portugal')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('航班已起飞,the flight has taken off from the origin')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // FedEx's hold at the recipient's request, while the parcel still travels.
    expect(answer('Delivery option requested, Hold request received - check back later for shipment status'))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // Landed, the parcel is still the flight's, until the next row says customs has it.
    expect(answer('The flight has landed, and the package is ready to be handed over to customs for clearance.')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('and the package has been handed over to customs for clearance')).toEqual({ kind: 'mapped', stage: 'customs' });
    // DHL's arrival in the destination country, its import parcel centre's departure and its round, as DHL's own map reads them.
    expect(answer('The shipment has arrived in the destination country/destination area.')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('The shipment has left the import parcel center in the destination country/destination area.')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('The shipment has been loaded onto the delivery vehicle')).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    // The destination's clearance under way, and completed, which lets the parcel go on.
    expect(answer('Customs clearance in destination country')).toEqual({ kind: 'mapped', stage: 'customs' });
    expect(answer('Customs clearance in destination country completed')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('货物已清关完成/Import customs clearance complete')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The slow pickup at the destination airport is still the wait there for the pickup and the clearance, not a step back.
    for (const description of ['理货较慢，导致提货缓慢，已催促尽快处理 Slow cargo sorting has resulted in delayed pickup. We have followed up for prompt handling.',
      'Slow cargo sorting has resulted in delayed pickup. We have followed up for prompt handling.']) {
      expect(answer(description), description).toEqual({ kind: 'mapped', stage: 'customs' });
    }
    // A departure put off over the holidays, between the clearance and the last mile.
    expect(answer('The shipment departure has been delayed because of public holidays in the destination country.'))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The rows at the port of departure read alike whatever day, with its year or as month.day, they book: the arrival
    // at the port moves the parcel, the flight booked alone is a notice.
    for (const description of ['货物到达口岸，预计2026/11/17号航班起飞', '货物到达口岸,预计2027/1/3号航班起飞']) {
      expect(answer(description), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    for (const description of ['预计11.11号航班飞', '预计1.3号航班飞', '预计12.1号航班']) expect(answer(description), description).toEqual(notice);
    expect(jrtEnglish(null, normalizeStatusWording('预计11.11号航班飞'))).toBe('Booked on a flight');
    expect(jrtEnglish(null, normalizeStatusWording('预计12.1号航班'))).toBe('Booked on a flight');
    expect(jrtEnglish(null, normalizeStatusWording('分拣包裹已出库'))).toBe('Sorted parcel has left the warehouse');
    // J&T Express Mexico's rows read alike whatever their towns, sites, courier and phone; its collection after the
    // clearance is no first acceptance, with its "¡" or the "?" the platform's GBK leaves of it.
    for (const description of ['【Villa Uno】Tu envío ha salido de【SITE.pdv】con destino a【MEXICO.sc】', '【Villa Uno】Tu envío ha llegado a【MEXICO.sc】',
      '【Villa Dos】【CLC-Norte.pdv】?Recolección exitosa!. El mensajero de J&T asignado CLC-NORTE1 recolectó tu envío. Si requieres mayor información, contáctanos al: 5500000000',
      '【Villa Dos】【CLC-Norte.pdv】¡Recolección exitosa!. El mensajero de J&T asignado OTRO.pcp recolectó tu envío.']) {
      expect(answer(description), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(isJrtJtMexicoRow(description), description).toBe(true);
    }
    expect(isJrtJtMexicoRow('Tu envío ha llegado')).toBe(false);
    // Its courier on the way to the recipient's home reads alike whatever the town, the site, the courier and the phone.
    for (const description of [
      '【Villa Uno】【SITE-Sur.pdv】El mensajero de J&T Express OTRO1-DPA.pcp está en camino a tu domicilio. Si requieres mayor información, contáctanos al 5500000000',
      '【Villa Dos】【CLC-Norte.pdv】El mensajero de J&T Express CLC-NORTE1 está en camino a tu domicilio.']) {
      expect(answer(description), description).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
      expect(isJrtJtMexicoRow(description), description).toBe(true);
    }
    // So is the hand-over to FedEx after the clearance, and the warehouse's receipt before it: neither is an acceptance.
    for (const description of ['It has been handed over to the service provider.',
      'The cargo has been picked up and arrived at the warehouse，awaiting outbound shipment', 'Arrived at FedEx hub', 'Departed FedEx hub', 'On the way']) {
      expect(answer(description), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // FedEx's round, in English and in Chinese at the same clock.
    for (const description of ['On FedEx vehicle for delivery', '已装上 FedEx 车辆等待递送']) {
      expect(answer(description), description).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    }
    for (const description of [
      '已交服务商',
      '货物已交机场,预计18号的航班',
      '货物已交机场,预计18号的航班 Goods delivered to airport, scheduled on flight of the 18th CA000',
      '货物已交机场,预计号的航班 Goods delivered to airport, scheduled on flight of the th',
      'loaded to movement / tour vehicle again',
      'The flight is expected to depart on soon and land on 10.27',
      'The flight is expected to depart on soon',
      'Flight is expected to depart on soon',
      '10/22号航班 CA000',
      '预计号航班飞',
      '货物到达口岸，预计2026/11/17号航班起飞 CA000',
      'Se espera que el vuelo salga hacia México',
    ]) expect(answer(description), description).toEqual({ kind: 'unknown' });
  });

  it('shows the English half of a row written in both languages, mapped as the whole row, and the English of its Chinese-only rows', () => {
    const answer = (description: string) => statusMapAnswer({ carrier: 'jrt', providerCode: null, description });
    const notice = { kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) };
    for (const [row, half, expected] of [
      ['报关已放行等待27号航班起飞 Customs released,Awaiting departure on flight of the 27th', 'Customs released,Awaiting departure on flight of the 27th', 'in_transit'],
      ['Arriving at the airport - arranging flights/到达机场-安排航班中', 'Arriving at the airport - arranging flights', 'in_transit'],
      ['货物已清关完成，Import customs clearance complete', 'Import customs clearance complete', 'in_transit'],
      ['机场内等待提货，等待清关 Waiting for cargo pickup and customs clearance at the airport.', 'Waiting for cargo pickup and customs clearance at the airport.', 'customs'],
      // The bracketed row takes the stage its English half has.
      ['航班已起飞（The flight has taken off）', 'The flight has taken off', 'in_transit'],
      ['航班延误，预计10/24号飞出 Flight delayed, estimated departure on Oct.24.', 'Flight delayed, estimated departure on Oct.24.', null],
      ['预计配载1-3航班（Estimated flight departure time (ETD:January 3)）', 'Estimated flight departure time (ETD:January 3)', null],
    ] as const) {
      expect(jrtEnglish(null, normalizeStatusWording(row), row), row).toBe(half);
      for (const description of [row, half]) {
        expect(answer(description), description).toEqual(expected ? { kind: 'mapped', stage: expected } : notice);
      }
    }
    // A Chinese row naming a company, or an English row naming a station in Chinese, is not two halves.
    expect(jrtEnglish(null, normalizeStatusWording('货件信息已发送给 FedEx'), '货件信息已发送给 FedEx')).toBeUndefined();
    expect(jrtEnglish(null, normalizeStatusWording('Delivery, Your order has arrived at 【示例站】'))).toBeUndefined();
    for (const [row, english] of [['货物已交机场,等待航班安排中', 'Cargo delivered to airport, pending flight arrangement'],
      ['航站发起提货通知', 'The airport terminal issued a pickup notice'], ['国内清关完成', 'Export customs clearance completed in China'],
      ['清关完成', 'Customs clearance completed'], ['货物发往香港', 'Goods sent to Hong Kong'], ['货物过港中', 'Goods crossing into Hong Kong'],
      ['货物已经过港', 'Goods passed through Hong Kong'], ['重新过港', 'Crossing into Hong Kong again']]) {
      expect(answer(row!), row).toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(jrtEnglish(null, normalizeStatusWording(row!)), row).toBe(english);
    }
  });

  it('maps the platform’s own row in Chinese and in the English shown for it, and links its plain-HTTP tracker', () => {
    for (const description of ['货物电子信息已经收到', 'The electronic cargo information has been received']) {
      expect(statusMapAnswer({ carrier: 'jrt', providerCode: null, description })).toEqual({ kind: 'mapped', stage: 'registered' });
    }
    expect(statusMapAnswer({ carrier: 'jrt', providerCode: null, description: 'Already shipped' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(adapter(environment(vi.fn<typeof fetch>()))).toMatchObject({ id: 'jrt', recordsSteps: true, steps: ['direct', 'retry'] });
    expect(carrier.portal.url).toBe('http://106.53.64.22:8082/trackIndex.htm?documentCode={trackingNumber}');
    expect(carrier.portal).not.toHaveProperty('canaryUrl');
  });
});

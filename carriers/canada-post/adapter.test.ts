import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adapter, CanadaPostTracker, canadaPostTrackingUrl, parseCanadaPostTrackingResponse } from './adapter.js';
import { canadaPostLookupKind, normalizeCanadaPostNumber, resolveCanadaPostPin } from './parser.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { withReturnStates } from '../../core/status/returnState.js';
import { canadaPostPackageStage, canadaPostScanStage, canadaPostStage, canadaPostStatus, isKnownCanadaPostScan, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import { parseTrackingInput } from '../../core/detection/index.js';
import { wordingStage } from '../../core/status/index.js';
import { BudgetExceededError, carrierErrorKind, IndeterminateError, SchemaError, InvalidInputError } from '../../core/errors/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { isoTime } from '../../core/time/index.js';
import { viewerText } from '../../testing/viewerText.js';

const NUMBER = '0073938000999999';
const MOVING_NUMBER = '0073938000888888';
const RETURN_NUMBER = '0073938000777777';
const NOTICE = '099999999999981';
const REFERENCE = '0000000000001';
const read = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const delivered = () => read('delivered');
const moving = () => read('in-transit');
const returning = () => read('return-progress');
const parse = (payload: unknown, number = NUMBER) => parseCanadaPostTrackingResponse(payload, number);
const environment = (fetcher: typeof fetch) => ({ fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
afterEach(() => vi.restoreAllMocks());

describe('Canada Post native history', () => {
  it('reads offset clocks, the named summary, delivery scan and facility fields', () => {
    const result = normalizeCarrierResult(parse(delivered()));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered to mailroom',
      last_update: '2026-03-14T08:00:34-05:00', delivered_at: '2026-03-14T08:00:34-05:00', expected_delivery: null });
    expect(result.events).toHaveLength(5);
    expect(result.events?.[0]).toMatchObject({ description: 'Signature available', provider_code: '20' });
    expect(result.events?.[0]).not.toHaveProperty('stage');
    expect(result.events?.[1]).toMatchObject({ description: 'Delivered to mailroom', stage: 'delivered', location: 'EXAMPLE CITY, ON, Z9Z 9Z9', provider_code: '1466' });
  });

  it('names who signed, the recipient and their postcode', () => {
    expect(parse(delivered())).toMatchObject({ signed_by: 'J EXAMPLE', receiver_name: 'JANE EXAMPLE', receiver_address: 'Z9Z 9Z9' });
    // A blank field, a dash or a link to a picture names nobody, and a word is no postcode.
    for (const value of [null, '', '-', 'https://example.invalid/signature.png']) {
      const p = delivered(); p.events[0].signatureNm = value; p.shipToAddr = { name: value, postCd: 'UNKNOWN' };
      const result = parse(p);
      for (const field of ['signed_by', 'receiver_name', 'receiver_address']) expect(result).not.toHaveProperty(field);
    }
    const p = delivered(); p.events[2].locationAddr.postCd = null;
    expect(parse(p).events?.[2]?.location).toBe('EXAMPLE CITY, ON');
    expect(parse(moving(), MOVING_NUMBER)).not.toHaveProperty('signed_by');
  });

  it('tells the town the parcel goes to, before its postcode', () => {
    const address = (place: unknown, postCd: unknown, changes: object = {}) => {
      const p = Object.assign(delivered(), changes, { addtnlDestInfo: place }); p.shipToAddr.postCd = postCd;
      return parse(p).receiver_address;
    };
    expect(address('EXAMPLE CITY, ON', 'Z9Z 9Z9')).toBe('EXAMPLE CITY, ON, Z9Z 9Z9');
    // Most replies give the postcode as a digest.
    expect(address("ST. EXAMPLE'S, NL", 'a1b2c3d4e5f60718293a4b5c6d7e8f90')).toBe("ST. EXAMPLE'S, NL");
    expect(address('EXAMPLE, MT, US', '')).toBe('EXAMPLE, MT, US');
    for (const place of [null, '', 'AU', ', ON', '-, ON']) expect(address(place, ''), String(place)).toBeUndefined();
    // On its way back it goes to its sender.
    expect(address('EXAMPLE CITY, ON', 'Z9Z 9Z9', { returnedToSender: true })).toBeUndefined();
    const p = delivered(); p.addtnlDestInfo = 'EXAMPLE CITY, ON';
    expect(viewerText(normalizeCarrierResult(parse(p)))).not.toMatch(/JANE|EXAMPLE CITY|Z9Z/);
  });

  it('dates the delivery under a signature row that comes without its type', () => {
    const payload = delivered();
    const signature = payload.events.find((event: { cd: string }) => event.cd === '20');
    delete signature.type;
    expect(parse(payload)).toMatchObject({ status: 'delivered', current_stage: 'delivered',
      last_update: '2026-03-14T08:00:34-05:00', delivered_at: '2026-03-14T08:00:34-05:00' });
    expect(parse(payload).events?.some(event => event.summary_snapshot)).toBe(false);
  });

  it('retains a current outbound estimate with known native movement', () => {
    expect(parse(moving(), MOVING_NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit',
      last_update: '2026-03-15T22:41:00-05:00', expected_delivery: '2026-03-20' });
  });

  it('tells that somebody has to sign, unless the parcel goes straight to a post office', () => {
    const booked = (...codes: string[]) => { const p = moving(); p.deliveryOptions = codes.map(cd => ({ cd, compliance: 'NotYetDelivered', descEn: 'PRIVATE OPTION' })); return parse(p, MOVING_NUMBER).signature_required; };
    expect(booked('SignatureOption')).toBe(true);
    expect(booked('SignatureOption', 'DeliverToPo')).toBeUndefined();
    expect(booked('DoNotSafeDrop')).toBeUndefined();
    expect(booked()).toBeUndefined();
  });

  it('projects every declared capability without delivery options, street lines or photos', () => {
    const meta = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'));
    expect(meta.capabilities).toEqual(['history', 'location', 'eta', 'delivered_at', 'sender_name', 'service_name',
      'destination_country', 'pickup_point', 'pickup_deadline']);
    const result = parse(delivered());
    expect(result.events?.some(event => event.location)).toBe(true);
    expect(result.service_name).toBe('Expedited Parcels');
    expect(result.delivered_at).toBeTruthy();
    expect(parse(moving(), MOVING_NUMBER).expected_delivery).toBeTruthy();
    const encoded = JSON.stringify(result);
    for (const value of ['PRIVATE', 'deliveryOptions', 'productNmEn', 'photoConfURL']) expect(encoded).not.toContain(value);
  });

  it('uses the official package vocabulary with corrected progress and pickup meanings', () => {
    expect(canadaPostPackageStage('HalfAccepted')).toBe('registered');
    expect(canadaPostPackageStage('FullProgress')).toBe('out_for_delivery');
    expect(canadaPostPackageStage('HalfDelivered')).toBe('failed_attempt');
    expect(canadaPostPackageStage('ReadyPickup')).toBe('ready_for_pickup');
    expect(canadaPostStatus('5', 'In transit')).toBe('out_for_delivery');
    expect(canadaPostStage('Item available for pick-up')).toBe('ready_for_pickup');
    expect(canadaPostStage('Notice left')).toBe('failed_attempt');
    expect(canadaPostStage('Item has been returned and is enroute to the Sender')).toBe('exception');
  });

  it.each(['constructor', '__proto__', 'Unrecognized'])('keeps an unknown latest label without inherited status mapping (%s)', label => {
    const p = moving(); p.status = label; p.events[0].cd = 'NEW_CODE'; p.events[0].descEn = 'New native scan label';
    const result = normalizeCarrierResult(parse(p, MOVING_NUMBER));
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'New native scan label', expected_delivery: null });
    expect(result).not.toHaveProperty('current_stage');
    expect(result.events?.[0]).not.toHaveProperty('stage');
  });

  it('does not promote an old delivery or attempt time to a current delivered summary', () => {
    const p = delivered(); p.events.shift(); p.events.shift();
    const result = parse(p);
    expect(result).toMatchObject({ status: 'delivered', last_update: null, expected_delivery: null });
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.events?.[0]).toEqual({ description: 'Delivered', stage: 'delivered', summary_snapshot: true });
  });

  it('does not use a later signature clock as delivery time', () => {
    const p = delivered(); p.events[0].datetime.date = '2026-03-15';
    const result = parse(p);
    expect(result.last_update).toBeNull();
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.events?.[0]?.summary_snapshot).toBe(true);
  });

  it('suppresses a mismatched actual-delivery day and never uses an attempted day', () => {
    const p = delivered(); p.actualDlvryDate = '2026-03-15'; p.attemptedDlvryDate = '2026-03-14';
    expect(parse(p)).not.toHaveProperty('delivered_at');
  });

  it('dates an evening delivery whose actual day is the scan\'s own or already the next in UTC', () => {
    const p = delivered();
    for (const row of p.events.slice(0, 2)) row.datetime.time = '20:15:00';
    for (const day of ['2026-03-14', '2026-03-15']) {
      p.actualDlvryDate = day;
      expect(parse(p), day).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-03-14T20:15:00-05:00' });
    }
    for (const day of ['2026-03-13', '2026-03-16']) {
      p.actualDlvryDate = day;
      expect(parse(p), day).not.toHaveProperty('delivered_at');
    }
  });

  it('dates the delivery under the photo taken at the same moment and keeps its words', () => {
    const p = delivered();
    p.events[1].cd = '1428'; p.events[1].descEn = "Delivered to recipient's front door";
    Object.assign(p.events[0], { cd: '2001', descEn: 'Photo available', type: 'Info' });
    const result = parse(p);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: "Delivered to recipient's front door",
      last_update: '2026-03-14T08:00:34-05:00', delivered_at: '2026-03-14T08:00:34-05:00' });
    expect(result.events?.some(event => event.summary_snapshot)).toBe(false);
    expect(result.events?.[0]).not.toHaveProperty('stage');
    // A photo of another moment dates no delivery.
    p.events[0].datetime.date = '2026-03-15';
    expect(parse(p)).toMatchObject({ last_status_text: 'Delivered', last_update: null });
  });

  it('deduplicates exact projected repeats and caps output after validating every row', () => {
    const p = moving(); p.events = Array.from({ length: 130 }, (_, index) => ({ ...p.events[0], cd: `UNKNOWN_${index}`, descEn: `Scan ${index}` }));
    p.events.push(structuredClone(p.events[0]));
    expect(parse(p, MOVING_NUMBER).events).toHaveLength(100);
    p.events.push(null);
    expect(() => parse(p, MOVING_NUMBER)).toThrow(SchemaError);
  });
});

describe("Canada Post's published event identifiers", () => {
  it('reads each by its description', () => {
    const published: [string, string, string][] = [
      ['0179', 'Item cannot be delivered; more details to be provided', 'exception'],
      ['1483', 'Item cannot be delivered; more details to be provided', 'exception'],
      ['0700', 'Unable to deliver to locker; Post office pickup details to follow', 'failed_attempt'],
      ['0700', 'Item has arrived in Canada and will be presented for review', 'customs'],
      ['1405', 'Delivered to automated parcel locker', 'ready_for_pickup'],
      ['1406', 'Item picked up from automated parcel locker', 'delivered'],
      ['1420', 'Item being returned to sender', 'exception'],
      ['1487', 'Item being returned to Canadian Customs for appeal of duties', 'customs'],
      ['0400', 'Item arrived', 'in_transit'],
      ['0161', 'Delivery may be delayed due to labour disruption', 'in_transit'],
      ['0150', 'Hold period expired; Item has been disposed of', 'exception'],
    ];
    expect(published.map(([code, words]) => [code, words, canadaPostScanStage(code, words)])).toEqual(published);
    // Words without a code this adapter knows: a denied delivery is none.
    expect(canadaPostStage('Item cannot be delivered; more details to be provided')).toBe('exception');
    expect(canadaPostStage('Item refused by recipient. Item being returned to sender.')).toBe('exception');
    expect(canadaPostStage('Item returned to sender')).toBe('returned');
    expect(statusMapAnswer({ carrier: 'canada-post', providerCode: '1210', description: 'Duty and taxes paid online' })).toMatchObject({ kind: 'intentional_gap' });
    expect(statusMapAnswer({ carrier: 'canada-post', providerCode: '21', description: 'Signature unavailable; verbal signature.' })).toMatchObject({ kind: 'intentional_gap' });
  });
});

describe('Canada Post return continuity', () => {
  it('retains return progress without turning the native returned flag into completion', () => {
    const result = parse(returning(), RETURN_NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', expected_delivery: null });
    expect(result.events?.[0]).toMatchObject({ stage: 'exception', provider_leg: 'return', provider_code: '2600' });
    expect(withReturnStates(result).events!.slice(0, 3).map(event => event.return_state ?? null)).toEqual(['under_way', 'under_way', null]);
    expect(result.events?.[1]).toMatchObject({ stage: 'exception', provider_leg: 'return' });
    expect(result.events?.[2]).toMatchObject({ stage: 'ready_for_pickup' });
    expect(result.events?.[2]).not.toHaveProperty('provider_leg');
    expect(result).not.toHaveProperty('delivered_at');
  });

  it('preserves movement after a return cue and converts only later completed delivery', () => {
    const p = returning();
    const delivery = structuredClone(delivered().events[1]); delivery.datetime.date = '2026-03-20';
    const movement = structuredClone(moving().events[0]); movement.datetime.date = '2026-03-19';
    p.events.unshift(delivery, movement); p.status = 'Delivered'; p.actualDlvryDate = '2026-03-20';
    const result = parse(p, RETURN_NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Returned to sender', expected_delivery: null });
    expect(result.events?.[0]).toMatchObject({ description: 'Returned to sender', original_description: 'Delivered to mailroom', stage: 'returned', provider_leg: 'return' });
    expect(result.events?.[1]).toMatchObject({ stage: 'exception', provider_leg: 'return', return_state: 'under_way' });
    expect(result).not.toHaveProperty('delivered_at');
  });

  it('keeps an old outbound delivery when only the summary flag announces return', () => {
    const p = delivered(); p.returnedToSender = true;
    const result = parse(p);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Return to sender', last_update: null, expected_delivery: null });
    expect(result.events?.[0]).toMatchObject({ summary_snapshot: true, provider_leg: 'return', stage: 'exception' });
    expect(result.events?.[2]).toMatchObject({ stage: 'delivered' });
    expect(result.events?.[2]).not.toHaveProperty('provider_leg');
    expect(result).not.toHaveProperty('delivered_at');
  });

  it('does not reinterpret a return-label flag as an actual return journey', () => {
    const p = delivered(); p.returnPinIndicator = true;
    expect(parse(p).current_stage).toBe('delivered');
    expect(parse(p).events?.some(event => event.provider_leg === 'return')).toBe(false);
  });

  it('does not treat a future conditional return as an active return leg', () => {
    const p = moving(); p.events[0].cd = 'NEW_CODE';
    p.events[0].descEn = 'Item will be returned to sender unless collected';
    expect(parse(p, MOVING_NUMBER).events?.[0]).not.toHaveProperty('provider_leg');
    expect(canadaPostStage('Item may be returned to sender')).toBeNull();
  });

  it('preserves unknown current return scans without borrowing an older completed stage', () => {
    const p = returning(); p.status = 'NEW_SUMMARY'; p.events[0].cd = 'NEW_CODE'; p.events[0].descEn = 'New native scan'; p.events[0].type = 'Info';
    const result = parse(p, RETURN_NUMBER);
    expect(result.status).toBe('unknown');
    expect(result).not.toHaveProperty('current_stage');
    expect(result.events?.[0]).toMatchObject({ provider_leg: 'return', description: 'New native scan' });
  });
});

describe('Canada Post clock and estimate boundaries', () => {
  it('orders explicit instants across offsets with stable ties', () => {
    const p = moving(); p.events[0].datetime = { date: '2026-03-15', time: '10:00:00', zoneOffset: '-05:00' };
    p.events[1].datetime = { date: '2026-03-15', time: '09:00:00', zoneOffset: '-07:00' };
    expect(parse(p, MOVING_NUMBER).events?.map(event => event.provider_code)).toEqual(['1302', '0175']);
  });

  it('retains an offsetless local clock and source order without inventing UTC', () => {
    const p = moving(); delete p.events[0].datetime.zoneOffset; p.events[1].datetime.date = '2026-03-25';
    const result = parse(p, MOVING_NUMBER);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-03-15T22:41:00' });
    expect(result.events?.[0]).toMatchObject({ provider_code: '0175', local_time: '2026-03-15T22:41:00' });
    expect(result.events?.[0]).not.toHaveProperty('time');
  });

  it('reads scans relayed from abroad on their country\'s clock, not on the offset Canada Post gives them', () => {
    // Live shapes (2026-10-10): Canada Post labels them -05:00 or -04:00 whatever
    // the place; Japan Post, Korea Post and USPS show the same digits on their
    // own clocks. Synthetic offices and clocks.
    const relayed = (cd: string, date: string, time: string, zoneOffset: string, locationAddr: Record<string, string>) =>
      ({ cd, descEn: 'International item processed', type: 'InfoTId', datetime: { date, time, zoneOffset }, locationAddr });
    const p = moving();
    p.events.push(
      relayed('4202', '2026-03-10', '19:00:00', '-05:00', { city: 'JPEXAA', regionCd: '', countryCd: 'JP' }),
      relayed('4000', '2026-03-09', '12:33:00', '-04:00', { city: 'EXAMPLE', regionCd: '', countryCd: 'JP' }),
    );
    const abroad = parse(p, MOVING_NUMBER);
    expect(abroad.last_update).toBe('2026-03-15T22:41:00-05:00');
    expect(abroad.events?.slice(-2).map(event => event.time)).toEqual(['2026-03-10T19:00:00+09:00', '2026-03-09T12:33:00+09:00']);
    // A country with several clocks, or an exchange office with no province, keeps Canada Post's offset.
    const out = moving();
    out.events.unshift({ cd: '0174', descEn: 'Item out for Delivery', type: 'Out',
      datetime: { date: '2026-03-17', time: '06:10:00', zoneOffset: '-05:00' }, locationAddr: { city: '', regionCd: '', countryCd: 'US' } });
    out.events.push(relayed('4310', '2026-03-11', '01:11:00', '-05:00', { city: 'CAEXAA', regionCd: '', countryCd: '' }));
    const result = parse(out, MOVING_NUMBER);
    expect(result).toMatchObject({ last_update: '2026-03-17T06:10:00-05:00' });
    expect(result.events?.map(event => event.time)).toEqual([
      '2026-03-17T06:10:00-05:00', '2026-03-15T22:41:00-05:00', '2026-03-12T09:30:00-05:00', '2026-03-11T01:11:00-05:00',
    ]);
    // An office of exchange named by its airport is on that town's clock; one whose code names no airport of the country isn't.
    const offices = moving();
    offices.events.push(
      relayed('4600', '2026-03-11', '20:20:00', '-06:00', { city: 'USLAXA', regionCd: '', countryCd: 'US' }),
      relayed('4400', '2026-03-10', '20:10:00', '-06:00', { city: 'USJFKA', regionCd: '', countryCd: 'US' }),
      relayed('4400', '2026-03-09', '20:00:00', '-06:00', { city: 'USLHRA', regionCd: '', countryCd: 'US' }),
    );
    expect(parse(offices, MOVING_NUMBER).events?.slice(-3).map(event => event.time)).toEqual([
      '2026-03-11T20:20:00-07:00', '2026-03-10T20:10:00-04:00', '2026-03-09T20:00:00-06:00',
    ]);
    // The office is named by its town, a code no town answers to and a postcode by the country alone.
    const places = moving();
    const place = (cd: string, city: string, countryCd: string) => relayed(cd, '2026-03-11', '20:20:00', '-05:00', { city, regionCd: '', countryCd });
    places.events.push(
      place('4202', 'USLAXA', 'US'), place('4310', 'JEJERF', ''), place('4311', 'UAEXAA', 'UA'), place('4000', 'LVEXA', 'LV'), place('4000', 'PL00000', 'PL'),
      place('4600', '00000', 'US'), place('4000', '00000', ''), place('0162', 'Ca', 'CA'), place('4600', 'BELL GARDENS', 'US'), place('4311', 'INDORE', 'IN'),
    );
    expect(parse(places, MOVING_NUMBER).events?.slice(-10).map(event => event.location)).toEqual([
      'Los Angeles, US', 'Saint Helier, JE', 'UA', 'LV', 'PL', 'US', undefined, 'CA', 'BELL GARDENS', 'INDORE',
    ]);
    // Such a guess does not reorder the newest-first history.
    out.events[0].datetime.date = '2026-03-15'; out.events[0].datetime.time = '22:00:00';
    expect(parse(out, MOVING_NUMBER).events?.[0]?.provider_code).toBe('0174');
  });

  it('reads a scan in the United States or Australia on the clock of its postcode\'s state or of the destination town', () => {
    const abroad = (cd: string, descEn: string, clock: [string, string, string], city: string, countryCd: string) =>
      ({ cd, descEn, type: 'InfoTId', datetime: { date: clock[0], time: clock[1], zoneOffset: clock[2] }, locationAddr: { city, regionCd: '', countryCd } });
    const to = (destination: string, ...scans: object[]) => {
      const p = moving(); p.canadianDest = false; p.addtnlDestInfo = destination; p.events.unshift(...scans);
      return parse(p, MOVING_NUMBER);
    };
    const times = (...parcel: Parameters<typeof to>) => to(...parcel).events?.slice(0, -2).map(event => event.time);
    const office = (clock: [string, string, string], zip: string) => abroad('4600', 'Item has arrived at the delivery office in the destination country', clock, zip, 'US');
    const round = (clock: [string, string, string], countryCd = 'US') => abroad('0174', 'Item out for Delivery', clock, '', countryCd);
    // Live shape: a letter to Montana, whose delivery office's scan USPS shows on Mountain time. Synthetic clocks.
    expect(times('HELENA, MT, US', round(['2026-07-07', '08:20:00', '-05:00']), office(['2026-07-07', '07:15:00', '-05:00'], '59602')))
      .toEqual(['2026-07-07T08:20:00-06:00', '2026-07-07T07:15:00-06:00']);
    // Texas keeps two clocks: the destination town tells which, and another town's postcode doesn't.
    expect(times('EL PASO, TX, US', office(['2026-07-07', '07:15:00', '-05:00'], '79901'))).toEqual(['2026-07-07T07:15:00-06:00']);
    expect(times('HELENA, MT, US', office(['2026-07-07', '07:15:00', '-04:00'], '79901'))).toEqual(['2026-07-07T07:15:00-04:00']);
    // The postcode gives an Australian town's state, for a delivery that names no place too.
    const delivery = { ...abroad('1498', 'Delivered', ['2026-07-08', '11:05:00', '-04:00'], '', ''), type: 'Delivered' };
    expect(times('BALWYN, AU', delivery, round(['2026-07-08', '07:40:00', '-05:00'], 'AU'),
      abroad('4600', 'Item has arrived at the delivery office in the destination country', ['2026-07-08', '06:10:00', '-04:00'], '3103', 'AU')))
      .toEqual(['2026-07-08T11:05:00+10:00', '2026-07-08T07:40:00+10:00', '2026-07-08T06:10:00+10:00']);
    // A town named alone is on its own clock; an office no town is known by, or no destination, keeps the label.
    expect(times('HELENA, MT, US', abroad('0100', 'Item processed', ['2026-07-05', '15:24:00', '-05:00'], 'CHICAGO', 'US'))).toEqual(['2026-07-05T15:24:00-05:00']);
    expect(times('HELENA, MT, US', abroad('0100', 'Item processed', ['2026-07-05', '15:24:00', '-05:00'], 'LOS ANGELES', 'US'))).toEqual(['2026-07-05T15:24:00-07:00']);
    expect(times('HELENA, MT, US', abroad('0100', 'Item processed', ['2026-07-05', '15:24:00', '-05:00'], 'ISC FACILITY', 'US'))).toEqual(['2026-07-05T15:24:00-05:00']);
    expect(times('', round(['2026-07-07', '08:20:00', '-05:00']))).toEqual(['2026-07-07T08:20:00-05:00']);
    // Rows stored under any of Canada Post's labels are found by the wall clock they share.
    expect(sameInstantIdentityPolicy('canada-post')).toMatchObject({ storedSources: ['canada-post'], requireProviderCode: true, matchWallClock: true });
  });

  it('reads a scan on its province\'s main clock when its offset label holds on none of the province\'s clocks', () => {
    // Live shape: Winnipeg's scans of 2026-10-30 came labelled -06:00 while Manitoba was on -05:00,
    // and were first read before the instant that label gives. Synthetic towns.
    const scan = (city: string, regionCd: string, date: string, time: string, zoneOffset: string) =>
      ({ cd: '0405', descEn: 'Item arrived', type: 'Induction', datetime: { date, time, zoneOffset }, locationAddr: { city, regionCd, countryCd: 'CA' } });
    const p = moving();
    p.events.unshift(
      scan('MB SUMMER', 'MB', '2026-10-30', '01:17:41', '-06:00'),
      scan('MB RIGHT', 'MB', '2026-10-30', '02:17:41', '-05:00'),
      // Manitoba stays on -05:00 after 2026-10-31.
      scan('MB AFTER', 'MB', '2026-11-02', '01:00:00', '-06:00'),
      scan('AB RIGHT', 'AB', '2026-10-29', '02:42:31', '-06:00'),
      // Saskatchewan keeps -06:00 all year, and Manitoba's clock at a few border towns.
      scan('SK ARRIVAL', 'SK', '2026-12-08', '01:00:00', '-07:00'),
      scan('SK BORDER', 'SK', '2026-07-30', '01:00:00', '-05:00'),
      // The hour Nova Scotia's clock repeats when it falls back, on its second pass.
      scan('NS REPEATED', 'NS', '2026-11-01', '01:30:00', '-04:00'),
      // A province where some places keep another clock keeps the label.
      scan('ON CENTRAL', 'ON', '2026-07-30', '01:00:00', '-05:00'),
      // Live shape: British Columbia's sorting scans came labelled -05:00 and -08:00, and the -05:00 ones were
      // first read hours after the instant that label gives. Its clocks are Vancouver's, Alberta's in the East
      // Kootenays, and Mountain Standard Time in Creston, Dawson Creek and Fort Nelson.
      scan('BC EASTERN', 'BC', '2026-11-30', '19:00:00', '-05:00'),
      scan('BC STANDARD', 'BC', '2026-11-27', '17:00:00', '-08:00'),
      scan('BC MOUNTAIN', 'BC', '2026-12-01', '07:00:00', '-07:00'),
      scan('BC KOOTENAY', 'BC', '2026-07-30', '10:00:00', '-06:00'),
      // Live shape: British Columbia's pickup scans came labelled UTC, and on Vancouver's clock fell after the
      // moment they were first read and after the sorting scans that followed them.
      scan('BC PICKUP', 'BC', '2026-11-27', '21:00:00', 'Z'),
      scan('BC PICKUP ZERO', 'BC', '2026-11-27', '20:00:00', '+00:00'),
    );
    const times = Object.fromEntries(parse(p, MOVING_NUMBER).events!.filter(event => event.provider_code === '0405').map(event => [event.location, event.time]));
    expect(times).toEqual({
      // On the runtime's clock for Manitoba, which time zone data before 2026e still turns back to -06:00.
      'MB SUMMER, MB': '2026-10-30T01:17:41-05:00', 'MB RIGHT, MB': '2026-10-30T02:17:41-05:00', 'MB AFTER, MB': isoTime('2026-11-02T01:00:00', 'America/Winnipeg')!.iso,
      'AB RIGHT, AB': '2026-10-29T02:42:31-06:00',
      'SK ARRIVAL, SK': '2026-12-08T01:00:00-06:00', 'SK BORDER, SK': '2026-07-30T01:00:00-05:00', 'NS REPEATED, NS': '2026-11-01T01:30:00-04:00', 'ON CENTRAL, ON': '2026-07-30T01:00:00-05:00',
      // On Vancouver's clock, which time zone data from 2026e keeps on -07:00 and earlier data turns back to -08:00.
      'BC EASTERN, BC': isoTime('2026-11-30T19:00:00', 'America/Vancouver')!.iso, 'BC STANDARD, BC': isoTime('2026-11-27T17:00:00', 'America/Vancouver')!.iso,
      'BC MOUNTAIN, BC': '2026-12-01T07:00:00-07:00', 'BC KOOTENAY, BC': '2026-07-30T10:00:00-06:00',
      'BC PICKUP, BC': '2026-11-27T21:00:00Z', 'BC PICKUP ZERO, BC': '2026-11-27T20:00:00Z',
    });
  });

  it.each(['+02:99', '+14:01', '+23:00', '-14:01'])('preserves invalid offset %s rather than accepting normalized time', offset => {
    const p = moving(); p.events[0].datetime.zoneOffset = offset; p.events[1].datetime.date = '2026-03-25';
    const result = parse(p, MOVING_NUMBER);
    expect(result.last_update).toBeNull();
    expect(result.events?.[0]).toMatchObject({ provider_code: '0175', provider_time_text: `2026-03-15 22:41:00 ${offset}` });
    expect(result.events?.[0]).not.toHaveProperty('time');
  });

  it.each([{ date: '2026-02-30', time: '12:00:00', zoneOffset: '-05:00' }, { date: '2026-03-15', time: '24:00:00', zoneOffset: '-05:00' }, { date: '2026-03-15', time: '', zoneOffset: '-05:00' }, {}])('keeps malformed or missing latest clocks unresolved', datetime => {
    const p = moving(); p.events[0].datetime = datetime; p.events[1].datetime.date = '2026-03-25';
    const result = parse(p, MOVING_NUMBER);
    expect(result.last_update).toBeNull();
    expect(result.events?.[0]?.provider_code).toBe('0175');
    expect(result.events?.[0]).not.toHaveProperty('time');
  });

  it.each([42, true, {}, []])('rejects non-string scan clock fields (%j)', value => {
    const p = moving(); p.events[0].datetime.date = value;
    expect(() => parse(p, MOVING_NUMBER)).toThrow(SchemaError);
  });

  it('suppresses stale, malformed, exception and unknown-scan estimates', () => {
    const p = moving(); p.expectedDlvryDateTime.revisedDate = '2026-03-14';
    expect(parse(p, MOVING_NUMBER).expected_delivery).toBeNull();
    p.expectedDlvryDateTime.revisedDate = '2026-02-30';
    expect(parse(p, MOVING_NUMBER).expected_delivery).toBeNull();
    p.expectedDlvryDateTime.revisedDate = '2026-03-20'; p.events[0].cd = '1481'; p.events[0].descEn = 'Recipient not located at address provided. Item being returned to sender.';
    expect(parse(p, MOVING_NUMBER).expected_delivery).toBeNull();
    p.events[0].cd = 'NEW_CODE'; p.events[0].descEn = 'Item in transit';
    expect(parse(p, MOVING_NUMBER).expected_delivery).toBeNull();
  });

  it('rejects malformed estimate types rather than falling back to an older standard', () => {
    const p = moving(); p.expectedDlvryDateTime.revisedDate = 42;
    expect(() => parse(p, MOVING_NUMBER)).toThrow(SchemaError);
    p.expectedDlvryDateTime.revisedDate = null; p.expectedDlvryDateTime.dlvryDate = {};
    expect(() => parse(p, MOVING_NUMBER)).toThrow(SchemaError);
  });

  describe('delivery window', () => {
    const window = { dlvryWindowStartTime: '13:00:00', dlvryWindowEndTime: '17:00:00', dlvryWindowEOD: false };
    // Out for delivery on the expected day, in Ontario on Eastern daylight time.
    const windowed = (value: unknown, out: Record<string, unknown> = {}) => {
      const p = moving(); p.status = 'FullProgress'; p.expectedDlvryWindow = value;
      p.events.unshift({ cd: '0174', descEn: 'Item out for delivery', type: 'Out',
        datetime: { date: '2026-03-20', time: '08:05:00', zoneOffset: '-04:00' },
        locationAddr: { city: 'EXAMPLE CITY', regionCd: 'ON', countryCd: 'CA' }, ...out });
      return p;
    };

    it('reads the window on the clock of the province delivering the parcel', () => {
      expect(parse(windowed(window), MOVING_NUMBER)).toMatchObject({ current_stage: 'out_for_delivery',
        expected_delivery: '2026-03-20T17:00:00-04:00', expected_delivery_from: '2026-03-20T13:00:00-04:00' });
      const western = windowed({ dlvryWindowStartTime: '09:30', dlvryWindowEndTime: '12:00' }, {
        datetime: { date: '2026-03-20', time: '07:10:00', zoneOffset: '-07:00' },
        locationAddr: { city: 'EXAMPLE CITY', regionCd: 'BC', countryCd: 'CA' } });
      expect(parse(western, MOVING_NUMBER)).toMatchObject({
        expected_delivery: '2026-03-20T12:00:00-07:00', expected_delivery_from: '2026-03-20T09:30:00-07:00' });
    });

    it.each([
      ['an end-of-day window', { dlvryWindowEOD: true }, {}],
      ['an end-of-day flag beside clocks', { ...window, dlvryWindowEOD: true }, {}],
      ['a malformed clock', { ...window, dlvryWindowEndTime: '5 pm' }, {}],
      ['a window ending before it starts', { ...window, dlvryWindowEndTime: '12:00:00' }, {}],
      ['a window over by the latest scan', { dlvryWindowStartTime: '07:00:00', dlvryWindowEndTime: '08:00:00' }, {}],
      ['an offset the province does not keep', window, { datetime: { date: '2026-03-20', time: '08:05:00', zoneOffset: '-05:00' } }],
      ['an office abroad', window, { locationAddr: { city: 'EXAMPLE CITY', regionCd: 'ON', countryCd: 'US' } }],
      ['an office without a province', window, { locationAddr: { city: 'EXAMPLE CITY' } }],
    ])('keeps the day for %s', (_label, value, out) => {
      const result = parse(windowed(value, out), MOVING_NUMBER);
      expect(result.expected_delivery).toBe('2026-03-20');
      expect(result).not.toHaveProperty('expected_delivery_from');
    });

    it('keeps the day before the parcel is out for delivery or once the page hides the window', () => {
      const early = windowed(window); early.status = 'InTransit'; early.events.shift();
      expect(parse(early, MOVING_NUMBER)).toMatchObject({ expected_delivery: '2026-03-20' });
      expect(parse(early, MOVING_NUMBER)).not.toHaveProperty('expected_delivery_from');
      const held = windowed(window); held.status = 'HalfDelivered';
      held.events.unshift({ cd: '1410', descEn: "Item on hold at recipient's request", type: 'Attempted',
        datetime: { date: '2026-03-20', time: '10:00:00', zoneOffset: '-04:00' }, locationAddr: { city: 'EXAMPLE CITY', regionCd: 'ON', countryCd: 'CA' } });
      expect(parse(held, MOVING_NUMBER)).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-03-20' });
      expect(parse(held, MOVING_NUMBER)).not.toHaveProperty('expected_delivery_from');
      const done = delivered(); done.expectedDlvryWindow = window;
      expect(parse(done)).toMatchObject({ expected_delivery: null });
      expect(parse(done)).not.toHaveProperty('expected_delivery_from');
    });
  });
});

describe('Canada Post identity and negative boundaries', () => {
  it.each([[], {}, { items: [] }, [{ pin: NUMBER }], { pin: '0073938000000000' }])('rejects unbound or incorrect detail envelopes (%j)', payload => {
    expect(() => parse(payload)).toThrow(SchemaError);
  });

  it('requires exact returned identities rather than stripping returned separators', () => {
    const p = delivered(); p.pin = '0073938000 999999';
    expect(() => parse(p)).toThrow(SchemaError);
    p.pin = ` ${NUMBER} `; expect(parse(p).status).toBe('delivered');
  });

  it('does not report expired/unknown 004 envelopes or generic errors as definitive absence', () => {
    expect(() => parse({ pin: NUMBER, error: { cd: '004', descEn: 'No PIN History' } }))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    expect(() => parse({ pin: NUMBER, error: { cd: 'MAINTENANCE' } })).toThrow(IndeterminateError);
    expect(() => parse({ pin: NUMBER, error: { cd: 'MAINTENANCE' } })).not.toThrow(expect.objectContaining({ reason: 'portal_not_found' }));
    expect(() => parse({ error: { cd: '004' } })).toThrow(SchemaError);
    expect(() => parse({ pin: NUMBER, error: null })).toThrow(SchemaError);
  });

  it('rejects malformed history and flags, while preserving empty history as inconclusive', () => {
    const p = delivered(); p.events = []; expect(() => parse(p)).toThrow(IndeterminateError);
    p.events = [null]; expect(() => parse(p)).toThrow(SchemaError);
    p.events = Array(501).fill(delivered().events[0]); expect(() => parse(p)).toThrow(SchemaError);
    p.events = 'bad'; expect(() => parse(p)).toThrow(SchemaError);
    const flags = delivered(); flags.returnedToSender = 'true'; expect(() => parse(flags)).toThrow(SchemaError);
  });

  it('accepts only one explicit DNC/reference to PIN mapping', () => {
    expect(resolveCanadaPostPin([{ dnc: NOTICE, pin: NUMBER }], NOTICE, 'dnc')).toBe(NUMBER);
    expect(resolveCanadaPostPin([{ refNbr2: REFERENCE, pin: NUMBER }], REFERENCE, 'reference')).toBe(NUMBER);
    expect(() => resolveCanadaPostPin([{ dnc: '000000000000002', pin: NUMBER }], NOTICE, 'dnc')).toThrow(SchemaError);
    expect(() => resolveCanadaPostPin([{ refNbr1: REFERENCE, pin: '000000000000002' }], REFERENCE, 'reference')).toThrow(SchemaError);
    expect(() => resolveCanadaPostPin([{ refNbr1: REFERENCE, pin: NUMBER }, { refNbr1: REFERENCE, pin: NUMBER }], REFERENCE, 'reference')).toThrow(IndeterminateError);
    expect(() => resolveCanadaPostPin([], NOTICE, 'dnc')).toThrow(IndeterminateError);
    expect(() => resolveCanadaPostPin([{ dnc: NOTICE, error: { cd: '004', descEn: 'No PIN History' } }], NOTICE, 'dnc'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    expect(() => resolveCanadaPostPin([], NOTICE, 'dnc')).not.toThrow(expect.objectContaining({ reason: 'portal_not_found' }));
  });
});

describe('Canada Post bounded native lookup', () => {
  it('requests PIN detail directly with the public credential and context signal', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(delivered()));
    const result = await new CanadaPostTracker({ fetcher }).fetch(NUMBER, { budgetMs: 2000 });
    expect(result).toMatchObject({ status: 'delivered', tracking_source: 'structured-web-response', tracking_url: canadaPostTrackingUrl(NUMBER) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://www.canadapost-postescanada.ca/track-reperage/rs/track/json/package/${NUMBER}/detail`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ headers: { Authorization: 'Basic Og==', Accept: 'application/json, text/plain, */*' }, redirect: 'error', cache: 'no-store' });
    expect(fetcher.mock.calls[0]![1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([['dnc', NOTICE, 'dncs'], ['reference', REFERENCE, 'refNbrs']])('resolves a %s before exact PIN detail', async (kind, input, parameter) => {
    const summary = kind === 'dnc' ? { dnc: input, pin: NUMBER } : { refNbr1: input, pin: NUMBER };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([summary])).mockResolvedValueOnce(Response.json(delivered()));
    const result = await new CanadaPostTracker({ fetcher }).fetch(input);
    expect(result.canonical_tracking_number).toBe(NUMBER);
    expect(new URL(String(fetcher.mock.calls[0]![0])).searchParams.get(parameter)).toBe(input);
    expect(String(fetcher.mock.calls[1]![0])).toContain(`/${NUMBER}/detail`);
  });

  it('does not follow an unbound alias or accept a mismatching detail PIN', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([{ refNbr1: '0000000000002', pin: NUMBER }]));
    await expect(new CanadaPostTracker({ fetcher }).fetch(REFERENCE)).rejects.toBeInstanceOf(SchemaError);
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockResolvedValueOnce(Response.json([{ refNbr1: REFERENCE, pin: NUMBER }])).mockResolvedValueOnce(Response.json({ ...delivered(), pin: MOVING_NUMBER }));
    await expect(new CanadaPostTracker({ fetcher }).fetch(REFERENCE)).rejects.toBeInstanceOf(SchemaError);
  });

  it.each(['000000000000000', '0000000000000', '999999999999999'])('does not resolve the placeholder notice or reference %s to a stranger\'s parcel', async number => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json([{ dnc: number, refNbr1: number, pin: NUMBER }]));
    await expect(new CanadaPostTracker({ fetcher }).fetch(number))
      .rejects.toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('stops before a second alias request after budget expiry', async () => {
    let elapsed = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => {
      elapsed = 100; return Response.json([{ dnc: NOTICE, pin: NUMBER }]);
    });
    await expect(new CanadaPostTracker({ fetcher }).fetch(NOTICE, { budgetMs: 50 })).rejects.toBeInstanceOf(BudgetExceededError);
    expect(fetcher).toHaveBeenCalledTimes(1); now.mockRestore();
  });

  it('respects pre-aborted caller signals and rejects invalid numbers before transport', async () => {
    const fetcher = vi.fn<typeof fetch>(); const controller = new AbortController(); controller.abort();
    await expect(new CanadaPostTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toBeTruthy();
    await expect(new CanadaPostTracker({ fetcher }).fetch('RR000000019CA')).rejects.toBeInstanceOf(InvalidInputError);
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeCanadaPostNumber('rr 000000005 ca')).toBe('RR000000005CA');
    expect(canadaPostLookupKind(NUMBER)).toBe('pin'); expect(canadaPostLookupKind(NOTICE)).toBe('dnc');
    expect(canadaPostLookupKind(REFERENCE)).toBe('reference');
  });

  it.each([404, 410, 403, 429])('keeps HTTP %s failures out of the parcel-negative path', async status => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('upstream failure', { status }));
    try { await new CanadaPostTracker({ fetcher }).fetch(NUMBER); expect.fail('expected failure'); }
    catch (error) { expect(carrierErrorKind(error)).toBe([404, 410].includes(status) ? 'transport' : status === 403 ? 'challenge' : 'rate_limited'); }
  });

  it('rejects malformed JSON and cancels oversized streams', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('<html>not tracking JSON</html>'));
    await expect(new CanadaPostTracker({ fetcher }).fetch(NUMBER)).rejects.toBeInstanceOf(SchemaError);
    const cancel = vi.fn(); const body = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(1_000_001)); }, cancel });
    fetcher.mockResolvedValueOnce(new Response(body));
    await expect(new CanadaPostTracker({ fetcher }).fetch(NUMBER)).rejects.toThrow('large response');
    expect(cancel).toHaveBeenCalled();
  });

  it('recognizes full history and reads No PIN History as unknown', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(delivered())).mockResolvedValueOnce(Response.json({ pin: NUMBER, error: { cd: '004', descEn: 'No PIN History' } }, { status: 206 }));
    const native = adapter(environment(fetcher));
    expect(await native.recognize!(NUMBER)).toEqual({ known: true, lastActivityAt: '2026-03-14T13:00:34.000Z', finished: true });
    expect(await native.recognize!(NUMBER)).toEqual({ known: false });
    expect(await native.recognize!('unaccepted')).toEqual({ known: false });
  });

  it('uses a pathname tracking link rather than a legacy hash route', () => {
    const url = new URL(canadaPostTrackingUrl(NUMBER)); expect(url.pathname).toBe('/track-reperage/en/search');
    expect(url.searchParams.get('searchFor')).toBe(NUMBER); expect(url.hash).toBe('');
  });
});

describe('Canada Post links', () => {
  it.each([
    ['https://www.canadapost-postescanada.ca/track-reperage/en/details/', 'EH000000014JE'],
    ['https://www.canadapost-postescanada.ca/track-reperage/fr/details/', '7000000000000002'],
    ['https://www.canadapost-postescanada.ca/track-reperage/en#/details/', '7000000000000002'],
    ['https://www.canadapost.ca/trackweb/en#/details/', 'EH000000014JE'],
    ['https://www.canadapost-postescanada.ca/track-reperage/en/search?searchFor=', 'EH000000014JE'],
  ])('reads the number on a parcel page, %s', (link, trackingNumber) => {
    expect(parseTrackingInput(`${link}${trackingNumber}`)).toMatchObject({ source: 'link', carrier: 'canada-post', confidence: 'high', trackingNumber });
  });
});

describe('Canada Post scan vocabulary', () => {
  const scan = (cd: string, descEn: string, date: string, type = 'Info') =>
    ({ cd, descEn, type, datetime: { date, time: '12:00:00', zoneOffset: '-04:00' } });

  it('maps every recorded code to the stage it records', () => {
    for (const entry of statuses.entries) {
      if (!entry.code) continue;
      if (!/^\d+$/.test(entry.code)) { expect(canadaPostPackageStage(entry.code)).toBe(entry.stage); continue; }
      if (!('stage' in entry)) {
        expect(isKnownCanadaPostScan(entry.code)).toBe(true);
        expect(canadaPostScanStage(entry.code)).toBeNull();
        continue;
      }
      const wording = entry.wording ?? '';
      expect(canadaPostScanStage(entry.code, wording) ?? canadaPostStage(wording) ?? wordingStage(wording), entry.code).toBe(entry.stage);
    }
  });

  it('reads each wording recorded without its code, as its statuses page lists them, as the stage it records', () => {
    // A scan whose code the map does not know is read by its wording, as "Delivery Attempt Made / Rescheduled for
    // delivery next business day" is read as the attempt it reports.
    for (const entry of statuses.entries) {
      if (entry.code || !('stage' in entry)) continue;
      expect(canadaPostStage(entry.wording ?? ''), entry.wording).toBe(entry.stage);
    }
    expect(canadaPostStage('Delivery Attempt Made / Rescheduled for delivery next business day')).toBe('failed_attempt');
  });

  it('tracks mail from abroad under the sending post\'s number', async () => {
    const number = 'LX000000005JP';
    expect(normalizeCanadaPostNumber('lx 000000005 jp')).toBe(number);
    expect(canadaPostLookupKind(number)).toBe('pin');
    const payload = { pin: number, status: 'InTransit', expectedDlvryDateTime: { dlvryDate: '2026-03-20' }, events: [
      scan('0405', 'Item arrived', '2026-03-14', 'VehicleInfo'),
      scan('0410', 'Item departed', '2026-03-13', 'VehicleInfo'),
      scan('0910', 'Item was released by Customs and is now with Canada Post for processing', '2026-03-12', 'FromCust'),
      scan('0700', 'Item has arrived in Canada and will be presented for review', '2026-03-11', 'ArrivalInCanada'),
      scan('4202', 'International item has left originating country and is en route to Canada', '2026-03-10', 'InfoTId'),
      scan('4000', 'International item mailed in originating country', '2026-03-09'),
    ] };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(payload));
    const result = await new CanadaPostTracker({ fetcher }).fetch(number);
    expect(String(fetcher.mock.calls[0]![0])).toContain(`/${number}/detail`);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', expected_delivery: '2026-03-20' });
    expect(result.events?.map(event => event.stage)).toEqual(['in_transit', 'in_transit', 'in_transit', 'customs', 'in_transit', 'accepted']);
    await expect(new CanadaPostTracker({ fetcher }).fetch('LX000000006JP')).rejects.toBeInstanceOf(InvalidInputError);
  });

  it('reads an acceptance after the parcel moved on as movement, not a step back', () => {
    const p = moving();
    p.events.unshift(scan('1300', 'Item accepted', '2026-03-17'), scan('0405', 'Item arrived', '2026-03-16', 'VehicleInfo'));
    const result = parse(p, MOVING_NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Item accepted' });
    expect(result.events?.slice(0, 2).map(event => [event.provider_code, event.stage])).toEqual([['1300', 'in_transit'], ['0405', 'in_transit']]);
    // A pickup scan written after the round started moves nothing back either.
    const late = moving();
    late.events.unshift(scan('2300', 'Shipment picked up by Canada Post', '2026-03-17'), scan('0174', 'Item out for delivery', '2026-03-16', 'Out'));
    expect(parse(late, MOVING_NUMBER).events?.[0]).toMatchObject({ provider_code: '2300', stage: 'in_transit' });
  });

  it('reads a delivery notice card as a failed attempt', () => {
    const p = moving(); p.status = 'HalfDelivered';
    p.events.unshift(scan('1479', 'Notice card left indicating where and when to pick up item', '2026-03-16', 'Attempted'));
    expect(parse(p, MOVING_NUMBER)).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
  });

  it('reads a round rescheduled to the next business day as the attempt the tracking page names, under a summary still out for delivery', () => {
    const p = moving(); p.status = 'FullProgress'; p.expectedDlvryDateTime.revisedDate = '2026-03-16';
    p.events.unshift(scan('1414', 'Item rescheduled for delivery next business day.', '2026-03-16', 'Attempted'),
      scan('0172', 'Item re-routed due to processing error; Possible delay', '2026-03-16'),
      scan('0174', 'Item out for delivery', '2026-03-16', 'Out'));
    expect(parse(p, MOVING_NUMBER)).toMatchObject({ status: 'exception', current_stage: 'failed_attempt',
      last_status_text: 'Item rescheduled for delivery next business day.', expected_delivery: null });
    expect(statusMap.stage('1414', 'item rescheduled for delivery next business day.')).toBe('failed_attempt');
  });

  it('reads an item sorted to the wrong depot and sent on as movement', () => {
    const p = moving(); p.expectedDlvryDateTime.revisedDate = '2026-03-21';
    p.events.unshift(scan('0172', 'Item re-routed due to processing error; Possible delay', '2026-03-16'));
    expect(parse(p, MOVING_NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', expected_delivery: '2026-03-21' });
    expect(canadaPostStage('Item re-routed due to processing error; Possible delay')).toBe('in_transit');
  });

  it('reads a hold the recipient asked for as movement, or as ready for pickup where a post office is named', () => {
    const p = moving(); p.expectedDlvryDateTime.revisedDate = '2026-03-17';
    p.events.unshift(scan('1410', "Item on hold at recipient's request", '2026-03-17', 'Attempted'),
      scan('0500', 'Out for delivery', '2026-03-16', 'Out'));
    expect(parse(p, MOVING_NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit',
      last_status_text: "Item on hold at recipient's request", expected_delivery: '2026-03-17' });
    expect(canadaPostScanStage('1410')).toBe('in_transit');
    expect(canadaPostScanStage('1410', "Item on hold at the post office at recipient's request")).toBe('ready_for_pickup');
    // Canada Post's own delay to the next business day is no problem either.
    expect(statusMap.stage('0621', 'delivery delayed to next business day')).toBe('in_transit');
  });

  it('reads a completed customs release as movement under any code', () => {
    for (const text of ['Item was released by customs', 'Customs clearance completed', 'Item cleared customs']) {
      expect(canadaPostStage(text), text).toBe('in_transit');
    }
    for (const text of ['Item presented to customs', 'Item has not been released by customs', 'Item is awaiting customs clearance', 'Item held by customs']) {
      expect(canadaPostStage(text), text).toBe('customs');
    }
    const p = moving();
    p.events.unshift(scan('0999', 'Item was released by customs', '2026-03-16'));
    expect(parse(p, MOVING_NUMBER).events?.[0]).toMatchObject({ provider_code: '0999', stage: 'in_transit' });
  });

  it('keeps the estimate when the latest row is a notice that moves nothing', () => {
    const p = moving(); p.expectedDlvryDateTime.revisedDate = '2026-03-21';
    p.events.unshift(scan('1200', 'Expected delivery date updated', '2026-03-16'));
    const result = parse(p, MOVING_NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', expected_delivery: '2026-03-21' });
    expect(result.events?.[0]).not.toHaveProperty('stage');
  });

  it('leaves a parcel announced when its recipient has only chosen a delivery preference', () => {
    // Live shape: the summary says InTransit over nothing but the announcement and the preference.
    const p = moving();
    p.events = [scan('1225', 'Delivery preference - Deliver to post office', '2026-03-16'), scan('3000', 'Electronic information submitted by shipper', '2026-03-15')];
    expect(parse(p, MOVING_NUMBER)).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Delivery preference - Deliver to post office' });
    p.events.splice(1, 0, scan('0100', 'Item processed', '2026-03-15'));
    expect(parse(p, MOVING_NUMBER)).toMatchObject({ current_stage: 'in_transit' });
  });

  it("reads the notice of a new delivery date on Ottawa's clock, whatever its place's label", () => {
    // Live shape: two notices written a minute or two after midnight in Ottawa came labelled -07:00 and -06:00.
    const p = moving();
    p.events.unshift({ cd: '1200', descEn: 'Expected delivery date updated', type: 'Info', datetime: { date: '2026-12-22', time: '00:01:00', zoneOffset: '-07:00' },
      locationAddr: { city: 'SAMPLE TOWN', regionCd: 'BC', countryCd: 'CA' } });
    expect(parse(p, MOVING_NUMBER).events?.[0]).toMatchObject({ time: '2026-12-22T00:01:00-05:00', location: 'SAMPLE TOWN, BC' });
  });

  it('names the country an item goes to, never a province as one', () => {
    const to = (place: string | undefined, canadian: boolean | undefined, scans: object[] = []) => {
      const p = moving(); p.events.unshift(...scans); p.addtnlDestInfo = place; p.canadianDest = canadian;
      return parse(p, MOVING_NUMBER).destination_country;
    };
    expect(to('EXAMPLE SOUTH, AU', false)).toBe('AU');
    expect(to('EXAMPLE, MT, US', false)).toBe('US');
    expect(to('EXAMPLE, NL', false)).toBe('NL');
    expect(to('EXAMPLE, NL', true)).toBe('CA');
    expect(to('EXAMPLE QC', true)).toBe('CA');
    // Live shape: a letter to Italy marked as going to Canada, before and after its first scan there.
    const forwarded = scan('8901', 'International item being forwarded to destination country', '2026-03-16', 'InfoTId');
    const arrived = { ...scan('4311', 'Item has arrived in foreign country', '2026-03-17', 'InfoTId'), locationAddr: { city: 'ITEXAA', regionCd: '', countryCd: 'IT' } };
    expect(to('IT', true, [forwarded])).toBe('IT');
    expect(to(undefined, true, [arrived, forwarded])).toBe('IT');
    expect(to('EXAMPLE, NL', true, [forwarded])).toBeUndefined();
    expect(to(undefined, undefined)).toBeUndefined();
  });

  it('names the post office a parcel waits at, drops its estimate, and reads the last day a final notice counts', () => {
    const p = moving(); p.status = 'ReadyPickup'; p.expectedDlvryDateTime.revisedDate = '2026-03-21';
    p.events.unshift({ ...scan('1701', 'Item available for pickup at Post Office', '2026-03-16', 'ToRetail'),
      retailNmEn: 'EXAMPLE PHARMACY', retailLocationId: '000000', locationAddr: { city: 'EXAMPLE CITY', regionCd: 'ON', postCd: 'a'.repeat(32), countryCd: 'CA' } });
    const waiting = normalizeCarrierResult(parse(p, MOVING_NUMBER));
    expect(waiting).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'EXAMPLE PHARMACY\nEXAMPLE CITY, ON', expected_delivery: null });
    expect(waiting.pickup_deadline ?? null).toBeNull();
    p.events.unshift(scan('0156', 'Final Notice; Item will be returned to sender if not collected within 10 days', '2026-03-23'));
    expect(parse(p, MOVING_NUMBER)).toMatchObject({ pickup_point: 'EXAMPLE PHARMACY\nEXAMPLE CITY, ON', pickup_deadline: '2026-04-02' });
    // Collected there.
    p.status = 'Delivered'; p.events.unshift(scan('1498', 'Delivered', '2026-03-24', 'Delivered'));
    const collected = normalizeCarrierResult(parse(p, MOVING_NUMBER));
    expect(collected).toMatchObject({ current_stage: 'delivered', pickup_point: 'EXAMPLE PHARMACY\nEXAMPLE CITY, ON' });
    expect(collected.pickup_deadline ?? null).toBeNull();
    // Sent on from there, then delivered without a scan of the round.
    p.events.splice(1, 0, scan('0100', 'Item processed', '2026-03-23'));
    expect(normalizeCarrierResult(parse(p, MOVING_NUMBER))).not.toHaveProperty('pickup_point');
  });

  it('keeps the estimate after a customs release and a delay in transport, which are movement', () => {
    for (const [code, text] of [['0909', 'Item was released by Customs and is now with Canada Post for processing'],
      ['0162', 'Delivery may be delayed due to transportation delay']] as const) {
      const p = moving(); p.expectedDlvryDateTime.revisedDate = '2026-03-21'; p.events.unshift(scan(code, text, '2026-03-16'));
      expect(parse(p, MOVING_NUMBER), code).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', expected_delivery: '2026-03-21' });
      // The reply's own alert still withdraws it.
      p.status = 'InTransitAlert';
      expect(parse(p, MOVING_NUMBER).expected_delivery, code).toBeNull();
    }
  });

  it('names the sender the tracking page shows, and nothing masked', () => {
    const p = delivered(); p.custNm = '  Example Shop Ltd ';
    expect(parse(p).sender_name).toBe('Example Shop Ltd');
    p.custNm = 'EXA*** SHOP'; expect(parse(p)).not.toHaveProperty('sender_name');
    p.custNm = 42; expect(parse(p)).not.toHaveProperty('sender_name');
    p.custNm = '.'; expect(parse(p)).not.toHaveProperty('sender_name');
    p.custNm = 'Adresse de Retour'; expect(parse(p)).not.toHaveProperty('sender_name');
  });

  it('names no sender on a return label, whose account the parcel goes back to', () => {
    const p = delivered(); p.custNm = 'Example Shop Ltd';
    p.events.push(scan('3002', 'Electronic information submitted by shipper', '2026-03-01'));
    expect(parse(p).sender_name).toBeNull();
  });
});

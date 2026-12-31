import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../app.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { parseTrackingInput } from '../../core/detection/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, GLS_SPAIN_ENDPOINT, GLS_SPAIN_SIGNING_SECRET, GLSSpainTracker, glsSpainLookupBody, glsSpainSignature } from './adapter.js';
import { normalizeGLSSpainNumber, normalizeGLSSpainPostcode, parseGLSSpain, parseGLSSpainReply } from './parser.js';
import { GLS_SPAIN_WAY_BACK, glsSpainStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = '1000000001';
const POSTCODE = '99999';
const fixture = (name = 'delivered') => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
type Found = Record<string, unknown> & { tracking: Record<string, unknown>[]; state: Record<string, unknown> };
/** The fixture's shipment, changed by `change`. */
const shipment = (change: (found: Found) => void = () => {}) => {
  const value = fixture();
  change(value.found);
  return value;
};
const reply = (body: unknown = fixture(), status = 200) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, env: {}, trawl: null, browserExecutablePath: null,
  userAgent: 'HostAgent/1.0', recorder: { step() {}, lookup() {} } });

describe('GLS Spain direct tracking', () => {
  it('reads the scans newest first as instants, with their codes, the weight, the point and its address, the town and who received it', () => {
    const result = normalizeCarrierResult(parseGLSSpain(fixture(), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2026-03-06T10:21:00Z', delivered_at: '2026-03-06T10:21:00Z',
      expected_delivery: null, pickup_point: 'Example Point Shop\nExample Street 2\n99997 Point Town', weight_kg: 1.2,
      sender_name: 'PRIVATE SENDER', receiver_address: 'PRIVATETOWN', signed_by: 'PRIVATE RECEIVER' });
    // The repeated scan is kept once.
    expect(result.events).toHaveLength(8);
    expect(result.events!.map((event) => [event.provider_code, event.stage])).toEqual([
      ['delivered', 'delivered'], ['receivedOnParcel', 'ready_for_pickup'], ['incidence', 'in_transit'], ['incidence', 'failed_attempt'],
      ['onDelivery', 'out_for_delivery'], ['onTransit', 'in_transit'], ['picked', 'accepted'], ['dataReceived', 'registered'],
    ]);
    expect(result.events![0]).toEqual({ time: '2026-03-06T10:21:00Z', description: 'Delivered', provider_code: 'delivered',
      stage: 'delivered', stage_source: 'carrier_map' });
    expect(result.events!.every((event) => /Z$/.test(event.time ?? ''))).toBe(true);
    // The delivering agency's scans are in its town, unless the parcel goes back.
    expect(result.events!.flatMap((event) => (event.location ? [[event.description, event.location]] : [])))
      .toEqual([['Out for delivery', 'Sample Town, ES'], ['At delivery agency', 'Sample Town, ES']]);
    const back = parseGLSSpain(shipment((found) => { found.tracking[3]!.code = GLS_SPAIN_WAY_BACK; }), NUMBER);
    expect(back.events!.every((event) => !event.location)).toBe(true);
    // Its last arrival there and the rounds since: the scans before a parcel was sent on can be another agency's.
    const trip = (...codes: string[]) => parseGLSSpain(shipment((found) => {
      found.tracking = codes.map((code, index) => ({ ...found.tracking[0]!, code, at: `2026-03-0${9 - index}T06:22:00Z`,
        description: { onTransit: 'At delivery agency', onDelivery: 'Out for delivery', rechannelized: 'Rechannelized' }[code]! }));
    }), NUMBER).events!.map((event) => Boolean(event.location));
    expect(trip('onDelivery', 'onDelivery', 'onTransit', 'onDelivery', 'onTransit')).toEqual([true, true, true, false, false]);
    expect(trip('onDelivery', 'rechannelized', 'onDelivery', 'onTransit')).toEqual([true, false, false, false]);
    expect(result).not.toHaveProperty('canonical_tracking_number');
    expect(result).not.toHaveProperty('summary_only');
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE(?!TOWN| RECEIVER| SENDER)|SAMPLE|Sample(?! Town)|99998|000000000|Mon to Fri/);
    // The reason of an incidence follows its sentence, and leaves its stage.
    expect(result.events![2]!.description).toBe('Shipment redirected to GLS Point Example Point Shop (Nobody at home)');
    const absent = (reaseon: unknown) => parseGLSSpain(shipment((found) => { found.tracking[3]!.reaseon = reaseon; }), NUMBER).events![3];
    expect(absent('Doorbell out of order')).toMatchObject({ description: 'Absent (Doorbell out of order)', stage: 'failed_attempt', stage_source: 'carrier_map' });
    for (const none of [null, '', '-', 12, 'absent']) expect(absent(none)!.description, String(none)).toBe('Absent');
    expect(result).not.toHaveProperty('pickup_code');
    const metadata = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'));
    expect(metadata.tracking).toMatchObject({ adapter: 'gls-es', steps: ['direct', 'retry'],
      requirements: [expect.objectContaining({ field: 'postcode', validator: 'internationalPostcode' })] });
    expect(metadata.tracking).not.toHaveProperty('recognition');
    expect(metadata.tracking).not.toHaveProperty('localClocks');
  });

  it('reads who the parcel is for, their address and country, and keeps the person from whoever it is shared with', () => {
    const result = parseGLSSpain(shipment((found) => {
      found.tracking.splice(0, 2);
      found.state = { code: 'receivedOnParcel', description: 'Received in GLS Point', parcelShop: { pin: '4821' } };
      found.destination = { name: 'Ana Ejemplo', address: { street: 'Calle Ejemplo 1', postalCode: '99999', locality: 'Pueblo', country: 'ES' },
        phones: [{ number: '600000000' }], emails: ['ana@example.com'], nif: '00000000T', notes: 'Portal azul' };
    }), NUMBER);
    // The street, then the postcode and town.
    expect(result).toMatchObject({ sender_name: 'PRIVATE SENDER', receiver_name: 'Ana Ejemplo',
      receiver_address: 'Calle Ejemplo 1\n99999 Pueblo', destination_country: 'ES', pickup_code: '4821', delivery_note: 'Portal azul' });
    expect(JSON.stringify(result)).not.toMatch(/600000000|ana@|00000000T/);
    for (const detail of ['Ana Ejemplo', 'Calle Ejemplo', '4821', 'Portal azul']) expect(viewerText(result)).not.toContain(detail);
    expect(viewerText(parseGLSSpain(fixture(), NUMBER))).not.toContain('PRIVATE RECEIVER');
    // A bare reply names neither, and an unreadable country is no country.
    const bare = parseGLSSpain(shipment((found) => { delete found.sender; found.destination = { address: { country: 'Example' } }; }), NUMBER);
    for (const field of ['sender_name', 'receiver_name', 'receiver_address', 'destination_country']) expect(bare).not.toHaveProperty(field);
  });

  it('names the point only while the parcel waits there or once collected from it, and only when its scan names it too', () => {
    const waiting = parseGLSSpain(shipment((found) => {
      found.tracking.shift();
      found.state = { code: 'receivedOnParcel', description: 'Received in GLS Point', receiverName: 'NOT YET',
        parcelShop: { codeQr: 'PRIVATEQR', pin: '4821' }, parcelShopExpirationDate: '2026-01-15' };
    }), NUMBER);
    expect(waiting).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', last_status_text: 'Received in Example Point Shop',
      pickup_point: 'Example Point Shop\nExample Street 2\n99997 Point Town', pickup_deadline: '2026-01-15', pickup_code: '4821' });
    expect(waiting).not.toHaveProperty('delivered_at');
    expect(waiting).not.toHaveProperty('signed_by');
    expect(JSON.stringify(waiting)).not.toMatch(/PRIVATEQR/);
    // The code is no use once the parcel was collected, or after it left the point for another round.
    const pin = (tracking: { description: string; code: string; at: string }[]) => parseGLSSpain(shipment((found) => {
      found.tracking = [...tracking, ...found.tracking.slice(1)];
      found.state = { code: 'receivedOnParcel', description: 'Received in GLS Point', parcelShop: { pin: '4821' } };
    }), NUMBER);
    expect(pin([])).toMatchObject({ current_stage: 'ready_for_pickup', pickup_code: '4821' });
    expect(pin([{ description: 'Delivered', code: 'delivered', at: '2026-03-06T10:21:00Z' }])).not.toHaveProperty('pickup_code');
    expect(pin([{ description: 'Out for delivery', code: 'onDelivery', at: '2026-03-05T08:21:00Z' }])).not.toHaveProperty('pickup_code');
    const otherPoint = parseGLSSpain(shipment((found) => { (found.parcelShop as Record<string, unknown>).name = 'Another Shop'; }), NUMBER);
    expect(otherPoint).not.toHaveProperty('pickup_point');
    // Before the parcel reaches a point, the reply's point is the destination depot.
    const early = parseGLSSpain(shipment((found) => {
      found.tracking.splice(0, 4);
      found.state = { code: 'onDelivery', description: 'Out for delivery' };
    }), NUMBER);
    expect(early).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    expect(early).not.toHaveProperty('pickup_point');
    const toDoor = parseGLSSpain(shipment((found) => { found.tracking.splice(1, 3); }), NUMBER);
    expect(toDoor).toMatchObject({ status: 'delivered' });
    expect(toDoor).not.toHaveProperty('pickup_point');
  });

  it('reads when the point is open, while the parcel waits there alone', () => {
    const readAt = new Date('2026-03-04T09:00:00Z');
    const at = (schedules: unknown, address: object = {}, waits = true) => normalizeCarrierResult(parseGLSSpain(shipment((found) => {
      if (waits) {
        found.tracking.shift();
        found.state = { code: 'receivedOnParcel', description: 'Received in GLS Point' };
      }
      const point = found.parcelShop as { schedules: unknown; address: object };
      point.schedules = schedules;
      point.address = { ...point.address, ...address };
    }), NUMBER, readAt)).pickup_hours;
    const [split, short] = [[['10:00', '14:00'], ['17:00', '20:30']], [['09:30', '14:00']]];
    expect(at(['Mon to Fri, 10:00 to 14:00 and 17:00 to 20:30', 'Sat, 09:30 to 14:00'])).toEqual({ time_zone: 'Europe/Madrid', read_at: '2026-03-04T09:00:00Z',
      week: [split, split, split, split, split, short, null] });
    expect(at(['Mon a Sat, 00:00 to 23:59'])?.week).toEqual([...Array.from({ length: 6 }, () => [['00:00', '24:00']]), null]);
    expect(at(['Mon, Tue, Thur, 09:30 to 14:00', 'Wed, 10:00 to 14:00 and 12:00 to 20:00'])?.week).toEqual([short, short, null, short, null, null, null]);
    expect(at(['Monday, tues, Wednesday, Thurs, 09:30 to 14:00'])?.week).toEqual([short, short, short, short, null, null, null]);
    expect(at(['Sat, 09:30 to 14:00'], { postalCode: 35001 })?.time_zone).toBe('Atlantic/Canary');
    expect(at(['Sat, 09:30 to 14:00'], { country: 'PT', postalCode: '9999-997' })?.time_zone).toBe('Atlantic/Azores');
    for (const none of [undefined, null, '', 'Mon to Fri, 10:00 to 20:00', 7, {}, [], [null, 3], [{}], [''], ['Lunes a viernes de 10h a 20h'],
      ['Mon to Fri, 10:00 to 20:00', 'August closed'], ['Mon to Fri, 10:00 to 20:00', 'Fri, 10:00 to 15:00'], ['Fri to Mon, 10:00 to 20:00'],
      // A line that says more than its days, or names something else.
      ['Mon to Fri except holidays, 10:00 to 20:00'], ['Monday closed in August, 10:00 to 14:00'], ['Mon, Wed to Fri, 10:00 to 20:00'], ['Satellite shop, 10:00 to 20:00'],
      ['Mon to Fri, 00:00 to 00:00'], ['Mon to Fri, 10:00 to 12:00 to 20:00']]) expect(at(none), JSON.stringify(none)).toBeUndefined();
    expect(at(['Mon to Fri, 10:00 to 20:00'], {}, false)).toBeUndefined();
  });

  it('turns the scans of one minute, which the reply lists oldest first, newest first', () => {
    const result = normalizeCarrierResult(parseGLSSpain(shipment((found) => {
      const [delivered, received, redirect, absent, round, depot, again, picked, label] = found.tracking;
      absent!.at = redirect!.at;
      depot!.at = again!.at = round!.at;
      found.tracking = [delivered!, received!, absent!, redirect!, depot!, again!, round!, picked!, label!];
    }), NUMBER));
    expect(result.events!.map((event) => [event.description, event.tie_order ?? null])).toEqual([
      ['Delivered', null], ['Received in Example Point Shop', null],
      ['Shipment redirected to GLS Point Example Point Shop (Nobody at home)', 1], ['Absent', 0],
      ['Out for delivery', 1], ['At delivery agency', 0],
      ['Parcel picked up by GLS. Pending to arrive to final destination', null],
      ['Label created. The shipment has not yet been delivered to GLS by the sender', null],
    ]);
  });

  it('reads incidences by their sentence and takes the current stage from the shipment state', () => {
    const absent = parseGLSSpain(shipment((found) => {
      found.tracking.splice(0, 3);
      found.state = { code: 'incidence', description: 'Incidence' };
    }), NUMBER);
    expect(absent).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', current_stage_source: 'carrier_map', last_status_text: 'Absent' });
    expect(glsSpainStage('incidence', 'Refused by the consignee')).toEqual({ stage: 'exception', source: 'carrier_map' });
    // No round on a public holiday: the parcel is on its way, and the next round follows by itself.
    expect(glsSpainStage('incidence', 'Public holiday at destination')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    for (const sentence of ['Holiday', 'Next day scheduled delivery', 'Next day scheduled delivery (Example)']) {
      expect(glsSpainStage('incidence', sentence), sentence).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
    // Sent on to a GLS point: the collection's code can carry the sentence too.
    for (const code of ['incidence', 'picked']) {
      expect(glsSpainStage(code, 'Shipment redirected to GLS Point Example'), code).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
    expect(glsSpainStage('incidence', 'Something new')).toEqual({ stage: 'exception', source: 'carrier_map' });
    expect(glsSpainStage('pickupIncidence', 'Absent')).toEqual({ stage: 'exception', source: 'carrier_map' });
    expect(glsSpainStage('incidence', 'Delivery point non available (Closed)')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    // The round's code over a sentence that plans the delivery for the next day.
    const planned = parseGLSSpain(shipment((found) => {
      found.tracking.splice(0, 4, { code: 'onDelivery', description: 'Next day scheduled delivery', at: '2026-03-04T17:40:00Z' });
      found.state = { code: 'onDelivery', description: 'Out for delivery' };
    }), NUMBER);
    expect(planned).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Next day scheduled delivery' });
    // An incidence older scans carry gives way to the newest scan: the parcel reached the agency it had missed.
    const resolved = parseGLSSpain(shipment((found) => {
      found.tracking.splice(0, 4, { code: 'onTransit', description: 'At delivery agency', at: '2026-03-04T06:22:00Z' },
        { code: 'incidence', description: 'The shipment has not arrived the agency in charge of the distribution and has claimed it in order to '
          + 'deliver it to you as soon as possible', at: '2026-03-03T08:16:00Z' });
      found.state = { code: 'incidence', description: 'Incidence' };
    }), NUMBER);
    expect(resolved).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'At delivery agency', last_update: '2026-03-04T06:22:00Z' });
    expect(resolved.events!.slice(0, 2).map((event) => event.stage)).toEqual(['in_transit', 'exception']);
    // A state the scans do not reach yet heads the page.
    const returning = parseGLSSpain(shipment((found) => {
      found.state = { code: 'onReturn', description: 'Return delivery process', estimatedDeliveryDate: '2026-03-09' };
    }), NUMBER);
    expect(returning).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Delivered', expected_delivery: null });
    // The way back is an exception until the sender has the parcel.
    const returned = parseGLSSpain(shipment((found) => {
      found.tracking.splice(0, 1, { code: 'returned', description: 'Returned to the shipper', at: '2026-03-09T10:00:00Z' },
        { code: 'onReturn', description: 'Return delivery process', at: '2026-03-08T10:00:00Z' });
      found.state = { code: 'returned', description: 'Returned to the shipper' };
    }), NUMBER);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(returned.events!.slice(0, 2).map((event) => [event.stage, event.return_state])).toEqual([['returned', undefined], ['exception', 'under_way']]);
    // A code the map does not hold goes to the shared wording rules, and a sentence they cannot read leaves no stage.
    const unread = parseGLSSpain(shipment((found) => {
      found.tracking.unshift({ code: 'somethingNew', description: 'Zxq', at: '2026-03-07T10:00:00Z' });
      found.state = { code: 'somethingNew', description: 'Zxq' };
    }), NUMBER);
    expect(unread).toMatchObject({ status: 'unknown', last_status_text: 'Zxq', last_update: '2026-03-07T10:00:00Z' });
    expect(unread).not.toHaveProperty('current_stage');
    expect(unread).not.toHaveProperty('delivered_at');
    expect(unread.events![0]).toEqual({ time: '2026-03-07T10:00:00Z', description: 'Zxq', provider_code: 'somethingNew' });
    const stored = parseGLSSpain(shipment((found) => {
      found.tracking.unshift({ code: 'stored', description: 'Out for delivery', at: '2026-03-07T10:00:00Z' });
      found.state = { code: 'stored', description: 'Stored' };
    }), NUMBER);
    expect(stored).toMatchObject({ current_stage: 'out_for_delivery', current_stage_source: expect.stringMatching(/^wording:/) });
  });

  it('keeps the estimated delivery day of a parcel still on its way', () => {
    const onItsWay = (estimatedDeliveryDate: unknown) => parseGLSSpain(shipment((found) => {
      found.tracking.splice(0, 4);
      found.state = { code: 'onDelivery', description: 'Out for delivery', estimatedDeliveryDate };
    }), NUMBER);
    expect(onItsWay('2026-03-03').expected_delivery).toBe('2026-03-03');
    // An instant is the day in Spain.
    expect(onItsWay('2026-03-02T23:00:00Z').expected_delivery).toBe('2026-03-03');
    for (const value of ['03/03/2026', '2026-02-30', '2026-03-03T10:00:00', null]) {
      expect(onItsWay(value).expected_delivery, String(value)).toBeNull();
    }
    expect(parseGLSSpain(shipment((found) => { found.state.estimatedDeliveryDate = '2026-03-06'; }), NUMBER).expected_delivery).toBeNull();
  });

  it('names the shipment number when the lookup used a barcode or reference', () => {
    expect(parseGLSSpain(fixture(), 'privateref001')).toMatchObject({ canonical_tracking_number: NUMBER });
    expect(parseGLSSpain(shipment((found) => { found.expeditionCode = '1000000001'; }), NUMBER)).not.toHaveProperty('canonical_tracking_number');
  });

  it('keeps the weight only when the reply gives one', () => {
    for (const weight of [0, -1, '1.2', null, Number.MAX_VALUE]) {
      expect(parseGLSSpain(shipment((found) => { (found.attributes as Record<string, unknown>).weight = weight; }), NUMBER), String(weight))
        .not.toHaveProperty('weight_kg');
    }
    expect(parseGLSSpain(shipment((found) => { delete found.attributes; }), NUMBER)).not.toHaveProperty('weight_kg');
  });

  it('answers a shipment without scans from its state alone', () => {
    for (const tracking of [[], null, undefined]) {
      const result = parseGLSSpain(shipment((found) => {
        found.tracking = tracking as unknown as Found['tracking'];
        found.state = { code: 'dataReceived', description: 'Data received' };
      }), NUMBER);
      expect(result, String(tracking)).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Data received',
        last_update: null, provider_code: 'dataReceived', summary_only: true, events: [] });
    }
  });

  it('maps every recorded state, and the status map answers as the parser stages', () => {
    for (const entry of statuses.entries) {
      const description = 'wording' in entry ? entry.wording!.replace('<point>', 'Example Point Shop') : 'Any wording';
      const expected = 'stage' in entry ? { kind: 'mapped', stage: entry.stage } : { kind: 'intentional_gap', note: expect.any(String) };
      expect(statusMapAnswer({ carrier: 'gls-es', providerCode: entry.code, description }), `${entry.code} ${description}`).toEqual(expected);
      if ('stage' in entry) expect(glsSpainStage(entry.code, description)).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'gls-es', providerCode: 'incidence', description: '  ABSENT ' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(statusMapAnswer({ carrier: 'gls-es', providerCode: 'incidence', description: 'Absent (Doorbell out of order)' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    for (const code of ['constructor', 'toString', 'Delivered', null]) {
      expect(statusMapAnswer({ carrier: 'gls-es', providerCode: code, description: 'Delivered' }), String(code)).toEqual({ kind: 'unknown' });
    }
  });

  it('validates the reply and its scans', () => {
    for (const value of [null, [], {}, { found: [] }, { found: 'x' }]) {
      expect(() => parseGLSSpain(value, NUMBER), JSON.stringify(value)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const broken: [string, (found: Found) => void][] = [
      ['no shipment number', (found) => { delete found.expeditionCode; }],
      ['a shipment number with letters', (found) => { found.expeditionCode = 'GLS1'; }],
      ['a shipment number as an object', (found) => { found.expeditionCode = { value: 1 }; }],
      ['no state', (found) => { delete (found as Record<string, unknown>).state; }],
      ['a state without its code', (found) => { delete found.state.code; }],
      ['a scan list that is not one', (found) => { found.tracking = 'x' as unknown as Found['tracking']; }],
      ['too many scans', (found) => { found.tracking = Array.from({ length: 501 }, () => found.tracking[0]!); }],
      ['a scan that is not an object', (found) => { found.tracking.unshift('Delivered' as unknown as Record<string, unknown>); }],
      ['a scan without wording', (found) => { found.tracking[0]!.description = ' '; }],
      ['a scan without a code', (found) => { delete found.tracking[0]!.code; }],
      ['a clock without an offset', (found) => { found.tracking[0]!.at = '2026-03-06T10:21:00'; }],
      ['an impossible clock', (found) => { found.tracking[0]!.at = '2026-02-30T10:21:00Z'; }],
      ['a clock as a number', (found) => { found.tracking[0]!.at = 1772792460000; }],
      ['no wording at all', (found) => { found.tracking = []; found.state.description = ''; }],
    ];
    for (const [name, change] of broken) {
      expect(() => parseGLSSpain(shipment(change), NUMBER), name).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    // A scan without a clock keeps its place without one.
    const undated = parseGLSSpain(shipment((found) => { found.tracking[1]!.at = null; }), NUMBER);
    expect(undated.events![1]).toEqual({ description: 'Received in Example Point Shop', provider_code: 'receivedOnParcel',
      stage: 'ready_for_pickup', stage_source: 'carrier_map' });
  });

  it('knows a missing shipment only from the 404 with its not-found error', () => {
    expect(() => parseGLSSpainReply(404, fixture('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const payload of [
      { error: { status: 404, name: 'NotFoundError', message: 'Not found', details: 'routeNotFound' } },
      { error: { status: 404, name: 'Error', details: 'notFound' } },
      { ...fixture('not-found'), found: fixture().found }, {}, null, 'Not Found',
    ]) {
      expect(() => parseGLSSpainReply(404, payload, NUMBER), JSON.stringify(payload)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    // An error with a success status is not an answer either.
    expect(() => parseGLSSpainReply(200, fixture('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseGLSSpainReply(200, fixture(), NUMBER)).toMatchObject({ status: 'delivered' });
  });

  it('accepts numbers and references of letters and digits, with a delivery postcode', () => {
    expect(normalizeGLSSpainNumber(' 1000-000 001 ')).toBe(NUMBER);
    expect(normalizeGLSSpainNumber('privateref001')).toBe('PRIVATEREF001');
    for (const number of ['1234', 'REF_1', 'REF/1', '1'.repeat(41), `${'1'.repeat(70)}`]) {
      expect(() => normalizeGLSSpainNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    expect(normalizeGLSSpainPostcode(' 99999 ')).toBe(POSTCODE);
    for (const postcode of ['9999-999', '9999999', '9999 999']) expect(normalizeGLSSpainPostcode(postcode), postcode).toBe('9999-999');
    expect(normalizeGLSSpainPostcode('ad 999')).toBe('AD 999');
    for (const postcode of ['', '  ', null, undefined]) {
      expect(() => normalizeGLSSpainPostcode(postcode), String(postcode)).toThrow(expect.objectContaining({ kind: 'input_required', field: 'postcode' }));
    }
    for (const postcode of ['ABCDE', '99', '99999/1']) {
      expect(() => normalizeGLSSpainPostcode(postcode), postcode).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    expect(glsSpainLookupBody(NUMBER, POSTCODE)).toBe('{"find":{"reference":"1000000001","destination":{"address":{"postalCode":"99999"}}}}');
  });

  it('reads GLS Spain links', () => {
    for (const link of [`https://mygls.gls-spain.es/e/?codigo=${NUMBER}`, `https://mygls.gls-spain.es/e/${NUMBER}/${POSTCODE}`,
      `https://mygls.gls-spain.es/e/${NUMBER}/9999-999/es`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: NUMBER, carrier: 'gls-es', source: 'link' });
    }
  });

  it('takes GLS Portugal\'s shipments, links and name, which the same service answers', () => {
    for (const link of [`https://mygls.gls-portugal.pt/e/${NUMBER}/9999-999/pt`, `https://mygls.gls-portugal.pt/e/?codigo=${NUMBER}`,
      `https://gls-group.com/PT/pt/receber-envios/seguir-envio/?match=${NUMBER}`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: NUMBER, carrier: 'gls-es', source: 'link' });
    }
    expect(carrierIdFromName('GLS Portugal')).toBe('gls-es');
  });

  it('signs one lookup with the number and postcode, the host agent and no session', async () => {
    const now = new Date('2026-03-06T12:00:00.000Z');
    const fetcher = vi.fn<typeof fetch>(async (url, init): Promise<Response> => {
      expect(String(url)).toBe(GLS_SPAIN_ENDPOINT);
      expect(init?.method).toBe('POST');
      expect(init?.body).toBe(glsSpainLookupBody(NUMBER, POSTCODE));
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      const headers = new Headers(init?.headers);
      expect(Object.fromEntries(headers)).toEqual({
        accept: 'application/json', 'accept-language': 'en_US', 'content-type': 'application/json; charset=utf-8', 'mygls-agent': 'pwa',
        'user-agent': 'HostAgent/1.0', 'x-timestamp': '2026-03-06T12:00:00.000Z',
        'x-signature': glsSpainSignature('2026-03-06T12:00:00.000Z', GLS_SPAIN_SIGNING_SECRET),
      });
      return reply();
    });
    const tracker = new GLSSpainTracker({ fetcher, userAgent: 'HostAgent/1.0', now: () => now });
    expect(await tracker.fetch('1000 000 001', ' 99999 ')).toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(glsSpainSignature('2026-03-06T12:00:00.000Z', 'synthetic'))
      .toBe('43e4df0f7810e72038dd37836f8bf77c5a76b6150b270c1de46950ad3217ce65');
    const instance = adapter(environment(fetcher));
    expect(instance).not.toHaveProperty('recognize');
    await expect(instance.track({ number: '1234', postcode: POSTCODE })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(instance.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'input_required', field: 'postcode' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps the failure taxonomy, retries a failed connection once with a new signature and bounds bodies', async () => {
    for (const [body, status, kind] of [
      [{ error: { status: 500, name: 'InternalError' } }, 500, 'indeterminate'],
      [{ error: { status: 403, name: 'ForbiddenError', message: 'Invalid signature' } }, 403, 'challenge'],
      [{ error: { status: 401, name: 'InvalidCredentialsError', message: 'Invalid timestamp' } }, 401, 'challenge'],
      ['', 429, 'rate_limited'], ['', 503, 'maintenance'], ['', 400, 'transport'],
      ['<html><title>Just a moment...</title></html>', 200, 'challenge'],
      ['<!doctype html><html><body>Maintenance</body></html>', 200, 'indeterminate'],
      ['<html><body><div class="cf-turnstile"></div></body></html>', 404, 'challenge'],
      ['{"found":', 200, 'schema'],
    ] as const) {
      const fetcher = vi.fn(async () => reply(body, status)) as unknown as typeof fetch;
      await expect(new GLSSpainTracker({ fetcher }).fetch(NUMBER, POSTCODE), `${status} ${JSON.stringify(body).slice(0, 30)}`)
        .rejects.toMatchObject({ kind });
    }
    const stamps: string[] = [];
    let clock = Date.parse('2026-03-06T12:00:00.000Z');
    const flaky = vi.fn<typeof fetch>(async (_url, init) => {
      stamps.push(new Headers(init?.headers).get('x-timestamp')!);
      if (stamps.length === 1) throw new TypeError('fetch failed');
      return reply();
    });
    const tracker = new GLSSpainTracker({ fetcher: flaky, now: () => new Date(clock += 1_000) });
    expect(await tracker.fetch(NUMBER, POSTCODE)).toMatchObject({ status: 'delivered' });
    expect(stamps).toEqual(['2026-03-06T12:00:01.000Z', '2026-03-06T12:00:02.000Z']);
    const absentOnce = vi.fn(async () => reply(fixture('not-found'), 404));
    await expect(new GLSSpainTracker({ fetcher: absentOnce as unknown as typeof fetch }).fetch(NUMBER, POSTCODE))
      .rejects.toMatchObject({ kind: 'not_found' });
    expect(absentOnce).toHaveBeenCalledTimes(1);
    const large = vi.fn(async () => new Response(new Uint8Array(600_000))) as unknown as typeof fetch;
    await expect(new GLSSpainTracker({ fetcher: large }).fetch(NUMBER, POSTCODE)).rejects.toThrow('unexpectedly large');
  });

  it('honors cancellation and the whole-lookup budget', async () => {
    const immediate = vi.fn(async () => reply()) as unknown as typeof fetch;
    await expect(new GLSSpainTracker({ fetcher: immediate }).fetch(NUMBER, POSTCODE, { signal: AbortSignal.abort() })).rejects.toBeInstanceOf(Error);
    await expect(new GLSSpainTracker({ fetcher: immediate }).fetch(NUMBER, POSTCODE, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(immediate).not.toHaveBeenCalled();
    // A request that hangs ends with the budget, retried at most once.
    const slow = vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    await expect(new GLSSpainTracker({ fetcher: slow }).fetch(NUMBER, POSTCODE, { budgetMs: 20.5 }))
      .rejects.toMatchObject({ kind: expect.stringMatching(/^(?:transport|budget)$/) });
    expect(slow.mock.calls.length).toBeLessThanOrEqual(2);
  });
});

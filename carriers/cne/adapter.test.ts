import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { carrierDefinition } from '../../core/catalog/index.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { scanTemplate } from '../../core/status/templates.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, CneTracker } from './adapter.js';
import { normalizeCneNumber, parseCne } from './parser.js';

const NUMBER = '3A5V000000001';
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/returned.json', import.meta.url), 'utf8'));
const HANDOFF_NUMBER = '3A5V000000002';
const handoffFixture = () => JSON.parse(readFileSync(new URL('./fixtures/delivered-handoff.json', import.meta.url), 'utf8'));
afterEach(() => vi.restoreAllMocks());

describe('CNE response projection', () => {
  it('binds the shipment and reverses oldest-first history, keeping zone-less clocks as wall clocks', () => {
    const result = parseCne(fixture(), NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map',
      destination_country: 'SA', last_update: null, last_update_local: '2026-01-04T14:32:41' });
    expect(result.events?.map(event => event.stage)).toEqual(['returned', 'exception', 'in_transit', 'accepted', 'registered']);
    expect(result.events?.[0]).toMatchObject({ local_time: '2026-01-04T14:32:41', location: 'CN.Example Sort Facility' });
    expect(result.events?.map(event => event.local_time)).toEqual(['2026-01-04T14:32:41', '2026-01-03T01:02:08',
      '2026-01-02T19:47:49', '2026-01-02T12:47:13', '2026-01-01T10:21:12']);
    expect(result.events?.every(event => event.time === undefined && event.provider_time_text === undefined)).toBe(true);
    expect(result.delivery_tracking_number).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('PRIVATE-SYNTHETIC');
    expect(carrierDefinition('cne').tracking).toMatchObject({ localClocks: true });
  });

  it.each(['different', 'missing', 'conflicting'])('rejects %s source identity', mode => {
    const payload = fixture();
    if (mode === 'different') payload.Response_Info.trackingNbr = '3A5V999999999';
    if (mode === 'missing') delete payload.Response_Info.trackingNbr;
    if (mode === 'conflicting') payload.Response_Info.Number_t = '3A5V999999999';
    expect(() => parseCne(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('distinguishes the exact absent-order reply from rejections and contradictory negatives', () => {
    expect(() => parseCne({ ReturnValue: 0, cMess: '订单不存在' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const unknown = { ReturnValue: -5555, cMess: `查询的号码不存在:【${NUMBER}】`, lastMileSupplier: { enName: 'CNE Express', code: 'CNE' } };
    expect(() => parseCne(unknown, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const payload of [{ ReturnValue: -5555, cMess: '' }, { ...unknown, cMess: '查询的号码不存在:【3A5V999999999】' }, { ReturnValue: 0, cMess: 'busy' },
      { ReturnValue: 0, cMess: '订单不存在', Response_Info: fixture().Response_Info }]) {
      expect(() => parseCne(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(() => parseCne({ ReturnValue: '1' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('requires a nonempty bounded history and rejects malformed rows', () => {
    const payload = fixture(); payload.trackingEventList = [];
    expect(() => parseCne(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const row of [null, {}, { details: [] }]) {
      const malformed = fixture(); malformed.trackingEventList.unshift(row);
      expect(() => parseCne(malformed, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    payload.trackingEventList = Array.from({ length: 1001 }, () => fixture().trackingEventList[0]);
    expect(() => parseCne(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it.each(['2026-01-04T14:32:41+99:00', '2026-01-04T14:32:41+02:99', '2026-01-04T14:32:41+14:01', '2026-02-30T14:32:41Z',
    '2026-02-30 14:32:41', '2026-01-04 24:00:00', '2026-01-04 14:32'])('keeps an invalid clock unresolved: %s', clock => {
    const payload = fixture(); payload.trackingEventList.at(-1).date = clock;
    const result = parseCne(payload, NUMBER);
    expect(result.last_update).toBeNull(); expect(result.last_update_local).toBeUndefined();
    expect(result.events?.[0]).toMatchObject({ provider_time_text: clock });
    expect(result.events?.[0]?.time).toBeUndefined(); expect(result.events?.[0]?.local_time).toBeUndefined();
  });

  it('notes where a partner\'s delivery says the parcel was left', () => {
    const left = (details: string) => {
      const payload = fixture(); delete payload.Response_Info.status; payload.trackingEventList.at(-1).details = details;
      return parseCne(payload, NUMBER);
    };
    for (const [details, note] of [['【Example Town】Delivered, Receiver Type:【Mail box】.', 'Mail box'],
      ['Parcel has been delivered.(Front door)', 'Front door'], ['Delivered - left as authorised', 'left as authorised'],
      ['Your parcel has been delivered in your letter box.', 'letter box'], ['配達完了【宅配BOX】', '宅配BOX']] as const) {
      expect(left(details)).toMatchObject({ status: 'delivered', delivery_note: note });
      expect(viewerText(left(details))).not.toContain(note);
    }
    for (const details of ['Delivered', '【Example Town】Delivered, Receiver Type:【Recipient】.', 'Parcel has been delivered.(Ann Example)']) {
      expect(left(details).delivery_note).toBeUndefined();
    }
  });

  it("reads a partner's town whose letters the feed misread", () => {
    const payload = fixture(); payload.trackingEventList.at(-1).place = 'KÃ¶ln';
    expect(parseCne(payload, NUMBER).events?.[0]).toMatchObject({ location: 'Köln' });
  });

  it('uses explicit instants without borrowing older clocks or changing source order', () => {
    const payload = fixture(); delete payload.Response_Info.status;
    payload.trackingEventList.at(-1).details = 'Delivered';
    payload.trackingEventList.at(-1).date = '2026-01-04T14:32:41+08:00';
    const placed = parseCne(payload, NUMBER);
    expect(placed).toMatchObject({ status: 'delivered', last_update: '2026-01-04T14:32:41+08:00', delivered_at: '2026-01-04T14:32:41+08:00' });
    expect(placed.last_update_local).toBeUndefined(); expect(placed.events?.[1]?.local_time).toBe('2026-01-03T01:02:08');
    payload.trackingEventList.at(-1).date = 'invalid';
    payload.trackingEventList[0].date = '2026-01-01T00:00:00Z';
    const result = parseCne(payload, NUMBER);
    expect(result.last_update).toBeNull(); expect(result.delivered_at).toBeUndefined();
    expect(result.last_update_local).toBeUndefined();
    expect(result.events?.at(-1)?.time).toBe('2026-01-01T00:00:00Z');
  });

  it('follows a named last-mile supplier and its transfer number through to delivery', () => {
    const result = parseCne(handoffFixture(), HANDOFF_NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', destination_country: 'GB',
      delivery_carrier: 'royal-mail', delivery_tracking_number: 'ZZ000000005GB', last_status_text: 'Signature Obtained；Signature Obtained.' });
    expect(result.events?.map(event => [event.stage, event.stage_source])).toEqual([
      ['delivered', 'carrier_map'], ['in_transit', 'carrier_map'], ['in_transit', 'wording:language'], ['in_transit', 'carrier_map'],
      ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'],
      ['accepted', 'carrier_map'], ['registered', 'carrier_map'],
    ]);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-02-10T12:00:00' });
    // The summary's delivery date is the last scan's clock in Britain turned into Beijing's.
    expect(result.delivered_at).toBe('2026-02-10T20:00:00+08:00');
  });

  it('reads its own labels in any capitalisation, the arrival in the destination country and at its sorting centre as transit', () => {
    for (const details of ['Arrived at destination', 'Arrived At Destination', 'ARRIVED AT CNE FACILITY', 'your shipment has arrived at sorting center',
      'Your shipment is in process at sorting center', 'Handled by local carrier',
      'Your shipment has been processed at sorting center and ready for shipping', 'Your shipment has departed from the transit origin',
      'Your shipment has arrived at the transit destination', 'The shipment has been processed in the parcel center of origin.',
      'The shipment has been processed in the destination parcel center.',
      'Parcel departed from Facility.', 'A Packstation was selected as the new delivery address.',
      'The shipment has been processed in the mail center.', 'Despatched and en route to Inpost', 'Arrived At Warehouse',
      'Under aircargo transportation']) {
      const payload = handoffFixture();
      payload.trackingEventList.push({ date: '2026-02-11 09:00:00', details, place: 'Example City', state: '2' });
      expect(parseCne(payload, HANDOFF_NUMBER).events?.[0]).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
    }
    // DHL's round as CNE relays it, under the same shipping code.
    const round = handoffFixture();
    round.trackingEventList.push({ date: '2026-02-11 09:00:00', details: 'The shipment has been loaded onto the delivery vehicle.', place: 'Example City', state: '2' });
    expect(parseCne(round, HANDOFF_NUMBER).events?.[0]).toMatchObject({ stage: 'out_for_delivery', stage_source: 'carrier_map' });
    // CTT Express's statuses in Spain, "label,explanation", whose explanation the shared rules must not read.
    for (const [details, state, stage] of [
      ['Pendiente de recepción en CTT Express,Ya tenemos todos los detalles de tu envío. Te lo entregaremos muy pronto.', '', 'registered'],
      ['Enviado,Te entregaremos tu envío lo antes posible.', '2', 'in_transit'],
      ['En reparto,Tu envío está en reparto, se entregará en el día de hoy.', '2', 'out_for_delivery'],
      ['Entregado,Ya hemos entregado tu envío. ¿Qué te ha parecido nuestro servicio?', '3', 'delivered'],
      // Its incident on the round whose explanation says the recipient could not be reached.
      ['Incidencia en el reparto,Lo sentimos.No hemos podido realizar la entrega de tu envío.No pudimos contactar contigo', '9', 'failed_attempt'],
      // The same statuses as results show them.
      ['Pendiente de recepción en CTT Express. Ya tenemos todos los detalles de tu envío. Te lo entregaremos muy pronto.', '', 'registered'],
      ['En reparto. Tu envío está en reparto, se entregará en el día de hoy.', '2', 'out_for_delivery'],
      ['Entregado. Ya hemos entregado tu envío. ¿Qué te ha parecido nuestro servicio?', '3', 'delivered'],
      ['Incidencia en el reparto. Lo sentimos. No hemos podido realizar la entrega de tu envío. No pudimos contactar contigo', '9', 'failed_attempt'],
      // YWE's scans in the United States, in its words.
      ['Parcel received by Transit Facility.', '2', 'in_transit'], ['Parcel departed from Transit Facility.', '2', 'in_transit'],
      ['In Transit to Next Facility.', '2', 'in_transit'], ['Parcel is out for delivery.', '2', 'out_for_delivery'],
      ['Parcel has been delivered.(Front door)', '3', 'delivered'],
      // Its order, written once CNE ships the parcel, is no step back to the start.
      ['Shipping Order Created.', '2', 'in_transit'],
    ] as const) {
      const relayed = handoffFixture();
      relayed.trackingEventList.push({ date: '2026-02-11 09:00:00', details, place: '', state });
      expect(parseCne(relayed, HANDOFF_NUMBER).events?.[0], details).toMatchObject({ stage, stage_source: 'carrier_map' });
    }
    // The courier takes the parcel out under CNE's shipping code.
    const out = handoffFixture();
    out.trackingEventList.push({ date: '2026-02-11 08:00:00', details: 'Your shipment is out for delivery', place: 'Example City', state: '2' });
    expect(parseCne(out, HANDOFF_NUMBER).events?.[0]).toMatchObject({ stage: 'out_for_delivery', stage_source: 'carrier_map' });
    // The courier found no one at home: a failed attempt under CNE's exception code.
    const payload = handoffFixture();
    payload.trackingEventList.push({ date: '2026-02-11 15:00:00', details: 'Your shipment delivery attempt failed [Recipient not at home]', place: 'Example City', state: '9' });
    expect(parseCne(payload, HANDOFF_NUMBER).events?.[0]).toMatchObject({ stage: 'failed_attempt', stage_source: 'carrier_map' });
  });

  it('reads DHL’s rows after it sent the parcel back as the way back, and its delivery there as the return', () => {
    const payload = handoffFixture();
    payload.Response_Info.status = '2';
    const row = (day: string, details: string, state: string) => ({ date: `2026-02-${day}T08:00:00+01:00`, details, place: '', state });
    payload.trackingEventList.push(row('11', 'The shipment has been loaded onto the delivery vehicle.', '2'),
      row('12', 'The recipient could not be found at the address on the shipment.', '9'),
      row('13', 'Unfortunately delivery of the shipment was not possible. The shipment is returned to the sender.', '8'),
      row('14', 'The shipment has been processed in the parcel center of origin.', '2'),
      row('15', 'The shipment has been loaded onto the delivery vehicle.', '2'), row('16', 'Delivery successful', '3'));
    const result = parseCne(payload, HANDOFF_NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.events?.slice(0, 6).map((event) => [event.stage, event.provider_leg])).toEqual([['returned', 'return'], ['exception', 'return'],
      ['exception', 'return'], ['exception', undefined], ['failed_attempt', undefined], ['out_for_delivery', undefined]]);
    // CNE's code for a return is no return until the sender has the parcel.
    const open = structuredClone(payload); open.Response_Info.status = '8'; open.trackingEventList.pop();
    expect(parseCne(open, HANDOFF_NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map' });
    // CNE's own status calls the last delivery one, whoever got the parcel.
    payload.Response_Info.status = '3';
    expect(parseCne(payload, HANDOFF_NUMBER)).toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map' });
    expect(parseCne(payload, HANDOFF_NUMBER)).not.toHaveProperty('delivered_at');
  });

  it('reads its labels for the destination network’s arrival and hand-over on Beijing time, and leaves its other rows abroad on wall clocks', () => {
    const payload = handoffFixture();
    payload.Response_Info.status = '2'; payload.Response_Info.Destination = 'CH';
    payload.trackingEventList.splice(4);
    payload.trackingEventList.push(
      { date: '2026-02-05 08:05:00', place: 'Zurich Airport - Switzerland', details: 'Arrived at Import Airport', state: 2 },
      { date: '2026-02-06 03:44:00', place: 'EXAMPLELAND', details: 'Arrived at destination', state: 2 },
      { date: '2026-02-06 04:14:00', place: 'EXAMPLELAND', details: 'HANDLED BY LOCAL CARRIER；Example partner note.', state: 2 },
      { date: '2026-02-06 09:30:00', place: 'Zurich', details: 'Accepted, Hub Facility', state: 2 },
    );
    const result = parseCne(payload, HANDOFF_NUMBER);
    expect(result.events?.slice(0, 4).map(event => [event.description, event.time, event.local_time])).toEqual([
      // A partner's own wording keeps its wall clock, and so does the import airport's row.
      ['Accepted, Hub Facility', undefined, '2026-02-06T09:30:00'],
      ['HANDLED BY LOCAL CARRIER；Example partner note.', '2026-02-06T04:14:00+08:00', undefined],
      ['Arrived at destination', '2026-02-06T03:44:00+08:00', undefined],
      ['Arrived at Import Airport', undefined, '2026-02-05T08:05:00'],
    ]);
    // Places date the wall clocks; the rows CNE writes on Beijing time keep their instants.
    const dated = dateLocalClocks('cne', result);
    expect(dated.events?.slice(0, 4).map(event => [event.time, event.time_zone])).toEqual([
      ['2026-02-06T09:30:00+01:00', 'Europe/Zurich'],
      ['2026-02-06T04:14:00+08:00', undefined],
      ['2026-02-06T03:44:00+08:00', undefined],
      ['2026-02-05T08:05:00+01:00', 'Europe/Zurich'],
    ]);
    payload.trackingEventList.pop();
    expect(parseCne(payload, HANDOFF_NUMBER)).toMatchObject({ last_update: '2026-02-06T04:14:00+08:00' });
    expect(parseCne(payload, HANDOFF_NUMBER)).not.toHaveProperty('last_update_local');
  });

  it("reads DHL's notice of a Packstation on Germany's clock, also while CNE has the parcel in China", () => {
    const payload = handoffFixture();
    payload.Response_Info.status = '2'; payload.Response_Info.Destination = 'DE';
    payload.trackingEventList.splice(0, Infinity,
      { date: '2026-02-01 09:00:00', place: 'CN.CNE East China Sort Facility', details: 'Shipment Processed', state: 1 },
      { date: '2026-02-01 20:16:00', place: '', details: 'A Packstation was selected as the new delivery address.', state: '' },
      { date: '2026-02-02 21:18:00', place: 'CN.CNE East China Sort Facility', details: 'Shipment Loaded', state: 1 },
    );
    expect(dateLocalClocks('cne', parseCne(payload, HANDOFF_NUMBER)).events?.map(event => event.time)).toEqual([
      '2026-02-02T21:18:00+08:00', '2026-02-01T20:16:00+01:00', '2026-02-01T09:00:00+08:00',
    ]);
  });

  it('gives a scan written at midnight to the second as its day alone', () => {
    const payload = handoffFixture();
    payload.Response_Info.status = '3'; payload.Response_Info.Destination = 'LU';
    payload.trackingEventList.push(
      { date: '2026-02-08 00:00:00', place: 'Belgium', details: 'Arrived At The Delivery Company', state: 2 },
      { date: '2026-02-10 00:00:00', place: '', details: 'Votre colis est en cours de distribution par le livreur', state: 2 },
      { date: '2026-02-10 00:00:00', place: '', details: 'Votre colis a été livré', state: 3 },
    );
    const result = dateLocalClocks('cne', parseCne(payload, HANDOFF_NUMBER));
    expect(result).toMatchObject({ current_stage: 'delivered', last_update_local: '2026-02-10' });
    expect(result.events?.slice(0, 3).map(event => [event.stage, event.time, event.local_time])).toEqual([
      ['delivered', undefined, '2026-02-10'], ['out_for_delivery', undefined, '2026-02-10'], ['in_transit', undefined, '2026-02-08'],
    ]);
  });

  it("reads CTT Express's relayed statuses two hours after its instants, whatever Madrid's offset", () => {
    const payload = handoffFixture();
    payload.trackingEventList.push(
      { date: '2026-11-02 17:50:46', place: '', details: 'Pendiente de recepción en CTT Express,Ya tenemos todos los detalles de tu envío.', state: '' },
      { date: '2026-11-15 08:49:06', place: 'EXAMPLE CITY', details: 'Enviado,Te entregaremos tu envío lo antes posible.', state: '2' },
      { date: '2026-07-16 15:27:44', place: 'EXAMPLE CITY', details: 'Entregado,Ya hemos entregado tu envío.', state: '3' },
    );
    const times = new Map(parseCne(payload, HANDOFF_NUMBER).events?.map(event => [event.description, [event.time, event.local_time]]));
    expect(times.get('Pendiente de recepción en CTT Express,Ya tenemos todos los detalles de tu envío.')).toEqual(['2026-11-02T17:50:46+02:00', undefined]);
    expect(times.get('Enviado,Te entregaremos tu envío lo antes posible.')).toEqual(['2026-11-15T08:49:06+02:00', undefined]);
    expect(times.get('Entregado,Ya hemos entregado tu envío.')).toEqual(['2026-07-16T15:27:44+02:00', undefined]);
    // Bound for Portugal, CTT Portugal's steps come an hour after the scan, winter and summer: CTT Portugal's own
    // rows give the round at 08:03:23 UTC and the delivery at 14:27:44 Lisbon time.
    payload.Response_Info.Destination = 'PT';
    payload.trackingEventList.push(
      { date: '2026-11-16 09:03:23', place: 'EXAMPLE CITY', details: 'En reparto,Hoy te entregaremos tu envío.', state: '2' },
    );
    const portugal = new Map(parseCne(payload, HANDOFF_NUMBER).events?.map(event => [event.description, event.time]));
    expect(portugal.get('En reparto,Hoy te entregaremos tu envío.')).toBe('2026-11-16T09:03:23+01:00');
    expect(portugal.get('Entregado,Ya hemos entregado tu envío.')).toBe('2026-07-16T15:27:44+01:00');
    // CTT Express's own steps in Spain keep their two hours.
    expect(portugal.get('Enviado,Te entregaremos tu envío lo antes posible.')).toBe('2026-11-15T08:49:06+02:00');
  });

  it('gives the day CTT Express names for the delivery, until a later scan, a missed round or the delivery', () => {
    const parse = (...rows: Array<[string, string, string]>) => {
      const payload = handoffFixture();
      payload.Response_Info.status = '2';
      payload.trackingEventList.push(...rows.map(([date, details, state]) => ({ date, place: 'EXAMPLE CITY', details, state })));
      return parseCne(payload, HANDOFF_NUMBER);
    };
    const named: [string, string, string] = ['2026-12-03 13:36:20', 'Enviado,Te entregaremos tu envío en el día lunes, 7 de diciembre de 2026.', '2'];
    expect(parse(named)).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-12-07' });
    expect(parse(named, ['2026-12-07 09:10:00', 'En reparto,Hoy te entregaremos tu envío.', '2'])).toMatchObject({ expected_delivery: '2026-12-07' });
    expect(parse(named, ['2026-12-08 09:10:00', 'Enviado,Te entregaremos tu envío lo antes posible.', '2'])).not.toHaveProperty('expected_delivery');
    expect(parse(named, ['2026-12-06 12:10:00', 'Entregado,Ya hemos entregado tu envío.', '3'])).not.toHaveProperty('expected_delivery');
    // A missed round undoes the day, also once the parcel moves again on it.
    expect(parse(named, ['2026-12-07 12:10:00', 'Incidencia en el reparto,Lo sentimos.No hemos podido realizar la entrega de tu envío.No pudimos contactar contigo', '9'],
      ['2026-12-07 18:10:00', 'Enviado,Te entregaremos tu envío lo antes posible.', '2'])).not.toHaveProperty('expected_delivery');
  });

  it("reads the rows at InPost's sites in Britain an hour after InPost's instants", () => {
    const payload = handoffFixture();
    payload.trackingEventList.push(
      { date: '2026-12-18 07:12:31', place: 'EXAMPLETOWN HOME DELIVERY', details: 'Out for delivery', state: '2' },
      { date: '2026-12-18 07:11:40', place: 'EXAMPLETOWN HOME DELIVERY', details: 'Driver enroute', state: '2' },
      { date: '2026-12-17 23:41:05', place: 'EXAMPLE-ON-SEA TERMINAL', details: 'Sort - loaded to trailer', state: '2' },
      { date: '2026-12-17 21:10:00', place: 'EXAMPLE', details: 'In transit', state: '2' },
    );
    const rows = new Map(parseCne(payload, HANDOFF_NUMBER).events?.map(event => [event.description, [event.time, event.local_time, event.stage]]));
    expect(rows.get('Out for delivery')).toEqual(['2026-12-18T07:12:31+01:00', undefined, 'out_for_delivery']);
    expect(rows.get('Driver enroute')?.[2]).toBe('out_for_delivery');
    expect(rows.get('Sort - loaded to trailer')).toEqual(['2026-12-17T23:41:05+01:00', undefined, 'in_transit']);
    // A place that names no such site says nothing of its clock.
    expect(rows.get('In transit')).toEqual([undefined, '2026-12-17T21:10:00', 'in_transit']);
  });

  it("reads iMile's rows, which open with its centre's name in 【】, on Beijing's clock", () => {
    const rows = (...details: string[]) => {
      const payload = handoffFixture();
      payload.trackingEventList.push(...details.map((words, index) => ({ date: `2026-12-18 1${index}:20:30`, place: '', details: words, state: '2' })));
      return new Map(parseCne(payload, HANDOFF_NUMBER).events?.map((event) => [event.description, event.time ?? event.local_time]));
    };
    const relayed = rows('【iMile Exampletown DC Center】Received.', '【C1234】Arrived.', 'Arrived at parcel shop');
    expect(relayed.get('【iMile Exampletown DC Center】Received.')).toBe('2026-12-18T10:20:30+08:00');
    expect(relayed.get('【C1234】Arrived.')).toBe('2026-12-18T11:20:30+08:00');
    expect(relayed.get('Arrived at parcel shop')).toBe('2026-12-18T12:20:30');
    // A name in 【】 alone is not iMile's.
    expect(rows('【Exampletown】Sample words').get('【Exampletown】Sample words')).toBe('2026-12-18T10:20:30');
  });

  it('names a supplier only with the transfer number it tracks', () => {
    const payload = handoffFixture(); payload.Response_Info.Number_t = HANDOFF_NUMBER; delete payload.Response_Info.transNbr;
    const result = parseCne(payload, HANDOFF_NUMBER);
    expect(result.delivery_carrier).toBeUndefined(); expect(result.delivery_tracking_number).toBeUndefined();
    expect(deliveryHandoff('cne', HANDOFF_NUMBER, result)).toBeNull();
  });

  it('names no carrier for a supplier outside the catalog and follows no unnamed transfer', () => {
    const payload = handoffFixture(); payload.lastMileSupplier = { enName: 'Example Courier', code: 'XX Example' };
    Object.assign(payload.Response_Info, { transNbr: 'EXAMPLE0001', Number_t: 'EXAMPLE0001' });
    expect(parseCne(payload, HANDOFF_NUMBER)).toMatchObject({ delivery_tracking_number: 'EXAMPLE0001' });
    expect(parseCne(payload, HANDOFF_NUMBER).delivery_carrier).toBeUndefined();
    delete payload.lastMileSupplier;
    const result = parseCne(payload, HANDOFF_NUMBER);
    expect(result.delivery_tracking_number).toBeUndefined(); expect(result.delivery_carrier).toBeUndefined();
  });

  it('names a supplier by its name and site where it delivers and its rules fit the transfer number', () => {
    const payload = handoffFixture();
    payload.lastMileSupplier = { enName: 'Swiss Post', code: 'Swiss Post', website: 'https://service.post.ch/ekp-web/ui/list' };
    Object.assign(payload.Response_Info, { transNbr: '990000000000000018', Number_t: '990000000000000018', Destination: 'CH' });
    expect(parseCne(payload, HANDOFF_NUMBER)).toMatchObject({ delivery_carrier: 'swiss-post', delivery_tracking_number: '990000000000000018' });
    payload.Response_Info.Destination = 'IT';
    expect(parseCne(payload, HANDOFF_NUMBER)).not.toHaveProperty('delivery_carrier');
  });

  it('names Redpack and Fastway Ireland, whose numbers no rule claims, by their codes', () => {
    for (const [supplier, transfer, country, carrier] of [
      [{ enName: 'Redpack', code: 'Redpack', website: 'https://www.redpack.com.mx/' }, '900000001', 'MX', 'redpack'],
      [{ enName: 'IE Fastway', code: 'IE Fastway', website: 'https://www.fastway.ie/' }, 'EM0000000001', 'IE', 'fastway-ie'],
    ] as const) {
      const payload = handoffFixture(); payload.lastMileSupplier = supplier;
      Object.assign(payload.Response_Info, { transNbr: transfer, Number_t: transfer, Destination: country });
      expect(parseCne(payload, HANDOFF_NUMBER)).toMatchObject({ delivery_carrier: carrier, delivery_tracking_number: transfer });
    }
  });

  it('takes a delivered summary over a history that stops at the hand-off, and dates the delivery by its date', () => {
    const payload = handoffFixture(); payload.trackingEventList.splice(6);
    payload.trackingEventList.at(-1).date = '2026-02-06T07:00:00+08:00';
    const result = parseCne(payload, HANDOFF_NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Arrived At The Delivery Company', last_update: '2026-02-06T07:00:00+08:00', delivered_at: '2026-02-10T20:00:00+08:00' });
    for (const date of ['', '0001-01-01 00:00', '2026-02-30 12:00', undefined]) {
      const undated = structuredClone(payload); undated.Response_Info.deliveryDate = date;
      expect(parseCne(undated, HANDOFF_NUMBER), date).not.toHaveProperty('delivered_at');
    }
    payload.Response_Info.status = '2';
    expect(parseCne(payload, HANDOFF_NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(parseCne(payload, HANDOFF_NUMBER)).not.toHaveProperty('delivered_at');
  });

  it.each([['5', 'customs'], ['7', 'exception'], ['8', 'returned']])('reads summary code %s as %s', (code, stage) => {
    const payload = handoffFixture(); payload.Response_Info.status = code;
    expect(parseCne(payload, HANDOFF_NUMBER)).toMatchObject({ current_stage: stage, current_stage_source: 'carrier_map' });
  });

  it("reads La Poste's steps in English as La Poste's own map does", () => {
    const payload = handoffFixture(); const latest = payload.trackingEventList.at(-1);
    for (const [details, state, stage] of [['Your Colissimo is being processed at the local sorting site.', 2, 'in_transit'],
      ['Your parcel has arrived at its delivery hub. We are preparing its delivery.', 2, 'out_for_delivery'],
      ['Your parcel has been delivered in your letter box.', 3, 'delivered']] as const) {
      Object.assign(latest, { details, state });
      expect(parseCne(payload, HANDOFF_NUMBER).events?.[0]).toMatchObject({ stage, stage_source: 'carrier_map' });
    }
  });

  it("reads Royal Mail's scan of the day's round as Royal Mail's own map does", () => {
    const payload = handoffFixture();
    Object.assign(payload.trackingEventList.at(-1), { details: 'Due to be delivered today', state: 2 });
    expect(parseCne(payload, HANDOFF_NUMBER).events?.[0]).toMatchObject({ stage: 'out_for_delivery', stage_source: 'carrier_map' });
    expect(scanTemplate('cne', { providerCode: '2', description: 'Due to be delivered today', stage: 'out_for_delivery' }))
      .toMatchObject({ id: 'out_for_delivery_today' });
  });

  it("reads Sagawa's rows in Japan: its pickup after the import release, the round and the parcel box", () => {
    const payload = handoffFixture(); const latest = payload.trackingEventList.at(-1);
    for (const [details, state, stage] of [['集荷', 2, 'in_transit'], ['配達中', 2, 'out_for_delivery'], ['配達完了【宅配BOX】', 3, 'delivered']] as const) {
      Object.assign(latest, { details, state });
      expect(parseCne(payload, HANDOFF_NUMBER).events?.[0]).toMatchObject({ stage, stage_source: 'carrier_map' });
    }
  });

  it('reads an unknown partner wording by its code and keeps a partner acceptance in transit', () => {
    const payload = handoffFixture(); const latest = payload.trackingEventList.at(-1);
    latest.details = 'Partner wording no rule knows'; latest.state = 2;
    expect(parseCne(payload, HANDOFF_NUMBER).events?.[0]).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map', provider_code: '2' });
    delete latest.state;
    expect(parseCne(payload, HANDOFF_NUMBER).events?.[0]?.stage).toBeUndefined();
    latest.details = 'Accepted, Hub Facility';
    expect(parseCne(payload, HANDOFF_NUMBER).events?.[0]).toMatchObject({ stage: 'accepted' });
    latest.state = 2;
    expect(parseCne(payload, HANDOFF_NUMBER).events?.[0]).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
  });

  it("leaves out CNE's wall-clock copy of a partner scan the partner's own row gives with its offset", () => {
    const payload = handoffFixture();
    payload.trackingEventList.push(
      { date: '2026-02-11 05:08:16', details: 'Parcel received by Sample Facility.', place: 'Example City', state: 2 },
      { date: '2026-02-11T05:08:16-08:00', details: 'Parcel received by Sample Facility.', place: 'Sample Town, EX', state: '01' },
      { date: '2026-02-11 07:21:21', details: 'Parcel departed from Facility.', place: 'Example City', state: 2 });
    const events = parseCne(payload, HANDOFF_NUMBER).events!;
    expect(events.slice(0, 2).map((event) => [event.description, event.provider_code, event.time ?? event.local_time])).toEqual([
      ['Parcel departed from Facility.', '2', '2026-02-11T07:21:21'],
      ['Parcel received by Sample Facility.', '01', '2026-02-11T05:08:16-08:00']]);
    expect(events.filter((event) => event.description === 'Parcel received by Sample Facility.')).toHaveLength(1);
  });

  it('does not infer a terminal stage from an unknown summary code', () => {
    const payload = fixture(); payload.Response_Info.status = '900'; payload.Response_Info.Destination = 'SA-invalid';
    payload.trackingEventList = [{ details: 'Unrecognized processing milestone', date: '2026-01-01 12:00:00' }];
    const result = parseCne(payload, NUMBER);
    expect(result.status).toBe('unknown'); expect(result.current_stage).toBeUndefined(); expect(result.destination_country).toBeUndefined();
  });
});

describe('CNE retrieval', () => {
  it('reproduces the official WASM signing vectors in one anonymous request', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_791_158_437_184);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(fixture())));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await instance.track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://wapi.cne.com/tracking/officialWebsite?t=1791158437184');
    // Vectors from the public WASM using synthetic inputs, including the
    // first twelve timestamp digits and the prefix's final space.
    expect(init).toMatchObject({ method: 'POST', headers: { signature: 'f5a73ee0b15b192604fb1f8bbba0f983' },
      body: JSON.stringify({ lan: 'en', logisticsNo: NUMBER, md5: 'ee2b274a2a722ee10a45a715cdc8cab7' }) });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(normalizeCneNumber('3a5v-000000001')).toBe(NUMBER);
  });

  it.each(['123', `${NUMBER},OTHER`, `${NUMBER}&no=OTHER`])('rejects invalid input %s before I/O', async number => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new CneTracker({ fetcher }).fetch(number)).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([[403, 'challenge'], [404, 'transport'], [429, 'rate_limited'], [503, 'maintenance']])('keeps HTTP %s separate from parcel absence', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('Failure', { status: Number(status) }));
    await expect(new CneTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
  });

  it('honors cancellation and bounds streaming responses', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new CneTracker({ fetcher }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValue(new Response('x'.repeat(1_000_001)));
    await expect(new CneTracker({ fetcher }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
  });
});

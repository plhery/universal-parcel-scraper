import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, CJ_PACKET_API, CjPacketTracker } from './adapter.js';
import { cjPacketWording, normalizeCjPacketNumber, parseCjPacket } from './parser.js';
import { cjPacketStage, cjPacketStageWording, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const IN_TRANSIT = 'CJPZZA0000000001YQ';
const DELIVERED = 'CJPZZB0000000002YQ';
const UNKNOWN = 'CJPZZ0000000003YQ';

type Row = Record<string, unknown>;
type Shipment = Row & { trackEvent: Row[] };
type Reply = Row & { data: Shipment[] };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const changed = (name: string, change: (shipment: Shipment, reply: Reply) => void) => {
  const reply = fixture(name);
  change(reply.data[0]!, reply);
  return reply;
};
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The service's answer to a request it cannot read.
const FAILURE = { status: 'ERROR', errors: [{ code: 1002100, message: '未知错误:system error, traceId=00000000' }], code: 0, data: null,
  message: '未知错误:system error, traceId=00000000', success: false };

describe('CJ Packet HTTP adapter', () => {
  it('posts the whole number in capitals as the page’s one-number list, once, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('in-transit')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new CjPacketTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' cjpzza 0000000001 yq ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'customs' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(CJ_PACKET_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(JSON.parse(String(init!.body))).toEqual([IN_TRANSIT]);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'cj-packet', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads a delivered history at each scan’s offset, with the courier and its number', () => {
    const result = parseCjPacket(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Package delivered, signed by Sample Person',
      last_update: '2026-05-12T13:05:10-04:00', expected_delivery: null, delivered_at: '2026-05-12T13:05:10-04:00',
      service_name: 'CJPacket Ordinary B', sender_name: 'Sample Shop', destination_country: 'US',
      // A routing barcode gives its package identifier, without the recipient's ZIP code.
      delivery_carrier: 'usps', delivery_tracking_number: '9400111000001234567804' });
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.stage ?? null, event.location ?? null])).toEqual([
      ['2026-05-12T13:05:10-04:00', 'delivered', 'SAMPLE CITY,US'],
      ['2026-05-12T07:31:40-04:00', 'out_for_delivery', 'SAMPLE CITY,US'],
      ['2026-05-12T07:02:15-04:00', 'in_transit', 'SAMPLE CITY,US'],
      // The repeated scan is kept once; a line's own place stands in for a missing location.
      ['2026-05-11T22:48:03-04:00', 'in_transit', 'US,SAMPLE DISTRIBUTION CENTER'],
      ['2026-05-10T09:15:00-04:00', 'in_transit', null],
      ['2026-05-09T18:20:00-04:00', 'in_transit', null],
      ['2026-05-08T23:40:00+08:00', 'in_transit', null],
      ['2026-05-07T06:12:44+08:00', 'in_transit', null],
      ['2026-05-05T21:03:17+08:00', 'in_transit', null],
      ['2026-05-05T21:03:16+08:00', 'in_transit', null],
      ['2026-05-02T16:30:05+08:00', 'registered', null],
      // CJ's own line has no timestamp: its clock is UTC's.
      ['2026-05-02T08:30:06Z', 'registered', null],
    ]);
    expect(result.events!.at(-1)).toMatchObject({ stage_source: 'carrier_map' });
    expect(result.events!.at(-1)).not.toHaveProperty('local_time');
    expect(result.events!.slice(0, 3).map((event) => event.description))
      .toEqual(['Package delivered, signed by Sample Person', 'Out for delivery', 'Arrived at local delivery center']);
    expect(result.signed_by).toBe('Sample Person');
    expect(viewerText(result)).not.toContain('Sample Person');
    expect(JSON.stringify(result)).not.toMatch(/SAMPLE2|DP0000|LP0000|000-000-0000|42000000/);
  });

  it('lets the scans say whether customs still holds a parcel at the destination, in the reply’s order', () => {
    const result = parseCjPacket(fixture('in-transit'), IN_TRANSIT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', current_stage_source: 'carrier_map',
      last_status_text: 'Inbound to customs temporary warehouse', last_update: '2026-09-22T16:48:00+01:00', service_name: 'CJPacket Ordinary I',
      destination_country: 'ES', delivery_carrier: 'ctt-express', delivery_tracking_number: '0099990000000000000001' });
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.description, event.stage ?? null])).toEqual([
      ['2026-09-22T16:48:00+01:00', 'Inbound to customs temporary warehouse', 'customs'],
      ['2026-09-21T21:47:00+01:00', 'NOA-Notification of arrival from GHA', 'in_transit'],
      ['2026-09-21T10:22:00+01:00', 'Item Flight landing', 'in_transit'],
      ['2026-09-21T05:20:00+08:00', 'Item Flight departure', 'in_transit'],
      ['2026-09-20T21:30:00+08:00', 'Released From Export Customs', 'in_transit'],
      ['2026-09-20T07:36:55+08:00', 'Item departed from origin.', 'in_transit'],
      ['2026-09-18T21:29:14+08:00', 'Item outbound in sorting center.', 'in_transit'],
      ['2026-09-18T18:33:49+08:00', 'Item has been collected', 'accepted'],
      // The courier's notice is later than the pickup, but the page lists it by its wall clock.
      ['2026-09-18T12:44:15+02:00', 'Pendiente de recepción en CTT Express', 'registered'],
      ['2026-09-14T17:08:20+08:00', 'Electronic notification of order creation received.', 'registered'],
      // CJ's own line has no timestamp: its digits are UTC's, two seconds after the order's notice.
      ['2026-09-14T09:08:22Z', 'Label created. Warehouse is processing this order. Please wait in patience.', 'registered'],
    ]);
    expect(result.events![5]).toMatchObject({ location: 'CHINA, SAMPLE TRANSIT CENTER' });
  });

  it('takes the summary’s word for a delivery problem, a pickup or a parcel out for delivery, and an earlier scan never undoes it', () => {
    const stage = (status: unknown, change: (shipment: Shipment) => void = () => {}) => parseCjPacket(changed('in-transit', (shipment) => {
      shipment.status = status;
      change(shipment);
    }), IN_TRANSIT);
    expect(stage(6)).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map' });
    expect(stage(5)).toMatchObject({ current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map' });
    expect(stage(4)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    expect(stage(7)).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    // Dispatched stays accepted under the forwarder's notice of the order.
    // It says so in the summary's words, or the map's, not in the newest scan's earlier step.
    expect(stage(1, (shipment) => { shipment.trackEvent = shipment.trackEvent.slice(-2); shipment.statusDescription = 'Dispatched'; }))
      .toMatchObject({ current_stage: 'accepted', current_stage_source: 'carrier_map', last_status_text: 'Dispatched' });
    expect(stage(4, (shipment) => { shipment.statusDescription = ''; })).toMatchObject({ last_status_text: 'Out for Delivery' });
    expect(stage(2)).toMatchObject({ current_stage: 'customs' });
    // A summary it does not know, or none, leaves the stage to the scans.
    expect(stage(9)).toMatchObject({ current_stage: 'customs' });
    expect(stage(null)).toMatchObject({ current_stage: 'customs' });
  });

  it('dates a delivery only from a delivered scan that has an offset', () => {
    // The delivered scan's wall clock alone gives no moment.
    const walled = parseCjPacket(changed('delivered', (shipment) => { shipment.trackEvent[0]!.eventTimestamp = null; }), DELIVERED);
    expect(walled).toMatchObject({ current_stage: 'delivered', last_update_local: '2026-05-12T13:05:10' });
    expect(walled).not.toHaveProperty('delivered_at');
    // A delivery the summary gives over scans that do not say it has none either.
    const summarized = parseCjPacket(changed('in-transit', (shipment) => { shipment.status = 7; }), IN_TRANSIT);
    expect(summarized).toMatchObject({ current_stage: 'delivered', current_stage_source: 'carrier_map' });
    expect(summarized).not.toHaveProperty('delivered_at');
    const bare = parseCjPacket(changed('in-transit', (shipment) => { shipment.trackEvent = []; shipment.status = 7; }), IN_TRANSIT);
    expect(bare).toMatchObject({ current_stage: 'delivered', summary_only: true });
    expect(bare).not.toHaveProperty('delivered_at');
  });

  it('keeps a shipment the tracker lists without scans as a summary', () => {
    const summary = parseCjPacket(changed('in-transit', (shipment) => {
      shipment.trackEvent = [];
      shipment.status = 0;
      shipment.statusDescription = 'Processing';
    }), IN_TRANSIT);
    expect(summary).toMatchObject({ status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map',
      last_status_text: 'Processing', provider_code: '0', summary_only: true, events: [], service_name: 'CJPacket Ordinary I' });
    expect(() => parseCjPacket(changed('in-transit', (shipment) => { shipment.trackEvent = []; shipment.status = null; }), IN_TRANSIT))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
    expect(() => parseCjPacket(changed('in-transit', (shipment) => { delete (shipment as Row).trackEvent; shipment.status = 9; }), IN_TRANSIT))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('keeps the wall clock when the scan’s two clocks do not differ by an offset', () => {
    const result = parseCjPacket(changed('in-transit', (shipment) => {
      shipment.trackEvent[0]!.eventTimestamp = String(Date.parse('2026-09-22T15:48:07Z'));
      shipment.trackEvent[1]!.eventTimestamp = Date.parse('2026-09-21T20:47:00Z');
      shipment.trackEvent[2]!.eventTimestamp = '';
    }), IN_TRANSIT);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-09-22T16:48:00' });
    expect(result.events!.slice(0, 3).map((event) => event.time ?? event.local_time))
      .toEqual(['2026-09-22T16:48:00', '2026-09-21T21:47:00+01:00', '2026-09-21T10:22:00']);
  });

  it('keeps a scan listed at its town and again at the town’s state once, at the town', () => {
    const rows = (location: string, activity = 'Parcel received by Transit Facility.', eventTime = '2026-09-23 10:00:00') =>
      ({ activity, location, eventTime, eventTimestamp: Date.parse(`${eventTime.replace(' ', 'T')}-05:00`) });
    const places = (...copies: Row[]) => parseCjPacket(changed('in-transit', (shipment) => { shipment.trackEvent = copies; }), IN_TRANSIT)
      .events!.map((event) => event.location);
    expect(places(rows('TX, US'), rows('SAMPLETON,TX,00000,US'))).toEqual(['SAMPLETON,TX,00000,US']);
    expect(places(rows('SAMPLETON,TX,US'), rows('TX, US'))).toEqual(['SAMPLETON,TX,US']);
    // Another state's, another scan's and another moment's stay.
    expect(places(rows('CA, US'), rows('SAMPLETON,TX,US'))).toHaveLength(2);
    expect(places(rows('TX, US', 'Parcel departed from Transit Facility.'), rows('SAMPLETON,TX,US'))).toHaveLength(2);
    expect(places(rows('TX, US', undefined, '2026-09-23 11:00:00'), rows('SAMPLETON,TX,US'))).toHaveLength(2);
  });

  it('keeps the courier’s support contact and phone numbers, which the stage is read without, and who signed', () => {
    const contact = 'Delivered, At the door/Yard，For Delivery Issues & Tracking Support, Contact Sample Courier at +1 000 000-0000';
    expect(cjPacketWording(`${contact} or help@sample.example`)).toBe(contact);
    expect(cjPacketStageWording(contact)).toBe('Delivered, At the door/Yard');
    expect(cjPacketStage(contact)).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: null, description: contact })).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(cjPacketWording('Arrived at the station, call 000-000-0000')).toBe('Arrived at the station, call 000-000-0000');
    expect(cjPacketWording('Notice sent to sample@sample.example on 2026-05-20')).toBe('Notice sent to on 2026-05-20');
    const result = parseCjPacket(changed('delivered', (shipment) => {
      shipment.trackEvent[0]!.activity = '<b>[US,SAMPLE CITY,ST]</b> Package delivered, received by Sample Person';
      shipment.trackEvent[1]!.activity = 'Out for delivery, signed by nobody yet';
    }), DELIVERED);
    expect(result.events!.slice(0, 2).map((event) => [event.description, event.stage]))
      .toEqual([['Package delivered, received by Sample Person', 'delivered'], ['Out for delivery, signed by nobody yet', 'out_for_delivery']]);
    // Only a delivery names who took the parcel.
    expect(result.signed_by).toBe('Sample Person');
    const unsigned = parseCjPacket(changed('delivered', (shipment) => { shipment.trackEvent[0]!.activity = 'Package delivered'; }), DELIVERED);
    expect(unsigned).not.toHaveProperty('signed_by');
    // Nor does one the parcel has moved on from, whether it is on its way or delivered again without a name.
    const then = (status: number, ...lines: string[]) => parseCjPacket(changed('delivered', (shipment) => {
      shipment.status = status;
      lines.forEach((activity, index) => shipment.trackEvent.unshift({ eventTime: `2026-05-14 0${index + 1}:05:10`, activity, location: 'SAMPLE CITY,US' }));
    }), DELIVERED);
    for (const moved of [then(4, 'Out for delivery'), then(7, 'Out for delivery', 'Package delivered'), then(6)]) expect(moved).not.toHaveProperty('signed_by');
    // The line's own row of the same delivery leaves the name.
    expect(then(7, 'Final delivery').signed_by).toBe('Sample Person');
    // A line left empty says nothing and is skipped.
    const empty = parseCjPacket(changed('delivered', (shipment) => { shipment.trackEvent[1]!.activity = '<br>'; }), DELIVERED);
    expect(empty.events).toHaveLength(11);
  });

  it('reads the shop CJ sends for as the sender, and nothing from a field without a name', () => {
    const shop = (shopName: unknown) => parseCjPacket(changed('in-transit', (shipment) => { Object.assign(shipment, { shopName }); }), IN_TRANSIT).sender_name;
    expect(shop('  Sample & Daughters ')).toBe('Sample & Daughters');
    for (const none of [null, '', '-', '0', 12, {}]) expect(shop(none)).toBeUndefined();
  });

  it('names the courier only when the reply does and the number fits it', () => {
    const handoff = (change: (shipment: Shipment) => void) => {
      const result = parseCjPacket(changed('in-transit', change), IN_TRANSIT);
      return [result.delivery_carrier ?? null, result.delivery_tracking_number ?? null];
    };
    expect(handoff((shipment) => { shipment.providerEnName = null; shipment.providerUrl = null; })).toEqual([null, '0099990000000000000001']);
    expect(handoff((shipment) => { shipment.providerEnName = 'Sample Courier'; shipment.providerUrl = 'https://courier.sample.example/'; }))
      .toEqual([null, '0099990000000000000001']);
    expect(handoff((shipment) => { shipment.lastTrackNumber = 'SMP000000001'; })).toEqual([null, 'SMP000000001']);
    expect(handoff((shipment) => { shipment.lastTrackNumber = null; })).toEqual([null, null]);
    expect(handoff((shipment) => { shipment.lastTrackNumber = IN_TRANSIT; })).toEqual([null, null]);
    expect(handoff((shipment) => { shipment.lastTrackNumber = 'S-0'; })).toEqual([null, null]);
    expect(handoff((shipment) => { shipment.lastTrackNumber = 'Updating'; })).toEqual([null, null]);
    // Until the field has the number, the newest row that assigns one gives it, without a courier.
    const assigned = (lastTrackNumber: string | null, ...numbers: string[]) => handoff((shipment) => {
      Object.assign(shipment, { lastTrackNumber, providerEnName: null, providerUrl: null });
      numbers.forEach((number, index) => { shipment.trackEvent[index]!.activity = `New tracking number assigned ${number}`; });
    });
    expect(assigned('Updating', '9999999999999991', '9999999999999992')).toEqual([null, '9999999999999991']);
    expect(assigned(null, '9999999999999991')).toEqual([null, '9999999999999991']);
    expect(assigned('SMP000000001', '9999999999999991')).toEqual([null, 'SMP000000001']);
    // One of JiaYou's own references is no courier's.
    expect(assigned('Updating', 'JY00XXX0T000000000')).toEqual([null, null]);
  });

  it('reads an unknown number as not found and a failed lookup as inconclusive', () => {
    expect(() => parseCjPacket(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseCjPacket(FAILURE, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('counts a shipment only when its own number is the one asked', () => {
    // The tracker also finds a shipment by its forwarder's or courier's number.
    expect(() => parseCjPacket(fixture('in-transit'), DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'CJ Packet answered for another shipment' }));
    const both = fixture('delivered');
    both.data.push(...fixture('in-transit').data);
    expect(parseCjPacket(both, IN_TRANSIT)).toMatchObject({ current_stage: 'customs' });
    both.data.push(fixture('in-transit').data[0]!);
    expect(() => parseCjPacket(both, IN_TRANSIT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseCjPacket(changed('in-transit', (shipment) => { shipment.cjTrackNumber = IN_TRANSIT.toLowerCase(); }), IN_TRANSIT).events)
      .toHaveLength(11);
  });

  it('rejects a changed reply', () => {
    for (const change of [
      (_shipment: Shipment, body: Reply) => { delete (body as Row).success; },
      (_shipment: Shipment, body: Reply) => { body.success = 'true'; },
      (_shipment: Shipment, body: Reply) => { body.data = null as never; },
      (_shipment: Shipment, body: Reply) => { body.data = { shipment: true } as never; },
      (_shipment: Shipment, body: Reply) => { body.data = Array.from({ length: 51 }, () => body.data[0]!); },
      (_shipment: Shipment, body: Reply) => { body.data[0] = 'shipment' as never; },
      (shipment: Shipment) => { delete shipment.cjTrackNumber; },
      (shipment: Shipment) => { shipment.cjTrackNumber = 7; },
      (shipment: Shipment) => { shipment.trackEvent = 'scans' as never; },
      (shipment: Shipment) => { shipment.trackEvent = Array.from({ length: 501 }, () => shipment.trackEvent[0]!); },
      (shipment: Shipment) => { shipment.trackEvent[0] = 'scan' as never; },
      (shipment: Shipment) => { shipment.trackEvent[0]!.activity = ['Delivered']; },
      (shipment: Shipment) => { shipment.trackEvent[0]!.location = 7; },
      (shipment: Shipment) => { shipment.trackEvent[0]!.eventTime = '22/09/2026 16:48'; },
      (shipment: Shipment) => { shipment.trackEvent[0]!.eventTime = '2026-09-22 24:00:00'; },
      (shipment: Shipment) => { shipment.trackEvent[0]!.eventTime = '2026-02-30 10:00:00'; },
      (shipment: Shipment) => { delete shipment.trackEvent[0]!.eventTime; },
      (shipment: Shipment) => { shipment.trackEvent[0]!.eventTimestamp = 'yesterday'; },
      (shipment: Shipment) => { shipment.trackEvent[0]!.eventTimestamp = -1; },
      (shipment: Shipment) => { shipment.trackEvent[0]!.eventTimestamp = 1.5; },
      (shipment: Shipment) => { shipment.status = '3'; },
      (shipment: Shipment) => { shipment.status = 3.5; },
      (shipment: Shipment) => { shipment.logisticsName = { name: 'CJPacket' }; },
      (shipment: Shipment) => { shipment.lastTrackNumber = 7; },
    ]) {
      expect(() => parseCjPacket(changed('in-transit', change), IN_TRANSIT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('keeps an unknown number, a moved route, a browser check, a failure and a broken reply apart', async () => {
    const lookup = (body: unknown, init?: ResponseInit) => carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init))).track({ number: UNKNOWN });
    await expect(lookup(fixture('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    // The service answers an unknown number with HTTP 200: a 404 or a redirect is a moved route.
    await expect(lookup(fixture('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 301, headers: { Location: 'https://www.cjpacket.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>',
      { headers: { 'Content-Type': 'text/html' } })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>CJPacket for Small Packages Tracking</title></html>', { headers: { 'Content-Type': 'text/html' } }))
      .rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(FAILURE)).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [502, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s during retrieval and recognition', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: IN_TRANSIT })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(IN_TRANSIT)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

  it('recognizes a known number and the unknown-number answer, and asks nothing for a number CJ Packet does not issue', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(fixture('delivered')))
      .mockResolvedValueOnce(reply(fixture('not-found')));
    await expect(carrier(fetcher).recognize!(DELIVERED)).resolves.toEqual({ known: true, lastActivityAt: '2026-05-12T17:05:10.000Z', finished: true });
    await expect(carrier(fetcher).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(carrier(fetcher).recognize!('LP00000000000002CN')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('rejects numbers CJ Packet does not issue and pre-aborted lookups without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    // The forwarder's and the courier's numbers stay with their carriers.
    for (const number of ['LP00000000000002CN', 'YT0000000000000001', 'CJPZ0000000001YQ', 'CJPZZZZ0000000001YQ', 'CJPZZ000000001YQ', 'CJPZZ0000000001', `CJPZZ${'0'.repeat(60)}YQ`, 'LWZZB0000000002YQ']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: IN_TRANSIT }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeCjPacketNumber('cjpzzb 0000-0000-02 yq')).toBe(DELIVERED);
    // LuWei Express's line on the same tracker.
    expect(normalizeCjPacketNumber('lwpzzb 0000-0000-02 yq')).toBe('LWPZZB0000000002YQ');
  });

  it('sends a read that failed to reach the site once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply(fixture('in-transit')));
    await expect(carrier(fetcher).track({ number: IN_TRANSIT }, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'customs' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('ends a hanging read inside the caller’s budget', async () => {
    const fetcher = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await expect(carrier(fetcher).track({ number: IN_TRANSIT }, { budgetMs: 20.5 })).rejects.toThrow();
    // A busy runner can spend the budget before the request starts; a request that did start was aborted.
    expect(fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
  });

  it('routes a number filed under CJ Packet, or detected as one of its numbers, to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('in-transit')));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    await expect(tracker.track({ number: IN_TRANSIT, carrier: 'cj-packet' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'cj-packet', source: 'cj-packet', result: { current_stage: 'customs' } });
    await expect(tracker.track({ number: IN_TRANSIT }, { budgetMs: 3000 })).resolves.toMatchObject({ carrier: 'cj-packet', source: 'cj-packet' });
    expect(fetcher.mock.calls.some(([url]) => String(url) === CJ_PACKET_API)).toBe(true);
  });
});

describe('CJ Packet numbers', () => {
  it('claims its own layout and the fixtures’ partner numbers stay with their carriers', () => {
    for (const number of [IN_TRANSIT, DELIVERED, UNKNOWN]) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'cj-packet', confidence: 'high' });
    }
    expect(detectCarrierMatch('9400111000001234567804').candidates).toContain('usps');
    expect(detectCarrierMatch('0099990000000000000001').candidates).toContain('ctt-express');
  });
});

describe('CJ Packet status vocabulary', () => {
  it('records every summary status and wording with the stage it gives', () => {
    for (const entry of statuses.entries as { code?: string; wording: string; stage?: string; unmapped?: boolean }[]) {
      if (entry.code) {
        expect(statusMap.stage(entry.code, entry.wording.toLowerCase()), entry.code).toBe(entry.stage);
        continue;
      }
      if (entry.unmapped) {
        expect(cjPacketStage(entry.wording), entry.wording).toBeNull();
        expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: null, description: entry.wording }), entry.wording)
          .toMatchObject({ kind: 'intentional_gap' });
        continue;
      }
      expect(cjPacketStage(entry.wording)?.stage, entry.wording).toBe(entry.stage);
    }
    // CJ's facility abroad, whatever airport it is named after; other words after it are not read so.
    for (const facility of ['LAX01', 'ZZZ02']) {
      expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: null, description: `Parcel received by ${facility}.` }), facility)
        .toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: null, description: 'Parcel received by neighbour.' })).toEqual({ kind: 'unknown' });
    // The flight's plan and the parcel's next number move nothing, whatever day or number they name.
    for (const description of ['Your parcel has expected to take off at 2031-03-05 10:10:00', 'Your parcel has expected to arrive at the destination airport at 2031-03-06 19:35:00',
      'New tracking number assigned SAMPLE00001', 'New tracking number assigned 9999999999999']) {
      expect(cjPacketStage(description), description).toBeNull();
      expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: null, description }), description).toMatchObject({ kind: 'intentional_gap' });
    }
    expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: null, description: 'Item has been collected' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: null, description: 'Parcel electronic information received' }))
      .toEqual({ kind: 'mapped', stage: 'registered' });
    for (const description of ['Handed over to the last-mile carrier', 'In transit - departure']) {
      expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // The end of the way: the facility that serves the address, then the round.
    expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: null, description: 'Parcel received by Destination Facility.' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: null, description: 'Parcel is out for delivery.' }))
      .toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: null, description: 'Parcel has been delivered.(Other secured locations)' }))
      .toEqual({ kind: 'mapped', stage: 'delivered' });
    // TechLink's booking-in, relayed, as TechLink reads it.
    expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: null, description: 'Parcel has been received and processed at original facility' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'techlink', providerCode: 'Warehousing_Received', description: 'Parcel has been received and processed at original facility' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    // JiaYou's rows, relayed, as JiaYou reads them: its data, its warehouse's scan-in and dispatch, the airport in China and the
    // number it then assigns.
    for (const [description, stage] of [['Parcel data received', 'registered'], ['The package has arrived at the warehouse and scanning is complete', 'accepted'],
      ['The package has been sorted and sent from the warehouse', 'in_transit'], ['Your parcel arrives at the airport of the country of origin', 'in_transit']] as const) {
      expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
      expect(statusMapAnswer({ carrier: 'jiayou', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
    expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: null, description: 'New tracking number assigned' }))
      .toMatchObject({ kind: 'intentional_gap' });
    // La Poste's arrival in France, relayed in its words after the clearance agent's collection, as La Poste's ACHFR.
    expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: null, description: "Votre envoi vient d'arriver en France." }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: '6', description: 'Unsuccessful Delivery' }))
      .toEqual({ kind: 'mapped', stage: 'exception' });
    // The network's flight scans, whatever airport or team the brackets name.
    expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: null, description: '【EXAMPLE CENTER】Parcel shipped to【EXA 01】.' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: null, description: '【Example airfreight team,Example City,ZZ】Flight arrival scan' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The clearance agent taking the parcel at the destination airport for its import clearance.
    expect(statusMapAnswer({ carrier: 'cj-packet', providerCode: null, description: 'The customs clearance agent has collected the parcel.' }))
      .toEqual({ kind: 'mapped', stage: 'customs' });
    expect(cjPacketStage('Synthetic note')).toBeNull();
  });
});

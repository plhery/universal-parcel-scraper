import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import { hasPrivateDeliveryDetails } from '../../core/status/private.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { placesForEvents } from '../../places/index.js';
import { adapter, qtrackDetailsUrl } from './adapter.js';
import { normalizeQtrackNumber, parseQtrack } from './parser.js';
import { qtrackStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The shipment is synthetic, in the shape of a live reply; the not-found reply is the API's for an invented number.
const NUMBER = 'QT0000000019';

type Shipment = { tracking_number: string; status?: unknown; shipping_table: Record<string, unknown>[] } & Record<string, unknown>;
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const replying = (response: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => response());
const delivered = () => text('delivered.json');
const missing = () => text('not-found.json');
/** The delivered shipment, changed. */
function shipment(change: (value: Shipment) => void): string {
  const body = JSON.parse(delivered()) as Shipment;
  change(body);
  return JSON.stringify(body);
}

describe('QTrack numbers', () => {
  it('takes four to forty letters and digits, upper-cased', () => {
    expect(normalizeQtrackNumber(' qt00-0000-0019 ')).toBe(NUMBER);
    for (const other of ['QT0', 'Q'.repeat(41), 'QT00/0019', '']) {
      expect(() => normalizeQtrackNumber(other), other).toThrow(InvalidInputError);
    }
  });
});

describe('QTrack tracking', () => {
  it('posts the number to the API the tracking page asks', async () => {
    const fetcher = replying(() => json(delivered()));
    await carrier(fetcher).track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).toBe(`https://api.qtrack.io/api/tracking/details/${NUMBER}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', signal: expect.any(AbortSignal), headers: { Origin: 'https://qtrack.io' } });
    expect(qtrackDetailsUrl(NUMBER)).toBe(fetcher.mock.calls[0]![0]);
    expect(adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }))
      .toMatchObject({ id: 'qtrack', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads the history newest first with each event’s place, code and stated offset', async () => {
    const result = parseQtrack(delivered(), NUMBER);
    expect(result).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered',
      last_update: '2026-03-09T14:41:19.334Z', expected_delivery: null, timezone: 'UTC',
      events: [
        { time: '2026-03-09T14:41:19.334Z', description: 'Delivered', location: 'Berlin', provider_code: 'Delivered', stage: 'delivered', stage_source: 'carrier_map' },
        { time: '2026-03-05T06:02:51.120Z', description: 'The shipment has arrived at the sorting centre', location: 'Berlin', provider_code: 'InTransit', stage: 'in_transit', stage_source: 'carrier_map' },
        { time: '2026-03-02T08:15:04.112Z', description: 'The carrier has received the shipping information.', location: 'Berlin', provider_code: 'InfoReceived', stage: 'registered', stage_source: 'carrier_map' },
      ],
    });
    await expect(carrier(replying(() => json(delivered()))).track({ number: NUMBER })).resolves.toEqual(result);
  });

  it('names Berlin, without the postcode, for its state’s code before five digits, which are not Belgium’s', () => {
    const at = (location: string) => {
      const event = parseQtrack(shipment((value) => { value.shipping_table[0]!.location = location; }), NUMBER).events![0]!;
      return [event.location, placesForEvents([event.location ?? null], { carriers: ['qtrack'] })[0]?.name];
    };
    expect(at('BE, 10000')).toEqual(['Berlin', 'Berlin']);
    expect(at('BE, 1000')).toEqual(['BE, 1000', 'Belgium']);
  });

  it('gives no place with a postcode to people the parcel is shared with, and Berlin alone', () => {
    const place = (location: string) => parseQtrack(shipment((value) => { value.shipping_table[0]!.location = location; }), NUMBER).events![0]!.location!;
    for (const location of ['NY, 00000', 'BE, 0000']) {
      expect(place(location)).toBe(location);
      expect(hasPrivateDeliveryDetails(place(location)), location).toBe(true);
    }
    expect(hasPrivateDeliveryDetails(place('BE, 10000'))).toBe(false);
  });

  it('orders events by their instant and keeps the offset the API states', () => {
    const result = parseQtrack(shipment((value) => {
      value.shipping_table.reverse();
      value.shipping_table[0]!.date = '2026-03-02T10:15:04+02:00';
    }), NUMBER);
    expect(result.events?.map((event) => event.provider_code)).toEqual(['Delivered', 'InTransit', 'InfoReceived']);
    expect(result.events?.[2]?.time).toBe('2026-03-02T10:15:04+02:00');
  });

  it('takes the shipment’s status before its events’ and leaves a code it has not shown without a stage', () => {
    expect(parseQtrack(shipment((value) => { value.status = 'In Transit'; }), NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    const unknown = parseQtrack(shipment((value) => {
      value.status = 'Rerouted';
      for (const event of value.shipping_table) event.event_status = 'Rerouted';
    }), NUMBER);
    expect(unknown).toMatchObject({ status: 'unknown', last_status_text: 'Delivered' });
    expect(unknown).not.toHaveProperty('current_stage');
    expect(unknown.events?.[0]).toEqual({ time: '2026-03-09T14:41:19.334Z', description: 'Delivered', location: 'Berlin', provider_code: 'Rerouted' });
  });

  it('reads a shipment without events as known, with its status alone', () => {
    expect(parseQtrack(shipment((value) => { value.status = 'InfoReceived'; value.shipping_table = []; }), NUMBER)).toEqual({
      status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map', last_status_text: null, last_update: null,
      expected_delivery: null, timezone: 'UTC', summary_only: true, events: [],
    });
  });

  it('reads the API’s not-found answer as not found, and another refusal as a transport failure', async () => {
    await expect(carrier(replying(() => json(missing(), { status: 400 }))).track({ number: NUMBER })).rejects.toThrow(NotFoundError);
    await expect(carrier(replying(() => json('{"message":"Bad request","error_type":"Validation"}', { status: 400 }))).track({ number: NUMBER }))
      .rejects.toThrow(TransportError);
  });

  it('never reads a moved route or a browser check as a missing shipment', async () => {
    await expect(carrier(replying(() => new Response('', { status: 404 }))).track({ number: NUMBER })).rejects.toThrow(TransportError);
    await expect(carrier(replying(() => new Response('', { status: 301, headers: { Location: '/' } }))).track({ number: NUMBER })).rejects.toThrow(TransportError);
    await expect(carrier(replying(() => new Response('<html><title>Just a moment...</title></html>', { status: 200 }))).track({ number: NUMBER }))
      .rejects.toThrow(ChallengeError);
  });

  it('refuses another number’s shipment and a reply without its fields', () => {
    expect(() => parseQtrack(shipment((value) => { value.tracking_number = 'QT0000000027'; }), NUMBER)).toThrow(IndeterminateError);
    for (const change of [
      (value: Shipment) => { delete (value as Partial<Shipment>).tracking_number; },
      (value: Shipment) => { value.shipping_table = 'none' as never; },
      (value: Shipment) => { value.shipping_table[0]!.date = '9 March'; },
      (value: Shipment) => { value.shipping_table[0]!.message = ''; },
      (value: Shipment) => { value.shipping_table[0]!.event_status = 42; },
    ]) {
      expect(() => parseQtrack(shipment(change), NUMBER)).toThrow(SchemaError);
    }
    expect(() => parseQtrack('[]', NUMBER)).toThrow(SchemaError);
  });
});

describe('QTrack status map', () => {
  it('maps each status code it has shown, spelled with or without spaces', () => {
    expect(qtrackStage('InTransit')).toBe('in_transit');
    expect(qtrackStage('In Transit')).toBe('in_transit');
    expect(qtrackStage('inforeceived')).toBe('registered');
    expect(qtrackStage('Rerouted')).toBeUndefined();
    for (const entry of statuses.entries) {
      expect(statusMap.stage(entry.code, normalizeStatusWording(entry.wording)), entry.code).toBe(entry.stage);
      expect(statusMapAnswer({ carrier: 'qtrack', providerCode: entry.code, description: entry.wording }), entry.code).toMatchObject({ kind: 'mapped', stage: entry.stage });
      expect(statusMapAnswer({ carrier: 'qtrack', description: entry.wording }), entry.wording).toMatchObject({ kind: 'mapped', stage: entry.stage });
    }
  });
});

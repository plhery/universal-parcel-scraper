import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter } from './adapter.js';
import split from './fixtures/split.json' with { type: 'json' };
import numbers from './numbers.json' with { type: 'json' };
import { parseSaudia, saudiaWaybill } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

const WAYBILL = numbers.records[0]!.number;
type Shipment = Omit<typeof split.message, 'Origin'> & { Origin: string | null };
type Event = Shipment['Parts'][number]['Events'][number];
/** The lookup's reply, whose `message` is a JSON text. */
const reply = (edit: (shipment: Shipment) => void = () => {}) => {
  const message: Shipment = structuredClone(split.message);
  edit(message);
  return JSON.stringify({ ...split, message: JSON.stringify(message) });
};
const none = (waybill: string) => reply((shipment) => { Object.assign(shipment, { Awb: waybill, Origin: null, Parts: [] }); });
const add = (code: string, clock: string, fields: Partial<Event> = {}) => (shipment: Shipment) => {
  const { Events } = shipment.Parts[0]!;
  Events.push({ ...Events.at(-1)!, Status: code, DateTime_LT: clock, Message: 'Your shipment has been delivered', ...fields });
};
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Saudia Cargo air waybills', () => {
  it('reads a waybill that travelled in two parts, one scan for the containers of one minute', () => {
    const result = parseSaudia(reply(), WAYBILL);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Aircraft arrived at DEL, flight SV758',
      last_update: null, last_update_local: '2026-11-09T19:56:00', weight_kg: 2565, history_truncated: true });
    expect(parseSaudia(reply((shipment) => { shipment.Destination = 'RUH'; }), WAYBILL)).not.toHaveProperty('history_truncated');
    expect(result.events).toHaveLength(16);
    expect(result.events!.slice(-5).map((event) => [event.local_time, event.provider_code, event.location, event.stage, event.description])).toEqual([
      ['2026-10-24T11:20:00', 'DEP', 'DMM', 'in_transit', 'Aircraft departured from DMM, flight SV760'],
      ['2026-10-24T06:26:00', 'FOW', 'DMM', 'in_transit', 'Your shipment has been onloaded from SAL warehouse to aircraft, flight SV760'],
      ['2026-10-24T06:25:00', 'FOW', 'DMM', 'in_transit', 'Your shipment has been onloaded from SAL warehouse to aircraft, flight SV760'],
      ['2026-10-23T12:59:00', 'MAN', 'DMM', undefined, 'Your Shipment planned to be shipped to aircraft, flight SV760'],
      ['2026-10-21T18:28:00', 'RCS', 'DMM', 'accepted', 'Your shipment has been accepted and ready for Carriage'],
    ]);
    const { events } = dateLocalClocks('saudia-cargo', result);
    expect(events![0]).toMatchObject({ time: '2026-11-09T19:56:00+05:30', time_zone_basis: 'place' });
    expect(events!.at(-1)).toMatchObject({ time: '2026-10-21T18:28:00+03:00', time_zone_basis: 'place' });
  });

  it('delivers a waybill once every piece is, over its separate deliveries', () => {
    const first = add('DLV', '11/10/2026 12:05:00 AM', { Pieces: 49, Airport: 'RUH' });
    expect(parseSaudia(reply(first), WAYBILL)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update_local: '2026-11-10T00:05:00' });
    const both = parseSaudia(reply((shipment) => {
      first(shipment);
      const { Events } = shipment.Parts[0]!;
      shipment.Parts.unshift({ AWB_DLV_SEQ: 1, Events: [{ ...Events.at(-1)!, Pieces: 50, DateTime_LT: '11/10/2026 1:30:00 PM' }] });
    }), WAYBILL);
    expect(both).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Your shipment has been delivered', last_update_local: '2026-11-10T13:30:00' });
    // Two lines of one minute are one scan of both their pieces.
    expect(parseSaudia(reply((shipment) => { first(shipment); add('DLV', '11/10/2026 12:05:00 AM', { Pieces: 50, Airport: 'RUH' })(shipment); }), WAYBILL))
      .toMatchObject({ current_stage: 'delivered' });
  });

  it('keeps the stage through a plan or an offload, and a code it does not know unstaged', () => {
    const result = parseSaudia(reply((shipment) => {
      add('DIS', '11/9/2026 9:00:00 PM', { Message: 'Your Shipment is not loaded to flight' })(shipment);
      add('DOD', '11/9/2026 10:00:00 PM', { Message: 'Delivery order issued' })(shipment);
    }), WAYBILL);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Delivery order issued' });
    expect(result.events!.slice(0, 2).every((event) => event.stage === undefined)).toBe(true);
  });

  it('keeps an unknown waybill, one without events and an unreadable reply apart', () => {
    expect(() => parseSaudia(none(WAYBILL), WAYBILL)).toThrow(NotFoundError);
    expect(() => parseSaudia(none('065-12345675'), WAYBILL)).toThrow(IndeterminateError);
    expect(() => parseSaudia(reply((shipment) => { shipment.Parts = []; }), WAYBILL)).toThrow(NoHistoryError);
    expect(() => parseSaudia('{"success":false,"message":"Invalid AWB Number"}', WAYBILL)).toThrow(IndeterminateError);
    for (const body of ['nope', '[]', '{}', '{"success":true,"message":"nope"}', '{"success":true,"message":"{}"}',
      reply(add('DLV', '2/31/2026 1:00:00 PM')), reply(add('DLV', '11/10/2026 13:00:00 PM')), reply(add('', '11/10/2026 1:00:00 PM', { Message: '' }))]) {
      expect(() => parseSaudia(body, WAYBILL), body.slice(0, 60)).toThrow(SchemaError);
    }
  });

  it('asks the lookup for the whole waybill, and turns away another airline’s', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(reply()));
    for (const raw of [WAYBILL, WAYBILL.replace('-', ''), WAYBILL.slice(4)]) await expect(tracker(fetcher).track({ number: raw })).resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(new Set(fetcher.mock.calls.map(([url]) => url))).toEqual(new Set([`https://sal.sa/TrackShipment/TrackingApi?trackId=${WAYBILL}&CurrentCulture=en-us`]));
    fetcher.mockClear();
    for (const raw of ['157-12345675', '065-12345676', '0651234567', '']) await expect(tracker(fetcher).track({ number: raw }), raw).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(saudiaWaybill('065 1234 5675')).toBe('065-12345675');
  });

  it('recognizes a waybill the handler knows, and reads a refusal as one', async () => {
    await expect(tracker(async () => new Response(reply())).recognize!(WAYBILL.replace('-', ''))).resolves.toMatchObject({ known: true });
    await expect(tracker(async () => new Response(none('065-12345675'))).recognize!('06512345675')).resolves.toMatchObject({ known: false });
    await expect(tracker(async () => new Response('denied', { status: 403 })).track({ number: WAYBILL })).rejects.toBeInstanceOf(ChallengeError);
    await expect(tracker(async () => new Response('<title>Just a moment...</title>')).track({ number: WAYBILL })).rejects.toBeInstanceOf(ChallengeError);
    expect(detectCarrierMatch('06512345675')).toMatchObject({ confidence: 'low', candidates: expect.arrayContaining(['saudia-cargo']) });
  });

  it('maps every status it stages', () => {
    for (const entry of statuses.entries.filter(({ stage }) => stage)) {
      expect(statusMapAnswer({ carrier: 'saudia-cargo', providerCode: entry.code, description: entry.wording }), entry.code)
        .toMatchObject({ kind: 'mapped', stage: entry.stage });
    }
  });
});

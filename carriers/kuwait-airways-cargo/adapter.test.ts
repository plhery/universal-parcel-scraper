import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter } from './adapter.js';
import departed from './fixtures/departed.json' with { type: 'json' };
import numbers from './numbers.json' with { type: 'json' };
import { kuwaitSerial, parseKuwait } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number;
const SERIAL = NUMBER.slice(4);
type Reply = typeof departed;
const edited = (edit: (reply: Reply) => void) => { const reply = structuredClone(departed); edit(reply); return JSON.stringify(reply); };
const unknown = (serial: string) => JSON.stringify({ responseCode: '-1', awbNo: null, segments: null,
  responseText: `Could not find AWB 229-${serial}. Please check your request and try again.` });
const box = (code: string, day: string, clock: string, order: number) => (reply: Reply) => {
  const at = code === 'RCF' ? '1' : '2';
  Object.assign(reply.routingBox[1]!, { [`eventDate${at}`]: day, [`eventTime${at}`]: clock, [`sequenceNo${at}`]: order });
};
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Kuwait Airways Cargo air waybills', () => {
  it('reads a waybill that has left Kuwait, one scan for each milestone of its flight parts', () => {
    const result = parseKuwait(JSON.stringify(departed), SERIAL);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Departed on Flight KU381',
      last_update: null, last_update_local: '2026-10-31T19:07:00', weight_kg: 2885 });
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.location, event.stage])).toEqual([
      ['2026-10-31T19:07:00', 'DEP', 'KWI', 'in_transit'],
      ['2026-10-31T12:24:00', 'MAN', 'KWI', 'in_transit'],
      ['2026-10-31T09:56:00', 'PRE', 'KWI', 'in_transit'],
      ['2026-10-30T13:06:00', 'PRE', 'KWI', 'in_transit'],
      ['2026-10-30T13:05:00', 'MAN', 'KWI', 'in_transit'],
      ['2026-10-30T02:17:00', 'PRE', 'KWI', 'in_transit'],
      ['2026-10-24T18:37:00', 'RCS', 'KWI', 'accepted'],
    ]);
    expect(result.events!.at(-1)!.description).toBe('Received from shipper');
    expect(dateLocalClocks('kuwait-airways-cargo', result).events![0]).toMatchObject({ time: '2026-10-31T19:07:00+03:00', time_zone_basis: 'place' });
  });

  it("takes an arrival and a delivery from the station's box when the milestones leave them out", () => {
    const arrived = parseKuwait(edited(box('RCF', '01-NOV-26', '03:10', 30)), SERIAL);
    expect(arrived).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Received from Flight' });
    expect(arrived.events![0]).toMatchObject({ location: 'DEL', local_time: '2026-11-01T03:10:00', provider_code: 'RCF' });
    const delivered = parseKuwait(edited((reply) => { box('RCF', '01-NOV-26', '03:10', 30)(reply); box('DLV', '02-NOV-26', '11:00', 33)(reply); }), SERIAL);
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update_local: '2026-11-02T11:00:00' });
    expect(delivered.events).toHaveLength(9);
  });

  it('delivers a waybill of several parts once every piece is', () => {
    const part = (count: string, sequenceNo: number) => (reply: Reply) => {
      reply.segments.unshift({ ...reply.segments[0]!, statusCode: 'DLV', statusMessage: 'Delivered', flightAirPort: 'DEL', eventDate: '02-NOV-26',
        eventTime: `11:${sequenceNo}`, numPieces: count, sequenceNo });
    };
    expect(parseKuwait(edited(part('40', 33)), SERIAL)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(parseKuwait(edited((reply) => { part('40', 33)(reply); part('47', 34)(reply); }), SERIAL)).toMatchObject({ current_stage: 'delivered' });
  });

  it('keeps an unknown waybill, one without milestones and an unreadable reply apart', () => {
    expect(() => parseKuwait(unknown(SERIAL), SERIAL)).toThrow(NotFoundError);
    expect(() => parseKuwait(unknown('12345675'), SERIAL)).toThrow(IndeterminateError);
    expect(() => parseKuwait(JSON.stringify({ responseCode: '-1', responseText: 'Service unavailable' }), SERIAL)).toThrow(IndeterminateError);
    expect(() => parseKuwait(JSON.stringify(departed), '12345675')).toThrow(IndeterminateError);
    expect(() => parseKuwait(edited((reply) => { reply.segments = []; reply.routingBox = []; }), SERIAL)).toThrow(NoHistoryError);
    for (const reply of ['nope', '[]', '{}', edited((row) => { row.segments[0]!.eventDate = '31-FEB-26'; }), edited((row) => { row.segments[0]!.statusCode = ''; }),
      edited((row) => { (row as { segments: unknown }).segments = 'none'; })]) {
      expect(() => parseKuwait(reply, SERIAL), reply.slice(0, 60)).toThrow(SchemaError);
    }
  });

  it('asks the lookup for the serial, with or without the prefix, and turns away another waybill', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(departed));
    for (const raw of [NUMBER, NUMBER.replace('-', ''), SERIAL]) await expect(tracker(fetcher).track({ number: raw })).resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(new Set(fetcher.mock.calls.map(([url]) => url))).toEqual(new Set([`https://services.kuwaitairways.com/cargo/api/GetCargoInfo/229/${SERIAL}/en`]));
    fetcher.mockClear();
    for (const raw of ['157-12345675', '229-12345676', '2291234567', '']) await expect(tracker(fetcher).track({ number: raw }), raw).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(kuwaitSerial('229 1234 5675')).toBe('12345675');
  });

  it('recognizes a waybill the airline knows, and reads a refusal as one', async () => {
    await expect(tracker(async () => Response.json(departed)).recognize!(NUMBER.replace('-', ''))).resolves.toMatchObject({ known: true });
    await expect(tracker(async () => new Response(unknown('12345675'))).recognize!('22912345675')).resolves.toMatchObject({ known: false });
    await expect(tracker(async () => new Response('denied', { status: 403 })).track({ number: NUMBER })).rejects.toBeInstanceOf(ChallengeError);
    await expect(tracker(async () => new Response('<title>Just a moment...</title>')).track({ number: NUMBER })).rejects.toBeInstanceOf(ChallengeError);
    expect(detectCarrierMatch('22912345675')).toMatchObject({ confidence: 'low', candidates: expect.arrayContaining(['kuwait-airways-cargo']) });
  });

  it('maps every status it knows', () => {
    for (const entry of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'kuwait-airways-cargo', providerCode: entry.code, description: entry.wording }), entry.code)
        .toMatchObject({ kind: 'mapped', stage: entry.stage });
    }
  });
});

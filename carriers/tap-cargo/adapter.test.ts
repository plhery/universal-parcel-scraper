import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusGapNote } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { normalizeTapCargoNumber, parseTapCargoReply, statusMap } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const flown = fixture('zurich-sao-paulo.json');
const reply = JSON.parse(found);
const segments: Record<string, unknown>[] = reply.Awb.Segments.Segment;
const withAwb = (fields: Record<string, unknown>) => JSON.stringify({ Awb: { ...reply.Awb, ...fields } });
const withSegments = (rows: unknown) => withAwb({ Segments: { Segment: rows } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const NUMBER = '04799999981';

describe('TAP Air Cargo', () => {
  it('takes the prefix 047 and eight digits whose last is the remainder by seven of the others', () => {
    expect(normalizeTapCargoNumber(' 047-9999 9981 ')).toBe(NUMBER);
    expect(normalizeTapCargoNumber('99999981')).toBe(NUMBER);
    for (const number of ['047-99999982', '080-99999981', '0479999998', 'ABCDEFGH']) {
      expect(() => normalizeTapCargoNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('reads the messages in the order the cargo system received them, once each, at their stations and wall clocks', () => {
    const result = parseTapCargoReply(found, '047-99999981');
    expect(result.events!.map(({ local_time, location, provider_code, description, stage }) =>
      [local_time, location, provider_code, description, stage])).toEqual([
      ['2026-03-16T16:00', 'GRU', 'AWD', 'Arrival documents delivered to Consignee/Agent', undefined],
      ['2026-03-16T15:45', 'GRU', 'DLV', 'Delivered', 'delivered'],
      ['2026-03-16T11:20', undefined, 'CCD', 'Customs Cleared', undefined],
      ['2026-03-15T09:00', 'GRU', 'NFD', 'Consignee/Agent notified of arrival', 'ready_for_pickup'],
      ['2026-03-15T08:30', 'GRU', 'RCF', 'Received From Flight', 'in_transit'],
      ['2026-03-15T05:50', 'GRU', 'ARR', 'Arrived', 'in_transit'],
      ['2026-03-14T23:10', 'LIS', 'DEP', 'Departed', 'in_transit'],
      ['2026-03-14T20:05', 'LIS', 'MAN', 'Manifested on Flight', undefined],
      ['2026-03-13T18:40', 'LIS', 'RCS', 'Received From Shipper', 'accepted'],
      ['2026-03-10T09:15', 'LIS', 'KK', 'Booked', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', provider_code: 'DLV', last_update: null, last_update_local: '2026-03-16T15:45', expected_delivery: null });
    expect(result.events!.every((event) => !event.time)).toBe(true);
  });

  it('reads a flown waybill: each message once, a landing after midnight on its own day, and a station by its clock', () => {
    const result = parseTapCargoReply(flown, '047-30205070');
    expect(result.events!.map(({ local_time, location, provider_code, description, stage }) =>
      [local_time, location, provider_code, description, stage])).toEqual([
      ['2023-09-01T19:17', 'GRU', 'AWD', 'Arrival documents delivered to Consignee/Agent', undefined],
      ['2023-09-01T19:17', 'GRU', 'DLV', 'Delivered', 'delivered'],
      ['2023-08-31T05:10', 'GRU', 'NFD', 'Consignee/Agent notified of arrival', 'ready_for_pickup'],
      // The reply dates it 30 August, the day the flight left Lisbon.
      ['2023-08-31T00:38', 'GRU', 'RCF', 'Received From Flight', 'in_transit'],
      ['2023-08-30T18:20', 'LIS', 'DEP', 'Departed', 'in_transit'],
      ['2023-08-30T18:00', 'LIS', 'DEP', 'Departed on Flight', 'in_transit'],
      ['2023-08-30T13:44', 'LIS', 'MAN', 'Manifested on Flight', undefined],
      ['2023-08-30T12:12', 'LIS', undefined, 'Planned For Flight', undefined],
      ['2023-08-30T12:11', 'LIS', 'KK', 'Booked', 'in_transit'],
      ['2023-08-30T11:39', 'LIS', 'RCS', 'Received From Shipper', 'in_transit'],
      ['2023-08-30T10:09', 'LIS', undefined, 'Planned For Flight', undefined],
      ['2023-08-30T10:07', 'LIS', 'KK', 'Booked', 'in_transit'],
      ['2023-08-30T10:05', 'LIS', 'RCF', 'Received From Flight', 'in_transit'],
      ['2023-08-30T09:33', 'ZRH', 'KK', 'Booked', 'in_transit'],
      ['2023-08-30T08:28', 'LIS', 'ARR', 'Arrived', 'in_transit'],
      ['2023-08-30T06:58', 'ZRH', 'DEP', 'Departed', 'in_transit'],
      ['2023-08-30T06:53', 'ZRH', 'DEP', 'Departed on Flight', 'in_transit'],
      ['2023-08-29T22:45', 'ZRH', 'MAN', 'Manifested on Flight', undefined],
      ['2023-08-29T17:26', 'ZRH', 'RCS', 'Received From Shipper', 'accepted'],
      ['2023-08-27T06:20', 'ZRH', undefined, 'Planned For Flight', undefined],
      ['2023-08-25T12:15', 'LIS', undefined, 'Planned For Flight', undefined],
      ['2023-08-25T10:52', 'LIS', 'KK', 'Booked', 'registered'],
      ['2023-08-25T11:52', 'ZRH', 'KK', 'Booked', 'registered'],
    ]);
    expect(result).toMatchObject({ current_stage: 'delivered', last_update_local: '2023-09-01T19:17' });

    // Before the landing, the onward flight's booking, its plan and its manifest leave the goods on their way.
    const rows = JSON.parse(flown).Awb.Segments.Segment as Record<string, string>[];
    const until = (code: string) => rows.slice(0, rows.map((row) => row.StatusCode).lastIndexOf(code) + 1);
    const partial = (code: string) => parseTapCargoReply(JSON.stringify({ Awb: { ...JSON.parse(flown).Awb, Segments: { Segment: until(code) } } }), '047-30205070');
    expect(partial('KK')).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Booked' });
    expect(partial('MAN')).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Manifested on Flight' });
    expect(partial('NFD')).toMatchObject({ current_stage: 'ready_for_pickup', last_update_local: '2023-08-31T05:10' });
  });

  it('passes over the messages that keep the stage, and files a notice or a delivery away from the destination in transit', () => {
    const before = (sequence: number) => segments.filter((row) => Number(row['@sequence']) <= sequence);
    expect(parseTapCargoReply(withSegments(before(9)), NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup',
      last_status_text: 'Customs Cleared', provider_code: 'CCD', last_update_local: '2026-03-16T11:20' });
    const elsewhere = parseTapCargoReply(withAwb({ AwbDestination: 'VCP' }), NUMBER);
    expect(elsewhere).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Arrival documents delivered to Consignee/Agent' });
    expect(elsewhere.events!.filter((event) => event.stage === 'in_transit').map((event) => event.provider_code))
      .toEqual(['DLV', 'NFD', 'RCF', 'ARR', 'DEP']);
    expect(parseTapCargoReply(withSegments(segments[0]), NUMBER)).toMatchObject({ current_stage: 'registered', events: [{ provider_code: 'KK' }] });
  });

  it('stages each code as its statuses.json records, and lists the codes that keep the stage before them', () => {
    for (const { code, wording, stage } of statuses.entries as { code?: string; wording: string; stage: string | null }[]) {
      expect(statusMap.stage(code ?? null, wording.toLowerCase()) ?? null, wording).toBe(stage);
      expect(statusGapNote(statusMap, code ?? null, wording.toLowerCase()) !== undefined, wording).toBe(stage === null);
    }
  });

  it('reads the flight legs the tracking page shows when the waybill has no messages, dated and placed as the page does', () => {
    const legs = [
      { Status: 'DEP', FlightOrigin: 'LIS', FlightDest: 'OPO', FlightNum: 'TP9100', FlightDate: '14MAR26', DepartureDate: '14MAR26',
        DepartureTime: '08:00', ArrivalDate: '14MAR26', ArrivalTime: '09:00', Pieces: 3, Weight: 120 },
      { Status: 'RCF', FlightOrigin: 'OPO', FlightDest: 'GRU', FlightNum: 'TP9101', FlightDate: '15MAR26', DepartureDate: '15MAR26',
        DepartureTime: '23:00', ArrivalDate: '16MAR26', ArrivalTime: '06:00', Pieces: 3, Weight: 120 },
    ];
    const result = parseTapCargoReply(withAwb({ Segments: '', Routing: { line: legs } }), NUMBER);
    expect(result.events).toEqual([
      { description: 'Received from the flight', local_time: '2026-03-16', provider_code: 'RCF', location: 'GRU', stage: 'in_transit', stage_source: 'carrier_map' },
      { description: 'Boarded the flight', local_time: '2026-03-14', provider_code: 'DEP', location: 'LIS', stage: 'in_transit', stage_source: 'carrier_map' },
    ]);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Received from the flight', last_update_local: '2026-03-16' });
    expect(parseTapCargoReply(withAwb({ Segments: '', Routing: { line: { ...legs[1], Status: 'DLV' } } }), NUMBER))
      .toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered to recipient' });
  });

  it('reads the message naming the waybill as not found, a waybill without messages as no history, and another answer as inconclusive', () => {
    expect(() => parseTapCargoReply(missing, '04799999992')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTapCargoReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTapCargoReply(JSON.stringify({ Awb: { '@num': '', ErrorMessage: 'Error: Service unavailable.' } }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTapCargoReply(withAwb({ '@num': '047-99999992' }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTapCargoReply(withAwb({ Segments: '', Routing: '' }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '{}', JSON.stringify({ Awb: [] }), withAwb({ Segments: 'x' }), withSegments(['x']),
      withSegments([{ ...segments[0], EventDate: '31FEB26' }]), withSegments([{ ...segments[0], EventTime: '' }]),
      withAwb({ Segments: '', Routing: { line: [{ Status: 'DEP', FlightOrigin: 'LIS' }] } })]) {
      expect(() => parseTapCargoReply(body, NUMBER), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the waybill as the tracking page does, and tells the not-found 400 from other answers', async () => {
    const json = { 'Content-Type': 'application/json; charset=utf-8' };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 400, headers: json }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '047-9999 9992' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('04799999992')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' } });
    expect(JSON.parse(String(init!.body))).toEqual({ AirwayBillNumber: '04799999992' });
    await expect(tracker.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });

    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200, headers: json }));
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    for (const number of ['047-99999982', '080-99999981', 'TEST0000000001']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const refused = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Bad Request</html>', { status: 400 }));
    await expect(adapter(environment(refused)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    const blocked = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Just a moment...</html>', { status: 403 }));
    await expect(adapter(environment(blocked)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});

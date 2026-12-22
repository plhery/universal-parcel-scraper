import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { normalizeStatusWording, statusGapNote } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { normalizeQantasWaybill, parseQantasReply } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

type Json = Record<string, unknown>;
const found = readFileSync(new URL('./fixtures/found.json', import.meta.url), 'utf8');
const NUMBER = '081-12345675';
const [reply] = JSON.parse(found) as [{ shipmentSummary: Json; shipmentHistory: Json[]; unitOfMeasures: Json }];
const history = reply.shipmentHistory;
const withHistory = (rows: Json[], summary: Json = {}) =>
  JSON.stringify([{ ...reply, shipmentSummary: { ...reply.shipmentSummary, ...summary }, shipmentHistory: rows }]);
const error = (errorMessage: string, awb = NUMBER) => JSON.stringify([{ shipmentError: { awb, errorMessage } }]);
const upTo = (code: string, station: string) =>
  history.slice(0, history.findIndex((row) => row.eventType === code && row.airportCode === station) + 1);
const row = (eventType: string, eventName: string, airportCode: string, transactionDate: string, extra: Json = {}) =>
  ({ eventType, eventName, airportCode, transactionDate, pieces: 3, flightDetails: '{}', eventDetails: '{}', ...extra });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Qantas Freight', () => {
  it('takes the prefix 081 and eight digits with their check digit, and hyphenates them', () => {
    for (const number of [NUMBER, '08112345675', ' 081 1234 5675 ', '12345675']) expect(normalizeQantasWaybill(number)).toBe(NUMBER);
    for (const number of ['081-12345674', '080-12345675', '081-1234567', 'ABCDEFGH']) {
      expect(() => normalizeQantasWaybill(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('reads the milestones newest first at their stations, one for all the flights of a booking', () => {
    const result = parseQantasReply(found, NUMBER);
    expect(result.events!.map(({ time, location, provider_code, description, stage }) =>
      [time, location, provider_code, description, stage])).toEqual([
      ['2026-01-21T09:24:00+10:00', 'TSV', 'DLV', 'Collected from terminal', 'delivered'],
      ['2026-01-21T08:59:28+10:00', 'TSV', 'RCF', 'Prepared for collection (QF7332)', 'in_transit'],
      ['2026-01-21T07:20:00+10:00', 'TSV', 'ARR', 'Flight landed (QF7332)', 'in_transit'],
      ['2026-01-21T05:31:00+10:00', 'BNE', 'DEP', 'Departed (QF7332)', 'in_transit'],
      ['2026-01-21T01:33:29+10:00', 'BNE', 'PRE', 'Allocated to flight (QF7332)', undefined],
      ['2026-01-21T00:59:23+10:00', 'BNE', 'RCF', 'Prepared for onward flight (QF7350)', 'in_transit'],
      ['2026-01-21T00:11:00+10:00', 'BNE', 'ARR', 'Arrived at transfer port (QF7350)', 'in_transit'],
      ['2026-01-20T22:53:00+11:00', 'MEL', 'DEP', 'Departed (QF7350)', 'in_transit'],
      ['2026-01-20T22:10:00+11:00', 'MEL', 'ARR', 'Arrived at transfer port (QF7365)', 'in_transit'],
      ['2026-01-20T21:30:22+11:00', 'MEL', 'PRE', 'Allocated to flight (QF7350)', undefined],
      ['2026-01-20T21:30:22+11:00', 'MEL', 'RCF', 'Prepared for onward flight (QF7365)', 'in_transit'],
      ['2026-01-20T21:10:00+11:00', 'LST', 'DEP', 'Departed (QF7365)', 'in_transit'],
      ['2026-01-20T18:16:00+11:00', 'LST', 'PRE', 'Allocated to flight (QF7365)', undefined],
      ['2026-01-20T18:07:13+11:00', 'LST', 'RCS', 'Accepted at terminal', 'accepted'],
      ['2026-01-20T18:07:11+11:00', 'LST', 'BKD', 'Updated flight details (QF7365, QF7350, QF7332)', undefined],
      // Booked in Sydney, where the goods never were.
      ['2026-01-20T16:17:11+11:00', undefined, 'BKD', 'Flight details (QF7365, QF7350, QF7332)', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Collected from terminal',
      provider_code: 'DLV', last_update: '2026-01-21T09:24:00+10:00', delivered_at: '2026-01-21T09:24:00+10:00', signed_by: 'APG',
      receiver_name: 'STARTRACK', sender_name: 'STARTRACK', service_name: 'APG FREIGHTR', weight_kg: 30, expected_delivery: null });
    // The arrival at Melbourne and the next flight's allocation share a second: the tracker's order tells them apart.
    expect(result.events!.filter((event) => event.time === '2026-01-20T21:30:22+11:00').map((event) => event.tie_order)).toEqual([1, 0]);
  });

  it('keeps the stage under a plan, a changed booking and the papers', () => {
    expect(parseQantasReply(withHistory(upTo('PRE', 'LST')), NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'accepted',
      last_status_text: 'Allocated to flight (QF7365)' });
    const rebooked = parseQantasReply(withHistory([...upTo('DEP', 'LST'), row('BKD', 'Updated flight details', 'SYD', '2026-01-20T21:20:00+11:00')]), NUMBER);
    expect(rebooked).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Updated flight details' });
    expect(rebooked.events![0]).toEqual({ description: 'Updated flight details', time: '2026-01-20T21:20:00+11:00', provider_code: 'BKD' });
    expect(parseQantasReply(withHistory([...history, row('AWR', 'Documents Arrived', 'TSV', '2026-01-21T10:00:00+10:00')]), NUMBER))
      .toMatchObject({ status: 'delivered', delivered_at: '2026-01-21T09:24:00+10:00' });
    // A booking that is only known changed is registered all the same.
    expect(parseQantasReply(withHistory([row('BKD', 'Updated flight details', 'LST', '2026-01-20T16:17:11+11:00')]), NUMBER))
      .toMatchObject({ status: 'pending', current_stage: 'registered' });
  });

  it('delivers a split shipment with its last pieces, at the destination only', () => {
    const collected = (transactionDate: string, pieces: number, airportCode = 'TSV') =>
      row('DLV', 'Collected from terminal', airportCode, transactionDate, { pieces, eventDetails: { deliveredTo: 'APG' } });
    const landed = upTo('RCF', 'TSV');
    const part = parseQantasReply(withHistory([...landed, collected('2026-01-21T09:24:00+10:00', 1)]), NUMBER);
    expect(part).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(part).not.toHaveProperty('delivered_at');
    expect(part).not.toHaveProperty('signed_by');
    const all = parseQantasReply(withHistory([...landed, collected('2026-01-21T09:24:00+10:00', 1), collected('2026-01-21T11:00:00+10:00', 2)]), NUMBER);
    expect(all).toMatchObject({ status: 'delivered', delivered_at: '2026-01-21T11:00:00+10:00', signed_by: 'APG' });
    expect(all.events!.slice(0, 2).map((event) => event.stage)).toEqual(['delivered', 'in_transit']);
    expect(parseQantasReply(withHistory([...landed, collected('2026-01-21T09:24:00+10:00', 3, 'BNE')]), NUMBER))
      .toMatchObject({ current_stage: 'in_transit' });
    expect(parseQantasReply(withHistory([...landed, row('NFD', 'Ready for collection', 'TSV', '2026-01-21T09:05:00+10:00')]), NUMBER))
      .toMatchObject({ current_stage: 'ready_for_pickup' });
  });

  it('reads each milestone as its statuses.json records, with or without its flights', () => {
    for (const { code, wording, stage } of statuses.entries as { code?: string; wording: string; stage: string | null }[]) {
      for (const text of [wording, `${wording} (QF7365, QF7350)`]) {
        const key = normalizeStatusWording(text);
        expect(statusMap.stage(code ?? null, key), text).toBe(stage ?? undefined);
        expect(statusGapNote(statusMap, code ?? null, key) !== undefined, text).toBe(stage === null);
      }
    }
  });

  it.each([
    ['an unknown waybill', error('AWB data not found'), 'not_found'],
    ['a number it refuses', error('Invalid format - AWB'), 'invalid_input'],
    ['another refusal', error('Service unavailable'), 'indeterminate'],
    ['an unknown waybill it was not asked', error('AWB data not found', '081-99999992'), 'indeterminate'],
    ['another waybill', withHistory(history, { awb: '081-99999992' }), 'indeterminate'],
    ['a waybill without milestones', withHistory([]), 'indeterminate'],
    ['an empty list', '[]', 'schema'],
    ['a milestone without a time', withHistory([row('DEP', 'Departed', 'LST', '')]), 'schema'],
    ['a page', '<html></html>', 'schema'],
  ])('answers %s with its error', (_name, body, kind) => {
    expect(() => parseQantasReply(body, NUMBER)).toThrow(expect.objectContaining({ kind }));
  });

  it('posts the hyphenated waybill with a browser user agent, once more when the tracker hangs up', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockImplementation(async () => new Response(found));
    await expect(adapter(environment(fetcher)).track({ number: '08112345675' })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [url, init] = fetcher.mock.calls[1]!;
    expect(url).toBe(LOOKUP);
    expect(init!.body).toBe('["081-12345675"]');
    expect(new Headers(init!.headers).get('user-agent')).toMatch(/^Mozilla\/5\.0 .*Chrome\//);
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [302, 'transport']])('reads HTTP %i as %s', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response('', { status }));
    await expect(adapter(environment(fetcher)).track({ number: NUMBER })).rejects.toMatchObject({ kind });
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording, statusGapNote } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { DEFAULT_USER_AGENT } from '../../core/transport/index.js';
import { adapter, LOOKUP } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };
import { normalizeAeromexicoWaybill, parseAeromexicoReply } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const NUMBER = numbers.records[0]!.number;
const now = Date.parse('2026-04-01T12:00:00Z');
const read = (body: string) => parseAeromexicoReply(body, NUMBER, { now });
/** An answer with these milestones, each after the line of its waybill. */
const answer = (milestones: string[], waybill = `${NUMBER}JFKMEX/T3K459.00`) =>
  JSON.stringify({ data: `FSA/6\r\n${milestones.map((line) => `${waybill}\r\n${line}\r\n`).join('')}` });
const BOOKED = 'BKD/AM0409/09MAR/JFKMEX/T3K459.00/A1450/A1948';
const ACCEPTED = 'RCS/08MAR2153/JFK/T3K459.00';
const environment = (body: string, status = 200) => {
  const fetcher = vi.fn(async () => new Response(body, { status, headers: { 'content-type': 'application/json; charset=utf-8' } }));
  return { fetcher, tracker: adapter({ fetcher: fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }) };
};

describe('Aeroméxico Cargo', () => {
  it('takes 139 and eight digits whose last is the remainder by seven of the others', () => {
    expect(normalizeAeromexicoWaybill(' 139 9999-9992 ')).toBe('139-99999992');
    for (const number of ['139-99999991', '99999992', '230-99999992', '139-9999999', 'ABCDEFGH']) {
      expect(() => normalizeAeromexicoWaybill(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it("reads the milestones newest first, on their stations' clocks", () => {
    const result = read(fixture('delivered.json'));
    expect(result.events!.map(({ local_time, location, provider_code, description, stage }) => [local_time, location, provider_code, description, stage])).toEqual([
      ['2026-03-10T07:15:00', 'MEX', 'DLV', 'Delivered', 'delivered'],
      ['2026-03-10T07:15:00', 'MEX', 'AWD', 'Documents delivered', undefined],
      ['2026-03-10T07:15:00', 'MEX', 'NFD', 'Consignee notified', 'ready_for_pickup'],
      ['2026-03-09T23:41:00', 'MEX', 'RCF', 'Available for delivery (AM0409)', 'ready_for_pickup'],
      ['2026-03-09', 'MEX', 'AWR', 'Documents received (AM0409)', undefined],
      ['2026-03-09', 'MEX', 'ARR', 'Arrived (AM0409)', 'in_transit'],
      ['2026-03-09T14:50:00', 'JFK', 'DEP', 'Take off (AM0409)', 'in_transit'],
      ['2026-03-09', 'JFK', 'MAN', 'Manifested (AM0409)', undefined],
      ['2026-03-08T21:53:00', 'JFK', 'RCS', 'Received at origin warehouse', 'accepted'],
      [undefined, 'JFK', 'BKD', 'Reserved to fly (AM0409, 09MAR)', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered',
      provider_code: 'DLV', last_update: null, last_update_local: '2026-03-10T07:15:00', weight_kg: 459, expected_delivery: null });
    expect(result).not.toHaveProperty('signed_by');
  });

  it('dates a scan in the latest year that does not put it ahead', () => {
    const at = (line: string, day: string) => parseAeromexicoReply(answer([line]), NUMBER, { now: Date.parse(`${day}T12:00:00Z`) }).events![0]!.local_time;
    expect(at(ACCEPTED, '2027-01-02')).toBe('2026-03-08T21:53:00');
    expect(at('RCS/31DEC2153/JFK/T3K459.00', '2027-01-02')).toBe('2026-12-31T21:53:00');
    expect(at('RCS/03JAN0030/JFK/T3K459.00', '2027-01-02')).toBe('2027-01-03T00:30:00');
    expect(at('RCS/29FEB0030/JFK/T3K459.00', '2027-01-02')).toBe('2024-02-29T00:30:00');
    for (const line of ['RCS/31FEB0030/JFK/T3K459.00', 'RCS/08XXX0030/JFK/T3K459.00', 'RCS/08MAR2553/JFK/T3K459.00', 'RCS/JFK']) {
      expect(() => read(answer([line])), line).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it("puts a clock marked as the next day's a day after its flight", () => {
    const at = (line: string) => read(answer([ACCEPTED, line])).events![0]!.local_time;
    expect(at('RCF/AM0409/09MAR0159-N/MEX/T3K459.00')).toBe('2026-03-10T01:59:00');
    expect(at('RCF/AM0409/31MAR0159-N/MEX/T3K459.00')).toBe('2026-04-01T01:59:00');
    expect(at('RCF/AM0409/09MAR2341-P/MEX/T3K459.00')).toBe('2026-03-08T23:41:00');
    // A mark no answer has shown yet: the flight's day is all that is sure.
    expect(at('RCF/AM0409/09MAR0159-X/MEX/T3K459.00')).toBe('2026-03-09');
    expect(read(answer([ACCEPTED, 'RCF/AM0409/09MAR0159-N/MEX/T3K459.00']))).toMatchObject({
      current_stage: 'ready_for_pickup', last_status_text: 'Available for delivery (AM0409)', last_update_local: '2026-03-10T01:59:00' });
  });

  it('keeps the stage under a later booking, which has the day of its flight and no date', () => {
    expect(read(answer([BOOKED]))).toMatchObject({ current_stage: 'registered', status: 'pending', last_update: null });
    const again = read(answer([BOOKED, ACCEPTED, 'BKD/AM0411/24APR/JFKMEX/T3K459.00/S1450/S1948']));
    expect(again).toMatchObject({ current_stage: 'accepted', last_status_text: 'Reserved to fly (AM0411, 24APR)', last_update_local: '2026-03-08T21:53:00' });
    expect(again.events![0]).toEqual({ description: 'Reserved to fly (AM0411, 24APR)', provider_code: 'BKD' });
  });

  it("takes a departure's own time only when it is the actual one", () => {
    expect(read(answer([ACCEPTED, 'DEP/AM0409/09MAR/JFKMEX/T3K459.00/E1450/E1948'])).events![0]).toMatchObject({ local_time: '2026-03-09', stage: 'in_transit' });
  });

  it('waits for all the pieces before the goods are available or delivered', () => {
    const part = read(answer([ACCEPTED, 'RCF/AM0409/09MAR2341/MEX/P1K153.00']));
    expect(part).toMatchObject({ current_stage: 'in_transit', last_status_text: 'In connection / transit (AM0409)' });
    const rest = ['RCF/AM0409/09MAR2341/MEX/P1K153.00', 'RCF/AM0411/10MAR2341/MEX/P2K306.00', 'DLV/11MAR0900/MEX/P1K153.00/A PERSON'];
    expect(read(answer(rest.slice(0, 2)))).toMatchObject({ current_stage: 'ready_for_pickup' });
    const collected = read(answer(rest));
    expect(collected).toMatchObject({ current_stage: 'in_transit' });
    expect(collected).not.toHaveProperty('signed_by');
    expect(read(answer([...rest, 'DLV/12MAR0900/MEX/P2K306.00/A PERSON', 'AWD/12MAR0930/MEX/T3K459.00']))).toMatchObject({
      current_stage: 'delivered', last_status_text: 'Delivered', last_update_local: '2026-03-12T09:00:00', signed_by: 'A PERSON' });
  });

  it('files a transfer or a notice away from the destination in transit, and keeps a code it does not know without a stage', () => {
    expect(read(answer([ACCEPTED, 'TFD/AF/09MAR1200/CDG/T3K459.00']))).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Transferred to another operator (AF)' });
    expect(read(answer([ACCEPTED, 'NFD/09MAR1200/CDG/T3K459.00']))).toMatchObject({ current_stage: 'in_transit' });
    const unknown = read(answer([ACCEPTED, 'DIS/AM0409/09MAR1200/JFK/OFLD/T3K459.00', 'OSI/A REMARK']));
    expect(unknown).toMatchObject({ current_stage: 'accepted', last_status_text: 'DIS (AM0409)' });
    expect(unknown.events).toHaveLength(2);
  });

  it('stages each wording as its statuses.json records, and lists those that keep the stage before them', () => {
    for (const { code, wording, stage } of statuses.entries) {
      const words = normalizeStatusWording(`${wording} (AM0409)`);
      expect(statusMap.stage(code, words), wording).toBe(stage ?? undefined);
      expect(statusGapNote(statusMap, code, words) !== undefined, code).toBe(stage === null);
    }
  });

  it('asks the service for the prefix and serial', async () => {
    const { fetcher, tracker } = environment(fixture('delivered.json'));
    await expect(tracker.track({ number: NUMBER.replace('-', '') })).resolves.toMatchObject({ status: 'delivered' });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toBe(`${LOOKUP}${NUMBER.replace('-', '/')}`);
    expect(new Headers(init.headers).get('user-agent')).toBe(DEFAULT_USER_AGENT);
  });

  it('tells apart the answers that are no history', async () => {
    const cases: [string, number, Record<string, unknown>][] = [
      [fixture('not-found.json'), 500, { kind: 'not_found' }],
      ['{"message":"Track not information"}', 500, { kind: 'indeterminate' }],
      ['{"message":"server error"}', 500, { kind: 'transport' }],
      ['<html>', 500, { kind: 'transport' }],
      [answer([ACCEPTED], '139-99999992JFKMEX/T3K459.00'), 200, { kind: 'indeterminate' }],
      [JSON.stringify({ data: `FSA/6\r\n${NUMBER}JFKMEX/T3K459.00\r\n` }), 200, { kind: 'indeterminate', reason: 'listed' }],
      ['{"data":"FSA/6"}', 200, { kind: 'schema' }],
      ['{"data":""}', 200, { kind: 'schema' }],
      ['<html>', 200, { kind: 'schema' }],
      ['', 429, { kind: 'rate_limited' }],
      ['<H1>Access Denied</H1>', 403, { kind: 'challenge' }],
    ];
    for (const [body, status, error] of cases) {
      await expect(environment(body, status).tracker.track({ number: NUMBER }), `${status} ${body.slice(0, 80)}`).rejects.toMatchObject(error);
    }
  });

  it('is offered and asked about waybills from 139 whose last digit can be a check digit', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(recognitionCandidates('13999999992').map(({ carrier }) => carrier)).toContain('aeromexico-cargo');
    for (const number of ['13999999997', '13899999992', '1399999999']) expect(detectCarrierMatch(number).candidates, number).not.toContain('aeromexico-cargo');
  });
});

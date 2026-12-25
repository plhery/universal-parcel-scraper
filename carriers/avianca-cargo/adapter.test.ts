import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { statusGapNote } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { DEFAULT_USER_AGENT } from '../../core/transport/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { normalizeAviancaWaybill, parseAviancaReply } from './parser.js';
import { aviancaStatus, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

type Json = Record<string, unknown>;
interface Reply { responseDto: Json; businessDto: (Json & { shipment_summary: Json; shipment_summary_complete: Json; shipment_history: Json[]; shipment_history_complete: Json[] })[] }
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = (change: (record: Reply['businessDto'][number]) => void = () => {}): string => {
  const reply = JSON.parse(fixture('found.json')) as Reply;
  change(reply.businessDto[0]!);
  return JSON.stringify(reply);
};
/** The reply with the milestones up to one of them, in the full list's order. */
const upTo = (count: number, ...more: Json[]) => found((record) => {
  record.shipment_history_complete = [...record.shipment_history_complete.slice(0, count), ...more];
});
const reply = (body: string, status = 200) => vi.fn(async () => new Response(body, { status, headers: { 'content-type': 'application/json; charset=utf-8' } }));
const environment = (fetcher: unknown) => ({ fetcher: fetcher as typeof fetch, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const NUMBER = '729-99999992';

describe('Avianca Cargo', () => {
  it("takes the prefixes of the group's airlines and eight digits whose last is the remainder by seven of the others", () => {
    expect(normalizeAviancaWaybill(' 729 9999-9992 ')).toBe(NUMBER);
    for (const prefix of ['134', '202', '133']) expect(normalizeAviancaWaybill(`${prefix}99999992`)).toBe(`${prefix}-99999992`);
    for (const number of ['729-99999991', '99999992', '230-99999992', '729-9999999', 'ABCDEFGH']) {
      expect(() => normalizeAviancaWaybill(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('reads the milestones that stand, newest first, at their stations and with their offsets', () => {
    const result = parseAviancaReply(found(), NUMBER);
    expect(result.events!.map(({ time, location, provider_code, description, stage }) => [time, location, provider_code, description, stage])).toEqual([
      ['2026-03-16T14:32:00-04:00', 'MIA', 'AWD', 'Documents Delivered', undefined],
      ['2026-03-16T14:20:00-04:00', 'MIA', 'DLV', 'Delivered', 'delivered'],
      ['2026-03-16T10:15:00-04:00', 'MIA', 'DLV', 'Delivered', 'in_transit'],
      ['2026-03-14T06:50:00-04:00', 'MIA', 'RCF', 'Received From Flight (QT4041)', 'in_transit'],
      ['2026-03-14T03:28:00-04:00', 'MIA', 'ARR', 'Arrived (QT4041)', 'in_transit'],
      ['2026-03-13T22:31:00-05:00', 'MDE', 'DEP', 'Departed (QT4041)', 'in_transit'],
      ['2026-03-13T19:47:00-05:00', 'MDE', 'MAN', 'Manifested (QT4041)', undefined],
      ['2026-03-12T17:25:00-05:00', 'MDE', 'RCS', 'Received From Shipper', 'accepted'],
      ['2026-03-12T16:40:00-05:00', 'MDE', 'FOH', 'Freight On Hand', 'accepted'],
      ['2026-03-10T09:12:00-05:00', 'MDE', 'BKD', 'Booked (QT4041)', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered',
      provider_code: 'DLV', last_update: '2026-03-16T14:20:00-04:00', delivered_at: '2026-03-16T14:20:00-04:00', weight_kg: 86, expected_delivery: null });
  });

  it('leaves out a scan taken back with a negative count of pieces, and the papers saved before the last time', () => {
    const codes = (body: string) => parseAviancaReply(body, NUMBER).events!.map(({ provider_code }) => provider_code);
    expect(codes(upTo(4))).toEqual(['RCF', 'RCS', 'FOH', 'BKD']);
    expect(codes(upTo(7))).toEqual(['MAN', 'RCS', 'FOH', 'BKD']);
    expect(parseAviancaReply(upTo(7), NUMBER)).toMatchObject({ current_stage: 'accepted', last_status_text: 'Manifested (QT4041)' });
  });

  it('keeps the stage under a later booking, whose airport is a place only where the goods are', () => {
    const [booked] = (JSON.parse(found()) as Reply).businessDto[0]!.shipment_history_complete;
    const again = parseAviancaReply(upTo(3, { ...booked, transaction_date: '2026-03-13T08:00:00-05:00', airport_code: 'BOG' }), NUMBER);
    expect(again).toMatchObject({ current_stage: 'accepted', current_stage_source: 'carrier_map', last_status_text: 'Booked (QT4041)' });
    expect(again.events![0]).toMatchObject({ stage: 'accepted', stage_source: 'none' });
    expect(again.events![0]).not.toHaveProperty('location');
    // One written after the goods are collected leaves the delivery at its own scan.
    const late = parseAviancaReply(upTo(99, { ...booked, transaction_date: '2026-03-17T08:00:00-05:00' }), NUMBER);
    expect(late).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-03-16T14:20:00-04:00', last_status_text: 'Delivered' });
    expect(late.events![0]).toMatchObject({ provider_code: 'BKD', stage: 'delivered', stage_source: 'none' });
    expect(parseAviancaReply(upTo(1), NUMBER)).toMatchObject({ current_stage: 'registered', events: [{ location: 'MDE' }] });
  });

  it("names the country of destination when its airport's clock is one country's alone", () => {
    const bound = (airport: string) => parseAviancaReply(found((record) => { record.shipment_summary_complete.destination = airport; }), NUMBER).destination_country;
    expect(bound('BOG')).toBe('CO');
    expect(bound('MIA')).toBeUndefined();
  });

  it('files a collection of part of the pieces, or away from the destination, in transit', () => {
    expect(parseAviancaReply(upTo(11), NUMBER)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Delivered' });
    const elsewhere = parseAviancaReply(found((record) => { record.shipment_summary_complete.destination = 'JFK'; }), NUMBER);
    expect(elsewhere).toMatchObject({ current_stage: 'in_transit' });
    expect(elsewhere).not.toHaveProperty('delivered_at');
  });

  it('reads the short list when the reply leaves the full one out', () => {
    const result = parseAviancaReply(found((record) => { record.shipment_history_complete = []; }), NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered' });
  });

  it('stages each wording as its statuses.json records, and lists those that keep the stage before them', () => {
    for (const { code, wording, stage } of statuses.entries) {
      expect(aviancaStatus(wording), wording).toEqual({ code, staged: stage ? { stage, source: 'carrier_map' } : null });
      expect(statusGapNote(statusMap, code, wording) !== undefined, code).toBe(stage === null);
    }
  });

  it('asks the lookup for the hyphenated waybill', async () => {
    const fetcher = reply(found());
    await expect(adapter(environment(fetcher)).track({ number: '72999999992' })).resolves.toMatchObject({ status: 'delivered' });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toBe(`${LOOKUP}${NUMBER}`);
    expect(new Headers(init.headers).get('user-agent')).toBe(DEFAULT_USER_AGENT);
  });

  it('tells apart the answers that are no history', async () => {
    const verdict = (response: string, message: string) => JSON.stringify({ responseDto: { response, message }, totalRecords: 0, businessDto: [] });
    const cases: [string, number, Json][] = [
      [fixture('not-found.json'), 500, { kind: 'indeterminate' }],
      [verdict('WARNING', 'AWB no encontrado'), 200, { kind: 'not_found' }],
      [verdict('OK', ''), 200, { kind: 'not_found' }],
      [found((record) => { Object.assign(record, { shipment_summary: null, shipment_summary_complete: null }); }), 200, { kind: 'not_found' }],
      [found((record) => { record.shipment_summary_complete.awb = '729-00000011'; }), 200, { kind: 'indeterminate' }],
      [found((record) => { Object.assign(record, { shipment_history: [], shipment_history_complete: [] }); }), 200, { kind: 'indeterminate', reason: 'listed' }],
      [verdict('FAIL', 'Rate limit exceeded. Please try again later.'), 200, { kind: 'rate_limited' }],
      ['', 429, { kind: 'rate_limited' }],
      ['<H1>Access Denied</H1>', 403, { kind: 'challenge' }],
      ['<html>', 500, { kind: 'transport' }],
      ['<html>', 200, { kind: 'schema' }],
    ];
    for (const [body, status, error] of cases) {
      await expect(adapter(environment(reply(body, status))).track({ number: NUMBER }), `${status} ${body.slice(0, 80)}`).rejects.toMatchObject(error);
    }
  });

  it('is offered and asked about waybills from 729 whose last digit can be a check digit', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(recognitionCandidates('72999999992').map(({ carrier }) => carrier)).toContain('avianca-cargo');
    for (const number of ['72999999997', '72899999992', '7299999999']) expect(detectCarrierMatch(number).candidates, number).not.toContain('avianca-cargo');
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseMyibReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const entry = JSON.parse(found)[0];
const withEntry = (fields: Record<string, unknown>) => JSON.stringify([{ ...entry, ...fields }]);
const row = (id: number, name: string, utc: string, local?: string) => ({ status: { id, name }, time: { utc, ...(local ? { local } : {}) },
  location: { city: 'HONOLULU', state: 'HI', zip: '96813', country: 'US' }, comment: null });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('International Bridge', () => {
  it("reads the history newest first at each facility's offset, as the page shows it, the delivery's comment and the USPS number, without the contact facility", () => {
    const result = parseMyibReply(found, 'IB1000000001');
    expect(result.events!.map(({ time, description, location, stage }) => [time, description, location ?? null, stage ?? null])).toEqual([
      ['2026-03-13T13:18:00-10:00', 'DELIVERED', 'HONOLULU, HI 96813', 'delivered'],
      ['2026-03-13T07:02:00-10:00', 'OUT FOR DELIVERY', 'HONOLULU, HI 96813', 'out_for_delivery'],
      ['2026-03-12T16:10:00-10:00', 'ARRIVED AT USPS FACILITY', 'HONOLULU, HI 96820', 'in_transit'],
      ['2026-03-12T09:45:00-10:00', 'ACCEPTED AT USPS FACILITY', 'HONOLULU, HI 96820', 'in_transit'],
      ['2026-03-12T09:45:00-10:00', 'TENDERED TO POSTAL SERVICE', 'HONOLULU, HI 96820', 'in_transit'],
      ['2026-03-11T10:00:00-06:00', 'ETA CHANGED', 'SALT LAKE CITY, UT 84122', null],
      ['2026-03-11T09:30:00-06:00', 'AWB TRACK COMMENT (ON BOARD)', 'SALT LAKE CITY, UT 84122', 'in_transit'],
      ['2026-03-10T23:10:00-06:00', 'ARRIVED AT AIRPORT', 'SALT LAKE CITY, UT 84122', 'in_transit'],
      ['2026-03-10T17:40:00-06:00', 'DEPARTED WAREHOUSE', 'PROVO, UT 84601', 'in_transit'],
      ['2026-03-10T10:05:12.480-06:00', 'PACKAGE RECEIVED BY IB', 'PROVO, UT 84601', 'accepted'],
      ['2026-03-09T12:22:41-06:00', 'ORDERED', 'PROVO, UT 84601', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'DELIVERED', last_update: '2026-03-13T13:18:00-10:00', expected_delivery: null, delivered_at: '2026-03-13T13:18:00-10:00' });
    expect(JSON.stringify(result)).not.toMatch(/EXAMPLE|8085550100|5550001|CONFIRMATION/);
    expect(result).toMatchObject({ delivery_note: 'FRONT DOOR/PORCH' });
    expect(viewerText(result)).not.toMatch(/FRONT DOOR/);
    // The fixture's code has a check digit no USPS number has.
    expect(result).not.toHaveProperty('delivery_tracking_number');
    expect(parseMyibReply(withEntry({ currentTrackingCode: '9400100000000000000006' }), 'IB1000000001'))
      .toMatchObject({ delivery_carrier: 'usps', delivery_tracking_number: '9400100000000000000006' });
  });

  it('gives the estimate until a status stops it, reads a final status that replaces an early delivery, and keeps UTC when the local clock says nothing', () => {
    const moving = parseMyibReply(withEntry({ events: entry.events.slice(0, 10) }), 'IB1000000001');
    expect(moving).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', expected_delivery: '2026-03-14', delivered_at: null });
    expect(moving).not.toHaveProperty('delivery_note');
    const missed = parseMyibReply(withEntry({ events: [...entry.events.slice(0, 10), row(190, 'NOTICE LEFT', '2026-03-13T23:18:00Z')] }), 'IB1000000001');
    expect(missed).toMatchObject({ current_stage: 'failed_attempt', expected_delivery: null, last_update: '2026-03-13T23:18:00Z' });
    const returned = parseMyibReply(withEntry({ events: [row(100, 'ORDERED', '2026-03-09T18:22:41Z'), row(1, 'DELIVERED', '2026-03-13T23:18:00Z'),
      row(200, 'RETURN TO SENDER', '2026-03-16T20:00:00Z'), row(210, 'NOT MAILABLE', '2026-03-17T20:00:00Z'), row(220, 'IN TRANSIT', '2026-03-18T20:00:00Z')] }), 'IB1000000001');
    expect(returned.events!.map(({ description }) => description)).toEqual(['NOT MAILABLE', 'RETURN TO SENDER', 'ORDERED']);
    expect(returned).toMatchObject({ current_stage: 'returned', delivered_at: null, expected_delivery: null });
    const back = parseMyibReply(withEntry({ events: [row(100, 'ORDERED', '2026-03-09T18:22:41Z'), row(200, 'RETURN TO SENDER', '2026-03-16T20:00:00Z'),
      row(205, 'RETURN RECEIVED AT WAREHOUSE', '2026-03-18T20:00:00Z'), row(207, 'DELIVERED BY AGENT TO MERCHANT', '2026-03-20T20:00:00Z')] }), 'IB1000000001');
    expect(back.events!.map(({ stage, return_state }) => [stage, return_state])).toEqual([
      ['returned', undefined], ['exception', 'under_way'], ['exception', undefined], ['registered', undefined]]);
    // A local clock with its own offset is taken as stated; one that does not differ by a whole offset leaves the UTC instant.
    const clocks = parseMyibReply(withEntry({ events: [row(100, 'ORDERED', '2026-03-09T18:22:41', '2026-03-09T08:22:41-10:00'),
      row(110, 'PACKAGE RECEIVED BY IB', '2026-03-10T16:05:12', '2026-03-10T10:12:12'), row(120, 'Picked up by USPS', '2026-03-11T16:05:12')] }), 'IB1000000001');
    expect(clocks.events!.map(({ time, stage }) => [time, stage])).toEqual([
      ['2026-03-11T16:05:12Z', 'in_transit'], ['2026-03-10T16:05:12Z', 'accepted'], ['2026-03-09T08:22:41-10:00', 'registered']]);
    expect(clocks.expected_delivery).toBeNull();
  });

  it('reads a missing package as not found, a package without events as no history, and another number or a refusal as inconclusive', () => {
    expect(() => parseMyibReply(missing, 'IBZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseMyibReply(missing, 'ibzz00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const events of [[], null]) {
      expect(() => parseMyibReply(withEntry({ events }), 'IB1000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    expect(() => parseMyibReply(found, 'IB1000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseMyibReply(JSON.stringify([entry, entry]), 'IB1000000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'several_parcels' }));
    expect(() => parseMyibReply(JSON.stringify([{ packageReference: 'IB1000000001', companyId: 0, success: false, message: 'Service unavailable.' }]),
      'IB1000000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseMyibReply('{"error":"Invalid events query parameter. Must be a non-empty array."}', 'IB1000000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseMyibReply('[]', 'IB1000000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read, and a page in place of the reply is an unavailable service', () => {
    for (const body of ['[', '{}', '[1]', JSON.stringify([{ packageReference: 'IB1000000001', success: 'yes' }]), withEntry({ events: 'x' }),
      withEntry({ events: [{}] }), withEntry({ events: [row(100, 'ORDERED', '09/03/2026 18:22')] }), withEntry({ events: [row(100, '', '2026-03-09T18:22:41Z')] }),
      JSON.stringify(Array.from({ length: 36 }, () => entry))]) {
      expect(() => parseMyibReply(body, 'IB1000000001'), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseMyibReply('<!DOCTYPE html><title>Attention Required</title>', 'IB1000000001')).toThrow(expect.objectContaining({ kind: 'transport' }));
  });

  it('asks for the number as typed, as the page does, and treats another HTTP answer as an unavailable service', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: ' ibzz 00000001 ' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('IBZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?reference=ibzz00000001`);
    expect(init).toMatchObject({ method: 'GET' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('IB1000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['123', 'ABCDEFGH', '1'.repeat(41), 'AB/1234']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429, headers: { 'Retry-After': '30' } }));
    await expect(adapter(environment(throttled)).track({ number: 'IB1000000001' })).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
    const refused = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"error":"Invalid events query parameter."}', { status: 400 }));
    await expect(adapter(environment(refused)).track({ number: 'IB1000000001' })).rejects.toMatchObject({ kind: 'indeterminate' });
    for (const [status, body] of [[302, ''], [400, '<html></html>'], [403, ''], [404, '']] as const) {
      const failed = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }));
      await expect(adapter(environment(failed)).track({ number: 'IB1000000001' }), String(status)).rejects.toMatchObject({ kind: 'transport' });
    }
  });
});

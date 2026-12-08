import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, svuumLookupUrl } from './adapter.js';
import { parseSvuumReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const sample = fixture('public-sample.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found) as Record<string, unknown>[];
const delivery = reply[0]!;
const withDelivery = (fields: Record<string, unknown>) => JSON.stringify([{ ...delivery, ...fields }]);
const withStatus = (fields: Record<string, unknown>) => withDelivery({ processTimeLineLogsList: [{ status: 'Delivered', statusTime: '2026-10-13 12:40:05', ...fields }] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Svuum', () => {
  it('reads the delivery of the number, its statuses newest first at their wall clocks and once each, without the order details or remarks', () => {
    const result = parseSvuumReply(found, ' test0000000001 ');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-10-13T12:40:05', 'Delivered', 'delivered'],
      ['2026-10-13T08:15:00', 'Out for delivery', 'out_for_delivery'],
      ['2026-10-12T17:02:31', 'Παραλαβή από αποθήκη', undefined],
      ['2026-10-12T09:30:00', 'Order Created', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-10-13T12:40:05', expected_delivery: null });
    expect(result.events!.every((event) => !event.time && !event.location)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/Example/);
  });

  it("reads a public sample's coded statuses by their codes, at the minute its tracker writes in twelve-hour time", () => {
    const result = parseSvuumReply(sample, '3416482');
    expect(result.events!.map(({ local_time, provider_code, stage, stage_source }) => [local_time, provider_code, stage, stage_source])).toEqual([
      ['2026-10-21T10:22:00', 'S400', 'delivered', 'carrier_map'],
      ['2026-10-21T07:58:00', 'S420', 'out_for_delivery', 'carrier_map'],
      ['2026-10-19T17:40:00', 'S210', 'accepted', 'carrier_map'],
      ['2026-10-19T15:57:00', 'S010', 'registered', 'carrier_map'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Παραδόθηκε',
      last_update: null, last_update_local: '2026-10-21T10:22:00' });
    const at = (statusTime: string) => parseSvuumReply(withStatus({ statusTime }), 'TEST0000000001').last_update_local;
    expect([at('Oct-21-2026 12:05 AM'), at('Oct-21-2026 12:05 PM'), at('Dec-31-2026 11:59 PM')]).toEqual(['2026-10-21T00:05:00', '2026-10-21T12:05:00', '2026-12-31T23:59:00']);
    // A code the map does not know falls back to the wording.
    expect(parseSvuumReply(withStatus({ statusCode: 'S999' }), 'TEST0000000001').events![0]).toMatchObject({ provider_code: 'S999', stage: 'delivered' });
  });

  it('reads an empty list as not found, a delivery without statuses as no history, and a delivery found by its details as inconclusive', () => {
    expect(() => parseSvuumReply(missing, 'SVZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseSvuumReply(found, 'TEST0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSvuumReply(withDelivery({ processTimeLineLogsList: [] }), 'TEST0000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseSvuumReply(withDelivery({ processTimeLineLogsList: null }), 'TEST0000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '{}', '[1]', withDelivery({ processTimeLineLogsList: {} }), withDelivery({ processTimeLineLogsList: ['x'] }),
      withStatus({ statusTime: '13/10/2026 12:40' }), withStatus({ statusTime: '2026-02-30 12:40:05' }), withStatus({ statusTime: null }),
      withStatus({ statusTime: 'Oct-21-2026 13:22 PM' }), withStatus({ statusTime: 'Oct-21-2026 00:22 AM' }), withStatus({ statusTime: 'Feb-30-2026 10:22 AM' }),
      withStatus({ statusTime: 'Okt-21-2026 10:22 AM' })]) {
      expect(() => parseSvuumReply(body, 'TEST0000000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the number alone with the company and process its links name, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'svzz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('SVZZ00000001')).resolves.toEqual({ known: false });
    const url = new URL(String(fetcher.mock.calls[0]![0]));
    expect(url.href).toBe(svuumLookupUrl('SVZZ00000001'));
    expect(`${url.origin}${url.pathname}`).toBe(LOOKUP);
    expect(Object.fromEntries(url.searchParams)).toEqual({ com_code: 'svm', referenceNumber: 'SVZZ00000001', processMasterIds: '5630', onlyLatest: 'true' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('TEST0000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['TEST;0001', 'ABCDEFGH', '12', `${'A'.repeat(40)}1`]) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    for (const status of [204, 400]) {
      const failing = vi.fn<typeof fetch>().mockResolvedValue(new Response(status === 204 ? null : '{"status":500}', { status }));
      await expect(adapter(environment(failing)).track({ number: 'TEST0000000001' }), String(status)).rejects.toMatchObject({ kind: 'transport' });
    }
  });
});

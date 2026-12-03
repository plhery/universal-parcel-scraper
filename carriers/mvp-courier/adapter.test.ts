import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseMvpReply } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withEvents = (events: unknown) => JSON.stringify({ ...reply, events });
const withLatest = (...changes: Record<string, unknown>[]) => withEvents([...reply.events, ...changes]);
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('MVP Courier', () => {
  it('reads the status changes newest first in UTC, once each, without the route rows the page hides, staged by the platform codes', () => {
    const result = parseMvpReply(found, ' TEST 0000000001 ');
    expect(result.events!.map(({ time, description, provider_code, stage }) => [time, description, provider_code, stage])).toEqual([
      ['2026-03-13T09:48:37.000Z', 'Παραδόθηκε με υπογραφή', 'Served With signature', 'delivered'],
      ['2026-03-13T06:31:15.000Z', 'Προς παράδοση', 'RouteStart', 'out_for_delivery'],
      ['2026-03-13T06:20:02.000Z', 'Το δρομολόγιο περιέχει μερικώς φορτωμένες αποστολές', 'HasPartialLoadedJobs', undefined],
      ['2026-03-13T06:12:44.000Z', 'Φορτώθηκε', 'Loaded', 'in_transit'],
      ['2026-03-13T05:30:00.000Z', 'Έναρξη προετοιμασίας', 'PickingStarted', 'accepted'],
      ['2026-03-12T07:41:09.000Z', 'Δημιουργία αποστολής', 'Created', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Παραδόθηκε με υπογραφή', last_update: '2026-03-13T09:48:37.000Z', expected_delivery: null });
    expect(result.events!.every((event) => !event.local_time && !event.location)).toBe(true);
  });

  it('passes over the route notices, and reads a failed round, a cancellation and an unnamed code by its wording', () => {
    const at = (minutes: number) => `2026-03-13T16:${String(minutes).padStart(2, '0')}:00.000Z`;
    const later = (NewValue: string, SourceTable = 'nodes', minutes = 0) => ({ Created: at(minutes), OldValue: 'Loaded', NewValue, SourceTable });
    const served = reply.events.filter((change: { NewValue: string }) => change.NewValue !== 'Served With signature');
    expect(parseMvpReply(withEvents(served), 'TEST0000000001')).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Προς παράδοση' });
    expect(parseMvpReply(withEvents([...served, later('HasNotLoadedJobs', 'routes')]), 'TEST0000000001')).toMatchObject({
      current_stage: 'out_for_delivery', last_status_text: 'Το δρομολόγιο περιέχει μη φορτωμένες αποστολές' });
    expect(parseMvpReply(withEvents([...served, later('Not Served')]), 'TEST0000000001')).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    expect(parseMvpReply(withLatest(later('Cancelled')), 'TEST0000000001')).toMatchObject({ current_stage: 'exception', last_status_text: 'Ακυρώθηκε' });
    expect(parseMvpReply(withLatest(later('Served With Issue')), 'TEST0000000001')).toMatchObject({ current_stage: 'delivered', last_status_text: 'Παράδοση με παρατήρηση' });
    const unnamed = parseMvpReply(withEvents([...served, later('Delivered')]), 'TEST0000000001');
    expect(unnamed.events![0]).toMatchObject({ description: 'Delivered', provider_code: 'Delivered', stage: 'delivered' });
    expect(unnamed.events![0]!.stage_source).not.toBe('carrier_map');
    // The same instant: the later row is the newer, as the page's latest change.
    const tied = parseMvpReply(withEvents([...served, later('Loaded', 'nodes', 1), later('RouteStart', 'routes', 1)]), 'TEST0000000001');
    expect(tied.events!.slice(0, 2).map((event) => event.provider_code)).toEqual(['RouteStart', 'Loaded']);
  });

  it('reads a time with an offset as stated and one without as the UTC the page shows', () => {
    const offset = parseMvpReply(withEvents([{ Created: '2026-03-13T11:48:37+02:00', OldValue: null, NewValue: 'Created', SourceTable: 'nodes' }]), 'TEST0000000001');
    expect(offset).toMatchObject({ last_update: '2026-03-13T09:48:37.000Z', current_stage: 'registered' });
    const bare = parseMvpReply(withEvents([{ Created: '2026-03-13 09:48:37.123', OldValue: null, NewValue: 'Created', SourceTable: 'nodes' }]), 'TEST0000000001');
    expect(bare.last_update).toBe('2026-03-13T09:48:37.000Z');
  });

  it('reads an empty list as not found, changes without a status as no history, and a refusal or another number as inconclusive', () => {
    expect(() => parseMvpReply(missing, 'MVPZZ0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseMvpReply(missing, 'MVPZZ0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const silent = withEvents([{ Created: '2026-03-13T09:48:37.000Z', OldValue: null, NewValue: null, SourceTable: 'nodes' },
      { Created: '2026-03-13T15:02:00.000Z', OldValue: 'RouteStart', NewValue: 'RouteEnd', SourceTable: 'routes' }]);
    expect(() => parseMvpReply(silent, 'TEST0000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseMvpReply(JSON.stringify({ error: 'Provide exactly one non-empty barcode (up to 512 characters)' }), 'TEST0000000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseMvpReply('<html><title>Just a moment...</title></html>', 'TEST0000000001')).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('refuses replies it cannot read', () => {
    const change = reply.events[0];
    for (const body of ['<html></html>', '[]', JSON.stringify({ barcode: 1, events: [] }), JSON.stringify({ barcode: 'TEST0000000001', events: {} }),
      withEvents(['x']), withEvents([{ ...change, Created: '13/03/2026 09:48' }]), withEvents([{ ...change, Created: '2026-02-30T09:48:37.000Z' }]),
      withEvents([{ ...change, Created: null }])]) {
      expect(() => parseMvpReply(body, 'TEST0000000001'), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('declares every code the page names, with a stage or as a gap', () => {
    expect(statusMap.stage('RouteStart', 'προς παράδοση')).toBe('out_for_delivery');
    expect(statusMap.stage('HasNotLoadedJobs', '')).toBeUndefined();
    expect(statusMap.gaps.map((gap) => gap.code)).toEqual(['Initial Status', 'WebAssigned', 'HasPartialLoadedJobs', 'HasNotLoadedJobs',
      'RouteEnd', 'Not specified', 'unused']);
  });

  it('asks for the number alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: ' MVPZZ 0000000001 ' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('MVPZZ0000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?barcode=MVPZZ0000000001`);
    expect(init?.method ?? 'GET').toBe('GET');
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('TEST0000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['MVP;00001', 'ABCDEFGH', 'MV1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const checked = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html><title>Just a moment...</title></html>', { status: 403 }));
    await expect(adapter(environment(checked)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'challenge' });
    for (const status of [400, 403, 404]) {
      const refused = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"error":"refused"}', { status }));
      await expect(adapter(environment(refused)).track({ number: 'TEST0000000001' }), String(status)).rejects.toMatchObject({ kind: 'transport' });
    }
  });
});

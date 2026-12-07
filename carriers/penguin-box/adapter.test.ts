import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parsePenguinBoxReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const empty = fixture('not-found-empty.json');
const reply = JSON.parse(found);
const withFields = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Penguin Box', () => {
  it('reads the states newest first, worded as the page words them with the time an extension adds', () => {
    const result = parsePenguinBoxReply(found, ' y-000000 ');
    expect(result.events!.map(({ time, description, stage }) => [time, description, stage])).toEqual([
      ['2026-03-12T09:05:00.000Z', 'Rezervace byla prodloužena o 1 den a 2 hodiny', undefined],
      ['2026-03-11T13:21:37.000Z', 'Zásilka je připravena k vyzvednutí', undefined],
      ['2026-03-11T06:40:05.000Z', 'Zásilka je na cestě do cílového Penguin Boxu', undefined],
      ['2026-03-10T15:02:47.000Z', 'Zásilka byla vložena do Penguin Boxu', undefined],
      ['2026-03-10T08:14:22.000Z', 'Zásilka byla zaplacena a čeká na předání', undefined],
    ]);
    // States without a code, whose titles the shared rules do not read, give the parcel no stage.
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'Rezervace byla prodloužena o 1 den a 2 hodiny',
      last_update: '2026-03-12T09:05:00.000Z', expected_delivery: null });
    expect(result).not.toHaveProperty('current_stage');
    expect(result.events!.every((event) => !event.location && !event.provider_code)).toBe(true);
  });

  it('stages the states of the shipments its app shows by their codes, newest first on their stated offsets', () => {
    const collected = parsePenguinBoxReply(fixture('picked-up.json'), '83168');
    expect(collected.events!.map(({ time, description, provider_code: code, stage }) => [time, description, code, stage])).toEqual([
      ['2021-07-16T16:35:08.000Z', 'Vyzvednuto', 'PickUp', 'delivered'],
      ['2021-07-16T15:28:40.000Z', 'Připraveno k vyzvednutí', 'Prepared', 'ready_for_pickup'],
      ['2021-07-16T05:18:14.000Z', 'Čeká na doručení', 'WaitForDelivery', 'registered'],
    ]);
    expect(collected).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    const cancelled = parsePenguinBoxReply(fixture('cancelled.json'), '72184');
    expect(cancelled.events!.map(({ description, stage }) => [description, stage])).toEqual([
      ['Zrušeno', 'exception'], ['Kurýr na cestě', 'in_transit'], ['Čeká na doručení', 'registered'],
    ]);
    expect(cancelled).toMatchObject({ current_stage: 'exception', last_update: '2021-07-13T07:25:48.000Z' });
  });

  it('words an extension in Czech plurals, keeps a wall clock without an offset, and lists a state once', () => {
    const history = (renewal: unknown) => withFields({ history: [{ title: 'Rezervace byla prodloužena', created_at: '2026-03-12 10:05:00', renewal }] });
    const worded = (renewal: unknown) => parsePenguinBoxReply(history(renewal), 'Y-000000').last_status_text;
    expect(worded({ minutes: 60 })).toBe('Rezervace byla prodloužena o 1 hodina');
    expect(worded({ minutes: 5 * 1440 + 300 })).toBe('Rezervace byla prodloužena o 5 dnů a 5 hodin');
    expect(worded({ minutes: 2 * 1440 })).toBe('Rezervace byla prodloužena o 2 dny');
    expect(worded({ minutes: 30 })).toBe('Rezervace byla prodloužena');
    expect(worded(null)).toBe('Rezervace byla prodloužena');
    const wall = parsePenguinBoxReply(history(null), 'Y000000');
    expect(wall).toMatchObject({ last_update: null, last_update_local: '2026-03-12T10:05:00' });
    expect(wall.events![0]).toMatchObject({ local_time: '2026-03-12T10:05:00' });
    expect(wall.events![0]).not.toHaveProperty('time');
    const twice = parsePenguinBoxReply(withFields({ history: [reply.history[0], reply.history[0], { title: '', created_at: '2026-03-12T10:05:00Z' }] }), 'Y-000000');
    expect(twice.events).toHaveLength(1);
  });

  it('reads the tracker NotFound and an ID without states as not found, and another shipment or a refusal as inconclusive', () => {
    expect(() => parsePenguinBoxReply(missing, 'ZZ00000001', 404)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parsePenguinBoxReply(empty, '999999999')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // A reservation it can still extend is known, though it has no states yet.
    expect(() => parsePenguinBoxReply(withFields({ history: [] }), 'Y-000000')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parsePenguinBoxReply(empty, '000000')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePenguinBoxReply(found, 'Y-000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePenguinBoxReply(withFields({ reservation_id: null }), 'Y-000000')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePenguinBoxReply(JSON.stringify({ type: 'ValidationError', message: 'Invalid' }), 'Y-000000'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePenguinBoxReply('<html>Not found</html>', 'Y-000000', 404)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parsePenguinBoxReply(JSON.stringify({ message: 'Not Found' }), 'Y-000000', 404)).toThrow(expect.objectContaining({ kind: 'transport' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', withFields({ history: {} }), withFields({ history: ['x'] }), withFields({ renewal_data: 'yes' }),
      withFields({ history: [{ title: 'Zásilka', created_at: '12.03.2026 10:05' }] }), withFields({ history: [{ title: 'Zásilka', created_at: '2026-02-30T10:05:00Z' }] }),
      withFields({ history: [{ title: 'Zásilka', created_at: '2026-03-12T10:05:00Z', renewal: { minutes: '60' } }] })]) {
      expect(() => parsePenguinBoxReply(body, 'Y-000000'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the shipment ID alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'zz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?shipment=ZZ00000001`);
    expect(init?.method ?? 'GET').toBe('GET');
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('Y-000000')).resolves.toMatchObject({ known: true });
    for (const number of ['Y/000000', 'ABCDEFGH', 'Y1', 'Y-0000000000000000000000000000000']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'Y-000000' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const refused = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"type":"ValidationError"}', { status: 422 }));
    await expect(adapter(environment(refused)).track({ number: 'Y-000000' })).rejects.toMatchObject({ kind: 'transport' });
  });
});

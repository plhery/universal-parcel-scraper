import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseNkReply } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const NUMBER = 'NKTEST0000000001';
const withStatuses = (statusHistoryList: unknown) => JSON.stringify({ ...reply, statusHistoryList });
const status = (code: string, creationDate: unknown, description = 'Synthetic wording', parcelNumber: unknown = NUMBER) =>
  ({ parcelNumber, code, description, creationDate });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('NK Logistic', () => {
  it('reads the statuses the page shows, newest first at their wall clocks, once each, staged by their codes', () => {
    const result = parseNkReply(found, ' nktest 0000000001 ');
    expect(result.events!.map(({ local_time, description, provider_code, stage }) => [local_time, description, provider_code, stage])).toEqual([
      ['2026-03-06T11:27:40', 'Przesyłka doręczona', 'PARCEL_DELIVERED', 'delivered'],
      ['2026-03-05T16:10:09', 'Przesyłka wydana kurierowi do doręczenia', 'PARCEL_ISSUED_FOR_DELIVERY', 'out_for_delivery'],
      ['2026-03-05T07:31:52', 'Przesyłka przyjęta w oddziale docelowym', 'PARCEL_RECEIVED_BRANCH_OR', 'in_transit'],
      ['2026-03-03T18:45:00', 'Przesyłka w drodze', 'PARCEL_IN_TRANSIT', 'in_transit'],
      ['2026-03-03T14:02:11', 'Przesyłka przyjęta w oddziale', 'PARCEL_RECEIVED_BRANCH_BB', 'in_transit'],
      ['2026-03-02T09:14:27', 'Przesyłka została utworzona', 'PARCEL_CREATED', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Przesyłka doręczona', last_update: null, last_update_local: '2026-03-06T11:27:40', expected_delivery: null });
    expect(result.events!.every((event) => !event.time && event.stage_source === 'carrier_map')).toBe(true);
  });

  it('reads a reply listed newest first, a Polish date and a date with its offset, and keeps the reply order at one time', () => {
    const result = parseNkReply(withStatuses([
      status('PARCEL_IN_LOCKER', '05.03.2026 16:10', 'W paczkomacie'),
      status('PARCEL_ISSUED_FOR_DELIVERY', '05.03.2026 16:10'),
      status('PARCEL_CREATED', '2026-03-02T09:14:27+01:00'),
    ]), NUMBER);
    expect(result.events!.map(({ time, local_time, stage }) => [time ?? local_time, stage])).toEqual([
      ['2026-03-05T16:10:00', 'ready_for_pickup'], ['2026-03-05T16:10:00', 'out_for_delivery'], ['2026-03-02T08:14:27.000Z', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', last_status_text: 'W paczkomacie' });
    const back = [status('PARCEL_CREATED', '2026-03-02T09:14:27'), status('PARCEL_SEND_TO_SENDER', '2026-03-09T10:00:00', '')];
    const returning = parseNkReply(withStatuses(back), NUMBER);
    expect(returning).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: null });
    expect(returning.events![0]).toMatchObject({ stage: 'exception', return_state: 'under_way' });
    expect(returning.events![0]).not.toHaveProperty('description');
    const returned = parseNkReply(withStatuses([...back, status('PARCEL_RETURN_RECEIVED', '2026-03-12T10:00:00')]), NUMBER);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(returned.events![0]).not.toHaveProperty('return_state');
    expect(statusMap.stage('PARCEL_CANCELED', 'Synthetic wording')).toBe('exception');
    expect(statusMap.stage(null, 'Przesyłka doręczona')).toBeUndefined();
  });

  it('reads ERROR_103 as not found, statuses the page hides or none as no history, and a refusal or another number as inconclusive', () => {
    expect(() => parseNkReply(missing, 'NKZZ0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const list of [[], null, [status('PARCEL_UPDATED', '2026-03-02T09:20:03')]]) {
      expect(() => parseNkReply(withStatuses(list), NUMBER), JSON.stringify(list)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    const refused = JSON.stringify({ success: false, error: { code: 'ERROR_500', description: 'Internal error' }, statusHistoryList: null });
    expect(() => parseNkReply(refused, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseNkReply(found, 'NKTEST0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['{"success":', '[]', JSON.stringify({ statusHistoryList: [] }), withStatuses({}), withStatuses(['x']),
      withStatuses([status('PARCEL_CREATED', '02/03/2026 09:14')]), withStatuses([status('PARCEL_CREATED', '2026-02-30T09:14:27')]),
      withStatuses([status('PARCEL_CREATED', null)])]) {
      expect(() => parseNkReply(body, NUMBER), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'nkzz 0000 0000 01' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('NKZZ0000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', headers: expect.objectContaining({ 'Content-Type': 'application/json' }) });
    expect(JSON.parse(String(init!.body))).toEqual({ parcelNumber: 'NKZZ0000000001' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    for (const number of ['NK2026;0001', 'ABCDEFGH', 'NK1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
    const blocked = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html><title>403 Forbidden</title></html>', { status: 200 }));
    await expect(adapter(environment(blocked)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});

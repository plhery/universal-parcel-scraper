import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseEpakaReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const NUMBER = '1000123456789U';
const caught = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe('epaka.pl', () => {
  it('reads the scans newest first, once each, and names the courier that follows the waybill', () => {
    const result = parseEpakaReply(found, ' 1000123456789u ');
    expect(result.events!.map(({ time, description, provider_code }) => [time, description, provider_code])).toEqual([
      ['2026-03-03T13:25:00.000Z', 'Przesyłka doręczona', '190101'],
      ['2026-03-03T07:02:00.000Z', 'Wydanie przesyłki do doręczenia', '170304'],
      ['2026-03-02T21:40:00.000Z', 'Przyjęcie przesyłki w oddziale', '040101'],
      ['2026-03-02T09:14:00.000Z', 'Przesyłka odebrana przez kuriera', '030103'],
    ]);
    expect(result).toMatchObject({ last_status_text: 'Przesyłka doręczona', last_update: '2026-03-03T13:25:00.000Z', expected_delivery: null,
      delivery_carrier: 'dpd-pl' });
    expect(result).not.toHaveProperty('delivery_tracking_number');
    expect(JSON.stringify(result)).not.toMatch(/logo|svg/);
  });

  it('stages the wording the shared rules know, and keeps a time without an offset as a wall clock', () => {
    const result = parseEpakaReply(withReply({
      traces: [{ date: '2026-03-03 14:25:00', code: 'D', status: 'Delivered' }, { date: '2026-03-03 08:02', code: 'OT', status: 'Out for delivery' }],
      courier: { id: 3, name: 'UPS' },
    }), '1Z999AA10123456784');
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_update: null, last_update_local: '2026-03-03T14:25:00', delivery_carrier: 'ups' });
    expect(result.events!.map((event) => [event.local_time, event.stage])).toEqual([['2026-03-03T14:25:00', 'delivered'],
      ['2026-03-03T08:02:00', 'out_for_delivery']]);
    expect(result.events!.every((event) => !event.time)).toBe(true);
  });

  it("maps epaka's courier ids, reads a new one by its name, and names no courier for epaka's own services", () => {
    const courier = (value: unknown) => parseEpakaReply(withReply({ courier: value }), NUMBER).delivery_carrier;
    expect(courier({ id: 2, name: 'Geis' })).toBe('geis-pl');
    expect(courier({ id: 50, name: 'GLS Krajowy' })).toBe('gls-pl');
    expect(courier({ id: '18', name: 'Pocztex 24' })).toBe('poczta-polska');
    expect(courier({ id: 999, name: 'InPost' })).toBe('inpost');
    expect(courier({ id: 999, name: 'DHL' })).toBeUndefined();
    expect(courier({ id: 25, name: 'epaka.pl economy' })).toBeUndefined();
    expect(courier({ id: 63, name: 'DPD' })).toBeUndefined();
    expect(courier(null)).toBeUndefined();
  });

  it('reads the 404 message as not found, scans without wording as no history, and an order number it misses as inconclusive', () => {
    expect(() => parseEpakaReply(missing, 'EPZZ0000000001', 404)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseEpakaReply(missing, '12345678', 404)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(caught(() => parseEpakaReply(withReply({ traces: [] }), NUMBER))).toMatchObject({ name: 'NoHistoryError', deliveryCarrier: 'dpd-pl' });
    expect(caught(() => parseEpakaReply(JSON.stringify({ traces: [{ date: '2026-03-03T13:25:00Z', code: 'X', status: ' ' }] }), NUMBER)))
      .toMatchObject({ name: 'NoHistoryError' });
    const refused = JSON.stringify({ errors: [{ field: 'labelNumber', message: 'Nie podano numeru listu przowozowego.' }], status: 400 });
    expect(() => parseEpakaReply(refused, NUMBER, 400)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    expect(() => parseEpakaReply(JSON.stringify({ errors: [], status: 400 }), NUMBER, 400)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseEpakaReply('<pre>Cannot GET /v1/tracking</pre>', NUMBER, 404)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseEpakaReply('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('refuses replies it cannot read', () => {
    const trace = reply.traces[0];
    for (const body of ['<html></html>', '[]', withReply({ traces: {} }), withReply({ traces: ['x'] }), withReply({ courier: 'DPD' }),
      withReply({ traces: [{ ...trace, date: '02.03.2026 09:14' }] }), withReply({ traces: [{ ...trace, date: '2026-02-30T09:14:00Z' }] })]) {
      expect(() => parseEpakaReply(body, NUMBER), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the API for the waybill alone with a JSON content type, and treats another HTTP answer as an unavailable API', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'epzz 0000 0000 01' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('EPZZ0000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?labelNumber=EPZZ0000000001`);
    expect(init?.method ?? 'GET').toBe('GET');
    expect(new Headers(init!.headers).get('content-type')).toBe('application/json');
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    for (const number of ['1000;123456', 'ABCDEFGH', '12345']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    const checked = vi.fn<typeof fetch>().mockImplementation(async () => new Response('<title>Just a moment...</title>', { status: 403 }));
    await expect(adapter(environment(checked)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    const refused = vi.fn<typeof fetch>().mockImplementation(async () => new Response('{"status":415}', { status: 415 }));
    await expect(adapter(environment(refused)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});

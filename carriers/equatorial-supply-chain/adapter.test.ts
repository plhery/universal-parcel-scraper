import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, KEY, LOOKUP } from './adapter.js';
import { parseEquatorialReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found-synthetic.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found) as Record<string, unknown>[];
const withParcel = (changes: Record<string, unknown>) => JSON.stringify([{ ...reply[0], ...changes }]);
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const NOW = Date.parse('2026-04-01T00:00:00Z');

describe('Equatorial Supply Chain', () => {
  it('reads the scans newest first on their wall clocks, once each, staged by the shared wording rules, with the onward number', () => {
    const result = parseEquatorialReply(found, ' cd2026030200001 ', NOW);
    expect(result.events!.map(({ time, local_time, description, location, provider_code, stage }) =>
      [time, local_time, description, location, provider_code, stage])).toEqual([
      [undefined, '2026-03-14T15:20:00', 'Delivered', 'Ciudad de México', 'Delivered', 'delivered'],
      [undefined, '2026-03-14T08:05:00', 'Out for delivery', 'Ciudad de México', 'OutForDelivery', 'out_for_delivery'],
      [undefined, '2026-03-12T09:30:00', 'Customs clearance completed', 'Ciudad de México', 'InTransit', expect.any(String)],
      [undefined, '2026-03-07T02:15:00', 'Departed from origin', '香港', 'Departure', expect.any(String)],
      [undefined, '2026-03-05T18:40:00', 'Parcel picked up', '深圳', 'PickedUp', expect.any(String)],
      [undefined, '2026-03-04T11:12:00', 'Shipment information received', '深圳', 'InfoReceived', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-03-14T15:20:00', expected_delivery: null, destination_country: 'MX', delivery_tracking_number: '1234567890' });
    expect(result).not.toHaveProperty('delivered_at');
  });

  it('keeps a stated offset as the scan instant', () => {
    const result = parseEquatorialReply(withParcel({ oriNumber: null, destCountry: 'Mexico', events: [
      { time: '2026-03-14T15:20:00-06:00', content: 'Delivered', location: 'CDMX' },
      { time: '2026-03-07T02:15:00+08:00', content: 'Departed from origin', location: '香港' },
    ] }), 'CD2026030200001', NOW);
    expect(result.events!.map(({ time }) => time)).toEqual(['2026-03-14T15:20:00-06:00', '2026-03-07T02:15:00+08:00']);
    expect(result).toMatchObject({ status: 'delivered', delivered_at: '2026-03-14T15:20:00-06:00' });
    expect(result).not.toHaveProperty('delivery_tracking_number');
    expect(result).not.toHaveProperty('destination_country');
  });

  it('reads code 404 as not found, a parcel without scans as no history and another answer as inconclusive', () => {
    expect(() => parseEquatorialReply(missing, 'TEST0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const events of [[], null, [{ time: '2026-03-14 15:20:00', content: '' }]]) {
      expect(() => parseEquatorialReply(withParcel({ events }), 'CD2026030200001', NOW)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    for (const body of [withParcel({ code: 500, message: 'Error' }), withParcel({ number: 'CD2026030200002' }),
      JSON.stringify([{ number: null, code: 405, message: 'key error', events: null }]),
      JSON.stringify({ success: false, message: '操作失败', code: 500, result: null })]) {
      expect(() => parseEquatorialReply(body, 'CD2026030200001', NOW), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(() => parseEquatorialReply(withParcel({ code: 429 }), 'CD2026030200001', NOW)).toThrow(expect.objectContaining({ kind: 'rate_limited' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '{}', '[1]', withParcel({ events: {} }), withParcel({ events: ['x'] }),
      withParcel({ events: [{ time: '2026-02-30 15:20:00', content: 'Delivered' }] }),
      withParcel({ events: [{ time: '14/03/2026 15:20', content: 'Delivered' }] }),
      withParcel({ events: [{ time: '2026-05-14 15:20:00', content: 'Delivered' }] })]) {
      expect(() => parseEquatorialReply(body, 'CD2026030200001', NOW), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the number with the query page key, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'test 0000 000 001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('TEST0000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?key=${KEY}&number=TEST0000000001`);
    expect(init).toMatchObject({ method: 'GET' });
    for (const number of ['CD2026&number=1', 'ABCDEFGH', 'CD1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'CD2026030200001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/' } }));
    await expect(adapter(environment(moved)).track({ number: 'CD2026030200001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});

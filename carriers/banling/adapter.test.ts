import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseBanlingReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withParcel = (changes: Record<string, unknown>) => JSON.stringify({ ...reply, datas: { ...reply.datas, ...changes } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Banling International Logistics', () => {
  it('reads the scans newest first with their stated offsets, once each, staged by their status or the shared wording rules, with the onward number', () => {
    const result = parseBanlingReply(found, ' bl2026030200001 ');
    expect(result.events!.map(({ time, description, location, provider_code, stage }) => [time, description, location, provider_code, stage])).toEqual([
      ['2026-03-14T15:20:00+01:00', 'Delivered', 'Budapest', 'Delivered', 'delivered'],
      ['2026-03-14T08:05:00+01:00', 'Out for delivery', 'Budapest', 'OutForDelivery', 'out_for_delivery'],
      ['2026-03-12T09:30:00+01:00', 'Arrived at the destination hub', 'Budapest', 'InTransit', 'in_transit'],
      ['2026-03-07T02:15:00+08:00', 'Departed from origin', 'Shenzhen', 'Departure', 'in_transit'],
      ['2026-03-05T18:40:00+08:00', 'Parcel picked up', 'Shenzhen', 'PickedUp', 'accepted'],
      ['2026-03-04T11:12:00+08:00', 'Shipment information received', 'Shenzhen', 'InfoReceived', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2026-03-14T15:20:00+01:00', delivered_at: '2026-03-14T15:20:00+01:00',
      expected_delivery: null, destination_country: 'HU', delivery_tracking_number: 'RO1234567890' });
    const moving = parseBanlingReply(withParcel({ status: 'InTransit', oriNumber: '', destCountry: 'Hungary', events: reply.datas.events.slice(0, 5) }), 'BL2026030200001');
    expect(moving).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Arrived at the destination hub' });
    expect(moving).not.toHaveProperty('delivery_tracking_number');
    expect(moving).not.toHaveProperty('destination_country');
  });

  it('reads an empty parcel as not found, a parcel without scans as no history and another answer as inconclusive', () => {
    expect(() => parseBanlingReply(missing, 'BLZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseBanlingReply(JSON.stringify({ code: 1, datas: null }), 'BLZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseBanlingReply(withParcel({ events: [] }), 'BL2026030200001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of [JSON.stringify({ code: 0, message: '服务器异常' }), withParcel({ number: 'BL2026030200002' })]) {
      expect(() => parseBanlingReply(body, 'BL2026030200001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ code: 1, datas: [] }), withParcel({ number: 5 }), withParcel({ events: {} }),
      withParcel({ events: ['x'] }), withParcel({ events: [{ time: '2026-03-14 15:20:00', content: 'Delivered' }] }),
      withParcel({ events: [{ time: '2026-02-30T15:20:00+01:00', content: 'Delivered' }] })]) {
      expect(() => parseBanlingReply(body, 'BL2026030200001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the number as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'blzz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('BLZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?number=BLZZ00000001`);
    expect(init).toMatchObject({ method: 'GET' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('BL2026030200001')).resolves.toMatchObject({ known: true });
    for (const number of ['BL2026&number=1', 'ABCDEFGH', 'BL1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'BL2026030200001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/' } }));
    await expect(adapter(environment(moved)).track({ number: 'BL2026030200001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});

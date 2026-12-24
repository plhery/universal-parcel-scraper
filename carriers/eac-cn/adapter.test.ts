import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseEacReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const row = reply.data[0];
const withRow = (changes: Record<string, unknown>) => JSON.stringify({ ...reply, data: [{ ...row, ...changes }] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('EAC', () => {
  it('reads the scans newest first at their wall clocks and places, once each, staged by the shared wording rules', () => {
    const result = parseEacReply(found, ' ea2026030200001 ');
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location, stage])).toEqual([
      ['2026-03-14T16:32:05', 'Delivered', 'Los Angeles', 'delivered'],
      ['2026-03-14T09:05:41', 'Out for delivery', 'Los Angeles', 'out_for_delivery'],
      ['2026-03-10T22:15:00', '清关完成', 'Los Angeles', 'in_transit'],
      ['2026-03-06T01:20:00', '航班已起飞', '深圳', 'in_transit'],
      ['2026-03-04T11:12:00', 'Shipment information received', undefined, 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-03-14T16:32:05', expected_delivery: null, destination_country: 'US' });
    expect(result).not.toHaveProperty('delivered_at');
    // Without a signing time, the scans set the stage; an offset makes the times instants.
    const moving = parseEacReply(withRow({ sign_time: '', tracks: [{ time: '2026-03-10T22:15:00+08:00', location: 'Shenzhen', content: '航班已起飞' },
      { time: '2026-03-04 11:12:00', location: '', content: 'Shipment information received' }] }), 'EA2026030200001');
    expect(moving).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: '2026-03-10T14:15:00.000Z', last_status_text: '航班已起飞' });
    const signed = parseEacReply(withRow({ sign_time: '2026-03-14T16:32:05-07:00' }), 'EA2026030200001');
    expect(signed).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-03-14T23:32:05.000Z' });
    // A country the reader does not know keeps its name.
    expect(parseEacReply(withRow({ to_country: '某国' }), 'EA2026030200001')).toMatchObject({ destination_country_name: '某国' });
  });

  it('reads an empty list as not found, a row without scans as no history and another answer as inconclusive', () => {
    expect(() => parseEacReply(missing, 'EAZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseEacReply(withRow({ tracks: [] }), 'EA2026030200001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of [JSON.stringify({ code: 0, msg: '请求过于频繁', data: [] }), JSON.stringify({ code: 401, msg: '请先登录' }),
      withRow({ tracking_number: 'EA2026030200002' })]) {
      expect(() => parseEacReply(body, 'EA2026030200001'), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ code: 1, data: {} }), withRow({ tracks: {} }), withRow({ tracks: ['x'] }),
      withRow({ tracks: [{ time: '14/03/2026 10:32', content: 'In transit' }] }), withRow({ tracks: [{ time: '2026-02-30 10:32:00', content: 'In transit' }] }),
      withRow({ sign_time: 'yesterday' })]) {
      expect(() => parseEacReply(body, 'EA2026030200001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'eazz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('EAZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', body: 'number=EAZZ00000001&at=query&search_type=search_track' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('EA2026030200001')).resolves.toMatchObject({ known: true });
    for (const number of ['EA2026&number=1', 'ABCDEFGH', 'EA1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'EA2026030200001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/' } }));
    await expect(adapter(environment(moved)).track({ number: 'EA2026030200001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});

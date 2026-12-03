import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseBqcReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withRow = (changes: Record<string, unknown>) => JSON.stringify({ ...reply, data: [{ ...reply.data[0], ...changes }] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('BQC Logistics', () => {
  it('reads the scans newest first as wall clocks, once each, staged by the shared wording rules, with the network\'s number', () => {
    const result = parseBqcReply(found, ' bq260302000001 ');
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location, stage])).toEqual([
      ['2026-03-09T14:32:00', 'Delivered', 'NEW YORK, NY - USA', 'delivered'],
      ['2026-03-09T08:10:00', 'Out for delivery', 'NEW YORK, NY - USA', 'out_for_delivery'],
      ['2026-03-07T21:45:00', 'Arrived at the sort facility', 'CINCINNATI HUB, OH - USA', 'in_transit'],
      ['2026-03-05T02:15:00', 'Departed from the facility', 'HONG KONG - HONG KONG SAR, CHINA', 'in_transit'],
      ['2026-03-04T16:20:00', '货物已入库', '深圳', undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-03-09T14:32:00', expected_delivery: null, destination_country: 'US', delivery_tracking_number: '1234567890' });
    expect(result).not.toHaveProperty('delivered_at');
    // The express network's number finds the same row and is not its own onward number.
    const byNetwork = parseBqcReply(found, '1234567890');
    expect(byNetwork).not.toHaveProperty('delivery_tracking_number');
    const offset = parseBqcReply(withRow({ listWBTColumns: [{ wbtwbtoccurdate: '2026-03-09T14:32:00-05:00', wbtwbtdescription: 'Delivered' }] }), 'BQ260302000001');
    expect(offset).toMatchObject({ last_update: '2026-03-09T14:32:00-05:00', delivered_at: '2026-03-09T14:32:00-05:00' });
    expect(JSON.stringify(result)).not.toContain('ORDER-000001');
  });

  it('reads an empty list as not found, a row without scans as no history and another answer as inconclusive', () => {
    expect(() => parseBqcReply(missing, 'BQZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseBqcReply(withRow({ listWBTColumns: null }), 'BQ260302000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    // Another code, or rows that do not name the number, are not this number's answer.
    for (const body of [JSON.stringify({ code: 1, msg: '系统异常', data: [] }), found]) {
      expect(() => parseBqcReply(body, 'BQ260302000002'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ code: 0, data: {} }), withRow({ listWBTColumns: {} }), withRow({ listWBTColumns: ['x'] }),
      withRow({ listWBTColumns: [{ wbtwbtoccurdate: '09/03/2026 14:32', wbtwbtdescription: 'Delivered' }] }),
      withRow({ listWBTColumns: [{ wbtwbtoccurdate: '2026-02-30 14:32', wbtwbtdescription: 'Delivered' }] })]) {
      expect(() => parseBqcReply(body, 'BQ260302000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'bqzz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('BQZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', body: 'queryCode=BQZZ00000001' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('BQ260302000001')).resolves.toMatchObject({ known: true });
    for (const number of ['BQ2603&queryCode=1', 'ABCDEFGH', 'BQ1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'BQ260302000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/newwl/bg/login' } }));
    await expect(adapter(environment(moved)).track({ number: 'BQ260302000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});

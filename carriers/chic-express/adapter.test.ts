import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseChicExpressReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withDetails = (details: unknown) => JSON.stringify({ ...reply, data: { ...reply.data, details } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Chic Express', () => {
  it('reads the scans newest first at their wall clocks and places, once each, staged by the shared wording rules', () => {
    const result = parseChicExpressReply(found, ' ch2026030200001 ');
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location, stage])).toEqual([
      ['2026-03-14T16:32:05', 'Delivered', 'Riyadh', 'delivered'],
      ['2026-03-14T09:05:41', 'Out for delivery', 'Riyadh', 'out_for_delivery'],
      ['2026-03-10T22:15:00', 'Customs clearance completed', 'Riyadh', 'in_transit'],
      ['2026-03-06T01:20:00', 'Departed from origin airport', 'Hangzhou', 'in_transit'],
      ['2026-03-04T11:12:00', 'Shipment information received', undefined, 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update: null, last_update_local: '2026-03-14T16:32:05', expected_delivery: null, destination_country: 'SA' });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    const instant = parseChicExpressReply(withDetails([{ trackingTime: '2026-03-14T16:32:05+03:00', trackingDescEn: 'In transit' }]), 'CH2026030200001');
    expect(instant).toMatchObject({ last_update: '2026-03-14T13:32:05.000Z', last_status_text: 'In transit' });
    // A country the reader does not know keeps its name.
    const elsewhere = parseChicExpressReply(JSON.stringify({ ...reply, data: { ...reply.data, countryName: 'Atlantis' } }), 'CH2026030200001');
    expect(elsewhere).toMatchObject({ destination_country_name: 'Atlantis' });
    expect(elsewhere).not.toHaveProperty('destination_country');
    // The page reads a reply as found on code 1 alone, too.
    expect(parseChicExpressReply(JSON.stringify({ code: 1, data: reply.data }), 'CH2026030200001')).toMatchObject({ status: 'delivered' });
  });

  it('reads its no-such-waybill answer as not found, an empty list as no history and another answer as inconclusive', () => {
    expect(() => parseChicExpressReply(missing, 'CHZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseChicExpressReply(withDetails([]), 'CH2026030200001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseChicExpressReply(JSON.stringify({ ...reply, data: { countryName: '' } }), 'CH2026030200001'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of [JSON.stringify({ code: 500, message: '服务错误!', success: false }), JSON.stringify({ code: 11001, message: '系统繁忙', success: false }),
      JSON.stringify({ success: true, code: 1, data: null })]) {
      expect(() => parseChicExpressReply(body, 'CH2026030200001'), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ success: true, data: [] }), withDetails({}), withDetails(['x']),
      withDetails([{ trackingTime: '14/03/2026 10:32', trackingDescEn: 'In transit' }]),
      withDetails([{ trackingTime: '2026-02-30 10:32:00', trackingDescEn: 'In transit' }])]) {
      expect(() => parseChicExpressReply(body, 'CH2026030200001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the number in the path as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'chzz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('CHZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}CHZZ00000001`);
    expect(init).toMatchObject({ method: 'GET' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('CH2026030200001')).resolves.toMatchObject({ known: true });
    for (const number of ['CH2026/../1', 'ABCDEFGH', 'CH1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'CH2026030200001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/' } }));
    await expect(adapter(environment(moved)).track({ number: 'CH2026030200001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});

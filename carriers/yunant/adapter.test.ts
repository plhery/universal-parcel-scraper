import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseYunantReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const item = reply.items[0];
const withItem = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, items: [{ ...item, ...fields }] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const NUMBER = 'YNT000000000001';
const PUBLIC = 'YT2621200705470145';

describe('Yunant', () => {
  it('takes the firm’s names', () => {
    for (const name of ['Yunant Logistics', 'YUNANT', '云蚁物流']) expect(carrierIdFromName(name), name).toBe('yunant');
  });

  it('reads the scans newest first on their wall clocks, once each, and the last-mile carrier its line names', () => {
    const result = parseYunantReply(found, ' ynt000000000001 ');
    expect(result.events!.map(({ local_time, location, description }) => [local_time, location, description])).toEqual([
      ['2026-03-12T14:21:00', 'Example City, NY', 'Delivered, In/At Mailbox'],
      ['2026-03-12T07:02:00', 'Example City, NY', 'Out for Delivery'],
      ['2026-03-10T09:40:00', 'New York', '清关完成'],
      ['2026-03-09T18:15:00', 'New York', '航班已到达'],
      ['2026-03-07T23:30:00', '深圳', '航班已起飞'],
      ['2026-03-06T16:05:00', '深圳', '已揽收'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered, In/At Mailbox',
      last_update: null, last_update_local: '2026-03-12T14:21:00', expected_delivery: null,
      delivery_carrier: 'usps', delivery_tracking_number: '9200190132607600833457',
      destination_country: 'US', service_name: '美国USPS专线' });
    expect(result.events![1]).toMatchObject({ stage: 'out_for_delivery' });
  });

  it('takes a destination only when it is a country, and does without a line', () => {
    expect(parseYunantReply(withItem({ destination: '德国' }), NUMBER).destination_country).toBe('DE');
    for (const value of ['洛杉矶', '', null, {}]) expect(parseYunantReply(withItem({ destination: value }), NUMBER)).not.toHaveProperty('destination_country');
    for (const value of ['', null, {}]) expect(parseYunantReply(withItem({ channel: value }), NUMBER)).not.toHaveProperty('service_name');
  });

  it('keeps an offset the scan states, and names no carrier the line or the number does not confirm', () => {
    const scans = [{ status: '已揽收', time: '2026-03-06T16:05:00+08:00', location: '深圳' }];
    expect(parseYunantReply(withItem({ scans }), NUMBER)).toMatchObject({ last_update: '2026-03-06T08:05:00.000Z' });
    expect(parseYunantReply(withItem({ channel: '美国专线' }), NUMBER)).not.toHaveProperty('delivery_carrier');
    expect(parseYunantReply(withItem({ channel: '美国UPS专线' }), NUMBER)).not.toHaveProperty('delivery_carrier');
    expect(parseYunantReply(withItem({ transNo: NUMBER }), NUMBER)).not.toHaveProperty('delivery_carrier');
    expect(parseYunantReply(withItem({ transNo: null }), NUMBER)).not.toHaveProperty('delivery_carrier');
  });

  it('reads its not-found item as not found, an unread item or a down tracker as inconclusive, a refused format as invalid, and no scans as no history', () => {
    expect(() => parseYunantReply(missing, PUBLIC)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseYunantReply(missing, 'YT2621200705470146')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYunantReply(withItem({ found: false, error: true }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYunantReply(withItem({ found: null }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYunantReply(JSON.stringify({ ok: false, msg: '查询暂时没有响应', code: 'UPSTREAM_DOWN' }), NUMBER)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseYunantReply(JSON.stringify({ ok: false, msg: '查询暂时没有响应' }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYunantReply(JSON.stringify({ ok: true, items: [], skipped: [NUMBER], skippedCount: 1 }), NUMBER)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    expect(() => parseYunantReply(withItem({ scans: [] }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseYunantReply(JSON.stringify({ ok: true, items: [item, item], skipped: [] }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ ok: true, items: {} }), withItem({ scans: {} }), withItem({ scans: ['x'] }),
      withItem({ scans: [{ status: 'Out for Delivery', time: '12/03/2026' }] }), withItem({ scans: [{ status: 'Out for Delivery', time: '2026-02-30 10:00:00' }] })]) {
      expect(() => parseYunantReply(body, NUMBER), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: PUBLIC.toLowerCase() })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!(PUBLIC)).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', body: `{"nos":["${PUBLIC}"]}` });
    await expect(tracker.track({ number: `${NUMBER}, ${PUBLIC}` })).rejects.toMatchObject({ kind: 'invalid_input' });
    const known = vi.fn<typeof fetch>().mockResolvedValue(new Response(found, { status: 200 }));
    await expect(adapter(environment(known)).recognize!(NUMBER)).resolves.toMatchObject({ known: true, finished: true, lastActivityLocal: '2026-03-12T14:21:00' });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    const checked = vi.fn<typeof fetch>().mockResolvedValue(new Response('<title>Just a moment...</title>', { status: 403 }));
    await expect(adapter(environment(checked)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});

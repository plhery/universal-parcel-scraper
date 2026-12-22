import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseThreePeReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const inTransit = fixture('in-transit.json');
const reply = JSON.parse(found);
const row = reply.data[0];
const withRow = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, data: [{ ...row, ...fields }] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('3PE Express', () => {
  it('takes the firm’s names', () => {
    for (const name of ['3PE Express', '3PE Express Inc', '3peex']) expect(carrierIdFromName(name), name).toBe('3pe-express');
  });

  it('reads the shown scans newest first at their hour offsets, in English where the reply gives it, and the last-mile carrier', () => {
    const result = parseThreePeReply(found, ' 3pe0100000000017 ');
    expect(result.events!.map(({ time, location, description }) => [time, location, description])).toEqual([
      ['2026-03-12T19:21:00.000Z', 'Example City, NY', 'Delivered, in/at mailbox'],
      ['2026-03-12T12:02:00.000Z', 'Example City, NY', 'Out for delivery'],
      ['2026-03-10T14:40:00.000Z', 'New York', 'Customs clearance completed'],
      ['2026-03-09T23:15:00.000Z', 'New York', 'Arrived in destination country'],
      ['2026-03-06T08:05:00.000Z', '深圳', '已揽收'],
      ['2026-03-05T02:00:00.000Z', '深圳', '已收到电子信息'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered, in/at mailbox',
      last_update: '2026-03-12T19:21:00.000Z', expected_delivery: null, delivery_carrier: 'usps', delivery_tracking_number: '9400111201080805483016' });
    expect(result.events![1]).toMatchObject({ stage: 'out_for_delivery' });
  });

  it('reads a public parcel: scans in English at their offsets, and GOFO by the number it carries', () => {
    const result = parseThreePeReply(inTransit, '1ST18901316934');
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'In transit',
      last_update: '2026-12-21T14:08:26.000Z', delivery_carrier: 'gofo', delivery_tracking_number: 'GFUS01089823117568' });
    expect(result.events!.map(({ time, stage }) => [time, stage]).slice(-3)).toEqual([
      ['2026-12-18T11:53:54.000Z', 'in_transit'], ['2026-12-18T11:10:47.000Z', 'accepted'], ['2026-12-16T01:35:10.000Z', 'registered']]);
    expect(result.events).toHaveLength(10);
    const other = JSON.parse(inTransit);
    other.data[0].carrierNo = '9400111201080805483016';
    expect(parseThreePeReply(JSON.stringify(other), '1ST18901316934')).not.toHaveProperty('delivery_carrier');
  });

  it('keeps a wall clock without an offset, reads the full list when the shown one is missing, and names no carrier it cannot confirm', () => {
    const scans = [{ trackTime: '2026-03-06 16:05:00', location: '深圳', description: 'Arrived at processing facility' }];
    const result = parseThreePeReply(withRow({ trackDetailList: null, trackAllDetailList: scans, carrier: 'Example Post', carrierNo: 'EX123' }), '3PE0100000000017');
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-03-06T16:05:00', last_status_text: 'Arrived at processing facility' });
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(parseThreePeReply(withRow({ carrierNo: '3PE0100000000017' }), '3PE0100000000017')).not.toHaveProperty('delivery_carrier');
  });

  it('reads its not-found row as not found, another failure or row as inconclusive and a row without scans as no history', () => {
    expect(() => parseThreePeReply(missing, '3PE0109316662070')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseThreePeReply(missing, '3PE0109316662088')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseThreePeReply(withRow({ success: false, message: '系统繁忙' }), '3PE0100000000017')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseThreePeReply(JSON.stringify({ statusCode: 500, msg: 'x', data: null }), '3PE0100000000017')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseThreePeReply(withRow({ trackDetailList: [] }), '3PE0100000000017')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', withRow({ trackDetailList: null, trackAllDetailList: {} }), withRow({ trackDetailList: ['x'] }),
      withRow({ trackDetailList: [{ trackTime: '12/03/2026', description: 'Out for delivery' }] })]) {
      expect(() => parseThreePeReply(body, '3PE0100000000017'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '3pe0109316662070' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('3PE0109316662070')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', body: '{"orderNos":["3PE0109316662070"]}' });
    await expect(tracker.track({ number: '3PE0100000000017, 3PE0109316662070' })).rejects.toMatchObject({ kind: 'invalid_input' });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '3PE0100000000017' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 403 }));
    await expect(adapter(environment(moved)).track({ number: '3PE0100000000017' })).rejects.toMatchObject({ kind: 'transport' });
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parsePatuenReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const row = reply.data[0];
const withRow = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, data: [{ ...row, ...fields }] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Patuen', () => {
  it('reads the scans newest first at their wall clocks, once each, staged by the shared wording rules and the parcel status', () => {
    const result = parsePatuenReply(found, ' pt2026030200001 ');
    expect(result.events!.map(({ local_time, location, description, stage }) => [local_time, location, description, stage])).toEqual([
      ['2026-03-14T10:32:05', 'EXAMPLE CITY, CA 90001', 'Delivered, In/At Mailbox', 'delivered'],
      ['2026-03-14T07:05:41', 'EXAMPLE CITY, CA 90001', 'Out for Delivery', 'out_for_delivery'],
      ['2026-03-07T22:40:00', '广州', '航班已起飞', 'in_transit'],
      ['2026-03-05T09:12:00', 'Guangzhou', 'Shipment information received', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered, In/At Mailbox', last_update: null, last_update_local: '2026-03-14T10:32:05', expected_delivery: null, destination_country: 'US' });
    expect(result.events!.every((event) => !event.time)).toBe(true);
  });

  it('takes a failed delivery or an exception from the parcel status, and leaves the other statuses to the scans', () => {
    const latest = (transitStatus: string) => parsePatuenReply(withRow({ logisticsInfo: { ...row.logisticsInfo, transitStatus } }), 'PT2026030200001');
    expect(latest('DELIVERY_FAILED')).toMatchObject({ current_stage: 'failed_attempt', current_stage_source: 'carrier_map' });
    expect(latest('ABNORMAL')).toMatchObject({ current_stage: 'exception' });
    expect(latest('LATE')).toMatchObject({ current_stage: 'delivered', current_stage_source: 'wording:language' });
    const instant = parsePatuenReply(withRow({ logisticsInfo: null, trackDetails: [{ eventTime: '2026-03-14T10:32:05+08:00', eventDetail: 'In transit', address: null }] }), 'PT2026030200001');
    expect(instant).toMatchObject({ last_update: '2026-03-14T02:32:05.000Z', last_status_text: 'In transit' });
    expect(instant.events![0]).not.toHaveProperty('location');
    expect(instant).not.toHaveProperty('destination_country');
    // A text that names no country the reader knows is no destination.
    expect(parsePatuenReply(withRow({ logisticsInfo: { ...row.logisticsInfo, shipToCN: '未知' } }), 'PT2026030200001')).not.toHaveProperty('destination_country_name');
  });

  it('reads an empty row as not found, a summary without scans as no history, and a refusal or another row as inconclusive', () => {
    expect(() => parsePatuenReply(missing, 'PTZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parsePatuenReply(missing, 'PTZZ00000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePatuenReply(withRow({ trackDetails: [] }), 'PT2026030200001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parsePatuenReply(JSON.stringify({ code: 500, message: 'error', data: null }), 'PT2026030200001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ code: 0, data: {} }), withRow({ trackDetails: {} }), withRow({ trackDetails: ['x'] }),
      withRow({ logisticsInfo: 'DELIVERED' }), withRow({ trackDetails: [{ eventTime: '14/03/2026 10:32', eventDetail: 'In transit' }] }),
      withRow({ trackDetails: [{ eventTime: '2026-02-30 10:32:00', eventDetail: 'In transit' }] })]) {
      expect(() => parsePatuenReply(body, 'PT2026030200001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'ptzz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('PTZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ strNumber: 'PTZZ00000001' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('PT2026030200001')).resolves.toMatchObject({ known: true });
    for (const number of ['PT20260302;0001', 'ABCDEFGH', 'PT1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'PT2026030200001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: 'PT2026030200001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});

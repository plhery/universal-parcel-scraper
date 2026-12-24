import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseShyExpressReply, shyExpressState } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// A synthetic waybill in the layout the tracking page's script reads, and the tracker's answer for a made-up number.
const found = fixture('found.json');
const missing = fixture('not-found.json');
const withOrder = (change: Record<string, unknown>, tracks?: unknown) => {
  const reply = JSON.parse(found) as { data: { order: Record<string, unknown>; tracks: unknown }[] };
  reply.data[0]!.order = { ...reply.data[0]!.order, ...change };
  if (tracks !== undefined) reply.data[0]!.tracks = tracks;
  return JSON.stringify(reply);
};
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('ShyExpress', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['ShyExpress', '速航易', '速航易物流', 'Suhangyi']) expect(carrierIdFromName(name), name).toBe('shyexpress');
    expect(detectCarrierMatch('SHY0000000017').candidates).not.toContain('shyexpress');
  });

  it('reads the rows newest first, by their standard words and places, with the waybill number as the canonical one', () => {
    const result = parseShyExpressReply(found, ' trk0000000017 ');
    expect(result.events?.map(({ time, description, location }) => [time, description, location])).toEqual([
      ['2026-11-25T08:30:00Z', 'Arrived at destination airport', 'Los Angeles'],
      ['2026-11-21T08:00:00Z', 'Departed from origin airport', 'Shenzhen'],
      ['2026-11-20T02:00:00Z', '货物已入库', '深圳'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', last_status_text: 'Arrived at destination airport',
      last_update: '2026-11-25T08:30:00Z', canonical_tracking_number: 'SHY0000000017' });
    expect(parseShyExpressReply(found, 'SHY0000000017').canonical_tracking_number).toBeUndefined();
  });

  it('gives the channel, the destination country and the transfer number the page’s columns name', () => {
    const own = parseShyExpressReply(found, 'SHY0000000017');
    expect(own).toMatchObject({ service_name: 'EXAMPLE-LINE', destination_country_name: '美国', delivery_tracking_number: 'TRK0000000017' });
    // Asked by the transfer number, the parcel has no other delivery number.
    expect(parseShyExpressReply(found, 'TRK0000000017')).not.toHaveProperty('delivery_tracking_number');
    expect(parseShyExpressReply(withOrder({ des: 'US' }), 'SHY0000000017')).toMatchObject({ destination_country: 'US' });
    const bare = parseShyExpressReply(withOrder({ des: '-', expressModelCode: null, transferNum: null }), 'SHY0000000017');
    for (const field of ['service_name', 'destination_country', 'destination_country_name', 'delivery_tracking_number']) expect(bare).not.toHaveProperty(field);
    expect(parseShyExpressReply(withOrder({ transferNum: 'SHY0000000017' }), 'SHY0000000017')).not.toHaveProperty('delivery_tracking_number');
  });

  it('stages by the order’s state when no row is read, keeps a completed or returned state, and keeps a written clock', () => {
    const unread = (status: number) => withOrder({ status }, [{ time: 1795140000000, location: '深圳', info: '货物已入库' }]);
    expect(parseShyExpressReply(unread(21), 'SHY0000000017')).toMatchObject({ current_stage: 'out_for_delivery', current_stage_source: 'carrier_map' });
    expect(parseShyExpressReply(withOrder({ status: 2 }), 'SHY0000000017')).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(parseShyExpressReply(withOrder({ status: 50 }), 'SHY0000000017').current_stage).toBe('returned');
    expect([10, 11, 1, 21, 22, 2, 41, 44, 50, 60, 70, 99].map(shyExpressState)).toEqual(['registered', 'registered', 'in_transit',
      'out_for_delivery', 'ready_for_pickup', 'delivered', 'exception', 'customs', 'returned', 'exception', 'exception', undefined]);
    const written = parseShyExpressReply(withOrder({}, [{ time: '2026-11-20 10:00:00', info: '货物已入库' }]), 'SHY0000000017');
    expect(written).toMatchObject({ last_update: null, last_update_local: '2026-11-20T10:00:00' });
  });

  it('reads an empty list as not found, and a refusal or another number as inconclusive', () => {
    expect(() => parseShyExpressReply(missing, 'TEST0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseShyExpressReply(found, 'TEST0000000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseShyExpressReply(JSON.stringify({ status: 'error', data: null, message: '系统繁忙' }), 'TEST0000000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseShyExpressReply(withOrder({}, []), 'SHY0000000017')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseShyExpressReply('<html><title>Just a moment...</title></html>', 'SHY0000000017')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ status: 'success', data: {} }), withOrder({}, {}),
      withOrder({}, [{ time: '25/11/2026', info: 'x' }]), withOrder({}, [{ time: -1, info: 'x' }])]) {
      expect(() => parseShyExpressReply(body, 'SHY0000000017'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number as the tracker’s page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { headers: { 'Content-Type': 'application/json' } }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('TEST0000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', body: 'waybillNums=TEST0000000001' });
    expect(init!.headers).toMatchObject({ 'X-Requested-With': 'XMLHttpRequest' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: 'SHY0000000017' })).rejects.toMatchObject({ kind: 'transport' });
  });
});

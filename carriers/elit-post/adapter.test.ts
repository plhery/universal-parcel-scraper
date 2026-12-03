import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseElitPostReply } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const NUMBER = 'EP2026030200001';
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Elit Post', () => {
  it('reads the status log newest first, once each, in the page’s English and staged by its keys', () => {
    const result = parseElitPostReply(found, ' ep2026030200001 ');
    expect(result.events!.map(({ time, description, provider_code, stage }) => [time, description, provider_code, stage])).toEqual([
      ['2026-03-16T06:10:33.000Z', 'Out for delivery', 'out_for_delivery', 'out_for_delivery'],
      ['2026-03-14T07:45:09.000Z', 'Arrived at destination warehouse', 'in_destination_warehouse', 'in_transit'],
      ['2026-03-12T09:20:00.000Z', 'In destination customs', 'in_destination_customs', 'customs'],
      ['2026-03-12T09:05:21.000Z', 'Arrived at destination', 'arrived_to_destination', 'in_transit'],
      ['2026-03-06T06:30:00.000Z', 'Shipped from warehouse', 'departed_from_origin', 'in_transit'],
      ['2026-03-03T15:02:47.000Z', 'Arrived at warehouse in Israel', 'in_departure_warehouse', 'in_transit'],
      ['2026-03-03T11:40:12.000Z', 'Package handed over to delivery service', 'picked_up', 'accepted'],
      // Logs at the same time put the later step of the page's list first.
      ['2026-03-02T08:14:00.000Z', 'Pick-up scheduled', 'pick_up_scheduled', 'registered'],
      ['2026-03-02T08:14:00.000Z', 'Application received', 'pending', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map',
      last_status_text: 'Out for delivery', last_update: '2026-03-16T06:10:33.000Z', expected_delivery: null });
    expect(result.events!.every((event) => event.stage_source === 'carrier_map' && !event.local_time)).toBe(true);
    expect(statusMap.stage('with_client', 'with client')).toBe('registered');
    expect(statusMap.stage(null, 'delivered')).toBeUndefined();
  });

  it('keeps a time without an offset as a wall clock, and stages a key the page does not know by its words', () => {
    const result = parseElitPostReply(withReply({ logs: [{ status: 'returned_to_sender', created_at: '2026-03-20 14:02:00' },
      { status: 'delivered', created_at: '2026-03-18T12:00:00+02:00' }, { status: 'with_client', created_at: null }] }), NUMBER);
    expect(result.events!.map(({ time, local_time, description, stage }) => [time, local_time, description, stage])).toEqual([
      [undefined, '2026-03-20T14:02:00', 'returned to sender', 'returned'],
      ['2026-03-18T10:00:00.000Z', undefined, 'Delivered', 'delivered'],
    ]);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-03-20T14:02:00', last_status_text: 'returned to sender' });
  });

  it('reads the sinking ship’s notice as an exception unless the parcel was delivered', () => {
    expect(parseElitPostReply(withReply({ incident: 'ship_sunk' }), NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception',
      current_stage_source: 'carrier_map', last_status_text: 'Unfortunately, your parcel was damaged as a result of the ship sinking.' });
    const delivered = withReply({ incident: 'ship_sunk', logs: [...reply.logs, { status: 'delivered', created_at: '2026-03-17T10:00:00Z' }] });
    expect(parseElitPostReply(delivered, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered' });
    expect(parseElitPostReply(withReply({ incident: 'other' }), NUMBER)).toMatchObject({ current_stage: 'out_for_delivery' });
  });

  it('reads the not-found code as not found, an empty log as no history, and another number or a refusal as inconclusive', () => {
    expect(() => parseElitPostReply(missing, 'EP000000001', 404)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseElitPostReply(withReply({ logs: [] }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseElitPostReply(withReply({ logs: null }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseElitPostReply(withReply({ logs: [{ status: 'pending', created_at: null }] }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseElitPostReply(found, 'EP2026030200002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseElitPostReply(JSON.stringify({ error: 'unexpected' }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // Without the number in the reply, the page reads it as the requested one.
    expect(parseElitPostReply(withReply({ tracking_number: undefined }), NUMBER)).toMatchObject({ current_stage: 'out_for_delivery' });
  });

  it('reads the tracker’s other failures and a site error page as an unavailable tracker, never as not found', () => {
    for (const [code, status] of [['tracking_unavailable', 503], ['upstream_error', 502], ['upstream_invalid_payload', 502],
      ['invalid_site_api_key', 500], ['box_not_found', 500]] as const) {
      expect(() => parseElitPostReply(JSON.stringify({ error: code, message: 'x' }), NUMBER, status), code)
        .toThrow(expect.objectContaining({ kind: 'transport' }));
    }
    expect(() => parseElitPostReply('<html><body>404</body></html>', NUMBER, 404)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseElitPostReply('<html><title>Just a moment...</title></html>', NUMBER, 403)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', withReply({ logs: {} }), withReply({ logs: ['x'] }),
      withReply({ logs: [{ status: 'pending', created_at: '02/03/2026 08:14' }] }),
      withReply({ logs: [{ status: 'pending', created_at: '2026-02-30T08:14:00Z' }] })]) {
      expect(() => parseElitPostReply(body, NUMBER), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the number alone in the address as the tracking page does, and reads a throttle and a redirect apart', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404, headers: { 'Content-Type': 'application/json' } }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'ep 0000 00001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('EP000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}EP000000001`);
    expect(init?.method ?? 'GET').toBe('GET');
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    for (const number of ['EP2026/0001', 'ABCDEFGH', 'EP1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429, headers: { 'Retry-After': '30' } }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});

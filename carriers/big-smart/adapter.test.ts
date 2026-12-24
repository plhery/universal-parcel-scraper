import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, API } from './adapter.js';
import { parseBigSmartReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const order = JSON.parse(found);
const withOrder = (fields: Record<string, unknown>) => JSON.stringify({ ...order, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });

describe('Big Smart', () => {
  it('takes the firm’s names', () => {
    for (const name of ['Big Smart', 'BigSmart']) expect(carrierIdFromName(name), name).toBe('big-smart');
  });

  it('reads the events newest first on their wall clocks, at their stations or the recipient’s town on the round', () => {
    const result = parseBigSmartReply(found, '0000 0000 0000 0017');
    expect(result.events!.map(({ local_time, location, description, provider_code, stage }) => [local_time, location, description, provider_code, stage])).toEqual([
      ['2025-11-23T09:20:00', 'Example Town, Example State', 'On Road', '302', 'out_for_delivery'],
      ['2025-11-23T09:05:00', 'Example Town, Example State', 'Pick up', '301', 'out_for_delivery'],
      ['2025-11-23T07:40:00', 'Example Town, Example State', 'At Station', '201', 'in_transit'],
      ['2025-11-21T22:00:00', 'Example City, Example State', 'Depart line haul next stop', '105', 'in_transit'],
      ['2025-11-21T08:15:00', 'Example City, Example State', 'Receive', '200', 'in_transit'],
      ['2025-11-20T18:30:00', undefined, 'Ready at FC', '102', 'registered'],
      ['2025-11-20T10:00:00', undefined, 'Creación del TN', '101', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'On Road',
      last_update: null, last_update_local: '2025-11-23T09:20:00', expected_delivery: '2025-11-24' });
    // The shipper's alternative number opens the same order; the recipient's name, street and phone are never read.
    expect(parseBigSmartReply(found, 'example1000017').events).toEqual(result.events);
    expect(JSON.stringify(result)).not.toMatch(/Example Recipient|Calle Ejemplo|0000000000\b/);
  });

  it('reads the recipient’s town, for the owner alone, and the shop', () => {
    const result = parseBigSmartReply(withOrder({ customer_municipality: 'Sampleville' }), '0000000000000017');
    expect(result).toMatchObject({ receiver_address: 'Sampleville, Example State', sender_name: 'Example Store' });
    expect(viewerText(result)).not.toContain('Sampleville');
    const bare = parseBigSmartReply(withOrder({ customer_municipality: null, customer_state: ' ', primary_client_name: '' }), '0000000000000017');
    for (const name of ['receiver_address', 'sender_name']) expect(bare).not.toHaveProperty(name);
  });

  it('reads a delivery by its code, without an estimate, and an order under data', () => {
    const delivered = withOrder({ data: [...order.data, { status_code: { code: 360, activity: 'Delivered' }, created_at: '2025-11-23 13:00:00' }] });
    expect(parseBigSmartReply(delivered, '0000000000000017')).toMatchObject({ status: 'delivered', current_stage: 'delivered', expected_delivery: null });
    expect(parseBigSmartReply(JSON.stringify({ data: order }), '0000000000000017').events).toHaveLength(7);
  });

  it('reads another order as inconclusive, events without words as no history and replies it cannot read as schema errors', () => {
    expect(() => parseBigSmartReply(found, '0000000000000025')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseBigSmartReply(withOrder({ data: [{ status_code: null, status: '', created_at: '2025-11-20 10:00:00' }] }), '0000000000000017'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseBigSmartReply('<html><title>Just a moment...</title></html>', '0000000000000017')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ data: [] }), withOrder({ data: {} }), withOrder({ data: ['x'] }),
      withOrder({ data: [{ status_code: { code: 101, activity: 'x' }, created_at: '20/11/2025' }] })]) {
      expect(() => parseBigSmartReply(body, '0000000000000017'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks as the page does, reads its 404 as not found and keeps other failures apart', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(missing, 404));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '0000000000000025' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('0000000000000025')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${API}0000000000000025?language=en`);
    expect(new Headers(init?.headers).get('Authorization')).toBeNull();
    await expect(tracker.track({ number: '0000000000000017, 0000000000000025' })).rejects.toMatchObject({ kind: 'invalid_input' });

    await expect(adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(json(found)))).track({ number: '0000000000000017' }))
      .resolves.toMatchObject({ status: 'out_for_delivery' });
    const refused = vi.fn<typeof fetch>().mockImplementation(async () => json('{}', 401));
    await expect(adapter(environment(refused)).track({ number: '0000000000000017' })).rejects.toMatchObject({ kind: 'indeterminate' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Not Found</html>', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: '0000000000000017' })).rejects.toMatchObject({ kind: 'transport' });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '0000000000000017' })).rejects.toMatchObject({ kind: 'rate_limited' });
  });
});

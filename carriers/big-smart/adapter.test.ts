import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, API, PAGE, scriptToken, VISITOR_TOKEN } from './adapter.js';
import { parseBigSmartReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const order = JSON.parse(found);
const withOrder = (fields: Record<string, unknown>) => JSON.stringify({ ...order, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const masked = (token: string, key: number[]) => btoa(Array.from(token, (char, index) => String.fromCharCode(char.charCodeAt(0) ^ key[index % key.length]!)).join(''));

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
    // The shipper's alternative number opens the same order; the recipient's fields are never read.
    expect(parseBigSmartReply(found, 'example1000017').events).toEqual(result.events);
    expect(JSON.stringify(result)).not.toMatch(/Example Recipient|Calle Ejemplo|0000000000\b|Example Store/);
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

  it('reads the visitor bearer out of a tracker script', () => {
    const key = [40, 211, 125, 41];
    const token = 'aaaa.bbbb.cccc';
    expect(scriptToken(`var e={tokenKey:[${key.join(',')}],tokenParts:["${masked(token, key).slice(0, 8)}","${masked(token, key).slice(8)}"]}`)).toBe(token);
    expect(scriptToken('var e={tokenKey:[1,2],tokenParts:["AAAA"]}')).toBeNull();
    expect(VISITOR_TOKEN.split('.')).toHaveLength(3);
  });

  it('asks with the visitor bearer, reads its 404 as not found, and refreshes a refused bearer from the page once', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(missing, 404));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '0000000000000025' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('0000000000000025')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${API}0000000000000025?populate=true&summary=true&language=en`);
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${VISITOR_TOKEN}`);
    await expect(tracker.track({ number: '0000000000000017, 0000000000000025' })).rejects.toMatchObject({ kind: 'invalid_input' });

    const key = [7, 9];
    const fresh = 'dddd.eeee.ffff';
    const refreshed = vi.fn<typeof fetch>().mockImplementation(async (input, request) => {
      const address = String(input);
      if (address === PAGE) return new Response('<script src="../../../js/p-0abc12.js"></script>');
      if (address.endsWith('/js/p-0abc12.js')) return new Response(`tokenKey:[${key.join(',')}],tokenParts:["${masked(fresh, key)}"]`);
      return new Headers(request?.headers).get('Authorization') === `Bearer ${fresh}` ? json(found) : json('{"message":"Unauthenticated."}', 401);
    });
    await expect(adapter(environment(refreshed)).track({ number: '0000000000000017' })).resolves.toMatchObject({ status: 'out_for_delivery' });
    const refused = vi.fn<typeof fetch>().mockImplementation(async (input) => (String(input) === PAGE ? new Response('<html></html>') : json('{}', 401)));
    await expect(adapter(environment(refused)).track({ number: '0000000000000017' })).rejects.toMatchObject({ kind: 'indeterminate' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Not Found</html>', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: '0000000000000017' })).rejects.toMatchObject({ kind: 'transport' });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '0000000000000017' })).rejects.toMatchObject({ kind: 'rate_limited' });
  });
});

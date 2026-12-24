import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, ANON_KEY, lookupUrl } from './adapter.js';
import { normalizeMakiztoNumber, parseMakiztoReply } from './parser.js';

// The synthetic replies' numbers; the app draws numbers without a leading zero.
const DELIVERED = '000001';
const MOVING = '000002';

const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const reply = (name: string) => JSON.parse(raw(name)) as (Record<string, unknown> & { status_history: Record<string, unknown>[] })[];
const json = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json', ...headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const track = (response: Response, number = DELIVERED) => carrier(vi.fn<typeof fetch>().mockResolvedValue(response)).track({ number });

describe('Makizto HTTP adapter', () => {
  it('reads the shipment and its history in one read of the fields the page shows', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(raw('delivered')));
    const result = await carrier(fetcher).track({ number: ' 000001 ' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lookupUrl(DELIVERED));
    const query = new URL(String(url)).searchParams;
    expect(query.get('tracking_number')).toBe('eq.000001');
    expect(query.get('select')).not.toMatch(/sender|contact|note|\*/);
    expect(init).toMatchObject({ redirect: 'manual' });
    expect((init!.headers as Record<string, string>).apikey).toBe(ANON_KEY);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: 'Delivered',
      last_status_text: 'Delivered', last_update: '2026-04-15T11:05:19.500Z', expected_delivery: null,
      receiver_name: 'Sample Recipient', receiver_address: 'Sample Plaza, Sampleville', courier_name: 'Sample Courier' });
    expect(viewerText(result)).not.toMatch(/Sample/);
    expect(result.events!.map((event) => [event.time, event.description, event.stage])).toEqual([
      ['2026-04-15T11:05:19.500Z', 'Delivered', 'delivered'],
      ['2026-04-14T09:40:02.770Z', 'In Transit', 'in_transit'],
      ['2026-04-14T06:12:44.318Z', 'Pending', 'registered'],
    ]);
  });

  it('gives the expected delivery day before delivery', async () => {
    const result = await track(json(raw('in-transit')), MOVING);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', provider_code: 'In Transit',
      last_update: '2026-04-15T13:15:27.004Z', expected_delivery: '2026-04-17' });
    expect(result.events!.map((event) => event.provider_code)).toEqual(['In Transit', 'Pending']);
    expect(result).not.toHaveProperty('courier_name');
  });

  it('reads an empty list as not found', async () => {
    await expect(track(json(raw('not-found')))).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('keeps a refused key, rate limits and malformed replies apart from not found', async () => {
    await expect(track(json('{"message":"Invalid API key"}', 401))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(json('{"code":"42P01","message":"relation does not exist"}', 404))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(json('{"message":"Too many requests"}', 429, { 'Retry-After': '30' }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(track(new Response('<html>Just a moment...</html>', { status: 403, headers: { 'cf-mitigated': 'challenge' } })))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(new Response('<html>maintenance</html>', { status: 200 }))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(json('{}'))).rejects.toMatchObject({ kind: 'schema' });
    const broken = reply('delivered');
    broken[0]!.status_history[0]!.created_at = '2026-04-14 06:12:44';
    await expect(track(json(JSON.stringify(broken)))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('rejects a shipment under another number, or more than one', async () => {
    const other = reply('delivered');
    other[0]!.tracking_number = '000009';
    await expect(track(json(JSON.stringify(other)))).rejects.toMatchObject({ kind: 'schema' });
    const twice = [...reply('delivered'), ...reply('delivered')];
    await expect(track(json(JSON.stringify(twice)))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('leaves a status it does not know without a stage', () => {
    const changed = reply('in-transit');
    changed[0]!.status = 'On Hold';
    const result = parseMakiztoReply(changed, MOVING);
    expect(result).toMatchObject({ status: 'unknown', provider_code: 'On Hold', last_status_text: 'On Hold' });
    expect(result).not.toHaveProperty('current_stage');
  });

  it('accepts only six digits', () => {
    expect(normalizeMakiztoNumber('000 001')).toBe(DELIVERED);
    for (const number of ['00001', '0000001', 'MK0001', '']) {
      expect(() => normalizeMakiztoNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

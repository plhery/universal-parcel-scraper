import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { DELYVA_TRACK } from '../babyxpress/delyva.js';
import { adapter } from './adapter.js';
import { normalizeKawanHantarNumber, parseKawanHantar } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// Invented numbers: the synthetic order's, and the one the service answers as unknown.
const NUMBER = 'KH9900002', UNKNOWN = 'KH9900001';

type Order = Record<string, unknown> & { histories: Record<string, unknown>[] };
const fixture = (name: 'found' | 'not-found') =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as { data: Order };
const order = (changes: Partial<Order> = {}) => ({ data: { ...fixture('found').data, ...changes } });
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { ...init, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Kawan Hantar tracking adapter', () => {
  it('posts the number with the tenant’s company id, as its tracker page does', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('found')));
    await expect(carrier(fetcher).track({ number: ` ${NUMBER.toLowerCase()} ` })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(DELYVA_TRACK);
    expect(JSON.parse(String(init!.body))).toEqual({ companyId: '6c51f37f-6e10-4675-8eec-db78616b00cd', consignmentNo: NUMBER, resultType: 'latestFirst' });
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(carrier(fetcher)).toMatchObject({ id: 'kawan-hantar', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads the service’s false data as not found, and a bot check as a challenge', async () => {
    const answer = async (response: () => Response) => carrier(vi.fn<typeof fetch>().mockImplementation(async () => response()))
      .track({ number: UNKNOWN }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => json(fixture('not-found')))).toMatchObject({ kind: 'not_found' });
    expect(await answer(() => json({}, { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => new Response('<title>Just a moment...</title>', { headers: { 'Content-Type': 'text/html' } }))).toMatchObject({ kind: 'challenge' });
  });

  it('takes letters and digits, as the tracker does', () => {
    expect(normalizeKawanHantarNumber(NUMBER.toLowerCase())).toBe(NUMBER);
    expect(() => normalizeKawanHantarNumber('KH1')).toThrow('Kawan Hantar consignment number');
  });
});

describe('Kawan Hantar replies', () => {
  it('reads an order in the platform’s layout: its scans at their instants and the country it went to', () => {
    expect(parseKawanHantar(fixture('found'), NUMBER)).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', provider_code: '700',
      last_status_text: 'Delivered', last_update: '2026-10-07T06:20:41Z', expected_delivery: null,
      delivered_at: '2026-10-07T06:20:41Z', receiver_address: 'Shah Alam, Selangor', destination_country: 'MY',
      events: [
        { time: '2026-10-07T06:20:41Z', description: 'Delivery success', provider_code: '700', stage: 'delivered', stage_source: 'carrier_map' },
        { time: '2026-10-07T05:05:12Z', description: 'Re-attend delivery', provider_code: '672', stage: 'out_for_delivery', stage_source: 'carrier_map' },
        { time: '2026-10-06T10:48:36Z', description: 'Failed to deliver', provider_code: '650', stage: 'failed_attempt', stage_source: 'carrier_map' },
        { time: '2026-10-06T09:55:03Z', description: 'Delivery start', provider_code: '600', stage: 'out_for_delivery', stage_source: 'carrier_map' },
        { time: '2026-10-06T08:31:19Z', description: 'Picked up', provider_code: '500', stage: 'accepted', stage_source: 'carrier_map' },
        { time: '2026-10-06T07:58:45Z', description: 'Pickup start', provider_code: '400', stage: 'registered', stage_source: 'carrier_map' },
        { time: '2026-10-06T07:40:00Z', description: 'Record created', provider_code: '100', stage: 'registered', stage_source: 'carrier_map' },
      ],
    });
  });

  it('keeps a scan’s status text in place of the courier’s note', () => {
    const result = parseKawanHantar(fixture('found'), NUMBER);
    expect(JSON.stringify(result)).not.toContain('Customer not available');
  });

  it('answers only for the number and the company asked', () => {
    expect(() => parseKawanHantar(fixture('found'), 'KH9900003')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseKawanHantar(order({ companyId: 'f273c9c9-6420-42d8-84ce-a83fc3b96fde' }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
});

describe('Kawan Hantar statuses', () => {
  it('maps each Delyva code it records, and leaves the codes that set no stage as gaps', () => {
    for (const entry of statuses.entries) {
      const stage = (entry as { stage?: string }).stage;
      expect(statusMap.stage(entry.code, entry.wording), `${entry.code} ${entry.wording}`).toBe(stage);
      expect(statusMapAnswer({ carrier: 'kawan-hantar', providerCode: entry.code, description: entry.wording }), entry.code)
        .toMatchObject(stage ? { stage } : { kind: 'intentional_gap' });
    }
  });
});

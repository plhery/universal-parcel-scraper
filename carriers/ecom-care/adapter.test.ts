import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ecomCareLookupUrl } from './adapter.js';
import { normalizeEcomCareNumber, parseEcomCare } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

// No ECOMCARE shipment is public: the found reply is invented in the layout the page's script reads.
const CODE = 'EC-7KQ4M-X9T2P';
type Reply = { data: Record<string, unknown> & { stages: Record<string, unknown>[]; events: Record<string, unknown>[] } };
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const FOUND = fixture('in-transit-synthetic');
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { ...init, headers: { 'Content-Type': 'application/json' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const changed = (data: Record<string, unknown>) => ({ data: { ...FOUND.data, ...data } });

describe('ECOMCARE codes', () => {
  it('takes the order’s tracking code with or without its dashes', () => {
    expect(normalizeEcomCareNumber(' ec-7kq4m-x9t2p ')).toBe(CODE);
    expect(normalizeEcomCareNumber('EC7KQ4MX9T2P')).toBe(CODE);
    for (const other of ['', 'EC-7KQ4M-X9T2', 'EC-7KQ4M-X9T2O', 'XC-7KQ4M-X9T2P', 'EC-1KQ4M-X9T2P']) {
      expect(() => normalizeEcomCareNumber(other), other).toThrow('ECOMCARE tracking code');
    }
  });
});

describe('ECOMCARE tracking adapter', () => {
  it('asks the page’s lookup for the code', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(FOUND));
    await expect(carrier(fetcher).track({ number: 'EC7KQ4MX9T2P' })).resolves.toMatchObject({ current_stage: 'in_transit' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(ecomCareLookupUrl(CODE));
    expect(String(url)).toBe('https://ecom.care/api/tracking/EC-7KQ4M-X9T2P');
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(carrier(fetcher)).toMatchObject({ id: 'ecom-care', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads the live NOT_FOUND answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('not-found'), { status: 404 }));
    await expect(carrier(fetcher).track({ number: CODE })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('keeps refusals, outages, pages, redirects and broken replies apart from a missing shipment', async () => {
    const answer = async (response: () => Response) => carrier(vi.fn<typeof fetch>().mockImplementation(async () => response()))
      .track({ number: CODE }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => json({ error: 'Too many lookups', code: 'RATE_LIMITED' }, { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => json({ error: 'Unavailable', code: 'UNAVAILABLE' }, { status: 503 }))).toMatchObject({ kind: 'maintenance' });
    expect(await answer(() => new Response('<html>404</html>', { status: 404, headers: { 'Content-Type': 'text/html' } }))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => json({ error: 'x', code: 'OTHER' }, { status: 404 }))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => new Response('<html><title>Just a moment...</title></html>', { headers: { 'Content-Type': 'text/html' } }))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => new Response(null, { status: 307, headers: { Location: 'https://ecom.care/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => new Response('{', { headers: { 'Content-Type': 'application/json' } }))).toMatchObject({ kind: 'schema' });
  });
});

describe('ECOMCARE replies', () => {
  it('reads the stages under way and the activity rows, newest first, with the delivery estimate', () => {
    expect(parseEcomCare(FOUND, CODE)).toEqual({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', provider_code: 'transit',
      last_status_text: 'On the water', last_update: '2026-03-11T02:40:00.000Z', expected_delivery: '2026-04-06', expected_delivery_from: '2026-04-02',
      weight_kg: 240.5,
      events: [
        { time: '2026-03-11T02:40:00.000Z', description: 'Vessel departed Yantian', stage: 'in_transit', stage_source: expect.stringMatching(/^wording:/) },
        { time: '2026-03-10T12:00:00.000Z', description: 'In transit', provider_code: 'transit', stage: 'in_transit', stage_source: 'carrier_map' },
        { time: '2026-03-07T10:05:00.000Z', description: 'Cargo measured and labelled at the warehouse' },
        { time: '2026-03-05T09:00:00.000Z', description: 'Warehouse', provider_code: 'warehouse', stage: 'in_transit', stage_source: 'carrier_map' },
        { time: '2026-03-04T06:30:00.000Z', description: 'Picked up from the supplier', stage: 'accepted', stage_source: expect.stringMatching(/^wording:/) },
        { time: '2026-03-04T06:30:00.000Z', description: 'Pickup', provider_code: 'pickup', stage: 'accepted', stage_source: 'carrier_map' },
        { time: '2026-03-01T03:15:00.000Z', description: 'Confirmed', provider_code: 'confirmed', stage: 'registered', stage_source: 'carrier_map' },
      ],
    });
  });

  it('reads delivery without an estimate, and leaves a cancelled order unstaged', () => {
    const stages = FOUND.data.stages.map((stage) => ({ ...stage, phase: 'completed', at: stage.at ?? '2026-04-04T15:00:00Z' }));
    expect(parseEcomCare(changed({ status: { code: 'delivered', headline: 'Delivered' }, stages, eta: { from: '2026-04-04', basis: 'delivered' } }), CODE))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered', expected_delivery: null, last_update: '2026-04-04T15:00:00.000Z' });
    const cancelled = parseEcomCare(changed({ status: { code: 'cancelled', headline: 'Cancelled' }, stages: [], events: [] }), CODE);
    expect(cancelled).toMatchObject({ status: 'unknown', provider_code: 'cancelled', last_status_text: 'Cancelled', events: [] });
    expect(cancelled.current_stage).toBeUndefined();
  });

  it('reads the size of a cargo of one carton, and no weight or size the record leaves empty', () => {
    const packageSizeCm = { length: 60, width: 40, height: 40 };
    expect(parseEcomCare(changed({ cargo: { weightKg: 12, packages: 1, packageSizeCm } }), CODE)).toMatchObject({ weight_kg: 12, dimensions_text: '60 × 40 × 40 cm' });
    for (const cargo of [null, { weightKg: 0, packages: 1, packageSizeCm: { ...packageSizeCm, height: 0 } }]) {
      const result = parseEcomCare(changed({ cargo }), CODE);
      expect(result).not.toHaveProperty('weight_kg');
      expect(result).not.toHaveProperty('dimensions_text');
    }
  });

  it('keeps a time without an offset on its wall clock', () => {
    const result = parseEcomCare(changed({ events: [{ id: 'x', at: '2026-03-11 10:40', title: 'Arrived at port' }] }), CODE);
    expect(result.events!.find((event) => event.description === 'Arrived at port')).toMatchObject({ local_time: '2026-03-11T10:40:00' });
  });

  it('accepts only the requested code and a readable record', () => {
    expect(() => parseEcomCare(FOUND, 'EC-7KQ4M-X9T2Q')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseEcomCare(changed({ events: 'none' }), CODE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseEcomCare(changed({ events: [{ at: 'yesterday', title: 'x' }] }), CODE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseEcomCare({ error: 'x' }, CODE)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('declares every code it reads', () => {
    for (const entry of statuses.entries) {
      const stage = (entry as { stage?: string }).stage;
      expect(statusMapAnswer({ carrier: 'ecom-care', providerCode: entry.code, description: entry.wording }))
        .toMatchObject(stage ? { kind: 'mapped', stage } : { kind: 'intentional_gap' });
    }
  });
});

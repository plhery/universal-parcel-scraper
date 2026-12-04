import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, spectranLookupUrl } from './adapter.js';
import { normalizeSpectranNumber, parseSpectran } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

// No Spectran shipment is public: the found reply is invented in the layout the page's script reads.
const PRO = '9746825';
type Row = Record<string, string>;
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as { rows: Row[] };
const DELIVERED = fixture('delivered-synthetic').rows[0]!;
const reply = (...rows: Row[]) => ({ rows });
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { ...init, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Spectran numbers', () => {
  it('takes a PRO number as the tracker box does', () => {
    expect(normalizeSpectranNumber(` ${PRO} `)).toBe(PRO);
    for (const other of ['', '12', 'ABCDEF', '1234!', '1'.repeat(21)]) {
      expect(() => normalizeSpectranNumber(other), other).toThrow('Spectran PRO number');
    }
  });
});

describe('Spectran tracking adapter', () => {
  it('asks the page’s open lookup with its header', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('delivered-synthetic')));
    await expect(carrier(fetcher).track({ number: PRO })).resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(spectranLookupUrl(PRO));
    expect(String(url)).toBe('https://tracking.shipspectran.com/api/track?ref=9746825');
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: expect.objectContaining({ 'X-Requested-With': 'mad-portal' }) });
    expect(carrier(fetcher)).toMatchObject({ id: 'spectran', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads the live empty reply as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('not-found')));
    await expect(carrier(fetcher).track({ number: PRO })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('keeps refusals, challenge pages, redirects and broken replies apart from a missing shipment', async () => {
    const answer = async (response: () => Response) => carrier(vi.fn<typeof fetch>().mockImplementation(async () => response()))
      .track({ number: PRO }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => json({ error: 'Too many requests' }, { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => new Response('<html><title>Just a moment...</title></html>', { status: 403, headers: { 'Content-Type': 'text/html' } })))
      .not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: 'https://shipspectran.com/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => new Response('{', { headers: { 'Content-Type': 'application/json' } }))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => json({ error: 'x' }))).toMatchObject({ kind: 'schema' });
  });
});

describe('Spectran replies', () => {
  it('reads a delivered shipment: pickup day and delivery time on their wall clock, its cities and service', () => {
    expect(parseSpectran(fixture('delivered-synthetic'), PRO)).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', provider_code: 'delivered',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-01-07T13:20:00', expected_delivery: null,
      service_name: 'Standard', summary_only: true,
      events: [
        { local_time: '2026-01-07T13:20:00', description: 'Delivered', provider_code: 'delivered', stage: 'delivered', stage_source: 'carrier_map', location: 'Indianapolis, IN' },
        { local_time: '2026-01-05', description: 'Picked up', stage: 'accepted', stage_source: 'carrier_map', location: 'Elk Grove Village, IL' },
      ],
    });
  });

  it('reads a shipment in transit with its scheduled delivery day', () => {
    const row = { ...DELIVERED, status: 'in_transit', deliveredAt: '', scheduledDelivery: '2026-01-08 00:00:00' };
    expect(parseSpectran(reply(row), PRO)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', expected_delivery: '2026-01-08',
      last_update_local: '2026-01-05', events: [{ description: 'Picked up' }] });
  });

  it('leaves a shipment without proof of delivery unstaged', () => {
    const result = parseSpectran(reply({ ...DELIVERED, status: 'no_pod' }), PRO);
    expect(result).toMatchObject({ status: 'unknown', provider_code: 'no_pod', last_status_text: 'No POD on file' });
    expect(result.current_stage).toBeUndefined();
  });

  it('accepts only the row of the requested PRO number', () => {
    expect(() => parseSpectran(reply(DELIVERED), '1234567')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSpectran(reply(DELIVERED, DELIVERED), PRO)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSpectran(reply({ ...DELIVERED, pickupDate: '05/01/2026' }), PRO)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseSpectran({ rows: ['x'] }, PRO)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('declares every status code it reads', () => {
    for (const entry of statuses.entries) {
      const stage = (entry as { stage?: string }).stage;
      expect(statusMapAnswer({ carrier: 'spectran', providerCode: entry.code, description: entry.wording }))
        .toMatchObject(stage ? { kind: 'mapped', stage } : { kind: 'intentional_gap' });
    }
  });
});

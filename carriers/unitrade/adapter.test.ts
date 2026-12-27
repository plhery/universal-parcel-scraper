import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, UNITRADE_LOOKUP } from './adapter.js';
import { normalizeUnitradeNumber, parseUnitrade, unitradeQuery } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

// Invented numbers: Unitrade's own shape and an order number.
const OWN = 'ZZZ0000001ZZ', ORDER = 'ZZ00000000000001';

type Card = { trackNumber: string; externalNumber: string; createdAt?: string; trackEvents?: unknown[] };
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Card[];
const CARD = fixture('found')[0]!;
const withCard = (fields: Record<string, unknown>) => [{ ...CARD, ...fields }];
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { ...init, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Unitrade numbers', () => {
  it('takes order, marketplace and Unitrade numbers, and sends them as the page does', () => {
    expect(normalizeUnitradeNumber(` ${OWN.toLowerCase()} `)).toBe(OWN);
    expect(unitradeQuery(OWN)).toBe('trackNumbers=%5B%22ZZZ0000001ZZ%22%5D&externalNumbers=%5B%5D');
    expect(unitradeQuery('LP00000001')).toBe('trackNumbers=%5B%5D&externalNumbers=%5B%22LP00000001%22%5D');
    for (const other of ['', 'AB1', 'ABCDEFGH', 'ZZ0000!', `${'1'.repeat(41)}`]) {
      expect(() => normalizeUnitradeNumber(other), other).toThrow('Unitrade, order or marketplace number');
    }
  });
});

describe('Unitrade tracking adapter', () => {
  it('asks the lookup the tracking page’s script asks', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('found')));
    await expect(carrier(fetcher).track({ number: OWN.toLowerCase() })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${UNITRADE_LOOKUP}?${unitradeQuery(OWN)}`);
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: expect.objectContaining({ Accept: 'application/json' }) });
    expect(carrier(fetcher)).toMatchObject({ id: 'unitrade', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads an empty reply as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('not-found')));
    await expect(carrier(fetcher).track({ number: OWN })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('keeps refusals, error pages and redirects apart from a missing parcel', async () => {
    const answer = async (response: () => Response) => carrier(vi.fn<typeof fetch>().mockImplementation(async () => response()))
      .track({ number: OWN }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => json({}, { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => json('invalid format trackNumbers or externalNumbers', { status: 400 }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => new Response('<html><title>Just a moment...</title></html>', { headers: { 'Content-Type': 'text/html' } })))
      .toMatchObject({ kind: 'schema' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: 'https://unitrade.youtrack.info/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => new Response('[', { headers: { 'Content-Type': 'application/json' } }))).toMatchObject({ kind: 'schema' });
  });
});

describe('Unitrade replies', () => {
  it('reads the card’s events newest first, worded as the page’s steps', () => {
    const result = parseUnitrade(fixture('found'), OWN);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', provider_code: '10000',
      last_status_text: 'Delivered', last_update: '2026-03-17T14:25:00.000Z', expected_delivery: null });
    expect(result.events!.map(({ time, provider_code, description, stage }) => [time, provider_code, description, stage])).toEqual([
      ['2026-03-17T14:25:00.000Z', '10000', 'Delivered', 'delivered'],
      ['2026-03-16T10:10:00.000Z', '404', 'Available at the pickup point', 'ready_for_pickup'],
      ['2026-03-13T15:30:00.000Z', '403', 'On the way to the destination city', 'in_transit'],
      ['2026-03-12T09:00:00.000Z', '401', 'Received at the last mile warehouse', 'in_transit'],
      ['2026-03-11T12:40:00.000Z', '350', 'Cleared customs: import', 'in_transit'],
      ['2026-03-10T07:05:00.000Z', '301', 'Received at customs: import', 'customs'],
      ['2026-03-07T06:45:00.000Z', '250', 'Cleared customs: export', 'in_transit'],
      ['2026-03-06T04:20:00.000Z', '201', 'Received at customs: export', 'customs'],
      // The "almost" event stands for its step, whose own event the page leaves out.
      ['2026-03-04T09:30:00.000Z', '149', 'Sent to customs: export', 'in_transit'],
      ['2026-03-03T02:10:00.000Z', '101', 'Arrived at the first mile warehouse', 'accepted'],
      ['2026-03-01T08:15:00.000Z', '1', 'Awaiting shipment to warehouse', 'registered'],
    ]);
    expect(parseUnitrade(fixture('found'), ORDER).events).toHaveLength(11);
  });

  it('keeps a wall clock without an offset, and names a cancellation’s reason', () => {
    const result = parseUnitrade(withCard({ createdAt: '2026-03-01 08:15:00', trackEvents: [
      { type: 101, moment: '2026-03-03T10:10:00' }, { type: 5000, moment: '2026-03-04T11:00:00', cancellationReasonType: 6 },
    ] }), OWN);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', provider_code: '5000', last_status_text: 'Cancelled: Buyer refusal',
      last_update: null, last_update_local: '2026-03-04T11:00:00' });
    expect(result.events!.map((event) => event.local_time)).toEqual(['2026-03-04T11:00:00', '2026-03-03T10:10:00', '2026-03-01T08:15:00']);
  });

  it('keeps an event type the page does not name without words, and leads with the step before it', () => {
    const result = parseUnitrade(withCard({ trackEvents: [
      { type: 150, moment: '2026-03-04T09:30:00Z' }, { type: 151, moment: '2026-03-04T13:20:00Z' },
    ] }), OWN);
    expect(result).toMatchObject({ current_stage: 'in_transit', provider_code: '150', last_status_text: 'Sent to customs: export', last_update: '2026-03-04T13:20:00.000Z' });
    expect(result.events![0]).toEqual({ time: '2026-03-04T13:20:00.000Z', provider_code: '151', stage: 'in_transit', stage_source: 'carrier_map' });
  });

  it('reads another card as inconclusive and refuses replies it cannot read', () => {
    expect(() => parseUnitrade(fixture('found'), 'ZZZ0000002ZZ')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseUnitrade([], OWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [{}, 'Max 100 numbers', withCard({ trackEvents: {} }), withCard({ trackEvents: [{ type: '101', moment: '2026-03-03T02:10:00Z' }] }),
      withCard({ trackEvents: [{ type: 101, moment: '03.03.2026' }] }), withCard({ createdAt: undefined, trackEvents: [] })]) {
      expect(() => parseUnitrade(body, OWN), JSON.stringify(body).slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('stages every event type of the page’s script through its status map', () => {
    for (const entry of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'unitrade', providerCode: entry.code, description: entry.wording ?? 'Tracking update' }), entry.code)
        .toMatchObject({ stage: entry.stage });
    }
  });
});

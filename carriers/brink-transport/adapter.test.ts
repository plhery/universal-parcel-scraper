import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, BRINK_TRANSPORT_BASE, BrinkTransportTracker } from './adapter.js';
import { normalizeBrinkTransportNumber, parseBrinkTransport } from './parser.js';
import { brinkTransportStage, statusMap } from './status.js';

// Made-up numbers: no Brink Transport number its tracker finds is public.
const NUMBER = '284719563';
const PACKAGE = '2847195630069';
const UNKNOWN = '284719567';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Brink Transport tracking lookup', () => {
  it('asks its opter.cloud tracker for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new BrinkTransportTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 284 719 563 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://brinkdk.opter.cloud/tt/api/internal/284719563');
    expect(String(url)).toBe(`${BRINK_TRANSPORT_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'brink-transport', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseBrinkTransport(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Leveret', last_update: null, last_update_local: '2026-09-17T09:47:00', signed_by: 'M EKSEMPELSEN' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-09-17T09:47:00', 'Leveret', 'delivered'],
      ['2026-09-17T06:35:00', 'Læsset på distributionsbil', 'out_for_delivery'],
      ['2026-09-16T15:12:00', 'Forgæves kørsel', 'failed_attempt'],
      ['2026-09-16T07:03:00', 'Læsset på distributionsbil', 'out_for_delivery'],
      ['2026-09-15T23:18:00', 'Leveret til terminal', 'in_transit'],
      ['2026-09-15T13:56:00', 'Afhentet', 'accepted'],
      ['2026-09-15T10:09:00', 'Ordre oprettet', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Opdigtet Engros ApS', receiver_name: 'Mette Eksempelsen' });
    expect(viewerText(result)).not.toContain('Mette Eksempelsen');
    expect(JSON.stringify(result)).not.toMatch(/Fiktivgade 2|Prøvevej 6|KOL3|KOL8|BRB|bagdøren|iVBOR|15,3/);
  });

  it('reads its page\'s day-first dates and Opter\'s year-first ones, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    const dated = (value: string) => reply({ OrderStatuses: rows.map((row, index) => (index === 0 ? { ...row, DateAndTime: value } : row)) });
    expect(parseBrinkTransport(dated('2026-09-17 09:47'), NUMBER)).toMatchObject({ last_update_local: '2026-09-17T09:47:00' });
    expect(() => parseBrinkTransport(dated('17/09/2026 09:47'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseBrinkTransport(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Forgæves kørsel' });
    expect(parseBrinkTransport(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-09-16T15:12:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new BrinkTransportTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseBrinkTransport(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeBrinkTransportNumber('284-719-563')).toBe(NUMBER);
    expect(() => normalizeBrinkTransportNumber('284')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Brink Transport') }));
    expect(brinkTransportStage('Ingen hjemme')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Afgangsregistrering')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'brink-transport', steps: ['direct', 'retry'], recordsSteps: true });
  });
});

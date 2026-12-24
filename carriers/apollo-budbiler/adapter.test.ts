import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, APOLLO_BUDBILER_BASE, ApolloBudbilerTracker } from './adapter.js';
import { normalizeApolloBudbilerNumber, parseApolloBudbiler } from './parser.js';
import { apolloBudbilerStage, statusMap } from './status.js';

// Made-up numbers: no Apollo Budbiler number its tracker finds is public.
const NUMBER = '557213946';
const PACKAGE = '5572139460038';
const UNKNOWN = '557213941';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Apollo Budbiler tracking lookup', () => {
  it('asks its opter.cloud tracker for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new ApolloBudbilerTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 557 213 946 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://apollono.opter.cloud/tt/api/internal/557213946');
    expect(String(url)).toBe(`${APOLLO_BUDBILER_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'apollo-budbiler', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, staged by Opter\'s statuses', () => {
    const result = parseApolloBudbiler(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levert', last_update: null, last_update_local: '2026-06-09T14:16:00', signed_by: 'N TESTESEN' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-06-09T14:16:00', 'Levert', 'delivered'],
      ['2026-06-09T08:02:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-06-08T23:47:00', 'Avgangsregistrering', 'in_transit'],
      ['2026-06-08T18:33:00', 'Levert på terminal', 'in_transit'],
      ['2026-06-08T13:25:00', 'Hentet', 'accepted'],
      ['2026-06-08T08:41:00', 'Ordre opprettet', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Oppdiktet Leverandør AS', receiver_name: 'Nora Testesen' });
    expect(viewerText(result)).not.toContain('Nora Testesen');
    expect(JSON.stringify(result)).not.toMatch(/Eksempelbakken 3|Prøvevegen 12|AB31|AB12|MJD|garasjen|iVBOR|22,5/);
  });

  it('reads its page\'s day-first dates and Opter\'s year-first ones, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    const dated = (value: string) => reply({ OrderStatuses: rows.map((row, index) => (index === 0 ? { ...row, DateAndTime: value } : row)) });
    expect(parseApolloBudbiler(dated('2026-06-09 14:16'), NUMBER)).toMatchObject({ last_update_local: '2026-06-09T14:16:00' });
    expect(() => parseApolloBudbiler(dated('09/06/2026 14:16'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseApolloBudbiler(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Avgangsregistrering' });
    expect(parseApolloBudbiler(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 1 }), NUMBER))
      .toMatchObject({ current_stage: 'in_transit', last_update_local: '2026-06-08T23:47:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new ApolloBudbilerTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseApolloBudbiler(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeApolloBudbilerNumber('557-213-946')).toBe(NUMBER);
    expect(() => normalizeApolloBudbilerNumber('557')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Apollo Budbiler') }));
    expect(apolloBudbilerStage('Bomtur')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Inventarskanning')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'apollo-budbiler', steps: ['direct', 'retry'], recordsSteps: true });
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, HADELAND_BUD_BASE, HadelandBudTracker } from './adapter.js';
import { normalizeHadelandBudNumber, parseHadelandBud } from './parser.js';
import { hadelandBudStage, statusMap } from './status.js';

// Made-up numbers: no Hadeland Bud number its tracker finds is public.
const NUMBER = '731406285';
const PACKAGE = '7314062850013';
const UNKNOWN = '731406287';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Hadeland Bud tracking lookup', () => {
  it('asks its Opter tenant for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new HadelandBudTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 731 406 285 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://hadelandbudno.opter.cloud/tt/api/internal/731406285');
    expect(String(url)).toBe(`${HADELAND_BUD_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'hadeland-bud', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseHadelandBud(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levert', last_update: null, last_update_local: '2026-04-15T11:18:00', signed_by: 'O TESTRUD' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-04-15T11:18:00', 'Levert', 'delivered'],
      ['2026-04-15T07:46:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-04-14T15:09:00', 'Ingen hjemme', 'failed_attempt'],
      ['2026-04-14T08:02:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-04-14T05:37:00', 'Levert på terminal', 'in_transit'],
      ['2026-04-13T14:51:00', 'Henteregistrering', 'accepted'],
      ['2026-04-13T09:26:00', 'Ordre opprettet', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Prøve Grossist AS', receiver_name: 'Ola Testrud' });
    expect(viewerText(result)).not.toContain('Ola Testrud');
    expect(JSON.stringify(result)).not.toMatch(/Testrudvegen 9|Prøvevegen 4|H21|JRT|Lagt i|iVBOR|4,7/);
  });

  it('reads its page\'s day-first dates and Opter\'s year-first ones, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    expect(parseHadelandBud(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '2026-04-15 11:18' }, ...rows.slice(1)] }), NUMBER))
      .toMatchObject({ last_update_local: '2026-04-15T11:18:00' });
    expect(() => parseHadelandBud(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '04/15/2026 11:18' }, ...rows.slice(1)] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseHadelandBud(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Ingen hjemme' });
    expect(parseHadelandBud(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-04-14T15:09:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new HadelandBudTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseHadelandBud(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeHadelandBudNumber('731-406-285')).toBe(NUMBER);
    expect(() => normalizeHadelandBudNumber('731')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Hadeland Bud') }));
    expect(hadelandBudStage('Ingen hjemme')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Levert på terminal')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'hadeland-bud', steps: ['direct', 'retry'], recordsSteps: true });
  });
});

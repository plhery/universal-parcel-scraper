import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, BLA_KURER_BASE, BlaKurerTracker } from './adapter.js';
import { normalizeBlaKurerNumber, parseBlaKurer } from './parser.js';
import { blaKurerStage, statusMap } from './status.js';

// Made-up numbers: no Blå Kurér number its tracker finds is public.
const NUMBER = '379624851';
const PACKAGE = '3796248510052';
const UNKNOWN = '379624856';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Blå Kurér tracking lookup', () => {
  it('asks its opter.cloud tracker for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new BlaKurerTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 379 624 851 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://blakurerno.opter.cloud/tt/api/internal/379624851');
    expect(String(url)).toBe(`${BLA_KURER_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'bla-kurer', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, staged by Opter\'s statuses', () => {
    const result = parseBlaKurer(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levert', last_update: null, last_update_local: '2026-08-24T12:31:00', signed_by: 'I FIKTIVSEN' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-08-24T12:31:00', 'Levert', 'delivered'],
      ['2026-08-24T07:49:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-08-24T05:10:00', 'Ankomstregistrering', 'in_transit'],
      ['2026-08-23T20:26:00', 'Lastet på linjebil', 'in_transit'],
      ['2026-08-23T14:52:00', 'Hentet', 'accepted'],
      ['2026-08-23T11:38:00', 'Ordre opprettet', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Eksempelhandel AS', receiver_name: 'Ingrid Fiktivsen' });
    expect(viewerText(result)).not.toContain('Ingrid Fiktivsen');
    expect(JSON.stringify(result)).not.toMatch(/Prøvestien 14|Industrivegen 21|BK05|BK11|PGR|porten|iVBOR|9,1/);
  });

  it('reads its page\'s day-first dates and Opter\'s year-first ones, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    const dated = (value: string) => reply({ OrderStatuses: rows.map((row, index) => (index === 0 ? { ...row, DateAndTime: value } : row)) });
    expect(parseBlaKurer(dated('2026-08-24 12:31'), NUMBER)).toMatchObject({ last_update_local: '2026-08-24T12:31:00' });
    expect(() => parseBlaKurer(dated('24/08/2026 12:31'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseBlaKurer(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Ankomstregistrering' });
    expect(parseBlaKurer(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 1 }), NUMBER))
      .toMatchObject({ current_stage: 'in_transit', last_update_local: '2026-08-24T05:10:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new BlaKurerTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseBlaKurer(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeBlaKurerNumber('379-624-851')).toBe(NUMBER);
    expect(() => normalizeBlaKurerNumber('379')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Blå Kurér') }));
    expect(blaKurerStage('Bomtur')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Levert på terminal')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'bla-kurer', steps: ['direct', 'retry'], recordsSteps: true });
  });
});

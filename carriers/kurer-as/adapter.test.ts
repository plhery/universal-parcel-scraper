import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, KURER_BASE, KurerTracker } from './adapter.js';
import { normalizeKurerNumber, parseKurer } from './parser.js';
import { kurerStage, statusMap } from './status.js';

// Made-up numbers: no Kurér number its tracker finds is public.
const NUMBER = '880352914';
const PACKAGE = '8803529140017';
const UNKNOWN = '880352919';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Kurér tracking lookup', () => {
  it('asks the tracker under the host\'s Opter folder for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new KurerTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 880 352 914 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://opter.kurer.no/opter/tt/api/internal/880352914');
    expect(String(url)).toBe(`${KURER_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'kurer-as', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseKurer(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levert', last_update: null, last_update_local: '2026-03-11T10:42:00', signed_by: 'K PRØVESEN' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-03-11T10:42:00', 'Levert', 'delivered'],
      ['2026-03-11T07:55:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-03-10T14:03:00', 'Bomtur', 'failed_attempt'],
      ['2026-03-10T08:10:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-03-10T06:31:00', 'Ankomstregistrering', 'in_transit'],
      ['2026-03-09T16:20:00', 'Hentet', 'accepted'],
      ['2026-03-09T11:02:00', 'Ordre opprettet', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Eksempel Avsender AS', receiver_name: 'Kari Prøvesen' });
    expect(viewerText(result)).not.toContain('Kari Prøvesen');
    expect(JSON.stringify(result)).not.toMatch(/Prøvegata 2|Eksempelveien 1|B12|KGV|Satt ved|iVBOR|3,2/);
  });

  it('reads its page\'s dates only, year first, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    expect(() => parseKurer(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '11.03.2026 10:42' }, ...rows.slice(1)] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseKurer(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Bomtur' });
    expect(parseKurer(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-03-10T14:03:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new KurerTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseKurer(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeKurerNumber('880-352-914')).toBe(NUMBER);
    expect(() => normalizeKurerNumber('880')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Kurér') }));
    expect(kurerStage('Ingen hjemme')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Levert på terminal')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'kurer-as', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
